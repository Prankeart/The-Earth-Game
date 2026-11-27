import { PerformanceGovernor } from '../engine/perfGovernor';
import { WorldManager } from '../engine/worldGen';
import { OnlineSessionManager } from '../engine/onlineNetwork';
import { VoiceChatManager } from '../engine/voiceChat';
import {
  ActiveModal,
  ActiveWorldEvent,
  ArmyStance,
  EnemyFactionId,
  FactionId,
  GamePhase,
  GameSettings,
  Island,
  IslandEnemy,
  Particle,
  SaveData,
  WeaponId,
} from '../types/game';
import {
  OnlineCaveProjectileSnapshot,
  OnlineProjectileSnapshot,
  OnlineRoomInfo,
  PlayerIdentity,
  RemotePlayerView,
} from '../types/online';
import { UnifiedHudLayout } from '../utils/hudLayout';
import { GameState } from './GameState';

export interface MutableRef<T> {
  current: T;
}

export interface HudStateSnapshot {
  canBoard: boolean;
  canDisembark: boolean;
  canDig: boolean;
  nearDock: boolean;
  isSailing: boolean;
  shipClassName: string;
  boatHp: number;
  maxBoatHp: number;
  playerHp: number;
  equippedWeapon: WeaponId | null;
  weaponSlots: WeaponId[];
  activeAmmo: number | null;
  activeMaxAmmo: number | null;
  isReloading: boolean;
  reloadProgress: number;
  nearbyEnemyCount: number;
  currentIslandName: string | null;
  elevationMeters: number;
  digCooldownPct: number;
  cannonCooldownPct: number;
  attackCooldownPct: number;
  radarCooldownPct: number;
  abilityCooldownPct: number;
  cycleLabel: string;
  canFish: boolean;
  isFishing: boolean;
  fishingBite: boolean;
  repairKits: number;
  armyStance: ArmyStance;
  interactLabel: string | null;
  zoneBanner: { label: string; tone: 'CITY' | 'ARENA' | 'SECRET' | 'CAVE' } | null;
  arenaWaveText: string | null;
}

export interface DisembarkSpot {
  island: Island;
  landX: number;
  landY: number;
  coastAngle: number;
}

export interface ActiveEmoteItem {
  targetId: string;
  emote: string;
  startedAt: number;
  expiresAt: number;
}

export interface GameContext {
  // Core mutable state & refs owned by App
  gameRef: MutableRef<GameState>;
  saveRef: MutableRef<SaveData>;
  canvasRef: MutableRef<HTMLCanvasElement | null>;
  canvasCssSizeRef: MutableRef<{ width: number; height: number } | null>;
  prevHudStateRef: MutableRef<HudStateSnapshot | null>;
  perfGovRef: MutableRef<PerformanceGovernor>;
  worldManagerRef: MutableRef<WorldManager>;

  // Online & voice mutable refs
  remotePlayersRef: MutableRef<Map<string, RemotePlayerView>>;
  onlineProjectilesRef: MutableRef<OnlineProjectileSnapshot[]>;
  activeEmotesRef: MutableRef<ActiveEmoteItem[]>;
  lastPoseSendRef: MutableRef<number>;
  lastArmyPoseSendRef: MutableRef<number>;
  lastVoiceProxUpdateRef: MutableRef<number>;
  lastClaimSentRef: MutableRef<{ islandId: string; at: number }>;

  // Disembark scan cache refs
  lastDisembarkScanAtRef: MutableRef<number>;
  cachedDisembarkSpotRef: MutableRef<DisembarkSpot | null>;

  // Dynamic React/ref getters (prevents stale closures inside loop)
  getSettings: () => GameSettings;
  getPhase: () => GamePhase;
  getModal: () => ActiveModal;
  isLandscapeGateOpen: () => boolean;
  isCoarseDevice: () => boolean;
  hasTouchControls: () => boolean;
  getHudLayout: () => UnifiedHudLayout | null;
  getIdentity: () => PlayerIdentity;
  isOnlineActive: () => boolean;
  getOnlineManager: () => OnlineSessionManager | null;
  getOnlineRoomInfo: () => OnlineRoomInfo | null;
  getOnlineIslandOwners: () => Record<string, string>;
  getOnlineOwnersForRender: () =>
    | Record<string, { shortName: string; color: string; isCapturable?: boolean }>
    | undefined;
  getOnlineAtWarSet: () => Set<string>;
  getRemoteCaveTargets: () => Map<string, { x: number; y: number; angle: number }>;
  getOnlineCaveProjectiles: () => OnlineCaveProjectileSnapshot[];
  getVoiceManager: () => VoiceChatManager | null;
  getVoiceActiveSpeakers: () => Set<string>;

  // React state setters
  setHudState: (next: HudStateSnapshot) => void;
  setActiveWorldEvent: (ev: ActiveWorldEvent | null) => void;

  // Game callbacks provided by App
  addFloatingText: (
    x: number,
    y: number,
    text: string,
    color: string,
    priority?: boolean
  ) => void;
  spawnParticles: (
    x: number,
    y: number,
    count: number,
    color: string,
    type: Particle['type'],
    speed?: number,
    size?: number,
    arcZ?: boolean
  ) => void;
  commitSave: (updater: (prev: SaveData) => SaveData, skipDiskFlush?: boolean) => void;
  ensureWarWithFaction: (factionId: FactionId) => void;
  findStandingIsland: (x: number, y: number) => Island | null;
  findBestDisembarkSpot: (
    boatX: number,
    boatY: number,
    maxCoastGapM: number,
    candidateIslands?: Island[]
  ) => DisembarkSpot | null;
  recordEnemyDefeat: (enemy: IslandEnemy, nowMs?: number) => void;
  grantNextCaptainLog: (x: number, y: number) => boolean;
  isSiegeableEnemyFort: (isl: Island, currentSave: SaveData) => boolean;
  getOrInitFortWall: (isl: Island) => { hp: number; maxHp: number };
  damageFortWall: (isl: Island, rawDmg: number, nowMs: number) => boolean;
  fireBroadside: (
    owner: 'PLAYER' | EnemyFactionId,
    shipX: number,
    shipY: number,
    shipAngle: number,
    countPerSide: number,
    damage: number,
    sides: Array<1 | -1>,
    shipScale?: number
  ) => void;
  exitCave: (injured?: boolean) => void;
  startOfflineArenaWave: (island: Island, wave: number) => void;
}
