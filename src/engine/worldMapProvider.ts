import { CoastalHarbor, TerrainSlope, WorldBiome } from '../types/game';
import { clamp, mulberry32 } from '../utils/prng';
import {
  clampWorldY,
  shortestWorldDeltaX,
  WORLD_CONFIG,
  wrapWorldX,
} from './worldConfig';

const GRID_W = 1024;
const GRID_H = 512;

const enum CellKind {
  OCEAN = 0,
  INLAND_WATER = 1,
  LOWLAND = 2,
  PLATEAU = 3,
  HIGHLAND = 4,
  PEAK = 5,
}

export interface CoastalSpawnPoint {
  playerX: number;
  playerY: number;
  boatX: number;
  boatY: number;
  boatAngle: number;
  coastAngle: number;
  regionName: string;
}

// Fast deterministic 2D value noise for micro-topography & coastal organic perturbation
function hash2(ix: number, iy: number, seed = 1337): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) | 0;
  n = Math.imul(n, 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function smoothNoise2(x: number, y: number, seed = 1337): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm2(x: number, y: number, seed = 1337, octaves = 3): number {
  let val = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    val += amp * (smoothNoise2(x * freq, y * freq, seed + i * 97) * 2 - 1);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return val / norm;
}

function classifyMapPixel(
  r: number,
  g: number,
  b: number,
  a: number
): { kind: CellKind; elevation: number } {
  if (a < 128) {
    return { kind: CellKind.OCEAN, elevation: -180 };
  }

  // Green inland water basins (Caspian, Aral, delta lakes): ~ (0, 208, 80)
  if (g > r + 48 && g > b + 28) {
    return { kind: CellKind.INLAND_WATER, elevation: WORLD_CONFIG.INLAND_WATER_ELEVATION };
  }

  // Ocean sky blue: ~ (144, 216, 248)
  if (b > r + 26 && b > 170) {
    return { kind: CellKind.OCEAN, elevation: -155 };
  }

  // Anti-aliased coastal transition (bluish-beige)
  if (b > r - 10 && b > 155 && r < 225) {
    return { kind: CellKind.OCEAN, elevation: -18 };
  }

  // Dark orange / russet steep mountain peaks: ~ (208, 112, 0)
  if (r >= 150 && g < 126 && b < 55) {
    return { kind: CellKind.PEAK, elevation: 2550 };
  }

  // Highland burnt orange: ~ (232, 128, 0)
  if (r >= 195 && g >= 115 && g < 162 && b < 68) {
    return { kind: CellKind.HIGHLAND, elevation: 1450 };
  }

  // Midland warm ochre / plateau: ~ (232, 184, 56)
  if (r >= 200 && g >= 155 && g <= 202 && b < 118) {
    return { kind: CellKind.PLATEAU, elevation: 460 };
  }

  // Lowland cream / coastal plains: ~ (240, 208, 144)
  if (r >= 195 && g >= 170 && b >= 95) {
    return { kind: CellKind.LOWLAND, elevation: 62 };
  }

  // Fallback warm land tone
  if (r > b + 25) {
    return { kind: CellKind.LOWLAND, elevation: 48 };
  }

  return { kind: CellKind.OCEAN, elevation: -140 };
}

interface MacroPortSpec {
  id: string;
  name: string;
  normX: number; // 0..1 across map width
  normY: number; // 0..1 across map height
  factionId: CoastalHarbor['factionId'];
}

const WORLD_PORT_SPECS: MacroPortSpec[] = [
  { id: 'port_mediterranean', name: 'Akdeniz Kraliyet Limanı', normX: 0.56, normY: 0.34, factionId: 'NEUTRAL' },
  { id: 'port_gibraltar', name: 'Cebelitarık Geçidi', normX: 0.47, normY: 0.35, factionId: 'IMPERIAL' },
  { id: 'port_caribbean', name: 'Altın Karayip Koyu', normX: 0.27, normY: 0.46, factionId: 'CORSAIR' },
  { id: 'port_brazil', name: 'Güney Atlantik İskelesi', normX: 0.37, normY: 0.65, factionId: 'CORSAIR' },
  { id: 'port_cape', name: 'Ümit Burnu Limanı', normX: 0.54, normY: 0.77, factionId: 'SUN_CLAN' },
  { id: 'port_malabar', name: 'Malabar Baharat Limanı', normX: 0.71, normY: 0.5, factionId: 'SUN_CLAN' },
  { id: 'port_east_sea', name: 'Doğu Denizi Tersanesi', normX: 0.85, normY: 0.37, factionId: 'IMPERIAL' },
  { id: 'port_oceania', name: 'Güney Mercan Limanı', normX: 0.89, normY: 0.73, factionId: 'NEUTRAL' },
];

const REGION_TITLE_POOL = [
  'Kızıl Kayalık',
  'Zümrüt Kıyı',
  'Altın Kum',
  'Fırtına Burnu',
  'Sakin Koy',
  'Mercan Sahili',
  'Güneş Körfezi',
  'Serin Yarımada',
  'Mavi Lagün',
  'Kuzey Rıhtımı',
];

class WorldMapProviderImpl {
  private readonly gridW = GRID_W;
  private readonly gridH = GRID_H;
  private elevationGrid = new Float32Array(GRID_W * GRID_H);
  private kindGrid = new Uint8Array(GRID_W * GRID_H);
  private coastalCandidates: number[] = []; // packed cell indices (gy * GRID_W + gx)
  private worldPorts: CoastalHarbor[] = [];
  private previewCanvas: HTMLCanvasElement | null = null;
  private imageLoaded = false;
  private readyListeners = new Set<() => void>();
  private loadingStarted = false;

  constructor() {
    this.buildProceduralFallbackGrid();
    this.startLoad();
  }

  public isImageReady(): boolean {
    return this.imageLoaded;
  }

  public onReady(cb: () => void): () => void {
    if (this.imageLoaded) {
      cb();
      return () => {};
    }
    this.readyListeners.add(cb);
    return () => {
      this.readyListeners.delete(cb);
    };
  }

  public whenReady(): Promise<void> {
    if (this.imageLoaded) return Promise.resolve();
    return new Promise((resolve) => {
      this.readyListeners.add(resolve);
    });
  }

  private buildProceduralFallbackGrid(): void {
    for (let gy = 0; gy < this.gridH; gy++) {
      const ny = gy / this.gridH;
      const latBand = Math.sin(ny * Math.PI);
      for (let gx = 0; gx < this.gridW; gx++) {
        const nx = gx / this.gridW;
        const n = fbm2(nx * 6.5, ny * 3.5, 42, 4) * 0.6 + fbm2(nx * 14, ny * 8, 99, 2) * 0.25;
        const v = n + (latBand - 0.38) * 0.45;
        const idx = gy * this.gridW + gx;
        if (v < 0.04) {
          this.kindGrid[idx] = CellKind.OCEAN;
          this.elevationGrid[idx] = -150;
        } else if (v < 0.28) {
          this.kindGrid[idx] = CellKind.LOWLAND;
          this.elevationGrid[idx] = 60;
        } else if (v < 0.48) {
          this.kindGrid[idx] = CellKind.PLATEAU;
          this.elevationGrid[idx] = 450;
        } else if (v < 0.68) {
          this.kindGrid[idx] = CellKind.HIGHLAND;
          this.elevationGrid[idx] = 1400;
        } else {
          this.kindGrid[idx] = CellKind.PEAK;
          this.elevationGrid[idx] = 2500;
        }
      }
    }
    this.rebuildCoastalIndexAndPorts();
  }

  private startLoad(): void {
    if (this.loadingStarted || typeof Image === 'undefined' || typeof document === 'undefined') {
      return;
    }
    this.loadingStarted = true;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        this.hydrateFromImage(img);
      } catch (err) {
        console.warn('WorldMapProvider image hydration failed, keeping fallback:', err);
      }
    };
    img.onerror = () => {
      console.warn('WorldMapProvider failed to load map asset:', WORLD_CONFIG.WORLD_MAP_ASSET_PATH);
    };
    img.src = WORLD_CONFIG.WORLD_MAP_ASSET_PATH;
  }

  private hydrateFromImage(img: HTMLImageElement): void {
    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    if (srcW < 64 || srcH < 64) return;

    // Detect non-transparent bounding box on a fast probe canvas so transparent borders don't clip coasts
    const probeCanvas = document.createElement('canvas');
    const probeW = Math.min(512, srcW);
    const probeH = Math.min(340, srcH);
    probeCanvas.width = probeW;
    probeCanvas.height = probeH;
    const probeCtx = probeCanvas.getContext('2d');
    if (!probeCtx) return;
    probeCtx.drawImage(img, 0, 0, probeW, probeH);
    const probeData = probeCtx.getImageData(0, 0, probeW, probeH).data;

    let minPx = probeW;
    let maxPx = 0;
    let minPy = probeH;
    let maxPy = 0;
    for (let y = 0; y < probeH; y++) {
      for (let x = 0; x < probeW; x++) {
        const a = probeData[(y * probeW + x) * 4 + 3];
        if (a >= 128) {
          if (x < minPx) minPx = x;
          if (x > maxPx) maxPx = x;
          if (y < minPy) minPy = y;
          if (y > maxPy) maxPy = y;
        }
      }
    }

    const cropX = maxPx > minPx ? Math.floor((minPx / probeW) * srcW) : 0;
    const cropY = maxPy > minPy ? Math.floor((minPy / probeH) * srcH) : 0;
    const cropW =
      maxPx > minPx ? Math.max(64, Math.ceil(((maxPx - minPx + 1) / probeW) * srcW)) : srcW;
    const cropH =
      maxPy > minPy ? Math.max(64, Math.ceil(((maxPy - minPy + 1) / probeH) * srcH)) : srcH;

    const gridCanvas = document.createElement('canvas');
    gridCanvas.width = this.gridW;
    gridCanvas.height = this.gridH;
    const gridCtx = gridCanvas.getContext('2d');
    if (!gridCtx) return;

    gridCtx.imageSmoothingEnabled = true;
    gridCtx.imageSmoothingQuality = 'medium';
    gridCtx.drawImage(img, cropX, cropY, cropW, cropH, 0, 0, this.gridW, this.gridH);
    const rgba = gridCtx.getImageData(0, 0, this.gridW, this.gridH).data;

    const rawElev = new Float32Array(this.gridW * this.gridH);
    for (let i = 0; i < this.gridW * this.gridH; i++) {
      const p = i * 4;
      const cls = classifyMapPixel(rgba[p], rgba[p + 1], rgba[p + 2], rgba[p + 3]);
      this.kindGrid[i] = cls.kind;
      rawElev[i] = cls.elevation;
    }

    // Light 3x3 smoothing pass on elevation (preserving crisp inland lakes) for gradual coastal/hill ramps
    for (let gy = 0; gy < this.gridH; gy++) {
      for (let gx = 0; gx < this.gridW; gx++) {
        const idx = gy * this.gridW + gx;
        if (this.kindGrid[idx] === CellKind.INLAND_WATER) {
          this.elevationGrid[idx] = WORLD_CONFIG.INLAND_WATER_ELEVATION;
          continue;
        }
        let sum = rawElev[idx] * 4;
        let weight = 4;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = clamp(gy + dy, 0, this.gridH - 1);
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = (gx + dx + this.gridW) % this.gridW;
            const nIdx = ny * this.gridW + nx;
            if (this.kindGrid[nIdx] === CellKind.INLAND_WATER) continue;
            const w = dx === 0 || dy === 0 ? 1.5 : 0.75;
            sum += rawElev[nIdx] * w;
            weight += w;
          }
        }
        this.elevationGrid[idx] = sum / weight;
      }
    }

    // Build stylized crisp map preview canvas for MapModal
    const preview = document.createElement('canvas');
    preview.width = this.gridW;
    preview.height = this.gridH;
    const pCtx = preview.getContext('2d');
    if (pCtx) {
      pCtx.drawImage(img, cropX, cropY, cropW, cropH, 0, 0, this.gridW, this.gridH);
      this.previewCanvas = preview;
    }

    this.rebuildCoastalIndexAndPorts();
    this.imageLoaded = true;
    for (const listener of this.readyListeners) {
      listener();
    }
    this.readyListeners.clear();
  }

  private rebuildCoastalIndexAndPorts(): void {
    const candidates: number[] = [];
    const minGy = Math.floor(this.gridH * 0.14);
    const maxGy = Math.floor(this.gridH * 0.86);

    for (let gy = minGy; gy <= maxGy; gy++) {
      for (let gx = 0; gx < this.gridW; gx++) {
        const idx = gy * this.gridW + gx;
        if (this.kindGrid[idx] !== CellKind.LOWLAND) continue;

        // Require at least one adjacent ocean cell AND not surrounded exclusively by inland water
        const left = gy * this.gridW + ((gx - 1 + this.gridW) % this.gridW);
        const right = gy * this.gridW + ((gx + 1) % this.gridW);
        const up = (gy - 1) * this.gridW + gx;
        const down = (gy + 1) * this.gridW + gx;
        const oceanAdj =
          (this.kindGrid[left] === CellKind.OCEAN ? 1 : 0) +
          (this.kindGrid[right] === CellKind.OCEAN ? 1 : 0) +
          (this.kindGrid[up] === CellKind.OCEAN ? 1 : 0) +
          (this.kindGrid[down] === CellKind.OCEAN ? 1 : 0);

        if (oceanAdj >= 1 && oceanAdj <= 3) {
          candidates.push(idx);
        }
      }
    }
    this.coastalCandidates = candidates;

    // Resolve each iconic world port onto a verified coastal shoreline coordinate
    this.worldPorts = WORLD_PORT_SPECS.map((spec) => {
      const targetX = spec.normX * WORLD_CONFIG.WORLD_WIDTH_METERS;
      const targetY = spec.normY * WORLD_CONFIG.WORLD_HEIGHT_METERS;
      const resolved = this.findNearestCoastalSpot(targetX, targetY, 120);
      return {
        id: spec.id,
        name: spec.name,
        x: resolved.playerX,
        y: resolved.playerY,
        dockAngle: resolved.coastAngle,
        factionId: spec.factionId,
        regionId: `worldport_${spec.id}`,
        isWorldPort: true,
      };
    });
  }

  public getWorldPorts(): CoastalHarbor[] {
    return this.worldPorts;
  }

  public getPreviewCanvas(): HTMLCanvasElement | null {
    return this.previewCanvas;
  }

  /**
   * Central elevation query at world meter coordinates (x, y).
   * Returns height in meters relative to SEA_LEVEL (0).
   */
  public getElevationAt(x: number, y: number): number {
    const wx = wrapWorldX(x);
    const wy = clamp(y, 0, WORLD_CONFIG.WORLD_HEIGHT_METERS - 1);

    const u = (wx / WORLD_CONFIG.WORLD_WIDTH_METERS) * this.gridW;
    const v = (wy / WORLD_CONFIG.WORLD_HEIGHT_METERS) * this.gridH;

    // Slight domain warp for organic bays & peninsulas at km & 100m scales
    const warpX = fbm2(wx / 5500, wy / 5500, 101, 2) * 0.24;
    const warpY = fbm2(wx / 5500 + 31.7, wy / 5500 - 19.3, 202, 2) * 0.24;

    const su = ((u + warpX) % this.gridW + this.gridW) % this.gridW;
    const sv = clamp(v + warpY, 0, this.gridH - 1.001);

    const gx0 = Math.floor(su);
    const gy0 = Math.floor(sv);
    const gx1 = (gx0 + 1) % this.gridW;
    const gy1 = Math.min(this.gridH - 1, gy0 + 1);
    const fx = su - gx0;
    const fy = sv - gy0;

    const i00 = gy0 * this.gridW + gx0;
    const i10 = gy0 * this.gridW + gx1;
    const i01 = gy1 * this.gridW + gx0;
    const i11 = gy1 * this.gridW + gx1;

    // Check inland water dominance cleanly before blending
    const w00 = (1 - fx) * (1 - fy);
    const w10 = fx * (1 - fy);
    const w01 = (1 - fx) * fy;
    const w11 = fx * fy;
    let inlandWeight = 0;
    if (this.kindGrid[i00] === CellKind.INLAND_WATER) inlandWeight += w00;
    if (this.kindGrid[i10] === CellKind.INLAND_WATER) inlandWeight += w10;
    if (this.kindGrid[i01] === CellKind.INLAND_WATER) inlandWeight += w01;
    if (this.kindGrid[i11] === CellKind.INLAND_WATER) inlandWeight += w11;
    if (inlandWeight >= 0.48) {
      return WORLD_CONFIG.INLAND_WATER_ELEVATION;
    }

    const e00 = this.elevationGrid[i00];
    const e10 = this.elevationGrid[i10];
    const e01 = this.elevationGrid[i01];
    const e11 = this.elevationGrid[i11];

    const macroElev = e00 * w00 + e10 * w10 + e01 * w01 + e11 * w11;

    // Multi-octave meter-scale relief & cove modulation
    const coastFactor = clamp(Math.abs(macroElev) / 140, 0.14, 1);
    const coveDetail = fbm2(wx / 420, wy / 420, 307, 3) * (16 + 18 * coastFactor);
    const microRelief = fbm2(wx / 58, wy / 58, 709, 2) * (4.2 + clamp(macroElev, 0, 2600) * 0.085);

    const elev = macroElev + coveDetail + microRelief;
    return clamp(elev, -350, WORLD_CONFIG.MAX_ELEVATION_METERS);
  }

  public isInlandWaterAt(x: number, y: number): boolean {
    const wx = wrapWorldX(x);
    const wy = clamp(y, 0, WORLD_CONFIG.WORLD_HEIGHT_METERS - 1);
    const u = (wx / WORLD_CONFIG.WORLD_WIDTH_METERS) * this.gridW;
    const v = (wy / WORLD_CONFIG.WORLD_HEIGHT_METERS) * this.gridH;
    const warpX = fbm2(wx / 5500, wy / 5500, 101, 2) * 0.24;
    const warpY = fbm2(wx / 5500 + 31.7, wy / 5500 - 19.3, 202, 2) * 0.24;
    const su = ((u + warpX) % this.gridW + this.gridW) % this.gridW;
    const sv = clamp(v + warpY, 0, this.gridH - 1.001);
    const gx0 = Math.floor(su);
    const gy0 = Math.floor(sv);
    const gx1 = (gx0 + 1) % this.gridW;
    const gy1 = Math.min(this.gridH - 1, gy0 + 1);
    const fx = su - gx0;
    const fy = sv - gy0;
    let inlandWeight = 0;
    if (this.kindGrid[gy0 * this.gridW + gx0] === CellKind.INLAND_WATER) inlandWeight += (1 - fx) * (1 - fy);
    if (this.kindGrid[gy0 * this.gridW + gx1] === CellKind.INLAND_WATER) inlandWeight += fx * (1 - fy);
    if (this.kindGrid[gy1 * this.gridW + gx0] === CellKind.INLAND_WATER) inlandWeight += (1 - fx) * fy;
    if (this.kindGrid[gy1 * this.gridW + gx1] === CellKind.INLAND_WATER) inlandWeight += fx * fy;
    return inlandWeight >= 0.48;
  }

  /**
   * Computes terrain slope gradient in m/m using central finite differences.
   */
  public getTerrainSlopeAt(x: number, y: number, stepMeters = 4): TerrainSlope {
    const inv2Step = 1 / (stepMeters * 2);
    const eL = this.getElevationAt(x - stepMeters, y);
    const eR = this.getElevationAt(x + stepMeters, y);
    const eU = this.getElevationAt(x, y - stepMeters);
    const eD = this.getElevationAt(x, y + stepMeters);
    const dx = (eR - eL) * inv2Step;
    const dy = (eD - eU) * inv2Step;
    return {
      dx,
      dy,
      magnitude: Math.hypot(dx, dy),
    };
  }

  /**
   * Returns true if (x, y) is navigable ocean water (ships sail here).
   * Inland green lakes return false here so ships stay in oceans while players can swim inland.
   */
  public isWaterAt(x: number, y: number): boolean {
    if (this.isInlandWaterAt(x, y)) return false;
    return this.getElevationAt(x, y) <= WORLD_CONFIG.SEA_LEVEL;
  }

  public isShorelineAt(x: number, y: number): boolean {
    if (this.isInlandWaterAt(x, y)) return false;
    const elev = this.getElevationAt(x, y);
    return elev >= -8 && elev <= WORLD_CONFIG.SHORE_BAND_METERS;
  }

  public getBiomeAt(x: number, y: number): WorldBiome {
    if (this.isInlandWaterAt(x, y)) return 'INLAND_WATER';
    const elev = this.getElevationAt(x, y);
    if (elev <= -22) return 'DEEP_SEA';
    if (elev <= WORLD_CONFIG.SEA_LEVEL) return 'SHALLOW_SEA';
    if (elev <= WORLD_CONFIG.BEACH_MAX_ELEVATION) return 'BEACH';
    if (elev <= WORLD_CONFIG.LOWLAND_MAX_ELEVATION) return 'LOWLAND';
    if (elev <= WORLD_CONFIG.PLATEAU_MAX_ELEVATION) return 'PLATEAU';
    if (elev <= WORLD_CONFIG.HIGHLAND_MAX_ELEVATION) return 'HIGHLAND';
    return 'MOUNTAIN_PEAK';
  }

  public isImpassableMountainAt(x: number, y: number): boolean {
    if (this.isInlandWaterAt(x, y)) return false;
    const elev = this.getElevationAt(x, y);
    if (elev >= WORLD_CONFIG.MOUNTAIN_IMPASSABLE_ELEVATION) return true;
    if (elev <= WORLD_CONFIG.SEA_LEVEL) return false;
    const slope = this.getTerrainSlopeAt(x, y, 4);
    return slope.magnitude > WORLD_CONFIG.MAX_WALKABLE_SLOPE && elev > 340;
  }

  public isWalkableAt(x: number, y: number): boolean {
    if (this.isInlandWaterAt(x, y)) return true;
    const elev = this.getElevationAt(x, y);
    if (elev <= WORLD_CONFIG.SEA_LEVEL) return false;
    return !this.isImpassableMountainAt(x, y);
  }

  /**
   * Resolves a verified coastal spawn (player on clear dry beach, boat anchored offshore in open ocean)
   * near a requested world coordinate.
   */
  public findNearestCoastalSpot(targetX: number, targetY: number, searchSteps = 80): CoastalSpawnPoint {
    const startX = wrapWorldX(targetX);
    const startY = clampWorldY(targetY);

    // Search outward in coarse km rings for a sea-land transition, then refine at 4m precision
    let bestAnchorX = startX;
    let bestAnchorY = startY;
    let bestScore = Infinity;

    const cellScaleX = WORLD_CONFIG.WORLD_WIDTH_METERS / this.gridW;
    const cellScaleY = WORLD_CONFIG.WORLD_HEIGHT_METERS / this.gridH;
    const targetGx = (startX / WORLD_CONFIG.WORLD_WIDTH_METERS) * this.gridW;
    const targetGy = (startY / WORLD_CONFIG.WORLD_HEIGHT_METERS) * this.gridH;

    for (const packed of this.coastalCandidates) {
      const gy = Math.floor(packed / this.gridW);
      const gx = packed - gy * this.gridW;
      const cx = (gx + 0.5) * cellScaleX;
      const cy = (gy + 0.5) * cellScaleY;
      const dx = shortestWorldDeltaX(startX, cx);
      const dy = cy - startY;
      const d = Math.hypot(dx, dy);
      if (d < bestScore) {
        bestScore = d;
        bestAnchorX = cx;
        bestAnchorY = cy;
      }
      if (Math.abs(gx - targetGx) < 1 && Math.abs(gy - targetGy) < 1) break;
    }

    // Refine around bestAnchor to find exact meter shoreline where land meets open ocean
    for (let ring = 0; ring < searchSteps; ring++) {
      const radius = ring * 380;
      const steps = ring === 0 ? 1 : 12;
      for (let s = 0; s < steps; s++) {
        const ang = (s / steps) * Math.PI * 2 + ring * 0.41;
        const cx = wrapWorldX(bestAnchorX + Math.cos(ang) * radius);
        const cy = clampWorldY(bestAnchorY + Math.sin(ang) * radius);
        if (this.isInlandWaterAt(cx, cy)) continue;
        const elev = this.getElevationAt(cx, cy);
        if (elev < 2 || elev > 120) continue;

        // Probe 8 directions to find ocean direction
        for (let dir = 0; dir < 8; dir++) {
          const outAng = (dir / 8) * Math.PI * 2;
          const dirX = Math.cos(outAng);
          const dirY = Math.sin(outAng);
          // Step outward until hitting open ocean, then back onto dry shore
          for (let stepM = 10; stepM <= 420; stepM += 12) {
            const wx = wrapWorldX(cx + dirX * stepM);
            const wy = clampWorldY(cy + dirY * stepM);
            if (this.isWaterAt(wx, wy)) {
              const playerX = wrapWorldX(wx - dirX * 14);
              const playerY = clampWorldY(wy - dirY * 14);
              const boatX = wrapWorldX(wx + dirX * 22);
              const boatY = clampWorldY(wy + dirY * 22);
              if (
                this.isWalkableAt(playerX, playerY) &&
                this.getElevationAt(playerX, playerY) >= 1.5 &&
                this.getTerrainSlopeAt(playerX, playerY, 4).magnitude < 0.35 &&
                this.isWaterAt(boatX, boatY) &&
                this.isWaterAt(wrapWorldX(boatX + dirX * 8), clampWorldY(boatY + dirY * 8)) &&
                this.isWaterAt(wrapWorldX(boatX - dirY * 6), clampWorldY(boatY + dirX * 6)) &&
                this.isWaterAt(wrapWorldX(boatX + dirY * 6), clampWorldY(boatY - dirX * 6))
              ) {
                const rIdx = Math.abs(Math.floor(playerX / 1000 + playerY / 1000)) % REGION_TITLE_POOL.length;
                return {
                  playerX,
                  playerY,
                  boatX,
                  boatY,
                  boatAngle: outAng + Math.PI * 0.5,
                  coastAngle: outAng,
                  regionName: REGION_TITLE_POOL[rIdx],
                };
              }
            }
          }
        }
      }
    }

    // Ultimate safe fallback
    const px = wrapWorldX(bestAnchorX);
    const py = clampWorldY(bestAnchorY);
    return {
      playerX: px,
      playerY: py,
      boatX: wrapWorldX(px + 28),
      boatY: py,
      boatAngle: Math.PI * 0.5,
      coastAngle: 0,
      regionName: 'Mercan Sahili',
    };
  }

  /**
   * Picks a random verified coastal starting point anywhere along Earth's navigable oceans.
   */
  public pickRandomCoastalSpawn(seed: number, salt = 0): CoastalSpawnPoint {
    const rng = mulberry32((seed ^ (salt * 2654435761)) >>> 0);
    const cellScaleX = WORLD_CONFIG.WORLD_WIDTH_METERS / this.gridW;
    const cellScaleY = WORLD_CONFIG.WORLD_HEIGHT_METERS / this.gridH;

    if (this.coastalCandidates.length > 0) {
      for (let attempt = 0; attempt < 18; attempt++) {
        const packed =
          this.coastalCandidates[Math.floor(rng() * this.coastalCandidates.length)];
        const gy = Math.floor(packed / this.gridW);
        const gx = packed - gy * this.gridW;
        const cx = (gx + 0.3 + rng() * 0.4) * cellScaleX;
        const cy = (gy + 0.3 + rng() * 0.4) * cellScaleY;
        const spot = this.findNearestCoastalSpot(cx, cy, 45);
        if (this.isWalkableAt(spot.playerX, spot.playerY) && this.isWaterAt(spot.boatX, spot.boatY)) {
          return spot;
        }
      }
    }

    return this.findNearestCoastalSpot(
      WORLD_CONFIG.WORLD_WIDTH_METERS * 0.56,
      WORLD_CONFIG.WORLD_HEIGHT_METERS * 0.35,
      80
    );
  }
}

export const worldMapProvider = new WorldMapProviderImpl();
