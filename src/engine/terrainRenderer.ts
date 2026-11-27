import { clamp } from '../utils/prng';
import { WORLD_CONFIG, worldToLatLon, wrapWorldX } from './worldConfig';
import { worldMapProvider } from './worldMapProvider';

const TILE_SIZE_M = WORLD_CONFIG.TERRAIN_TILE_SIZE_METERS; // 64m
const TILE_PX = WORLD_CONFIG.TERRAIN_TILE_PX; // 192 px (3 px/m)
const LOW_LOD_PX = 64; // 1 px/m smooth placeholder while streaming
const MAX_CACHED_TILES = WORLD_CONFIG.TERRAIN_MAX_CACHED_TILES;
const MAX_BAKES_PER_FRAME = 4;
const TERRAIN_CACHE_VERSION = 2;
const DEBUG_TERRAIN_CLASSIFICATION = false;

const SEA_LEVEL = WORLD_CONFIG.SEA_LEVEL;
const SURF_ZONE_DEPTH_M = SEA_LEVEL - 1.8;
const SHALLOW_WATER_DEPTH_M = SEA_LEVEL - 6.0;
const SHELF_WATER_DEPTH_M = SEA_LEVEL - 36.0;
const ABYSS_WATER_DEPTH_M = SEA_LEVEL - 145.0;

// Shallow surf/lagoon turquoise vs warm dry beach & darker wet sand rim
const SURF_WATER_EDGE_RGB: readonly [number, number, number] = [44, 204, 212];
const SURF_WATER_DEEP_RGB: readonly [number, number, number] = [20, 172, 192];
const SHALLOW_LAGOON_DEEP_RGB: readonly [number, number, number] = [14, 128, 168];
const SHELF_DEEP_RGB: readonly [number, number, number] = [11, 84, 132];
const MID_OCEAN_RGB: readonly [number, number, number] = [8, 56, 98];
const ABYSS_OCEAN_RGB: readonly [number, number, number] = [6, 40, 76];

const DRY_BEACH_SAND_RGB: readonly [number, number, number] = [246, 224, 160];
const WET_BEACH_SAND_RGB: readonly [number, number, number] = [176, 142, 88];
const SHORE_SEA_FEATHER_HALF_M = 0.36;

// Shoreline contour & foam styling constants
const SHORE_EDGE_LINE_COLOR = 'rgba(12, 74, 110, 0.45)';
const SHORE_EDGE_LINE_OFFSET_M = -0.15;
const SHORE_EDGE_LINE_WIDTH_M = 0.3;
const SHORE_SWASH_COLOR_RGB = '152, 240, 248';
const SHORE_SWASH_WIDTH_M = 1.0;
const SHORE_FOAM_WIDTH_M = 0.55;
const SHORE_FOAM_BASE_ALPHA = 0.7;
const SHORE_FOAM_PULSE_ALPHA = 0.28;

// 1m-spaced elevation grid with 1m overlap border [-1 .. TILE_SIZE_M + 1] => 67 x 67
const ELEV_GRID_PAD = 1;
const ELEV_GRID_DIM = TILE_SIZE_M + 1 + ELEV_GRID_PAD * 2; // 67
const INLAND_GRID_STEP = 2; // 2m spacing across [0 .. 64] => 33 x 33
const INLAND_GRID_DIM = TILE_SIZE_M / INLAND_GRID_STEP + 1; // 33

interface ShoreSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  nx: number; // unit outward normal toward water
  ny: number;
}

interface CachedTerrainTile {
  key: string;
  tx: number;
  ty: number;
  canvas: HTMLCanvasElement;
  lastUsedFrame: number;
  isFullQuality: boolean;
  hasWater: boolean;
  shoreSegments: ShoreSegment[];
}

