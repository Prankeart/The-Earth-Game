import { clamp } from '../utils/prng';
import { WORLD_CONFIG, worldToLatLon, wrapWorldX } from './worldConfig';
import { worldMapProvider } from './worldMapProvider';

const TILE_SIZE_M = WORLD_CONFIG.TERRAIN_TILE_SIZE_METERS; // 128m
const TILE_PX = WORLD_CONFIG.TERRAIN_TILE_PX; // 128 px (1 px/m crisp procedural texture)
const MAX_CACHED_TILES = WORLD_CONFIG.TERRAIN_MAX_CACHED_TILES;
const MAX_BAKES_PER_FRAME = 3;

interface CachedTerrainTile {
  key: string;
  tx: number;
  ty: number;
  canvas: HTMLCanvasElement;
  lastUsedFrame: number;
  isFullQuality: boolean;
}

const tileCache = new Map<string, CachedTerrainTile>();
let bakesThisFrame = 0;
let currentFrameId = 0;

function tileHash(wx: number, wy: number, salt = 0): number {
  const ix = Math.floor(wx * 1.15);
  const iy = Math.floor(wy * 1.15);
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(salt, 1442695041);
  n = (n ^ (n >>> 13)) | 0;
  n = Math.imul(n, 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function smoothPatchNoise(x: number, y: number, salt = 17): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = tileHash(ix, iy, salt);
  const b = tileHash(ix + 1, iy, salt);
  const c = tileHash(ix, iy + 1, salt);
  const d = tileHash(ix + 1, iy + 1, salt);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function lerpColor(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number,
  t: number
): [number, number, number] {
  const k = clamp(t, 0, 1);
  return [
    r1 + (r2 - r1) * k,
    g1 + (g2 - g1) * k,
    b1 + (b2 - b1) * k,
  ];
}

// Lazily built seamless procedural CanvasPatterns for crisp surface textures (grass, sand, soil, rock)
interface ProceduralPatterns {
  grass: CanvasPattern | null;
  soil: CanvasPattern | null;
  sand: CanvasPattern | null;
  rock: CanvasPattern | null;
}

let cachedPatterns: ProceduralPatterns | null = null;

function createPatternCanvas(
  size: number,
  drawFn: (ctx: CanvasRenderingContext2D, s: number) => void
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) drawFn(ctx, size);
  return c;
}

function getProceduralPatterns(targetCtx: CanvasRenderingContext2D): ProceduralPatterns {
  if (cachedPatterns) return cachedPatterns;

  const grassCanvas = createPatternCanvas(64, (ctx, s) => {
    ctx.clearRect(0, 0, s, s);
    for (let i = 0; i < 64; i++) {
      const x = tileHash(i * 3.1, i * 7.7, 11) * s;
      const y = tileHash(i * 5.3, i * 2.9, 23) * s;
      const h = 2 + tileHash(i, 9, 31) * 2.5;
      ctx.strokeStyle = i % 2 === 0 ? 'rgba(225, 250, 175, 0.22)' : 'rgba(34, 92, 34, 0.2)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + (i % 3 === 0 ? 1 : -1), y - h);
      ctx.stroke();
    }
  });

  const soilCanvas = createPatternCanvas(64, (ctx, s) => {
    ctx.clearRect(0, 0, s, s);
    for (let i = 0; i < 72; i++) {
      const x = tileHash(i * 4.7, i * 1.9, 41) * s;
      const y = tileHash(i * 6.1, i * 8.3, 53) * s;
      const r = 0.7 + tileHash(i, 3, 61) * 1.1;
      ctx.fillStyle = i % 3 === 0 ? 'rgba(255, 240, 205, 0.18)' : 'rgba(88, 56, 28, 0.22)';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  });

  const sandCanvas = createPatternCanvas(64, (ctx, s) => {
    ctx.clearRect(0, 0, s, s);
    ctx.strokeStyle = 'rgba(255, 248, 220, 0.22)';
    ctx.lineWidth = 1;
    for (let y = 6; y < s; y += 12) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.bezierCurveTo(s * 0.33, y - 2, s * 0.66, y + 2, s, y);
      ctx.stroke();
    }
    for (let i = 0; i < 42; i++) {
      const x = tileHash(i * 2.3, i * 9.1, 71) * s;
      const y = tileHash(i * 7.7, i * 3.3, 83) * s;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255, 250, 230, 0.28)' : 'rgba(182, 144, 82, 0.22)';
      ctx.fillRect(x, y, 1.2, 1.2);
    }
  });

  const rockCanvas = createPatternCanvas(64, (ctx, s) => {
    ctx.clearRect(0, 0, s, s);
    for (let i = 0; i < 24; i++) {
      const x = tileHash(i * 5.9, i * 2.1, 97) * s;
      const y = tileHash(i * 3.7, i * 6.7, 103) * s;
      const len = 4 + tileHash(i, 12, 109) * 6;
      const ang = -0.65 + (tileHash(i, 4, 113) - 0.5) * 0.5;
      ctx.strokeStyle = i % 2 === 0 ? 'rgba(255, 245, 235, 0.16)' : 'rgba(30, 22, 18, 0.26)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
      ctx.stroke();
    }
  });

  cachedPatterns = {
    grass: targetCtx.createPattern(grassCanvas, 'repeat'),
    soil: targetCtx.createPattern(soilCanvas, 'repeat'),
    sand: targetCtx.createPattern(sandCanvas, 'repeat'),
    rock: targetCtx.createPattern(rockCanvas, 'repeat'),
  };
  return cachedPatterns;
}

