import {
  CaveEntrance,
  CaveTheme,
  CoastalHarbor,
  EnemyFactionId,
  FactionId,
  InlandLake,
  Island,
  IslandBiome,
  IslandEnemySpawn,
  IslandFoliage,
  IslandRoad,
  Landmark,
  PalmTree,
  ResourceNode,
  RockProp,
  SpecialZoneType,
  TreasureSpot,
  TreasureTemplate,
  Vec2,
  WeaponId,
  WeaponPickup,
  WorldTreeKind,
} from '../types/game';
import { StarterSlot } from '../types/online';
import { ENEMY_FACTIONS, getIslandGarrisonProfile } from './factions';
import { SpatialGrid } from './spatialGrid';
import { clamp, dist, hashCoords, mulberry32 } from '../utils/prng';
import {
  clampWorldY,
  shortestWorldDeltaX,
  WORLD_CONFIG,
  wrapWorldX,
} from './worldConfig';
import { worldMapProvider } from './worldMapProvider';

export const SECTOR_SIZE = WORLD_CONFIG.REGION_SIZE_METERS; // 1000m per region
const SECTORS_X = Math.round(WORLD_CONFIG.WORLD_WIDTH_METERS / SECTOR_SIZE); // 40,000
const SECTORS_Y = Math.round(WORLD_CONFIG.WORLD_HEIGHT_METERS / SECTOR_SIZE); // 20,000
const PROFILE_SLICES = 24;
const U2M = WORLD_CONFIG.UNIT_TO_METER;

const REGION_PREFIXES = [
  'Mercan',
  'Zümrüt',
  'Palmiye',
  'Altınkum',
  'Korsan',
  'Lagün',
  'Fısıltı',
  'Güneş',
  'Pruva',
  'Yakut',
  'Sığlık',
  'Rüzgar',
  'Volkan',
  'Ejder',
  'Gök',
  'Fırtına',
];

const REGION_SUFFIXES = [
  'Kıyısı',
  'Koyu',
  'Ovası',
  'Burnu',
  'Kayalığı',
  'Tepesi',
  'Vadisi',
  'Sığınağı',
  'Kalesi',
  'Yarımadası',
];

const TREASURE_TEMPLATES: TreasureTemplate[] = [
  { name: 'Bronz Sikke Kesesi', rarity: 'COMMON', baseValue: 55, color: '#D97706' },
  { name: 'Gümüş Kadeh', rarity: 'COMMON', baseValue: 75, color: '#94A3B8' },
  { name: 'Antik Pirinç Pusula', rarity: 'RARE', baseValue: 135, color: '#F59E0B' },
  { name: 'Turkuaz İnci Kolye', rarity: 'RARE', baseValue: 165, color: '#06B6D4' },
  { name: 'Zümrüt Ganimet Sandığı', rarity: 'EPIC', baseValue: 260, color: '#10B981' },
  { name: 'Kraliyet Yakut Tacı', rarity: 'LEGENDARY', baseValue: 440, color: '#EF4444' },
];

function wrapSectorX(sx: number): number {
  const r = sx % SECTORS_X;
  return r < 0 ? r + SECTORS_X : r;
}

function pickTreasureTemplate(rng: () => number, distanceFactor: number, luckLevel: number): TreasureTemplate {
  const luckBoost = (luckLevel - 1) * 0.06;
  const roll = Math.min(0.999, rng() + distanceFactor * 0.14 + luckBoost);
  if (roll > 0.93) return TREASURE_TEMPLATES[5];
  if (roll > 0.78) return TREASURE_TEMPLATES[4];
  if (roll > 0.56) return TREASURE_TEMPLATES[3];
  if (roll > 0.36) return TREASURE_TEMPLATES[2];
  if (roll > 0.18) return TREASURE_TEMPLATES[1];
  return TREASURE_TEMPLATES[0];
}

function pickRegionFaction(sx: number, sy: number, hasWorldPort: boolean, rng: () => number): FactionId {
  if (hasWorldPort && (sx + sy) % 2 === 0) return 'NEUTRAL';
  const r = rng();
  if (r < 0.28) return 'NEUTRAL';
  if (sx < SECTORS_X * 0.42) {
    return r < 0.65 ? 'CORSAIR' : r < 0.85 ? 'SUN_CLAN' : 'IMPERIAL';
  }
  if (sy > SECTORS_Y * 0.55) {
    return r < 0.6 ? 'SUN_CLAN' : r < 0.85 ? 'CORSAIR' : 'IMPERIAL';
  }
  const pool: EnemyFactionId[] = ['CORSAIR', 'IMPERIAL', 'SUN_CLAN'];
  return pool[Math.floor(rng() * pool.length)];
}

