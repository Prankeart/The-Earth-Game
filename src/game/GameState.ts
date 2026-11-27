import {
  ActiveCaveState,
  ActiveWorldEvent,
  AllyShip,
  AllySoldier,
  Cannonball,
  EnemyShip,
  FactionId,
  FloatingLoot,
  FloatingText,
  IslandEnemy,
  LandProjectile,
  Particle,
  RadarPulseEffect,
  SaveData,
  SeaHazard,
  Vec2,
  WaterRipple,
  WeaponId,
} from '../types/game';
import { ESCORT_SHIP_STATS } from '../engine/factions';
import { SpatialGrid } from '../engine/spatialGrid';
import { clampWorldY, WORLD_CONFIG, wrapWorldX } from '../engine/worldConfig';
import { worldMapProvider } from '../engine/worldMapProvider';
import { U2M } from './constants';

export interface FortCaptureState {
  islandId: string;
  progress: number;
  defendersLeft: number;
  wallHp?: number;
  maxWallHp?: number;
}

export interface FortWallState {
  hp: number;
  maxHp: number;
}

export interface FishingState {
  active: boolean;
  x: number;
  y: number;
  bite: boolean;
  biteAt: number;
  expireAt: number;
}

export interface ArenaChallengeState {
  active: boolean;
  islandId: string;
  centerX: number;
  centerY: number;
  wave: number;
  totalWaves: number;
}

export interface ReloadState {
  weaponId: WeaponId;
  startedAt: number;
  durationMs: number;
}

export interface PendingSyncState {
  rosterDirty: boolean;
  shipCountDirty: boolean;
  landKills: number;
  seaKills: number;
  soldiersLost: number;
  shipsLost: number;
  lastSyncAt: number;
}

export interface GameSpatialGrids {
  enemyCombat: SpatialGrid<IslandEnemy>;
  allyCombat: SpatialGrid<AllySoldier>;
  enemySep: SpatialGrid<IslandEnemy>;
  allySep: SpatialGrid<AllySoldier>;
  enemyShip: SpatialGrid<EnemyShip>;
  allyShip: SpatialGrid<AllyShip>;
}

export interface GameQueryBuffers {
  enemy: IslandEnemy[];
  ally: AllySoldier[];
  enemyShip: EnemyShip[];
  allyShip: AllyShip[];
}

export interface GameState {
  playerX: number;
  playerY: number;
  playerAngle: number;
  playerHp: number;
  playerHitFlashUntil: number;
  isSailing: boolean;
  boatX: number;
  boatY: number;
  boatVx: number;
  boatVy: number;
  boatAngle: number;
  boatHp: number;
  boatHitFlashUntil: number;
  boatSpeedRatio: number;
  walkPhase: number;
  digAnimStart: number;
  attackAnimStart: number;
  lastDigTime: number;
  lastCannonTime: number;
  lastAttackTime: number;
  lastRadarTime: number;
  lastAbilityTime: number;
  abilityAuraUntilMs: number;
  lastPassiveRegenTime: number;
  nextWorldEventTime: number;
  cameraX: number;
  cameraY: number;
  zoom: number;
  screenShake: number;
  joystickVec: Vec2;
  keys: Set<string>;
  enemies: EnemyShip[];
  allyShips: AllyShip[];
  islandEnemies: IslandEnemy[];
  allySoldiers: AllySoldier[];
  spawnedIslandIds: Set<string>;
  spawnedFactionByIsland: Map<string, FactionId>;
  landProjectiles: LandProjectile[];
  cannonballs: Cannonball[];
  floatingLoot: FloatingLoot[];
  waterRipples: WaterRipple[];
  nextEnemySpawnTime: number;
  nextCampaignTime: number;
  radarPulses: RadarPulseEffect[];
  particles: Particle[];
  floatingTexts: FloatingText[];
  fortCapture: FortCaptureState | null;
  fortWallsHpByIsland: Map<string, FortWallState>;
  lastTributeTime: number;
  lastWakeTime: number;
  lastSoldierSfxTime: number;
  lastCannonSfxTime: number;
  lastAutoSaveTime: number;
  worldTimeSec: number;
  playTimeSec: number;
  hazards: SeaHazard[];
  harvestedNodeIds: Set<string>;
  fortTurretFireTimes: Map<string, number>;
  fishing: FishingState;
  activeCave: ActiveCaveState | null;
  arenaChallenge: ArenaChallengeState | null;
  weaponAmmo: Partial<Record<WeaponId, number>>;
  reloadState: ReloadState | null;
  activeWorldEvent: ActiveWorldEvent | null;
  collectedPickups: Set<string>;
  openedTreasures: Set<string>;
  pendingSync: PendingSyncState;
  grids: GameSpatialGrids;
  queryBufs: GameQueryBuffers;
  disembarkHint: Vec2 | null;
}

