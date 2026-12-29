import * as THREE from 'three';
import {
  CHANNEL_META,
  CHARGE_CATALOG,
  type BlastEvent,
  type ChargeChannel,
  type MaterialType,
  type PlacedCharge,
  type Quat,
  type Vec3,
} from '../types';

const MAX_DUST = 180;
const MAX_SPARKS = 160;
const MAX_SHARDS = 120;
const MAX_SHOCKWAVES = 12;
const MAX_FIREBALLS = 12;
const GRAVITY = -18.5;

interface ChargeVisualEntry {
  group: THREE.Group;
  type: PlacedCharge['type'];
  channel: ChargeChannel;
  ledMat: THREE.MeshBasicMaterial;
  arrowMat?: THREE.MeshBasicMaterial;
  localOffset: Vec3;
  localNormal: Vec3;
  flipDirection: boolean;
}

function makeInstancedAlphaShaderMaterial(
  options: {
    map?: THREE.Texture;
    additive?: boolean;
    sunLit?: boolean;
  }
): THREE.ShaderMaterial {
  const hasMap = Boolean(options.map);
  const sunLit = Boolean(options.sunLit);
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: options.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uMap: { value: options.map ?? null },
      uSunTint: { value: new THREE.Color(0xffe2b8) },
    },
    vertexShader: /* glsl */ `
      attribute float aAlpha;
      attribute vec3 aColor;
      varying vec2 vUv;
      varying float vAlpha;
      varying vec3 vColor;
      void main() {
        vUv = uv;
        vAlpha = aAlpha;
        vColor = aColor;
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform vec3 uSunTint;
      varying vec2 vUv;
      varying float vAlpha;
      varying vec3 vColor;
      void main() {
        if (vAlpha <= 0.002) discard;
        vec3 col = vColor;
        float alpha = vAlpha;
        ${
          hasMap
            ? `
          vec4 tex = texture2D(uMap, vUv);
          alpha *= tex.a;
          // Decode sRGB canvas sprite to linear space before tinting & tonemapping
          col *= tex.rgb * tex.rgb;
        `
            : ''
        }
        ${
          sunLit
            ? `
          // Directional golden-hour rim lift on upper-right edge of billowing dust puffs
          float sunRim = clamp(vUv.y * 0.65 + vUv.x * 0.35, 0.0, 1.0);
          col = mix(col * 0.78, mix(col, uSunTint, 0.32), sunRim);
        `
            : ''
        }
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

export class VfxManager {
  public readonly group = new THREE.Group();

  // Dust billboard pool (1 draw call)
  private readonly _dustMesh: THREE.InstancedMesh;
  private readonly _dustMat: THREE.ShaderMaterial;
  private readonly _dustAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly _dustColorAttr: THREE.InstancedBufferAttribute;
  private readonly _dustActive = new Uint8Array(MAX_DUST);
  private readonly _dustAge = new Float32Array(MAX_DUST);
  private readonly _dustLife = new Float32Array(MAX_DUST);
  private readonly _dustPX = new Float32Array(MAX_DUST);
  private readonly _dustPY = new Float32Array(MAX_DUST);
  private readonly _dustPZ = new Float32Array(MAX_DUST);
  private readonly _dustVX = new Float32Array(MAX_DUST);
  private readonly _dustVY = new Float32Array(MAX_DUST);
  private readonly _dustVZ = new Float32Array(MAX_DUST);
  private readonly _dustStartScale = new Float32Array(MAX_DUST);
  private readonly _dustEndScale = new Float32Array(MAX_DUST);
  private readonly _dustRot = new Float32Array(MAX_DUST);
  private readonly _dustRotSpeed = new Float32Array(MAX_DUST);
  private readonly _dustMaxAlpha = new Float32Array(MAX_DUST);
  private _dustCursor = 0;

  // Spark streak pool (1 draw call)
  private readonly _sparkMesh: THREE.InstancedMesh;
  private readonly _sparkMat: THREE.ShaderMaterial;
  private readonly _sparkAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly _sparkColorAttr: THREE.InstancedBufferAttribute;
  private readonly _sparkActive = new Uint8Array(MAX_SPARKS);
  private readonly _sparkAge = new Float32Array(MAX_SPARKS);
  private readonly _sparkLife = new Float32Array(MAX_SPARKS);
  private readonly _sparkPX = new Float32Array(MAX_SPARKS);
  private readonly _sparkPY = new Float32Array(MAX_SPARKS);
  private readonly _sparkPZ = new Float32Array(MAX_SPARKS);
  private readonly _sparkVX = new Float32Array(MAX_SPARKS);
  private readonly _sparkVY = new Float32Array(MAX_SPARKS);
  private readonly _sparkVZ = new Float32Array(MAX_SPARKS);
  private _sparkCursor = 0;

  // Glass shatter shard pool (1 draw call)
  private readonly _shardMesh: THREE.InstancedMesh;
  private readonly _shardMat: THREE.MeshStandardMaterial;
  private readonly _shardActive = new Uint8Array(MAX_SHARDS);
  private readonly _shardAge = new Float32Array(MAX_SHARDS);
  private readonly _shardLife = new Float32Array(MAX_SHARDS);
  private readonly _shardPX = new Float32Array(MAX_SHARDS);
  private readonly _shardPY = new Float32Array(MAX_SHARDS);
  private readonly _shardPZ = new Float32Array(MAX_SHARDS);
  private readonly _shardVX = new Float32Array(MAX_SHARDS);
  private readonly _shardVY = new Float32Array(MAX_SHARDS);
  private readonly _shardVZ = new Float32Array(MAX_SHARDS);
  private readonly _shardQX = new Float32Array(MAX_SHARDS);
  private readonly _shardQY = new Float32Array(MAX_SHARDS);
  private readonly _shardQZ = new Float32Array(MAX_SHARDS);
  private readonly _shardQW = new Float32Array(MAX_SHARDS);
  private readonly _shardRX = new Float32Array(MAX_SHARDS);
  private readonly _shardRY = new Float32Array(MAX_SHARDS);
  private readonly _shardRZ = new Float32Array(MAX_SHARDS);
  private readonly _shardScale = new Float32Array(MAX_SHARDS);
  private _shardCursor = 0;

  // Shockwave rings pool (1 draw call)
  private readonly _ringMesh: THREE.InstancedMesh;
  private readonly _ringMat: THREE.ShaderMaterial;
  private readonly _ringAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly _ringColorAttr: THREE.InstancedBufferAttribute;
  private readonly _ringActive = new Uint8Array(MAX_SHOCKWAVES);
  private readonly _ringAge = new Float32Array(MAX_SHOCKWAVES);
  private readonly _ringLife = new Float32Array(MAX_SHOCKWAVES);
  private readonly _ringPX = new Float32Array(MAX_SHOCKWAVES);
  private readonly _ringPY = new Float32Array(MAX_SHOCKWAVES);
  private readonly _ringPZ = new Float32Array(MAX_SHOCKWAVES);
  private readonly _ringQX = new Float32Array(MAX_SHOCKWAVES);
  private readonly _ringQY = new Float32Array(MAX_SHOCKWAVES);
  private readonly _ringQZ = new Float32Array(MAX_SHOCKWAVES);
  private readonly _ringQW = new Float32Array(MAX_SHOCKWAVES);
  private readonly _ringMaxRadius = new Float32Array(MAX_SHOCKWAVES);
  private _ringCursor = 0;

  // Blast fireball flash pool (1 draw call)
  private readonly _fireMesh: THREE.InstancedMesh;
  private readonly _fireMat: THREE.ShaderMaterial;
  private readonly _fireAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly _fireColorAttr: THREE.InstancedBufferAttribute;
  private readonly _fireActive = new Uint8Array(MAX_FIREBALLS);
  private readonly _fireAge = new Float32Array(MAX_FIREBALLS);
  private readonly _fireLife = new Float32Array(MAX_FIREBALLS);
  private readonly _firePX = new Float32Array(MAX_FIREBALLS);
  private readonly _firePY = new Float32Array(MAX_FIREBALLS);
  private readonly _firePZ = new Float32Array(MAX_FIREBALLS);
  private readonly _fireMaxRadius = new Float32Array(MAX_FIREBALLS);
  private _fireCursor = 0;

  // Always-resident flash PointLight (0 intensity at rest -> zero shader recompile!)
  private readonly _flashLight: THREE.PointLight;
  private _flashTimer = 0;
  private _flashPeakIntensity = 620;
  private readonly _flashDuration = 0.25;

  // Placed charges + 4-channel laser fuse wires
  private readonly _chargesGroup = new THREE.Group();
  private readonly _chargeEntries = new Map<string, ChargeVisualEntry>();
  private readonly _fuseLines: THREE.Line[] = [];
  private readonly _fuseMaterials: THREE.LineBasicMaterial[] = [];
  private _pulseTime = 0;

  // Shared charge geometries/materials for low draw overhead & clean disposal
  private readonly _c4BodyGeo = new THREE.BoxGeometry(0.42, 0.2, 0.28);
  private readonly _c4BodyMat = new THREE.MeshStandardMaterial({
    color: 0x3b4238,
    roughness: 0.78,
    metalness: 0.12,
  });
  private readonly _shapedBarGeo = new THREE.BoxGeometry(0.72, 0.12, 0.16);
  private readonly _shapedBarMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    roughness: 0.3,
    metalness: 0.85,
  });
  private readonly _kickerCanGeo = new THREE.CylinderGeometry(0.16, 0.2, 0.42, 12);
  private readonly _kickerCanMat = new THREE.MeshStandardMaterial({
    color: 0xd97706,
    roughness: 0.38,
    metalness: 0.55,
  });
  private readonly _ledGeo = new THREE.SphereGeometry(0.065, 8, 8);
  private readonly _arrowShaftGeo = new THREE.CylinderGeometry(0.036, 0.036, 0.58, 8);
  private readonly _arrowHeadGeo = new THREE.ConeGeometry(0.12, 0.28, 10);

  // Pre-allocated scratch objects (ZERO per-frame heap allocations)
  private readonly _mat4 = new THREE.Matrix4();
  private readonly _pos = new THREE.Vector3();
  private readonly _quat = new THREE.Quaternion();
  private readonly _quat2 = new THREE.Quaternion();
  private readonly _euler = new THREE.Euler();
  private readonly _scale = new THREE.Vector3();
  private readonly _vec = new THREE.Vector3();
  private readonly _vec2 = new THREE.Vector3();
  private readonly _upY = new THREE.Vector3(0, 1, 0);
  private readonly _zAxis = new THREE.Vector3(0, 0, 1);
  private readonly _color = new THREE.Color();
  private readonly _color2 = new THREE.Color();
  private readonly _zeroScale = new THREE.Vector3(0, 0, 0);
  private readonly _channelPoints: Vec3[][] = [[], [], [], []];

  // Fast deterministic-ish PRNG for varied particle bursts
  private _rngState = 133791;

  constructor(scene: THREE.Scene, dustTexture: THREE.Texture) {
    this.group.name = 'vfx-group';
    scene.add(this.group);

    this._arrowShaftGeo.translate(0, 0.29, 0);
    this._arrowHeadGeo.translate(0, 0.72, 0);

    // 1. Dust Plume Pool
    const dustGeo = new THREE.PlaneGeometry(1, 1);
    this._dustAlphaAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DUST), 1);
    this._dustColorAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DUST * 3), 3);
    dustGeo.setAttribute('aAlpha', this._dustAlphaAttr);
    dustGeo.setAttribute('aColor', this._dustColorAttr);
    this._dustMat = makeInstancedAlphaShaderMaterial({ map: dustTexture, sunLit: true });
    this._dustMesh = new THREE.InstancedMesh(dustGeo, this._dustMat, MAX_DUST);
    this._dustMesh.frustumCulled = false;
    this._dustMesh.renderOrder = 6;
    this._dustMesh.count = MAX_DUST;
    this.group.add(this._dustMesh);

    // 2. Spark Pool
    const sparkGeo = new THREE.BoxGeometry(0.055, 1.0, 0.055);
    this._sparkAlphaAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SPARKS), 1);
    this._sparkColorAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SPARKS * 3), 3);
    sparkGeo.setAttribute('aAlpha', this._sparkAlphaAttr);
    sparkGeo.setAttribute('aColor', this._sparkColorAttr);
    this._sparkMat = makeInstancedAlphaShaderMaterial({ additive: true });
    this._sparkMesh = new THREE.InstancedMesh(sparkGeo, this._sparkMat, MAX_SPARKS);
    this._sparkMesh.frustumCulled = false;
    this._sparkMesh.renderOrder = 8;
    this._sparkMesh.count = MAX_SPARKS;
    this.group.add(this._sparkMesh);

    // 3. Glass Shard Pool
    const shardGeo = new THREE.BoxGeometry(0.28, 0.34, 0.03);
    this._shardMat = new THREE.MeshStandardMaterial({
      color: 0x8cc6db,
      roughness: 0.1,
      metalness: 0.3,
      transparent: true,
      opacity: 0.76,
      envMapIntensity: 1.5,
    });
    this._shardMesh = new THREE.InstancedMesh(shardGeo, this._shardMat, MAX_SHARDS);
    this._shardMesh.frustumCulled = false;
    this._shardMesh.count = MAX_SHARDS;
    this.group.add(this._shardMesh);

    // 4. Shockwave Rings Pool
    const ringGeo = new THREE.RingGeometry(0.76, 1.0, 32);
    this._ringAlphaAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SHOCKWAVES), 1);
    this._ringColorAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SHOCKWAVES * 3), 3);
    ringGeo.setAttribute('aAlpha', this._ringAlphaAttr);
    ringGeo.setAttribute('aColor', this._ringColorAttr);
    this._ringMat = makeInstancedAlphaShaderMaterial({ additive: true });
    this._ringMesh = new THREE.InstancedMesh(ringGeo, this._ringMat, MAX_SHOCKWAVES);
    this._ringMesh.frustumCulled = false;
    this._ringMesh.renderOrder = 7;
    this._ringMesh.count = MAX_SHOCKWAVES;
    this.group.add(this._ringMesh);

    // 5. Blast Fireball Pool
    const fireGeo = new THREE.IcosahedronGeometry(1, 2);
    this._fireAlphaAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_FIREBALLS), 1);
    this._fireColorAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_FIREBALLS * 3), 3);
    fireGeo.setAttribute('aAlpha', this._fireAlphaAttr);
    fireGeo.setAttribute('aColor', this._fireColorAttr);
    this._fireMat = makeInstancedAlphaShaderMaterial({ additive: true });
    this._fireMesh = new THREE.InstancedMesh(fireGeo, this._fireMat, MAX_FIREBALLS);
    this._fireMesh.frustumCulled = false;
    this._fireMesh.renderOrder = 9;
    this._fireMesh.count = MAX_FIREBALLS;
    this.group.add(this._fireMesh);

    // 6. Resident blast flash point light
    this._flashLight = new THREE.PointLight(0xffb454, 0, 58, 2);
    this.group.add(this._flashLight);

    // 7. Placed charges & 4-channel laser fuse lines
    this.group.add(this._chargesGroup);
    for (let ch = 0; ch < 4; ch++) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(64 * 3), 3));
      geo.setDrawRange(0, 0);
      const mat = new THREE.LineBasicMaterial({
        color: CHANNEL_META[ch].colorHex,
        transparent: true,
        opacity: 0.85,
        depthTest: false,
      });
      const line = new THREE.Line(geo, mat);
      line.frustumCulled = false;
      line.renderOrder = 11;
      line.visible = false;
      this._fuseLines.push(line);
      this._fuseMaterials.push(mat);
      this.group.add(line);
    }

    this.clearTransient();
  }

  private _rand(): number {
    let x = this._rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this._rngState = x >>> 0;
    return this._rngState / 4294967295;
  }

  private _randRange(min: number, max: number): number {
    return min + (max - min) * this._rand();
  }

  public spawnBlast(event: BlastEvent): void {
    const { position: pos, direction: dir, type, radius } = event;
    const isShaped = type === 'shaped';
    const isKicker = type === 'kicker';

    // 1. Flash PointLight impulse
    this._flashLight.position.set(pos.x, pos.y + 0.5, pos.z);
    this._flashLight.color.setHex(isShaped ? 0xbce6ff : isKicker ? 0xffd26b : 0xffa64d);
    this._flashPeakIntensity = isShaped ? 460 : 620;
    this._flashLight.intensity = this._flashPeakIntensity;
    this._flashTimer = this._flashDuration;

    // 2. Fiery flash sphere
    this._spawnFireball(
      pos.x,
      pos.y,
      pos.z,
      isShaped ? 1.55 : isKicker ? 2.4 : Math.max(2.6, radius * 1.15),
      isShaped ? 0.2 : 0.34,
      isShaped ? 0xdff5ff : 0xffb347
    );

    // 3. Expanding shockwave ring
    this._vec.set(dir.x, dir.y, dir.z);
    if (isKicker && this._vec.lengthSq() > 0.01) {
      this._vec.normalize();
      this._quat.setFromUnitVectors(this._zAxis, this._vec);
    } else {
      // Horizontal shockwave ring
      this._quat.setFromAxisAngle(this._vec2.set(1, 0, 0), Math.PI * 0.5);
    }
    this._spawnShockwave(
      pos.x,
      Math.max(0.22, pos.y),
      pos.z,
      this._quat,
      isShaped ? 3.2 : isKicker ? 5.2 : Math.max(6.2, radius * 2.8),
      isShaped ? 0.24 : 0.42,
      isShaped ? 0x7dd3fc : isKicker ? 0xfacc15 : 0xffe0b0
    );

    // 4. Steel-cutting spark shower
    const sparkCount = isShaped ? 52 : isKicker ? 36 : 28;
    const dirValid = this._vec.lengthSq() > 0.01;
    if (dirValid) this._vec.normalize();

    for (let i = 0; i < sparkCount; i++) {
      let vx: number, vy: number, vz: number;
      if (isKicker && dirValid) {
        const speed = this._randRange(12, 26);
        vx = this._vec.x * speed + this._randRange(-6, 6);
        vy = this._vec.y * speed + this._randRange(-3, 7);
        vz = this._vec.z * speed + this._randRange(-6, 6);
      } else {
        const theta = this._randRange(0, Math.PI * 2);
        const phi = this._randRange(-0.25, 0.9);
        const speed = this._randRange(isShaped ? 14 : 9, isShaped ? 30 : 22);
        const cp = Math.cos(phi);
        vx = Math.cos(theta) * cp * speed;
        vy = Math.sin(phi) * speed + 3.0;
        vz = Math.sin(theta) * cp * speed;
      }

      const colorHex = isShaped
        ? this._rand() > 0.45
          ? 0xffffff
          : 0x7dd3fc
        : this._rand() > 0.35
          ? 0xffd27d
          : 0xff7b29;

      this._spawnSpark(
        pos.x + this._randRange(-0.2, 0.2),
        pos.y + this._randRange(-0.15, 0.2),
        pos.z + this._randRange(-0.2, 0.2),
        vx,
        vy,
        vz,
        this._randRange(0.28, isShaped ? 0.72 : 0.56),
        colorHex
      );
    }

    // 5. Billowing sunlit dust plume
    const dustCount = isShaped ? 6 : isKicker ? 16 : 22;
    for (let i = 0; i < dustCount; i++) {
      const ang = this._randRange(0, Math.PI * 2);
      const rad = this._randRange(0.2, Math.max(0.8, radius * 0.65));
      let vx = Math.cos(ang) * this._randRange(1.2, 4.8);
      let vy = this._randRange(1.6, 5.2);
      let vz = Math.sin(ang) * this._randRange(1.2, 4.8);

      if (isKicker && dirValid) {
        const push = this._randRange(4.0, 10.5);
        vx += this._vec.x * push;
        vy += this._vec.y * push * 0.5;
        vz += this._vec.z * push;
      }

      const mixTone = this._rand();
      this._color.setHex(0xd6c7b4).lerp(this._color2.setHex(0xa89984), mixTone);

      this._spawnDust(
        pos.x + Math.cos(ang) * rad,
        Math.max(0.35, pos.y + this._randRange(-0.2, 0.5)),
        pos.z + Math.sin(ang) * rad,
        vx,
        vy,
        vz,
        this._randRange(1.4, 2.5),
        this._randRange(5.2, isShaped ? 6.0 : 9.4),
        this._randRange(2.2, 4.4),
        this._randRange(0.45, 0.72),
        this._color
      );
    }
  }

  public spawnImpactDust(position: Vec3, intensity: number, material: MaterialType): void {
    const clamped = Math.max(0.1, Math.min(1.5, intensity));
    const count = Math.max(1, Math.min(8, Math.round(clamped * 4.5)));

    let hexA = 0xd6c7b4;
    let hexB = 0xa89984;
    if (material === 'brick') {
      hexA = 0xc99278;
      hexB = 0x9e6c56;
    } else if (material === 'steel' || material === 'craneYellow') {
      hexA = 0x8e8982;
      hexB = 0x5c5854;
    } else if (material === 'glass') {
      hexA = 0xd7ebf2;
      hexB = 0x9fc2cf;
    }

    for (let i = 0; i < count; i++) {
      const ang = this._randRange(0, Math.PI * 2);
      const speed = this._randRange(0.8, 3.4) * clamped;
      this._color.setHex(hexA).lerp(this._color2.setHex(hexB), this._rand());

      this._spawnDust(
        position.x + this._randRange(-0.5, 0.5),
        Math.max(0.25, position.y + this._randRange(0, 0.3)),
        position.z + this._randRange(-0.5, 0.5),
        Math.cos(ang) * speed,
        this._randRange(0.9, 2.8) * clamped,
        Math.sin(ang) * speed,
        this._randRange(0.9, 1.8) * Math.sqrt(clamped),
        this._randRange(3.4, 6.2) * Math.sqrt(clamped),
        this._randRange(1.8, 3.6),
        this._randRange(0.28, 0.52) * Math.min(1, clamped),
        this._color
      );
    }

    if ((material === 'steel' || material === 'craneYellow') && clamped > 0.45) {
      const sparkCount = Math.min(10, Math.round(clamped * 6));
      for (let i = 0; i < sparkCount; i++) {
        this._spawnSpark(
          position.x,
          Math.max(0.2, position.y),
          position.z,
          this._randRange(-7, 7),
          this._randRange(2, 9),
          this._randRange(-7, 7),
          this._randRange(0.22, 0.42),
          0xffd27d
        );
      }
    }
  }

  public spawnGlassShatter(position: Vec3, halfExtents: Vec3, quat: Quat): void {
    this._quat.set(quat.x, quat.y, quat.z, quat.w);
    const shardCount = 14;
    for (let i = 0; i < shardCount; i++) {
      this._vec.set(
        this._randRange(-halfExtents.x * 0.85, halfExtents.x * 0.85),
        this._randRange(-halfExtents.y * 0.85, halfExtents.y * 0.85),
        this._randRange(-halfExtents.z * 0.85, halfExtents.z * 0.85)
      );
      this._vec.applyQuaternion(this._quat);

      const idx = this._shardCursor;
      this._shardCursor = (this._shardCursor + 1) % MAX_SHARDS;

      this._shardActive[idx] = 1;
      this._shardAge[idx] = 0;
      this._shardLife[idx] = this._randRange(1.8, 3.2);
      this._shardPX[idx] = position.x + this._vec.x;
      this._shardPY[idx] = Math.max(0.2, position.y + this._vec.y);
      this._shardPZ[idx] = position.z + this._vec.z;
      this._shardVX[idx] = this._randRange(-5.5, 5.5);
      this._shardVY[idx] = this._randRange(0.8, 5.2);
      this._shardVZ[idx] = this._randRange(-5.5, 5.5);
      this._shardQX[idx] = this._randRange(-1, 1);
      this._shardQY[idx] = this._randRange(-1, 1);
      this._shardQZ[idx] = this._randRange(-1, 1);
      this._shardQW[idx] = 1;
      const qLen = Math.hypot(
        this._shardQX[idx],
        this._shardQY[idx],
        this._shardQZ[idx],
        this._shardQW[idx]
      );
      this._shardQX[idx] /= qLen;
      this._shardQY[idx] /= qLen;
      this._shardQZ[idx] /= qLen;
      this._shardQW[idx] /= qLen;
      this._shardRX[idx] = this._randRange(-12, 12);
      this._shardRY[idx] = this._randRange(-12, 12);
      this._shardRZ[idx] = this._randRange(-12, 12);
      this._shardScale[idx] = this._randRange(0.55, 1.35);
    }

    this.spawnImpactDust(position, 0.35, 'glass');
  }

  public syncPlacedCharges(
    charges: PlacedCharge[],
    getMemberTransform: (id: number) => { pos: Vec3; quat: Quat } | null,
    showFuseWires: boolean
  ): void {
    const liveIds = new Set<string>();
    for (let ch = 0; ch < 4; ch++) {
      this._channelPoints[ch].length = 0;
    }

    for (let i = 0; i < charges.length; i++) {
      const c = charges[i];
      if (c.detonated) continue;
      liveIds.add(c.id);

      let entry = this._chargeEntries.get(c.id);
      const needsRebuild =
        !entry ||
        entry.type !== c.type ||
        entry.channel !== c.channel ||
        entry.flipDirection !== Boolean(c.flipDirection);

      if (needsRebuild) {
        if (entry) {
          this._chargesGroup.remove(entry.group);
          entry.ledMat.dispose();
          entry.arrowMat?.dispose();
        }
        entry = this._createChargeVisual(c);
        this._chargeEntries.set(c.id, entry);
        this._chargesGroup.add(entry.group);
      }

      const memberTf = getMemberTransform(c.memberId);
      if (!memberTf || !entry) {
        if (entry) entry.group.visible = false;
        continue;
      }

      this._quat.set(memberTf.quat.x, memberTf.quat.y, memberTf.quat.z, memberTf.quat.w);
      this._vec.set(c.localOffset.x, c.localOffset.y, c.localOffset.z).applyQuaternion(this._quat);
      const wx = memberTf.pos.x + this._vec.x;
      const wy = memberTf.pos.y + this._vec.y;
      const wz = memberTf.pos.z + this._vec.z;

      this._vec2.set(c.localNormal.x, c.localNormal.y, c.localNormal.z);
      if (this._vec2.lengthSq() < 0.0001) {
        this._vec2.set(0, 1, 0);
      }
      this._vec2.normalize().applyQuaternion(this._quat);

      entry.group.visible = true;
      entry.group.position.set(wx + this._vec2.x * 0.11, wy + this._vec2.y * 0.11, wz + this._vec2.z * 0.11);
      entry.group.quaternion.setFromUnitVectors(this._zAxis, this._vec2);

      // Update channel wire point list
      if (showFuseWires) {
        this._channelPoints[c.channel].push({
          x: wx + this._vec2.x * 0.24,
          y: wy + this._vec2.y * 0.24,
          z: wz + this._vec2.z * 0.24,
        });
      }
    }

    // Remove stale charge visuals
    this._chargeEntries.forEach((entry, id) => {
      if (!liveIds.has(id)) {
        this._chargesGroup.remove(entry.group);
        entry.ledMat.dispose();
        entry.arrowMat?.dispose();
        this._chargeEntries.delete(id);
      }
    });

    // Update 4-channel laser fuse lines
    for (let ch = 0; ch < 4; ch++) {
      const line = this._fuseLines[ch];
      const pts = this._channelPoints[ch];
      if (!showFuseWires || pts.length < 2) {
        line.visible = false;
        line.geometry.setDrawRange(0, 0);
        continue;
      }

      let posAttr = line.geometry.getAttribute('position') as THREE.BufferAttribute;
      if (pts.length * 3 > posAttr.array.length) {
        const nextArr = new Float32Array(pts.length * 2 * 3);
        posAttr = new THREE.BufferAttribute(nextArr, 3);
        line.geometry.setAttribute('position', posAttr);
      }

      const arr = posAttr.array as Float32Array;
      for (let k = 0; k < pts.length; k++) {
        arr[k * 3] = pts[k].x;
        arr[k * 3 + 1] = pts[k].y;
        arr[k * 3 + 2] = pts[k].z;
      }
      posAttr.needsUpdate = true;
      line.geometry.setDrawRange(0, pts.length);
      line.visible = true;
    }
  }

  private _createChargeVisual(charge: PlacedCharge): ChargeVisualEntry {
    const grp = new THREE.Group();
    const channelHex = CHANNEL_META[charge.channel].colorHex;
    const ledMat = new THREE.MeshBasicMaterial({ color: channelHex });

    if (charge.type === 'c4') {
      const body = new THREE.Mesh(this._c4BodyGeo, this._c4BodyMat);
      grp.add(body);
      const led = new THREE.Mesh(this._ledGeo, ledMat);
      led.position.set(0.11, 0.04, 0.14);
      grp.add(led);
    } else if (charge.type === 'shaped') {
      const bar = new THREE.Mesh(this._shapedBarGeo, this._shapedBarMat);
      grp.add(bar);
      const strip = new THREE.Mesh(this._ledGeo, ledMat);
      strip.scale.set(4.5, 0.45, 0.55);
      strip.position.set(0, 0, 0.09);
      grp.add(strip);
    } else {
      // Directional kicker canister + push direction arrow (depthTest disabled so thrust is always legible)
      const can = new THREE.Mesh(this._kickerCanGeo, this._kickerCanMat);
      can.rotation.x = Math.PI * 0.5;
      grp.add(can);
      const led = new THREE.Mesh(this._ledGeo, ledMat);
      led.position.set(0, 0.14, 0.22);
      grp.add(led);

      const arrowMat = new THREE.MeshBasicMaterial({
        color: channelHex,
        depthTest: false,
        transparent: true,
        opacity: 0.92,
      });
      const arrowGrp = new THREE.Group();
      const shaft = new THREE.Mesh(this._arrowShaftGeo, arrowMat);
      const head = new THREE.Mesh(this._arrowHeadGeo, arrowMat);
      shaft.renderOrder = 10;
      head.renderOrder = 10;
      arrowGrp.add(shaft);
      arrowGrp.add(head);
      // In charge local space, +Z is outward surface normal; push is -Z unless flipped
      if (charge.flipDirection) {
        arrowGrp.rotation.x = Math.PI * 0.5;
      } else {
        arrowGrp.rotation.x = -Math.PI * 0.5;
      }
      arrowGrp.position.set(0, 0, charge.flipDirection ? 0.24 : -0.02);
      grp.add(arrowGrp);

      return {
        group: grp,
        type: charge.type,
        channel: charge.channel,
        ledMat,
        arrowMat,
        localOffset: { ...charge.localOffset },
        localNormal: { ...charge.localNormal },
        flipDirection: Boolean(charge.flipDirection),
      };
    }

    // Also store color meta reference check (satisfies CHARGE_CATALOG typing cleanly)
    if (!CHARGE_CATALOG[charge.type]) {
      grp.visible = false;
    }

    return {
      group: grp,
      type: charge.type,
      channel: charge.channel,
      ledMat,
      localOffset: { ...charge.localOffset },
      localNormal: { ...charge.localNormal },
      flipDirection: Boolean(charge.flipDirection),
    };
  }

  public update(dt: number, camera: THREE.Camera): void {
    const step = Math.min(dt, 0.05);
    this._pulseTime += step;

    // Blink charge LEDs and gently breathe fuse wire opacity
    const blink = 0.5 + 0.5 * Math.sin(this._pulseTime * 9.5);
    this._chargeEntries.forEach((entry) => {
      const base = CHANNEL_META[entry.channel].colorHex;
      entry.ledMat.color.setHex(base);
      if (blink > 0.72) {
        entry.ledMat.color.lerp(this._color.setHex(0xffffff), 0.55);
      }
    });
    for (let ch = 0; ch < 4; ch++) {
      this._fuseMaterials[ch].opacity = 0.62 + 0.26 * Math.sin(this._pulseTime * 4.5 + ch * 1.1);
    }

    // Update flash PointLight decay
    if (this._flashTimer > 0) {
      this._flashTimer = Math.max(0, this._flashTimer - step);
      const t = this._flashTimer / this._flashDuration;
      this._flashLight.intensity = this._flashPeakIntensity * t * t;
    } else {
      this._flashLight.intensity = 0;
    }

    // Update dust billows (camera-facing billboard quads)
    const camQuat = camera.quaternion;
    const dustAlphas = this._dustAlphaAttr.array as Float32Array;
    for (let i = 0; i < MAX_DUST; i++) {
      if (!this._dustActive[i]) {
        dustAlphas[i] = 0;
        continue;
      }
      this._dustAge[i] += step;
      if (this._dustAge[i] >= this._dustLife[i]) {
        this._dustActive[i] = 0;
        dustAlphas[i] = 0;
        this._mat4.compose(this._pos.set(0, -1000, 0), this._quat.identity(), this._zeroScale);
        this._dustMesh.setMatrixAt(i, this._mat4);
        continue;
      }

      const lifeT = this._dustAge[i] / this._dustLife[i];
      const drag = Math.exp(-step * 1.45);
      this._dustVX[i] *= drag;
      this._dustVZ[i] *= drag;
      this._dustVY[i] = this._dustVY[i] * Math.exp(-step * 0.9) + 0.55 * step; // buoyant rise

      this._dustPX[i] += this._dustVX[i] * step;
      this._dustPY[i] += this._dustVY[i] * step;
      this._dustPZ[i] += this._dustVZ[i] * step;
      this._dustRot[i] += this._dustRotSpeed[i] * step;

      // Rapid initial expansion, smooth late billowing
      const sizeEase = 1 - Math.pow(1 - lifeT, 2.3);
      const s =
        this._dustStartScale[i] + (this._dustEndScale[i] - this._dustStartScale[i]) * sizeEase;

      // Smooth fade-in then long organic fade-out
      const fadeIn = Math.min(1, lifeT / 0.08);
      const fadeOut = Math.pow(1 - lifeT, 1.55);
      dustAlphas[i] = this._dustMaxAlpha[i] * fadeIn * fadeOut;

      this._quat2.setFromAxisAngle(this._zAxis, this._dustRot[i]);
      this._quat.copy(camQuat).multiply(this._quat2);
      this._pos.set(this._dustPX[i], this._dustPY[i], this._dustPZ[i]);
      this._scale.set(s, s, 1);
      this._mat4.compose(this._pos, this._quat, this._scale);
      this._dustMesh.setMatrixAt(i, this._mat4);
    }
    this._dustMesh.instanceMatrix.needsUpdate = true;
    this._dustAlphaAttr.needsUpdate = true;
    this._dustColorAttr.needsUpdate = true;

    // Update steel-cutting spark streaks
    const sparkAlphas = this._sparkAlphaAttr.array as Float32Array;
    for (let i = 0; i < MAX_SPARKS; i++) {
      if (!this._sparkActive[i]) {
        sparkAlphas[i] = 0;
        continue;
      }
      this._sparkAge[i] += step;
      if (this._sparkAge[i] >= this._sparkLife[i]) {
        this._sparkActive[i] = 0;
        sparkAlphas[i] = 0;
        this._mat4.compose(this._pos.set(0, -1000, 0), this._quat.identity(), this._zeroScale);
        this._sparkMesh.setMatrixAt(i, this._mat4);
        continue;
      }

      const lifeT = this._sparkAge[i] / this._sparkLife[i];
      this._sparkVY[i] += GRAVITY * step;
      const drag = Math.exp(-step * 1.15);
      this._sparkVX[i] *= drag;
      this._sparkVZ[i] *= drag;
      this._sparkPX[i] += this._sparkVX[i] * step;
      this._sparkPY[i] += this._sparkVY[i] * step;
      this._sparkPZ[i] += this._sparkVZ[i] * step;

      if (this._sparkPY[i] < 0.04) {
        this._sparkPY[i] = 0.04;
        this._sparkVY[i] *= -0.35;
        this._sparkVX[i] *= 0.6;
        this._sparkVZ[i] *= 0.6;
      }

      this._vec.set(this._sparkVX[i], this._sparkVY[i], this._sparkVZ[i]);
      const speed = this._vec.length();
      if (speed > 0.01) {
        this._vec.multiplyScalar(1 / speed);
        this._quat.setFromUnitVectors(this._upY, this._vec);
      } else {
        this._quat.identity();
      }
      const streakLen = Math.max(0.18, Math.min(1.65, speed * 0.065));
      this._pos.set(this._sparkPX[i], this._sparkPY[i], this._sparkPZ[i]);
      this._scale.set(1, streakLen, 1);
      this._mat4.compose(this._pos, this._quat, this._scale);
      this._sparkMesh.setMatrixAt(i, this._mat4);
      sparkAlphas[i] = (1 - lifeT) * (1 - lifeT);
    }
    this._sparkMesh.instanceMatrix.needsUpdate = true;
    this._sparkAlphaAttr.needsUpdate = true;
    this._sparkColorAttr.needsUpdate = true;

    // Update tumbling glass shards
    let shardDirty = false;
    for (let i = 0; i < MAX_SHARDS; i++) {
      if (!this._shardActive[i]) continue;
      shardDirty = true;
      this._shardAge[i] += step;
      if (this._shardAge[i] >= this._shardLife[i]) {
        this._shardActive[i] = 0;
        this._mat4.compose(this._pos.set(0, -1000, 0), this._quat.identity(), this._zeroScale);
        this._shardMesh.setMatrixAt(i, this._mat4);
        continue;
      }

      const lifeT = this._shardAge[i] / this._shardLife[i];
      this._shardVY[i] += GRAVITY * step;
      this._shardPX[i] += this._shardVX[i] * step;
      this._shardPY[i] += this._shardVY[i] * step;
      this._shardPZ[i] += this._shardVZ[i] * step;

      if (this._shardPY[i] < 0.05) {
        this._shardPY[i] = 0.05;
        this._shardVY[i] *= -0.28;
        this._shardVX[i] *= 0.62;
        this._shardVZ[i] *= 0.62;
        this._shardRX[i] *= 0.7;
        this._shardRY[i] *= 0.7;
        this._shardRZ[i] *= 0.7;
      }

      this._quat.set(this._shardQX[i], this._shardQY[i], this._shardQZ[i], this._shardQW[i]);
      this._quat2.setFromEuler(
        this._euler.set(this._shardRX[i] * step, this._shardRY[i] * step, this._shardRZ[i] * step)
      );
      this._quat.multiply(this._quat2).normalize();
      this._shardQX[i] = this._quat.x;
      this._shardQY[i] = this._quat.y;
      this._shardQZ[i] = this._quat.z;
      this._shardQW[i] = this._quat.w;

      const shrink = lifeT > 0.72 ? 1 - (lifeT - 0.72) / 0.28 : 1;
      const sc = this._shardScale[i] * shrink;
      this._pos.set(this._shardPX[i], this._shardPY[i], this._shardPZ[i]);
      this._scale.set(sc, sc, sc);
      this._mat4.compose(this._pos, this._quat, this._scale);
      this._shardMesh.setMatrixAt(i, this._mat4);
    }
    if (shardDirty) {
      this._shardMesh.instanceMatrix.needsUpdate = true;
    }

    // Update shockwave rings
    const ringAlphas = this._ringAlphaAttr.array as Float32Array;
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      if (!this._ringActive[i]) {
        ringAlphas[i] = 0;
        continue;
      }
      this._ringAge[i] += step;
      if (this._ringAge[i] >= this._ringLife[i]) {
        this._ringActive[i] = 0;
        ringAlphas[i] = 0;
        this._mat4.compose(this._pos.set(0, -1000, 0), this._quat.identity(), this._zeroScale);
        this._ringMesh.setMatrixAt(i, this._mat4);
        continue;
      }
      const lifeT = this._ringAge[i] / this._ringLife[i];
      const ease = 1 - Math.pow(1 - lifeT, 2.8);
      const r = 0.4 + this._ringMaxRadius[i] * ease;
      this._pos.set(this._ringPX[i], this._ringPY[i], this._ringPZ[i]);
      this._quat.set(this._ringQX[i], this._ringQY[i], this._ringQZ[i], this._ringQW[i]);
      this._scale.set(r, r, 1);
      this._mat4.compose(this._pos, this._quat, this._scale);
      this._ringMesh.setMatrixAt(i, this._mat4);
      ringAlphas[i] = (1 - lifeT) * (1 - lifeT) * 0.85;
    }
    this._ringMesh.instanceMatrix.needsUpdate = true;
    this._ringAlphaAttr.needsUpdate = true;
    this._ringColorAttr.needsUpdate = true;

    // Update fireball flash spheres
    const fireAlphas = this._fireAlphaAttr.array as Float32Array;
    for (let i = 0; i < MAX_FIREBALLS; i++) {
      if (!this._fireActive[i]) {
        fireAlphas[i] = 0;
        continue;
      }
      this._fireAge[i] += step;
      if (this._fireAge[i] >= this._fireLife[i]) {
        this._fireActive[i] = 0;
        fireAlphas[i] = 0;
        this._mat4.compose(this._pos.set(0, -1000, 0), this._quat.identity(), this._zeroScale);
        this._fireMesh.setMatrixAt(i, this._mat4);
        continue;
      }
      const lifeT = this._fireAge[i] / this._fireLife[i];
      const r = this._fireMaxRadius[i] * (0.28 + 0.72 * Math.sqrt(lifeT));
      this._pos.set(this._firePX[i], this._firePY[i], this._firePZ[i]);
      this._quat.identity();
      this._scale.set(r, r, r);
      this._mat4.compose(this._pos, this._quat, this._scale);
      this._fireMesh.setMatrixAt(i, this._mat4);
      fireAlphas[i] = Math.pow(1 - lifeT, 1.8) * 0.92;
    }
    this._fireMesh.instanceMatrix.needsUpdate = true;
    this._fireAlphaAttr.needsUpdate = true;
    this._fireColorAttr.needsUpdate = true;
  }

  public clearTransient(): void {
    this._dustActive.fill(0);
    this._sparkActive.fill(0);
    this._shardActive.fill(0);
    this._ringActive.fill(0);
    this._fireActive.fill(0);
    this._flashTimer = 0;
    this._flashLight.intensity = 0;

    this._pos.set(0, -1000, 0);
    this._quat.identity();
    this._mat4.compose(this._pos, this._quat, this._zeroScale);

    const dustAlphas = this._dustAlphaAttr.array as Float32Array;
    for (let i = 0; i < MAX_DUST; i++) {
      dustAlphas[i] = 0;
      this._dustMesh.setMatrixAt(i, this._mat4);
    }
    this._dustMesh.instanceMatrix.needsUpdate = true;
    this._dustAlphaAttr.needsUpdate = true;

    const sparkAlphas = this._sparkAlphaAttr.array as Float32Array;
    for (let i = 0; i < MAX_SPARKS; i++) {
      sparkAlphas[i] = 0;
      this._sparkMesh.setMatrixAt(i, this._mat4);
    }
    this._sparkMesh.instanceMatrix.needsUpdate = true;
    this._sparkAlphaAttr.needsUpdate = true;

    for (let i = 0; i < MAX_SHARDS; i++) {
      this._shardMesh.setMatrixAt(i, this._mat4);
    }
    this._shardMesh.instanceMatrix.needsUpdate = true;

    const ringAlphas = this._ringAlphaAttr.array as Float32Array;
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      ringAlphas[i] = 0;
      this._ringMesh.setMatrixAt(i, this._mat4);
    }
    this._ringMesh.instanceMatrix.needsUpdate = true;
    this._ringAlphaAttr.needsUpdate = true;

    const fireAlphas = this._fireAlphaAttr.array as Float32Array;
    for (let i = 0; i < MAX_FIREBALLS; i++) {
      fireAlphas[i] = 0;
      this._fireMesh.setMatrixAt(i, this._mat4);
    }
    this._fireMesh.instanceMatrix.needsUpdate = true;
    this._fireAlphaAttr.needsUpdate = true;
  }

  private _spawnDust(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    startScale: number,
    endScale: number,
    life: number,
    maxAlpha: number,
    color: THREE.Color
  ): void {
    const idx = this._dustCursor;
    this._dustCursor = (this._dustCursor + 1) % MAX_DUST;
    this._dustActive[idx] = 1;
    this._dustAge[idx] = 0;
    this._dustLife[idx] = life;
    this._dustPX[idx] = x;
    this._dustPY[idx] = y;
    this._dustPZ[idx] = z;
    this._dustVX[idx] = vx;
    this._dustVY[idx] = vy;
    this._dustVZ[idx] = vz;
    this._dustStartScale[idx] = startScale;
    this._dustEndScale[idx] = endScale;
    this._dustRot[idx] = this._randRange(0, Math.PI * 2);
    this._dustRotSpeed[idx] = this._randRange(-0.55, 0.55);
    this._dustMaxAlpha[idx] = maxAlpha;

    const cArr = this._dustColorAttr.array as Float32Array;
    cArr[idx * 3] = color.r;
    cArr[idx * 3 + 1] = color.g;
    cArr[idx * 3 + 2] = color.b;
  }

  private _spawnSpark(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    hex: number
  ): void {
    const idx = this._sparkCursor;
    this._sparkCursor = (this._sparkCursor + 1) % MAX_SPARKS;
    this._sparkActive[idx] = 1;
    this._sparkAge[idx] = 0;
    this._sparkLife[idx] = life;
    this._sparkPX[idx] = x;
    this._sparkPY[idx] = y;
    this._sparkPZ[idx] = z;
    this._sparkVX[idx] = vx;
    this._sparkVY[idx] = vy;
    this._sparkVZ[idx] = vz;

    this._color.setHex(hex);
    const cArr = this._sparkColorAttr.array as Float32Array;
    cArr[idx * 3] = this._color.r;
    cArr[idx * 3 + 1] = this._color.g;
    cArr[idx * 3 + 2] = this._color.b;
  }

  private _spawnShockwave(
    x: number,
    y: number,
    z: number,
    quat: THREE.Quaternion,
    maxRadius: number,
    life: number,
    hex: number
  ): void {
    const idx = this._ringCursor;
    this._ringCursor = (this._ringCursor + 1) % MAX_SHOCKWAVES;
    this._ringActive[idx] = 1;
    this._ringAge[idx] = 0;
    this._ringLife[idx] = life;
    this._ringPX[idx] = x;
    this._ringPY[idx] = y;
    this._ringPZ[idx] = z;
    this._ringQX[idx] = quat.x;
    this._ringQY[idx] = quat.y;
    this._ringQZ[idx] = quat.z;
    this._ringQW[idx] = quat.w;
    this._ringMaxRadius[idx] = maxRadius;

    this._color.setHex(hex);
    const cArr = this._ringColorAttr.array as Float32Array;
    cArr[idx * 3] = this._color.r;
    cArr[idx * 3 + 1] = this._color.g;
    cArr[idx * 3 + 2] = this._color.b;
  }

  private _spawnFireball(
    x: number,
    y: number,
    z: number,
    maxRadius: number,
    life: number,
    hex: number
  ): void {
    const idx = this._fireCursor;
    this._fireCursor = (this._fireCursor + 1) % MAX_FIREBALLS;
    this._fireActive[idx] = 1;
    this._fireAge[idx] = 0;
    this._fireLife[idx] = life;
    this._firePX[idx] = x;
    this._firePY[idx] = y;
    this._firePZ[idx] = z;
    this._fireMaxRadius[idx] = maxRadius;

    this._color.setHex(hex);
    const cArr = this._fireColorAttr.array as Float32Array;
    cArr[idx * 3] = this._color.r;
    cArr[idx * 3 + 1] = this._color.g;
    cArr[idx * 3 + 2] = this._color.b;
  }

  public dispose(): void {
    this._dustMesh.geometry.dispose();
    this._dustMat.dispose();
    this._sparkMesh.geometry.dispose();
    this._sparkMat.dispose();
    this._shardMesh.geometry.dispose();
    this._shardMat.dispose();
    this._ringMesh.geometry.dispose();
    this._ringMat.dispose();
    this._fireMesh.geometry.dispose();
    this._fireMat.dispose();

    for (let ch = 0; ch < this._fuseLines.length; ch++) {
      this._fuseLines[ch].geometry.dispose();
      this._fuseMaterials[ch].dispose();
    }

    this._chargeEntries.forEach((entry) => {
      entry.ledMat.dispose();
      entry.arrowMat?.dispose();
    });
    this._chargeEntries.clear();

    this._c4BodyGeo.dispose();
    this._c4BodyMat.dispose();
    this._shapedBarGeo.dispose();
    this._shapedBarMat.dispose();
    this._kickerCanGeo.dispose();
    this._kickerCanMat.dispose();
    this._ledGeo.dispose();
    this._arrowShaftGeo.dispose();
    this._arrowHeadGeo.dispose();

    this.group.parent?.remove(this.group);
  }
}