function pickRegionBiome(centerX: number, centerY: number): IslandBiome {
  const climate = worldMapProvider.getClimateAndBiomeAt(centerX, centerY);
  if (climate.isInlandWater) return 'DARK_LAGOON';
  if (climate.zone === 'ALPINE') return 'VOLCANIC';
  if (climate.zone === 'ARID') return 'OASIS';
  if (climate.zone === 'TROPICAL') return 'JUNGLE';
  if (climate.zone === 'COASTAL') return Math.abs(climate.lat) < 34 ? 'CORAL_REEF' : 'TROPICAL';
  if (climate.zone === 'BOREAL') return 'RUINS';
  return climate.elevationMeters > 340 ? 'RUINS' : 'TROPICAL';
}

function coherentClusterSignal(x: number, y: number): number {
  const grove = Math.sin(x * 0.015 + y * 0.011) * Math.cos(x * 0.01 - y * 0.016);
  const sub = Math.sin(x * 0.041 - y * 0.033) * 0.42;
  const micro = Math.cos(x * 0.089 + y * 0.077) * 0.24;
  const clearing = Math.cos(x * 0.0062 + y * 0.0068) * 0.32;
  return clamp((grove + sub + micro + clearing + 1.98) / 3.96, 0, 1);
}

function pickTreeKindFromClimate(
  zone: string,
  absLat: number,
  moisture: number,
  elevation: number,
  rng: () => number
): WorldTreeKind {
  switch (zone) {
    case 'ALPINE':
      return 'PINE';
    case 'BOREAL':
      return rng() < 0.84 ? 'PINE' : 'BROADLEAF';
    case 'TROPICAL':
      return rng() < 0.66 ? 'TROPICAL' : 'BROADLEAF';
    case 'ARID':
      if (moisture > 0.42) {
        return rng() < 0.48 ? 'TROPICAL' : 'ARID';
      }
      return rng() < 0.84 ? 'ARID' : 'BROADLEAF';
    case 'COASTAL':
      if (absLat < 34) {
        return rng() < 0.78 ? 'TROPICAL' : 'BROADLEAF';
      }
      if (absLat < 46) {
        if (elevation < 6.5) {
          const r = rng();
          return r < 0.38 ? 'TROPICAL' : r < 0.7 ? 'PINE' : 'BROADLEAF';
        }
        return rng() < 0.52 ? 'PINE' : 'BROADLEAF';
      }
      return rng() < 0.68 ? 'PINE' : 'BROADLEAF';
    case 'TEMPERATE':
    default:
      if (absLat < 38 && elevation < 6.5 && rng() < 0.35) {
        return 'TROPICAL';
      }
      if (elevation > 480) {
        return rng() < 0.65 ? 'PINE' : 'BROADLEAF';
      }
      return rng() < 0.74 ? 'BROADLEAF' : 'PINE';
  }
}

export function getIslandRadiusAtAngle(island: Island, angle: number): number {
  const len = island.radialProfile.length;
  if (len === 0) return island.baseRadius;
  const twoPi = Math.PI * 2;
  const normalized = ((angle % twoPi) + twoPi) % twoPi;
  const exactIndex = (normalized / twoPi) * len;
  const i0 = Math.floor(exactIndex) % len;
  const i1 = (i0 + 1) % len;
  const frac = exactIndex - Math.floor(exactIndex);
  return island.radialProfile[i0] * (1 - frac) + island.radialProfile[i1] * frac;
}

export function isPointOnIsland(island: Island, x: number, y: number, margin = 0): boolean {
  const half = SECTOR_SIZE * 0.5 + margin;
  const dx = Math.abs(shortestWorldDeltaX(island.centerX, x));
  const dy = Math.abs(y - island.centerY);
  if (dx > half || dy > half) return false;
  if (margin > 0) {
    return worldMapProvider.getElevationAt(x, y) > -margin * 0.6 || worldMapProvider.isInlandWaterAt(x, y);
  }
  return !worldMapProvider.isWaterAt(x, y);
}