export function buildInitialSoldiers(save: SaveData): AllySoldier[] {
  return save.kingdom.soldiers.map((s, idx) => {
    const a = (idx / Math.max(1, save.kingdom.soldiers.length)) * Math.PI * 2 + Math.random() * 0.4;
    const rad = (32 + Math.random() * 64) * U2M;
    return {
      ...s,
      x: wrapWorldX(save.player.x + Math.cos(a) * rad),
      y: clampWorldY(save.player.y + Math.sin(a) * rad),
      angle: Math.random() * Math.PI * 2,
      lastAttackTime: 0,
      hitFlashTime: -1000,
      walkPhase: idx * 0.8,
      attackSwingTime: 0,
      roamWaitUntil: 0,
      personalSpeedMult: 0.86 + Math.random() * 0.28,
      wanderSeed: Math.random() * 1000,
    };
  });
}

export function buildInitialEscortShips(save: SaveData): AllyShip[] {
  const count = save.kingdom.escortShipCount;
  const ships: AllyShip[] = [];
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const d = (190 + Math.random() * 240) * U2M;
    ships.push({
      id: `ally_ship_${i}_${save.worldSeed}`,
      name: `Korvet ${i + 1}`,
      x: wrapWorldX(save.boat.x + Math.cos(a) * d),
      y: clampWorldY(save.boat.y + Math.sin(a) * d),
      angle: a + Math.PI * 0.5,
      hp: ESCORT_SHIP_STATS.maxHp,
      maxHp: ESCORT_SHIP_STATS.maxHp,
      lastFireTime: 0,
      hitFlashTime: -1000,
      slotIndex: i,
      nextDecisionTime: 0,
      cruiseSpeedMult: 0.86 + Math.random() * 0.28,
      orbitSign: i % 2 === 0 ? 1 : -1,
    });
  }
  return ships;
}

export function createGameState(save: SaveData): GameState {
  const now = performance.now();
  return {
    playerX: save.player.x,
    playerY: save.player.y,
    playerAngle: save.player.angle,
    playerHp: save.playerHp,
    playerHitFlashUntil: 0,
    isSailing: save.player.isSailing,
    boatX: save.boat.x,
    boatY: save.boat.y,
    boatVx: 0,
    boatVy: 0,
    boatAngle: save.boat.angle,
    boatHp: save.boatHp,
    boatHitFlashUntil: 0,
    boatSpeedRatio: 0,
    walkPhase: 0,
    digAnimStart: 0,
    attackAnimStart: 0,
    lastDigTime: 0,
    lastCannonTime: 0,
    lastAttackTime: 0,
    lastRadarTime: 0,
    lastAbilityTime: -30000,
    abilityAuraUntilMs: 0,
    lastPassiveRegenTime: 0,
    nextWorldEventTime: now + 34000,
    cameraX: save.player.isSailing ? save.boat.x : save.player.x,
    cameraY: save.player.isSailing ? save.boat.y : save.player.y,
    zoom: save.player.isSailing ? WORLD_CONFIG.DEFAULT_SAIL_ZOOM : WORLD_CONFIG.DEFAULT_FOOT_ZOOM,
    screenShake: 0,
    joystickVec: { x: 0, y: 0 },
    keys: new Set<string>(),
    enemies: [],
    allyShips: buildInitialEscortShips(save),
    islandEnemies: [],
    allySoldiers: buildInitialSoldiers(save),
    spawnedIslandIds: new Set<string>(),
    spawnedFactionByIsland: new Map<string, FactionId>(),
    landProjectiles: [],
    cannonballs: [],
    floatingLoot: [],
    waterRipples: [],
    nextEnemySpawnTime: now + 7000,
    nextCampaignTime: now + 26000,
    radarPulses: [],
    particles: [],
    floatingTexts: [],
    fortCapture: null,
    fortWallsHpByIsland: new Map<string, FortWallState>(),
    lastTributeTime: now,
    lastWakeTime: 0,
    lastSoldierSfxTime: 0,
    lastCannonSfxTime: 0,
    lastAutoSaveTime: now,
    worldTimeSec: save.worldTimeSec ?? 36,
    playTimeSec: save.playTimeSec ?? 0,
    hazards: [],
    harvestedNodeIds: new Set<string>(save.harvestedNodeIds ?? []),
    fortTurretFireTimes: new Map<string, number>(),
    fishing: {
      active: false,
      x: 0,
      y: 0,
      bite: false,
      biteAt: 0,
      expireAt: 0,
    },
    activeCave: null,
    arenaChallenge: null,
    weaponAmmo: {},
    reloadState: null,
    activeWorldEvent: null,
    collectedPickups: new Set<string>(save.collectedPickupIds),
    openedTreasures: new Set<string>(save.openedTreasureIds),
    pendingSync: {
      rosterDirty: false,
      shipCountDirty: false,
      landKills: 0,
      seaKills: 0,
      soldiersLost: 0,
      shipsLost: 0,
      lastSyncAt: 0,
    },
    grids: {
      enemyCombat: new SpatialGrid<IslandEnemy>(18),
      allyCombat: new SpatialGrid<AllySoldier>(18),
      enemySep: new SpatialGrid<IslandEnemy>(3.5),
      allySep: new SpatialGrid<AllySoldier>(3.5),
      enemyShip: new SpatialGrid<EnemyShip>(24),
      allyShip: new SpatialGrid<AllyShip>(24),
    },
    queryBufs: {
      enemy: [],
      ally: [],
      enemyShip: [],
      allyShip: [],
    },
    disembarkHint: null,
  };
}

