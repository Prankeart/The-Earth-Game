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
  SHORE_BAND_METERS: 6.5,
  BEACH_MAX_ELEVATION: 5.5,
  LOWLAND_MAX_ELEVATION: 290,
  PLATEAU_MAX_ELEVATION: 1100,
  HIGHLAND_MAX_ELEVATION: 2250,
  MAX_ELEVATION_METERS: 4200,
  INLAND_WATER_ELEVATION: -1.4,

  // Walkability & Mountain slope thresholds
  MAX_WALKABLE_SLOPE: 0.62,
  MOUNTAIN_IMPASSABLE_ELEVATION: 1750,

  // 3D Hillshading & Relief parameters (pronounced top-left warm sunlight)
  HILLSHADE_RELIEF_SCALE: 2.85,
  HILLSHADE_LIGHT_X: -0.64,
  HILLSHADE_LIGHT_Y: -0.64,
  HILLSHADE_LIGHT_Z: 0.42,

  // Tree placement & climate-belt parameters
  TREE_MIN_ELEVATION: 1.6,
  TREE_MAX_ELEVATION: 1850,
  TREE_MAX_SLOPE: 0.38,
  TREE_MIN_SPACING_METERS: 4.1,
  TREE_CLUSTER_DENSITY: 0.86,
  TREE_CHUNK_SIZE_METERS: 128,

  // Terrain & gameplay chunking
  TERRAIN_TILE_SIZE_METERS: 64,
  TERRAIN_TILE_PX: 192, // 3 px/m high-clarity anti-aliased relief & shoreline tile texture
  TERRAIN_MAX_CACHED_TILES: 240,
  REGION_SIZE_METERS: 1000, // 1 km x 1 km gameplay regions (exact divisor of 40,000 km)
  WORLD_MAP_ASSET_PATH: './assets/aistudio/hazine_av__a0890c82.png',
} as const;

export interface LatLon {
  lat: number; // +90 (North) .. -90 (South), 0 = Equator
  lon: number; // -180 (West) .. +180 (East)
}

export function wrapWorldX(x: number): number {
  const w = WORLD_CONFIG.WORLD_WIDTH_METERS;
  const r = x % w;
  return r < 0 ? r + w : r;
}

export function clampWorldY(y: number): number {
  return Math.max(1200, Math.min(WORLD_CONFIG.WORLD_HEIGHT_METERS - 1200, y));
}

export function worldToLatLon(wx: number, wy: number): LatLon {
  const x = wrapWorldX(wx);
  const y = Math.max(0, Math.min(WORLD_CONFIG.WORLD_HEIGHT_METERS, wy));
  const lon = (x / WORLD_CONFIG.WORLD_WIDTH_METERS) * 360 - 180;
  const lat = 90 - (y / WORLD_CONFIG.WORLD_HEIGHT_METERS) * 180;
  return { lat, lon };
}

export function latLonToWorld(lat: number, lon: number): { wx: number; wy: number } {
  const clampedLat = Math.max(-90, Math.min(90, lat));
  const wx = wrapWorldX(((lon + 180) / 360) * WORLD_CONFIG.WORLD_WIDTH_METERS);
  const wy = ((90 - clampedLat) / 180) * WORLD_CONFIG.WORLD_HEIGHT_METERS;
  return { wx, wy };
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