const LIGHT_LEN = Math.hypot(
  WORLD_CONFIG.HILLSHADE_LIGHT_X,
  WORLD_CONFIG.HILLSHADE_LIGHT_Y,
  WORLD_CONFIG.HILLSHADE_LIGHT_Z
);
const LX = WORLD_CONFIG.HILLSHADE_LIGHT_X / LIGHT_LEN;
const LY = WORLD_CONFIG.HILLSHADE_LIGHT_Y / LIGHT_LEN;
const LZ = WORLD_CONFIG.HILLSHADE_LIGHT_Z / LIGHT_LEN;

interface TileClimateGrid {
  moisture: Float32Array;
  coastFactor: Float32Array;
  dim: number;
}

function sampleTileClimateGrid(baseWx: number, baseWy: number): TileClimateGrid {
  const dim = 5; // 5x5 grid across 128m tile (32m spacing) -> ultra-fast bilinear interpolation
  const moisture = new Float32Array(dim * dim);
  const coastFactor = new Float32Array(dim * dim);
  const span = TILE_SIZE_M / (dim - 1);

  for (let gy = 0; gy < dim; gy++) {
    const wy = baseWy + gy * span;
    for (let gx = 0; gx < dim; gx++) {
      const wx = baseWx + gx * span;
      const sample = worldMapProvider.getClimateAndBiomeAt(wx, wy);
      const idx = gy * dim + gx;
      moisture[idx] = sample.moisture;
      coastFactor[idx] = sample.coastFactor;
    }
  }
  return { moisture, coastFactor, dim };
}

function bilerpGrid(grid: Float32Array, dim: number, u: number, v: number): number {
  const sx = clamp(u * (dim - 1), 0, dim - 1.0001);
  const sy = clamp(v * (dim - 1), 0, dim - 1.0001);
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const fx = sx - x0;
  const fy = sy - y0;
  const i00 = y0 * dim + x0;
  const i10 = i00 + 1;
  const i01 = i00 + dim;
  const i11 = i01 + 1;
  return (
    grid[i00] * (1 - fx) * (1 - fy) +
    grid[i10] * fx * (1 - fy) +
    grid[i01] * (1 - fx) * fy +
    grid[i11] * fx * fy
  );
}

type TileDominantSurface = 'WATER' | 'GRASS' | 'SOIL' | 'SAND' | 'ROCK' | 'MUD';