export function resetGameStateFromSave(
  state: GameState,
  nextSave: SaveData,
  resetWorldEntities: boolean
): void {
  let pX = nextSave.player.x;
  let pY = nextSave.player.y;
  let pAngle = nextSave.player.angle;
  let bX = nextSave.boat.x;
  let bY = nextSave.boat.y;
  let bAngle = nextSave.boat.angle;
  const isSailing = nextSave.player.isSailing;

  if (worldMapProvider.isImageReady()) {
    const playerBad =
      !isSailing &&
      (worldMapProvider.isWaterAt(pX, pY) ||
        worldMapProvider.isInlandWaterAt(pX, pY) ||
        !worldMapProvider.isWalkableAt(pX, pY));
    const boatBad =
      !worldMapProvider.isWaterAt(bX, bY) || worldMapProvider.isInlandWaterAt(bX, bY);
    if (playerBad || boatBad) {
      const safe = worldMapProvider.findNearestCoastalSpot(
        isSailing ? bX : pX,
        isSailing ? bY : pY,
        120
      );
      if (playerBad) {
        pX = safe.playerX;
        pY = safe.playerY;
        pAngle = safe.coastAngle;
      }
      if (boatBad) {
        bX = safe.boatX;
        bY = safe.boatY;
        bAngle = safe.boatAngle;
        if (isSailing) {
          pX = safe.boatX;
          pY = safe.boatY;
        }
      }
    }
  }

  state.playerX = pX;
  state.playerY = pY;
  state.playerAngle = pAngle;
  state.playerHp = nextSave.playerHp;
  state.isSailing = isSailing;
  state.boatX = bX;
  state.boatY = bY;
  state.boatAngle = bAngle;
  state.boatHp = nextSave.boatHp;
  state.boatVx = 0;
  state.boatVy = 0;
  state.boatSpeedRatio = 0;
  state.cameraX = isSailing ? bX : pX;
  state.cameraY = isSailing ? bY : pY;
  state.allyShips = buildInitialEscortShips(nextSave);
  state.allySoldiers = buildInitialSoldiers(nextSave);
  state.pendingSync.rosterDirty = false;
  state.pendingSync.shipCountDirty = false;
  state.pendingSync.landKills = 0;
  state.pendingSync.seaKills = 0;
  state.pendingSync.soldiersLost = 0;
  state.pendingSync.shipsLost = 0;
  state.pendingSync.lastSyncAt = 0;
  state.worldTimeSec = nextSave.worldTimeSec ?? 36;
  state.playTimeSec = nextSave.playTimeSec ?? 0;
  state.harvestedNodeIds = new Set(nextSave.harvestedNodeIds ?? []);
  state.fishing.active = false;
  state.activeCave = null;
  state.arenaChallenge = null;
  state.disembarkHint = null;

  if (resetWorldEntities) {
    state.reloadState = null;
    state.weaponAmmo = {};
    state.enemies = [];
    state.islandEnemies = [];
    state.landProjectiles = [];
    state.cannonballs = [];
    state.floatingLoot = [];
    state.hazards = [];
    state.waterRipples = [];
    state.particles = [];
    state.floatingTexts = [];
    state.radarPulses = [];
    state.fortCapture = null;
    state.fortWallsHpByIsland.clear();
    state.fortTurretFireTimes.clear();
    state.spawnedIslandIds.clear();
    state.spawnedFactionByIsland.clear();
    state.grids.enemyCombat.clear();
    state.grids.allyCombat.clear();
    state.grids.enemySep.clear();
    state.grids.allySep.clear();
    state.grids.enemyShip.clear();
    state.grids.allyShip.clear();
    state.queryBufs.enemy.length = 0;
    state.queryBufs.ally.length = 0;
    state.queryBufs.enemyShip.length = 0;
    state.queryBufs.allyShip.length = 0;
  }
}
