import * as THREE from 'three';
import type { MaterialType } from '../types';

export interface MaterialLibrary {
  materials: Record<MaterialType, THREE.MeshStandardMaterial>;
  asphaltMaterial: THREE.MeshStandardMaterial;
  hazardStripeTexture: THREE.CanvasTexture;
  dustTexture: THREE.CanvasTexture;
  dispose: () => void;
}

const TEX_SIZE = 512;
const DUST_SIZE = 256;

// Deterministic fast hash for repeatable procedural textures
function hash2i(x: number, y: number, period: number, seed: number): number {
  const px = ((x % period) + period) % period;
  const py = ((y % period) + period) % period;
  let h = (px * 374761393 + py * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >> 13)) * 1274126177) | 0;
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}

function fade(t: number): number {
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/** Tileable periodic value noise on [0, 1] */
function periodicNoise(u: number, v: number, periodX: number, periodY: number, seed: number): number {
  const x = u * periodX;
  const y = v * periodY;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = fade(x - x0);
  const fy = fade(y - y0);

  const px0 = ((x0 % periodX) + periodX) % periodX;
  const py0 = ((y0 % periodY) + periodY) % periodY;
  const px1 = (px0 + 1) % periodX;
  const py1 = (py0 + 1) % periodY;

  const h00 = hash2i(px0, py0, Math.max(periodX, periodY), seed);
  const h10 = hash2i(px1, py0, Math.max(periodX, periodY), seed);
  const h01 = hash2i(px0, py1, Math.max(periodX, periodY), seed);
  const h11 = hash2i(px1, py1, Math.max(periodX, periodY), seed);

  return lerp(lerp(h00, h10, fx), lerp(h01, h11, fx), fy);
}

/** Tileable fractional Brownian motion on [0, 1] */
function periodicFbm(
  u: number,
  v: number,
  basePeriodX: number,
  basePeriodY: number,
  octaves: number,
  seed: number
): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let px = basePeriodX;
  let py = basePeriodY;
  for (let i = 0; i < octaves; i++) {
    sum += periodicNoise(u, v, px, py, seed + i * 31) * amp;
    norm += amp;
    amp *= 0.5;
    px *= 2;
    py *= 2;
  }
  return sum / norm;
}

