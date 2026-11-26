/**
 * Central real-world scale & terrain configuration.
 * 1 world unit = 1 meter.
 * All tunable parameters (seaLevel, world scale, slope limits, tree density, chunk sizes) live here.
 */
export const WORLD_CONFIG = {
  // Real-world equirectangular globe dimensions (1 unit = 1 meter)
  WORLD_WIDTH_METERS: 40_000_000,
  WORLD_HEIGHT_METERS: 20_000_000,

  // Character & visual scale calibration
  HUMAN_HEIGHT_METERS: 1.75,
  PLAYER_RADIUS_METERS: 0.65,
  PLAYER_WALK_SPEED_MPS: 11.5,
  INLAND_WATER_SPEED_MULT: 0.6,

  // Camera zoom (pixels per meter) — preserves crisp top-down feel at 1m = 1 unit
  DEFAULT_FOOT_ZOOM: 15.0,
  DEFAULT_SAIL_ZOOM: 11.5,
  MIN_ZOOM: 7.0,
  MAX_ZOOM: 24.0,

  // Legacy-to-meter visual/gameplay conversion (15 legacy px = 1 meter)
  LEGACY_PX_PER_METER: 15.0,
  UNIT_TO_METER: 1 / 15.0,

  // Elevation & Sea Level (meters)
  SEA_LEVEL: 0,
  SHORE_BAND_METERS: 18,
  BEACH_MAX_ELEVATION: 24,
  LOWLAND_MAX_ELEVATION: 280,
  PLATEAU_MAX_ELEVATION: 1100,
  HIGHLAND_MAX_ELEVATION: 2200,
  MAX_ELEVATION_METERS: 4200,
  INLAND_WATER_ELEVATION: -1.4,

  // Walkability & Mountain slope thresholds
  MAX_WALKABLE_SLOPE: 0.62,
  MOUNTAIN_IMPASSABLE_ELEVATION: 1650,

  // Tree placement parameters (elevation, slope, spacing, density)
  TREE_MIN_ELEVATION: 4.5,
  TREE_MAX_ELEVATION: 1350,
  TREE_MAX_SLOPE: 0.38,
  TREE_MIN_SPACING_METERS: 6.8,
  TREE_CLUSTER_DENSITY: 0.68,
  TREE_CHUNK_SIZE_METERS: 128,

  // Terrain & gameplay chunking
  TERRAIN_TILE_SIZE_METERS: 128,
  TERRAIN_TILE_PX: 128, // 1 px/m baked relief tile texture
  REGION_SIZE_METERS: 1000, // 1 km x 1 km gameplay regions (exact divisor of 40,000 km)
  WORLD_MAP_ASSET_PATH: './assets/aistudio/hazine_av__a0890c82.png',
} as const;

export function wrapWorldX(x: number): number {
  const w = WORLD_CONFIG.WORLD_WIDTH_METERS;
  const r = x % w;
  return r < 0 ? r + w : r;
}

export function clampWorldY(y: number): number {
  return Math.max(1200, Math.min(WORLD_CONFIG.WORLD_HEIGHT_METERS - 1200, y));
}

export function shortestWorldDeltaX(fromX: number, toX: number): number {
  const w = WORLD_CONFIG.WORLD_WIDTH_METERS;
  let dx = toX - fromX;
  if (dx > w * 0.5) dx -= w;
  else if (dx < -w * 0.5) dx += w;
  return dx;
}

export function worldDistance(x1: number, y1: number, x2: number, y2: number): number {
  const dx = shortestWorldDeltaX(x1, x2);
  const dy = y2 - y1;
  return Math.hypot(dx, dy);
}
