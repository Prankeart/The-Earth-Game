import {
  ClimateBiomeSample,
  ClimateZone,
  CoastalHarbor,
  TerrainSlope,
  WorldBiome,
} from '../types/game';
import { clamp, mulberry32 } from '../utils/prng';
import {
  clampWorldY,
  shortestWorldDeltaX,
  WORLD_CONFIG,
  worldDistance,
  worldToLatLon,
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
  shoreX: number;
  shoreY: number;
  boatAngle: number;
  coastAngle: number;
  regionName: string;
}

// Fast deterministic 2D value noise for procedural relief & organic coastal refinement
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

/**
 * Ridged multifractal noise (0..1) for crisp mountain ridges & alpine valleys.
 */
function ridgedFbm2(x: number, y: number, seed = 4099, octaves = 3): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let weight = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = smoothNoise2(x * freq, y * freq, seed + i * 131) * 2 - 1;
    let signal = 1 - Math.abs(n);
    signal = signal * signal * weight;
    weight = clamp(signal * 1.6, 0.2, 1);
    sum += signal * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.07;
  }
  return clamp(sum / Math.max(0.001, norm), 0, 1);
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
  isHighlandOutpost?: boolean;
}

const WORLD_PORT_SPECS: MacroPortSpec[] = [
  { id: 'outpost_alpine_summit', name: 'Zirve Seyir İskelesi', normX: 0.728, normY: 0.342, factionId: 'NEUTRAL', isHighlandOutpost: true },
  { id: 'port_istanbul', name: 'Boğaziçi Limanı', normX: 0.562, normY: 0.294, factionId: 'IMPERIAL' },
  { id: 'port_mediterranean', name: 'Akdeniz Kraliyet Limanı', normX: 0.554, normY: 0.317, factionId: 'NEUTRAL' },
  { id: 'port_venice', name: 'Adriyatik İskelesi', normX: 0.518, normY: 0.269, factionId: 'IMPERIAL' },
  { id: 'port_alexandria', name: 'İskenderiye Limanı', normX: 0.562, normY: 0.364, factionId: 'SUN_CLAN' },
  { id: 'port_gibraltar', name: 'Cebelitarık Geçidi', normX: 0.477, normY: 0.315, factionId: 'IMPERIAL' },
  { id: 'port_brest', name: 'Atlantik Tersanesi', normX: 0.479, normY: 0.257, factionId: 'IMPERIAL' },
  { id: 'port_bergen', name: 'Kuzey Fiyort Limanı', normX: 0.517, normY: 0.196, factionId: 'NEUTRAL' },
  { id: 'port_dakar', name: 'Batı Afrika Limanı', normX: 0.461, normY: 0.458, factionId: 'SUN_CLAN' },
  { id: 'port_cape', name: 'Ümit Burnu Limanı', normX: 0.551, normY: 0.655, factionId: 'SUN_CLAN' },
  { id: 'port_zanzibar', name: 'Zanzibar Baharat Kıyısı', normX: 0.608, normY: 0.530, factionId: 'SUN_CLAN' },
  { id: 'port_aden', name: 'Aden Kızıldeniz Limanı', normX: 0.619, normY: 0.437, factionId: 'SUN_CLAN' },
  { id: 'port_hormuz', name: 'Hürmüz Körfez Limanı', normX: 0.644, normY: 0.382, factionId: 'NEUTRAL' },
  { id: 'port_malabar', name: 'Malabar Baharat Limanı', normX: 0.713, normY: 0.468, factionId: 'SUN_CLAN' },
  { id: 'port_malacca', name: 'Malakka Boğazı Limanı', normX: 0.779, normY: 0.509, factionId: 'CORSAIR' },
  { id: 'port_manila', name: 'Mercan Takımada Limanı', normX: 0.835, normY: 0.439, factionId: 'CORSAIR' },
  { id: 'port_canton', name: 'Güney Denizi İskelesi', normX: 0.809, normY: 0.390, factionId: 'IMPERIAL' },
  { id: 'port_east_sea', name: 'Doğu Denizi Tersanesi', normX: 0.835, normY: 0.339, factionId: 'IMPERIAL' },
  { id: 'port_tokyo', name: 'Güneş Adası Limanı', normX: 0.890, normY: 0.323, factionId: 'IMPERIAL' },
  { id: 'port_perth', name: 'Batı Mercan Limanı', normX: 0.820, normY: 0.640, factionId: 'NEUTRAL' },
  { id: 'port_oceania', name: 'Güney Mercan Limanı', normX: 0.916, normY: 0.648, factionId: 'NEUTRAL' },
  { id: 'port_auckland', name: 'Pasifik Ucu Limanı', normX: 0.983, normY: 0.673, factionId: 'NEUTRAL' },
  { id: 'port_alaska', name: 'Kuzey Buzul Limanı', normX: 0.127, normY: 0.167, factionId: 'CORSAIR' },
  { id: 'port_san_francisco', name: 'Altın Kapı Limanı', normX: 0.162, normY: 0.327, factionId: 'NEUTRAL' },
  { id: 'port_veracruz', name: 'Meksika Körfezi İskelesi', normX: 0.225, normY: 0.398, factionId: 'CORSAIR' },
  { id: 'port_caribbean', name: 'Altın Karayip Koyu', normX: 0.299, normY: 0.425, factionId: 'CORSAIR' },
  { id: 'port_new_york', name: 'Kuzey Atlantik Limanı', normX: 0.294, normY: 0.304, factionId: 'IMPERIAL' },
  { id: 'port_panama', name: 'Panama Geçidi Limanı', normX: 0.289, normY: 0.474, factionId: 'CORSAIR' },
  { id: 'port_lima', name: 'İnka Sahili Limanı', normX: 0.283, normY: 0.556, factionId: 'SUN_CLAN' },
  { id: 'port_brazil', name: 'Güney Atlantik İskelesi', normX: 0.388, normY: 0.585, factionId: 'CORSAIR' },
  { id: 'port_patagonia', name: 'Fırtına Burnu Limanı', normX: 0.315, normY: 0.720, factionId: 'NEUTRAL' },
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
  private oceanDistGrid = new Uint8Array(GRID_W * GRID_H);
  private inlandDistGrid = new Uint8Array(GRID_W * GRID_H);
  private coastalCandidates: number[] = [];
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

  private buildDistanceFields(): void {
    const W = this.gridW;
    const H = this.gridH;
    const INF = 250;

    for (let i = 0; i < W * H; i++) {
      this.oceanDistGrid[i] = this.kindGrid[i] === CellKind.OCEAN ? 0 : INF;
      this.inlandDistGrid[i] = this.kindGrid[i] === CellKind.INLAND_WATER ? 0 : INF;
    }

    // Two-pass chamfer distance transform (horizontal wraparound on X)
    const relax = (grid: Uint8Array) => {
      // Forward pass
      for (let y = 0; y < H; y++) {
        const upY = y > 0 ? y - 1 : y;
        for (let x = 0; x < W; x++) {
          const idx = y * W + x;
          let d = grid[idx];
          if (d === 0) continue;
          const lx = (x - 1 + W) % W;
          const rx = (x + 1) % W;
          d = Math.min(d, grid[y * W + lx] + 1);
          if (y > 0) {
            d = Math.min(d, grid[upY * W + x] + 1, grid[upY * W + lx] + 2, grid[upY * W + rx] + 2);
          }
          grid[idx] = d;
        }
      }
      // Backward pass
      for (let y = H - 1; y >= 0; y--) {
        const dnY = y < H - 1 ? y + 1 : y;
        for (let x = W - 1; x >= 0; x--) {
          const idx = y * W + x;
          let d = grid[idx];
          if (d === 0) continue;
          const lx = (x - 1 + W) % W;
          const rx = (x + 1) % W;
          d = Math.min(d, grid[y * W + rx] + 1);
          if (y < H - 1) {
            d = Math.min(d, grid[dnY * W + x] + 1, grid[dnY * W + lx] + 2, grid[dnY * W + rx] + 2);
          }
          grid[idx] = d;
        }
      }
    };

    relax(this.oceanDistGrid);
    relax(this.inlandDistGrid);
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
    this.buildDistanceFields();
    this.rebuildCoastalIndexAndPorts();
    this.buildWorldChartCanvas();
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

    // Sample reference PNG strictly as a geographic mask (continents, inland waters, mountain belts)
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
        const p = (y * probeW + x) * 4;
        const r = probeData[p];
        const g = probeData[p + 1];
        const b = probeData[p + 2];
        const a = probeData[p + 3];
        if (a >= 128 && (r < 245 || g < 245 || b < 245)) {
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

    // Light 3x3 smoothing pass on macro elevation while keeping inland water & PNG coasts crisp
    for (let gy = 0; gy < this.gridH; gy++) {
      for (let gx = 0; gx < this.gridW; gx++) {
        const idx = gy * this.gridW + gx;
        if (this.kindGrid[idx] === CellKind.INLAND_WATER) {
          this.elevationGrid[idx] = WORLD_CONFIG.INLAND_WATER_ELEVATION;
          continue;
        }
        let sum = rawElev[idx] * 5;
        let weight = 5;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = clamp(gy + dy, 0, this.gridH - 1);
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = (gx + dx + this.gridW) % this.gridW;
            const nIdx = ny * this.gridW + nx;
            if (this.kindGrid[nIdx] === CellKind.INLAND_WATER) continue;
            const w = dx === 0 || dy === 0 ? 1.2 : 0.6;
            sum += rawElev[nIdx] * w;
            weight += w;
          }
        }
        this.elevationGrid[idx] = sum / weight;
      }
    }

    this.buildDistanceFields();
    this.rebuildCoastalIndexAndPorts();
    this.buildWorldChartCanvas();

    this.imageLoaded = true;
    for (const listener of this.readyListeners) {
      listener();
    }
    this.readyListeners.clear();
  }

  /**
   * Generates the code-synthesized world chart canvas for MapModal
   * using climate biomes, ocean bathymetry, and directional 3D hillshading
   * (never copying the raw low-resolution PNG directly to screen).
   */
  private buildWorldChartCanvas(): void {
    if (typeof document === 'undefined') return;
    const chartW = this.gridW;
    const chartH = this.gridH;
    const chart = this.previewCanvas ?? document.createElement('canvas');
    chart.width = chartW;
    chart.height = chartH;
    const ctx = chart.getContext('2d');
    if (!ctx) return;

    const imgData = ctx.createImageData(chartW, chartH);
    const data = imgData.data;
    const cellW = WORLD_CONFIG.WORLD_WIDTH_METERS / chartW;
    const cellH = WORLD_CONFIG.WORLD_HEIGHT_METERS / chartH;
    const lightLen = Math.hypot(
      WORLD_CONFIG.HILLSHADE_LIGHT_X,
      WORLD_CONFIG.HILLSHADE_LIGHT_Y,
      WORLD_CONFIG.HILLSHADE_LIGHT_Z
    );
    const lx = WORLD_CONFIG.HILLSHADE_LIGHT_X / lightLen;
    const ly = WORLD_CONFIG.HILLSHADE_LIGHT_Y / lightLen;
    const lz = WORLD_CONFIG.HILLSHADE_LIGHT_Z / lightLen;

    for (let py = 0; py < chartH; py++) {
      const wy = (py + 0.5) * cellH;
      for (let px = 0; px < chartW; px++) {
        const wx = (px + 0.5) * cellW;
        const sample = this.getClimateAndBiomeAt(wx, wy);
        let r = 10;
        let g = 70;
        let b = 102;

        if (sample.isInlandWater) {
          r = 22;
          g = 152;
          b = 132;
        } else if (sample.isWater) {
          const e = sample.elevationMeters;
          if (e > -14) {
            const t = clamp((e + 14) / 14, 0, 1);
            r = 28 + t * 52;
            g = 148 + t * 68;
            b = 182 + t * 48;
          } else {
            const t = clamp((e + 185) / 171, 0, 1);
            r = 8 + t * 18;
            g = 54 + t * 76;
            b = 92 + t * 78;
          }
        } else {
          const elev = sample.elevationMeters;
          const grad = this.getTerrainGradientAt(wx, wy, 900);
          // Macro hillshading scaled for continental-scale chart readability
          const nx = -grad.gx * 24;
          const ny = -grad.gy * 24;
          const nz = 1;
          const inv = 1 / Math.hypot(nx, ny, nz);
          const dot = (nx * lx + ny * ly + nz * lz) * inv;
          const shade = clamp(0.84 + dot * 0.44, 0.54, 1.24);

          switch (sample.zone) {
            case 'COASTAL':
              r = 236;
              g = 212;
              b = 148;
              break;
            case 'TROPICAL':
              r = 76;
              g = 166;
              b = 76;
              break;
            case 'ARID': {
              const oasisT = clamp((sample.moisture - 0.18) / 0.35, 0, 1);
              r = 224 - oasisT * 42;
              g = 186 - oasisT * 14;
              b = 114 - oasisT * 28;
              break;
            }
            case 'TEMPERATE':
              r = 118;
              g = 188;
              b = 90;
              break;
            case 'BOREAL':
              r = 76;
              g = 128;
              b = 90;
              break;
            case 'ALPINE':
              if (elev >= 2650 || Math.abs(sample.lat) >= 72) {
                r = 222;
                g = 230;
                b = 238;
              } else {
                r = 138;
                g = 116;
                b = 104;
              }
              break;
          }

          // Blend foothills/highlands subtly into warm stone on elevated ranges
          if (sample.zone !== 'ALPINE' && elev > 550) {
            const rockT = clamp((elev - 550) / 1450, 0, 0.72);
            r = r * (1 - rockT) + 168 * rockT;
            g = g * (1 - rockT) + 124 * rockT;
            b = b * (1 - rockT) + 84 * rockT;
          }

          const elevLift = clamp(elev / 3800, 0, 0.14);
          const total = shade + elevLift;
          r = clamp(r * total, 0, 255);
          g = clamp(g * total, 0, 255);
          b = clamp(b * total, 0, 255);
        }

        const idx = (py * chartW + px) * 4;
        data[idx] = Math.round(r);
        data[idx + 1] = Math.round(g);
        data[idx + 2] = Math.round(b);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imgData, 0, 0);
    this.previewCanvas = chart;
  }

  private rebuildCoastalIndexAndPorts(): void {
    const candidates: number[] = [];
    const minGy = Math.floor(this.gridH * 0.14);
    const maxGy = Math.floor(this.gridH * 0.86);

    for (let gy = minGy; gy <= maxGy; gy++) {
      for (let gx = 0; gx < this.gridW; gx++) {
        const idx = gy * this.gridW + gx;
        if (this.kindGrid[idx] !== CellKind.LOWLAND) continue;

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

    this.worldPorts = WORLD_PORT_SPECS.map((spec) => {
      const targetX = spec.normX * WORLD_CONFIG.WORLD_WIDTH_METERS;
      const targetY = spec.normY * WORLD_CONFIG.WORLD_HEIGHT_METERS;
      if (spec.isHighlandOutpost) {
        const summit = this.findHighlandSummitSpot(targetX, targetY);
        const sx = Math.floor(wrapWorldX(summit.playerX) / WORLD_CONFIG.REGION_SIZE_METERS);
        const sy = Math.floor(clampWorldY(summit.playerY) / WORLD_CONFIG.REGION_SIZE_METERS);
        return {
          id: spec.id,
          name: spec.name,
          x: summit.shoreX,
          y: summit.shoreY,
          dockAngle: summit.coastAngle,
          factionId: spec.factionId,
          regionId: `island_${sx}_${sy}`,
          isWorldPort: true,
          isHighlandOutpost: true,
          elevationMeters: Math.round(this.getElevationMeters(summit.shoreX, summit.shoreY)),
        };
      }
      const resolved = this.findNearestCoastalSpot(targetX, targetY, 120);
      const sx = Math.floor(wrapWorldX(resolved.playerX) / WORLD_CONFIG.REGION_SIZE_METERS);
      const sy = Math.floor(clampWorldY(resolved.playerY) / WORLD_CONFIG.REGION_SIZE_METERS);
      return {
        id: spec.id,
        name: spec.name,
        x: resolved.shoreX,
        y: resolved.shoreY,
        dockAngle: resolved.coastAngle,
        factionId: spec.factionId,
        regionId: `island_${sx}_${sy}`,
        isWorldPort: true,
        elevationMeters: Math.round(this.getElevationMeters(resolved.playerX, resolved.playerY)),
      };
    });
  }

  public getWorldPorts(): CoastalHarbor[] {
    return this.worldPorts;
  }

  public getPreviewCanvas(): HTMLCanvasElement | null {
    return this.previewCanvas;
  }

  private sampleReferenceMask(x: number, y: number): {
    macroElev: number;
    inlandWeight: number;
    oceanDistCells: number;
    inlandDistCells: number;
  } {
    const wx = wrapWorldX(x);
    const wy = clamp(y, 0, WORLD_CONFIG.WORLD_HEIGHT_METERS - 1);

    const u = (wx / WORLD_CONFIG.WORLD_WIDTH_METERS) * this.gridW;
    const v = (wy / WORLD_CONFIG.WORLD_HEIGHT_METERS) * this.gridH;

    // Tight domain warp keeps continents & lakes faithful to the PNG silhouette while removing grid stairs
    const warpX = fbm2(wx / 6200, wy / 6200, 101, 2) * 0.095;
    const warpY = fbm2(wx / 6200 + 31.7, wy / 6200 - 19.3, 202, 2) * 0.095;

    const su = (((u - 0.5 + warpX) % this.gridW) + this.gridW) % this.gridW;
    const sv = clamp(v - 0.5 + warpY, 0, this.gridH - 1.001);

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

    const w00 = (1 - fx) * (1 - fy);
    const w10 = fx * (1 - fy);
    const w01 = (1 - fx) * fy;
    const w11 = fx * fy;

    let inlandWeight = 0;
    if (this.kindGrid[i00] === CellKind.INLAND_WATER) inlandWeight += w00;
    if (this.kindGrid[i10] === CellKind.INLAND_WATER) inlandWeight += w10;
    if (this.kindGrid[i01] === CellKind.INLAND_WATER) inlandWeight += w01;
    if (this.kindGrid[i11] === CellKind.INLAND_WATER) inlandWeight += w11;

    const macroElev =
      this.elevationGrid[i00] * w00 +
      this.elevationGrid[i10] * w10 +
      this.elevationGrid[i01] * w01 +
      this.elevationGrid[i11] * w11;

    const oceanDistCells =
      this.oceanDistGrid[i00] * w00 +
      this.oceanDistGrid[i10] * w10 +
      this.oceanDistGrid[i01] * w01 +
      this.oceanDistGrid[i11] * w11;

    const inlandDistCells =
      this.inlandDistGrid[i00] * w00 +
      this.inlandDistGrid[i10] * w10 +
      this.inlandDistGrid[i01] * w01 +
      this.inlandDistGrid[i11] * w11;

    return { macroElev, inlandWeight, oceanDistCells, inlandDistCells };
  }

  /**
   * Central elevation query in meters relative to SEA_LEVEL (0).
   */
  public getElevationMeters(wx: number, wy: number): number {
    const x = wrapWorldX(wx);
    const y = clamp(wy, 0, WORLD_CONFIG.WORLD_HEIGHT_METERS - 1);
    const { macroElev, inlandWeight } = this.sampleReferenceMask(x, y);

    if (inlandWeight >= 0.48) {
      return WORLD_CONFIG.INLAND_WATER_ELEVATION;
    }

    // Keep shoreline transitions faithful to PNG while adding meter-scale organic coves & hills
    const shoreClamp = clamp(Math.abs(macroElev) / 65, 0.1, 1);
    const coveDetail = fbm2(x / 460, y / 460, 307, 3) * (3.5 + 16 * shoreClamp);

    // Sculpted mountain ridges & valleys in plateaus/highlands using ridged multifractal noise
    const mountainFactor = clamp((macroElev - 180) / 1400, 0, 1);
    const ridgeSignal = ridgedFbm2(x / 2200, y / 2200, 509, 3);
    const ridgeRelief =
      mountainFactor > 0.01 ? (ridgeSignal - 0.36) * (320 + mountainFactor * 1280) : 0;

    // Fine 25m-60m rolling topography
    const microAmp = macroElev > 0 ? 3.2 + clamp(macroElev, 0, 2600) * 0.065 : 2.0;
    const microRelief = fbm2(x / 54, y / 54, 709, 2) * microAmp;

    const elev = macroElev + coveDetail + ridgeRelief + microRelief;
    return clamp(elev, -350, WORLD_CONFIG.MAX_ELEVATION_METERS);
  }

  public getElevationAt(x: number, y: number): number {
    return this.getElevationMeters(x, y);
  }

  public isInlandWaterAt(x: number, y: number): boolean {
    const { inlandWeight } = this.sampleReferenceMask(x, y);
    return inlandWeight >= 0.48;
  }

  /**
   * Terrain height gradient { gx, gy } in m/m for hillshading & slope calculation.
   */
  public getTerrainGradientAt(wx: number, wy: number, stepMeters = 4): { gx: number; gy: number } {
    const inv2Step = 1 / (stepMeters * 2);
    const eL = this.getElevationMeters(wx - stepMeters, wy);
    const eR = this.getElevationMeters(wx + stepMeters, wy);
    const eU = this.getElevationMeters(wx, wy - stepMeters);
    const eD = this.getElevationMeters(wx, wy + stepMeters);
    return {
      gx: (eR - eL) * inv2Step,
      gy: (eD - eU) * inv2Step,
    };
  }

  public getSlopeAt(wx: number, wy: number, stepMeters = 4): number {
    const g = this.getTerrainGradientAt(wx, wy, stepMeters);
    return Math.hypot(g.gx, g.gy);
  }

  /**
   * Computes terrain slope gradient in m/m using central finite differences.
   */
  public getTerrainSlopeAt(x: number, y: number, stepMeters = 4): TerrainSlope {
    const g = this.getTerrainGradientAt(x, y, stepMeters);
    return {
      dx: g.gx,
      dy: g.gy,
      magnitude: Math.hypot(g.gx, g.gy),
    };
  }

  /**
   * Returns true if (x, y) is navigable ocean water (ships sail here).
   */
  public isWaterAt(x: number, y: number): boolean {
    if (this.isInlandWaterAt(x, y)) return false;
    return this.getElevationMeters(x, y) <= WORLD_CONFIG.SEA_LEVEL;
  }

  public isShorelineAt(x: number, y: number, bandMeters = WORLD_CONFIG.SHORE_BAND_METERS): boolean {
    if (this.isInlandWaterAt(x, y)) return false;
    const elev = this.getElevationMeters(x, y);
    return elev >= -6 && elev <= bandMeters;
  }

  /**
   * Computes latitude, elevation, coastal proximity, moisture, temperature,
   * and ecological vegetation zone for any meter coordinate on Earth.
   */
  public getClimateAndBiomeAt(wx: number, wy: number): ClimateBiomeSample {
    const x = wrapWorldX(wx);
    const y = clamp(wy, 0, WORLD_CONFIG.WORLD_HEIGHT_METERS - 1);
    const { lat, lon } = worldToLatLon(x, y);
    const absLat = Math.abs(lat);

    const mask = this.sampleReferenceMask(x, y);
    const isInlandWater = mask.inlandWeight >= 0.48;
    const elevationMeters = this.getElevationMeters(x, y);
    const isWater = !isInlandWater && elevationMeters <= WORLD_CONFIG.SEA_LEVEL;

    const worldBiome = this.classifyWorldBiome(elevationMeters, isInlandWater);
    const coastFactor = clamp(1 - mask.oceanDistCells / 4.2, 0, 1);
    const inlandOasisFactor = clamp(1 - mask.inlandDistCells / 3.4, 0, 1);

    // Continental humidity model: equatorial ITCZ + coastal/lake humidity + temperate storm tracks - subtropical dry belt
    const itczBoost = Math.exp(-Math.pow(absLat / 14.5, 2)) * 0.42;
    const subtropDry = Math.exp(-Math.pow((absLat - 25.5) / 8.8, 2)) * 0.46;
    const tempStormBoost = Math.exp(-Math.pow((absLat - 47.0) / 13.0, 2)) * 0.22;
    const polarDry = clamp((absLat - 64) / 24, 0, 0.26);
    const macroNoise = fbm2(x / 680_000, y / 680_000, 911, 3) * 0.28;
    const localHumidity = fbm2(x / 35_000, y / 35_000, 1423, 2) * 0.14;

    const moisture = clamp(
      0.48 +
        itczBoost +
        tempStormBoost -
        subtropDry -
        polarDry +
        coastFactor * 0.24 +
        inlandOasisFactor * 0.46 +
        macroNoise +
        localHumidity,
      0,
      1
    );

    // Warmth 0..1 driven by latitude and altitude lapse rate
    const baseTemp = clamp(Math.cos((absLat * Math.PI) / 180) * 1.05 - 0.05, 0, 1);
    const temperature = clamp(baseTemp - clamp(elevationMeters / 3600, 0, 0.72), 0, 1);

    // Sample slope lightly only when near mountain threshold to avoid extra lookups when not needed
    const slope = elevationMeters > 900 ? this.getSlopeAt(x, y, 8) : 0;

    let zone: ClimateZone;
    if (
      elevationMeters >= 1950 ||
      (elevationMeters >= 1320 && slope > 0.42) ||
      absLat >= 69
    ) {
      zone = 'ALPINE';
    } else if (
      !isWater &&
      !isInlandWater &&
      elevationMeters <= WORLD_CONFIG.BEACH_MAX_ELEVATION &&
      coastFactor >= 0.62 &&
      mask.oceanDistCells <= 1.25
    ) {
      zone = 'COASTAL';
    } else if (absLat >= 54 || elevationMeters >= 920) {
      zone = 'BOREAL';
    } else if (absLat < 19.5 && moisture >= 0.42) {
      zone = 'TROPICAL';
    } else if (
      (absLat >= 16.5 && absLat <= 34.5 && moisture < 0.56) ||
      (moisture < 0.29 && absLat < 48)
    ) {
      zone = 'ARID';
    } else {
      zone = 'TEMPERATE';
    }

    return {
      zone,
      worldBiome,
      lat,
      lon,
      elevationMeters,
      moisture,
      temperature,
      coastFactor,
      slope,
      isWater,
      isInlandWater,
    };
  }

  private classifyWorldBiome(elev: number, isInlandWater: boolean): WorldBiome {
    if (isInlandWater) return 'INLAND_WATER';
    if (elev <= -22) return 'DEEP_SEA';
    if (elev <= WORLD_CONFIG.SEA_LEVEL) return 'SHALLOW_SEA';
    if (elev <= WORLD_CONFIG.BEACH_MAX_ELEVATION) return 'BEACH';
    if (elev <= WORLD_CONFIG.LOWLAND_MAX_ELEVATION) return 'LOWLAND';
    if (elev <= WORLD_CONFIG.PLATEAU_MAX_ELEVATION) return 'PLATEAU';
    if (elev <= WORLD_CONFIG.HIGHLAND_MAX_ELEVATION) return 'HIGHLAND';
    return 'MOUNTAIN_PEAK';
  }

  public getBiomeAt(x: number, y: number): WorldBiome {
    if (this.isInlandWaterAt(x, y)) return 'INLAND_WATER';
    return this.classifyWorldBiome(this.getElevationMeters(x, y), false);
  }

  public isImpassableMountainAt(x: number, y: number): boolean {
    if (this.isInlandWaterAt(x, y)) return false;
    const elev = this.getElevationMeters(x, y);
    if (elev >= WORLD_CONFIG.MOUNTAIN_IMPASSABLE_ELEVATION) return true;
    if (elev <= WORLD_CONFIG.SEA_LEVEL) return false;
    const slope = this.getSlopeAt(x, y, 4);
    return slope > WORLD_CONFIG.MAX_WALKABLE_SLOPE && elev > 340;
  }

  public isWalkableAt(x: number, y: number): boolean {
    if (this.isInlandWaterAt(x, y)) return true;
    const elev = this.getElevationMeters(x, y);
    if (elev <= WORLD_CONFIG.SEA_LEVEL) return false;
    return !this.isImpassableMountainAt(x, y);
  }

  /**
   * Verifies a dry & walkable coastal ring around (px, py) so spawns never put the player in water or on cliffs.
   */
  public isClearWalkableShore(px: number, py: number): boolean {
    if (this.isWaterAt(px, py) || this.isInlandWaterAt(px, py)) return false;
    const elev = this.getElevationMeters(px, py);
    if (elev < 0.35 || elev > 28) return false;
    if (!this.isWalkableAt(px, py)) return false;
    if (this.getSlopeAt(px, py, 4) > 0.36) return false;

    for (const r of [2.5, 5.5]) {
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const sx = wrapWorldX(px + Math.cos(a) * r);
        const sy = clampWorldY(py + Math.sin(a) * r);
        if (this.isWaterAt(sx, sy) || this.isInlandWaterAt(sx, sy) || !this.isWalkableAt(sx, sy)) {
          return false;
        }
      }
    }
    return true;
  }

  /**
   * Verifies open navigable ocean around (bx, by) so boats never spawn stranded on beaches or rocks.
   */
  public isClearNavigableWater(bx: number, by: number): boolean {
    if (!this.isWaterAt(bx, by) || this.isInlandWaterAt(bx, by)) return false;
    if (this.getElevationMeters(bx, by) > -0.1) return false;

    for (const r of [2.4, 5.0]) {
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const sx = wrapWorldX(bx + Math.cos(a) * r);
        const sy = clampWorldY(by + Math.sin(a) * r);
        if (!this.isWaterAt(sx, sy) || this.isInlandWaterAt(sx, sy)) {
          return false;
        }
      }
    }
    return true;
  }

  private resolveShorePair(
    shoreX: number,
    shoreY: number,
    hintOutAng: number
  ): CoastalSpawnPoint | null {
    const grad = this.getTerrainGradientAt(shoreX, shoreY, 12);
    const outAng =
      Math.hypot(grad.gx, grad.gy) > 1e-4 ? Math.atan2(-grad.gy, -grad.gx) : hintOutAng;

    const angOffsets = [0, 0.35, -0.35, 0.72, -0.72];
    const landDists = [4.0, 5.5, 7.5, 10.5, 14.5, 20.0];
    const seaDists = [4.2, 6.0, 8.5, 12.0, 17.0, 24.0];

    let playerX = 0;
    let playerY = 0;
    let foundLand = false;
    for (const dLand of landDists) {
      for (const ao of angOffsets) {
        const ang = outAng + Math.PI + ao;
        const px = wrapWorldX(shoreX + Math.cos(ang) * dLand);
        const py = clampWorldY(shoreY + Math.sin(ang) * dLand);
        if (this.isClearWalkableShore(px, py)) {
          playerX = px;
          playerY = py;
          foundLand = true;
          break;
        }
      }
      if (foundLand) break;
    }
    if (!foundLand) return null;

    let boatX = 0;
    let boatY = 0;
    let foundSea = false;
    for (const dSea of seaDists) {
      for (const ao of angOffsets) {
        const ang = outAng + ao;
        const bx = wrapWorldX(shoreX + Math.cos(ang) * dSea);
        const by = clampWorldY(shoreY + Math.sin(ang) * dSea);
        if (this.isClearNavigableWater(bx, by)) {
          boatX = bx;
          boatY = by;
          foundSea = true;
          break;
        }
      }
      if (foundSea) break;
    }
    if (!foundSea) return null;

    const rIdx =
      Math.abs(Math.floor(playerX / 1000 + playerY / 1000)) % REGION_TITLE_POOL.length;
    return {
      playerX,
      playerY,
      boatX,
      boatY,
      shoreX,
      shoreY,
      boatAngle: outAng + Math.PI * 0.5,
      coastAngle: outAng,
      regionName: REGION_TITLE_POOL[rIdx],
    };
  }

  private refineShoreCrossing(
    landX: number,
    landY: number,
    waterX: number,
    waterY: number
  ): { shoreX: number; shoreY: number; outAng: number } {
    let lx = landX;
    let ly = landY;
    let wx = waterX;
    let wy = waterY;
    for (let iter = 0; iter < 6; iter++) {
      const mx = wrapWorldX(lx + shortestWorldDeltaX(lx, wx) * 0.5);
      const my = clampWorldY((ly + wy) * 0.5);
      if (this.isWaterAt(mx, my)) {
        wx = mx;
        wy = my;
      } else {
        lx = mx;
        ly = my;
      }
    }
    const shoreX = wrapWorldX(lx + shortestWorldDeltaX(lx, wx) * 0.5);
    const shoreY = clampWorldY((ly + wy) * 0.5);
    const outAng = Math.atan2(wy - ly, shortestWorldDeltaX(lx, wx));
    return { shoreX, shoreY, outAng };
  }

  /**
   * Resolves a verified coastal spawn (player on clear dry beach, boat anchored offshore in open ocean)
   * near a requested world coordinate.
   */
  public findNearestCoastalSpot(targetX: number, targetY: number, searchSteps = 80): CoastalSpawnPoint {
    const startX = wrapWorldX(targetX);
    const startY = clampWorldY(targetY);

    // Phase A: Fast local shoreline search around targetX, targetY
    const localMaxR = Math.min(2600, Math.max(460, searchSteps * 22));
    const localStep = localMaxR <= 600 ? 35 : 75;
    const startInWater = this.isWaterAt(startX, startY);

    for (let dir = 0; dir < 8; dir++) {
      const ang = (dir / 8) * Math.PI * 2;
      const dx = Math.cos(ang);
      const dy = Math.sin(ang);
      let prevX = startX;
      let prevY = startY;
      let prevWater = startInWater;
      for (let r = localStep; r <= localMaxR; r += localStep) {
        const cx = wrapWorldX(startX + dx * r);
        const cy = clampWorldY(startY + dy * r);
        if (this.isInlandWaterAt(cx, cy)) {
          prevX = cx;
          prevY = cy;
          continue;
        }
        const curWater = this.isWaterAt(cx, cy);
        if (curWater !== prevWater) {
          const crossing = prevWater
            ? this.refineShoreCrossing(cx, cy, prevX, prevY)
            : this.refineShoreCrossing(prevX, prevY, cx, cy);
          const pair = this.resolveShorePair(crossing.shoreX, crossing.shoreY, crossing.outAng);
          if (pair) return pair;
        }
        prevX = cx;
        prevY = cy;
        prevWater = curWater;
      }
    }

    // Phase B: Macro boundary search across nearest coastal grid cells (handles 39km grid resolution)
    const cellScaleX = WORLD_CONFIG.WORLD_WIDTH_METERS / this.gridW;
    const cellScaleY = WORLD_CONFIG.WORLD_HEIGHT_METERS / this.gridH;
    const ranked: Array<{ idx: number; dist: number }> = [];
    for (const packed of this.coastalCandidates) {
      const gy = Math.floor(packed / this.gridW);
      const gx = packed - gy * this.gridW;
      const cx = (gx + 0.5) * cellScaleX;
      const cy = (gy + 0.5) * cellScaleY;
      const d = Math.hypot(shortestWorldDeltaX(startX, cx), cy - startY);
      ranked.push({ idx: packed, dist: d });
    }
    ranked.sort((a, b) => a.dist - b.dist);

    const maxCheck = Math.min(ranked.length, 64);
    const tangentOffsets = [0, 450, -450, 1050, -1050, 2200, -2200, 4500, -4500];
    for (let c = 0; c < maxCheck; c++) {
      const packed = ranked[c].idx;
      const gy = Math.floor(packed / this.gridW);
      const gx = packed - gy * this.gridW;
      const landCx = (gx + 0.5) * cellScaleX;
      const landCy = (gy + 0.5) * cellScaleY;

      const neighbors: Array<{ ox: number; oy: number }> = [
        { ox: (gx - 1 + this.gridW) % this.gridW, oy: gy },
        { ox: (gx + 1) % this.gridW, oy: gy },
        { ox: gx, oy: Math.max(0, gy - 1) },
        { ox: gx, oy: Math.min(this.gridH - 1, gy + 1) },
      ];

      for (const nb of neighbors) {
        if (this.kindGrid[nb.oy * this.gridW + nb.ox] !== CellKind.OCEAN) continue;
        const oceanCx = (nb.ox + 0.5) * cellScaleX;
        const oceanCy = (nb.oy + 0.5) * cellScaleY;
        const spanDx = shortestWorldDeltaX(landCx, oceanCx);
        const spanDy = oceanCy - landCy;
        const spanLen = Math.max(1, Math.hypot(spanDx, spanDy));
        const dirX = spanDx / spanLen;
        const dirY = spanDy / spanLen;
        const tanX = -dirY;
        const tanY = dirX;
        const edgeMidX = wrapWorldX(landCx + spanDx * 0.5);
        const edgeMidY = clampWorldY(landCy + spanDy * 0.5);

        for (const tOff of tangentOffsets) {
          const baseX = wrapWorldX(edgeMidX + tanX * tOff);
          const baseY = clampWorldY(edgeMidY + tanY * tOff);
          let prevX = wrapWorldX(baseX - dirX * 3200);
          let prevY = clampWorldY(baseY - dirY * 3200);
          let prevWater = this.isWaterAt(prevX, prevY);

          for (let m = -3120; m <= 3200; m += 80) {
            const sx = wrapWorldX(baseX + dirX * m);
            const sy = clampWorldY(baseY + dirY * m);
            if (this.isInlandWaterAt(sx, sy)) {
              prevX = sx;
              prevY = sy;
              continue;
            }
            const curWater = this.isWaterAt(sx, sy);
            if (!prevWater && curWater) {
              const crossing = this.refineShoreCrossing(prevX, prevY, sx, sy);
              const pair = this.resolveShorePair(crossing.shoreX, crossing.shoreY, crossing.outAng);
              if (pair) return pair;
            }
            prevX = sx;
            prevY = sy;
            prevWater = curWater;
          }
        }
      }
    }

    // Ultimate verified fallback across any coastal candidate on the map
    for (let c = maxCheck; c < ranked.length; c++) {
      const packed = ranked[c].idx;
      const gy = Math.floor(packed / this.gridW);
      const gx = packed - gy * this.gridW;
      const landCx = (gx + 0.5) * cellScaleX;
      const landCy = (gy + 0.5) * cellScaleY;
      for (const [dx, dy] of [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ]) {
        const ox = (gx + dx + this.gridW) % this.gridW;
        const oy = clamp(gy + dy, 0, this.gridH - 1);
        if (this.kindGrid[oy * this.gridW + ox] !== CellKind.OCEAN) continue;
        const oceanCx = (ox + 0.5) * cellScaleX;
        const oceanCy = (oy + 0.5) * cellScaleY;
        const spanDx = shortestWorldDeltaX(landCx, oceanCx);
        const spanDy = oceanCy - landCy;
        const edgeMidX = wrapWorldX(landCx + spanDx * 0.5);
        const edgeMidY = clampWorldY(landCy + spanDy * 0.5);
        const crossing = this.refineShoreCrossing(landCx, landCy, oceanCx, oceanCy);
        const pair = this.resolveShorePair(crossing.shoreX, crossing.shoreY, crossing.outAng);
        if (pair) return pair;
        const pair2 = this.resolveShorePair(edgeMidX, edgeMidY, Math.atan2(spanDy, spanDx));
        if (pair2) return pair2;
      }
    }

    const px = wrapWorldX(startX);
    const py = clampWorldY(startY);
    return {
      playerX: px,
      playerY: py,
      boatX: wrapWorldX(px + 8),
      boatY: py,
      shoreX: wrapWorldX(px + 4),
      shoreY: py,
      boatAngle: Math.PI * 0.5,
      coastAngle: 0,
      regionName: 'Mercan Sahili',
    };
  }

  /**
   * Resolves a verified walkable mountain summit/ridge lookout pier spot (750m - 1660m)
   * facing downhill over dramatic steep slopes so players can walk freely and test elevation.
   */
  public findHighlandSummitSpot(targetX: number, targetY: number): CoastalSpawnPoint {
    const startX = wrapWorldX(targetX);
    const startY = clampWorldY(targetY);
    const cellScaleX = WORLD_CONFIG.WORLD_WIDTH_METERS / this.gridW;
    const cellScaleY = WORLD_CONFIG.WORLD_HEIGHT_METERS / this.gridH;
    const minGy = Math.floor(this.gridH * 0.14);
    const maxGy = Math.floor(this.gridH * 0.84);

    const candidates: Array<{ idx: number; score: number }> = [];
    for (let gy = minGy; gy <= maxGy; gy++) {
      const cy = (gy + 0.5) * cellScaleY;
      for (let gx = 0; gx < this.gridW; gx++) {
        const idx = gy * this.gridW + gx;
        const kind = this.kindGrid[idx];
        if (kind === CellKind.OCEAN || kind === CellKind.INLAND_WATER) continue;
        const macroElev = this.elevationGrid[idx];
        if (macroElev < 300) continue;
        const cx = (gx + 0.5) * cellScaleX;
        const dKm = worldDistance(startX, startY, cx, cy) * 0.001;
        const targetElevDiff = Math.abs(macroElev - 1280);
        const tooHighPenalty = macroElev > 1640 ? (macroElev - 1640) * 4.5 : 0;
        // Minimize score: prefer walkable 1100-1500m mountain ridges close to target
        candidates.push({ idx, score: dKm * 0.55 + targetElevDiff * 1.15 + tooHighPenalty });
      }
    }
    candidates.sort((a, b) => a.score - b.score);

    let bestX = startX;
    let bestY = startY;
    let bestScore = -Infinity;

    const maxCheck = Math.min(60, candidates.length);
    for (let c = 0; c < maxCheck; c++) {
      const packed = candidates[c].idx;
      const gy = Math.floor(packed / this.gridW);
      const gx = packed - gy * this.gridW;
      const cx = (gx + 0.5) * cellScaleX;
      const cy = (gy + 0.5) * cellScaleY;

      for (let oy = -4; oy <= 4; oy++) {
        for (let ox = -4; ox <= 4; ox++) {
          const sx = wrapWorldX(cx + ox * 110);
          const sy = clampWorldY(cy + oy * 110);
          if (this.isWaterAt(sx, sy) || this.isInlandWaterAt(sx, sy)) continue;
          const elev = this.getElevationMeters(sx, sy);
          if (elev < 700 || elev >= WORLD_CONFIG.MOUNTAIN_IMPASSABLE_ELEVATION - 90) continue;
          if (!this.isWalkableAt(sx, sy)) continue;
          const slope = this.getSlopeAt(sx, sy, 4);
          if (slope > 0.34) continue;

          // Verify generous walkable ridge around summit so player can walk freely
          let innerOk = true;
          let outerOkCount = 0;
          for (let k = 0; k < 8; k++) {
            const a = (k / 8) * Math.PI * 2;
            const ix = wrapWorldX(sx + Math.cos(a) * 4.5);
            const iy = clampWorldY(sy + Math.sin(a) * 4.5);
            if (!this.isWalkableAt(ix, iy) || this.isInlandWaterAt(ix, iy)) {
              innerOk = false;
              break;
            }
            const mx = wrapWorldX(sx + Math.cos(a) * 10);
            const my = clampWorldY(sy + Math.sin(a) * 10);
            if (this.isWalkableAt(mx, my) && !this.isInlandWaterAt(mx, my)) outerOkCount++;
            const ox2 = wrapWorldX(sx + Math.cos(a) * 16);
            const oy2 = clampWorldY(sy + Math.sin(a) * 16);
            if (this.isWalkableAt(ox2, oy2) && !this.isInlandWaterAt(ox2, oy2)) outerOkCount++;
          }
          if (!innerOk || outerOkCount < 12) continue;

          const idealBonus = elev >= 1050 && elev <= 1600 ? 500 : 0;
          const candScore = elev + idealBonus + outerOkCount * 22 - slope * 320 - c * 10;
          if (candScore > bestScore) {
            bestScore = candScore;
            bestX = sx;
            bestY = sy;
          }
        }
      }
      if (bestScore > 1850) break;
    }

    const grad = this.getTerrainGradientAt(bestX, bestY, 18);
    const outAng =
      Math.hypot(grad.gx, grad.gy) > 1e-4 ? Math.atan2(-grad.gy, -grad.gx) : 0;

    let playerX = bestX;
    let playerY = bestY;
    for (const d of [2.6, 4.2, 1.5, 6.0]) {
      const px = wrapWorldX(bestX - Math.cos(outAng) * d);
      const py = clampWorldY(bestY - Math.sin(outAng) * d);
      if (this.isWalkableAt(px, py) && !this.isInlandWaterAt(px, py)) {
        playerX = px;
        playerY = py;
        break;
      }
    }

    const coastFallback = this.findNearestCoastalSpot(bestX, bestY, 80);

    return {
      playerX,
      playerY,
      boatX: coastFallback.boatX,
      boatY: coastFallback.boatY,
      shoreX: bestX,
      shoreY: bestY,
      boatAngle: coastFallback.boatAngle,
      coastAngle: outAng,
      regionName: 'Zirve Seyir İskelesi',
    };
  }

  /**
   * Picks a random verified coastal starting point along scenic temperate/tropical/subtropical oceans.
   */
  public pickRandomCoastalSpawn(seed: number, salt = 0): CoastalSpawnPoint {
    const rng = mulberry32((seed ^ (salt * 2654435761)) >>> 0);
    const cellScaleX = WORLD_CONFIG.WORLD_WIDTH_METERS / this.gridW;
    const cellScaleY = WORLD_CONFIG.WORLD_HEIGHT_METERS / this.gridH;

    // Prefer temperate & tropical latitudes (avoid frozen polar edges for starting spawn)
    const scenicPool = this.coastalCandidates.filter((packed) => {
      const gy = Math.floor(packed / this.gridW);
      const ny = gy / this.gridH;
      return ny >= 0.22 && ny <= 0.72;
    });
    const pool = scenicPool.length > 0 ? scenicPool : this.coastalCandidates;

    if (pool.length > 0) {
      for (let attempt = 0; attempt < 24; attempt++) {
        const packed = pool[Math.floor(rng() * pool.length)];
        const gy = Math.floor(packed / this.gridW);
        const gx = packed - gy * this.gridW;
        const cx = (gx + 0.5) * cellScaleX;
        const cy = (gy + 0.5) * cellScaleY;
        const spot = this.findNearestCoastalSpot(cx, cy, 80);
        if (
          this.isClearWalkableShore(spot.playerX, spot.playerY) &&
          this.isClearNavigableWater(spot.boatX, spot.boatY)
        ) {
          return spot;
        }
      }
    }

    return this.findNearestCoastalSpot(
      WORLD_CONFIG.WORLD_WIDTH_METERS * 0.554,
      WORLD_CONFIG.WORLD_HEIGHT_METERS * 0.317,
      120
    );
  }
}

export const worldMapProvider = new WorldMapProviderImpl();

export const getElevationMeters = (wx: number, wy: number): number =>
  worldMapProvider.getElevationMeters(wx, wy);

export const getSlopeAt = (wx: number, wy: number, stepMeters = 4): number =>
  worldMapProvider.getSlopeAt(wx, wy, stepMeters);

export const getTerrainGradientAt = (
  wx: number,
  wy: number,
  stepMeters = 4
): { gx: number; gy: number } => worldMapProvider.getTerrainGradientAt(wx, wy, stepMeters);

export const isWaterAt = (wx: number, wy: number): boolean =>
  worldMapProvider.isWaterAt(wx, wy);

export const isShorelineAt = (
  wx: number,
  wy: number,
  bandMeters = WORLD_CONFIG.SHORE_BAND_METERS
): boolean => worldMapProvider.isShorelineAt(wx, wy, bandMeters);

export const getClimateAndBiomeAt = (wx: number, wy: number): ClimateBiomeSample =>
  worldMapProvider.getClimateAndBiomeAt(wx, wy);
