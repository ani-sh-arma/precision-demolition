import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { CameraPreset, ContractSpec, ExclusionZoneSpec } from '../types';
import type { MaterialLibrary } from './pbrTextures';

interface ExclusionShieldEntry {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  flashTimer: number;
  hovered: boolean;
}

interface ColoredGeoPart {
  geometry: THREE.BufferGeometry;
  matrix: THREE.Matrix4;
  color: THREE.Color;
}

function mergeColoredGeometries(parts: ColoredGeoPart[]): THREE.BufferGeometry | null {
  if (parts.length === 0) return null;

  let totalVerts = 0;
  const prepared: { pos: Float32Array; norm: Float32Array; color: THREE.Color; count: number }[] = [];
  const normalMat = new THREE.Matrix3();
  const v = new THREE.Vector3();

  for (const part of parts) {
    const nonIndexed = part.geometry.index ? part.geometry.toNonIndexed() : part.geometry.clone();
    const posAttr = nonIndexed.getAttribute('position');
    if (!posAttr) {
      nonIndexed.dispose();
      continue;
    }
    if (!nonIndexed.getAttribute('normal')) {
      nonIndexed.computeVertexNormals();
    }
    const normAttr = nonIndexed.getAttribute('normal');
    const count = posAttr.count;
    const pos = new Float32Array(count * 3);
    const norm = new Float32Array(count * 3);
    normalMat.getNormalMatrix(part.matrix);

    for (let i = 0; i < count; i++) {
      v.fromBufferAttribute(posAttr, i).applyMatrix4(part.matrix);
      pos[i * 3] = v.x;
      pos[i * 3 + 1] = v.y;
      pos[i * 3 + 2] = v.z;

      v.fromBufferAttribute(normAttr, i).applyMatrix3(normalMat).normalize();
      norm[i * 3] = v.x;
      norm[i * 3 + 1] = v.y;
      norm[i * 3 + 2] = v.z;
    }

    prepared.push({ pos, norm, color: part.color, count });
    totalVerts += count;
    nonIndexed.dispose();
  }

  if (totalVerts === 0) return null;

  const mergedPos = new Float32Array(totalVerts * 3);
  const mergedNorm = new Float32Array(totalVerts * 3);
  const mergedColor = new Float32Array(totalVerts * 3);

  let offset = 0;
  for (const p of prepared) {
    mergedPos.set(p.pos, offset * 3);
    mergedNorm.set(p.norm, offset * 3);
    const cr = p.color.r;
    const cg = p.color.g;
    const cb = p.color.b;
    for (let i = 0; i < p.count; i++) {
      const idx = (offset + i) * 3;
      mergedColor[idx] = cr;
      mergedColor[idx + 1] = cg;
      mergedColor[idx + 2] = cb;
    }
    offset += p.count;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(mergedPos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(mergedNorm, 3));
  out.setAttribute('color', new THREE.BufferAttribute(mergedColor, 3));
  out.computeBoundingSphere();
  return out;
}

function makeGoldenHourSkyMaterial(sunDir: THREE.Vector3, isForPMREM: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
      uZenithColor: { value: new THREE.Color(0x1d3557) },
      uHorizonColor: { value: new THREE.Color(0xf4a261) },
      uGroundColor: { value: new THREE.Color(0x5c4d3c) },
      uSunColor: { value: new THREE.Color(0xffdfa8) },
      uSunIntensity: { value: isForPMREM ? 4.2 : 2.1 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uZenithColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uGroundColor;
      uniform vec3 uSunColor;
      uniform float uSunIntensity;
      varying vec3 vWorldDir;

      void main() {
        vec3 dir = normalize(vWorldDir);
        float y = dir.y;

        vec3 col;
        if (y >= 0.0) {
          float t = pow(clamp(y, 0.0, 1.0), 0.52);
          col = mix(uHorizonColor, uZenithColor, t);
          // Warm low atmospheric scattering band near horizon
          float haze = exp(-y * 5.8) * 0.24;
          col += uSunColor * haze;
        } else {
          float t = pow(clamp(-y, 0.0, 1.0), 0.45);
          col = mix(uHorizonColor * 0.78, uGroundColor, t);
        }

        // Sun disc and soft golden Mie halo
        float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
        float halo = pow(sunDot, 10.0) * 0.42;
        float corona = pow(sunDot, 140.0) * 0.95;
        float disc = smoothstep(0.9985, 0.9994, sunDot) * uSunIntensity;
        col += uSunColor * (halo + corona + disc);

        gl_FragColor = vec4(col, 1.0);
        ${
          isForPMREM
            ? ''
            : `
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        `
        }
      }
    `,
  });
}

function buildBoxMatrix(
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number
): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  m.compose(
    new THREE.Vector3(cx, cy, cz),
    new THREE.Quaternion(),
    new THREE.Vector3(sx, sy, sz)
  );
  return m;
}

function scalePlaneUVs(geo: THREE.PlaneGeometry, repeatX: number, repeatY: number): void {
  const uv = geo.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * repeatX, uv.getY(i) * repeatY);
  }
  uv.needsUpdate = true;
}

function addStyledNeighborGeometry(
  zone: ExclusionZoneSpec,
  unitBox: THREE.BoxGeometry,
  solidParts: ColoredGeoPart[],
  glassParts: ColoredGeoPart[]
): void {
  if (!zone.hasBuildingVisual) return;

  const { x: cx, y: cy, z: cz } = zone.center;
  const { x: hx, y: hy, z: hz } = zone.halfExtents;
  const w = hx * 2;
  const h = hy * 2;
  const d = hz * 2;
  const baseY = Math.max(0, cy - hy);

  const pushSolid = (px: number, py: number, pz: number, sx: number, sy: number, sz: number, hex: number) => {
    solidParts.push({
      geometry: unitBox,
      matrix: buildBoxMatrix(px, py, pz, sx, sy, sz),
      color: new THREE.Color(hex),
    });
  };
  const pushGlass = (px: number, py: number, pz: number, sx: number, sy: number, sz: number, hex: number) => {
    glassParts.push({
      geometry: unitBox,
      matrix: buildBoxMatrix(px, py, pz, sx, sy, sz),
      color: new THREE.Color(hex),
    });
  };

  switch (zone.buildingStyle) {
    case 'hospital': {
      // Main pale architectural concrete wing
      pushSolid(cx, baseY + h * 0.5, cz, w * 0.94, h * 0.98, d * 0.94, 0xe8e4dc);
      // Roof parapet cap
      pushSolid(cx, baseY + h + 0.25, cz, w * 0.97, 0.5, d * 0.97, 0xcbd5e1);
      // Mechanical penthouse
      pushSolid(cx, baseY + h + 1.0, cz - d * 0.12, w * 0.42, 1.4, d * 0.36, 0x94a3b8);
      // Cyan glass horizontal window bands
      const floors = Math.max(2, Math.floor(h / 3.4));
      for (let f = 0; f < floors; f++) {
        const wy = baseY + (f + 0.55) * (h / floors);
        pushGlass(cx, wy, cz, w * 0.955, Math.min(1.45, (h / floors) * 0.46), d * 0.955, 0x3898b0);
      }
      // Red cross roof emblem
      const crossSize = Math.min(w, d) * 0.36;
      const crossThick = crossSize * 0.3;
      const crossY = baseY + h + 0.54;
      pushSolid(cx, crossY, cz + d * 0.14, crossSize, 0.12, crossThick, 0xdc2626);
      pushSolid(cx, crossY, cz + d * 0.14, crossThick, 0.12, crossSize, 0xdc2626);
      break;
    }

    case 'substation': {
      // Concrete equipment pad
      pushSolid(cx, 0.18, cz, w * 0.98, 0.36, d * 0.98, 0x7c8085);
      // Transformer tanks + radiator fins
      const cols = Math.max(2, Math.floor(w / 4.2));
      const spacing = (w * 0.72) / cols;
      for (let i = 0; i < cols; i++) {
        const tx = cx - (cols - 1) * 0.5 * spacing + i * spacing;
        const th = Math.max(2.2, Math.min(4.4, h * 0.78));
        pushSolid(tx, 0.36 + th * 0.5, cz, spacing * 0.62, th, d * 0.48, 0x475569);
        // Porcelain bushings/insulators on top
        pushSolid(tx - spacing * 0.16, 0.36 + th + 0.7, cz, 0.28, 1.4, 0.28, 0x9ca3af);
        pushSolid(tx + spacing * 0.16, 0.36 + th + 0.7, cz, 0.28, 1.4, 0.28, 0x9ca3af);
      }
      // Steel gantry bar across top
      const postH = Math.max(3.6, h * 0.92);
      pushSolid(cx - w * 0.44, postH * 0.5, cz - d * 0.42, 0.35, postH, 0.35, 0x334155);
      pushSolid(cx + w * 0.44, postH * 0.5, cz - d * 0.42, 0.35, postH, 0.35, 0x334155);
      pushSolid(cx, postH, cz - d * 0.42, w * 0.92, 0.3, 0.3, 0x334155);
      // Fence posts around perimeter
      const fx = w * 0.48;
      const fz = d * 0.48;
      const fenceH = 2.0;
      const postSteps = 4;
      for (let i = 0; i <= postSteps; i++) {
        const t = -1 + (2 * i) / postSteps;
        pushSolid(cx + t * fx, fenceH * 0.5, cz - fz, 0.16, fenceH, 0.16, 0x64748b);
        pushSolid(cx + t * fx, fenceH * 0.5, cz + fz, 0.16, fenceH, 0.16, 0x64748b);
        pushSolid(cx - fx, fenceH * 0.5, cz + t * fz, 0.16, fenceH, 0.16, 0x64748b);
        pushSolid(cx + fx, fenceH * 0.5, cz + t * fz, 0.16, fenceH, 0.16, 0x64748b);
      }
      break;
    }

    case 'office': {
      // Dark steel structural core
      pushSolid(cx, baseY + h * 0.5, cz, w * 0.88, h, d * 0.88, 0x334155);
      // Full curtain-wall glass envelope
      pushGlass(cx, baseY + h * 0.5, cz, w * 0.93, h * 0.96, d * 0.93, 0x2c6882);
      // Concrete/aluminum horizontal slab bands
      const floors = Math.max(3, Math.floor(h / 3.5));
      for (let f = 0; f <= floors; f++) {
        const sy = baseY + f * (h / floors);
        pushSolid(cx, Math.max(0.2, sy), cz, w * 0.96, 0.36, d * 0.96, 0x94a3b8);
      }
      // Roof crown penthouse
      pushSolid(cx, baseY + h + 0.9, cz, w * 0.52, 1.8, d * 0.52, 0x475569);
      break;
    }

    case 'pier': {
      // Heavy precast concrete abutment pier shaft
      pushSolid(cx, baseY + h * 0.45, cz, w * 0.82, h * 0.9, d * 0.88, 0x8d9296);
      // Flared pier footing at ground
      pushSolid(cx, 0.45, cz, w * 0.98, 0.9, d * 0.98, 0x6b7280);
      // Heavy cantilever cap beam at top
      pushSolid(cx, baseY + h * 0.94, cz, w * 0.98, Math.max(0.9, h * 0.16), d * 0.96, 0xa8acb0);
      break;
    }

    case 'warehouse': {
      // Industrial shed walls
      pushSolid(cx, baseY + h * 0.44, cz, w * 0.94, h * 0.88, d * 0.94, 0x9da3a8);
      // Lower darker concrete wainscot band
      pushSolid(cx, baseY + 1.1, cz, w * 0.96, 2.2, d * 0.96, 0x6b7280);
      // Shallow pitched roof deck (stepped parapet industrial look)
      pushSolid(cx, baseY + h * 0.92, cz, w * 0.98, 0.7, d * 0.98, 0x475569);
      pushSolid(cx, baseY + h * 0.97, cz, w * 0.62, 0.55, d * 0.96, 0x526071);
      // Clerestory glass strip
      pushGlass(cx, baseY + h * 0.72, cz, w * 0.955, 0.9, d * 0.955, 0x4f7f96);
      break;
    }

    case 'road': {
      // Flat asphalt road deck
      pushSolid(cx, 0.04, cz, w, 0.08, d, 0x2f343a);
      // Subtle concrete curbs along the longer edges
      const alongX = w >= d;
      if (alongX) {
        pushSolid(cx, 0.11, cz - hz + 0.18, w, 0.14, 0.36, 0x9ca3af);
        pushSolid(cx, 0.11, cz + hz - 0.18, w, 0.14, 0.36, 0x9ca3af);
        const dashes = Math.max(2, Math.floor(w / 5));
        for (let i = 0; i < dashes; i++) {
          const dx = cx - hx + ((i + 0.5) / dashes) * w;
          pushSolid(dx, 0.09, cz, 2.1, 0.02, 0.22, 0xfacc15);
        }
      } else {
        pushSolid(cx - hx + 0.18, 0.11, cz, 0.36, 0.14, d, 0x9ca3af);
        pushSolid(cx + hx - 0.18, 0.11, cz, 0.36, 0.14, d, 0x9ca3af);
        const dashes = Math.max(2, Math.floor(d / 5));
        for (let i = 0; i < dashes; i++) {
          const dz = cz - hz + ((i + 0.5) / dashes) * d;
          pushSolid(cx, 0.09, dz, 0.22, 0.02, 2.1, 0xfacc15);
        }
      }
      break;
    }

    case 'residential': {
      // Warm terracotta brick apartment block
      pushSolid(cx, baseY + h * 0.5, cz, w * 0.92, h * 0.98, d * 0.92, 0x9e5b48);
      // Pale limestone ground floor base & roof cornice
      pushSolid(cx, baseY + 1.4, cz, w * 0.95, 2.8, d * 0.95, 0xc7c0b4);
      pushSolid(cx, baseY + h + 0.2, cz, w * 0.96, 0.48, d * 0.96, 0xb8b0a3);
      // Window bands
      const floors = Math.max(2, Math.floor(h / 3.2));
      for (let f = 1; f < floors; f++) {
        const wy = baseY + (f + 0.48) * (h / floors);
        pushGlass(cx, wy, cz, w * 0.935, 1.1, d * 0.935, 0x3b6075);
      }
      break;
    }
  }
}

export class SceneRig {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly controls: OrbitControls;
  public readonly sunLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;

  private readonly _sunDirection = new THREE.Vector3(42, 48, 34);
  private readonly _envRenderTarget: THREE.WebGLRenderTarget;
  private readonly _skyDome: THREE.Mesh;
  private readonly _skyMaterial: THREE.ShaderMaterial;

  private _siteGroup: THREE.Group | null = null;
  private _siteDisposables: { geometries: THREE.BufferGeometry[]; materials: THREE.Material[] } = {
    geometries: [],
    materials: [],
  };
  private _shieldMap = new Map<string, ExclusionShieldEntry>();
  private _hoveredZoneId: string | null = null;

  // Camera transition state
  private _transitionActive = false;
  private _transitionElapsed = 0;
  private readonly _transitionDuration = 0.65;
  private readonly _transStartPos = new THREE.Vector3();
  private readonly _transEndPos = new THREE.Vector3();
  private readonly _transStartTarget = new THREE.Vector3();
  private readonly _transEndTarget = new THREE.Vector3();

  // Camera shake state (non-drifting offset applied around controls update)
  private _shakeIntensity = 0;
  private _shakeTime = 0;
  private readonly _lastShakeOffset = new THREE.Vector3();

  private readonly _onControlsStart: () => void;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    const width = canvas.clientWidth || window.innerWidth || 1280;
    const height = canvas.clientHeight || window.innerHeight || 720;
    this.renderer.setSize(width, height, false);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xd8b496);
    this.scene.fog = new THREE.FogExp2(0xd8b496, 0.0042);

    this.camera = new THREE.PerspectiveCamera(46, width / Math.max(1, height), 0.25, 650);
    this.camera.position.set(28, 22, 34);

    // Bake procedural golden-hour PMREM HDRI environment
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();
    const envSkyScene = new THREE.Scene();
    const envGeo = new THREE.SphereGeometry(60, 32, 24);
    const envMat = makeGoldenHourSkyMaterial(this._sunDirection, true);
    const envMesh = new THREE.Mesh(envGeo, envMat);
    envSkyScene.add(envMesh);
    this._envRenderTarget = pmrem.fromScene(envSkyScene, 0.03);
    this.scene.environment = this._envRenderTarget.texture;
    this.scene.environmentIntensity = 0.85;
    envGeo.dispose();
    envMat.dispose();
    pmrem.dispose();

    // Visible golden-hour sky dome
    const skyGeo = new THREE.SphereGeometry(460, 32, 20);
    this._skyMaterial = makeGoldenHourSkyMaterial(this._sunDirection, false);
    this._skyDome = new THREE.Mesh(skyGeo, this._skyMaterial);
    this._skyDome.frustumCulled = false;
    this.scene.add(this._skyDome);

    // Primary golden-hour sun directional light
    this.sunLight = new THREE.DirectionalLight(0xffe1b5, 2.8);
    this.sunLight.position.copy(this._sunDirection);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.left = -38;
    this.sunLight.shadow.camera.right = 38;
    this.sunLight.shadow.camera.top = 38;
    this.sunLight.shadow.camera.bottom = -38;
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = 165;
    this.sunLight.shadow.normalBias = 0.035;
    this.sunLight.shadow.bias = -0.0002;
    this.sunLight.shadow.camera.updateProjectionMatrix();
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Sky-to-earth hemisphere fill
    this.hemiLight = new THREE.HemisphereLight(0x9ec5e8, 0x6b5b49, 0.65);
    this.scene.add(this.hemiLight);

    // Smooth damped OrbitControls
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.488;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 130;
    this.controls.target.set(0, 8, 0);
    this.controls.update();

    this._onControlsStart = () => {
      this._transitionActive = false;
    };
    this.controls.addEventListener('start', this._onControlsStart);
  }

  public loadContractEnvironment(contract: ContractSpec, library: MaterialLibrary): void {
    this._clearContractEnvironment();

    const group = new THREE.Group();
    group.name = `site-${contract.id}`;

    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];
    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
      geometries.push(g);
      return g;
    };
    const trackMat = <T extends THREE.Material>(m: T): T => {
      materials.push(m);
      return m;
    };

    // Fit directional shadow frustum tightly around siteHalfSize
    const frustum = Math.max(24, Math.min(62, Math.max(38, contract.siteHalfSize * 1.15)));
    this.sunLight.shadow.camera.left = -frustum;
    this.sunLight.shadow.camera.right = frustum;
    this.sunLight.shadow.camera.top = frustum;
    this.sunLight.shadow.camera.bottom = -frustum;
    this.sunLight.shadow.camera.updateProjectionMatrix();

    // 1. Large weathered asphalt ground lot plane
    const groundSize = 720;
    const groundGeo = trackGeo(new THREE.PlaneGeometry(groundSize, groundSize));
    groundGeo.rotateX(-Math.PI / 2);
    scalePlaneUVs(groundGeo, groundSize / 14, groundSize / 14);
    const ground = new THREE.Mesh(groundGeo, library.asphaltMaterial);
    ground.receiveShadow = true;
    ground.position.y = 0;
    group.add(ground);

    // 2. Subtle raised concrete demolition pad & curb border
    const padSize = Math.max(18, contract.siteHalfSize * 1.45);
    const padGeo = trackGeo(new THREE.PlaneGeometry(padSize, padSize));
    padGeo.rotateX(-Math.PI / 2);
    const padMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x76746f,
        roughness: 0.92,
        metalness: 0.03,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      })
    );
    const padMesh = new THREE.Mesh(padGeo, padMat);
    padMesh.position.y = 0.008;
    padMesh.receiveShadow = true;
    group.add(padMesh);

    const padBoxTemp = new THREE.BoxGeometry(padSize, 0.02, padSize);
    const padBorderGeo = trackGeo(new THREE.EdgesGeometry(padBoxTemp));
    padBoxTemp.dispose();
    const padBorderMat = trackMat(
      new THREE.LineBasicMaterial({ color: 0x9ca3af, transparent: true, opacity: 0.45 })
    );
    const padBorder = new THREE.LineSegments(padBorderGeo, padBorderMat);
    padBorder.position.y = 0.015;
    group.add(padBorder);

    // 3. Distant city horizon silhouette skyline (merged into 1 draw call)
    const unitBox = new THREE.BoxGeometry(1, 1, 1);
    const skylineParts: ColoredGeoPart[] = [];
    const skylineCount = 68;
    const innerR = Math.max(66, contract.siteHalfSize + 44);
    let seed = contract.index * 7919 + 41;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967295;
    };
    const skylinePalette = [0x4c5460, 0x5c616a, 0x676562, 0x47515e, 0x756c64];

    for (let i = 0; i < skylineCount; i++) {
      const angle = (i / skylineCount) * Math.PI * 2 + (rand() - 0.5) * 0.11;
      const dist = innerR + rand() * 115;
      const bw = 9 + rand() * 19;
      const bd = 9 + rand() * 19;
      const bh = 12 + Math.pow(rand(), 1.3) * 62;
      const bx = Math.cos(angle) * dist;
      const bz = Math.sin(angle) * dist;
      const col = new THREE.Color(skylinePalette[Math.floor(rand() * skylinePalette.length)]);

      skylineParts.push({
        geometry: unitBox,
        matrix: buildBoxMatrix(bx, bh * 0.5, bz, bw, bh, bd),
        color: col,
      });
      if (bh > 28 && rand() > 0.45) {
        const capH = 4 + rand() * 10;
        skylineParts.push({
          geometry: unitBox,
          matrix: buildBoxMatrix(bx, bh + capH * 0.5, bz, bw * 0.62, capH, bd * 0.62),
          color: col.clone().multiplyScalar(1.08),
        });
      }
    }

    const skylineGeo = mergeColoredGeometries(skylineParts);
    if (skylineGeo) {
      trackGeo(skylineGeo);
      const skylineMat = trackMat(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.9,
          metalness: 0.08,
        })
      );
      const skylineMesh = new THREE.Mesh(skylineGeo, skylineMat);
      group.add(skylineMesh);
    }

    // 4. Drop Zones (translucent green pad + crisp perimeter frame)
    if (contract.dropZones.length > 0) {
      const dropPadParts: ColoredGeoPart[] = [];
      const linePositions: number[] = [];

      for (const dz of contract.dropZones) {
        const w = dz.halfExtents.x * 2;
        const d = dz.halfExtents.z * 2;
        const { x, z } = dz.center;

        dropPadParts.push({
          geometry: unitBox,
          matrix: buildBoxMatrix(x, 0.02, z, w, 0.012, d),
          color: new THREE.Color(0x22c55e),
        });

        const yLine = 0.05;
        const x0 = x - dz.halfExtents.x;
        const x1 = x + dz.halfExtents.x;
        const z0 = z - dz.halfExtents.z;
        const z1 = z + dz.halfExtents.z;

        // Dashed outer border segments
        const pushDashedEdge = (ax: number, az: number, bx: number, bz: number) => {
          const len = Math.hypot(bx - ax, bz - az);
          const step = 1.6;
          const count = Math.max(1, Math.floor(len / step));
          for (let s = 0; s < count; s++) {
            const t0 = s / count;
            const t1 = Math.min(1, t0 + 0.62 / count);
            linePositions.push(
              ax + (bx - ax) * t0,
              yLine,
              az + (bz - az) * t0,
              ax + (bx - ax) * t1,
              yLine,
              az + (bz - az) * t1
            );
          }
        };
        pushDashedEdge(x0, z0, x1, z0);
        pushDashedEdge(x1, z0, x1, z1);
        pushDashedEdge(x1, z1, x0, z1);
        pushDashedEdge(x0, z1, x0, z0);

        // Subtle inner crosshairs
        linePositions.push(x - 1.2, yLine, z, x + 1.2, yLine, z);
        linePositions.push(x, yLine, z - 1.2, x, yLine, z + 1.2);
      }

      const dropGeo = mergeColoredGeometries(dropPadParts);
      if (dropGeo) {
        trackGeo(dropGeo);
        const dropMat = trackMat(
          new THREE.MeshBasicMaterial({
            vertexColors: true,
            transparent: true,
            opacity: 0.16,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
          })
        );
        const dropMesh = new THREE.Mesh(dropGeo, dropMat);
        group.add(dropMesh);
      }

      const borderGeo = trackGeo(new THREE.BufferGeometry());
      borderGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3));
      const borderMat = trackMat(
        new THREE.LineBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.92 })
      );
      const borderLines = new THREE.LineSegments(borderGeo, borderMat);
      group.add(borderLines);
    }

    // 5. Protected Exclusion Zones (hazard ground perimeter, neighbor architecture, translucent shield)
    const solidNeighborParts: ColoredGeoPart[] = [];
    const glassNeighborParts: ColoredGeoPart[] = [];
    const hazardMat = trackMat(
      new THREE.MeshBasicMaterial({
        map: library.hazardStripeTexture,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      })
    );

    const hazardPosArr: number[] = [];
    const hazardUvArr: number[] = [];
    const pushQuad = (
      ax: number,
      az: number,
      bx: number,
      bz: number,
      width: number,
      y: number
    ) => {
      const dx = bx - ax;
      const dz = bz - az;
      const len = Math.hypot(dx, dz);
      if (len < 0.001) return;
      const nx = (-dz / len) * (width * 0.5);
      const nz = (dx / len) * (width * 0.5);

      const p0x = ax - nx, p0z = az - nz;
      const p1x = ax + nx, p1z = az + nz;
      const p2x = bx + nx, p2z = bz + nz;
      const p3x = bx - nx, p3z = bz - nz;

      const rep = len / 2.2;
      hazardPosArr.push(
        p0x, y, p0z, p1x, y, p1z, p2x, y, p2z,
        p0x, y, p0z, p2x, y, p2z, p3x, y, p3z
      );
      hazardUvArr.push(
        0, 0, 0, 0.45, rep, 0.45,
        0, 0, rep, 0.45, rep, 0
      );
    };

    for (const zone of contract.exclusionZones) {
      addStyledNeighborGeometry(zone, unitBox, solidNeighborParts, glassNeighborParts);

      const pad = 0.55;
      const x0 = zone.center.x - zone.halfExtents.x - pad;
      const x1 = zone.center.x + zone.halfExtents.x + pad;
      const z0 = zone.center.z - zone.halfExtents.z - pad;
      const z1 = zone.center.z + zone.halfExtents.z + pad;
      const stripeW = 0.72;
      const stripeY = 0.035;

      pushQuad(x0, z0, x1, z0, stripeW, stripeY);
      pushQuad(x1, z0, x1, z1, stripeW, stripeY);
      pushQuad(x1, z1, x0, z1, stripeW, stripeY);
      pushQuad(x0, z1, x0, z0, stripeW, stripeY);

      // Vertical translucent red exclusion shield
      const shieldH = Math.max(4.5, zone.halfExtents.y * 2 + 0.8);
      const shieldGeo = trackGeo(
        new THREE.BoxGeometry(zone.halfExtents.x * 2 + 0.4, shieldH, zone.halfExtents.z * 2 + 0.4)
      );
      const shieldMat = trackMat(
        new THREE.MeshBasicMaterial({
          color: 0xef4444,
          transparent: true,
          opacity: 0.08,
          depthWrite: false,
          side: THREE.FrontSide,
        })
      );
      const shieldMesh = new THREE.Mesh(shieldGeo, shieldMat);
      shieldMesh.position.set(zone.center.x, shieldH * 0.5, zone.center.z);
      shieldMesh.renderOrder = 4;
      group.add(shieldMesh);

      this._shieldMap.set(zone.id, {
        mesh: shieldMesh,
        material: shieldMat,
        flashTimer: 0,
        hovered: false,
      });
    }

    if (hazardPosArr.length > 0) {
      const hazardGeo = trackGeo(new THREE.BufferGeometry());
      hazardGeo.setAttribute('position', new THREE.Float32BufferAttribute(hazardPosArr, 3));
      hazardGeo.setAttribute('uv', new THREE.Float32BufferAttribute(hazardUvArr, 2));
      hazardGeo.computeVertexNormals();
      const hazardMesh = new THREE.Mesh(hazardGeo, hazardMat);
      hazardMesh.receiveShadow = false;
      group.add(hazardMesh);
    }

    const solidNeighborGeo = mergeColoredGeometries(solidNeighborParts);
    if (solidNeighborGeo) {
      trackGeo(solidNeighborGeo);
      const solidMat = trackMat(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.78,
          metalness: 0.08,
          envMapIntensity: 0.72,
        })
      );
      const solidMesh = new THREE.Mesh(solidNeighborGeo, solidMat);
      solidMesh.castShadow = true;
      solidMesh.receiveShadow = true;
      group.add(solidMesh);
    }

    const glassNeighborGeo = mergeColoredGeometries(glassNeighborParts);
    if (glassNeighborGeo) {
      trackGeo(glassNeighborGeo);
      const glassMat = trackMat(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.14,
          metalness: 0.35,
          envMapIntensity: 1.45,
        })
      );
      const glassMesh = new THREE.Mesh(glassNeighborGeo, glassMat);
      glassMesh.castShadow = false;
      glassMesh.receiveShadow = true;
      group.add(glassMesh);
    }

    unitBox.dispose();

    this._siteGroup = group;
    this._siteDisposables = { geometries, materials };
    this.scene.add(group);
  }

  public setHoveredExclusionZone(zoneId: string | null): void {
    if (this._hoveredZoneId === zoneId) return;
    if (this._hoveredZoneId !== null) {
      const prev = this._shieldMap.get(this._hoveredZoneId);
      if (prev) prev.hovered = false;
    }
    this._hoveredZoneId = zoneId;
    if (zoneId !== null) {
      const next = this._shieldMap.get(zoneId);
      if (next) next.hovered = true;
    }
  }

  public flashExclusionZone(zoneId: string): void {
    const entry = this._shieldMap.get(zoneId);
    if (entry) {
      entry.flashTimer = 0.85;
    }
  }

  public transitionToPreset(preset: CameraPreset, instant = false): void {
    if (instant) {
      this._transitionActive = false;
      this.camera.position.sub(this._lastShakeOffset);
      this._lastShakeOffset.set(0, 0, 0);
      this.camera.position.set(preset.position.x, preset.position.y, preset.position.z);
      this.controls.target.set(preset.target.x, preset.target.y, preset.target.z);
      this.controls.update();
      return;
    }

    this.camera.position.sub(this._lastShakeOffset);
    this._lastShakeOffset.set(0, 0, 0);
    this._transStartPos.copy(this.camera.position);
    this._transEndPos.set(preset.position.x, preset.position.y, preset.position.z);
    this._transStartTarget.copy(this.controls.target);
    this._transEndTarget.set(preset.target.x, preset.target.y, preset.target.z);
    this._transitionElapsed = 0;
    this._transitionActive = true;
  }

  public addCameraShake(intensity: number): void {
    this._shakeIntensity = Math.min(1.6, this._shakeIntensity + Math.max(0, intensity));
  }

  public update(dt: number): void {
    const clampedDt = Math.min(dt, 0.05);

    // Strip last frame's shake offset so OrbitControls never drifts
    if (this._lastShakeOffset.lengthSq() > 0) {
      this.camera.position.sub(this._lastShakeOffset);
      this._lastShakeOffset.set(0, 0, 0);
    }

    // Smooth preset transition
    if (this._transitionActive) {
      this._transitionElapsed += clampedDt;
      const rawT = Math.min(1, this._transitionElapsed / this._transitionDuration);
      const ease = 1 - Math.pow(1 - rawT, 3);
      this.camera.position.lerpVectors(this._transStartPos, this._transEndPos, ease);
      this.controls.target.lerpVectors(this._transStartTarget, this._transEndTarget, ease);
      if (rawT >= 1) {
        this._transitionActive = false;
      }
    }

    this.controls.update();

    // Pulse exclusion shields smoothly
    this._shakeTime += clampedDt;
    this._shieldMap.forEach((entry) => {
      if (entry.flashTimer > 0) {
        entry.flashTimer = Math.max(0, entry.flashTimer - clampedDt);
        const pulse = 0.5 + 0.5 * Math.sin(entry.flashTimer * 28);
        entry.material.opacity = 0.35 + 0.3 * (entry.flashTimer / 0.85) * (0.65 + 0.35 * pulse);
      } else {
        const target = entry.hovered ? 0.38 : 0.08;
        entry.material.opacity += (target - entry.material.opacity) * Math.min(1, clampedDt * 10);
      }
    });

    // Apply decaying camera shake impulse
    if (this._shakeIntensity > 0.002) {
      const mag = this._shakeIntensity * 0.65;
      const sx = Math.sin(this._shakeTime * 57.3) * mag;
      const sy = Math.cos(this._shakeTime * 68.1) * mag * 0.78;
      const sz = Math.sin(this._shakeTime * 49.7 + 1.3) * mag * 0.6;
      this._lastShakeOffset.set(sx, sy, sz);
      this.camera.position.add(this._lastShakeOffset);
      this._shakeIntensity *= Math.exp(-clampedDt * 6.5);
    } else {
      this._shakeIntensity = 0;
    }
  }

  public render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  public resize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  public getDrawCalls(): number {
    return this.renderer.info.render.calls;
  }

  private _clearContractEnvironment(): void {
    if (this._siteGroup) {
      this.scene.remove(this._siteGroup);
      this._siteGroup = null;
    }
    for (const g of this._siteDisposables.geometries) {
      g.dispose();
    }
    for (const m of this._siteDisposables.materials) {
      m.dispose();
    }
    this._siteDisposables.geometries.length = 0;
    this._siteDisposables.materials.length = 0;
    this._shieldMap.clear();
    this._hoveredZoneId = null;
  }

  public dispose(): void {
    this._clearContractEnvironment();
    this.controls.removeEventListener('start', this._onControlsStart);
    this.controls.dispose();
    this._skyDome.geometry.dispose();
    this._skyMaterial.dispose();
    this._envRenderTarget.dispose();
    this.renderer.dispose();
  }
}