export function generateIslandGarrison(island: Island, factionId: FactionId): IslandEnemySpawn[] {
  const rng = mulberry32(hashCoords(island.sectorX * 97 + 13, island.sectorY, factionId.length * 41));
  const spawns: IslandEnemySpawn[] = [];
  if (factionId === 'NEUTRAL' || factionId === 'PLAYER') return spawns;

  const anchor = island.fortPos ?? { x: island.centerX, y: island.centerY };
  const profile = getIslandGarrisonProfile(island.isLarge, 460, factionId, 1.5);
  const squadCount = Math.min(4, Math.max(2, Math.floor(profile.squadCount * 0.45)));
  const perSquad = Math.min(6, Math.max(3, Math.floor(profile.perSquad * 0.45)));
  const factionColor = ENEMY_FACTIONS[factionId]?.color ?? '#EF4444';

  for (let sq = 0; sq < squadCount; sq++) {
    const a = (sq / squadCount) * Math.PI * 2 + rng() * 0.5;
    const rad = 18 + rng() * 65;
    const lx = wrapWorldX(anchor.x + Math.cos(a) * rad);
    const ly = clampWorldY(anchor.y + Math.sin(a) * rad);
    if (!worldMapProvider.isWalkableAt(lx, ly) || worldMapProvider.isInlandWaterAt(lx, ly)) {
      continue;
    }
    const squadId = `${island.id}_sq_${sq}`;
    spawns.push({
      id: `${squadId}_lead`,
      islandId: island.id,
      factionId,
      squadId,
      squadColor: factionColor,
      role: 'LEADER',
      combatStyle: rng() < 0.45 ? 'RANGED' : 'MELEE',
      x: lx,
      y: ly,
      formationOffset: { x: 0, y: 0 },
      tier: profile.leaderTier,
    });

    for (let f = 1; f < perSquad; f++) {
      const fa = (f / perSquad) * Math.PI * 2;
      const fr = 3.2 + rng() * 3.8;
      const fx = wrapWorldX(lx + Math.cos(fa) * fr);
      const fy = clampWorldY(ly + Math.sin(fa) * fr);
      if (!worldMapProvider.isWalkableAt(fx, fy) || worldMapProvider.isInlandWaterAt(fx, fy)) {
        continue;
      }
      spawns.push({
        id: `${squadId}_m_${f}`,
        islandId: island.id,
        factionId,
        squadId,
        squadColor: factionColor,
        role: 'FLANKER',
        combatStyle: f % 3 === 0 ? 'RANGED' : 'MELEE',
        x: fx,
        y: fy,
        formationOffset: { x: Math.cos(fa) * fr, y: Math.sin(fa) * fr },
        tier: profile.baseTier,
      });
    }
  }

  return spawns;
}