function sampleTerrainPixelColor(
  wx: number,
  wy: number,
  moisture: number,
  coastFactor: number
): { rgb: [number, number, number]; surface: TileDominantSurface } {
  const elev = worldMapProvider.getElevationMeters(wx, wy);
  const inland = worldMapProvider.isInlandWaterAt(wx, wy);

  if (inland) {
    const ripple = (smoothPatchNoise(wx * 0.28, wy * 0.28, 7) - 0.5) * 14;
    return {
      rgb: [
        clamp(18 + ripple, 0, 255),
        clamp(172 + ripple * 1.1, 0, 255),
        clamp(144 + ripple, 0, 255),
      ],
      surface: 'WATER',
    };
  }

  // Ocean, coastal surf & shallow shelf
  if (elev <= WORLD_CONFIG.SEA_LEVEL) {
    if (elev > -2.8) {
      const foamT = clamp((elev + 2.8) / 2.8, 0, 1);
      return {
        rgb: lerpColor(62, 206, 224, 198, 244, 250, foamT),
        surface: 'WATER',
      };
    }
    if (elev > -26) {
      const shelfT = clamp((elev + 26) / 23.2, 0, 1);
      return {
        rgb: lerpColor(13, 102, 138, 56, 200, 222, shelfT),
        surface: 'WATER',
      };
    }
    const deepT = clamp((elev + 185) / 159, 0, 1);
    return {
      rgb: lerpColor(8, 68, 102, 13, 102, 138, deepT),
      surface: 'WATER',
    };
  }

  // Central finite-difference normal for pronounced 3D top-left hillshade
  const grad = worldMapProvider.getTerrainGradientAt(wx, wy, 3.2);
  const dzdx = grad.gx;
  const dzdy = grad.gy;
  const slopeMag = Math.hypot(dzdx, dzdy);

  const reliefScale = WORLD_CONFIG.HILLSHADE_RELIEF_SCALE;
  const nx = -dzdx * reliefScale;
  const ny = -dzdy * reliefScale;
  const nz = 1.0;
  const invLen = 1 / Math.hypot(nx, ny, nz);
  const dot = (nx * LX + ny * LY + nz * LZ) * invLen;
  const hillshade = clamp(0.84 + dot * 0.48, 0.54, 1.24);

  const { lat } = worldToLatLon(wx, wy);
  const absLat = Math.abs(lat);

  // Coherent patch variation for organic grass / soil / mud mottling
  const meadowPatch = smoothPatchNoise(wx * 0.085, wy * 0.085, 29);
  const microPatch = smoothPatchNoise(wx * 0.38, wy * 0.38, 67);
  const grain = (tileHash(wx, wy, 3) - 0.5) * 12;

  let r = 136;
  let g = 202;
  let b = 96;
  let surface: TileDominantSurface = 'GRASS';

  // Determine climate soil/grass palette from latitude + moisture + elevation
  const aridWeight =
    absLat >= 16 && absLat <= 35
      ? clamp((0.58 - moisture) / 0.28, 0, 1)
      : clamp((0.30 - moisture) / 0.16, 0, 1) * clamp(1 - (absLat - 42) / 14, 0, 1);
  const borealWeight = clamp(
    Math.max((absLat - 52) / 12, (elev - 880) / 360),
    0,
    1
  );
  const tropicWeight = clamp((20 - absLat) / 10, 0, 1) * clamp((moisture - 0.36) / 0.28, 0, 1);

  // Base vibrant meadow grass (temperate default) modulated by tropical / boreal / arid belts
  let [gr, gg, gb] = lerpColor(118, 196, 86, 148, 212, 102, meadowPatch);
  if (tropicWeight > 0.01) {
    const [tr, tg, tb] = lerpColor(76, 178, 72, 106, 204, 84, meadowPatch);
    [gr, gg, gb] = lerpColor(gr, gg, gb, tr, tg, tb, tropicWeight);
  }
  if (borealWeight > 0.01) {
    const [br, bg, bb] = lerpColor(78, 134, 88, 102, 152, 98, meadowPatch);
    [gr, gg, gb] = lerpColor(gr, gg, gb, br, bg, bb, borealWeight);
  }
  // Warm fertile soil patches inside meadows
  const soilPatchT = clamp((microPatch - 0.62) / 0.32, 0, 0.38) * (1 - tropicWeight * 0.5);
  [gr, gg, gb] = lerpColor(gr, gg, gb, 174, 142, 92, soilPatchT);

  // Arid desert / dry steppe blend
  const [ar, ag, ab] = lerpColor(226, 194, 126, 204, 158, 96, meadowPatch * 0.7 + microPatch * 0.3);
  [r, g, b] = lerpColor(gr, gg, gb, ar, ag, ab, aridWeight);
  if (aridWeight > 0.55) surface = 'SOIL';

  // Damp coastal / wetland mud band (low elevation + high moisture)
  const mudWeight =
    elev <= 11 && moisture > 0.62
      ? clamp((11 - elev) / 9, 0, 1) * clamp((moisture - 0.62) / 0.24, 0, 1) * clamp((meadowPatch - 0.28) / 0.5, 0, 1)
      : 0;
  if (mudWeight > 0.05) {
    const [mr, mg, mb] = lerpColor(114, 88, 60, 146, 114, 78, microPatch);
    [r, g, b] = lerpColor(r, g, b, mr, mg, mb, mudWeight * 0.85);
    if (mudWeight > 0.42) surface = 'MUD';
  }

  // Coastal beach sand band (elev > 0 near shoreline)
  if (elev <= WORLD_CONFIG.BEACH_MAX_ELEVATION) {
    const sandT =
      elev <= 7.5
        ? 1
        : clamp(1 - (elev - 7.5) / (WORLD_CONFIG.BEACH_MAX_ELEVATION - 7.5), 0, 1);
    const wetRim = elev < 2.2 ? clamp((2.2 - elev) / 2.2, 0, 1) : 0;
    const [sr, sg, sb] = lerpColor(246, 224, 158, 214, 184, 118, wetRim * 0.65);
    const blend = sandT * clamp(coastFactor * 1.15 + 0.35, 0.35, 1) * (1 - mudWeight * 0.55);
    [r, g, b] = lerpColor(r, g, b, sr, sg, sb, blend);
    if (blend > 0.5) surface = 'SAND';
  }

  // Foothills / rocky highlands & steep cliff strata
  const slopeRockT = clamp((slopeMag - 0.30) / 0.38, 0, 1);
  const elevRockT = clamp((elev - 680) / 1150, 0, 1);
  const rockMix = clamp(Math.max(slopeRockT * 0.92, elevRockT * 0.88), 0, 1);
  if (rockMix > 0.03) {
    const [rr, rg, rb] = lerpColor(176, 134, 92, 126, 108, 98, clamp((elev - 1100) / 1400, 0, 1));
    [r, g, b] = lerpColor(r, g, b, rr, rg, rb, rockMix);
    if (rockMix > 0.45) surface = 'ROCK';
  }

  // Alpine snow & cold polar cap peaks
  const snowT = clamp(
    Math.max((elev - 2450) / 850, (absLat - 71) / 11),
    0,
    1
  ) * clamp(1 - slopeRockT * 0.55, 0.35, 1);
  if (snowT > 0.02) {
    [r, g, b] = lerpColor(r, g, b, 224, 232, 240, snowT);
    if (snowT > 0.4) surface = 'ROCK';
  }

  // Crevice & cliff edge darkening for crisp 3D depth
  const cliffShade =
    slopeMag > WORLD_CONFIG.MAX_WALKABLE_SLOPE * 0.78
      ? clamp(1 - (slopeMag - WORLD_CONFIG.MAX_WALKABLE_SLOPE * 0.78) * 0.42, 0.62, 1)
      : 1;

  // Gentle altitude ambient lift on sunlit ridges
  const elevLift = clamp(elev / 3200, 0, 0.14);
  const totalShade = hillshade * cliffShade + elevLift;

  return {
    rgb: [
      clamp(r * totalShade + grain + (microPatch - 0.5) * 10, 0, 255),
      clamp(g * totalShade + grain * 0.9 + (microPatch - 0.5) * 9, 0, 255),
      clamp(b * totalShade + grain * 0.75 + (microPatch - 0.5) * 7, 0, 255),
    ],
    surface,
  };
}

