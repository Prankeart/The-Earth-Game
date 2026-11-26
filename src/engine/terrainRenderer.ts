import { clamp } from '../utils/prng';
import { WORLD_CONFIG, wrapWorldX } from './worldConfig';
import { worldMapProvider } from './worldMapProvider';

const TILE_SIZE_M = WORLD_CONFIG.TERRAIN_TILE_SIZE_METERS; // 128m
const TILE_PX = 96; // 96x96 relief texture per 128m tile (0.75 px/m, smooth bilinear upscale)
const MAX_CACHED_TILES = 144;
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

function tileHash(wx: number, wy: number): number {
  const ix = Math.floor(wx * 0.75);
  const iy = Math.floor(wy * 0.75);
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263);
  n = (n ^ (n >>> 13)) | 0;
  n = Math.imul(n, 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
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

function sampleTerrainPixelColor(
  wx: number,
  wy: number
): [number, number, number] {
  const elev = worldMapProvider.getElevationAt(wx, wy);
  const inland = worldMapProvider.isInlandWaterAt(wx, wy);

  if (inland) {
    const grain = (tileHash(wx * 0.5, wy * 0.5) - 0.5) * 10;
    return [
      clamp(16 + grain, 0, 255),
      clamp(168 + grain * 1.2, 0, 255),
      clamp(142 + grain, 0, 255),
    ];
  }

  // Ocean & shallow coastal shelf
  if (elev <= WORLD_CONFIG.SEA_LEVEL) {
    if (elev > -2.6) {
      // Sunlit surf / shoreline foam band
      const foamT = clamp((elev + 2.6) / 2.6, 0, 1);
      return lerpColor(64, 205, 224, 186, 240, 248, foamT);
    }
    if (elev > -26) {
      const shelfT = clamp((elev + 26) / 23.4, 0, 1);
      return lerpColor(13, 98, 134, 56, 198, 222, shelfT);
    }
    const deepT = clamp((elev + 180) / 154, 0, 1);
    return lerpColor(8, 66, 98, 13, 98, 134, deepT);
  }

  // Central finite-difference normal for soft 3D top-left hillshade
  const step = 3.2;
  const eL = worldMapProvider.getElevationAt(wx - step, wy);
  const eR = worldMapProvider.getElevationAt(wx + step, wy);
  const eU = worldMapProvider.getElevationAt(wx, wy - step);
  const eD = worldMapProvider.getElevationAt(wx, wy + step);

  const dzdx = (eR - eL) / (step * 2);
  const dzdy = (eD - eU) / (step * 2);

  // Exaggerate vertical relief gently so top-down height differences read clearly
  const reliefScale = 2.2;
  const nx = -dzdx * reliefScale;
  const ny = -dzdy * reliefScale;
  const nz = 1.0;
  const invLen = 1 / Math.hypot(nx, ny, nz);
  // Top-left warm sun light vector (-0.62, -0.62, 0.48)
  const dot = (nx * -0.62 + ny * -0.62 + nz * 0.48) * invLen;
  const hillshade = clamp(0.82 + dot * 0.42, 0.58, 1.18);

  const grain = (tileHash(wx, wy) - 0.5) * 14;
  const macroGrain = (tileHash(wx * 0.22, wy * 0.22) - 0.5) * 12;

  let r = 240;
  let g = 208;
  let b = 144;

  if (elev <= WORLD_CONFIG.BEACH_MAX_ELEVATION) {
    // Sandy beach transitioning into lush coastal grass
    const t = clamp(elev / WORLD_CONFIG.BEACH_MAX_ELEVATION, 0, 1);
    if (t < 0.58) {
      [r, g, b] = lerpColor(246, 224, 158, 232, 200, 126, t / 0.58);
    } else {
      [r, g, b] = lerpColor(232, 200, 126, 134, 198, 98, (t - 0.58) / 0.42);
    }
  } else if (elev <= WORLD_CONFIG.LOWLAND_MAX_ELEVATION) {
    // Vibrant tropical / temperate plains with soft meadow variation
    const t = clamp(
      (elev - WORLD_CONFIG.BEACH_MAX_ELEVATION) /
        (WORLD_CONFIG.LOWLAND_MAX_ELEVATION - WORLD_CONFIG.BEACH_MAX_ELEVATION),
      0,
      1
    );
    [r, g, b] = lerpColor(134, 198, 98, 174, 182, 86, t);
  } else if (elev <= WORLD_CONFIG.PLATEAU_MAX_ELEVATION) {
    // Warm golden-ochre plateau & foothills
    const t = clamp(
      (elev - WORLD_CONFIG.LOWLAND_MAX_ELEVATION) /
        (WORLD_CONFIG.PLATEAU_MAX_ELEVATION - WORLD_CONFIG.LOWLAND_MAX_ELEVATION),
      0,
      1
    );
    [r, g, b] = lerpColor(174, 182, 86, 212, 142, 64, t);
  } else if (elev <= WORLD_CONFIG.HIGHLAND_MAX_ELEVATION) {
    // Rocky highland / mountain slopes
    const t = clamp(
      (elev - WORLD_CONFIG.PLATEAU_MAX_ELEVATION) /
        (WORLD_CONFIG.HIGHLAND_MAX_ELEVATION - WORLD_CONFIG.PLATEAU_MAX_ELEVATION),
      0,
      1
    );
    [r, g, b] = lerpColor(212, 142, 64, 152, 88, 52, t);
  } else {
    // High impassable mountain peaks -> granite & alpine ridge highlights
    const t = clamp(
      (elev - WORLD_CONFIG.HIGHLAND_MAX_ELEVATION) /
        (WORLD_CONFIG.MAX_ELEVATION_METERS - WORLD_CONFIG.HIGHLAND_MAX_ELEVATION),
      0,
      1
    );
    if (t < 0.65) {
      [r, g, b] = lerpColor(152, 88, 52, 118, 96, 86, t / 0.65);
    } else {
      [r, g, b] = lerpColor(118, 96, 86, 216, 222, 228, (t - 0.65) / 0.35);
    }
  }

  // Subtle contour & cliff darkening where slope exceeds walkable threshold
  const slopeMag = Math.hypot(dzdx, dzdy);
  const cliffShade =
    slopeMag > WORLD_CONFIG.MAX_WALKABLE_SLOPE * 0.85
      ? clamp(1 - (slopeMag - WORLD_CONFIG.MAX_WALKABLE_SLOPE * 0.85) * 0.38, 0.68, 1)
      : 1;

  // Soft elevation ambient lift so higher peaks feel slightly brighter on sunlit ridges
  const elevLift = clamp(elev / 3200, 0, 0.12);
  const totalShade = hillshade * cliffShade + elevLift;

  return [
    clamp(r * totalShade + grain + macroGrain * 0.6, 0, 255),
    clamp(g * totalShade + grain * 0.9 + macroGrain * 0.5, 0, 255),
    clamp(b * totalShade + grain * 0.7 + macroGrain * 0.4, 0, 255),
  ];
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

  for (let py = 0; py < resolutionPx; py++) {
    const wy = baseWy + (py + 0.5) * stepM;
    for (let px = 0; px < resolutionPx; px++) {
      const wx = baseWx + (px + 0.5) * stepM;
      const [r, g, b] = sampleTerrainPixelColor(wx, wy);
      const idx = (py * resolutionPx + px) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);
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
        paintTileCanvas(canvas, wrappedTx, ty, full ? TILE_PX : 20);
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

      // Camera-relative position avoids 32-bit float matrix jitter at 40,000 km
      const drawX = tx * TILE_SIZE_M - cameraX;
      const drawY = ty * TILE_SIZE_M - cameraY;
      // +0.35m overlap eliminates hairline subpixel seams between adjacent tiles
      ctx.drawImage(entry.canvas, drawX, drawY, TILE_SIZE_M + 0.35, TILE_SIZE_M + 0.35);
    }
  }

  ctx.imageSmoothingEnabled = prevSmooth;
  evictOldTiles();

  // Animated water wave glints strictly over ocean & inland water tiles
  if (showWaves) {
    const waveStep = 14; // meters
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