export function generateSectorIsland(
  worldSeed: number,
  rawSx: number,
  rawSy: number,
  luckLevel = 1,
  _onlineMode = false
): Island | null {
  if (rawSy < 0 || rawSy >= SECTORS_Y) return null;
  const sx = wrapSectorX(rawSx);
  const sy = rawSy;

  const baseX = sx * SECTOR_SIZE;
  const baseY = sy * SECTOR_SIZE;
  const centerX = baseX + SECTOR_SIZE * 0.5;
  const centerY = baseY + SECTOR_SIZE * 0.5;

  // Quick 6x6 probe to skip pure deep-ocean sectors in O(1)
  let landSamples = 0;
  let oceanSamples = 0;
  let walkableSamples = 0;
  const walkablePoints: Vec2[] = [];

  for (let py = 0; py < 6; py++) {
    for (let px = 0; px < 6; px++) {
      const wx = baseX + (px + 0.5) * (SECTOR_SIZE / 6);
      const wy = baseY + (py + 0.5) * (SECTOR_SIZE / 6);
      const isWater = worldMapProvider.isWaterAt(wx, wy);
      if (isWater) {
        oceanSamples++;
      } else {
        landSamples++;
        if (worldMapProvider.isWalkableAt(wx, wy) && !worldMapProvider.isInlandWaterAt(wx, wy)) {
          walkableSamples++;
          walkablePoints.push({ x: wx, y: wy });
        }
      }
    }
  }

  const worldPortInSector = worldMapProvider.getWorldPorts().find((wp) => {
    const wpsx = wrapSectorX(Math.floor(wp.x / SECTOR_SIZE));
    const wpsy = Math.floor(wp.y / SECTOR_SIZE);
    return wpsx === sx && wpsy === sy;
  });

  if (landSamples === 0 && !worldPortInSector) {
    return null;
  }

  const sectorSeed = hashCoords(worldSeed, sx, sy);
  const rng = mulberry32(sectorSeed);

  const hasCoast = oceanSamples > 0 && landSamples > 0;
  const isStarter = Boolean(worldPortInSector);
  const factionId = pickRegionFaction(sx, sy, Boolean(worldPortInSector), rng);
  const biome = pickRegionBiome(centerX, centerY);

  let specialZone: SpecialZoneType | null = null;
  if (worldPortInSector) specialZone = 'CITY';
  else if (walkableSamples >= 12) {
    const zRoll = rng();
    if (zRoll < 0.06) specialZone = 'CITY';
    else if (zRoll < 0.12) specialZone = 'ARENA';
    else if (zRoll < 0.18) specialZone = 'SECRET';
  }
  const isLarge = walkableSamples >= 16 || specialZone === 'CITY';

  const pickWalkablePoint = (
    maxSlope = 0.36,
    minElev = 3.0,
    maxElev = WORLD_CONFIG.MOUNTAIN_IMPASSABLE_ELEVATION - 80,
    attempts = 26
  ): Vec2 | null => {
    for (let i = 0; i < attempts; i++) {
      const tx = baseX + 24 + rng() * (SECTOR_SIZE - 48);
      const ty = baseY + 24 + rng() * (SECTOR_SIZE - 48);
      if (worldMapProvider.isInlandWaterAt(tx, ty)) continue;
      const elev = worldMapProvider.getElevationAt(tx, ty);
      if (elev < minElev || elev > maxElev) continue;
      const slope = worldMapProvider.getTerrainSlopeAt(tx, ty, 4);
      if (slope.magnitude > maxSlope) continue;
      return { x: tx, y: ty };
    }
    if (walkablePoints.length > 0) {
      return walkablePoints[Math.floor(rng() * walkablePoints.length)];
    }
    return null;
  };

  // Resolve coastal harbor dock when region contains ocean + land OR a world port
  let traderDock: Island['traderDock'] = null;
  if (worldPortInSector) {
    traderDock = {
      x: worldPortInSector.x,
      y: worldPortInSector.y,
      angle: worldPortInSector.dockAngle,
      isHighlandOutpost: worldPortInSector.isHighlandOutpost,
    };
  } else if (hasCoast && (rng() < 0.85 || walkableSamples >= 2)) {
    const anchorPt = walkablePoints[0] ?? { x: centerX, y: centerY };
    const spot = worldMapProvider.findNearestCoastalSpot(anchorPt.x, anchorPt.y, 24);
    if (
      Math.abs(shortestWorldDeltaX(centerX, spot.shoreX)) <= SECTOR_SIZE * 0.49 &&
      Math.abs(spot.shoreY - centerY) <= SECTOR_SIZE * 0.49
    ) {
      traderDock = {
        x: spot.shoreX,
        y: spot.shoreY,
        angle: spot.coastAngle,
      };
    }
  }

  // Fort anchor on elevated flat ground
  let fortPos: Vec2 | null = null;
  if (factionId !== 'NEUTRAL' || specialZone === 'CITY') {
    fortPos = pickWalkablePoint(0.32, 6, 950, 20);
  }

  // Landmarks (scaled cleanly to meters via U2M)
  const landmarks: Landmark[] = [];
  const targetLandmarks = walkableSamples >= 10 ? 3 + Math.floor(rng() * 3) : Math.min(2, walkableSamples);
  const landmarkPool: Landmark['type'][] = [
    'TEMPLE',
    'TOWER',
    'VILLAGE',
    'BASTION',
    'CAMP',
    'OBELISK',
    'RUINS',
    'TRADING_POST',
  ];

  for (let i = 0; i < targetLandmarks * 4 && landmarks.length < targetLandmarks; i++) {
    const pt = pickWalkablePoint(0.32, 4, 1100, 12);
    if (!pt) continue;
    if (traderDock && dist(pt.x, pt.y, traderDock.x, traderDock.y) < 35) continue;
    if (fortPos && dist(pt.x, pt.y, fortPos.x, fortPos.y) < 28) continue;
    if (landmarks.some((lm) => dist(lm.x, lm.y, pt.x, pt.y) < 42)) continue;

    const lType =
      i === 0 && hasCoast && rng() < 0.4
        ? 'LIGHTHOUSE'
        : landmarkPool[Math.floor(rng() * landmarkPool.length)];
    const radius = (lType === 'VILLAGE' || lType === 'CAMP' ? 42 : 28) * U2M;
    landmarks.push({
      id: `reg_${sx}_${sy}_lm_${landmarks.length}`,
      type: lType,
      x: pt.x,
      y: pt.y,
      radius,
      rotation: rng() * Math.PI * 2,
    });
  }

  // Caves on foothills / highland edges
  const caves: CaveEntrance[] = [];
  if (walkableSamples >= 6 && rng() < 0.55) {
    const cavePt = pickWalkablePoint(0.45, 25, 1300, 18);
    if (cavePt) {
      const themes: CaveTheme[] = [
        'CRYSTAL_GROTTO',
        'VOLCANIC_CALDERA',
        'SMUGGLER_COVE',
        'ANCIENT_TOMB',
        'FUNGAL_ABYSS',
      ];
      caves.push({
        id: `cave_${sx}_${sy}_0`,
        islandId: `island_${sx}_${sy}`,
        x: cavePt.x,
        y: cavePt.y,
        name: `${REGION_PREFIXES[sx % REGION_PREFIXES.length]} Mağarası`,
        tier: rng() < 0.25 ? 3 : rng() < 0.6 ? 2 : 1,
        theme: themes[Math.floor(rng() * themes.length)],
        biome,
      });
    }
  }

  // Rich, realistic biome-driven woodlands, coastal treelines & open meadows (SpatialGrid spacing + isCuttable: false)
  const palms: PalmTree[] = [];
  const treeGrid = new SpatialGrid<PalmTree>(7);
  const sectorClimate = worldMapProvider.getClimateAndBiomeAt(centerX, centerY);
  const zoneDensityMult =
    sectorClimate.zone === 'TROPICAL'
      ? 1.35
      : sectorClimate.zone === 'TEMPERATE'
      ? 1.12
      : sectorClimate.zone === 'BOREAL'
      ? 1.05
      : sectorClimate.zone === 'COASTAL'
      ? 0.92
      : sectorClimate.zone === 'ARID'
      ? 0.28
      : 0.24;
  const baseMinSpacing = WORLD_CONFIG.TREE_MIN_SPACING_METERS;
  const treeMinDist =
    sectorClimate.zone === 'ARID'
      ? baseMinSpacing * 1.45
      : baseMinSpacing;
  const walkableRatio = walkableSamples / 36;
  const maxTrees = Math.min(
    1250,
    Math.max(
      walkableSamples > 0 ? 18 : 0,
      Math.round(1150 * walkableRatio * WORLD_CONFIG.TREE_CLUSTER_DENSITY * zoneDensityMult)
    )
  );
  const candidateAttempts = maxTrees * 4;

  for (let i = 0; i < candidateAttempts && palms.length < maxTrees; i++) {
    const tx = baseX + 6 + rng() * (SECTOR_SIZE - 12);
    const ty = baseY + 6 + rng() * (SECTOR_SIZE - 12);

    // Fast O(1) spatial & clearing pre-filter before calling terrain elevation/climate queries
    const cluster = coherentClusterSignal(tx, ty);
    if (cluster < 0.22 && rng() > 0.14) continue;
    const groveProb = clamp(
      Math.pow(cluster, 1.05) * 1.18 * WORLD_CONFIG.TREE_CLUSTER_DENSITY + 0.14,
      0.12,
      0.98
    );
    if (rng() > groveProb) continue;

    if (traderDock && dist(tx, ty, traderDock.x, traderDock.y) < 15) continue;
    if (fortPos && dist(tx, ty, fortPos.x, fortPos.y) < 14) continue;
    if (caves.some((c) => dist(tx, ty, c.x, c.y) < 10)) continue;
    if (landmarks.some((lm) => dist(tx, ty, lm.x, lm.y) < lm.radius + 5)) continue;

    // Slight natural spacing variation so dense groves feel organic rather than a rigid grid
    const localMinDist = treeMinDist * (0.9 + (cluster > 0.62 ? 0 : 0.25));
    if (treeGrid.queryNearest(tx, ty, localMinDist).item) continue;

    const elev = worldMapProvider.getElevationMeters(tx, ty);
    if (elev < WORLD_CONFIG.TREE_MIN_ELEVATION || elev > WORLD_CONFIG.TREE_MAX_ELEVATION) {
      continue;
    }
    if (worldMapProvider.isInlandWaterAt(tx, ty)) continue;

    const slope = worldMapProvider.getSlopeAt(tx, ty, 4);
    if (slope > WORLD_CONFIG.TREE_MAX_SLOPE) continue;
    if (slope > 0.24) {
      const keepRatio = clamp(1 - (slope - 0.24) / (WORLD_CONFIG.TREE_MAX_SLOPE - 0.24), 0.16, 1);
      if (rng() > keepRatio) continue;
    }

    const localClimate = worldMapProvider.getClimateAndBiomeAt(tx, ty);
    if (localClimate.zone === 'ALPINE' && elev > 1750) continue;
    if (localClimate.zone === 'ARID' && localClimate.moisture < 0.34 && rng() > 0.32) continue;

    if (elev > 920) {
      const altRatio = clamp(1 - (elev - 920) / (WORLD_CONFIG.TREE_MAX_ELEVATION - 920), 0.12, 1);
      if (rng() > altRatio) continue;
    }

    const absLat = Math.abs(localClimate.lat);
    const kind = pickTreeKindFromClimate(
      localClimate.zone,
      absLat,
      localClimate.moisture,
      elev,
      rng
    );
    const speciesVariant = Math.floor(rng() * 3);
    // Natural mix of tall mature canopy trees and younger understory saplings
    const sizeRoll = rng();
    const scaleBase =
      sizeRoll < 0.22
        ? 0.66 + rng() * 0.22
        : sizeRoll > 0.84
        ? 1.15 + rng() * 0.28
        : 0.84 + rng() * 0.32;
    const tree: PalmTree = {
      id: `tree_${sx}_${sy}_${palms.length}`,
      x: tx,
      y: ty,
      scale: kind === 'ARID' ? scaleBase * 0.92 : scaleBase,
      rotation: rng() * Math.PI * 2,
      frondCount: kind === 'TROPICAL' || kind === 'PALM' ? 6 + Math.floor(rng() * 3) : 8,
      swayOffset: rng() * Math.PI * 2,
      hasCoconuts: (kind === 'TROPICAL' || kind === 'PALM') && elev < 45 && rng() > 0.35,
      kind,
      elevation: elev,
      isCuttable: false,
      health: kind === 'PINE' ? 120 : kind === 'BROADLEAF' ? 110 : kind === 'ARID' ? 85 : 95,
      woodYield: kind === 'ARID' ? 2 : 4,
      speciesVariant,
    };
    palms.push(tree);
    treeGrid.insert(tree);
  }

  // Rocks (meteoric/granite outcrops, scaled to meters)
  const rocks: RockProp[] = [];
  const maxRocks = Math.min(34, Math.max(3, Math.floor(walkableSamples * 1.1)));
  for (let i = 0; i < maxRocks * 3 && rocks.length < maxRocks; i++) {
    const pt = pickWalkablePoint(0.5, 2.2, 1550, 8);
    if (!pt) continue;
    if (traderDock && dist(pt.x, pt.y, traderDock.x, traderDock.y) < 12) continue;
    if (treeGrid.queryNearest(pt.x, pt.y, 3.2).item) continue;
    const rockR = (10 + rng() * 11) * U2M;
    const pts: Vec2[] = [];
    for (let s = 0; s < 7; s++) {
      const a = (s / 7) * Math.PI * 2;
      const rad = rockR * (0.76 + rng() * 0.34);
      pts.push({ x: Math.cos(a) * rad, y: Math.sin(a) * rad });
    }
    rocks.push({
      id: `rock_${sx}_${sy}_${rocks.length}`,
      x: pt.x,
      y: pt.y,
      radius: rockR,
      rotation: rng() * Math.PI * 2,
      points: pts,
    });
  }

  // Ground foliage (ferns, wildflowers tucked into woodlands and meadows)
  const foliage: IslandFoliage[] = [];
  const flowerColors = ['#FB7185', '#FBBF24', '#E879F9', '#F43F5E', '#60A5FA'];
  const maxFoliage = Math.min(110, walkableSamples * 5);
  for (let i = 0; i < maxFoliage * 2 && foliage.length < maxFoliage; i++) {
    const pt = pickWalkablePoint(0.38, 2.2, 1100, 6);
    if (!pt) continue;
    const kind: IslandFoliage['kind'] = rng() < 0.65 ? 'FERN' : 'FLOWERS';
    foliage.push({
      x: pt.x,
      y: pt.y,
      radius: (6 + rng() * 5.5) * U2M,
      kind,
      color: kind === 'FLOWERS' ? flowerColors[Math.floor(rng() * flowerColors.length)] : '#2E7D32',
      rotation: rng() * Math.PI * 2,
    });
  }

  // Buried Treasures grounded on walkable land
  const treasures: TreasureSpot[] = [];
  const targetTreasures = Math.min(8, Math.max(2, Math.floor(walkableSamples * 0.35)));
  const distFactor = clamp(Math.abs(sy - SECTORS_Y * 0.5) / (SECTORS_Y * 0.4), 0, 1);
  for (let i = 0; i < targetTreasures * 6 && treasures.length < targetTreasures; i++) {
    const pt = pickWalkablePoint(0.32, 3, 1250, 10);
    if (!pt) continue;
    if (treasures.some((tr) => dist(tr.x, tr.y, pt.x, pt.y) < 35)) continue;
    treasures.push({
      id: `reg_${sx}_${sy}_tr_${treasures.length}`,
      islandId: `island_${sx}_${sy}`,
      x: pt.x,
      y: pt.y,
      template: pickTreasureTemplate(rng, distFactor, luckLevel),
    });
  }

  // Resource nodes (wood & iron)
  const resourceNodes: ResourceNode[] = [];
  const maxRes = Math.min(8, Math.max(1, Math.floor(walkableSamples * 0.3)));
  for (let i = 0; i < maxRes * 4 && resourceNodes.length < maxRes; i++) {
    const pt = pickWalkablePoint(0.4, 5, 1300, 8);
    if (!pt) continue;
    if (resourceNodes.some((rn) => dist(rn.x, rn.y, pt.x, pt.y) < 28)) continue;
    const elev = worldMapProvider.getElevationAt(pt.x, pt.y);
    resourceNodes.push({
      id: `reg_${sx}_${sy}_res_${resourceNodes.length}`,
      islandId: `island_${sx}_${sy}`,
      kind: elev > 260 ? 'IRON' : i % 2 === 0 ? 'WOOD' : 'IRON',
      x: pt.x,
      y: pt.y,
      amount: 2 + Math.floor(rng() * 2),
    });
  }

  // Weapon pickups
  const weaponPickups: WeaponPickup[] = [];
  if (walkableSamples >= 6 && rng() < 0.35) {
    const pt = pickWalkablePoint(0.35, 5, 1200, 10);
    if (pt) {
      const pool: WeaponId[] = ['CUTLASS', 'PISTOL', 'MUSKET', 'DUAL_PISTOL'];
      weaponPickups.push({
        id: `reg_${sx}_${sy}_wp_0`,
        islandId: `island_${sx}_${sy}`,
        x: pt.x,
        y: pt.y,
        weaponId: pool[Math.floor(rng() * pool.length)],
      });
    }
  }

  const radialProfile: number[] = Array.from({ length: PROFILE_SLICES }, () => SECTOR_SIZE * 0.5);
  const coastPoints: Vec2[] = [
    { x: baseX, y: baseY },
    { x: baseX + SECTOR_SIZE, y: baseY },
    { x: baseX + SECTOR_SIZE, y: baseY + SECTOR_SIZE },
    { x: baseX, y: baseY + SECTOR_SIZE },
  ];

  const namePrefix = REGION_PREFIXES[(sx * 7 + sy * 13) % REGION_PREFIXES.length];
  const nameSuffix = REGION_SUFFIXES[(sx * 3 + sy * 11) % REGION_SUFFIXES.length];
  const regionName = worldPortInSector ? worldPortInSector.name : `${namePrefix} ${nameSuffix}`;

  const island: Island = {
    id: `island_${sx}_${sy}`,
    sectorX: sx,
    sectorY: sy,
    name: regionName,
    biome,
    centerX,
    centerY,
    baseRadius: SECTOR_SIZE * 0.5,
    maxRadius: SECTOR_SIZE * 0.72,
    isLarge,
    factionId,
    fortPos,
    radialProfile,
    coastPoints,
    grassPoints: coastPoints,
    lakes: [] as InlandLake[],
    roads: [] as IslandRoad[],
    foliage,
    palms,
    rocks,
    landmarks,
    weaponPickups,
    resourceNodes,
    enemySpawns: [],
    treasures,
    traderDock,
    isStarter,
    specialZone,
    isSecret: specialZone === 'SECRET',
    caves,
    arenaCenter: specialZone === 'ARENA' ? fortPos ?? walkablePoints[0] ?? { x: centerX, y: centerY } : null,
  };

  if (factionId !== 'NEUTRAL') {
    island.enemySpawns = generateIslandGarrison(island, factionId);
  }

  return island;
}