function paintTileCanvas(
  canvas: HTMLCanvasElement,
  tx: number,
  ty: number,
  resolutionPx: number
): void {
  canvas.width = resolutionPx;
  canvas.height = resolutionPx;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const imgData = ctx.createImageData(resolutionPx, resolutionPx);
  const data = imgData.data;
  const baseWx = tx * TILE_SIZE_M;
  const baseWy = ty * TILE_SIZE_M;
  const stepM = TILE_SIZE_M / resolutionPx;

  const climateGrid = sampleTileClimateGrid(baseWx, baseWy);
  const surfaceCounts: Record<TileDominantSurface, number> = {
    WATER: 0,
    GRASS: 0,
    SOIL: 0,
    SAND: 0,
    ROCK: 0,
    MUD: 0,
  };

  for (let py = 0; py < resolutionPx; py++) {
    const v = (py + 0.5) / resolutionPx;
    const wy = baseWy + (py + 0.5) * stepM;
    for (let px = 0; px < resolutionPx; px++) {
      const u = (px + 0.5) / resolutionPx;
      const wx = baseWx + (px + 0.5) * stepM;
      const moisture = bilerpGrid(climateGrid.moisture, climateGrid.dim, u, v);
      const coastFactor = bilerpGrid(climateGrid.coastFactor, climateGrid.dim, u, v);

      const { rgb, surface } = sampleTerrainPixelColor(wx, wy, moisture, coastFactor);
      surfaceCounts[surface]++;

      const idx = (py * resolutionPx + px) * 4;
      data[idx] = rgb[0];
      data[idx + 1] = rgb[1];
      data[idx + 2] = rgb[2];
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);

  // Full-resolution procedural CanvasPattern overlay for tactile 2D texture (grass tufts, pebbles, sand ripples, rock cracks)
  if (resolutionPx >= TILE_PX) {
    const patterns = getProceduralPatterns(ctx);
    const totalPx = resolutionPx * resolutionPx;
    const landPx = totalPx - surfaceCounts.WATER;
    if (landPx > totalPx * 0.08) {
      let bestSurf: TileDominantSurface = 'GRASS';
      let bestCount = -1;
      const candidateSurfaces: TileDominantSurface[] = ['GRASS', 'SOIL', 'SAND', 'ROCK', 'MUD'];
      for (const s of candidateSurfaces) {
        if (surfaceCounts[s] > bestCount) {
          bestCount = surfaceCounts[s];
          bestSurf = s;
        }
      }

      const pat =
        bestSurf === 'GRASS'
          ? patterns.grass
          : bestSurf === 'SAND'
          ? patterns.sand
          : bestSurf === 'ROCK'
          ? patterns.rock
          : patterns.soil;

      if (pat) {
        ctx.save();
        ctx.globalAlpha = bestSurf === 'MUD' ? 0.28 : 0.45;
        ctx.fillStyle = pat;
        ctx.fillRect(0, 0, resolutionPx, resolutionPx);
        ctx.restore();
      }
    }
  }
}

function evictOldTiles(): void {
  if (tileCache.size <= MAX_CACHED_TILES) return;
  const entries = Array.from(tileCache.values()).sort((a, b) => a.lastUsedFrame - b.lastUsedFrame);
  const toRemove = entries.length - MAX_CACHED_TILES;
  for (let i = 0; i < toRemove; i++) {
    const item = entries[i];
    item.canvas.width = 0;
    item.canvas.height = 0;
    tileCache.delete(item.key);
  }
}

let lastMapImageReady = worldMapProvider.isImageReady();

export function clearTerrainCache(): void {
  for (const entry of tileCache.values()) {
    entry.canvas.width = 0;
    entry.canvas.height = 0;
  }
  tileCache.clear();
}

/**
 * Renders the 3D-shaded textured terrain tiles intersecting the camera viewport
 * using floating-origin camera-relative coordinates so Canvas2D never loses float precision
 * at 40,000,000-meter global coordinates.
 */
export function renderTerrainLayer(
  ctx: CanvasRenderingContext2D,
  cameraX: number,
  cameraY: number,
  viewLeft: number,
  viewRight: number,
  viewTop: number,
  viewBottom: number,
  timeSec: number,
  showWaves: boolean,
  maxBakesPerFrame = MAX_BAKES_PER_FRAME
): void {
  const readyNow = worldMapProvider.isImageReady();
  if (readyNow !== lastMapImageReady) {
    lastMapImageReady = readyNow;
    clearTerrainCache();
  }
  currentFrameId++;
  bakesThisFrame = 0;

  const minTx = Math.floor(viewLeft / TILE_SIZE_M);
  const maxTx = Math.floor(viewRight / TILE_SIZE_M);
  const minTy = Math.max(0, Math.floor(viewTop / TILE_SIZE_M));
  const maxTy = Math.min(
    Math.floor(WORLD_CONFIG.WORLD_HEIGHT_METERS / TILE_SIZE_M),
    Math.floor(viewBottom / TILE_SIZE_M)
  );

  const tilesXTotal = Math.round(WORLD_CONFIG.WORLD_WIDTH_METERS / TILE_SIZE_M);

  const prevSmooth = ctx.imageSmoothingEnabled;
  ctx.imageSmoothingEnabled = true;

  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      const wrappedTx = ((tx % tilesXTotal) + tilesXTotal) % tilesXTotal;
      const key = `${wrappedTx}_${ty}`;
      let entry = tileCache.get(key);

      if (!entry) {
        const canvas = document.createElement('canvas');
        const full = bakesThisFrame < maxBakesPerFrame;
        paintTileCanvas(canvas, wrappedTx, ty, full ? TILE_PX : 24);
        if (full) bakesThisFrame++;
        entry = {
          key,
          tx: wrappedTx,
          ty,
          canvas,
          lastUsedFrame: currentFrameId,
          isFullQuality: full,
        };
        tileCache.set(key, entry);
      } else if (!entry.isFullQuality && bakesThisFrame < maxBakesPerFrame) {
        paintTileCanvas(entry.canvas, wrappedTx, ty, TILE_PX);
        entry.isFullQuality = true;
        bakesThisFrame++;
      }

      entry.lastUsedFrame = currentFrameId;

      const drawX = tx * TILE_SIZE_M - cameraX;
      const drawY = ty * TILE_SIZE_M - cameraY;
      ctx.drawImage(entry.canvas, drawX, drawY, TILE_SIZE_M + 0.35, TILE_SIZE_M + 0.35);
    }
  }

  ctx.imageSmoothingEnabled = prevSmooth;
  evictOldTiles();

  // Animated water wave glints strictly over ocean & inland water tiles
  if (showWaves) {
    const waveStep = 14;
    const startX = Math.floor((viewLeft - waveStep) / waveStep) * waveStep;
    const endX = viewRight + waveStep;
    const startY = Math.floor((viewTop - waveStep) / waveStep) * waveStep;
    const endY = viewBottom + waveStep;

    ctx.strokeStyle = 'rgba(186, 230, 253, 0.16)';
    ctx.lineWidth = 0.16;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let gx = startX; gx <= endX; gx += waveStep) {
      for (let gy = startY; gy <= endY; gy += waveStep) {
        const wx = wrapWorldX(gx);
        if (!worldMapProvider.isWaterAt(wx, gy) && !worldMapProvider.isInlandWaterAt(wx, gy)) {
          continue;
        }
        const offset = Math.sin((gx + gy) * 0.12 + timeSec * 1.4) * 1.1;
        const px = gx - cameraX + (Math.round(gy / waveStep) % 2 === 0 ? 2.4 : -2.4);
        const py = gy - cameraY + offset;
        ctx.moveTo(px - 1.6, py);
        ctx.quadraticCurveTo(px, py - 0.55, px + 1.6, py);
      }
    }
    ctx.stroke();
  }
}