function makeCanvas(size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

function buildNormalCanvas(heightField: Float32Array, size: number, strength: number): HTMLCanvasElement {
  const canvas = makeCanvas(size);
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  const sample = (x: number, y: number): number => {
    const sx = ((x % size) + size) % size;
    const sy = ((y % size) + size) % size;
    return heightField[sy * size + sx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // 3x3 Sobel operator (periodic across tile edges)
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const dz = 1.0;

      const invLen = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
      const nx = -dx * invLen;
      // Canvas Y grows downward while OpenGL UV V grows upward (flipY = true)
      const ny = dy * invLen;
      const nz = dz * invLen;

      const idx = (y * size + x) * 4;
      data[idx] = clampByte((nx * 0.5 + 0.5) * 255);
      data[idx + 1] = clampByte((ny * 0.5 + 0.5) * 255);
      data[idx + 2] = clampByte((nz * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas;
}

function toTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  anisotropy: number,
  repeat = true
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  if (repeat) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
  } else {
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
  }
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

interface PBRMapSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

function generateConcreteMaps(
  size: number,
  anisotropy: number,
  darkVariant: boolean
): PBRMapSet {
  const albedoCanvas = makeCanvas(size);
  const roughCanvas = makeCanvas(size);
  const aCtx = albedoCanvas.getContext('2d')!;
  const rCtx = roughCanvas.getContext('2d')!;
  const aImg = aCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  const seedBase = darkVariant ? 211 : 101;
  const baseR = darkVariant ? 132 : 204;
  const baseG = darkVariant ? 135 : 199;
  const baseB = darkVariant ? 138 : 192;

  const panelsX = darkVariant ? 2 : 2;
  const panelsY = darkVariant ? 4 : 2;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const i = y * size + x;
      const idx = i * 4;

      // Multi-scale aggregate + mottled hydration blotches
      const coarse = periodicFbm(u, v, 4, 4, 3, seedBase);
      const med = periodicFbm(u, v, 12, 12, 3, seedBase + 17);
      const fine = periodicNoise(u, v, darkVariant ? 96 : 128, darkVariant ? 96 : 128, seedBase + 53);
      const grain = hash2i(x, y, size, seedBase + 97);

      // Subtle vertical weathering / rain streaks
      const streak = periodicFbm(u, v, 14, 2, 3, seedBase + 131);
      const streakMask = Math.max(0, streak - 0.45) * 1.4;

      // Formwork panel seams
      const px = (u * panelsX) % 1;
      const py = (v * panelsY) % 1;
      const distEdgeX = Math.min(px, 1 - px) * (size / panelsX);
      const distEdgeY = Math.min(py, 1 - py) * (size / panelsY);
      const seamX = distEdgeX < 2.2 ? 1 - distEdgeX / 2.2 : 0;
      const seamY = distEdgeY < (darkVariant ? 3.2 : 2.2) ? 1 - distEdgeY / (darkVariant ? 3.2 : 2.2) : 0;
      const seam = Math.max(seamX, seamY);

      // Slight per-panel shade variation
      const cellX = Math.floor(u * panelsX);
      const cellY = Math.floor(v * panelsY);
      const panelTint = (hash2i(cellX, cellY, 8, seedBase + 173) - 0.5) * 14;

      // Tie-rod dimples (4 per panel)
      let dimple = 0;
      if (!darkVariant) {
        const tx = Math.min(Math.abs(px - 0.16), Math.abs(px - 0.84)) * (size / panelsX);
        const ty = Math.min(Math.abs(py - 0.22), Math.abs(py - 0.78)) * (size / panelsY);
        const d = Math.sqrt(tx * tx + ty * ty);
        if (d < 4.8) {
          dimple = (1 - d / 4.8) * 0.9;
        }
      } else {
        // Horizontal precast band grooves
        const band = Math.abs(py - 0.5) < 0.015 ? 0.55 : 0;
        dimple = Math.max(dimple, band);
      }

      // Height
      const aggWeight = darkVariant ? 0.34 : 0.2;
      let h =
        0.5 +
        (coarse - 0.5) * 0.18 +
        (med - 0.5) * 0.22 +
        (fine - 0.5) * aggWeight +
        (grain - 0.5) * (darkVariant ? 0.12 : 0.07) -
        seam * 0.38 -
        dimple * 0.45;
      heights[i] = clamp01(h);

      // Albedo
      const toneShift =
        (coarse - 0.5) * 28 +
        (med - 0.5) * 20 +
        (fine - 0.5) * (darkVariant ? 26 : 16) +
        (grain - 0.5) * 10 +
        panelTint -
        streakMask * (darkVariant ? 22 : 17) -
        seam * 42 -
        dimple * 50;

      // Very slight warm dust tint on weathered streaks
      aImg.data[idx] = clampByte(baseR + toneShift + streakMask * 4);
      aImg.data[idx + 1] = clampByte(baseG + toneShift + streakMask * 1);
      aImg.data[idx + 2] = clampByte(baseB + toneShift - streakMask * 4);
      aImg.data[idx + 3] = 255;

      // Roughness map (relative to material.roughness ~0.92..0.95)
      const rVal = clamp01(
        0.78 +
          (coarse - 0.5) * 0.16 +
          (fine - 0.5) * 0.14 +
          seam * 0.15 +
          dimple * 0.18 -
          streakMask * 0.08
      );
      const rb = clampByte(rVal * 255);
      rImg.data[idx] = rb;
      rImg.data[idx + 1] = rb;
      rImg.data[idx + 2] = rb;
      rImg.data[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  const normalCanvas = buildNormalCanvas(heights, size, darkVariant ? 3.2 : 2.5);

  return {
    map: toTexture(albedoCanvas, true, anisotropy),
    normalMap: toTexture(normalCanvas, false, anisotropy),
    roughnessMap: toTexture(roughCanvas, false, anisotropy),
  };
}

function generateSteelMaps(size: number, anisotropy: number): PBRMapSet {
  const albedoCanvas = makeCanvas(size);
  const roughCanvas = makeCanvas(size);
  const aCtx = albedoCanvas.getContext('2d')!;
  const rCtx = roughCanvas.getContext('2d')!;
  const aImg = aCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const i = y * size + x;
      const idx = i * 4;

      // Directional brushed metallic grain
      const brush = periodicFbm(u, v, 4, 96, 3, 307);
      const crossWear = periodicFbm(u, v, 24, 10, 2, 331);
      const speck = hash2i(x, y, size, 353);

      // Horizontal structural flange stripes near top & bottom edges + center web seam
      const edgeDist = Math.min(v, 1 - v);
      const isFlange = edgeDist < 0.14 || (edgeDist > 0.14 && edgeDist < 0.155);
      const flangeGroove = Math.abs(edgeDist - 0.145) < 0.008 ? 1 : 0;

      // Rivets along flanges
      let rivet = 0;
      const rivetCount = 8;
      const rx = ((u * rivetCount) % 1 - 0.5) * (size / rivetCount);
      const ryTop = (v - 0.07) * size;
      const ryBot = (v - 0.93) * size;
      const dr = Math.min(
        Math.sqrt(rx * rx + ryTop * ryTop),
        Math.sqrt(rx * rx + ryBot * ryBot)
      );
      if (dr < 5.5) {
        rivet = Math.cos((dr / 5.5) * (Math.PI * 0.5));
      }

      // Subtle rust flecks near edges and seams
      const rustNoise = periodicFbm(u, v, 16, 16, 3, 389);
      const edgeProximity = Math.max(
        edgeDist < 0.22 ? 1 - edgeDist / 0.22 : 0,
        flangeGroove * 0.9,
        rivet > 0.1 && rivet < 0.45 ? 0.55 : 0
      );
      const rustMask = clamp01((rustNoise - 0.58) * 3.8 * (0.35 + edgeProximity));

      heights[i] = clamp01(
        0.5 +
          (brush - 0.5) * 0.12 +
          (isFlange ? 0.12 : 0) -
          flangeGroove * 0.34 +
          rivet * 0.48 -
          rustMask * 0.08
      );

      // Dark cool gunmetal steel
      let r = 82 + (brush - 0.5) * 24 + (crossWear - 0.5) * 14 + (isFlange ? 12 : 0) - flangeGroove * 26;
      let g = 93 + (brush - 0.5) * 24 + (crossWear - 0.5) * 14 + (isFlange ? 13 : 0) - flangeGroove * 28;
      let b = 108 + (brush - 0.5) * 26 + (crossWear - 0.5) * 14 + (isFlange ? 14 : 0) - flangeGroove * 30;

      if (rivet > 0) {
        r += rivet * 16;
        g += rivet * 17;
        b += rivet * 18;
      }

      // Blend rust flecks
      r = lerp(r, 146 + speck * 22, rustMask * 0.72);
      g = lerp(g, 76 + speck * 14, rustMask * 0.72);
      b = lerp(b, 46 + speck * 10, rustMask * 0.72);

      aImg.data[idx] = clampByte(r);
      aImg.data[idx + 1] = clampByte(g);
      aImg.data[idx + 2] = clampByte(b);
      aImg.data[idx + 3] = 255;

      // Roughness multiplier around 0.72..1.0 (material.roughness = 0.35)
      const rv = clamp01(0.76 + (brush - 0.5) * 0.18 + rustMask * 0.24 + flangeGroove * 0.2);
      const rb = clampByte(rv * 255);
      rImg.data[idx] = rb;
      rImg.data[idx + 1] = rb;
      rImg.data[idx + 2] = rb;
      rImg.data[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  const normalCanvas = buildNormalCanvas(heights, size, 3.0);

  return {
    map: toTexture(albedoCanvas, true, anisotropy),
    normalMap: toTexture(normalCanvas, false, anisotropy),
    roughnessMap: toTexture(roughCanvas, false, anisotropy),
  };
}

function generateBrickMaps(size: number, anisotropy: number): PBRMapSet {
  const albedoCanvas = makeCanvas(size);
  const roughCanvas = makeCanvas(size);
  const aCtx = albedoCanvas.getContext('2d')!;
  const rCtx = roughCanvas.getContext('2d')!;
  const aImg = aCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  const rows = 8;
  const cols = 4;
  const mortarX = 0.042;
  const mortarY = 0.09;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const rowF = v * rows;
    const row = Math.floor(rowF);
    const localV = rowF - row;
    const stagger = (row % 2) * 0.5;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const colF = (u * cols + stagger) % cols;
      const col = Math.floor(colF);
      const localU = colF - col;

      const i = y * size + x;
      const idx = i * 4;

      const distU = Math.min(localU, 1 - localU);
      const distV = Math.min(localV, 1 - localV);

      const isMortar = distU < mortarX * 0.5 || distV < mortarY * 0.5;
      const edgeBevelU = clamp01((distU - mortarX * 0.5) / 0.032);
      const edgeBevelV = clamp01((distV - mortarY * 0.5) / 0.055);
      const bevel = Math.min(edgeBevelU, edgeBevelV);

      const coarse = periodicFbm(u, v, 10, 10, 3, 419);
      const micro = periodicNoise(u, v, 96, 96, 443);
      const grit = hash2i(x, y, size, 479);

      if (isMortar) {
        const mortarH = 0.14 + (micro - 0.5) * 0.08 + (grit - 0.5) * 0.05;
        heights[i] = clamp01(mortarH);

        // Pale weathered lime mortar
        const mShift = (coarse - 0.5) * 18 + (grit - 0.5) * 12;
        aImg.data[idx] = clampByte(192 + mShift);
        aImg.data[idx + 1] = clampByte(184 + mShift);
        aImg.data[idx + 2] = clampByte(171 + mShift);
        aImg.data[idx + 3] = 255;

        const rb = clampByte(clamp01(0.95 + (grit - 0.5) * 0.08) * 255);
        rImg.data[idx] = rb;
        rImg.data[idx + 1] = rb;
        rImg.data[idx + 2] = rb;
        rImg.data[idx + 3] = 255;
      } else {
        const brickSeed = hash2i(col, row, 16, 503);
        const kilnVar = hash2i(col, row, 16, 523);
        const darkChar = kilnVar > 0.8 ? 0.78 : kilnVar < 0.16 ? 1.12 : 1.0;

        // Subtle terracotta-red palette variation per brick
        const baseR = lerp(142, 186, brickSeed) * darkChar;
        const baseG = lerp(66, 98, brickSeed) * darkChar;
        const baseB = lerp(48, 72, brickSeed) * darkChar;

        const texShift = (coarse - 0.5) * 26 + (micro - 0.5) * 22 + (grit - 0.5) * 14;
        const aoEdge = lerp(0.8, 1.0, bevel);

        heights[i] = clamp01(
          0.32 + bevel * 0.52 + (coarse - 0.5) * 0.12 + (micro - 0.5) * 0.1 + (grit - 0.5) * 0.05
        );

        aImg.data[idx] = clampByte((baseR + texShift) * aoEdge);
        aImg.data[idx + 1] = clampByte((baseG + texShift * 0.75) * aoEdge);
        aImg.data[idx + 2] = clampByte((baseB + texShift * 0.65) * aoEdge);
        aImg.data[idx + 3] = 255;

        const rv = clamp01(0.76 + (micro - 0.5) * 0.16 + (1 - bevel) * 0.12);
        const rb = clampByte(rv * 255);
        rImg.data[idx] = rb;
        rImg.data[idx + 1] = rb;
        rImg.data[idx + 2] = rb;
        rImg.data[idx + 3] = 255;
      }
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  const normalCanvas = buildNormalCanvas(heights, size, 4.4);

  return {
    map: toTexture(albedoCanvas, true, anisotropy),
    normalMap: toTexture(normalCanvas, false, anisotropy),
    roughnessMap: toTexture(roughCanvas, false, anisotropy),
  };
}

function generateGlassMaps(size: number, anisotropy: number): PBRMapSet {
  const albedoCanvas = makeCanvas(size);
  const roughCanvas = makeCanvas(size);
  const aCtx = albedoCanvas.getContext('2d')!;
  const rCtx = roughCanvas.getContext('2d')!;
  const aImg = aCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  const panes = 4;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const pv = (v * panes) % 1;
    const row = Math.floor(v * panes);

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const pu = (u * panes) % 1;
      const col = Math.floor(u * panes);

      const i = y * size + x;
      const idx = i * 4;

      const dU = Math.min(pu, 1 - pu) * (size / panes);
      const dV = Math.min(pv, 1 - pv) * (size / panes);
      const isMullion = dU < 4.5 || dV < 4.5;
      const isGasket = !isMullion && (dU < 6.5 || dV < 6.5);

      if (isMullion) {
        heights[i] = 0.85;
        aImg.data[idx] = 42;
        aImg.data[idx + 1] = 52;
        aImg.data[idx + 2] = 62;
        aImg.data[idx + 3] = 255;

        // Higher roughness multiplier on anodized mullions
        rImg.data[idx] = 255;
        rImg.data[idx + 1] = 255;
        rImg.data[idx + 2] = 255;
        rImg.data[idx + 3] = 255;
      } else if (isGasket) {
        heights[i] = 0.42;
        aImg.data[idx] = 28;
        aImg.data[idx + 1] = 36;
        aImg.data[idx + 2] = 44;
        aImg.data[idx + 3] = 255;

        rImg.data[idx] = 240;
        rImg.data[idx + 1] = 240;
        rImg.data[idx + 2] = 240;
        rImg.data[idx + 3] = 255;
      } else {
        // Subtle per-pane blue-teal architectural glass variation + gentle horizon reflection band
        const paneVar = (hash2i(col, row, 8, 613) - 0.5) * 14;
        const horizonBand = Math.exp(-Math.pow((pv - 0.42) * 3.1, 2)) * 22;
        const subtleWave = (periodicFbm(u, v, 8, 8, 2, 641) - 0.5) * 0.025;

        heights[i] = clamp01(0.55 + subtleWave);

        aImg.data[idx] = clampByte(56 + paneVar * 0.6 + horizonBand * 0.85);
        aImg.data[idx + 1] = clampByte(106 + paneVar * 0.9 + horizonBand * 0.95);
        aImg.data[idx + 2] = clampByte(132 + paneVar + horizonBand);
        aImg.data[idx + 3] = 255;

        // Very crisp low roughness on glass pane (material.roughness = 0.08)
        const rb = clampByte(185 + subtleWave * 400);
        rImg.data[idx] = rb;
        rImg.data[idx + 1] = rb;
        rImg.data[idx + 2] = rb;
        rImg.data[idx + 3] = 255;
      }
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  const normalCanvas = buildNormalCanvas(heights, size, 2.2);

  return {
    map: toTexture(albedoCanvas, true, anisotropy),
    normalMap: toTexture(normalCanvas, false, anisotropy),
    roughnessMap: toTexture(roughCanvas, false, anisotropy),
  };
}

function generateCraneYellowMaps(size: number, anisotropy: number): PBRMapSet {
  const albedoCanvas = makeCanvas(size);
  const roughCanvas = makeCanvas(size);
  const aCtx = albedoCanvas.getContext('2d')!;
  const rCtx = roughCanvas.getContext('2d')!;
  const aImg = aCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const i = y * size + x;
      const idx = i * 4;

      const grime = periodicFbm(u, v, 8, 8, 3, 709);
      const chipNoise = periodicFbm(u, v, 24, 24, 3, 733);
      const fine = hash2i(x, y, size, 761);

      // Steel plate seam lines + lattice flange border
      const pu = (u * 2) % 1;
      const pv = (v * 2) % 1;
      const distEdge = Math.min(pu, 1 - pu, pv, 1 - pv) * (size / 2);
      const seam = distEdge < 2.2 ? 1 - distEdge / 2.2 : 0;

      // Bolt heads along panel border
      let bolt = 0;
      const boltSpacing = 6;
      const bx = ((pu * boltSpacing) % 1 - 0.5) * (size / (2 * boltSpacing));
      const byTop = (pv - 0.08) * (size / 2);
      const byBot = (pv - 0.92) * (size / 2);
      const db = Math.min(Math.sqrt(bx * bx + byTop * byTop), Math.sqrt(bx * bx + byBot * byBot));
      if (db < 4.2) {
        bolt = Math.cos((db / 4.2) * (Math.PI * 0.5));
      }

      // Diagonal faint brace shadow stripe for lattice visual interest
      const diagA = Math.abs(((u + v) % 0.5) - 0.25);
      const diagB = Math.abs(((u - v + 2) % 0.5) - 0.25);
      const diagSeam = Math.min(diagA, diagB) < 0.01 ? 0.4 : 0;

      // Edge chipping exposing dark bare steel
      const edgeBand = distEdge < 16 ? 1 - distEdge / 16 : 0;
      const chipMask = clamp01((chipNoise - 0.56) * 5.0 * (0.25 + edgeBand * 1.1));

      heights[i] = clamp01(
        0.54 + (grime - 0.5) * 0.08 - seam * 0.34 - diagSeam * 0.2 + bolt * 0.46 - chipMask * 0.16
      );

      // Industrial safety yellow (#eab308) with subtle grime
      let r = 232 + (grime - 0.5) * 28 + (fine - 0.5) * 8 - seam * 50 - diagSeam * 34;
      let g = 176 + (grime - 0.5) * 24 + (fine - 0.5) * 6 - seam * 42 - diagSeam * 28;
      let b = 18 + (grime - 0.5) * 14 + (fine - 0.5) * 4 - seam * 8 - diagSeam * 6;

      if (bolt > 0) {
        r -= bolt * 18;
        g -= bolt * 16;
        b += bolt * 6;
      }

      // Exposed worn dark steel where paint chipped
      r = lerp(r, 76, chipMask * 0.85);
      g = lerp(g, 79, chipMask * 0.85);
      b = lerp(b, 84, chipMask * 0.85);

      aImg.data[idx] = clampByte(r);
      aImg.data[idx + 1] = clampByte(g);
      aImg.data[idx + 2] = clampByte(b);
      aImg.data[idx + 3] = 255;

      // Painted steel ~0.95 -> 0.42, chipped bare metal slightly shinier
      const rv = clamp01(0.88 + (grime - 0.5) * 0.14 - chipMask * 0.22 + seam * 0.12);
      const rb = clampByte(rv * 255);
      rImg.data[idx] = rb;
      rImg.data[idx + 1] = rb;
      rImg.data[idx + 2] = rb;
      rImg.data[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  const normalCanvas = buildNormalCanvas(heights, size, 3.0);

  return {
    map: toTexture(albedoCanvas, true, anisotropy),
    normalMap: toTexture(normalCanvas, false, anisotropy),
    roughnessMap: toTexture(roughCanvas, false, anisotropy),
  };
}

export function createAsphaltMaterial(anisotropy = 4): THREE.MeshStandardMaterial {
  const size = TEX_SIZE;
  const albedoCanvas = makeCanvas(size);
  const roughCanvas = makeCanvas(size);
  const aCtx = albedoCanvas.getContext('2d')!;
  const rCtx = roughCanvas.getContext('2d')!;
  const aImg = aCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const i = y * size + x;
      const idx = i * 4;

      const patch = periodicFbm(u, v, 4, 4, 3, 811);
      const med = periodicFbm(u, v, 16, 16, 2, 829);
      const agg = hash2i(x, y, size, 853);
      const fine = periodicNoise(u, v, 128, 128, 881);

      // Faint tarred crack meandering across tile
      const crackCurve = Math.sin(u * Math.PI * 2 + patch * 2.1) * 0.14 + 0.52;
      const crackDist = Math.abs(v - crackCurve);
      const crack = crackDist < 0.0045 ? (1 - crackDist / 0.0045) : 0;

      // Aggregate sparkle speckles
      const sparkle = agg > 0.92 ? 22 : agg < 0.08 ? -16 : 0;

      heights[i] = clamp01(
        0.5 + (med - 0.5) * 0.18 + (fine - 0.5) * 0.25 + (agg - 0.5) * 0.24 - crack * 0.35
      );

      const base = 58 + (patch - 0.5) * 20 + (med - 0.5) * 14 + (fine - 0.5) * 18 + sparkle - crack * 26;
      aImg.data[idx] = clampByte(base + 1);
      aImg.data[idx + 1] = clampByte(base + 1);
      aImg.data[idx + 2] = clampByte(base + 3);
      aImg.data[idx + 3] = 255;

      // Oil/tar patches are slightly smoother than dry aggregate
      const oilPatch = patch < 0.38 ? (0.38 - patch) * 0.65 : 0;
      const rv = clamp01(0.88 + (fine - 0.5) * 0.14 - oilPatch - crack * 0.22);
      const rb = clampByte(rv * 255);
      rImg.data[idx] = rb;
      rImg.data[idx + 1] = rb;
      rImg.data[idx + 2] = rb;
      rImg.data[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  const normalCanvas = buildNormalCanvas(heights, size, 2.8);

  const map = toTexture(albedoCanvas, true, anisotropy);
  const normalMap = toTexture(normalCanvas, false, anisotropy);
  const roughnessMap = toTexture(roughCanvas, false, anisotropy);

  return new THREE.MeshStandardMaterial({
    map,
    normalMap,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap,
    roughness: 0.94,
    metalness: 0.04,
  });
}

export function createHazardStripeTexture(anisotropy = 4): THREE.CanvasTexture {
  const size = TEX_SIZE;
  const canvas = makeCanvas(size);
  const ctx = canvas.getContext('2d')!;

  // Base industrial black
  ctx.fillStyle = '#1b1d21';
  ctx.fillRect(0, 0, size, size);

  // Diagonal hazard yellow stripes (seamless tileable at 45 degrees)
  const stripePeriod = 64;
  ctx.fillStyle = '#facc15';
  for (let offset = -size; offset < size * 2; offset += stripePeriod) {
    ctx.beginPath();
    ctx.moveTo(offset, 0);
    ctx.lineTo(offset + stripePeriod * 0.5, 0);
    ctx.lineTo(offset + stripePeriod * 0.5 + size, size);
    ctx.lineTo(offset + size, size);
    ctx.closePath();
    ctx.fill();
  }

  // Subtle scuffing / wear grime so stripes read painted on asphalt
  const img = ctx.getImageData(0, 0, size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const scuff = periodicFbm(u, v, 16, 16, 2, 919);
      const speck = hash2i(x, y, size, 937);
      const wear = scuff < 0.3 ? (0.3 - scuff) * 0.8 : 0;
      const idx = (y * size + x) * 4;
      d[idx] = clampByte(lerp(d[idx], 74, wear) + (speck - 0.5) * 14);
      d[idx + 1] = clampByte(lerp(d[idx + 1], 72, wear) + (speck - 0.5) * 14);
      d[idx + 2] = clampByte(lerp(d[idx + 2], 68, wear) + (speck - 0.5) * 14);
    }
  }
  ctx.putImageData(img, 0, 0);

  return toTexture(canvas, true, anisotropy, true);
}

export function createDustSpriteTexture(): THREE.CanvasTexture {
  const size = DUST_SIZE;
  const canvas = makeCanvas(size);
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  // Multi-lobe billowing organic puff centers inside radius
  const lobes = [
    { x: 0.5, y: 0.5, r: 0.42, w: 0.9 },
    { x: 0.36, y: 0.44, r: 0.28, w: 0.65 },
    { x: 0.64, y: 0.46, r: 0.27, w: 0.6 },
    { x: 0.48, y: 0.34, r: 0.26, w: 0.55 },
    { x: 0.42, y: 0.63, r: 0.25, w: 0.5 },
    { x: 0.61, y: 0.6, r: 0.24, w: 0.48 },
  ];

  for (let y = 0; y < size; y++) {
    const v = y / (size - 1);
    const dyCenter = v - 0.5;
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1);
      const dxCenter = u - 0.5;
      const distCenter = Math.sqrt(dxCenter * dxCenter + dyCenter * dyCenter);

      // Strict outer circular mask ensures zero square billboard edges
      const edgeFade = clamp01(1 - (distCenter - 0.24) / 0.24);
      const smoothEdge = edgeFade * edgeFade * (3 - 2 * edgeFade);

      let density = 0;
      for (let k = 0; k < lobes.length; k++) {
        const lobe = lobes[k];
        const dx = u - lobe.x;
        const dy = v - lobe.y;
        const d = Math.sqrt(dx * dx + dy * dy) / lobe.r;
        if (d < 1) {
          const f = 1 - d * d;
          density = Math.max(density, f * f * lobe.w);
        }
      }

      const n = periodicFbm(u, v, 5, 5, 4, 977);
      const wisp = periodicFbm(u, v, 10, 10, 2, 991);
      const alpha = clamp01(density * (0.58 + n * 0.55 + (wisp - 0.5) * 0.25) * smoothEdge);

      // Soft warm self-shadowing shading (brighter top, warmer deeper underside)
      const lightShade = clamp01(0.76 + (0.5 - v) * 0.34 + (n - 0.5) * 0.22);
      const idx = (y * size + x) * 4;
      data[idx] = clampByte(lightShade * 255);
      data[idx + 1] = clampByte(lightShade * 248);
      data[idx + 2] = clampByte(lightShade * 236);
      data[idx + 3] = clampByte(alpha * 255);
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

export function createMaterialLibrary(renderer: THREE.WebGLRenderer): MaterialLibrary {
  const anisotropy = Math.min(4, Math.max(1, renderer.capabilities.getMaxAnisotropy()));

  const concreteMaps = generateConcreteMaps(TEX_SIZE, anisotropy, false);
  const concreteDarkMaps = generateConcreteMaps(TEX_SIZE, anisotropy, true);
  const steelMaps = generateSteelMaps(TEX_SIZE, anisotropy);
  const brickMaps = generateBrickMaps(TEX_SIZE, anisotropy);
  const glassMaps = generateGlassMaps(TEX_SIZE, anisotropy);
  const craneMaps = generateCraneYellowMaps(TEX_SIZE, anisotropy);

  const materials: Record<MaterialType, THREE.MeshStandardMaterial> = {
    concrete: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: concreteMaps.map,
      normalMap: concreteMaps.normalMap,
      normalScale: new THREE.Vector2(0.8, 0.8),
      roughnessMap: concreteMaps.roughnessMap,
      roughness: 0.92,
      metalness: 0.04,
      envMapIntensity: 0.72,
    }),
    concreteDark: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: concreteDarkMaps.map,
      normalMap: concreteDarkMaps.normalMap,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: concreteDarkMaps.roughnessMap,
      roughness: 0.95,
      metalness: 0.05,
      envMapIntensity: 0.68,
    }),
    steel: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: steelMaps.map,
      normalMap: steelMaps.normalMap,
      normalScale: new THREE.Vector2(0.9, 0.9),
      roughnessMap: steelMaps.roughnessMap,
      roughness: 0.35,
      metalness: 0.85,
      envMapIntensity: 1.2,
    }),
    brick: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: brickMaps.map,
      normalMap: brickMaps.normalMap,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughnessMap: brickMaps.roughnessMap,
      roughness: 0.94,
      metalness: 0.02,
      envMapIntensity: 0.6,
    }),
    glass: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: glassMaps.map,
      normalMap: glassMaps.normalMap,
      normalScale: new THREE.Vector2(0.65, 0.65),
      roughnessMap: glassMaps.roughnessMap,
      roughness: 0.08,
      metalness: 0.15,
      transparent: true,
      opacity: 0.72,
      envMapIntensity: 1.55,
      side: THREE.FrontSide,
    }),
    craneYellow: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: craneMaps.map,
      normalMap: craneMaps.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: craneMaps.roughnessMap,
      roughness: 0.42,
      metalness: 0.45,
      envMapIntensity: 1.0,
    }),
  };

  const asphaltMaterial = createAsphaltMaterial(anisotropy);
  const hazardStripeTexture = createHazardStripeTexture(anisotropy);
  const dustTexture = createDustSpriteTexture();

  const allMaps: THREE.Texture[] = [
    concreteMaps.map,
    concreteMaps.normalMap,
    concreteMaps.roughnessMap,
    concreteDarkMaps.map,
    concreteDarkMaps.normalMap,
    concreteDarkMaps.roughnessMap,
    steelMaps.map,
    steelMaps.normalMap,
    steelMaps.roughnessMap,
    brickMaps.map,
    brickMaps.normalMap,
    brickMaps.roughnessMap,
    glassMaps.map,
    glassMaps.normalMap,
    glassMaps.roughnessMap,
    craneMaps.map,
    craneMaps.normalMap,
    craneMaps.roughnessMap,
    hazardStripeTexture,
    dustTexture,
  ];
  if (asphaltMaterial.map) allMaps.push(asphaltMaterial.map);
  if (asphaltMaterial.normalMap) allMaps.push(asphaltMaterial.normalMap);
  if (asphaltMaterial.roughnessMap) allMaps.push(asphaltMaterial.roughnessMap);

  const dispose = (): void => {
    for (const tex of allMaps) {
      tex.dispose();
    }
    for (const key of Object.keys(materials) as MaterialType[]) {
      materials[key].dispose();
    }
    asphaltMaterial.dispose();
  };

  return {
    materials,
    asphaltMaterial,
    hazardStripeTexture,
    dustTexture,
    dispose,
  };
}