export function computeNextStarterSlot(
  existingSlots: StarterSlot[],
  playerId: string,
  ownerName: string,
  bannerColor: string,
  worldSeed: number,
  _worldManager: WorldManager
): StarterSlot {
  const existing = existingSlots.find((s) => s.playerId === playerId);
  if (existing) {
    return { ...existing, ownerName, bannerColor };
  }

  const slotIndex = existingSlots.length;
  // In real-world map mode, place players near coastal spawns spread nicely or near first player
  const anchor =
    existingSlots.length > 0
      ? worldMapProvider.findNearestCoastalSpot(
          existingSlots[0].centerX + (slotIndex % 2 === 0 ? 180 : -180) * slotIndex,
          existingSlots[0].centerY + 120 * slotIndex,
          50
        )
      : worldMapProvider.pickRandomCoastalSpawn(worldSeed, slotIndex);

  const sx = wrapSectorX(Math.floor(anchor.playerX / SECTOR_SIZE));
  const sy = clamp(Math.floor(anchor.playerY / SECTOR_SIZE), 0, SECTORS_Y - 1);

  return {
    slotIndex,
    playerId,
    ownerName,
    bannerColor,
    islandId: `island_${sx}_${sy}`,
    centerX: Math.round(anchor.playerX),
    centerY: Math.round(anchor.playerY),
    seed: hashCoords(worldSeed, slotIndex + 101, 777),
  };
}