const tileCache = new Map<string, CachedTerrainTile>();
let bakesThisFrame = 0;
let currentFrameId = 0;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hash2i(ix: number, iy: number, salt = 0): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(salt, 1442695041);
  n = (n ^ (n >>> 13)) | 0;
  n = Math.imul(n, 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function tileHash(wx: number, wy: number, salt = 0): number {
  return hash2i(Math.floor(wx * 1.15), Math.floor(wy * 1.15), salt);
}

function smoothPatchNoise(x: number, y: number, salt = 17): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2i(ix, iy, salt);
  const b = hash2i(ix + 1, iy, salt);
  const c = hash2i(ix, iy + 1, salt);
  const d = hash2i(ix + 1, iy + 1, salt);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function periodicSmoothNoise(
  x: number,
  y: number,
  periodX: number,
  periodY: number,
  salt: number
): number {
  const ix0 = ((Math.floor(x) % periodX) + periodX) % periodX;
  const iy0 = ((Math.floor(y) % periodY) + periodY) % periodY;
  const ix1 = (ix0 + 1) % periodX;
  const iy1 = (iy0 + 1) % periodY;
  const fx = x - Math.floor(x);
  const fy = y - Math.floor(y);
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2i(ix0, iy0, salt);
  const b = hash2i(ix1, iy0, salt);
  const c = hash2i(ix0, iy1, salt);
  const d = hash2i(ix1, iy1, salt);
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

// ============================================================================
// Seamless 128x128 world-anchored procedural surface LUTs (zero tile borders)
// ============================================================================
const LUT_SIZE = 128;

interface SurfaceLuts {
  grass: Float32Array;
  sand: Float32Array;
  soil: Float32Array;
  rock: Float32Array;
  caustic: Float32Array;
}

let cachedSurfaceLuts: SurfaceLuts | null = null;

function getSurfaceLuts(): SurfaceLuts {
  if (cachedSurfaceLuts) return cachedSurfaceLuts;

  const total = LUT_SIZE * LUT_SIZE;
  const grass = new Float32Array(total);
  const sand = new Float32Array(total);
  const soil = new Float32Array(total);
  const rock = new Float32Array(total);
  const caustic = new Float32Array(total);

  for (let y = 0; y < LUT_SIZE; y++) {
    const ny = (y / LUT_SIZE) * Math.PI * 2;
    const uy = y / LUT_SIZE;
    for (let x = 0; x < LUT_SIZE; x++) {
      const nx = (x / LUT_SIZE) * Math.PI * 2;
      const ux = x / LUT_SIZE;
      const idx = y * LUT_SIZE + x;

      // Grass: gentle blades + meadow mottling (exact integer periods)
      const gWave = periodicSmoothNoise(ux * 24, uy * 32, 24, 32, 11) - 0.5;
      const gTuft = periodicSmoothNoise(ux * 48, uy * 64, 48, 64, 19) - 0.5;
      grass[idx] = gWave * 16 + gTuft * 11;

      // Sand: wind-sculpted diagonal dune ripples + fine quartz sparkles
      const ripple = Math.sin(nx * 4 + ny * 2 + Math.sin(nx * 2 - ny * 2) * 0.9);
      const grain = (hash2i(x, y, 71) - 0.5) * 2;
      sand[idx] = ripple * 6.5 + grain * 5.0;

      // Soil: organic crumbly earth pockets
      const sBroad = periodicSmoothNoise(ux * 16, uy * 16, 16, 16, 41) - 0.5;
      const sFine = periodicSmoothNoise(ux * 40, uy * 40, 40, 40, 53) - 0.5;
      soil[idx] = sBroad * 18 + sFine * 14;

      // Rock: crisp stratified mineral ridges & fractures
      const strataNoise = periodicSmoothNoise(ux * 12, uy * 12, 12, 12, 97) * 3.1;
      const strata = Math.abs(Math.sin(nx * 3 - ny * 5 + strataNoise));
      const grit = (hash2i(x, y, 109) - 0.5) * 14;
      rock[idx] = (strata - 0.5) * 24 + grit;

      // Water Caustics: luminous Voronoi-like cellular web for shallows & mid-shelf
      const cx1 = Math.sin(nx * 3 + Math.cos(ny * 2 + nx) * 1.15);
      const cy1 = Math.cos(ny * 3 - Math.sin(nx * 2 - ny) * 1.15);
      const c2 = Math.sin(nx * 5 - ny * 4 + Math.sin(ny * 3) * 0.8);
      const web1 = Math.pow(1 - Math.min(1, Math.abs(cx1 + cy1) * 0.58), 3.2);
      const web2 = Math.pow(1 - Math.min(1, Math.abs(c2) * 0.85), 2.8);
      caustic[idx] = clamp(web1 * 0.78 + web2 * 0.45, 0, 1);
    }
  }

  cachedSurfaceLuts = { grass, sand, soil, rock, caustic };
  return cachedSurfaceLuts;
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
  const dim = 5;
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

// Smooth bilinear sample on the padded 67x67 1m elevation grid (mx, my in [-1 .. 65])
function sampleElevGrid(elevGrid: Float32Array, mx: number, my: number): number {
  const gx = clamp(mx + ELEV_GRID_PAD, 0, ELEV_GRID_DIM - 1.0001);
  const gy = clamp(my + ELEV_GRID_PAD, 0, ELEV_GRID_DIM - 1.0001);
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const fx = gx - x0;
  const fy = gy - y0;
  const i00 = y0 * ELEV_GRID_DIM + x0;
  const i10 = i00 + 1;
  const i01 = i00 + ELEV_GRID_DIM;
  const i11 = i01 + 1;
  return (
    elevGrid[i00] * (1 - fx) * (1 - fy) +
    elevGrid[i10] * fx * (1 - fy) +
    elevGrid[i01] * (1 - fx) * fy +
    elevGrid[i11] * fx * fy
  );
}

function sampleOceanColor(
  wx: number,
  wy: number,
  elev: number,
  causticLutVal: number
): [number, number, number] {
  // Multi-scale coherent seabed & current variation so deep sea is never flat
  const currentSwell = smoothPatchNoise(wx * 0.022, wy * 0.022, 401);
  const seabedMottle = smoothPatchNoise(wx * 0.095, wy * 0.095, 433);
  const reefNoise = smoothPatchNoise(wx * 0.24, wy * 0.24, 467);

  let r: number;
  let g: number;
  let b: number;

  if (elev > SURF_ZONE_DEPTH_M) {
    // Vivid turquoise-cyan shallow surf hugging the beach edge for crisp water/sand contrast
    const t = smoothstep(SURF_ZONE_DEPTH_M, SEA_LEVEL + 0.15, elev);
    [r, g, b] = lerpColor(
      SURF_WATER_DEEP_RGB[0],
      SURF_WATER_DEEP_RGB[1],
      SURF_WATER_DEEP_RGB[2],
      SURF_WATER_EDGE_RGB[0],
      SURF_WATER_EDGE_RGB[1],
      SURF_WATER_EDGE_RGB[2],
      t
    );
  } else if (elev > SHALLOW_WATER_DEPTH_M) {
    // Luminous turquoise-aqua shallow lagoon (-6m..-1.8m)
    const t = smoothstep(SHALLOW_WATER_DEPTH_M, SURF_ZONE_DEPTH_M, elev);
    [r, g, b] = lerpColor(
      SHALLOW_LAGOON_DEEP_RGB[0],
      SHALLOW_LAGOON_DEEP_RGB[1],
      SHALLOW_LAGOON_DEEP_RGB[2],
      SURF_WATER_DEEP_RGB[0],
      SURF_WATER_DEEP_RGB[1],
      SURF_WATER_DEEP_RGB[2],
      t
    );
  } else if (elev > SHELF_WATER_DEPTH_M) {
    // Vibrant continental shelf cerulean
    const t = smoothstep(SHELF_WATER_DEPTH_M, SHALLOW_WATER_DEPTH_M, elev);
    [r, g, b] = lerpColor(
      SHELF_DEEP_RGB[0],
      SHELF_DEEP_RGB[1],
      SHELF_DEEP_RGB[2],
      SHALLOW_LAGOON_DEEP_RGB[0],
      SHALLOW_LAGOON_DEEP_RGB[1],
      SHALLOW_LAGOON_DEEP_RGB[2],
      t
    );
  } else if (elev > ABYSS_WATER_DEPTH_M) {
    // Mid oceanic sapphire
    const t = smoothstep(ABYSS_WATER_DEPTH_M, SHELF_WATER_DEPTH_M, elev);
    [r, g, b] = lerpColor(
      MID_OCEAN_RGB[0],
      MID_OCEAN_RGB[1],
      MID_OCEAN_RGB[2],
      SHELF_DEEP_RGB[0],
      SHELF_DEEP_RGB[1],
      SHELF_DEEP_RGB[2],
      t
    );
  } else {
    // Deep pelagic abyssal blue
    const t = clamp((elev + 320) / 175, 0, 1);
    [r, g, b] = lerpColor(
      ABYSS_OCEAN_RGB[0],
      ABYSS_OCEAN_RGB[1],
      ABYSS_OCEAN_RGB[2],
      MID_OCEAN_RGB[0],
      MID_OCEAN_RGB[1],
      MID_OCEAN_RGB[2],
      t
    );
  }

  // Subtle bathymetric contour step highlights (-7.5m, -22m) for volumetric depth perception
  const shelfBand = Math.exp(-Math.pow((elev + 7.5) / 1.4, 2)) * 8;
  const dropBand = Math.exp(-Math.pow((elev + 22) / 3.0, 2)) * -7;

  // Seabed reef variation in shallows (cool-weighted so surf never turns beige) + broad current modulation
  const shallowMask = smoothstep(-45, -2.2, elev);
  const sandbarTint = (seabedMottle - 0.5) * 16 * shallowMask + (reefNoise - 0.5) * 9 * shallowMask;
  const deepCurrent = (currentSwell - 0.5) * (12 + 8 * (1 - shallowMask));

  // Sunlit caustic light webs shimmering on shallow & shelf seabed
  const causticStrength = smoothstep(-36, -1.5, elev) * (1 - smoothstep(-0.6, 0.3, elev) * 0.55);
  const causticBoost = causticLutVal * causticStrength * 20;

  return [
    clamp(r + deepCurrent * 0.4 + sandbarTint * 0.35 + causticBoost * 0.42 + shelfBand * 0.6 + dropBand, 0, 255),
    clamp(g + deepCurrent * 0.85 + sandbarTint * 0.85 + causticBoost * 0.92 + shelfBand * 1.05 + dropBand * 0.8, 0, 255),
    clamp(b + deepCurrent * 1.05 + sandbarTint * 0.8 + causticBoost * 0.96 + shelfBand * 0.95 + dropBand * 0.4, 0, 255),
  ];
}

function sampleInlandWaterColor(
  wx: number,
  wy: number,
  causticLutVal: number
): [number, number, number] {
  const ripple = (smoothPatchNoise(wx * 0.24, wy * 0.24, 7) - 0.5) * 18;
  const shimmer = causticLutVal * 20;
  return [
    clamp(22 + ripple * 0.6 + shimmer * 0.55, 0, 255),
    clamp(168 + ripple * 1.05 + shimmer * 0.95, 0, 255),
    clamp(150 + ripple * 0.9 + shimmer * 0.85, 0, 255),
  ];
}

function sampleLandColor(
  wx: number,
  wy: number,
  elevRaw: number,
  dzdx: number,
  dzdy: number,
  moisture: number,
  coastFactor: number,
  lutIdx: number,
  luts: SurfaceLuts
): [number, number, number] {
  const elev = Math.max(0.05, elevRaw);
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

  const meadowPatch = smoothPatchNoise(wx * 0.085, wy * 0.085, 29);
  const microPatch = smoothPatchNoise(wx * 0.38, wy * 0.38, 67);
  const grain = (tileHash(wx, wy, 3) - 0.5) * 8;

  const aridWeight =
    absLat >= 16 && absLat <= 35
      ? clamp((0.58 - moisture) / 0.28, 0, 1)
      : clamp((0.30 - moisture) / 0.16, 0, 1) * clamp(1 - (absLat - 42) / 14, 0, 1);
  const borealWeight = clamp(Math.max((absLat - 52) / 12, (elev - 880) / 360), 0, 1);
  const tropicWeight = clamp((20 - absLat) / 10, 0, 1) * clamp((moisture - 0.36) / 0.28, 0, 1);

  let [gr, gg, gb] = lerpColor(118, 196, 86, 148, 212, 102, meadowPatch);
  if (tropicWeight > 0.01) {
    const [tr, tg, tb] = lerpColor(76, 178, 72, 106, 204, 84, meadowPatch);
    [gr, gg, gb] = lerpColor(gr, gg, gb, tr, tg, tb, tropicWeight);
  }
  if (borealWeight > 0.01) {
    const [br, bg, bb] = lerpColor(78, 134, 88, 102, 152, 98, meadowPatch);
    [gr, gg, gb] = lerpColor(gr, gg, gb, br, bg, bb, borealWeight);
  }

  const soilPatchT = clamp((microPatch - 0.62) / 0.32, 0, 0.38) * (1 - tropicWeight * 0.5);
  [gr, gg, gb] = lerpColor(gr, gg, gb, 174, 142, 92, soilPatchT);

  const [ar, ag, ab] = lerpColor(226, 194, 126, 204, 158, 96, meadowPatch * 0.7 + microPatch * 0.3);
  let [r, g, b] = lerpColor(gr, gg, gb, ar, ag, ab, aridWeight);

  const mudWeight =
    elev <= 11 && moisture > 0.62
      ? clamp((11 - elev) / 9, 0, 1) * clamp((moisture - 0.62) / 0.24, 0, 1) * clamp((meadowPatch - 0.28) / 0.5, 0, 1)
      : 0;
  if (mudWeight > 0.05) {
    const [mr, mg, mb] = lerpColor(114, 88, 60, 146, 114, 78, microPatch);
    [r, g, b] = lerpColor(r, g, b, mr, mg, mb, mudWeight * 0.85);
  }

  let sandWeight = 0;
  const duneNoise = (smoothPatchNoise(wx * 0.14, wy * 0.14, 151) - 0.5) * 1.35;
  const effectiveBeachElev = elev + duneNoise * smoothstep(0.3, 1.4, elev);
  const maxBeachElev = WORLD_CONFIG.BEACH_MAX_ELEVATION;
  if (effectiveBeachElev <= maxBeachElev) {
    // Realistic narrow shoreline beach: full golden sand along water edge, blending smoothly into dune grass
    const sandT =
      effectiveBeachElev <= 1.8
        ? 1
        : 1 - smoothstep(1.8, maxBeachElev, effectiveBeachElev);
    const wetRim =
      elev < SEA_LEVEL + 1.15 ? smoothstep(SEA_LEVEL + 1.15, SEA_LEVEL + 0.05, elev) : 0;
    const [sr, sg, sb] = lerpColor(
      DRY_BEACH_SAND_RGB[0],
      DRY_BEACH_SAND_RGB[1],
      DRY_BEACH_SAND_RGB[2],
      WET_BEACH_SAND_RGB[0],
      WET_BEACH_SAND_RGB[1],
      WET_BEACH_SAND_RGB[2],
      wetRim * 0.82
    );

    // Prevent sandy beaches from covering steep rocky headlands or high-latitude fjords
    const slopeSandMask = clamp(1 - (slopeMag - 0.14) / 0.22, 0.08, 1);
    const latSandMask = clamp(1 - (absLat - 52) / 18, 0.22, 1);
    const shoreProximityMask =
      elev < 1.2
        ? Math.max(smoothstep(1.2, 0.15, elev) * 0.82, clamp((coastFactor - 0.18) / 0.52, 0, 1))
        : clamp((coastFactor - 0.22) / 0.52, 0, 1);

    sandWeight =
      sandT *
      shoreProximityMask *
      slopeSandMask *
      latSandMask *
      (1 - mudWeight * 0.62);
    [r, g, b] = lerpColor(r, g, b, sr, sg, sb, sandWeight);
  }

  const slopeRockT = clamp((slopeMag - 0.30) / 0.38, 0, 1);
  const elevRockT = clamp((elev - 680) / 1150, 0, 1);
  const rockMix = clamp(Math.max(slopeRockT * 0.92, elevRockT * 0.88), 0, 1);
  if (rockMix > 0.03) {
    const [rr, rg, rb] = lerpColor(176, 134, 92, 126, 108, 98, clamp((elev - 1100) / 1400, 0, 1));
    [r, g, b] = lerpColor(r, g, b, rr, rg, rb, rockMix);
  }

  const snowT =
    clamp(Math.max((elev - 2450) / 850, (absLat - 71) / 11), 0, 1) *
    clamp(1 - slopeRockT * 0.55, 0.35, 1);
  if (snowT > 0.02) {
    [r, g, b] = lerpColor(r, g, b, 224, 232, 240, snowT);
  }

  const cliffShade =
    slopeMag > WORLD_CONFIG.MAX_WALKABLE_SLOPE * 0.78
      ? clamp(1 - (slopeMag - WORLD_CONFIG.MAX_WALKABLE_SLOPE * 0.78) * 0.42, 0.62, 1)
      : 1;
  const elevLift = clamp(elev / 3200, 0, 0.14);
  const totalShade = hillshade * cliffShade + elevLift;

  // Per-pixel seamless world-anchored micro-texture (zero tile seams)
  const grassWeight = clamp((1 - aridWeight) * (1 - sandWeight) * (1 - rockMix) * (1 - mudWeight) * (1 - snowT), 0, 1);
  const soilWeight = clamp(Math.max(aridWeight * (1 - sandWeight), soilPatchT) * (1 - rockMix), 0, 1);
  const texDetail =
    luts.grass[lutIdx] * grassWeight +
    luts.sand[lutIdx] * sandWeight +
    luts.soil[lutIdx] * soilWeight +
    luts.rock[lutIdx] * rockMix;

  return [
    clamp(r * totalShade + texDetail * 0.75 + grain + (microPatch - 0.5) * 8, 0, 255),
    clamp(g * totalShade + texDetail * 0.72 + grain * 0.9 + (microPatch - 0.5) * 7, 0, 255),
    clamp(b * totalShade + texDetail * 0.60 + grain * 0.75 + (microPatch - 0.5) * 6, 0, 255),
  ];
}

// Marching-squares zero-contour extraction over 1m-spaced [0..TILE_SIZE_M] elevation cells
function extractShoreSegments(elevGrid: Float32Array): ShoreSegment[] {
  const segments: ShoreSegment[] = [];
  const level = WORLD_CONFIG.SEA_LEVEL;

  const interp = (v1: number, v2: number): number => {
    const dv = v2 - v1;
    if (Math.abs(dv) < 1e-5) return 0.5;
    return clamp((level - v1) / dv, 0.02, 0.98);
  };

  for (let cy = 0; cy < TILE_SIZE_M; cy++) {
    const gy = cy + ELEV_GRID_PAD;
    const row0 = gy * ELEV_GRID_DIM;
    const row1 = (gy + 1) * ELEV_GRID_DIM;
    for (let cx = 0; cx < TILE_SIZE_M; cx++) {
      const gx = cx + ELEV_GRID_PAD;
      const v00 = elevGrid[row0 + gx];
      const v10 = elevGrid[row0 + gx + 1];
      const v11 = elevGrid[row1 + gx + 1];
      const v01 = elevGrid[row1 + gx];

      const b0 = v00 > level ? 1 : 0; // TL
      const b1 = v10 > level ? 2 : 0; // TR
      const b2 = v11 > level ? 4 : 0; // BR
      const b3 = v01 > level ? 8 : 0; // BL
      const mask = b0 | b1 | b2 | b3;
      if (mask === 0 || mask === 15) continue;

      // Edge crossings: 0=top, 1=right, 2=bottom, 3=left
      const pt = (edge: number): [number, number] => {
        switch (edge) {
          case 0:
            return [cx + interp(v00, v10), cy];
          case 1:
            return [cx + 1, cy + interp(v10, v11)];
          case 2:
            return [cx + interp(v01, v11), cy + 1];
          default:
            return [cx, cy + interp(v00, v01)];
        }
      };

      const pushPair = (eA: number, eB: number) => {
        const [x1, y1] = pt(eA);
        const [x2, y2] = pt(eB);
        const dx = x2 - x1;
        const dy = y2 - y1;
        const len = Math.hypot(dx, dy);
        if (len < 0.05) return;
        // Gradient of elevation at cell center points toward land; negate for seaward normal
        const gradX = (v10 + v11 - v00 - v01) * 0.5;
        const gradY = (v01 + v11 - v00 - v10) * 0.5;
        let nx = -dy / len;
        let ny = dx / len;
        if (nx * gradX + ny * gradY > 0) {
          nx = -nx;
          ny = -ny;
        }
        segments.push({ x1, y1, x2, y2, nx, ny });
      };

      switch (mask) {
        case 1:
        case 14:
          pushPair(3, 0);
          break;
        case 2:
        case 13:
          pushPair(0, 1);
          break;
        case 3:
        case 12:
          pushPair(3, 1);
          break;
        case 4:
        case 11:
          pushPair(1, 2);
          break;
        case 5: {
          const avg = (v00 + v10 + v11 + v01) * 0.25;
          if (avg > level) {
            pushPair(3, 2);
            pushPair(0, 1);
          } else {
            pushPair(3, 0);
            pushPair(1, 2);
          }
          break;
        }
        case 6:
        case 9:
          pushPair(0, 2);
          break;
        case 7:
        case 8:
          pushPair(3, 2);
          break;
        case 10: {
          const avg = (v00 + v10 + v11 + v01) * 0.25;
          if (avg > level) {
            pushPair(3, 0);
            pushPair(1, 2);
          } else {
            pushPair(3, 2);
            pushPair(0, 1);
          }
          break;
        }
      }
    }
  }

  return segments;
}

function paintTileCanvas(
  canvas: HTMLCanvasElement,
  tx: number,
  ty: number,
  resolutionPx: number,
  extractContours: boolean
): { hasWater: boolean; shoreSegments: ShoreSegment[] } {
  canvas.width = resolutionPx;
  canvas.height = resolutionPx;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { hasWater: false, shoreSegments: [] };

  const baseWx = tx * TILE_SIZE_M;
  const baseWy = ty * TILE_SIZE_M;

  // 1. Pre-sample 1m-spaced elevation grid with 1m overlap border (shared boundaries => 0 seams)
  const elevGrid = new Float32Array(ELEV_GRID_DIM * ELEV_GRID_DIM);
  let minElev = Infinity;
  for (let gy = 0; gy < ELEV_GRID_DIM; gy++) {
    const wy = baseWy + (gy - ELEV_GRID_PAD);
    for (let gx = 0; gx < ELEV_GRID_DIM; gx++) {
      const wx = baseWx + (gx - ELEV_GRID_PAD);
      const e = worldMapProvider.getElevationMeters(wx, wy);
      elevGrid[gy * ELEV_GRID_DIM + gx] = e;
      if (e < minElev) minElev = e;
    }
  }

  // 2. Pre-sample inland-water field on 2m grid for silky river/lake shoreline AA
  const inlandGrid = new Float32Array(INLAND_GRID_DIM * INLAND_GRID_DIM);
  let hasInlandWater = false;
  for (let iy = 0; iy < INLAND_GRID_DIM; iy++) {
    const wy = baseWy + iy * INLAND_GRID_STEP;
    for (let ix = 0; ix < INLAND_GRID_DIM; ix++) {
      const wx = baseWx + ix * INLAND_GRID_STEP;
      const isInland = worldMapProvider.isInlandWaterAt(wx, wy) ? 1 : 0;
      inlandGrid[iy * INLAND_GRID_DIM + ix] = isInland;
      if (isInland > 0) hasInlandWater = true;
    }
  }

  const climateGrid = sampleTileClimateGrid(baseWx, baseWy);
  const luts = getSurfaceLuts();

  const imgData = ctx.createImageData(resolutionPx, resolutionPx);
  const data = imgData.data;
  const stepM = TILE_SIZE_M / resolutionPx;
  const hasWater = minElev <= 0.4 || hasInlandWater;

  for (let py = 0; py < resolutionPx; py++) {
    const my = (py + 0.5) * stepM;
    const v = my / TILE_SIZE_M;
    const wy = baseWy + my;
    const lutY = (((Math.floor(wy * 3) % LUT_SIZE) + LUT_SIZE) % LUT_SIZE) << 7;

    for (let px = 0; px < resolutionPx; px++) {
      const mx = (px + 0.5) * stepM;
      const u = mx / TILE_SIZE_M;
      const wx = baseWx + mx;
      const lutX = ((Math.floor(wx * 3) % LUT_SIZE) + LUT_SIZE) % LUT_SIZE;
      const lutIdx = lutY | lutX;

      const baseElev = sampleElevGrid(elevGrid, mx, my);
      const inlandVal = hasInlandWater ? bilerpGrid(inlandGrid, INLAND_GRID_DIM, u, v) : 0;

      // Subtle continuous sub-meter coastline organic curve (prevents 1m grid facets when zoomed in)
      const nearShore = Math.abs(baseElev) < 3.2;
      const elev = nearShore
        ? baseElev +
          (smoothPatchNoise(wx * 0.42, wy * 0.42, 313) - 0.5) * 0.44 +
          (smoothPatchNoise(wx * 1.15, wy * 1.15, 619) - 0.5) * 0.2
        : baseElev;

      // Smooth sub-meter shoreline anti-aliasing (~0.72m feather across sea level)
      const seaBlend = smoothstep(
        SEA_LEVEL - SHORE_SEA_FEATHER_HALF_M,
        SEA_LEVEL + SHORE_SEA_FEATHER_HALF_M,
        elev
      );
      const inlandBlend = hasInlandWater ? smoothstep(0.32, 0.68, inlandVal) : 0;

      let r = 0;
      let g = 0;
      let b = 0;

      if (seaBlend <= 0.002 && inlandBlend <= 0.002) {
        [r, g, b] = sampleOceanColor(wx, wy, elev, luts.caustic[lutIdx]);
      } else if (seaBlend >= 0.998 && inlandBlend <= 0.002) {
        const moisture = bilerpGrid(climateGrid.moisture, climateGrid.dim, u, v);
        const coastFactor = bilerpGrid(climateGrid.coastFactor, climateGrid.dim, u, v);
        const dzdx = (sampleElevGrid(elevGrid, mx + 1, my) - sampleElevGrid(elevGrid, mx - 1, my)) * 0.5;
        const dzdy = (sampleElevGrid(elevGrid, mx, my + 1) - sampleElevGrid(elevGrid, mx, my - 1)) * 0.5;
        [r, g, b] = sampleLandColor(wx, wy, elev, dzdx, dzdy, moisture, coastFactor, lutIdx, luts);
      } else {
        // Coastal or riverbank blend zone: evaluate both and blend smoothly!
        const [wr, wg, wb] = sampleOceanColor(wx, wy, Math.min(elev, 0.15), luts.caustic[lutIdx]);
        const moisture = bilerpGrid(climateGrid.moisture, climateGrid.dim, u, v);
        const coastFactor = bilerpGrid(climateGrid.coastFactor, climateGrid.dim, u, v);
        const dzdx = (sampleElevGrid(elevGrid, mx + 1, my) - sampleElevGrid(elevGrid, mx - 1, my)) * 0.5;
        const dzdy = (sampleElevGrid(elevGrid, mx, my + 1) - sampleElevGrid(elevGrid, mx, my - 1)) * 0.5;
        const [lr, lg, lb] = sampleLandColor(
          wx,
          wy,
          Math.max(elev, 0.08),
          dzdx,
          dzdy,
          moisture,
          coastFactor,
          lutIdx,
          luts
        );
        [r, g, b] = lerpColor(wr, wg, wb, lr, lg, lb, seaBlend);
      }

      if (inlandBlend > 0.002) {
        const [ir, ig, ib] = sampleInlandWaterColor(wx, wy, luts.caustic[lutIdx]);
        [r, g, b] = lerpColor(r, g, b, ir, ig, ib, inlandBlend);
      }

      if (DEBUG_TERRAIN_CLASSIFICATION) {
        if (worldMapProvider.isWaterAt(wx, wy)) {
          r = 236;
          g = 72;
          b = 153;
        } else if (worldMapProvider.isInlandWaterAt(wx, wy)) {
          r = 250;
          g = 204;
          b = 21;
        } else if (worldMapProvider.isWalkableAt(wx, wy)) {
          r = 34;
          g = 197;
          b = 94;
        }
      }

      const pIdx = (py * resolutionPx + px) * 4;
      data[pIdx] = r;
      data[pIdx + 1] = g;
      data[pIdx + 2] = b;
      data[pIdx + 3] = 255;
    }
  }

  ctx.putImageData(imgData, 0, 0);

  const shoreSegments = extractContours && minElev <= 1.2 ? extractShoreSegments(elevGrid) : [];
  return { hasWater, shoreSegments };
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
 * Renders the 3D-shaded anti-aliased terrain tiles intersecting the camera viewport
 * plus animated shoreline surf ribbons & layered ocean swells/sparkles.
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
  maxBakesPerFrame = MAX_BAKES_PER_FRAME,
  lowQuality = false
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
  const visibleShoreTiles: Array<{ drawX: number; drawY: number; segments: ShoreSegment[] }> = [];

  const prevSmooth = ctx.imageSmoothingEnabled;
  ctx.imageSmoothingEnabled = true;

  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      const wrappedTx = ((tx % tilesXTotal) + tilesXTotal) % tilesXTotal;
      const key = `v${TERRAIN_CACHE_VERSION}_${DEBUG_TERRAIN_CLASSIFICATION ? 'dbg_' : ''}${wrappedTx}_${ty}`;
      let entry = tileCache.get(key);

      if (!entry) {
        const canvas = document.createElement('canvas');
        const full = bakesThisFrame < maxBakesPerFrame;
        const baked = paintTileCanvas(canvas, wrappedTx, ty, full ? TILE_PX : LOW_LOD_PX, full);
        if (full) bakesThisFrame++;
        entry = {
          key,
          tx: wrappedTx,
          ty,
          canvas,
          lastUsedFrame: currentFrameId,
          isFullQuality: full,
          hasWater: baked.hasWater,
          shoreSegments: baked.shoreSegments,
        };
        tileCache.set(key, entry);
      } else if (!entry.isFullQuality && bakesThisFrame < maxBakesPerFrame) {
        const baked = paintTileCanvas(entry.canvas, wrappedTx, ty, TILE_PX, true);
        entry.isFullQuality = true;
        entry.hasWater = baked.hasWater;
        entry.shoreSegments = baked.shoreSegments;
        bakesThisFrame++;
      }

      entry.lastUsedFrame = currentFrameId;

      const drawX = tx * TILE_SIZE_M - cameraX;
      const drawY = ty * TILE_SIZE_M - cameraY;
      ctx.drawImage(entry.canvas, drawX, drawY, TILE_SIZE_M + 0.12, TILE_SIZE_M + 0.12);

      if (showWaves && entry.shoreSegments.length > 0) {
        visibleShoreTiles.push({ drawX, drawY, segments: entry.shoreSegments });
      }
    }
  }

  ctx.imageSmoothingEnabled = prevSmooth;
  evictOldTiles();

  if (!showWaves) return;

  // 1. Animated shoreline surf & foam ribbons along marching-squares coastal contours
  if (visibleShoreTiles.length > 0) {
    const washPulse = Math.sin(timeSec * 1.35) * 0.5 + 0.5;
    const foamOffset = 0.22 + washPulse * 1.05;
    const outerOffset = 0.8 + Math.sin(timeSec * 1.35 - 0.9) * 0.75;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (!lowQuality) {
      // Dark-blue contrast edge line tucked just inside the landward shoreline lip
      ctx.strokeStyle = SHORE_EDGE_LINE_COLOR;
      ctx.lineWidth = SHORE_EDGE_LINE_WIDTH_M;
      ctx.beginPath();
      for (const tile of visibleShoreTiles) {
        for (const seg of tile.segments) {
          const ox = seg.nx * SHORE_EDGE_LINE_OFFSET_M;
          const oy = seg.ny * SHORE_EDGE_LINE_OFFSET_M;
          ctx.moveTo(tile.drawX + seg.x1 + ox, tile.drawY + seg.y1 + oy);
          ctx.lineTo(tile.drawX + seg.x2 + ox, tile.drawY + seg.y2 + oy);
        }
      }
      ctx.stroke();

      // Soft turquoise-aqua outer swash glow
      ctx.strokeStyle = `rgba(${SHORE_SWASH_COLOR_RGB}, ${(0.22 + (1 - washPulse) * 0.14).toFixed(3)})`;
      ctx.lineWidth = SHORE_SWASH_WIDTH_M;
      ctx.beginPath();
      for (const tile of visibleShoreTiles) {
        for (const seg of tile.segments) {
          const ox = seg.nx * outerOffset;
          const oy = seg.ny * outerOffset;
          ctx.moveTo(tile.drawX + seg.x1 + ox, tile.drawY + seg.y1 + oy);
          ctx.lineTo(tile.drawX + seg.x2 + ox, tile.drawY + seg.y2 + oy);
        }
      }
      ctx.stroke();
    }

    // Crisp, visible animated whitecap foam ribbon lapping onto the beach
    ctx.strokeStyle = `rgba(244, 254, 255, ${(
      SHORE_FOAM_BASE_ALPHA +
      washPulse * SHORE_FOAM_PULSE_ALPHA
    ).toFixed(3)})`;
    ctx.lineWidth = SHORE_FOAM_WIDTH_M;
    ctx.beginPath();
    for (const tile of visibleShoreTiles) {
      for (const seg of tile.segments) {
        const ox = seg.nx * foamOffset;
        const oy = seg.ny * foamOffset;
        ctx.moveTo(tile.drawX + seg.x1 + ox, tile.drawY + seg.y1 + oy);
        ctx.lineTo(tile.drawX + seg.x2 + ox, tile.drawY + seg.y2 + oy);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  // 2. Layered open-ocean swells, drifting wavelets & sunlit surface sparkles strictly over water
  ctx.save();
  ctx.lineCap = 'round';

  // Broad diagonal swell bands
  const swellStep = 18;
  const swellStartX = Math.floor((viewLeft - swellStep) / swellStep) * swellStep;
  const swellEndX = viewRight + swellStep;
  const swellStartY = Math.floor((viewTop - swellStep) / swellStep) * swellStep;
  const swellEndY = viewBottom + swellStep;

  ctx.strokeStyle = 'rgba(135, 224, 246, 0.09)';
  ctx.lineWidth = 0.85;
  ctx.beginPath();
  for (let gx = swellStartX; gx <= swellEndX; gx += swellStep) {
    for (let gy = swellStartY; gy <= swellEndY; gy += swellStep) {
      const wx = wrapWorldX(gx);
      if (worldMapProvider.getElevationMeters(wx, gy) > -1.4 && !worldMapProvider.isInlandWaterAt(wx, gy)) {
        continue;
      }
      const jitterX = (hash2i(Math.round(gx), Math.round(gy), 811) - 0.5) * 6.5;
      const jitterY = (hash2i(Math.round(gx), Math.round(gy), 823) - 0.5) * 6.5;
      const drift = Math.sin(timeSec * 0.85 + gx * 0.05 + gy * 0.04) * 1.4;
      const cx = gx + jitterX + drift - cameraX;
      const cy = gy + jitterY + drift * 0.45 - cameraY;
      ctx.moveTo(cx - 4.2, cy + 1.1);
      ctx.quadraticCurveTo(cx, cy - 0.9, cx + 4.2, cy - 0.3);
    }
  }
  ctx.stroke();

  // Crisp sunlit wave crests & shimmering glints
  const waveStep = 11;
  const wStartX = Math.floor((viewLeft - waveStep) / waveStep) * waveStep;
  const wEndX = viewRight + waveStep;
  const wStartY = Math.floor((viewTop - waveStep) / waveStep) * waveStep;
  const wEndY = viewBottom + waveStep;

  ctx.strokeStyle = 'rgba(222, 249, 255, 0.24)';
  ctx.lineWidth = 0.22;
  ctx.beginPath();
  for (let gx = wStartX; gx <= wEndX; gx += waveStep) {
    for (let gy = wStartY; gy <= wEndY; gy += waveStep) {
      const wx = wrapWorldX(gx);
      const elev = worldMapProvider.getElevationMeters(wx, gy);
      const isInland = elev > -1.2 && worldMapProvider.isInlandWaterAt(wx, gy);
      if (elev > -1.2 && !isInland) continue;

      const phase = hash2i(Math.round(gx), Math.round(gy), 907) * Math.PI * 2;
      const shimmer = Math.sin(timeSec * 1.65 + phase);
      if (shimmer < -0.15) continue;

      const offset = Math.sin((gx + gy) * 0.11 + timeSec * 1.45) * 0.95;
      const jx = (hash2i(Math.round(gx), Math.round(gy), 919) - 0.5) * 4.2;
      const jy = (hash2i(Math.round(gx), Math.round(gy), 929) - 0.5) * 4.2;
      const px = gx + jx - cameraX;
      const py = gy + jy + offset - cameraY;
      const halfLen = 1.2 + shimmer * 0.85;
      ctx.moveTo(px - halfLen, py + 0.22);
      ctx.quadraticCurveTo(px, py - 0.45, px + halfLen, py + 0.12);
    }
  }
  ctx.stroke();

  // Tiny sunlit water glints
  ctx.fillStyle = 'rgba(244, 254, 255, 0.28)';
  ctx.beginPath();
  for (let gx = wStartX; gx <= wEndX; gx += waveStep * 2) {
    for (let gy = wStartY; gy <= wEndY; gy += waveStep * 2) {
      const wx = wrapWorldX(gx);
      if (worldMapProvider.getElevationMeters(wx, gy) > -1.5) continue;
      const glintPhase = hash2i(Math.round(gx), Math.round(gy), 947) * 6.28;
      const pulse = Math.sin(timeSec * 2.4 + glintPhase);
      if (pulse < 0.72) continue;
      const sx = gx + (hash2i(Math.round(gx), Math.round(gy), 953) - 0.5) * 9 - cameraX;
      const sy = gy + (hash2i(Math.round(gx), Math.round(gy), 967) - 0.5) * 9 - cameraY;
      const r = 0.22 + (pulse - 0.72) * 0.65;
      ctx.moveTo(sx + r, sy);
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
    }
  }
  ctx.fill();

  ctx.restore();
}