export class WorldManager {
  private cache = new Map<string, Island | null>();
  private starterIslands = new Map<string, Island>();
  private worldSeed: number;
  private luckLevel: number;
  private onlineMode: boolean;

  constructor(worldSeed: number, luckLevel = 1, onlineMode = false) {
    this.worldSeed = worldSeed;
    this.luckLevel = luckLevel;
    this.onlineMode = onlineMode;
    worldMapProvider.onReady(() => {
      this.cache.clear();
    });
  }

  public setSeed(seed: number) {
    if (seed !== this.worldSeed) {
      this.worldSeed = seed;
      this.cache.clear();
    }
  }

  public setOnlineMode(online: boolean) {
    if (online !== this.onlineMode) {
      this.onlineMode = online;
      this.cache.clear();
    }
  }

  public isOnlineMode(): boolean {
    return this.onlineMode;
  }

  public setLuckLevel(luckLevel: number) {
    this.luckLevel = luckLevel;
  }

  public setStarterSlots(_slots: StarterSlot[]) {
    this.starterIslands.clear();
  }

  public addStarterSlot(slot: StarterSlot): Island {
    const sx = wrapSectorX(Math.floor(slot.centerX / SECTOR_SIZE));
    const sy = clamp(Math.floor(slot.centerY / SECTOR_SIZE), 0, SECTORS_Y - 1);
    const region = this.getIslandAtSector(sx, sy);
    if (region) {
      this.starterIslands.set(slot.islandId, region);
      return region;
    }
    const fallback = generateSectorIsland(this.worldSeed, sx, sy, this.luckLevel, this.onlineMode);
    if (fallback) {
      this.starterIslands.set(slot.islandId, fallback);
      return fallback;
    }
    return {
      id: slot.islandId,
      sectorX: sx,
      sectorY: sy,
      name: `${slot.ownerName} Kıyısı`,
      biome: 'TROPICAL',
      centerX: slot.centerX,
      centerY: slot.centerY,
      baseRadius: SECTOR_SIZE * 0.5,
      maxRadius: SECTOR_SIZE * 0.72,
      isLarge: false,
      factionId: 'NEUTRAL',
      fortPos: null,
      radialProfile: [],
      coastPoints: [],
      grassPoints: [],
      lakes: [],
      roads: [],
      foliage: [],
      palms: [],
      rocks: [],
      landmarks: [],
      weaponPickups: [],
      resourceNodes: [],
      enemySpawns: [],
      treasures: [],
      traderDock: null,
      isStarter: true,
    };
  }

  public getStarterIslands(): Island[] {
    return Array.from(this.starterIslands.values());
  }

  public getIslandAtSector(sx: number, sy: number): Island | null {
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) return null;
    const isy = Math.trunc(sy);
    if (isy < 0 || isy >= SECTORS_Y) return null;
    const isx = wrapSectorX(Math.trunc(sx));
    const key = `${isx}_${isy}`;
    if (!this.cache.has(key)) {
      // Bound cache size so wandering 40,000 km never leaks memory
      if (this.cache.size > 420) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey !== undefined) this.cache.delete(oldestKey);
      }
      this.cache.set(
        key,
        generateSectorIsland(this.worldSeed, isx, isy, this.luckLevel, this.onlineMode)
      );
    }
    return this.cache.get(key) ?? null;
  }

  public getVisibleIslands(centerX: number, centerY: number, radiusSectors = 1): Island[] {
    const safeX = Number.isFinite(centerX) ? wrapWorldX(centerX) : 0;
    const safeY = Number.isFinite(centerY) ? clampWorldY(centerY) : WORLD_CONFIG.WORLD_HEIGHT_METERS * 0.5;
    const csx = Math.floor(safeX / SECTOR_SIZE);
    const csy = Math.floor(safeY / SECTOR_SIZE);
    const result: Island[] = [];

    for (let dx = -radiusSectors; dx <= radiusSectors; dx++) {
      for (let dy = -radiusSectors; dy <= radiusSectors; dy++) {
        const island = this.getIslandAtSector(csx + dx, csy + dy);
        if (island) result.push(island);
      }
    }

    return result;
  }

  public getDiscoveredHarbors(discoveredIslandIds: string[]): CoastalHarbor[] {
    const harbors: CoastalHarbor[] = [...worldMapProvider.getWorldPorts()];
    const seen = new Set(harbors.map((h) => h.id));
    for (const id of discoveredIslandIds) {
      const isl = this.getIslandById(id);
      if (isl?.traderDock) {
        const hid = `harbor_${isl.id}`;
        if (!seen.has(hid)) {
          seen.add(hid);
          harbors.push({
            id: hid,
            name: `${isl.name} İskelesi`,
            x: isl.traderDock.x,
            y: isl.traderDock.y,
            dockAngle: isl.traderDock.angle,
            factionId: isl.factionId,
            regionId: isl.id,
          });
        }
      }
    }
    return harbors;
  }

  public getIslandById(id: string): Island | null {
    const starter = this.starterIslands.get(id);
    if (starter) return starter;
    const parts = id.split('_');
    if (parts.length !== 3) return null;
    const sx = Number(parts[1]);
    const sy = Number(parts[2]);
    if (Number.isNaN(sx) || Number.isNaN(sy)) return null;
    return this.getIslandAtSector(sx, sy);
  }
}
