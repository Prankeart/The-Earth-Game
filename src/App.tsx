import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CloudLightning,
  Compass,
  Flame,
  Heart,
  HelpCircle,
  MessageCircle,
  Mic,
  MicOff,
  Minus,
  Move,
  Plus,
  Radio,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Swords,
  Volume2,
  X as XIcon,
} from 'lucide-react';
import {
  ActiveModal,
  ActiveWorldEvent,
  AllySoldier,
  ArmyStance,
  CaveChest,
  CaveEntrance,
  CoastalHarbor,
  DigCrater,
  EnemyFactionId,
  FactionId,
  GamePhase,
  GameSettings,
  HeatTier,
  Island,
  IslandEnemy,
  Particle,
  PetId,
  RadarReading,
  SaveData,
  SoldierType,
  TouchButtonId,
  TouchButtonTransform,
  TouchLayoutConfig,
  WeaponId,
} from './types/game';
import {
  clearSaveData,
  createInitialSave,
  loadFromSlot,
  loadSaveData,
  loadSettings,
  normalizeSaveData,
  persistSaveData,
  persistSettings,
  saveToSlot,
} from './engine/storage';
import { isPointOnIsland, WorldManager } from './engine/worldGen';
import {
  clampWorldY,
  shortestWorldDeltaX,
  WORLD_CONFIG,
  worldDistance,
  wrapWorldX,
} from './engine/worldConfig';
import { worldMapProvider } from './engine/worldMapProvider';
import {
  getCannonCooldownMs,
  getCannonCountPerSide,
  getCannonDamage,
  getCrewSkillBonuses,
  getDigCooldownMs,
  getDigRadius,
  getMaxBoatHp,
  getRadarCooldownMs,
  getShipClass,
  getUpgradeCost,
  getValueMultiplier,
  UPGRADE_DEFS,
  UpgradeKey,
} from './engine/upgrades';
import {
  ENEMY_FACTIONS,
  ESCORT_SHIP_STATS,
  getArmyUpgradeCost,
  getEffectiveIslandFaction,
  getIslandArmyStats,
  getSoldierPowerMultiplier,
  KINGDOM_COSTS,
  MAX_ARMY_LEVEL,
  SOLDIER_SPECS,
} from './engine/factions';
import { applyWeaponAcquire, normalizeWeaponSlots, WEAPONS } from './engine/weapons';
import {
  ACHIEVEMENTS,
  CAMPAIGN_MILESTONES,
  CampaignStatsInput,
  CAPTAIN_LOGS,
  getCaptainLogBonuses,
  getRelicSetBonuses,
  PET_DEFS,
  RELIC_DEFS,
  rollCatchFish,
  TUTORIAL_STEPS,
} from './engine/progression';
import { getWorldCycleInfo } from './engine/worldEvents';
import { clearRenderCaches } from './engine/renderer';
import { generateCaveInterior, resolveCaveCollision } from './engine/caves';
import { PerformanceGovernor } from './engine/perfGovernor';
import { soundEngine } from './engine/audio';
import { clamp, dist } from './utils/prng';
import {
  enterLandscapeGameMode,
  exitAppFullscreen,
  isCurrentlyFullscreen,
  lockLandscapeOrientation,
  requestAppFullscreen,
} from './utils/fullscreen';
import {
  OnlineCaveEnemySnapshot,
  OnlineCaveProjectileSnapshot,
  OnlineCaveSnapshot,
  OnlineChatMessage,
  OnlineConnectionStatus,
  OnlineModeRule,
  OnlineProjectileSnapshot,
  OnlineRoomInfo,
  OnlineWorldEvent,
  PlayerIdentity,
  PlayerProfileLedger,
  RemoteEscortShipSnapshot,
  RemotePlayerSnapshot,
  RemotePlayerView,
  RemoteSoldierSnapshot,
  StarterSlot,
  VoicePeerInfo,
} from './types/online';
import { loadPlayerIdentity, savePlayerIdentity } from './engine/onlineStorage';
import { OnlineSessionManager } from './engine/onlineNetwork';
import { VoiceChatManager, VoiceStateSnapshot } from './engine/voiceChat';
import { VirtualJoystick } from './components/VirtualJoystick';
import { ActionControls, ActionControlsDisplayMode } from './components/ActionControls';
import { TopRightHud } from './components/TopRightHud';
import { MiniMap, MiniMapLiveSnapshot } from './components/MiniMap';
import { formatKeyCode, SettingsModal } from './components/SettingsModal';
import { TitleOverlay } from './components/TitleOverlay';
import { WeaponHudPanel } from './components/WeaponHudPanel';
import { ChatPanel } from './components/ChatPanel';
import { LandscapeGateOverlay } from './components/LandscapeGateOverlay';
import {
  ActionButtonKey,
  ALL_ACTION_BUTTON_KEYS,
  computeUnifiedHudLayout,
  resolveDraggedTouchTransform,
  UnifiedHudLayout,
} from './utils/hudLayout';

import { LazyModalBoundary, retryableLazy } from './components/LazyModalBoundary';

const loadMapModal = () => import('./components/MapModal');
const loadShopModal = () => import('./components/ShopModal');
const loadKingdomModal = () => import('./components/KingdomModal');
const loadJournalModal = () => import('./components/JournalModal');
const loadOnlineLobbyModal = () => import('./components/OnlineLobbyModal');
const MapModal = retryableLazy(() => loadMapModal().then((m) => ({ default: m.MapModal })));
const ShopModal = retryableLazy(() => loadShopModal().then((m) => ({ default: m.ShopModal })));
const KingdomModal = retryableLazy(() => loadKingdomModal().then((m) => ({ default: m.KingdomModal })));
const JournalModal = retryableLazy(() => loadJournalModal().then((m) => ({ default: m.JournalModal })));
const OnlineLobbyModal = retryableLazy(() =>
  loadOnlineLobbyModal().then((m) => ({ default: m.OnlineLobbyModal }))
);

import {
  ABILITY_BASE_COOLDOWN_MS,
  MAX_PLAYER_HP,
  U2M,
} from './game/constants';
import { createGameState, GameState, resetGameStateFromSave } from './game/GameState';
import { GameContext, HudStateSnapshot } from './game/GameContext';
import { createGameLoop } from './game/loop';

export default function App() {
  const inviteRoomCode = useMemo(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('room')?.trim().toUpperCase() || '';
  }, []);

  const initialSave = useMemo(() => loadSaveData(), []);
  const [hasSavedProgress, setHasSavedProgress] = useState<boolean>(Boolean(initialSave));
  const [save, setSave] = useState<SaveData>(() => initialSave ?? createInitialSave());
  const [settings, setSettings] = useState<GameSettings>(() => loadSettings());
  const [phase, setPhase] = useState<GamePhase>('TITLE_MENU');
  const [activeModal, setActiveModal] = useState<ActiveModal>('NONE');
  const [isPortrait, setIsPortrait] = useState<boolean>(false);
  const [dismissPortraitHint, setDismissPortraitHint] = useState<boolean>(false);
  const landscapeGateOpenRef = useRef<boolean>(false);

  // Online P2P Multiplayer State
  const [identity, setIdentity] = useState<PlayerIdentity>(() => loadPlayerIdentity());
  const [showOnlineLobby, setShowOnlineLobby] = useState<boolean>(() => Boolean(inviteRoomCode));
  const [onlineActive, setOnlineActive] = useState<boolean>(false);
  const [onlineStatus, setOnlineStatus] = useState<OnlineConnectionStatus>('IDLE');
  const [onlineError, setOnlineError] = useState<string | null>(null);
  const [onlineRole, setOnlineRole] = useState<'HOST' | 'CLIENT' | null>(null);
  const [onlineRoomInfo, setOnlineRoomInfo] = useState<OnlineRoomInfo | null>(null);
  const [onlineLobbyPlayers, setOnlineLobbyPlayers] = useState<RemotePlayerSnapshot[]>([]);
  const [onlineStarterSlots, setOnlineStarterSlots] = useState<StarterSlot[]>([]);
  const [onlineIslandOwners, setOnlineIslandOwners] = useState<Record<string, string>>({});
  const [onlineWarDeclarations, setOnlineWarDeclarations] = useState<Record<string, string[]>>({});
  const [onlinePing, setOnlinePing] = useState<number | null>(null);
  const [onlineChat, setOnlineChat] = useState<OnlineChatMessage[]>([]);
  const [chatOpen, setChatOpen] = useState<boolean>(false);
  const [chatInput, setChatInput] = useState<string>('');
  const [unreadChatCount, setUnreadChatCount] = useState<number>(0);
  const lastReadChatIdRef = useRef<string | null>(null);
  const voiceManagerRef = useRef<VoiceChatManager | null>(null);
  const voicePeersRef = useRef<VoicePeerInfo[]>([]);
  const lastVoiceProxUpdateRef = useRef<number>(0);
  const [voicePeersCount, setVoicePeersCount] = useState<number>(0);
  const [voiceState, setVoiceState] = useState<VoiceStateSnapshot>({
    enabled: false,
    muted: false,
    mode: 'PROXIMITY',
    connecting: false,
    error: null,
    activeSpeakerIds: [],
    connectedVoicePeerCount: 0,
  });
  const activeEmotesRef = useRef<
    Array<{ targetId: string; emote: string; startedAt: number; expiresAt: number }>
  >([]);
  const [isCoarseDevice, setIsCoarseDevice] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return (
      window.matchMedia('(pointer: coarse)').matches ||
      (window.matchMedia('(any-pointer: coarse)').matches && navigator.maxTouchPoints > 0)
    );
  });
  const isCoarseDeviceRef = useRef<boolean>(isCoarseDevice);
  const lastTouchAtRef = useRef<number>(0);
  const preKeyboardViewportRef = useRef<{ vw: number; vh: number } | null>(null);
  const [viewport, setViewport] = useState<{ vw: number; vh: number }>(() => {
    if (typeof window === 'undefined') return { vw: 1024, vh: 768 };
    return {
      vw: Math.round(window.visualViewport?.width ?? window.innerWidth),
      vh: Math.round(window.visualViewport?.height ?? window.innerHeight),
    };
  });
  const [visualViewportRect, setVisualViewportRect] = useState<{
    top: number;
    left: number;
    width: number;
    height: number;
    keyboardOpen: boolean;
  }>(() => {
    if (typeof window === 'undefined') {
      return { top: 0, left: 0, width: 1024, height: 768, keyboardOpen: false };
    }
    return {
      top: Math.round(window.visualViewport?.offsetTop ?? 0),
      left: Math.round(window.visualViewport?.offsetLeft ?? 0),
      width: Math.round(window.visualViewport?.width ?? window.innerWidth),
      height: Math.round(window.visualViewport?.height ?? window.innerHeight),
      keyboardOpen: false,
    };
  });
  const [draftTouchLayout, setDraftTouchLayout] = useState<TouchLayoutConfig>({});
  const [selectedTouchButton, setSelectedTouchButton] = useState<TouchButtonId | null>(null);

  const [hudState, setHudState] = useState<HudStateSnapshot>({
    canBoard: false,
    canDisembark: false,
    canDig: true,
    nearDock: false,
    isSailing: save.player.isSailing,
    shipClassName: getShipClass(save.upgrades.boatLevel).name,
    boatHp: save.boatHp,
    maxBoatHp: getMaxBoatHp(save.upgrades.boatLevel),
    playerHp: save.playerHp,
    equippedWeapon: save.equippedWeapon as WeaponId | null,
    weaponSlots: (save.weaponSlots ?? []) as WeaponId[],
    activeAmmo: (save.equippedWeapon && WEAPONS[save.equippedWeapon]?.magSize
      ? WEAPONS[save.equippedWeapon]?.magSize ?? null
      : null) as number | null,
    activeMaxAmmo: (save.equippedWeapon && WEAPONS[save.equippedWeapon]?.magSize
      ? WEAPONS[save.equippedWeapon]?.magSize ?? null
      : null) as number | null,
    isReloading: false,
    reloadProgress: 0,
    nearbyEnemyCount: 0,
    currentIslandName: 'Başlangıç Limanı' as string | null,
    elevationMeters: Math.round(
      worldMapProvider.getElevationMeters(
        save.player.isSailing ? save.boat.x : save.player.x,
        save.player.isSailing ? save.boat.y : save.player.y
      )
    ),
    digCooldownPct: 0,
    cannonCooldownPct: 0,
    attackCooldownPct: 0,
    radarCooldownPct: 0,
    abilityCooldownPct: 0,
    cycleLabel: 'Gün 1 · İlkbahar · Gündüz',
    canFish: false,
    isFishing: false,
    fishingBite: false,
    repairKits: save.repairKits ?? 1,
    armyStance: (save.armyStance ?? 'CHARGE') as ArmyStance,
    interactLabel: null as string | null,
    zoneBanner: null as { label: string; tone: 'CITY' | 'ARENA' | 'SECRET' | 'CAVE' } | null,
    arenaWaveText: null as string | null,
  });
  const [lastRadar, setLastRadar] = useState<RadarReading | null>(null);
  const [activeWorldEvent, setActiveWorldEvent] = useState<ActiveWorldEvent | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasCssSizeRef = useRef<{ width: number; height: number } | null>(null);
  const hudLayoutRef = useRef<UnifiedHudLayout | null>(null);
  const prevHudStateRef = useRef<HudStateSnapshot | null>(null);
  const voiceActiveSpeakersRef = useRef<Set<string>>(new Set());
  const saveRef = useRef<SaveData>(save);
  const settingsRef = useRef<GameSettings>(settings);
  const phaseRef = useRef<GamePhase>(phase);
  const modalRef = useRef<ActiveModal>(activeModal);
  const hasTouchControlsRef = useRef<boolean>(false);
  const identityRef = useRef<PlayerIdentity>(identity);
  const onlineActiveRef = useRef<boolean>(false);
  const onlineManagerRef = useRef<OnlineSessionManager | null>(null);
  const onlineRoomInfoRef = useRef<OnlineRoomInfo | null>(null);
  const onlineIslandOwnersRef = useRef<Record<string, string>>({});
  const onlineOwnersForRenderRef = useRef<
    Record<string, { shortName: string; color: string; isCapturable?: boolean }> | undefined
  >(undefined);
  const onlineWarDeclarationsRef = useRef<Record<string, string[]>>({});
  const onlineAtWarSetRef = useRef<Set<string>>(new Set());
  const remotePlayersRef = useRef<Map<string, RemotePlayerView>>(new Map());
  const remoteCaveTargetsRef = useRef<Map<string, { x: number; y: number; angle: number }>>(
    new Map()
  );
  const onlineProjectilesRef = useRef<OnlineProjectileSnapshot[]>([]);
  const onlineCaveProjectilesRef = useRef<OnlineCaveProjectileSnapshot[]>([]);
  const lastPoseSendRef = useRef<number>(0);
  const lastArmyPoseSendRef = useRef<number>(0);
  const lastRosterUiSyncRef = useRef<number>(0);
  const lastClaimSentRef = useRef<{ islandId: string; at: number }>({ islandId: '', at: 0 });

  const worldManagerRef = useRef<WorldManager>(
    new WorldManager(save.worldSeed, save.upgrades.luckLevel)
  );
  const perfGovRef = useRef<PerformanceGovernor>(new PerformanceGovernor());

  const [initialSimState] = useState<GameState>(() => createGameState(save));
  const simRef = useRef<GameState>(initialSimState);
  const sentOnlineAchRef = useRef<Set<string>>(new Set());

  const pendingGoldReserveRef = useRef<{ amount: number; at: number }>({ amount: 0, at: 0 });
  const onlinePurchaseLockUntilRef = useRef<number>(0);
  const lastDisembarkFailAtRef = useRef<number>(0);
  const lastDisembarkScanAtRef = useRef<number>(-Infinity);
  const cachedDisembarkSpotRef = useRef<{
    island: Island;
    landX: number;
    landY: number;
    coastAngle: number;
  } | null>(null);
  const devDisembarkWorstMsRef = useRef<number>(0);
  const devDisembarkLastLogAtRef = useRef<number>(0);

  useEffect(() => {
    saveRef.current = save;
    pendingGoldReserveRef.current = { amount: 0, at: 0 };
    worldManagerRef.current.setSeed(save.worldSeed);
    worldManagerRef.current.setLuckLevel(save.upgrades.luckLevel);
    simRef.current.openedTreasures = new Set(save.openedTreasureIds);
    simRef.current.collectedPickups = new Set(save.collectedPickupIds);
  }, [save]);

  useEffect(() => {
    identityRef.current = identity;
    savePlayerIdentity(identity);
  }, [identity]);

  useEffect(() => {
    onlineRoomInfoRef.current = onlineRoomInfo;
  }, [onlineRoomInfo]);

  useEffect(() => {
    onlineIslandOwnersRef.current = onlineIslandOwners;
  }, [onlineIslandOwners]);

  useEffect(() => {
    onlineWarDeclarationsRef.current = onlineWarDeclarations;
    const nextWarSet = new Set<string>();
    const selfId = identity.playerId;
    if (onlineRoomInfo?.rule === 'PVP') {
      const myDecls = onlineWarDeclarations[selfId] ?? [];
      for (const otherId of myDecls) {
        if (onlineWarDeclarations[otherId]?.includes(selfId)) {
          nextWarSet.add(otherId);
        }
      }
    }
    onlineAtWarSetRef.current = nextWarSet;
  }, [onlineWarDeclarations, onlineRoomInfo?.rule, identity.playerId]);

  const sessionFullscreenHandledRef = useRef(false);

  useEffect(() => {
    settingsRef.current = settings;
    soundEngine.setEnabled(settings.soundEnabled);
    soundEngine.setAmbientEnabled(settings.ambientEnabled);
    soundEngine.setVolumes(
      settings.masterVolume,
      settings.sfxVolume,
      settings.ambientVolume
    );
    persistSettings(settings);
  }, [settings]);

  useEffect(() => {
    const syncOrientationOnFullscreen = () => {
      if (isCurrentlyFullscreen() && isCoarseDeviceRef.current) {
        void lockLandscapeOrientation();
      }
    };
    document.addEventListener('fullscreenchange', syncOrientationOnFullscreen);
    document.addEventListener('webkitfullscreenchange', syncOrientationOnFullscreen);
    return () => {
      document.removeEventListener('fullscreenchange', syncOrientationOnFullscreen);
      document.removeEventListener('webkitfullscreenchange', syncOrientationOnFullscreen);
    };
  }, []);

  useEffect(() => {
    if (phase === 'PLAYING') {
      setDismissPortraitHint(false);
      if (isCoarseDevice) {
        if (settingsRef.current.autoFullscreen) {
          void enterLandscapeGameMode();
        } else {
          void lockLandscapeOrientation();
        }
      }
    }
  }, [phase, isCoarseDevice]);

  useEffect(() => {
    if (!settings.autoFullscreen) {
      sessionFullscreenHandledRef.current = true;
      void exitAppFullscreen();
      return;
    }

    if (sessionFullscreenHandledRef.current || isCurrentlyFullscreen()) {
      if (isCurrentlyFullscreen() && isCoarseDeviceRef.current) {
        void lockLandscapeOrientation();
      }
      return;
    }

    let cleanedUp = false;
    void requestAppFullscreen({ lockLandscape: isCoarseDeviceRef.current }).then((entered) => {
      if (!cleanedUp && entered) {
        sessionFullscreenHandledRef.current = true;
      }
    });

    const handleFirstGesture = () => {
      if (sessionFullscreenHandledRef.current || !settingsRef.current.autoFullscreen) {
        cleanup();
        return;
      }
      sessionFullscreenHandledRef.current = true;
      void requestAppFullscreen({ lockLandscape: isCoarseDeviceRef.current });
      cleanup();
    };

    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      window.removeEventListener('pointerdown', handleFirstGesture, true);
      window.removeEventListener('keydown', handleFirstGesture, true);
    };

    window.addEventListener('pointerdown', handleFirstGesture, true);
    window.addEventListener('keydown', handleFirstGesture, true);
    return cleanup;
  }, [settings.autoFullscreen]);

  useEffect(() => {
    let lastTouchEndAt = 0;

    const preventIosGesture = (e: Event) => {
      e.preventDefault();
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (phaseRef.current !== 'PLAYING') return;
      if (e.touches.length > 1 && modalRef.current === 'NONE') {
        const target = e.target as HTMLElement | null;
        if (!target?.closest('button, a, input, textarea, select')) {
          e.preventDefault();
        }
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (phaseRef.current !== 'PLAYING') return;
      if (e.touches.length > 1) {
        e.preventDefault();
      }
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (phaseRef.current !== 'PLAYING') return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select')) return;

      const now = Date.now();
      if (now - lastTouchEndAt <= 350) {
        // Prevent iOS Safari double-tap-to-zoom on canvas while keeping HUD button taps & synthetic clicks crisp
        if (target?.tagName === 'CANVAS') {
          e.preventDefault();
        }
      }
      lastTouchEndAt = now;
    };

    const handleDblClick = (e: MouseEvent) => {
      if (phaseRef.current !== 'PLAYING') return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select')) return;
      e.preventDefault();
    };

    document.addEventListener('gesturestart', preventIosGesture, { passive: false });
    document.addEventListener('gesturechange', preventIosGesture, { passive: false });
    document.addEventListener('gestureend', preventIosGesture, { passive: false });
    document.addEventListener('touchstart', handleTouchStart, { passive: false });
    document.addEventListener('touchmove', handleTouchMove, { passive: false });
    document.addEventListener('touchend', handleTouchEnd, { passive: false });
    document.addEventListener('dblclick', handleDblClick, { passive: false });

    return () => {
      document.removeEventListener('gesturestart', preventIosGesture);
      document.removeEventListener('gesturechange', preventIosGesture);
      document.removeEventListener('gestureend', preventIosGesture);
      document.removeEventListener('touchstart', handleTouchStart);
      document.removeEventListener('touchmove', handleTouchMove);
      document.removeEventListener('touchend', handleTouchEnd);
      document.removeEventListener('dblclick', handleDblClick);
    };
  }, []);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    modalRef.current = activeModal;
  }, [activeModal]);

  useEffect(() => {
    let cancelled = false;
    void worldMapProvider.whenReady().then(() => {
      if (cancelled || onlineActiveRef.current) return;
      clearRenderCaches();
      const sim = simRef.current;
      const current = saveRef.current;

      const isFreshUnplayed =
        !initialSave &&
        sim.playTimeSec < 5 &&
        current.treasuresFoundCount === 0 &&
        current.openedTreasureIds.length === 0;
      const playerOnBadTile =
        !sim.isSailing &&
        (worldMapProvider.isWaterAt(sim.playerX, sim.playerY) ||
          worldMapProvider.isInlandWaterAt(sim.playerX, sim.playerY) ||
          !worldMapProvider.isWalkableAt(sim.playerX, sim.playerY));
      const boatStranded =
        !worldMapProvider.isWaterAt(sim.boatX, sim.boatY) ||
        worldMapProvider.isInlandWaterAt(sim.boatX, sim.boatY);

      if (!isFreshUnplayed && !playerOnBadTile && !boatStranded) {
        return;
      }

      const spawn = isFreshUnplayed
        ? worldMapProvider.pickRandomCoastalSpawn(current.worldSeed)
        : worldMapProvider.findNearestCoastalSpot(
            sim.isSailing ? sim.boatX : sim.playerX,
            sim.isSailing ? sim.boatY : sim.playerY,
            120
          );
      const sx = Math.floor(wrapWorldX(spawn.playerX) / WORLD_CONFIG.REGION_SIZE_METERS);
      const sy = Math.floor(clampWorldY(spawn.playerY) / WORLD_CONFIG.REGION_SIZE_METERS);
      const regionId = `island_${sx}_${sy}`;

      const nextPlayerX = sim.isSailing ? spawn.boatX : spawn.playerX;
      const nextPlayerY = sim.isSailing ? spawn.boatY : spawn.playerY;
      const nextPlayerAngle = sim.isSailing ? spawn.boatAngle : spawn.coastAngle;

      if (isFreshUnplayed || playerOnBadTile) {
        sim.playerX = nextPlayerX;
        sim.playerY = nextPlayerY;
        sim.playerAngle = nextPlayerAngle;
        sim.cameraX = nextPlayerX;
        sim.cameraY = nextPlayerY;
      }
      if (isFreshUnplayed || playerOnBadTile || boatStranded) {
        sim.boatX = spawn.boatX;
        sim.boatY = spawn.boatY;
        sim.boatAngle = spawn.boatAngle;
        sim.boatVx = 0;
        sim.boatVy = 0;
        sim.boatSpeedRatio = 0;
        if (sim.isSailing) {
          sim.cameraX = spawn.boatX;
          sim.cameraY = spawn.boatY;
        }
      }

      sim.allySoldiers.forEach((sol, idx) => {
        const a = (idx / Math.max(1, sim.allySoldiers.length)) * Math.PI * 2;
        const r = 1.6 + (idx % 3) * 0.9;
        const candX = wrapWorldX(spawn.playerX + Math.cos(a) * r);
        const candY = clampWorldY(spawn.playerY + Math.sin(a) * r);
        const ok =
          !worldMapProvider.isWaterAt(candX, candY) &&
          !worldMapProvider.isInlandWaterAt(candX, candY) &&
          worldMapProvider.isWalkableAt(candX, candY);
        sol.x = ok ? candX : spawn.playerX;
        sol.y = ok ? candY : spawn.playerY;
        sol.roamTarget = undefined;
      });

      sim.allyShips.forEach((sh, idx) => {
        const a = spawn.coastAngle + (idx % 2 === 0 ? 0.7 : -0.7);
        const d = 10 + Math.floor(idx / 2) * 3;
        sh.x = wrapWorldX(spawn.boatX + Math.cos(a) * d);
        sh.y = clampWorldY(spawn.boatY + Math.sin(a) * d);
        sh.patrolTarget = undefined;
      });

      setSave((prev) => {
        const nextDiscovered = isFreshUnplayed
          ? [regionId]
          : prev.discoveredIslandIds.includes(regionId)
          ? prev.discoveredIslandIds
          : [...prev.discoveredIslandIds, regionId];
        const next: SaveData = {
          ...prev,
          discoveredIslandIds: nextDiscovered,
          player: {
            ...prev.player,
            x: sim.playerX,
            y: sim.playerY,
            angle: sim.playerAngle,
            isSailing: sim.isSailing,
          },
          boat: {
            ...prev.boat,
            x: sim.boatX,
            y: sim.boatY,
            angle: sim.boatAngle,
          },
        };
        saveRef.current = next;
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [initialSave]);

  useEffect(() => {
    if (activeModal !== 'NONE' || phase !== 'PLAYING') {
      simRef.current.keys.clear();
      simRef.current.joystickVec = { x: 0, y: 0 };
    }
  }, [activeModal, phase]);

  useEffect(() => {
    let focusOutTimer: number | null = null;
    let focusInTimer: number | null = null;
    const checkViewport = () => {
      const vv = window.visualViewport;
      const vvTop = Math.round(vv?.offsetTop ?? 0);
      const vvLeft = Math.round(vv?.offsetLeft ?? 0);
      const rawVw = Math.round(vv?.width ?? window.innerWidth);
      const rawVh = Math.round(vv?.height ?? window.innerHeight);
      const layoutVh = Math.round(window.innerHeight);
      const activeEl = document.activeElement as HTMLElement | null;
      const isTextInputFocused = Boolean(
        activeEl &&
          (activeEl.tagName === 'INPUT' ||
            activeEl.tagName === 'TEXTAREA' ||
            activeEl.tagName === 'SELECT' ||
            activeEl.isContentEditable)
      );
      const prevLocked = preKeyboardViewportRef.current;
      const keyboardLikelyOpen =
        isTextInputFocused &&
        (rawVh < layoutVh - 110 || (prevLocked !== null && rawVh < prevLocked.vh - 110));

      setVisualViewportRect((prev) =>
        prev.top === vvTop &&
        prev.left === vvLeft &&
        prev.width === rawVw &&
        prev.height === rawVh &&
        prev.keyboardOpen === keyboardLikelyOpen
          ? prev
          : {
              top: vvTop,
              left: vvLeft,
              width: rawVw,
              height: rawVh,
              keyboardOpen: keyboardLikelyOpen,
            }
      );

      let vw = rawVw;
      let vh = rawVh;
      if (keyboardLikelyOpen && prevLocked) {
        vw = prevLocked.vw;
        vh = prevLocked.vh;
      } else if (!isTextInputFocused || !prevLocked || rawVh >= prevLocked.vh - 80) {
        preKeyboardViewportRef.current = { vw: rawVw, vh: rawVh };
      }

      const portrait = vh > vw;
      setViewport((prev) => (prev.vw === vw && prev.vh === vh ? prev : { vw, vh }));
      setIsPortrait(portrait);
    };
    const handleFocusIn = () => {
      if (focusInTimer !== null) window.clearTimeout(focusInTimer);
      checkViewport();
      focusInTimer = window.setTimeout(checkViewport, 180);
    };
    const handleFocusOut = () => {
      if (focusOutTimer !== null) window.clearTimeout(focusOutTimer);
      focusOutTimer = window.setTimeout(checkViewport, 90);
    };
    const orientation = typeof screen !== 'undefined' ? screen.orientation : undefined;
    checkViewport();
    window.addEventListener('resize', checkViewport);
    window.addEventListener('orientationchange', checkViewport);
    orientation?.addEventListener?.('change', checkViewport);
    window.addEventListener('focusin', handleFocusIn);
    window.addEventListener('focusout', handleFocusOut);
    window.visualViewport?.addEventListener('resize', checkViewport);
    window.visualViewport?.addEventListener('scroll', checkViewport);
    return () => {
      if (focusInTimer !== null) window.clearTimeout(focusInTimer);
      if (focusOutTimer !== null) window.clearTimeout(focusOutTimer);
      window.removeEventListener('resize', checkViewport);
      window.removeEventListener('orientationchange', checkViewport);
      orientation?.removeEventListener?.('change', checkViewport);
      window.removeEventListener('focusin', handleFocusIn);
      window.removeEventListener('focusout', handleFocusOut);
      window.visualViewport?.removeEventListener('resize', checkViewport);
      window.visualViewport?.removeEventListener('scroll', checkViewport);
    };
  }, []);

  useEffect(() => {
    if (!onlineActive) {
      lastReadChatIdRef.current = null;
      setUnreadChatCount(0);
      return;
    }
    const latestId = onlineChat[onlineChat.length - 1]?.id ?? null;
    if (chatOpen) {
      lastReadChatIdRef.current = latestId;
      setUnreadChatCount(0);
      return;
    }
    if (onlineChat.length === 0) {
      setUnreadChatCount(0);
      return;
    }
    const lastReadIdx = lastReadChatIdRef.current
      ? onlineChat.findIndex((m) => m.id === lastReadChatIdRef.current)
      : -1;
    const unseenSlice = lastReadIdx >= 0 ? onlineChat.slice(lastReadIdx + 1) : onlineChat;
    const incomingCount = unseenSlice.filter(
      (m) => m.senderId !== 'SYSTEM' && m.senderId !== identity.playerId
    ).length;
    setUnreadChatCount(incomingCount);
  }, [onlineActive, onlineChat, chatOpen, identity.playerId]);

  useEffect(() => {
    const coarseMql = window.matchMedia('(pointer: coarse)');
    const handleMediaChange = (e: MediaQueryListEvent) => {
      setIsCoarseDevice(e.matches);
    };
    const handlePointerDown = (e: PointerEvent) => {
      soundEngine.resumeOnGesture();
      void voiceManagerRef.current?.resumePlaybackOnGesture();
      if (e.pointerType === 'touch') {
        lastTouchAtRef.current = performance.now();
        setIsCoarseDevice(true);
      } else if (e.pointerType === 'mouse' && performance.now() - lastTouchAtRef.current > 450) {
        setIsCoarseDevice(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      soundEngine.resumeOnGesture();
      void voiceManagerRef.current?.resumePlaybackOnGesture();
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (
        e.isComposing ||
        [
          'ShiftLeft',
          'ShiftRight',
          'ControlLeft',
          'ControlRight',
          'AltLeft',
          'AltRight',
          'MetaLeft',
          'MetaRight',
          'CapsLock',
          'Tab',
          'Escape',
        ].includes(e.code)
      ) {
        return;
      }
      const kbValues = Object.values(settingsRef.current.keybindings);
      if (
        [
          'KeyW',
          'KeyA',
          'KeyS',
          'KeyD',
          'ArrowUp',
          'ArrowDown',
          'ArrowLeft',
          'ArrowRight',
          'Space',
          'Digit1',
          'Digit2',
        ].includes(e.code) ||
        kbValues.includes(e.code)
      ) {
        setIsCoarseDevice(false);
      }
    };

    coarseMql.addEventListener('change', handleMediaChange);
    window.addEventListener('pointerdown', handlePointerDown, { passive: true, capture: true });
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      coarseMql.removeEventListener('change', handleMediaChange);
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  useEffect(() => {
    isCoarseDeviceRef.current = isCoarseDevice;
  }, [isCoarseDevice]);

  useEffect(() => {
    const clearTransientInputs = () => {
      simRef.current.keys.clear();
      simRef.current.joystickVec = { x: 0, y: 0 };
    };
    const handleVisibilityOrPageShow = () => {
      if (document.visibilityState === 'visible') {
        clearRenderCaches();
        soundEngine.resumeOnGesture();
      } else {
        clearTransientInputs();
      }
    };
    const handlePageShow = () => {
      clearRenderCaches();
    };
    const handlePageHide = () => {
      clearTransientInputs();
      voiceManagerRef.current?.disable();
      onlineManagerRef.current?.disconnect();
    };
    const canvas = canvasRef.current;
    const handleContextLost = (e: Event) => {
      e.preventDefault();
      clearRenderCaches();
    };
    const handleContextRestored = () => {
      clearRenderCaches();
    };

    let dprMql: MediaQueryList | null = null;
    const handleDprChange = () => {
      clearRenderCaches();
      bindDprWatcher();
    };
    const bindDprWatcher = () => {
      dprMql?.removeEventListener('change', handleDprChange);
      if (typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number') {
        dprMql = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
        dprMql.addEventListener('change', handleDprChange);
      }
    };
    bindDprWatcher();

    document.addEventListener('visibilitychange', handleVisibilityOrPageShow);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('blur', clearTransientInputs);
    canvas?.addEventListener('contextlost', handleContextLost);
    canvas?.addEventListener('contextrestored', handleContextRestored);
    return () => {
      dprMql?.removeEventListener('change', handleDprChange);
      document.removeEventListener('visibilitychange', handleVisibilityOrPageShow);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('blur', clearTransientInputs);
      canvas?.removeEventListener('contextlost', handleContextLost);
      canvas?.removeEventListener('contextrestored', handleContextRestored);
    };
  }, []);

  const addFloatingText = useCallback(
    (x: number, y: number, text: string, color: string, priority = true) => {
      const budget = perfGovRef.current.getCurrentBudget();
      if (!priority && budget.skipDamageFloatingTexts) return;
      const list = simRef.current.floatingTexts;
      if (!priority && list.length >= budget.maxFloatingTexts) return;
      if (list.length >= budget.maxFloatingTexts + 10) {
        // Evict oldest text with swap-and-pop
        list[0] = list[list.length - 1];
        list.pop();
      }
      list.push({
        id: `${Date.now()}_${Math.random()}`,
        x,
        y,
        text,
        color,
        life: 1.35,
        maxLife: 1.35,
      });
    },
    []
  );

  const spawnParticles = useCallback(
    (
      x: number,
      y: number,
      count: number,
      color: string,
      type: Particle['type'],
      speed = 90,
      size = 3.5,
      arcZ = false
    ) => {
      const budget = perfGovRef.current.getCurrentBudget();
      const particles = simRef.current.particles;
      const currentLen = particles.length;
      if (currentLen >= budget.maxParticles) return;
      const actualCount =
        currentLen > budget.maxParticles * 0.65
          ? Math.max(1, Math.ceil(count / 3))
          : budget.tier === 'MASS_BATTLE'
          ? Math.max(2, Math.ceil(count / 2))
          : count;
      const allowed = Math.min(actualCount, budget.maxParticles - currentLen);
      const scale = simRef.current.activeCave ? 1 : U2M;
      for (let i = 0; i < allowed; i++) {
        const a = Math.random() * Math.PI * 2;
        const v = speed * scale * (0.4 + Math.random() * 0.8);
        particles.push({
          x,
          y,
          z: arcZ ? (2 + Math.random() * 4) * scale : 0,
          vx: Math.cos(a) * v,
          vy: Math.sin(a) * v,
          vz: arcZ ? (55 + Math.random() * 75) * scale : 0,
          size: size * (0.7 + Math.random() * 0.6),
          color,
          alpha: 1,
          life: 0.45 + Math.random() * 0.35,
          maxLife: 0.8,
          type,
        });
      }
    },
    []
  );

  const commitSave = useCallback((updater: (prev: SaveData) => SaveData, skipDiskFlush = false) => {
    setSave((prev) => {
      const next = updater(prev);
      if (next === prev) return prev;
      if (!onlineActiveRef.current) {
        next.worldTimeSec = simRef.current.worldTimeSec;
        next.playTimeSec = simRef.current.playTimeSec;
      }
      saveRef.current = next;
      if (!skipDiskFlush && !onlineActiveRef.current) {
        persistSaveData(next);
      }
      return next;
    });
  }, []);

  const getAvailableGold = useCallback(() => {
    const res = pendingGoldReserveRef.current;
    const reserved = res.amount > 0 && performance.now() - res.at < 300 ? res.amount : 0;
    return saveRef.current.gold - reserved;
  }, []);

  const reserveGoldSpend = useCallback((cost: number) => {
    const now = performance.now();
    const res = pendingGoldReserveRef.current;
    const prevAmt = res.amount > 0 && now - res.at < 300 ? res.amount : 0;
    pendingGoldReserveRef.current = { amount: prevAmt + Math.max(0, cost), at: now };
  }, []);

  const canSubmitOnlinePurchase = useCallback(() => {
    const now = performance.now();
    if (now < onlinePurchaseLockUntilRef.current) return false;
    onlinePurchaseLockUntilRef.current = now + 850;
    return true;
  }, []);

  const markTutorialStep = useCallback(
    (stepId: string) => {
      if (onlineActiveRef.current) return;
      const done = saveRef.current.tutorialCompleted ?? [];
      if (done.includes(stepId)) return;
      commitSave((prev) => ({
        ...prev,
        tutorialCompleted: [...(prev.tutorialCompleted ?? []), stepId],
      }));
    },
    [commitSave]
  );

  const profileToSaveData = useCallback(
    (
      prof: PlayerProfileLedger,
      worldSeed: number,
      openedTreasureIds: string[],
      dugCraters: DigCrater[]
    ): SaveData => {
      const weaponState = normalizeWeaponSlots(
        prof.weaponSlots,
        prof.unlockedWeapons,
        prof.equippedWeapon
      );
      return {
      version: 1,
      worldSeed,
      gold: prof.gold,
      totalGoldEarned: prof.totalGoldEarned,
      treasuresFoundCount: prof.treasuresFoundCount,
      enemiesSunkCount: prof.enemiesSunkCount,
      landEnemiesDefeated: prof.landEnemiesDefeated,
      boatHp: prof.boatHp,
      playerHp: prof.playerHp,
      equippedWeapon: weaponState.equippedWeapon,
      weaponSlots: weaponState.weaponSlots,
      unlockedWeapons: weaponState.unlockedWeapons,
      collectedPickupIds: prof.collectedPickupIds,
      bag: prof.bag,
      upgrades: {
        ...prof.upgrades,
        hullPlatingLevel: prof.upgrades.hullPlatingLevel ?? 1,
        crewSkillLevel: prof.upgrades.crewSkillLevel ?? 1,
        repairShellsLevel: prof.upgrades.repairShellsLevel ?? 1,
      },
      kingdom: {
        founded: prof.kingdomFounded,
        name: prof.kingdomName,
        bannerColor: prof.bannerColor,
        armyLevel: prof.armyLevel,
        conqueredIslandIds: prof.conqueredIslandIds,
        escortShipCount: prof.escortShipCount,
        soldiers: prof.soldiers,
        atWarWith: [],
        islandOwners: {},
      },
      openedTreasureIds,
      discoveredIslandIds: prof.discoveredIslandIds,
      dugCraters,
      claimedMilestoneIds: prof.claimedMilestoneIds ?? [],
      unlockedAchievementIds: prof.unlockedAchievementIds ?? [],
      collectedRelicIds: prof.collectedRelicIds ?? [],
      stormsSurvivedCount: prof.stormsSurvivedCount ?? 0,
      wood: prof.wood ?? 0,
      iron: prof.iron ?? 0,
      repairKits: prof.repairKits ?? 1,
      caughtFishCount: prof.caughtFishCount ?? 0,
      ownedPets: prof.ownedPets ?? [],
      activePet: prof.activePet ?? null,
      discoveredLogIds: prof.discoveredLogIds ?? [],
      soldiersLostCount: prof.soldiersLostCount ?? 0,
      shipsLostCount: prof.shipsLostCount ?? 0,
      openedCaveChestIds: prof.openedCaveChestIds ?? [],
      arenaWinsCount: prof.arenaWinsCount ?? 0,
      cavesExploredCount: prof.cavesExploredCount ?? 0,
      conquestHistory: saveRef.current?.conquestHistory ?? [],
      armyStance: saveRef.current?.armyStance ?? 'CHARGE',
      mapPin: saveRef.current?.mapPin ?? null,
      fortTurretIslandIds: [],
      harvestedNodeIds: [],
      player: prof.player,
      boat: prof.boat,
    };
    },
    []
  );

  const applySaveSnapshotToSim = useCallback((nextSave: SaveData, resetWorldEntities: boolean) => {
    resetGameStateFromSave(simRef.current, nextSave, resetWorldEntities);
    sentOnlineAchRef.current.clear();
    if (resetWorldEntities) {
      perfGovRef.current.reset();
      activeEmotesRef.current = [];
    }
  }, []);

  const ensureOnlineManager = useCallback((): OnlineSessionManager => {
    if (onlineManagerRef.current) return onlineManagerRef.current;

    const mgr = new OnlineSessionManager({
      onStatusChange: (status, errMsg) => {
        setOnlineStatus(status);
        setOnlineError(errMsg ?? null);
        setOnlineRole(mgr.getRole());
      },
      onLobbyUpdate: (roomInfo, players, slots) => {
        setOnlineRoomInfo(roomInfo);
        setOnlineLobbyPlayers(players);
        setOnlineStarterSlots(slots);
        worldManagerRef.current.setOnlineMode(true);
        worldManagerRef.current.setSeed(roomInfo.worldSeed);
        worldManagerRef.current.setStarterSlots(slots);
      },
      onWelcome: (msg) => {
        setOnlineRoomInfo(msg.roomInfo);
        setOnlineStarterSlots(msg.starterSlots);
        setOnlineIslandOwners(msg.islandOwners);
        setOnlineWarDeclarations(msg.warDeclarations ?? {});
        setOnlineLobbyPlayers(msg.players);
        setOnlineRole(mgr.getRole());

        clearRenderCaches();
        worldManagerRef.current.setOnlineMode(true);
        worldManagerRef.current.setSeed(msg.roomInfo.worldSeed);
        worldManagerRef.current.setLuckLevel(msg.yourProfile.upgrades.luckLevel);
        worldManagerRef.current.setStarterSlots(msg.starterSlots);

        const nextSave = profileToSaveData(
          msg.yourProfile,
          msg.roomInfo.worldSeed,
          msg.openedTreasureIds,
          msg.dugCraters
        );
        saveRef.current = nextSave;
        setSave(nextSave);
        applySaveSnapshotToSim(nextSave, true);

        const selfId = identityRef.current.playerId;
        remotePlayersRef.current.clear();
        const now = performance.now();
        for (const p of msg.players) {
          if (p.id === selfId) continue;
          remotePlayersRef.current.set(p.id, {
            ...p,
            targetX: p.x,
            targetY: p.y,
            targetAngle: p.angle,
            targetBoatX: p.boatX,
            targetBoatY: p.boatY,
            targetBoatAngle: p.boatAngle,
            lastSnapshotTime: now,
          });
        }

        if (msg.roomInfo.started) {
          onlineActiveRef.current = true;
          setOnlineActive(true);
          setShowOnlineLobby(false);
          setPhase('PLAYING');
          if (isCoarseDeviceRef.current) {
            void enterLandscapeGameMode();
          }
        }
      },
      onGameStarted: (roomInfo, slots) => {
        setOnlineRoomInfo(roomInfo);
        setOnlineStarterSlots(slots);
        worldManagerRef.current.setOnlineMode(true);
        worldManagerRef.current.setSeed(roomInfo.worldSeed);
        worldManagerRef.current.setStarterSlots(slots);
        onlineActiveRef.current = true;
        setOnlineActive(true);
        setShowOnlineLobby(false);
        setPhase('PLAYING');
        if (isCoarseDeviceRef.current) {
          void enterLandscapeGameMode();
        }
      },
      onStarterAdded: (slot) => {
        setOnlineStarterSlots((prev) =>
          prev.some((s) => s.playerId === slot.playerId)
            ? prev.map((s) => (s.playerId === slot.playerId ? slot : s))
            : [...prev, slot]
        );
        worldManagerRef.current.addStarterSlot(slot);
        if (slot.playerId !== identityRef.current.playerId) {
          const sim = simRef.current;
          addFloatingText(
            sim.isSailing ? sim.boatX : sim.playerX,
            (sim.isSailing ? sim.boatY : sim.playerY) - 42,
            `${slot.ownerName} Adaya Katıldı!`,
            slot.bannerColor
          );
        }
      },
      onProfileSync: (prof) => {
        onlinePurchaseLockUntilRef.current = 0;
        const sim = simRef.current;
        const prevSave = saveRef.current;
        const boatLevelUp = prof.upgrades.boatLevel > prevSave.upgrades.boatLevel;
        if (prof.boatHp < sim.boatHp || boatLevelUp) {
          sim.boatHp = prof.boatHp;
        }
        if (prof.playerHp < sim.playerHp) {
          sim.playerHp = prof.playerHp;
        }

        const syncedWeapons = normalizeWeaponSlots(
          prof.weaponSlots,
          prof.unlockedWeapons,
          prof.equippedWeapon
        );
        const nextSave: SaveData = {
          ...prevSave,
          gold: prof.gold,
          totalGoldEarned: prof.totalGoldEarned,
          treasuresFoundCount: prof.treasuresFoundCount,
          enemiesSunkCount: prof.enemiesSunkCount,
          landEnemiesDefeated: prof.landEnemiesDefeated,
          boatHp: Math.round(sim.boatHp),
          playerHp: Math.round(sim.playerHp),
          equippedWeapon: syncedWeapons.equippedWeapon,
          weaponSlots: syncedWeapons.weaponSlots,
          unlockedWeapons: syncedWeapons.unlockedWeapons,
          collectedPickupIds: Array.from(
            new Set([...prevSave.collectedPickupIds, ...prof.collectedPickupIds])
          ),
          bag: prof.bag,
          upgrades: {
            ...prof.upgrades,
            hullPlatingLevel: prof.upgrades.hullPlatingLevel ?? 1,
            crewSkillLevel: prof.upgrades.crewSkillLevel ?? 1,
            repairShellsLevel: prof.upgrades.repairShellsLevel ?? 1,
          },
          discoveredIslandIds: Array.from(
            new Set([...prevSave.discoveredIslandIds, ...prof.discoveredIslandIds])
          ),
          claimedMilestoneIds: prof.claimedMilestoneIds ?? prevSave.claimedMilestoneIds ?? [],
          unlockedAchievementIds:
            prof.unlockedAchievementIds ?? prevSave.unlockedAchievementIds ?? [],
          collectedRelicIds: prof.collectedRelicIds ?? prevSave.collectedRelicIds ?? [],
          stormsSurvivedCount: prof.stormsSurvivedCount ?? prevSave.stormsSurvivedCount ?? 0,
          wood: prof.wood ?? prevSave.wood ?? 0,
          iron: prof.iron ?? prevSave.iron ?? 0,
          repairKits: prof.repairKits ?? prevSave.repairKits ?? 1,
          caughtFishCount: prof.caughtFishCount ?? prevSave.caughtFishCount ?? 0,
          ownedPets: prof.ownedPets ?? prevSave.ownedPets ?? [],
          activePet: prof.activePet !== undefined ? prof.activePet : prevSave.activePet ?? null,
          discoveredLogIds: prof.discoveredLogIds ?? prevSave.discoveredLogIds ?? [],
          soldiersLostCount: prof.soldiersLostCount ?? prevSave.soldiersLostCount ?? 0,
          shipsLostCount: prof.shipsLostCount ?? prevSave.shipsLostCount ?? 0,
          openedCaveChestIds:
            prof.openedCaveChestIds ?? prevSave.openedCaveChestIds ?? [],
          arenaWinsCount: prof.arenaWinsCount ?? prevSave.arenaWinsCount ?? 0,
          cavesExploredCount:
            prof.cavesExploredCount ?? prevSave.cavesExploredCount ?? 0,
          kingdom: {
            ...prevSave.kingdom,
            founded: prof.kingdomFounded,
            name: prof.kingdomName,
            bannerColor: prof.bannerColor,
            armyLevel: prof.armyLevel,
            conqueredIslandIds: prof.conqueredIslandIds,
            escortShipCount: prof.escortShipCount,
            soldiers: prof.soldiers,
          },
        };

        if (sim.allyShips.length !== prof.escortShipCount) {
          const diff = prof.escortShipCount - sim.allyShips.length;
          if (diff > 0) {
            for (let i = 0; i < diff; i++) {
              const slot = sim.allyShips.length;
              const formA = sim.boatAngle + (slot % 2 === 0 ? 2.1 : -2.1) + i * 0.25;
              const ringDist = (95 + Math.floor(slot / 2) * 32) * U2M;
              sim.allyShips.push({
                id: `oally_${Date.now()}_${slot}_${i}`,
                name: `Korvet ${slot + 1}`,
                x: wrapWorldX(sim.boatX + Math.cos(formA) * (160 * U2M + ringDist)),
                y: clampWorldY(sim.boatY + Math.sin(formA) * (160 * U2M + ringDist)),
                angle: Math.random() * Math.PI * 2,
                hp: ESCORT_SHIP_STATS.maxHp,
                maxHp: ESCORT_SHIP_STATS.maxHp,
                lastFireTime: 0,
                hitFlashTime: -1000,
                slotIndex: slot,
                nextDecisionTime: 0,
                cruiseSpeedMult: 0.86 + Math.random() * 0.28,
                orbitSign: slot % 2 === 0 ? 1 : -1,
              });
            }
          } else {
            sim.allyShips = sim.allyShips.slice(0, prof.escortShipCount);
          }
        }

        const nowMs = performance.now();
        const existingMap = new Map<string, AllySoldier>(sim.allySoldiers.map((s) => [s.id, s]));
        let needsRebuild = sim.allySoldiers.length !== prof.soldiers.length;
        if (!needsRebuild) {
          for (let i = 0; i < prof.soldiers.length; i++) {
            const rs = prof.soldiers[i];
            const sol = sim.allySoldiers[i];
            if (!sol || sol.id !== rs.id) {
              needsRebuild = true;
              break;
            }
            if (rs.hp < sol.hp) sol.hitFlashTime = nowMs;
            sol.hp = rs.hp;
            sol.maxHp = rs.maxHp;
          }
        }
        if (needsRebuild) {
          const baseX = sim.isSailing ? sim.boatX : sim.playerX;
          const baseY = sim.isSailing ? sim.boatY : sim.playerY;
          sim.allySoldiers = prof.soldiers.map((rs, idx) => {
            const ex = existingMap.get(rs.id);
            if (ex) {
              return {
                ...ex,
                hp: rs.hp,
                maxHp: rs.maxHp,
                hitFlashTime: rs.hp < ex.hp ? nowMs : ex.hitFlashTime,
              };
            }
            const a = (idx / Math.max(1, prof.soldiers.length)) * Math.PI * 2;
            const r = (24 + Math.random() * 34) * U2M;
            return {
              ...rs,
              x: wrapWorldX(baseX + Math.cos(a) * r),
              y: clampWorldY(baseY + Math.sin(a) * r),
              angle: sim.playerAngle,
              lastAttackTime: 0,
              hitFlashTime: -1000,
              walkPhase: idx * 0.6,
              attackSwingTime: 0,
            };
          });
        }

        saveRef.current = nextSave;
        setSave(nextSave);
      },
      onSnapshot: (players, projectiles) => {
        const now = performance.now();
        const selfId = identityRef.current.playerId;
        if (
          now - lastRosterUiSyncRef.current >= 950 ||
          modalRef.current === 'MAP' ||
          modalRef.current === 'KINGDOM'
        ) {
          lastRosterUiSyncRef.current = now;
          setOnlineLobbyPlayers((prev) => {
            const selfPose = prev.find((p) => p.id === selfId);
            const merged = [...players];
            if (selfPose) merged.unshift(selfPose);
            return merged;
          });
        }

        const seenIds = new Set<string>();
        for (const p of players) {
          if (p.id === selfId) continue;
          seenIds.add(p.id);
          const existing = remotePlayersRef.current.get(p.id);
          if (existing) {
            existing.name = p.name;
            existing.bannerColor = p.bannerColor;
            existing.kingdomFounded = p.kingdomFounded;
            existing.kingdomName = p.kingdomName;
            existing.targetX = p.x;
            existing.targetY = p.y;
            existing.targetAngle = p.angle;
            existing.targetBoatX = p.boatX;
            existing.targetBoatY = p.boatY;
            existing.targetBoatAngle = p.boatAngle;
            existing.isSailing = p.isSailing;
            existing.boatLevel = p.boatLevel;
            existing.boatHp = p.boatHp;
            existing.maxBoatHp = p.maxBoatHp;
            existing.playerHp = p.playerHp;
            existing.equippedWeapon = p.equippedWeapon;
            existing.speedRatio = p.speedRatio;
            existing.walkPhase = p.walkPhase;
            existing.digAnimProgress = p.digAnimProgress;
            existing.attackAnimProgress = p.attackAnimProgress;
            existing.hitFlash = p.hitFlash;
            existing.connected = p.connected;
            existing.isHost = p.isHost;
            existing.starterSlotIndex = p.starterSlotIndex;
            existing.conqueredCount = p.conqueredCount;
            existing.inCaveId = p.inCaveId ?? null;
            if (p.inCaveId && typeof p.caveX === 'number' && typeof p.caveY === 'number') {
              remoteCaveTargetsRef.current.set(p.id, {
                x: p.caveX,
                y: p.caveY,
                angle: p.caveAngle ?? 0,
              });
              if (typeof existing.caveX !== 'number' || typeof existing.caveY !== 'number') {
                existing.caveX = p.caveX;
                existing.caveY = p.caveY;
                existing.caveAngle = p.caveAngle ?? 0;
              }
            } else {
              remoteCaveTargetsRef.current.delete(p.id);
              existing.caveX = undefined;
              existing.caveY = undefined;
              existing.caveAngle = undefined;
            }
            existing.lastSnapshotTime = now;

            if (p.soldiers) {
              const prevMap = new Map<string, RemoteSoldierSnapshot>(
                (existing.soldiers ?? []).map((s) => [s.id, s])
              );
              const tMap = existing.soldierTargets ?? new Map<string, RemoteSoldierSnapshot>();
              tMap.clear();
              const nextSoldiers: RemoteSoldierSnapshot[] = [];
              for (const rs of p.soldiers) {
                tMap.set(rs.id, rs);
                const prevS = prevMap.get(rs.id);
                nextSoldiers.push(
                  prevS
                    ? {
                        ...rs,
                        x: prevS.x,
                        y: prevS.y,
                        angle: prevS.angle,
                      }
                    : { ...rs }
                );
              }
              existing.soldiers = nextSoldiers;
              existing.soldierTargets = tMap;
            } else {
              existing.soldiers = undefined;
              existing.soldierTargets?.clear();
            }

            if (p.ships) {
              const prevShipMap = new Map<string, RemoteEscortShipSnapshot>(
                (existing.ships ?? []).map((sh) => [sh.id, sh])
              );
              const shMap = existing.shipTargets ?? new Map<string, RemoteEscortShipSnapshot>();
              shMap.clear();
              const nextShips: RemoteEscortShipSnapshot[] = [];
              for (const sh of p.ships) {
                shMap.set(sh.id, sh);
                const prevSh = prevShipMap.get(sh.id);
                nextShips.push(
                  prevSh
                    ? {
                        ...sh,
                        x: prevSh.x,
                        y: prevSh.y,
                        angle: prevSh.angle,
                      }
                    : { ...sh }
                );
              }
              existing.ships = nextShips;
              existing.shipTargets = shMap;
            } else {
              existing.ships = undefined;
              existing.shipTargets?.clear();
            }
          } else {
            const soldierTargets = new Map<string, RemoteSoldierSnapshot>();
            p.soldiers?.forEach((s) => soldierTargets.set(s.id, s));
            const shipTargets = new Map<string, RemoteEscortShipSnapshot>();
            p.ships?.forEach((sh) => shipTargets.set(sh.id, sh));
            if (p.inCaveId && typeof p.caveX === 'number' && typeof p.caveY === 'number') {
              remoteCaveTargetsRef.current.set(p.id, {
                x: p.caveX,
                y: p.caveY,
                angle: p.caveAngle ?? 0,
              });
            }
            remotePlayersRef.current.set(p.id, {
              ...p,
              targetX: p.x,
              targetY: p.y,
              targetAngle: p.angle,
              targetBoatX: p.boatX,
              targetBoatY: p.boatY,
              targetBoatAngle: p.boatAngle,
              lastSnapshotTime: now,
              soldiers: p.soldiers?.map((s) => ({ ...s })),
              ships: p.ships?.map((sh) => ({ ...sh })),
              soldierTargets,
              shipTargets,
            });
          }
        }
        for (const id of remotePlayersRef.current.keys()) {
          if (!seenIds.has(id)) {
            remotePlayersRef.current.delete(id);
            remoteCaveTargetsRef.current.delete(id);
          }
        }

        onlineProjectilesRef.current = projectiles.map((pr) => ({ ...pr }));
      },
      onWorldEvent: (evt: OnlineWorldEvent) => {
        const sim = simRef.current;
        const payload = evt.payload;
        if (evt.type === 'crater:dug') {
          const crater = payload.crater as DigCrater | undefined;
          if (crater) {
            setSave((prev) => {
              const exists = prev.dugCraters.some((c) => c.id === crater.id);
              const nextCraters = exists
                ? prev.dugCraters.map((c) => (c.id === crater.id ? crater : c))
                : [...prev.dugCraters.slice(-380), crater];
              const next = { ...prev, dugCraters: nextCraters };
              saveRef.current = next;
              return next;
            });
          }
        } else if (evt.type === 'treasure:opened') {
          const tid = String(payload.treasureId || '');
          const finderId = String(payload.finderId || '');
          const finderName = String(payload.finderName || 'Bir kaptan');
          const tx = Number(payload.x || 0);
          const ty = Number(payload.y || 0);
          if (tid) {
            setSave((prev) => {
              if (prev.openedTreasureIds.includes(tid)) return prev;
              const next = { ...prev, openedTreasureIds: [...prev.openedTreasureIds, tid] };
              saveRef.current = next;
              return next;
            });
          }
          if (finderId && finderId !== identityRef.current.playerId) {
            addFloatingText(tx, ty - 26 * U2M, `${finderName} Hazine Buldu!`, '#FDE047');
          }
        } else if (evt.type === 'island:claimed') {
          const islandId = String(payload.islandId || '');
          const ownerId = String(payload.ownerId || '');
          const ownerName = String(payload.ownerName || '');
          const color = String(payload.bannerColor || '#10B981');
          if (islandId && ownerId) {
            setOnlineIslandOwners((prev) => ({ ...prev, [islandId]: ownerId }));
            const isl = worldManagerRef.current.getIslandById(islandId);
            if (isl && ownerId !== identityRef.current.playerId) {
              const fx = sim.isSailing ? sim.boatX : sim.playerX;
              const fy = (sim.isSailing ? sim.boatY : sim.playerY) - 44 * U2M;
              addFloatingText(
                fx,
                fy,
                `${ownerName}, ${isl.name} Bölgesini Aldı!`,
                color
              );
            }
          }
        } else if (evt.type === 'player:hit') {
          const targetId = String(payload.targetId || '');
          const dmg = Number(payload.damage || 0);
          const isNaval = Boolean(payload.isNaval);
          const hx = Number(payload.x || 0);
          const hy = Number(payload.y || 0);
          const now = performance.now();
          soundEngine.playCannonHit();
          spawnParticles(hx, hy, 9, isNaval ? '#B45309' : '#FCA5A5', isNaval ? 'SPLINTER' : 'SPARK', 100, 3.2, true);
          if (targetId === identityRef.current.playerId) {
            sim.screenShake = Math.max(sim.screenShake, isNaval ? 4.5 : 3.0);
            if (isNaval) {
              sim.boatHitFlashUntil = now + 180;
              sim.boatHp = Math.max(0, Number(payload.hpLeft ?? sim.boatHp - dmg));
              addFloatingText(sim.boatX, sim.boatY - 26 * U2M, `-${dmg} Gövde`, '#F87171');
            } else {
              sim.playerHitFlashUntil = now + 180;
              sim.playerHp = Math.max(0, Number(payload.hpLeft ?? sim.playerHp - dmg));
              addFloatingText(sim.playerX, sim.playerY - 22 * U2M, `-${dmg}`, '#F87171');
            }
          }
        } else if (evt.type === 'player:respawn') {
          const pid = String(payload.playerId || '');
          if (pid === identityRef.current.playerId) {
            const rx = Number(payload.x || 0);
            const ry = Number(payload.y || 0);
            const rbx = Number(payload.boatX || rx);
            const rby = Number(payload.boatY || ry);
            const isSailing = Boolean(payload.isSailing);
            const fromCave = Boolean(payload.fromCave);
            if (fromCave || sim.activeCave) {
              sim.activeCave = null;
              sim.landProjectiles = [];
              onlineCaveProjectilesRef.current = [];
            }
            sim.playerX = rx;
            sim.playerY = ry;
            sim.boatX = rbx;
            sim.boatY = rby;
            sim.cameraX = isSailing ? rbx : rx;
            sim.cameraY = isSailing ? rby : ry;
            sim.boatVx = 0;
            sim.boatVy = 0;
            sim.isSailing = isSailing;
            sim.playerHp = fromCave ? 70 : 100;
            sim.boatHp = Math.round(getMaxBoatHp(saveRef.current.upgrades.boatLevel) * 0.75);
            addFloatingText(
              rx,
              ry - 30 * U2M,
              fromCave ? 'Mağaradan Yaralı Çekildin!' : 'Başlangıç Kıyısına Çekildin!',
              fromCave ? '#F87171' : '#FBBF24'
            );
          }
        } else if (evt.type === 'war:status') {
          const fromId = String(payload.fromId || '');
          const fromName = String(payload.fromName || 'Bir kaptan');
          const targetId = String(payload.targetId || '');
          const targetName = String(payload.targetName || 'Bir kaptan');
          const mutual = Boolean(payload.mutual);
          const cancelled = Boolean(payload.cancelled);
          const selfId = identityRef.current.playerId;
          const fx = sim.isSailing ? sim.boatX : sim.playerX;
          const fy = (sim.isSailing ? sim.boatY : sim.playerY) - 36 * U2M;
          if (!cancelled) {
            if (mutual) {
              soundEngine.playWarHorn();
              addFloatingText(fx, fy, `⚔ ${fromName} & ${targetName} Savaşta!`, '#FCA5A5');
            } else if (targetId === selfId) {
              soundEngine.playWarHorn();
              addFloatingText(
                fx,
                fy,
                `${fromName} sana savaş açtı! Devlet menüsünden karşılık ver.`,
                '#FBBF24'
              );
            } else if (fromId === selfId) {
              addFloatingText(fx, fy, `${targetName}'e savaş ilanı gönderildi`, '#FDE68A');
            }
          }
        } else if (evt.type === 'army:hit') {
          const hx = Number(payload.x || 0);
          const hy = Number(payload.y || 0);
          const dmg = Number(payload.damage || 0);
          const isShip = String(payload.unitKind || '') === 'SHIP';
          const killed = Boolean(payload.killed);
          if (
            worldDistance(hx, hy, sim.isSailing ? sim.boatX : sim.playerX, sim.isSailing ? sim.boatY : sim.playerY) <
            950 * U2M
          ) {
            spawnParticles(
              hx,
              hy,
              killed ? 8 : 4,
              isShip ? '#B45309' : '#FCA5A5',
              isShip ? 'SPLINTER' : 'SPARK',
              85,
              2.6,
              true
            );
            if (dmg > 0) {
              addFloatingText(hx, hy - 18 * U2M, `-${dmg}`, killed ? '#EF4444' : '#FCA5A5', false);
            }
          }
        } else if (evt.type === 'player:emote') {
          const targetId = String(payload.playerId || '');
          const emote = String(payload.emote || '');
          if (targetId && emote) {
            const nowMs = performance.now();
            activeEmotesRef.current = [
              ...activeEmotesRef.current.filter((e) => e.targetId !== targetId && e.expiresAt > nowMs),
              { targetId, emote, startedAt: nowMs, expiresAt: nowMs + 3200 },
            ];
            soundEngine.playBoatBoard(true);
          }
        } else if (evt.type === 'arena:win') {
          const winnerId = String(payload.winnerId || '');
          const winnerName = String(payload.winnerName || 'Bir kaptan');
          const rewardGold = Number(payload.rewardGold || 80);
          soundEngine.playArenaBell();
          const fx = sim.isSailing ? sim.boatX : sim.playerX;
          const fy = (sim.isSailing ? sim.boatY : sim.playerY) - 42 * U2M;
          if (winnerId === identityRef.current.playerId) {
            spawnParticles(fx, fy + 24 * U2M, 24, '#F97316', 'GOLD', 140, 4.0, true);
            addFloatingText(
              fx,
              fy,
              `Arena Zaferi! +${rewardGold} Altın`,
              '#FBBF24'
            );
          } else {
            addFloatingText(
              fx,
              fy,
              `⚔ ${winnerName} Arena Düellosunu Kazandı!`,
              '#FDBA74'
            );
          }
        }
      },
      onWarSync: (decl) => {
        setOnlineWarDeclarations(decl);
      },
      onChat: (msg) => {
        setOnlineChat((prev) => [...prev.slice(-24), msg]);
      },
      onPingUpdate: (rtt) => {
        setOnlinePing(rtt);
      },
      onVoicePeers: (peers) => {
        voicePeersRef.current = peers;
        setVoicePeersCount(peers.length);
        voiceManagerRef.current?.updateKnownPeers(peers);
      },
      onCaveSnapshot: (snap: OnlineCaveSnapshot) => {
        const active = simRef.current.activeCave;
        if (!active || active.cave.caveId !== snap.caveId) return;
        const cave = active.cave;
        const nowMs = performance.now();

        const prevById = new Map(cave.enemies.map((e) => [e.id, e]));
        const snapIds = new Set(snap.enemies.map((e: OnlineCaveEnemySnapshot) => e.id));
        const nextEnemies = [];

        for (const prevE of cave.enemies) {
          if (!snapIds.has(prevE.id)) {
            spawnParticles(
              prevE.x,
              prevE.y,
              prevE.isBoss ? 22 : 10,
              '#FBBF24',
              'GOLD',
              120,
              3.6,
              true
            );
            addFloatingText(
              prevE.x,
              prevE.y - 32,
              prevE.isBoss ? `${prevE.name} Yenildi! +${prevE.goldBounty}G` : `+${prevE.goldBounty}G`,
              prevE.isBoss ? '#C084FC' : '#FDE047'
            );
          }
        }

        for (const es of snap.enemies) {
          const ex = prevById.get(es.id);
          if (!ex) continue;
          if (es.hp < ex.hp) {
            const dmg = ex.hp - es.hp;
            soundEngine.playCannonHit();
            spawnParticles(ex.x, ex.y, 6, '#E879F9', 'SPARK', 80, 2.8, true);
            addFloatingText(ex.x, ex.y - 20, `-${dmg}`, '#FDE047');
          }
          ex.x = es.x;
          ex.y = es.y;
          ex.angle = es.angle;
          ex.hp = es.hp;
          ex.maxHp = es.maxHp;
          ex.walkPhase = es.walkPhase;
          ex.hitFlashTime = es.hitFlash ? nowMs : -1000;
          nextEnemies.push(ex);
        }
        cave.enemies = nextEnemies;

        for (const ch of cave.chests) {
          if (!ch.opened && snap.openedChestIds.includes(ch.id)) {
            ch.opened = true;
            soundEngine.playChestOpen();
            spawnParticles(ch.x, ch.y, 16, '#FBBF24', 'GOLD', 120, 3.4, true);
          }
        }
        if (cave.weaponAltar && snap.altarClaimed && !cave.weaponAltar.claimed) {
          cave.weaponAltar.claimed = true;
          soundEngine.playWeaponPickup();
        }
        active.bossDefeated = snap.bossDefeated;
        onlineCaveProjectilesRef.current = snap.projectiles.map((pr) => ({ ...pr }));
      },
    });

    onlineManagerRef.current = mgr;
    return mgr;
  }, [addFloatingText, applySaveSnapshotToSim, profileToSaveData, spawnParticles]);

  const ensureVoiceManager = useCallback((): VoiceChatManager => {
    if (!voiceManagerRef.current) {
      voiceManagerRef.current = new VoiceChatManager((snap) => {
        voiceActiveSpeakersRef.current = new Set(snap.activeSpeakerIds);
        setVoiceState(snap);
      });
    }
    return voiceManagerRef.current;
  }, []);

  const handleToggleVoiceJoin = useCallback(async () => {
    const vm = ensureVoiceManager();
    if (vm.getSnapshot().enabled) {
      vm.disable();
      return;
    }
    const peer = onlineManagerRef.current?.getPeer();
    if (!peer) return;
    await vm.enable(peer, identityRef.current.playerId, voicePeersRef.current);
  }, [ensureVoiceManager]);

  const handleToggleVoiceMute = useCallback(() => {
    voiceManagerRef.current?.toggleMute();
  }, []);

  const handleToggleVoiceMode = useCallback(() => {
    const vm = ensureVoiceManager();
    const nextMode = vm.getSnapshot().mode === 'PROXIMITY' ? 'ROOM' : 'PROXIMITY';
    vm.setMode(nextMode);
  }, [ensureVoiceManager]);

  useEffect(() => {
    return () => {
      voiceManagerRef.current?.disable();
      onlineManagerRef.current?.disconnect();
    };
  }, []);

  const handleLeaveToMenu = useCallback(() => {
    voiceManagerRef.current?.disable();
    voicePeersRef.current = [];
    voiceActiveSpeakersRef.current = new Set();
    setVoicePeersCount(0);
    if (onlineActiveRef.current) {
      onlineManagerRef.current?.disconnect();
      onlineActiveRef.current = false;
      setOnlineActive(false);
      setOnlineRoomInfo(null);
      setOnlineLobbyPlayers([]);
      setOnlineStarterSlots([]);
      setOnlineIslandOwners({});
      setOnlineWarDeclarations({});
      onlineAtWarSetRef.current.clear();
      setOnlinePing(null);
      remotePlayersRef.current.clear();
      remoteCaveTargetsRef.current.clear();
      onlineProjectilesRef.current = [];
      onlineCaveProjectilesRef.current = [];
      clearRenderCaches();
      worldManagerRef.current.setOnlineMode(false);

      const offlineSave = loadSaveData() ?? createInitialSave();
      worldManagerRef.current.setSeed(offlineSave.worldSeed);
      worldManagerRef.current.setLuckLevel(offlineSave.upgrades.luckLevel);
      saveRef.current = offlineSave;
      setSave(offlineSave);
      applySaveSnapshotToSim(offlineSave, true);
    }
    setActiveModal('NONE');
    setShowOnlineLobby(false);
    setPhase('TITLE_MENU');
  }, [applySaveSnapshotToSim]);

  const ensureWarWithFaction = useCallback(
    (factionId: FactionId) => {
      if (factionId === 'NEUTRAL' || factionId === 'PLAYER') return;
      if (saveRef.current.kingdom.atWarWith.includes(factionId)) return;
      soundEngine.playWarHorn();
      addFloatingText(
        simRef.current.isSailing ? simRef.current.boatX : simRef.current.playerX,
        (simRef.current.isSailing ? simRef.current.boatY : simRef.current.playerY) - 34 * U2M,
        `${ENEMY_FACTIONS[factionId].shortName} ile Savaş Başladı!`,
        '#FCA5A5'
      );
      commitSave((prev) => ({
        ...prev,
        kingdom: {
          ...prev.kingdom,
          atWarWith: prev.kingdom.atWarWith.includes(factionId)
            ? prev.kingdom.atWarWith
            : [...prev.kingdom.atWarWith, factionId],
        },
      }));
    },
    [addFloatingText, commitSave]
  );

  const findStandingIsland = useCallback((x: number, y: number): Island | null => {
    if (worldMapProvider.isWaterAt(x, y)) return null;
    const wx = wrapWorldX(x);
    const wy = clampWorldY(y);
    const nearby = worldManagerRef.current.getVisibleIslands(wx, wy, 1);
    for (const isl of nearby) {
      if (isPointOnIsland(isl, wx, wy, 0)) {
        return isl;
      }
    }
    let best: Island | null = null;
    let bestD = Infinity;
    for (const isl of nearby) {
      const d = worldDistance(wx, wy, isl.centerX, isl.centerY);
      if (d < bestD) {
        bestD = d;
        best = isl;
      }
    }
    return best;
  }, []);

  const findBestDisembarkSpot = useCallback(
    (
      boatX: number,
      boatY: number,
      maxCoastGapM: number,
      candidateIslands?: Island[]
    ): { island: Island; landX: number; landY: number; coastAngle: number } | null => {
      const searchMaxM = Math.max(maxCoastGapM, 14);
      const nearby = candidateIslands ?? worldManagerRef.current.getVisibleIslands(boatX, boatY, 1);
      if (nearby.length === 0) return null;

      let hasReachableIsland = false;
      for (let i = 0; i < nearby.length; i++) {
        const isl = nearby[i];
        if (worldDistance(boatX, boatY, isl.centerX, isl.centerY) <= searchMaxM + isl.maxRadius) {
          hasReachableIsland = true;
          break;
        }
      }
      if (!hasReachableIsland) return null;

      const devT0 = import.meta.env.DEV ? performance.now() : 0;
      const recordDevScanTime = () => {
        if (!import.meta.env.DEV) return;
        const nowMs = performance.now();
        const scanMs = nowMs - devT0;
        if (
          scanMs > devDisembarkWorstMsRef.current ||
          nowMs - devDisembarkLastLogAtRef.current >= 3000
        ) {
          if (scanMs > devDisembarkWorstMsRef.current) {
            devDisembarkWorstMsRef.current = scanMs;
          }
          devDisembarkLastLogAtRef.current = nowMs;
          console.debug(
            `[DEV] findBestDisembarkSpot: ${scanMs.toFixed(3)} ms (worst: ${devDisembarkWorstMsRef.current.toFixed(3)} ms)`
          );
        }
      };

      const numDirections = 32;
      const radii: number[] = [];
      for (let r = 2; r <= searchMaxM; r += 1) {
        radii.push(r);
      }
      if (radii.length === 0 || radii[radii.length - 1] < searchMaxM - 0.05) {
        radii.push(searchMaxM);
      }

      for (const r of radii) {
        let best: {
          island: Island;
          landX: number;
          landY: number;
          coastAngle: number;
          distM: number;
        } | null = null;

        for (let d = 0; d < numDirections; d++) {
          const ang = (d / numDirections) * Math.PI * 2;
          const cosA = Math.cos(ang);
          const sinA = Math.sin(ang);
          const tx = wrapWorldX(boatX + cosA * r);
          const ty = clampWorldY(boatY + sinA * r);
          if (
            !worldMapProvider.isWaterAt(tx, ty) &&
            !worldMapProvider.isInlandWaterAt(tx, ty) &&
            worldMapProvider.isWalkableAt(tx, ty)
          ) {
            const isl =
              nearby.find((cand) => isPointOnIsland(cand, tx, ty, 0)) ??
              nearby[0] ??
              null;
            if (!isl) continue;

            const stepInX = wrapWorldX(boatX + cosA * (r + 2));
            const stepInY = clampWorldY(boatY + sinA * (r + 2));
            const safeStepIn =
              !worldMapProvider.isWaterAt(stepInX, stepInY) &&
              !worldMapProvider.isInlandWaterAt(stepInX, stepInY) &&
              worldMapProvider.isWalkableAt(stepInX, stepInY);
            const landX = safeStepIn ? stepInX : tx;
            const landY = safeStepIn ? stepInY : ty;
            const distM = worldDistance(boatX, boatY, landX, landY);
            if (!best || distM < best.distM) {
              best = {
                island: isl,
                landX,
                landY,
                coastAngle: ang,
                distM,
              };
            }
          }
        }

        if (best) {
          recordDevScanTime();
          return {
            island: best.island,
            landX: best.landX,
            landY: best.landY,
            coastAngle: best.coastAngle,
          };
        }
      }
      recordDevScanTime();
      return null;
    },
    []
  );

  const findNearestShoreIsland = useCallback(
    (x: number, y: number, maxCoastGap: number): Island | null => {
      return findBestDisembarkSpot(x, y, maxCoastGap)?.island ?? null;
    },
    [findBestDisembarkSpot]
  );

  const handleFastTravel = useCallback(
    (harbor: CoastalHarbor) => {
      if (phaseRef.current !== 'PLAYING') return;
      const sim = simRef.current;
      if (sim.activeCave) {
        sim.activeCave = null;
      }

      let destX = harbor.x;
      let destY = harbor.y;
      let spot: ReturnType<typeof worldMapProvider.findNearestCoastalSpot>;

      if (harbor.isHighlandOutpost) {
        spot = worldMapProvider.findNearestCoastalSpot(harbor.x, harbor.y, 160);
        const candidates: Array<{ x: number; y: number }> = [
          {
            x: wrapWorldX(harbor.x - Math.cos(harbor.dockAngle) * 2.6),
            y: clampWorldY(harbor.y - Math.sin(harbor.dockAngle) * 2.6),
          },
          { x: harbor.x, y: harbor.y },
        ];
        for (const r of [4, 8, 16, 28, 45]) {
          for (let k = 0; k < 8; k++) {
            const a = (k / 8) * Math.PI * 2;
            candidates.push({
              x: wrapWorldX(harbor.x + Math.cos(a) * r),
              y: clampWorldY(harbor.y + Math.sin(a) * r),
            });
          }
        }
        const safePt = candidates.find(
          (c) =>
            !worldMapProvider.isWaterAt(c.x, c.y) &&
            !worldMapProvider.isInlandWaterAt(c.x, c.y) &&
            worldMapProvider.isWalkableAt(c.x, c.y)
        );
        if (safePt) {
          destX = safePt.x;
          destY = safePt.y;
        }
        sim.isSailing = false;
        sim.playerAngle = harbor.dockAngle;
      } else {
        spot = worldMapProvider.findNearestCoastalSpot(harbor.x, harbor.y, 120);
        destX = sim.isSailing ? spot.boatX : spot.playerX;
        destY = sim.isSailing ? spot.boatY : spot.playerY;
        sim.playerAngle = sim.isSailing ? spot.boatAngle : spot.coastAngle;
      }

      sim.boatX = spot.boatX;
      sim.boatY = spot.boatY;
      sim.boatAngle = spot.boatAngle;
      sim.boatVx = 0;
      sim.boatVy = 0;
      sim.boatSpeedRatio = 0;
      sim.playerX = destX;
      sim.playerY = destY;
      sim.cameraX = destX;
      sim.cameraY = destY;
      sim.enemies = [];
      sim.cannonballs = [];
      sim.landProjectiles = [];
      sim.fishing.active = false;
      sim.fishing.bite = false;

      const allyBaseX = harbor.isHighlandOutpost ? destX : spot.playerX;
      const allyBaseY = harbor.isHighlandOutpost ? destY : spot.playerY;
      sim.allySoldiers.forEach((sol, idx) => {
        const a = (idx / Math.max(1, sim.allySoldiers.length)) * Math.PI * 2;
        const r = 1.6 + (idx % 3) * 0.9;
        const candX = wrapWorldX(allyBaseX + Math.cos(a) * r);
        const candY = clampWorldY(allyBaseY + Math.sin(a) * r);
        const ok =
          !worldMapProvider.isWaterAt(candX, candY) &&
          !worldMapProvider.isInlandWaterAt(candX, candY) &&
          worldMapProvider.isWalkableAt(candX, candY);
        sol.x = ok ? candX : allyBaseX;
        sol.y = ok ? candY : allyBaseY;
        sol.roamTarget = undefined;
        sol.roamWaitUntil = 0;
      });

      sim.allyShips.forEach((sh, idx) => {
        const a = spot.coastAngle + (idx % 2 === 0 ? 0.8 : -0.8) + idx * 0.25;
        const d = (140 + Math.floor(idx / 2) * 45) * U2M;
        sh.x = wrapWorldX(spot.boatX + Math.cos(a) * d);
        sh.y = clampWorldY(spot.boatY + Math.sin(a) * d);
        sh.patrolTarget = undefined;
      });

      const destElev = Math.round(worldMapProvider.getElevationMeters(destX, destY));
      soundEngine.playBoatBoard(true);
      addFloatingText(
        destX,
        destY - 28 * U2M,
        harbor.isHighlandOutpost ? `${harbor.name} · ${destElev} m` : harbor.name,
        harbor.isHighlandOutpost ? '#6EE7B7' : '#7DD3FC'
      );
      commitSave((prev) => {
        const nextDiscovered = prev.discoveredIslandIds.includes(harbor.regionId)
          ? prev.discoveredIslandIds
          : [...prev.discoveredIslandIds, harbor.regionId];
        const prevHarbors = prev.discoveredHarborIds ?? [];
        const nextHarbors = prevHarbors.includes(harbor.id)
          ? prevHarbors
          : [...prevHarbors, harbor.id];
        return {
          ...prev,
          discoveredIslandIds: nextDiscovered,
          discoveredHarborIds: nextHarbors,
          player: { x: destX, y: destY, angle: sim.playerAngle, isSailing: sim.isSailing },
          boat: { x: spot.boatX, y: spot.boatY, angle: spot.boatAngle },
        };
      });
      setActiveModal('NONE');
    },
    [addFloatingText, commitSave]
  );

  const recordEnemyDefeat = useCallback(
    (enemy: IslandEnemy, nowMs?: number) => {
      const t = nowMs ?? performance.now();
      if (t - simRef.current.lastSoldierSfxTime > 95) {
        simRef.current.lastSoldierSfxTime = t;
        soundEngine.playEnemySunk();
      }
      spawnParticles(enemy.x, enemy.y, 12, enemy.squadColor, 'SPARK', 110, 3.6, true);

      const lootList = simRef.current.floatingLoot;
      if (lootList.length < 75) {
        const bounty = enemy.tier === 3 ? 65 : enemy.tier === 2 ? 45 : 28;
        const dropsHeal = Math.random() < 0.38;
        lootList.push({
          id: `land_loot_${Date.now()}_${Math.random()}`,
          x: enemy.x,
          y: enemy.y,
          goldValue: bounty,
          healHp: dropsHeal ? 22 : undefined,
          bobOffset: Math.random() * Math.PI * 2,
          life: 38,
        });
      }

      simRef.current.pendingSync.landKills += 1;
    },
    [spawnParticles]
  );

  const grantNextCaptainLog = useCallback(
    (x: number, y: number): boolean => {
      const discovered = new Set(saveRef.current.discoveredLogIds ?? []);
      const nextLog = CAPTAIN_LOGS.find((l) => !discovered.has(l.id));
      if (!nextLog) return false;
      const isEn = settingsRef.current.language === 'en';
      soundEngine.playRelicFound();
      addFloatingText(
        x,
        y,
        `${isEn ? "Karloff's Log" : 'Karloff Günlüğü'}: ${
          isEn ? nextLog.titleEn : nextLog.title
        } (+${nextLog.rewardGold}G)`,
        '#38BDF8'
      );
      if (onlineActiveRef.current) {
        onlineManagerRef.current?.submitLocalCommand({
          type: 'cmd:discover_log',
          logId: nextLog.id,
        });
        return true;
      }
      commitSave((prev) => ({
        ...prev,
        gold: prev.gold + nextLog.rewardGold,
        totalGoldEarned: prev.totalGoldEarned + nextLog.rewardGold,
        discoveredLogIds: prev.discoveredLogIds?.includes(nextLog.id)
          ? prev.discoveredLogIds
          : [...(prev.discoveredLogIds ?? []), nextLog.id],
      }));
      return true;
    },
    [addFloatingText, commitSave]
  );

  const isSiegeableEnemyFort = useCallback((isl: Island, currentSave: SaveData): boolean => {
    if (onlineActiveRef.current || !isl.fortPos) return false;
    const eff = getEffectiveIslandFaction(isl.factionId, isl.id, isl.isStarter, currentSave.kingdom);
    return eff !== 'NEUTRAL' && eff !== 'PLAYER';
  }, []);

  const getOrInitFortWall = useCallback((isl: Island) => {
    const existing = simRef.current.fortWallsHpByIsland.get(isl.id);
    if (existing) return existing;
    const maxHp = isl.isLarge ? 160 : 100;
    const created = { hp: maxHp, maxHp };
    simRef.current.fortWallsHpByIsland.set(isl.id, created);
    return created;
  }, []);

  const damageFortWall = useCallback(
    (isl: Island, rawDmg: number, nowMs: number): boolean => {
      if (!isl.fortPos || !isSiegeableEnemyFort(isl, saveRef.current)) return false;
      const wall = getOrInitFortWall(isl);
      if (wall.hp <= 0) return false;
      const dmg = Math.max(1, Math.round(rawDmg));
      wall.hp = Math.max(0, wall.hp - dmg);
      const eff = getEffectiveIslandFaction(
        isl.factionId,
        isl.id,
        isl.isStarter,
        saveRef.current.kingdom
      );
      ensureWarWithFaction(eff);
      if (nowMs - simRef.current.lastSoldierSfxTime > 85) {
        simRef.current.lastSoldierSfxTime = nowMs;
        soundEngine.playCannonHit();
      }
      spawnParticles(isl.fortPos.x, isl.fortPos.y, 7, '#CBD5E1', 'SPLINTER', 105, 3.4, true);
      if (wall.hp === 0) {
        simRef.current.screenShake = Math.max(simRef.current.screenShake, 4.2);
        spawnParticles(isl.fortPos.x, isl.fortPos.y, 18, '#94A3B8', 'SMOKE', 130, 5.2, true);
        addFloatingText(
          isl.fortPos.x,
          isl.fortPos.y - 36 * U2M,
          settingsRef.current.language === 'en' ? 'Fort Wall Breached!' : 'Kale Suru Yıkıldı!',
          '#34D399'
        );
      } else {
        addFloatingText(isl.fortPos.x, isl.fortPos.y - 26 * U2M, `-${dmg} Sur`, '#CBD5E1', false);
      }
      return true;
    },
    [addFloatingText, ensureWarWithFaction, getOrInitFortWall, isSiegeableEnemyFort, spawnParticles]
  );

  const tryHarvestResourceNodes = useCallback(
    (px: number, py: number, radius = 48 * U2M): boolean => {
      const standing = findStandingIsland(px, py);
      if (!standing || !standing.resourceNodes || standing.resourceNodes.length === 0) return false;
      const sim = simRef.current;
      let harvestedWood = 0;
      let harvestedIron = 0;
      const newlyHarvested: string[] = [];

      for (const node of standing.resourceNodes) {
        if (sim.harvestedNodeIds.has(node.id)) continue;
        if (worldDistance(px, py, node.x, node.y) <= radius + 14 * U2M) {
          sim.harvestedNodeIds.add(node.id);
          newlyHarvested.push(node.id);
          if (node.kind === 'WOOD') {
            harvestedWood += node.amount;
            spawnParticles(node.x, node.y, 10, '#B45309', 'SPLINTER', 100, 3.2, true);
            addFloatingText(node.x, node.y - 20 * U2M, `+${node.amount} Odun`, '#FDE68A');
          } else {
            harvestedIron += node.amount;
            spawnParticles(node.x, node.y, 10, '#94A3B8', 'SPARK', 100, 3.2, true);
            addFloatingText(node.x, node.y - 20 * U2M, `+${node.amount} Demir`, '#CBD5E1');
          }
        }
      }

      if (newlyHarvested.length === 0) return false;
      soundEngine.playResourceHarvest();

      if (onlineActiveRef.current) {
        if (harvestedWood > 0) {
          onlineManagerRef.current?.submitLocalCommand({
            type: 'cmd:harvest_resource',
            kind: 'WOOD',
            amount: harvestedWood,
          });
        }
        if (harvestedIron > 0) {
          onlineManagerRef.current?.submitLocalCommand({
            type: 'cmd:harvest_resource',
            kind: 'IRON',
            amount: harvestedIron,
          });
        }
      } else {
        commitSave((prev) => ({
          ...prev,
          wood: (prev.wood ?? 0) + harvestedWood,
          iron: (prev.iron ?? 0) + harvestedIron,
          harvestedNodeIds: [...(prev.harvestedNodeIds ?? []), ...newlyHarvested].slice(-300),
        }));
      }
      return true;
    },
    [addFloatingText, commitSave, findStandingIsland, spawnParticles]
  );

  const getWeaponAmmo = useCallback((weaponId: WeaponId): number => {
    const def = WEAPONS[weaponId];
    if (!def || def.kind !== 'RANGED' || !def.magSize) return 0;
    const cur = simRef.current.weaponAmmo[weaponId];
    if (typeof cur !== 'number') {
      simRef.current.weaponAmmo[weaponId] = def.magSize;
      return def.magSize;
    }
    return cur;
  }, []);

  const startWeaponReload = useCallback(
    (weaponId: WeaponId, announceEmpty = false) => {
      const def = WEAPONS[weaponId];
      if (!def || def.kind !== 'RANGED' || !def.magSize) return;
      const curAmmo = getWeaponAmmo(weaponId);
      if (curAmmo >= def.magSize) return;
      if (simRef.current.reloadState?.weaponId === weaponId) return;

      simRef.current.reloadState = {
        weaponId,
        startedAt: performance.now(),
        durationMs: def.reloadMs ?? 1200,
      };
      soundEngine.playReload();

      if (announceEmpty) {
        const sim = simRef.current;
        const pos = sim.activeCave
          ? { x: sim.activeCave.playerX, y: sim.activeCave.playerY }
          : { x: sim.playerX, y: sim.playerY };
        const yOff = sim.activeCave ? 28 : 28 * U2M;
        addFloatingText(
          pos.x,
          pos.y - yOff,
          settingsRef.current.language === 'en' ? 'Reloading...' : 'Mermi Yenileniyor...',
          '#FCD34D'
        );
      }
    },
    [addFloatingText, getWeaponAmmo]
  );

  const handleReloadWeapon = useCallback(() => {
    if (phaseRef.current !== 'PLAYING' || modalRef.current !== 'NONE') return;
    const weaponId = saveRef.current.equippedWeapon;
    if (!weaponId) return;
    startWeaponReload(weaponId, false);
  }, [startWeaponReload]);

  const handleSelectWeaponSlot = useCallback(
    (slotIndex: number) => {
      if (phaseRef.current !== 'PLAYING') return;
      const norm = normalizeWeaponSlots(
        saveRef.current.weaponSlots,
        saveRef.current.unlockedWeapons,
        saveRef.current.equippedWeapon
      );
      const nextWeapon = norm.weaponSlots[slotIndex];
      if (!nextWeapon || nextWeapon === norm.equippedWeapon) return;
      simRef.current.reloadState = null;
      soundEngine.playWeaponSwitch();
      const def = WEAPONS[nextWeapon];
      const sim = simRef.current;
      const pos = sim.activeCave
        ? { x: sim.activeCave.playerX, y: sim.activeCave.playerY }
        : { x: sim.playerX, y: sim.playerY };
      const yOff = sim.activeCave ? 26 : 26 * U2M;
      addFloatingText(
        pos.x,
        pos.y - yOff,
        settingsRef.current.language === 'en' ? def.nameEn : def.name,
        def.color
      );

      commitSave(
        (prev) => ({
          ...prev,
          weaponSlots: norm.weaponSlots,
          equippedWeapon: nextWeapon,
        }),
        onlineActiveRef.current
      );
      if (onlineActiveRef.current) {
        onlineManagerRef.current?.submitLocalCommand({
          type: 'cmd:equip_weapon',
          weaponId: nextWeapon,
        });
      }
    },
    [addFloatingText, commitSave]
  );

  const handleSwitchWeapon = useCallback(
    (dir: 1 | -1 = 1) => {
      if (phaseRef.current !== 'PLAYING' || modalRef.current !== 'NONE') return;
      const norm = normalizeWeaponSlots(
        saveRef.current.weaponSlots,
        saveRef.current.unlockedWeapons,
        saveRef.current.equippedWeapon
      );
      if (norm.weaponSlots.length <= 1) return;
      const curIdx = norm.equippedWeapon ? norm.weaponSlots.indexOf(norm.equippedWeapon) : 0;
      const safeIdx = curIdx >= 0 ? curIdx : 0;
      const nextIdx = (safeIdx + dir + norm.weaponSlots.length) % norm.weaponSlots.length;
      handleSelectWeaponSlot(nextIdx);
    },
    [handleSelectWeaponSlot]
  );

  const handleBuyWeapon = useCallback(
    (weaponId: WeaponId, replaceSlotIndex?: number) => {
      const def = WEAPONS[weaponId];
      if (!def || !def.shopCost) return;
      const cur = saveRef.current;
      if (cur.unlockedWeapons.includes(weaponId) || getAvailableGold() < def.shopCost) return;

      if (onlineActiveRef.current) {
        if (!canSubmitOnlinePurchase()) return;
        simRef.current.reloadState = null;
        if (def.kind === 'RANGED' && def.magSize) {
          simRef.current.weaponAmmo[weaponId] = def.magSize;
        }
        soundEngine.playWeaponPickup();
        onlineManagerRef.current?.submitLocalCommand({
          type: 'cmd:buy_weapon',
          weaponId,
          replaceSlotIndex,
        });
        return;
      }

      reserveGoldSpend(def.shopCost);
      simRef.current.reloadState = null;
      if (def.kind === 'RANGED' && def.magSize) {
        simRef.current.weaponAmmo[weaponId] = def.magSize;
      }
      soundEngine.playWeaponPickup();
      commitSave((prev) => {
        if (prev.unlockedWeapons.includes(weaponId) || prev.gold < def.shopCost!) return prev;
        const nextLoadout = applyWeaponAcquire(prev, weaponId, 'EQUIP_OR_BUY', replaceSlotIndex);
        return {
          ...prev,
          gold: prev.gold - def.shopCost!,
          unlockedWeapons: nextLoadout.unlockedWeapons,
          weaponSlots: nextLoadout.weaponSlots,
          equippedWeapon: nextLoadout.equippedWeapon,
        };
      });
    },
    [canSubmitOnlinePurchase, commitSave, getAvailableGold, reserveGoldSpend]
  );

  const handleEquipWeapon = useCallback(
    (weaponId: WeaponId, replaceSlotIndex?: number) => {
      const def = WEAPONS[weaponId];
      if (!def || !saveRef.current.unlockedWeapons.includes(weaponId)) return;
      simRef.current.reloadState = null;
      if (def.kind === 'RANGED' && def.magSize && simRef.current.weaponAmmo[weaponId] === undefined) {
        simRef.current.weaponAmmo[weaponId] = def.magSize;
      }
      soundEngine.playWeaponSwitch();

      if (onlineActiveRef.current) {
        onlineManagerRef.current?.submitLocalCommand({
          type: 'cmd:equip_weapon',
          weaponId,
          replaceSlotIndex,
        });
        return;
      }
      commitSave((prev) => {
        const nextLoadout = applyWeaponAcquire(prev, weaponId, 'EQUIP_OR_BUY', replaceSlotIndex);
        return {
          ...prev,
          unlockedWeapons: nextLoadout.unlockedWeapons,
          weaponSlots: nextLoadout.weaponSlots,
          equippedWeapon: nextLoadout.equippedWeapon,
        };
      });
    },
    [commitSave]
  );

  // Land Weapon Attack (Melee Cutlass or Ranged Pistol/Musket)
  const handleAttackLand = useCallback(() => {
    if (phaseRef.current !== 'PLAYING' || modalRef.current !== 'NONE') return;
    const sim = simRef.current;
    if (sim.isSailing) return;

    const weaponId = saveRef.current.equippedWeapon;
    if (!weaponId) return;

    const def = WEAPONS[weaponId];
    const now = performance.now();
    if (sim.reloadState?.weaponId === weaponId) return;
    if (now - sim.lastAttackTime < def.cooldownMs) return;

    if (def.kind === 'RANGED' && def.magSize) {
      const curAmmo = getWeaponAmmo(weaponId);
      if (curAmmo <= 0) {
        startWeaponReload(weaponId, true);
        return;
      }
      sim.weaponAmmo[weaponId] = curAmmo - 1;
    }

    sim.lastAttackTime = now;
    sim.attackAnimStart = now;

    if (def.kind === 'MELEE') {
      const reach = sim.activeCave ? 18 : 18 * U2M;
      const harvR = sim.activeCave ? 36 : 36 * U2M;
      if (!sim.activeCave) {
        tryHarvestResourceNodes(
          wrapWorldX(sim.playerX + Math.cos(sim.playerAngle) * reach),
          clampWorldY(sim.playerY + Math.sin(sim.playerAngle) * reach),
          harvR
        );
      }
    }

    const crewBonuses = getCrewSkillBonuses(saveRef.current.upgrades.crewSkillLevel ?? 1);
    const attackDamage = Math.round(def.damage * crewBonuses.weaponDmgMult);

    // Cave Interior Combat Branch
    if (sim.activeCave) {
      const caveState = sim.activeCave;
      const cave = caveState.cave;
      let caveAimAngle = caveState.playerAngle;
      let nearestCaveDistSq = Infinity;
      const scanCaveR = def.range + 45;
      for (const ce of cave.enemies) {
        if (ce.hp <= 0) continue;
        const dx = ce.x - caveState.playerX;
        const dy = ce.y - caveState.playerY;
        const dSq = dx * dx + dy * dy;
        if (dSq <= scanCaveR * scanCaveR && dSq < nearestCaveDistSq) {
          const toE = Math.atan2(dy, dx);
          const diff = Math.abs(
            Math.atan2(Math.sin(toE - caveState.playerAngle), Math.cos(toE - caveState.playerAngle))
          );
          if (diff < 1.35 || dSq < 85 * 85) {
            nearestCaveDistSq = dSq;
            caveAimAngle = toE;
          }
        }
      }
      caveState.playerAngle = caveAimAngle;

      if (onlineActiveRef.current) {
        if (def.kind === 'MELEE') {
          soundEngine.playSwordSlash();
          sim.screenShake = Math.max(sim.screenShake, 2.2);
        } else {
          soundEngine.playPistolShot();
          sim.screenShake = Math.max(sim.screenShake, 1.8);
        }
        onlineManagerRef.current?.submitLocalCommand({
          type: 'cmd:cave_attack',
          caveId: cave.caveId,
          x: caveState.playerX,
          y: caveState.playerY,
          angle: caveAimAngle,
          weaponId,
          damage: attackDamage,
          range: def.range,
          isRanged: def.kind === 'RANGED',
          splashRadius: def.splashRadius,
          projectileSpeed: def.projectileSpeed,
          pellets: def.pellets,
          spreadRad: def.spreadRad,
          projColor: def.color,
          lifesteal: def.lifesteal,
        });
        return;
      }

      if (def.kind === 'MELEE') {
        soundEngine.playSwordSlash();
        sim.screenShake = Math.max(sim.screenShake, 2.2);
        let hitAny = false;
        for (const ce of cave.enemies) {
          if (ce.hp <= 0) continue;
          const dx = ce.x - caveState.playerX;
          const dy = ce.y - caveState.playerY;
          const dSq = dx * dx + dy * dy;
          if (dSq <= (def.range + ce.radius) * (def.range + ce.radius)) {
            const toE = Math.atan2(dy, dx);
            const diff = Math.abs(Math.atan2(Math.sin(toE - caveAimAngle), Math.cos(toE - caveAimAngle)));
            if (diff <= 1.28 || dSq < (28 + ce.radius) * (28 + ce.radius)) {
              ce.hp -= attackDamage;
              ce.hitFlashTime = now;
              const pushed = resolveCaveCollision(
                cave,
                ce.x + Math.cos(toE) * 16,
                ce.y + Math.sin(toE) * 16,
                ce.radius
              );
              ce.x = pushed.x;
              ce.y = pushed.y;
              hitAny = true;
              spawnParticles(ce.x, ce.y, 7, '#E879F9', 'SPARK', 95, 3, true);
              addFloatingText(ce.x, ce.y - 20, `-${attackDamage}`, '#FDE047');
              if (ce.hp <= 0) {
                spawnParticles(ce.x, ce.y, ce.isBoss ? 22 : 10, '#FBBF24', 'GOLD', 120, 3.6, true);
                addFloatingText(
                  ce.x,
                  ce.y - 32,
                  ce.isBoss ? `${ce.name} Yenildi! +${ce.goldBounty}G` : `+${ce.goldBounty}G`,
                  ce.isBoss ? '#C084FC' : '#FDE047'
                );
                if (ce.isBoss) caveState.bossDefeated = true;
                if (!onlineActiveRef.current) {
                  commitSave((prev) => ({
                    ...prev,
                    gold: prev.gold + ce.goldBounty,
                    totalGoldEarned: prev.totalGoldEarned + ce.goldBounty,
                    landEnemiesDefeated: prev.landEnemiesDefeated + 1,
                  }));
                } else {
                  sim.pendingSync.landKills += 1;
                }
              }
            }
          }
        }
        cave.enemies = cave.enemies.filter((e) => e.hp > 0);
        if (hitAny) soundEngine.playCannonHit();
      } else {
        soundEngine.playPistolShot();
        sim.screenShake = Math.max(sim.screenShake, 1.8);
        const startX = caveState.playerX + Math.cos(caveAimAngle) * 16;
        const startY = caveState.playerY + Math.sin(caveAimAngle) * 16;
        for (let p = 0; p < def.pellets; p++) {
          const spreadOffset =
            def.pellets === 1
              ? (Math.random() - 0.5) * def.spreadRad
              : (p / (def.pellets - 1) - 0.5) * def.spreadRad;
          const shotA = caveAimAngle + spreadOffset;
          sim.landProjectiles.push({
            id: `clp_${Date.now()}_${Math.random()}`,
            owner: 'PLAYER',
            x: startX,
            y: startY,
            vx: Math.cos(shotA) * def.projectileSpeed,
            vy: Math.sin(shotA) * def.projectileSpeed,
            damage: attackDamage,
            color: def.color,
            life: def.range / def.projectileSpeed,
          });
        }
      }
      return;
    }

    // SpatialGrid-accelerated soft-assist aim toward nearest island enemy
    let aimAngle = sim.playerAngle;
    let nearestDistSq = Infinity;
    const scanR = (def.range + 45) * U2M;
    const closeAssistR = 85 * U2M;
    const arenaR = 198 * U2M;
    const nearbyEnemies = sim.grids.enemyCombat.queryRadius(
      sim.playerX,
      sim.playerY,
      scanR,
      sim.queryBufs.enemy
    );
    for (let i = 0; i < nearbyEnemies.length; i++) {
      const ie = nearbyEnemies[i];
      if (ie.hp <= 0) continue;
      const dx = shortestWorldDeltaX(sim.playerX, ie.x);
      const dy = ie.y - sim.playerY;
      const dSq = dx * dx + dy * dy;
      if (dSq <= scanR * scanR && dSq < nearestDistSq) {
        const toEnemy = Math.atan2(dy, dx);
        const angleDiff = Math.abs(Math.atan2(Math.sin(toEnemy - sim.playerAngle), Math.cos(toEnemy - sim.playerAngle)));
        if (angleDiff < 1.35 || dSq < closeAssistR * closeAssistR) {
          nearestDistSq = dSq;
          aimAngle = toEnemy;
        }
      }
    }
    if (onlineActiveRef.current) {
      const selfStanding = findStandingIsland(sim.playerX, sim.playerY);
      const selfInArena =
        selfStanding?.specialZone === 'ARENA' &&
        selfStanding.arenaCenter &&
        worldDistance(sim.playerX, sim.playerY, selfStanding.arenaCenter.x, selfStanding.arenaCenter.y) <= arenaR;
      const selfInCity = selfStanding?.specialZone === 'CITY';
      if (!selfInCity) {
        for (const rp of remotePlayersRef.current.values()) {
          if (!rp.connected || rp.isSailing || rp.inCaveId) continue;
          const rpInArena =
            selfInArena &&
            selfStanding?.arenaCenter &&
            worldDistance(rp.x, rp.y, selfStanding.arenaCenter.x, selfStanding.arenaCenter.y) <= arenaR;
          if (!onlineAtWarSetRef.current.has(rp.id) && !rpInArena) continue;
          const capDx = shortestWorldDeltaX(sim.playerX, rp.x);
          const capDy = rp.y - sim.playerY;
          const capDSq = capDx * capDx + capDy * capDy;
          if (capDSq <= scanR * scanR && capDSq < nearestDistSq) {
            const toCap = Math.atan2(capDy, capDx);
            const angleDiff = Math.abs(Math.atan2(Math.sin(toCap - sim.playerAngle), Math.cos(toCap - sim.playerAngle)));
            if (angleDiff < 1.35 || capDSq < closeAssistR * closeAssistR) {
              nearestDistSq = capDSq;
              aimAngle = toCap;
            }
          }
          if (rp.soldiers && onlineAtWarSetRef.current.has(rp.id)) {
            for (let si = 0; si < rp.soldiers.length; si++) {
              const rs = rp.soldiers[si];
              const sdx = shortestWorldDeltaX(sim.playerX, rs.x);
              const sdy = rs.y - sim.playerY;
              const sdSq = sdx * sdx + sdy * sdy;
              if (sdSq <= scanR * scanR && sdSq < nearestDistSq) {
                const toSol = Math.atan2(sdy, sdx);
                const angleDiff = Math.abs(Math.atan2(Math.sin(toSol - sim.playerAngle), Math.cos(toSol - sim.playerAngle)));
                if (angleDiff < 1.35 || sdSq < closeAssistR * closeAssistR) {
                  nearestDistSq = sdSq;
                  aimAngle = toSol;
                }
              }
            }
          }
        }
      }
    }
    sim.playerAngle = aimAngle;

    if (def.kind === 'MELEE') {
      soundEngine.playSwordSlash();
      sim.screenShake = Math.max(sim.screenShake, 2.0);
      let hitCount = 0;
      const meleeRangeM = def.range * U2M;
      const closeSwingM = 28 * U2M;

      for (let i = 0; i < nearbyEnemies.length; i++) {
        const ie = nearbyEnemies[i];
        if (ie.hp <= 0) continue;
        const dx = shortestWorldDeltaX(sim.playerX, ie.x);
        const dy = ie.y - sim.playerY;
        const dSq = dx * dx + dy * dy;
        if (dSq <= meleeRangeM * meleeRangeM) {
          const toE = Math.atan2(dy, dx);
          const diff = Math.abs(Math.atan2(Math.sin(toE - aimAngle), Math.cos(toE - aimAngle)));
          if (diff <= 1.25 || dSq < closeSwingM * closeSwingM) {
            ie.hp -= attackDamage;
            ie.hitFlashTime = now;
            ie.alerted = true;
            ensureWarWithFaction(ie.factionId);
            const kbX = wrapWorldX(ie.x + Math.cos(toE) * 16 * U2M);
            const kbY = clampWorldY(ie.y + Math.sin(toE) * 16 * U2M);
            if (worldMapProvider.isWalkableAt(kbX, kbY)) {
              ie.x = kbX;
              ie.y = kbY;
            }
            hitCount++;

            spawnParticles(ie.x, ie.y, 7, '#F8FAFC', 'SPARK', 90, 3, true);
            addFloatingText(ie.x, ie.y - 20 * U2M, `-${attackDamage}`, '#FDE047');

            if (ie.hp <= 0) {
              recordEnemyDefeat(ie, now);
            }
          }
        }
      }
      // Compact defeated enemies immediately via swap-and-pop
      for (let i = sim.islandEnemies.length - 1; i >= 0; i--) {
        if (sim.islandEnemies[i].hp <= 0) {
          sim.islandEnemies[i] = sim.islandEnemies[sim.islandEnemies.length - 1];
          sim.islandEnemies.pop();
        }
      }
      const standingForWall = findStandingIsland(sim.playerX, sim.playerY);
      if (
        standingForWall?.fortPos &&
        worldDistance(sim.playerX, sim.playerY, standingForWall.fortPos.x, standingForWall.fortPos.y) <=
          (def.range + 28) * U2M
      ) {
        if (damageFortWall(standingForWall, attackDamage, now)) hitCount++;
      }
      if (hitCount > 0) soundEngine.playCannonHit();
      if (onlineActiveRef.current) {
        onlineManagerRef.current?.submitLocalCommand({
          type: 'cmd:land_attack',
          x: sim.playerX,
          y: sim.playerY,
          angle: aimAngle,
          weaponId,
          damage: def.damage,
          range: def.range,
          isRanged: false,
        });
      }
    } else {
      soundEngine.playPistolShot();
      sim.screenShake = Math.max(sim.screenShake, 1.8);

      const startX = wrapWorldX(sim.playerX + Math.cos(aimAngle) * 16 * U2M);
      const startY = clampWorldY(sim.playerY + Math.sin(aimAngle) * 16 * U2M);
      const projSpeedM = def.projectileSpeed * U2M;

      for (let p = 0; p < def.pellets; p++) {
        const spreadOffset =
          def.pellets === 1
            ? (Math.random() - 0.5) * def.spreadRad
            : ((p / (def.pellets - 1)) - 0.5) * def.spreadRad;
        const shotA = aimAngle + spreadOffset;

        sim.landProjectiles.push({
          id: `lp_${Date.now()}_${Math.random()}`,
          owner: 'PLAYER',
          x: startX,
          y: startY,
          vx: Math.cos(shotA) * projSpeedM,
          vy: Math.sin(shotA) * projSpeedM,
          damage: attackDamage,
          color: def.color,
          life: def.range / def.projectileSpeed,
        });
      }

      if (onlineActiveRef.current) {
        onlineManagerRef.current?.submitLocalCommand({
          type: 'cmd:land_attack',
          x: sim.playerX,
          y: sim.playerY,
          angle: aimAngle,
          weaponId,
          damage: def.damage,
          range: def.range,
          isRanged: true,
        });
      }

      sim.particles.push({
        x: startX,
        y: startY,
        z: 6 * U2M,
        vx: Math.cos(aimAngle) * 40 * U2M,
        vy: Math.sin(aimAngle) * 40 * U2M,
        vz: 0,
        size: 5,
        color: '#FDE047',
        alpha: 1,
        life: 0.1,
        maxLife: 0.1,
        type: 'MUZZLE',
      });
    }
  }, [
    addFloatingText,
    damageFortWall,
    ensureWarWithFaction,
    findStandingIsland,
    getWeaponAmmo,
    recordEnemyDefeat,
    spawnParticles,
    startWeaponReload,
    tryHarvestResourceNodes,
  ]);

  const fireBroadside = useCallback(
    (
      owner: 'PLAYER' | EnemyFactionId,
      shipX: number,
      shipY: number,
      shipAngle: number,
      countPerSide: number,
      damage: number,
      sides: Array<1 | -1>,
      shipScale = 1
    ) => {
      const baseOffsets =
        countPerSide === 1
          ? [0]
          : countPerSide === 2
          ? [-9, 9]
          : countPerSide === 3
          ? [-13, 0, 13]
          : [-16, -5.5, 5.5, 16];
      const offsets = baseOffsets.map((o) => o * shipScale * U2M);
      const cosA = Math.cos(shipAngle);
      const sinA = Math.sin(shipAngle);
      const speed = (owner === 'PLAYER' ? 410 : 355) * U2M;

      const budget = perfGovRef.current.getCurrentBudget();
      const sim = simRef.current;

      for (const side of sides) {
        const fireAngle = shipAngle + side * (Math.PI / 2);
        const dirX = Math.cos(fireAngle);
        const dirY = Math.sin(fireAngle);

        for (const ox of offsets) {
          if (sim.cannonballs.length >= budget.maxCannonballs) break;
          const portX = wrapWorldX(shipX + cosA * ox + dirX * (16 * shipScale * U2M));
          const portY = clampWorldY(shipY + sinA * ox + dirY * (16 * shipScale * U2M));

          sim.cannonballs.push({
            id: `cb_${Date.now()}_${Math.random()}`,
            owner,
            x: portX,
            y: portY,
            z: 8 * U2M,
            vx: dirX * speed + (Math.random() - 0.5) * 26 * U2M,
            vy: dirY * speed + (Math.random() - 0.5) * 26 * U2M,
            vz: 48 * U2M,
            damage,
            life: 1.15,
          });

          if (sim.particles.length < budget.maxParticles) {
            sim.particles.push({
              x: portX,
              y: portY,
              z: 6 * U2M,
              vx: dirX * 45 * U2M,
              vy: dirY * 45 * U2M,
              vz: 10 * U2M,
              size: 6.5,
              color: '#FDE047',
              alpha: 1,
              life: 0.14,
              maxLife: 0.14,
              type: 'MUZZLE',
            });
            const smokeCount = budget.tier === 'MASS_BATTLE' ? 1 : budget.tier === 'BALANCED' ? 2 : 3;
            for (let s = 0; s < smokeCount && sim.particles.length < budget.maxParticles; s++) {
              sim.particles.push({
                x: wrapWorldX(portX + (Math.random() - 0.5) * 6 * U2M),
                y: clampWorldY(portY + (Math.random() - 0.5) * 6 * U2M),
                z: 7 * U2M,
                vx: dirX * (55 + Math.random() * 45) * U2M + (Math.random() - 0.5) * 25 * U2M,
                vy: dirY * (55 + Math.random() * 45) * U2M + (Math.random() - 0.5) * 25 * U2M,
                vz: 14 * U2M,
                size: 6 + Math.random() * 5,
                color: '#F1F5F9',
                alpha: 0.78,
                life: 0.5 + Math.random() * 0.25,
                maxLife: 0.75,
                type: 'SMOKE',
              });
            }
          }
        }
      }

      const nowMs = performance.now();
      const isPlayerFlagship =
        owner === 'PLAYER' &&
        Math.abs(shipX - sim.boatX) < 1 &&
        Math.abs(shipY - sim.boatY) < 1;
      if (isPlayerFlagship || nowMs - sim.lastCannonSfxTime > 80) {
        sim.lastCannonSfxTime = nowMs;
        soundEngine.playCannonFire(owner === 'PLAYER');
      }
    },
    []
  );

  const handleFireCannons = useCallback(() => {
    if (phaseRef.current !== 'PLAYING' || modalRef.current !== 'NONE') return;
    const sim = simRef.current;
    if (!sim.isSailing) return;

    const now = performance.now();
    const cannonLvl = saveRef.current.upgrades.cannonLevel;
    const cooldown = getCannonCooldownMs(cannonLvl);
    if (now - sim.lastCannonTime < cooldown) return;

    sim.lastCannonTime = now;
    sim.screenShake = Math.max(sim.screenShake, 2.5);

    const countPerSide = getCannonCountPerSide(cannonLvl);
    const relicBonuses = getRelicSetBonuses(saveRef.current.collectedRelicIds ?? []);
    const damage = Math.round(getCannonDamage(cannonLvl) * relicBonuses.cannonDmgMult);
    const shipSpec = getShipClass(saveRef.current.upgrades.boatLevel);
    if (onlineActiveRef.current) {
      soundEngine.playCannonFire(true);
      onlineManagerRef.current?.submitLocalCommand({
        type: 'cmd:fire_cannon',
        x: sim.boatX,
        y: sim.boatY,
        angle: sim.boatAngle,
        cannonCount: countPerSide,
        damage,
      });
      return;
    }
    fireBroadside(
      'PLAYER',
      sim.boatX,
      sim.boatY,
      sim.boatAngle,
      countPerSide,
      damage,
      [-1, 1],
      shipSpec.scale
    );
  }, [fireBroadside]);

  // Realistic Multi-Stage Digging Physics (+ chance to unearth bonus weapons & relics!)
  const handleDig = useCallback(() => {
    if (phaseRef.current !== 'PLAYING' || modalRef.current !== 'NONE') return;
    const sim = simRef.current;
    if (sim.isSailing || sim.activeCave) return;

    const now = performance.now();
    const shovelLvl = saveRef.current.upgrades.shovelLevel;
    const cooldown = getDigCooldownMs(shovelLvl);
    if (now - sim.lastDigTime < cooldown) return;

    const island = findStandingIsland(sim.playerX, sim.playerY);
    if (!island) return;

    sim.lastDigTime = now;
    sim.digAnimStart = now;
    sim.screenShake = Math.max(sim.screenShake, 2.2);

    let digX = wrapWorldX(sim.playerX + Math.cos(sim.playerAngle) * 19 * U2M);
    let digY = clampWorldY(sim.playerY + Math.sin(sim.playerAngle) * 19 * U2M);
    if (!worldMapProvider.isWalkableAt(digX, digY) || worldMapProvider.isInlandWaterAt(digX, digY)) {
      digX = sim.playerX;
      digY = sim.playerY;
    }

    tryHarvestResourceNodes(digX, digY, 34 * U2M);

    const existingCrater = saveRef.current.dugCraters.find(
      (c) => c.islandId === island.id && worldDistance(digX, digY, c.x, c.y) <= 22 * U2M
    );
    const targetX = existingCrater ? existingCrater.x : digX;
    const targetY = existingCrater ? existingCrater.y : digY;
    const digPower = shovelLvl >= 4 ? 2 : 1;
    const newDepth = existingCrater ? Math.min(3, (existingCrater.depth || 1) + digPower) : digPower;

    spawnParticles(targetX, targetY, 10, '#D9B26F', 'SAND', 95, 3.6, true);
    spawnParticles(targetX, targetY, 7, '#7C5430', 'SAND', 75, 3.4, true);

    const digRadius = getDigRadius(shovelLvl) * U2M;
    const openedSet = new Set(saveRef.current.openedTreasureIds);
    const hitTreasure = island.treasures.find(
      (t) => !openedSet.has(t.id) && worldDistance(targetX, targetY, t.x, t.y) <= digRadius
    );

    const requiredDepth =
      hitTreasure &&
      !(island.isStarter && hitTreasure.id.endsWith('_tr_0')) &&
      hitTreasure.template.rarity !== 'COMMON'
        ? 2
        : 1;

    if (hitTreasure && newDepth >= requiredDepth) {
      soundEngine.playDig(true, false);
      spawnParticles(targetX, targetY, 24, '#FBBF24', 'GOLD', 145, 4.2, true);
      markTutorialStep('tut_dig');

      const relicBonuses = getRelicSetBonuses(saveRef.current.collectedRelicIds ?? []);
      const logBonuses = getCaptainLogBonuses(saveRef.current.discoveredLogIds ?? []);
      const cycleInfo = getWorldCycleInfo(saveRef.current.worldTimeSec ?? 36);
      const valueMult =
        getValueMultiplier(saveRef.current.upgrades.luckLevel) *
        relicBonuses.treasureValueMult *
        logBonuses.treasureValueMult *
        (1 + cycleInfo.treasureLuckBonus);
      const finalValue = Math.round((hitTreasure.template.baseValue * valueMult) / 5) * 5;
      const instantBonus = 25;

      // Chance to also unearth a weapon on non-starter islands
      let foundWeapon: WeaponId | null = null;
      if (!island.isStarter && Math.random() < 0.35) {
        const pool: WeaponId[] = ['PISTOL', 'MUSKET', 'DUAL_PISTOL'];
        const candidate = pool[Math.floor(Math.random() * pool.length)];
        if (!saveRef.current.unlockedWeapons.includes(candidate)) {
          foundWeapon = candidate;
        }
      }

      // Chance to unearth an undiscovered Relic (doubled during FOG or TREASURE_TIDE events!)
      let foundRelicId: string | null = null;
      const ownedRelics = new Set(saveRef.current.collectedRelicIds ?? []);
      const missingRelics = RELIC_DEFS.filter((r) => !ownedRelics.has(r.id));
      if (missingRelics.length > 0) {
        const evType = simRef.current.activeWorldEvent?.type;
        const baseChance = (island.isStarter ? 0.14 : 0.28) + logBonuses.rareLuckBonus;
        const relicChance = Math.min(
          0.85,
          evType === 'FOG' || evType === 'TREASURE_TIDE' ? baseChance * 2 : baseChance
        );
        if (Math.random() < relicChance) {
          const pick = missingRelics[Math.floor(Math.random() * missingRelics.length)];
          foundRelicId = pick.id;
          soundEngine.playRelicFound();
          addFloatingText(
            targetX,
            targetY - 46 * U2M,
            `Kalıntı Bulundu: ${
              settingsRef.current.language === 'en' ? pick.nameEn : pick.name
            }!`,
            '#C084FC'
          );
          if (onlineActiveRef.current) {
            onlineManagerRef.current?.submitLocalCommand({
              type: 'cmd:discover_relic',
              relicId: pick.id,
            });
          }
        }
      }

      if (Math.random() < 0.22 + logBonuses.rareLuckBonus) {
        grantNextCaptainLog(targetX, targetY - 64 * U2M);
      }

      addFloatingText(
        targetX,
        targetY - 24 * U2M,
        foundWeapon
          ? `${WEAPONS[foundWeapon].name} & ${hitTreasure.template.name}!`
          : `${hitTreasure.template.name}! +${instantBonus} Altın`,
        '#FDE047'
      );

      const bagItem = {
        uid: `${hitTreasure.id}_${Date.now()}`,
        name: hitTreasure.template.name,
        rarity: hitTreasure.template.rarity,
        value: finalValue,
        color: hitTreasure.template.color,
        islandName: island.name,
      };
      const craterId = existingCrater?.id ?? `cr_${Date.now()}_${Math.random()}`;

      if (onlineActiveRef.current) {
        onlineManagerRef.current?.submitLocalCommand({
          type: 'cmd:dig',
          islandId: island.id,
          x: targetX,
          y: targetY,
          foundTreasureId: hitTreasure.id,
          craterId,
          newDepth,
          foundTreasure: true,
          instantBonus,
          bagItem,
          unlockedWeapon: foundWeapon ?? undefined,
        });
        return;
      }

      commitSave((prev) => {
        const updatedCraters = existingCrater
          ? prev.dugCraters.map((c) =>
              c.id === existingCrater.id ? { ...c, depth: newDepth, foundTreasure: true } : c
            )
          : [
              ...prev.dugCraters.slice(-350),
              {
                id: craterId,
                islandId: island.id,
                x: targetX,
                y: targetY,
                radius: 14 + Math.min(8, shovelLvl * 1.3),
                depth: newDepth,
                rotation: Math.random() * Math.PI * 2,
                foundTreasure: true,
              },
            ];

        const nextLoadout = foundWeapon
          ? applyWeaponAcquire(prev, foundWeapon, 'PICKUP')
          : null;
        if (foundWeapon && WEAPONS[foundWeapon].magSize) {
          simRef.current.weaponAmmo[foundWeapon] = WEAPONS[foundWeapon].magSize;
        }
        const prevRelics = prev.collectedRelicIds ?? [];
        const nextRelics =
          foundRelicId && !prevRelics.includes(foundRelicId)
            ? [...prevRelics, foundRelicId]
            : prevRelics;

        return {
          ...prev,
          gold: prev.gold + instantBonus,
          totalGoldEarned: prev.totalGoldEarned + instantBonus,
          treasuresFoundCount: prev.treasuresFoundCount + 1,
          equippedWeapon: nextLoadout ? nextLoadout.equippedWeapon : prev.equippedWeapon,
          weaponSlots: nextLoadout ? nextLoadout.weaponSlots : prev.weaponSlots,
          unlockedWeapons: nextLoadout ? nextLoadout.unlockedWeapons : prev.unlockedWeapons,
          collectedRelicIds: nextRelics,
          openedTreasureIds: [...prev.openedTreasureIds, hitTreasure.id],
          dugCraters: updatedCraters,
          bag: [...prev.bag, bagItem],
        };
      });
    } else {
      const hitDeeperClue = Boolean(hitTreasure && newDepth < requiredDepth);
      soundEngine.playDig(false, hitDeeperClue);

      if (hitDeeperClue) {
        spawnParticles(targetX, targetY, 6, '#FDE047', 'GOLD', 70, 2.8, true);
        addFloatingText(targetX, targetY - 22 * U2M, 'Sandık derinde! Tekrar kaz', '#FCD34D');
      }

      const craterId = existingCrater?.id ?? `cr_${Date.now()}_${Math.random()}`;
      if (onlineActiveRef.current) {
        onlineManagerRef.current?.submitLocalCommand({
          type: 'cmd:dig',
          islandId: island.id,
          x: targetX,
          y: targetY,
          craterId,
          newDepth,
          foundTreasure: false,
          instantBonus: 0,
        });
        return;
      }

      commitSave((prev) => {
        const updatedCraters: DigCrater[] = existingCrater
          ? prev.dugCraters.map((c) =>
              c.id === existingCrater.id ? { ...c, depth: newDepth } : c
            )
          : [
              ...prev.dugCraters.slice(-350),
              {
                id: craterId,
                islandId: island.id,
                x: targetX,
                y: targetY,
                radius: 14 + Math.min(8, shovelLvl * 1.3),
                depth: newDepth,
                rotation: Math.random() * Math.PI * 2,
                foundTreasure: false,
              },
            ];
        return { ...prev, dugCraters: updatedCraters };
      });
    }
  }, [
    addFloatingText,
    commitSave,
    findStandingIsland,
    grantNextCaptainLog,
    markTutorialStep,
    spawnParticles,
    tryHarvestResourceNodes,
  ]);

  const handleToggleBoat = useCallback(() => {
    if (phaseRef.current !== 'PLAYING' || modalRef.current !== 'NONE') return;
    const sim = simRef.current;
    const shipSpec = getShipClass(saveRef.current.upgrades.boatLevel);

    if (!sim.isSailing) {
      if (worldDistance(sim.playerX, sim.playerY, sim.boatX, sim.boatY) <= (150 + (shipSpec.hullRadius - 20)) * U2M) {
        sim.isSailing = true;
        sim.boatVx = 0;
        sim.boatVy = 0;
        sim.boatSpeedRatio = 0;
        sim.playerX = sim.boatX;
        sim.playerY = sim.boatY;
        cachedDisembarkSpotRef.current = null;
        lastDisembarkScanAtRef.current = -Infinity;
        soundEngine.playBoatBoard(true);
        markTutorialStep('tut_boat');
        addFloatingText(sim.boatX, sim.boatY - 26 * U2M, `${shipSpec.name} · Yelken Açıldı`, '#6EE7B7');
        commitSave((prev) => ({
          ...prev,
          player: { ...prev.player, isSailing: true, x: sim.boatX, y: sim.boatY },
        }));
      }
    } else {
      const disembark = findBestDisembarkSpot(
        sim.boatX,
        sim.boatY,
        (130 + (shipSpec.hullRadius - 20)) * U2M
      );
      if (disembark) {
        const { island: shoreIsland, landX, landY, coastAngle } = disembark;

        sim.isSailing = false;
        sim.boatVx = 0;
        sim.boatVy = 0;
        sim.boatSpeedRatio = 0;
        sim.playerX = landX;
        sim.playerY = landY;
        cachedDisembarkSpotRef.current = null;
        lastDisembarkScanAtRef.current = -Infinity;
        sim.disembarkHint = null;

        // Disembark hired army in a natural scattered beachhead wave on walkable coastal ground
        sim.allySoldiers.forEach((sol) => {
          const offsetAngle = coastAngle + (Math.random() - 0.5) * 1.15;
          const distM = 1.5 + Math.random() * 5.0;
          const candX = wrapWorldX(landX + Math.cos(offsetAngle) * distM);
          const candY = clampWorldY(landY + Math.sin(offsetAngle) * distM);
          const ok = worldMapProvider.isWalkableAt(candX, candY) && !worldMapProvider.isInlandWaterAt(candX, candY);
          sol.x = ok ? candX : landX;
          sol.y = ok ? candY : landY;
          sol.angle = coastAngle + (Math.random() - 0.5) * 0.7;
          sol.roamTarget = undefined;
          sol.roamWaitUntil = 0;
        });

        soundEngine.playBoatBoard(false);
        addFloatingText(landX, landY - 24 * U2M, shoreIsland.name, '#FDE68A');

        commitSave((prev) => {
          const discovered = prev.discoveredIslandIds.includes(shoreIsland.id)
            ? prev.discoveredIslandIds
            : [...prev.discoveredIslandIds, shoreIsland.id];
          return {
            ...prev,
            discoveredIslandIds: discovered,
            boatHp: sim.boatHp,
            playerHp: sim.playerHp,
            player: { x: landX, y: landY, angle: sim.playerAngle, isSailing: false },
            boat: { x: sim.boatX, y: sim.boatY, angle: sim.boatAngle },
          };
        });
      } else {
        const now = performance.now();
        if (now - lastDisembarkFailAtRef.current >= 1000) {
          lastDisembarkFailAtRef.current = now;
          const msg =
            settingsRef.current.language === 'en'
              ? 'Too far from shore, move closer'
              : 'Kıyıya çok uzak, biraz yaklaş';
          addFloatingText(sim.boatX, sim.boatY - 26 * U2M, msg, '#FCA5A5');
          soundEngine.playRadarPing('NONE');
        }
      }
    }
  }, [addFloatingText, commitSave, findBestDisembarkSpot, markTutorialStep]);

  const enterCave = useCallback(
    (island: Island, entrance: CaveEntrance) => {
      const sim = simRef.current;
      const openedSet = new Set(saveRef.current.openedCaveChestIds ?? []);
      const unlockedSet = new Set(saveRef.current.unlockedWeapons);
      const interior = generateCaveInterior(
        entrance,
        saveRef.current.worldSeed,
        openedSet,
        unlockedSet
      );
      sim.fishing.active = false;
      sim.landProjectiles = [];
      onlineCaveProjectilesRef.current = [];
      sim.activeCave = {
        cave: interior,
        returnX: entrance.x,
        returnY: clampWorldY(entrance.y + 26 * U2M),
        islandId: island.id,
        islandName: island.name,
        playerX: interior.entryPos.x,
        playerY: interior.entryPos.y,
        cameraX: interior.entryPos.x,
        cameraY: interior.entryPos.y,
        playerAngle: 0,
        bossDefeated: interior.enemies.every((e) => !e.isBoss),
      };
      if (onlineActiveRef.current) {
        onlineManagerRef.current?.submitLocalCommand({
          type: 'cmd:enter_cave',
          caveId: entrance.id,
          islandId: island.id,
          entranceName: entrance.name,
          entranceX: entrance.x,
          entranceY: entrance.y,
          tier: entrance.tier,
          theme: entrance.theme,
          biome: island.biome,
        });
      }
      soundEngine.playCaveTransition(true);
      addFloatingText(
        interior.entryPos.x,
        interior.entryPos.y - 32,
        entrance.name,
        '#C084FC'
      );
    },
    [addFloatingText]
  );

  const exitCave = useCallback(
    (injured = false) => {
      const sim = simRef.current;
      const active = sim.activeCave;
      if (!active) return;
      const exitedCaveId = active.cave.caveId;
      sim.playerX = active.returnX;
      sim.playerY = active.returnY;
      sim.landProjectiles = [];
      onlineCaveProjectilesRef.current = [];
      sim.activeCave = null;
      if (onlineActiveRef.current) {
        onlineManagerRef.current?.submitLocalCommand({
          type: 'cmd:exit_cave',
          caveId: exitedCaveId,
        });
      }
      soundEngine.playCaveTransition(false);
      if (injured) {
        sim.playerHp = 60;
        addFloatingText(
          sim.playerX,
          sim.playerY - 28 * U2M,
          settingsRef.current.language === 'en'
            ? 'Retreated from cave injured!'
            : 'Mağaradan Yaralı Çıktın!',
          '#F87171'
        );
      } else {
        addFloatingText(
          sim.playerX,
          sim.playerY - 28 * U2M,
          active.islandName,
          '#7DD3FC'
        );
      }
    },
    [addFloatingText]
  );

  const openCaveChest = useCallback(
    (chest: CaveChest) => {
      const sim = simRef.current;
      const active = sim.activeCave;
      if (!active || chest.opened) return;
      chest.opened = true;
      soundEngine.playChestOpen();
      spawnParticles(chest.x, chest.y, 20, '#FBBF24', 'GOLD', 130, 3.8, true);
      addFloatingText(chest.x, chest.y - 26, `+${chest.goldValue} Altın Sandık!`, '#FDE047');

      const alreadyOpened = (saveRef.current.openedCaveChestIds ?? []).includes(chest.id);
      if (alreadyOpened) return;

      const isBossOrFirst =
        chest.tier === 'BOSS' ||
        active.cave.chests.filter((c) => c.opened).length === 1;

      if (onlineActiveRef.current) {
        onlineManagerRef.current?.submitLocalCommand({
          type: 'cmd:cave_interact',
          caveId: active.cave.caveId,
          targetKind: 'CHEST',
          targetId: chest.id,
        });
        return;
      }

      commitSave((prev) => {
        const opened = prev.openedCaveChestIds ?? [];
        if (opened.includes(chest.id)) return prev;
        return {
          ...prev,
          gold: prev.gold + chest.goldValue,
          totalGoldEarned: prev.totalGoldEarned + chest.goldValue,
          openedCaveChestIds: [...opened, chest.id],
          cavesExploredCount:
            (prev.cavesExploredCount ?? 0) + (isBossOrFirst ? 1 : 0),
        };
      });
    },
    [addFloatingText, commitSave, spawnParticles]
  );

  const claimCaveWeaponAltar = useCallback(() => {
    const sim = simRef.current;
    const active = sim.activeCave;
    const altar = active?.cave.weaponAltar;
    if (!active || !altar || altar.claimed) return;
    altar.claimed = true;
    const def = WEAPONS[altar.weaponId];
    soundEngine.playWeaponPickup();
    spawnParticles(altar.x, altar.y, 24, def.color, 'GOLD', 145, 4.2, true);
    addFloatingText(
      altar.x,
      altar.y - 30,
      `Gizli Silah: ${def.name}!`,
      '#C084FC'
    );

    if (onlineActiveRef.current) {
      onlineManagerRef.current?.submitLocalCommand({
        type: 'cmd:cave_interact',
        caveId: active.cave.caveId,
        targetKind: 'ALTAR',
        targetId: altar.id,
      });
      return;
    }

    if (def.kind === 'RANGED' && def.magSize) {
      simRef.current.weaponAmmo[altar.weaponId] = def.magSize;
    }
    commitSave((prev) => {
      const nextLoadout = applyWeaponAcquire(prev, altar.weaponId, 'PICKUP');
      return {
        ...prev,
        gold: prev.gold + 40,
        totalGoldEarned: prev.totalGoldEarned + 40,
        openedCaveChestIds: (prev.openedCaveChestIds ?? []).includes(altar.id)
          ? prev.openedCaveChestIds ?? []
          : [...(prev.openedCaveChestIds ?? []), altar.id],
        unlockedWeapons: nextLoadout.unlockedWeapons,
        weaponSlots: nextLoadout.weaponSlots,
        equippedWeapon: nextLoadout.equippedWeapon,
      };
    });
  }, [addFloatingText, commitSave, spawnParticles]);

  const startOfflineArenaWave = useCallback(
    (island: Island, wave: number) => {
      if (!island.arenaCenter) return;
      const sim = simRef.current;
      const cx = island.arenaCenter.x;
      const cy = island.arenaCenter.y;
      const count = wave === 1 ? 3 : wave === 2 ? 4 : 4;
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2 + wave * 0.45;
        const r = 135 * U2M;
        const isBoss = wave === 3 && i === 0;
        const tier: 1 | 2 | 3 = wave === 1 ? 1 : wave === 2 ? 2 : 3;
        const stats = getIslandArmyStats(tier);
        const maxHp = isBoss ? Math.round(stats.hp * 2.1) : stats.hp;
        sim.islandEnemies.push({
          id: `arena_wave_${wave}_${Date.now()}_${i}`,
          islandId: island.id,
          factionId: 'CORSAIR',
          squadId: null,
          squadColor: isBoss ? '#F97316' : '#EF4444',
          role: isBoss ? 'LEADER' : 'FLANKER',
          combatStyle: wave >= 2 && i === count - 1 ? 'RANGED' : 'MELEE',
          formationOffset: { x: 0, y: 0 },
          x: wrapWorldX(cx + Math.cos(a) * r),
          y: clampWorldY(cy + Math.sin(a) * r),
          tier,
          angle: a + Math.PI,
          hp: maxHp,
          maxHp,
          alerted: true,
          lastAttackTime: 0,
          hitFlashTime: -1000,
          walkPhase: i * 0.7,
          patrolCenter: { x: cx, y: cy },
          patrolAngle: a,
          attackSwingTime: 0,
        });
      }
      soundEngine.playArenaBell();
      addFloatingText(
        cx,
        cy - 44 * U2M,
        settingsRef.current.language === 'en'
          ? `Arena Wave ${wave}/3!`
          : `Arena Dalgası ${wave}/3!`,
        '#F97316'
      );
    },
    [addFloatingText]
  );

  const handlePrimaryInteract = useCallback(() => {
    if (phaseRef.current !== 'PLAYING' || modalRef.current !== 'NONE') return;
    const sim = simRef.current;

    if (sim.activeCave) {
      const cave = sim.activeCave.cave;
      const px = sim.activeCave.playerX;
      const py = sim.activeCave.playerY;
      const nearChest = cave.chests.find((c) => !c.opened && dist(px, py, c.x, c.y) <= 46);
      if (nearChest) {
        openCaveChest(nearChest);
        return;
      }
      if (
        cave.weaponAltar &&
        !cave.weaponAltar.claimed &&
        dist(px, py, cave.weaponAltar.x, cave.weaponAltar.y) <= 46
      ) {
        claimCaveWeaponAltar();
        return;
      }
      if (dist(px, py, cave.exitPos.x, cave.exitPos.y) <= 50) {
        exitCave(false);
        return;
      }
      return;
    }

    if (!sim.isSailing) {
      const standing = findStandingIsland(sim.playerX, sim.playerY);
      if (standing?.caves) {
        const nearEnt = standing.caves.find((c) => worldDistance(sim.playerX, sim.playerY, c.x, c.y) <= 46 * U2M);
        if (nearEnt) {
          enterCave(standing, nearEnt);
          return;
        }
      }
      if (
        !onlineActiveRef.current &&
        !sim.arenaChallenge?.active &&
        standing?.specialZone === 'ARENA' &&
        standing.arenaCenter &&
        worldDistance(sim.playerX, sim.playerY, standing.arenaCenter.x, standing.arenaCenter.y) <= 185 * U2M
      ) {
        sim.arenaChallenge = {
          active: true,
          islandId: standing.id,
          centerX: standing.arenaCenter.x,
          centerY: standing.arenaCenter.y,
          wave: 1,
          totalWaves: 3,
        };
        startOfflineArenaWave(standing, 1);
        return;
      }
    }

    handleToggleBoat();
  }, [
    claimCaveWeaponAltar,
    enterCave,
    exitCave,
    findStandingIsland,
    handleToggleBoat,
    openCaveChest,
    startOfflineArenaWave,
  ]);

  const handleRadar = useCallback(() => {
    if (phaseRef.current !== 'PLAYING' || modalRef.current !== 'NONE') return;
    const sim = simRef.current;
    const now = performance.now();
    const relicBonuses = getRelicSetBonuses(saveRef.current.collectedRelicIds ?? []);
    const cooldown = getRadarCooldownMs(saveRef.current.upgrades.radarLevel) * relicBonuses.cooldownMult;
    if (now - sim.lastRadarTime < cooldown) return;
    sim.lastRadarTime = now;
    markTutorialStep('tut_radar');

    const px = sim.isSailing ? sim.boatX : sim.playerX;
    const py = sim.isSailing ? sim.boatY : sim.playerY;
    const radarLevel = saveRef.current.upgrades.radarLevel;
    const petRangeMult = saveRef.current.activePet === 'PARROT' ? 1.25 : 1;
    const maxRange = (1100 + (radarLevel - 1) * 350) * petRangeMult * U2M;
    const openedSet = new Set(saveRef.current.openedTreasureIds);

    const nearbyIslands = worldManagerRef.current.getVisibleIslands(px, py, 2);
    const standingIsland = !sim.isSailing ? findStandingIsland(px, py) : null;

    let closestDist = Infinity;
    let closestAngle: number | null = null;

    const candidates = standingIsland ? [standingIsland] : nearbyIslands;
    for (const isl of candidates) {
      for (const tr of isl.treasures) {
        if (openedSet.has(tr.id)) continue;
        const d = worldDistance(px, py, tr.x, tr.y);
        if (d < closestDist && d <= maxRange) {
          closestDist = d;
          closestAngle = Math.atan2(tr.y - py, shortestWorldDeltaX(px, tr.x));
        }
      }
    }

    if (closestAngle === null && standingIsland) {
      for (const isl of nearbyIslands) {
        for (const tr of isl.treasures) {
          if (openedSet.has(tr.id)) continue;
          const d = worldDistance(px, py, tr.x, tr.y);
          if (d < closestDist && d <= maxRange) {
            closestDist = d;
            closestAngle = Math.atan2(tr.y - py, shortestWorldDeltaX(px, tr.x));
          }
        }
      }
    }

    let heat: HeatTier = 'NONE';
    let label = settingsRef.current.language === 'en' ? 'No treasure nearby' : 'Yakında hazine yok';
    if (closestAngle !== null) {
      if (closestDist <= 85 * U2M) {
        heat = 'HOT';
        label = settingsRef.current.language === 'en' ? 'Very Hot! Dig Here' : 'Çok Sıcak! Burayı Kaz';
      } else if (closestDist <= 220 * U2M) {
        heat = 'WARM';
        label = settingsRef.current.language === 'en' ? 'Warm' : 'Sıcak';
      } else if (closestDist <= 460 * U2M) {
        heat = 'COOL';
        label = settingsRef.current.language === 'en' ? 'Cool' : 'Ilık';
      } else {
        heat = 'COLD';
        label = settingsRef.current.language === 'en' ? 'Cold' : 'Soğuk';
      }
    }

    soundEngine.playRadarPing(heat);
    sim.radarPulses.push({
      x: px,
      y: py,
      startTime: now,
      maxRadius: Math.min(260, Math.max(130, 120 + radarLevel * 20)) * U2M,
      heat,
      targetAngle: closestAngle,
      showDirection: radarLevel >= 2,
    });

    setLastRadar({
      heat,
      label,
      distance: closestAngle !== null ? closestDist : null,
      angle: closestAngle,
      timestamp: Date.now(),
    });
  }, [findStandingIsland, markTutorialStep]);

  const handleTriggerAbility = useCallback(() => {
    if (phaseRef.current !== 'PLAYING' || modalRef.current !== 'NONE') return;
    const sim = simRef.current;
    const now = performance.now();
    const relicBonuses = getRelicSetBonuses(saveRef.current.collectedRelicIds ?? []);
    const cd = ABILITY_BASE_COOLDOWN_MS * relicBonuses.cooldownMult;
    if (now - sim.lastAbilityTime < cd) return;

    sim.lastAbilityTime = now;
    sim.abilityAuraUntilMs = now + 6000;
    sim.screenShake = Math.max(sim.screenShake, 2.5);
    soundEngine.playAbilityOrder();

    const isEn = settingsRef.current.language === 'en';
    if (sim.isSailing) {
      const maxHp = getMaxBoatHp(saveRef.current.upgrades.boatLevel);
      sim.boatHp = Math.min(maxHp, sim.boatHp + 28);
      sim.boatVx += Math.cos(sim.boatAngle) * 145 * U2M;
      sim.boatVy += Math.sin(sim.boatAngle) * 145 * U2M;
      spawnParticles(sim.boatX, sim.boatY, 16, '#38BDF8', 'WATER', 130, 4, true);
      addFloatingText(
        sim.boatX,
        sim.boatY - 30 * U2M,
        isEn ? 'Full Speed & Repairs!' : 'Tam Yol & Hızlı Onarım!',
        '#6EE7B7'
      );
    } else {
      const maxCapHp = MAX_PLAYER_HP + relicBonuses.extraPlayerMaxHp;
      sim.playerHp = Math.min(maxCapHp, sim.playerHp + 20);
      for (const sol of sim.allySoldiers) {
        if (sol.hp > 0) sol.hp = Math.min(sol.maxHp, sol.hp + sol.maxHp * 0.25);
      }
      spawnParticles(sim.playerX, sim.playerY, 20, '#FBBF24', 'GOLD', 140, 3.8, true);

      // Shockwave area damage around Captain
      const shockDmg = 28 + (saveRef.current.upgrades.crewSkillLevel ?? 1) * 4;
      const shockR = 150 * U2M;
      const nearby = sim.grids.enemyCombat.queryRadius(
        sim.playerX,
        sim.playerY,
        shockR,
        sim.queryBufs.enemy
      );
      for (let i = 0; i < nearby.length; i++) {
        const ie = nearby[i];
        if (ie.hp <= 0) continue;
        const dx = shortestWorldDeltaX(sim.playerX, ie.x);
        const dy = ie.y - sim.playerY;
        const d = Math.hypot(dx, dy);
        if (d <= shockR) {
          ie.hp -= shockDmg;
          ie.hitFlashTime = now;
          ie.alerted = true;
          ensureWarWithFaction(ie.factionId);
          if (d > 0.05) {
            const nx = wrapWorldX(ie.x + (dx / d) * 28 * U2M);
            const ny = clampWorldY(ie.y + (dy / d) * 28 * U2M);
            if (worldMapProvider.isWalkableAt(nx, ny)) {
              ie.x = nx;
              ie.y = ny;
            }
          }
          addFloatingText(ie.x, ie.y - 20 * U2M, `-${shockDmg}`, '#FDE047', false);
          if (ie.hp <= 0) recordEnemyDefeat(ie, now);
        }
      }
      for (let i = sim.islandEnemies.length - 1; i >= 0; i--) {
        if (sim.islandEnemies[i].hp <= 0) {
          sim.islandEnemies[i] = sim.islandEnemies[sim.islandEnemies.length - 1];
          sim.islandEnemies.pop();
        }
      }
      addFloatingText(
        sim.playerX,
        sim.playerY - 32 * U2M,
        isEn ? 'War Cry! Troops Boosted!' : 'Savaş Emri! Ordu Güçlendi!',
        '#FDE047'
      );
    }
  }, [addFloatingText, ensureWarWithFaction, recordEnemyDefeat, spawnParticles]);

  const handleClaimMilestone = useCallback(
    (milestoneId: string) => {
      const ms = CAMPAIGN_MILESTONES.find((m) => m.id === milestoneId);
      if (!ms) return;
      const s = saveRef.current;
      if ((s.claimedMilestoneIds ?? []).includes(milestoneId)) return;
      const statsInput: CampaignStatsInput = {
        treasuresFoundCount: s.treasuresFoundCount,
        enemiesSunkCount: s.enemiesSunkCount,
        landEnemiesDefeated: s.landEnemiesDefeated,
        discoveredIslandsCount: s.discoveredIslandIds.length,
        conqueredIslandsCount: s.kingdom.conqueredIslandIds.length,
        kingdomFounded: s.kingdom.founded,
        boatLevel: s.upgrades.boatLevel,
        collectedRelicsCount: (s.collectedRelicIds ?? []).length,
        totalGoldEarned: s.totalGoldEarned,
        stormsSurvivedCount: s.stormsSurvivedCount ?? 0,
        soldiersCount: s.kingdom.soldiers.length,
        escortShipCount: s.kingdom.escortShipCount,
      };
      if (!ms.isComplete(statsInput)) return;

      soundEngine.playUpgrade();
      if (onlineActiveRef.current) {
        onlineManagerRef.current?.submitLocalCommand({
          type: 'cmd:claim_milestone',
          milestoneId,
        });
        return;
      }
      commitSave((prev) => ({
        ...prev,
        gold: prev.gold + ms.rewardGold,
        totalGoldEarned: prev.totalGoldEarned + ms.rewardGold,
        claimedMilestoneIds: [...(prev.claimedMilestoneIds ?? []), milestoneId],
      }));
    },
    [commitSave]
  );

  const handleCycleStance = useCallback(() => {
    if (phaseRef.current !== 'PLAYING' || modalRef.current !== 'NONE') return;
    const order: ArmyStance[] = ['CHARGE', 'FOLLOW', 'DEFEND'];
    const cur = saveRef.current.armyStance ?? 'CHARGE';
    const next = order[(order.indexOf(cur) + 1) % order.length];
    soundEngine.playBoatBoard(true);
    const sim = simRef.current;
    const isEn = settingsRef.current.language === 'en';
    const label =
      next === 'FOLLOW'
        ? isEn
          ? 'Army: Follow Captain'
          : 'Ordu Düzeni: Takip'
        : next === 'DEFEND'
        ? isEn
          ? 'Army: Defend Fort'
          : 'Ordu Düzeni: Savunma'
        : isEn
        ? 'Army: Charge!'
        : 'Ordu Düzeni: Saldırı!';
    addFloatingText(
      sim.isSailing ? sim.boatX : sim.playerX,
      (sim.isSailing ? sim.boatY : sim.playerY) - 34 * U2M,
      label,
      '#6EE7B7'
    );
    commitSave((prev) => ({ ...prev, armyStance: next }), onlineActiveRef.current);
  }, [addFloatingText, commitSave]);

  const handleSetArmyStance = useCallback(
    (next: ArmyStance) => {
      commitSave((prev) => ({ ...prev, armyStance: next }), onlineActiveRef.current);
    },
    [commitSave]
  );

  const handleFishAction = useCallback(() => {
    if (phaseRef.current !== 'PLAYING' || modalRef.current !== 'NONE') return;
    const sim = simRef.current;
    const isEn = settingsRef.current.language === 'en';
    const now = performance.now();

    if (sim.fishing.active) {
      if (sim.fishing.bite) {
        const fish = rollCatchFish(
          saveRef.current.upgrades.luckLevel,
          sim.activeWorldEvent?.type === 'TREASURE_TIDE'
        );
        const caughtValue = fish.goldValue;
        soundEngine.playFishingCatch();
        spawnParticles(sim.fishing.x, sim.fishing.y, 16, fish.color, 'GOLD', 120, 3.8, true);
        addFloatingText(
          sim.fishing.x,
          sim.fishing.y - 24 * U2M,
          `${isEn ? fish.nameEn : fish.name} (+${caughtValue}G)`,
          fish.color
        );
        if (fish.goldValue >= 80 && Math.random() < 0.25) {
          grantNextCaptainLog(sim.fishing.x, sim.fishing.y - 44 * U2M);
        }
        sim.fishing.active = false;
        sim.fishing.bite = false;
        if (onlineActiveRef.current) {
          onlineManagerRef.current?.submitLocalCommand({
            type: 'cmd:fish_catch',
            goldValue: caughtValue,
          });
        } else {
          commitSave((prev) => ({
            ...prev,
            gold: prev.gold + caughtValue,
            totalGoldEarned: prev.totalGoldEarned + caughtValue,
            caughtFishCount: (prev.caughtFishCount ?? 0) + 1,
          }));
        }
      } else {
        sim.fishing.active = false;
        addFloatingText(sim.fishing.x, sim.fishing.y - 16 * U2M, isEn ? 'Line Reeled' : 'Olta Çekildi', '#94A3B8');
      }
      return;
    }

    if (sim.isSailing && sim.boatSpeedRatio > 0.28) {
      addFloatingText(
        sim.boatX,
        sim.boatY - 28 * U2M,
        isEn ? 'Slow down to fish!' : 'Olta atmak için yavaşla!',
        '#FCD34D'
      );
      return;
    }

    const baseX = sim.isSailing ? sim.boatX : sim.playerX;
    const baseY = sim.isSailing ? sim.boatY : sim.playerY;
    const castAngle = sim.isSailing ? sim.boatAngle + Math.PI * 0.5 : sim.playerAngle;
    const targetX = wrapWorldX(baseX + Math.cos(castAngle) * 62 * U2M);
    const targetY = clampWorldY(baseY + Math.sin(castAngle) * 62 * U2M);
    const inWater = worldMapProvider.isWaterAt(targetX, targetY) || worldMapProvider.isInlandWaterAt(targetX, targetY);
    if (!inWater) {
      addFloatingText(
        baseX,
        baseY - 26 * U2M,
        isEn ? 'Face open water to cast line!' : 'Olta atmak için denize dön!',
        '#FCD34D'
      );
      return;
    }

    soundEngine.playFishingCast();
    const biteAt = now + 2400 + Math.random() * 2200;
    sim.fishing = {
      active: true,
      x: targetX,
      y: targetY,
      bite: false,
      biteAt,
      expireAt: biteAt + 4200,
    };
    sim.waterRipples.push({ x: targetX, y: targetY, radius: 3 * U2M, maxRadius: 24 * U2M, alpha: 0.9 });
  }, [addFloatingText, commitSave, grantNextCaptainLog, spawnParticles]);

  const isNearTraderDockNow = useCallback((): boolean => {
    const sim = simRef.current;
    if (sim.activeCave) return false;
    const activeCenterX = sim.isSailing ? sim.boatX : sim.playerX;
    const activeCenterY = sim.isSailing ? sim.boatY : sim.playerY;
    const shipSpec = getShipClass(saveRef.current.upgrades.boatLevel);
    const dockRangeM = (115 + (shipSpec.hullRadius - 20)) * U2M;
    const visible = worldManagerRef.current.getVisibleIslands(activeCenterX, activeCenterY, 1);
    if (
      visible.some(
        (isl) =>
          isl.traderDock &&
          worldDistance(activeCenterX, activeCenterY, isl.traderDock.x, isl.traderDock.y) <= dockRangeM
      )
    ) {
      return true;
    }
    return worldMapProvider
      .getWorldPorts()
      .some((p) => worldDistance(activeCenterX, activeCenterY, p.x, p.y) <= dockRangeM);
  }, []);

  const handleUseRepairKit = useCallback(() => {
    if ((saveRef.current.repairKits ?? 0) <= 0) return;
    const sim = simRef.current;
    const maxBoat = getMaxBoatHp(saveRef.current.upgrades.boatLevel);
    const relicB = getRelicSetBonuses(saveRef.current.collectedRelicIds ?? []);
    const maxCap = MAX_PLAYER_HP + relicB.extraPlayerMaxHp;
    if (sim.boatHp >= maxBoat && sim.playerHp >= maxCap) {
      addFloatingText(
        sim.isSailing ? sim.boatX : sim.playerX,
        (sim.isSailing ? sim.boatY : sim.playerY) - 28 * U2M,
        settingsRef.current.language === 'en' ? 'HP is already full!' : 'Gemi ve Kaptan tam can!',
        '#FCD34D'
      );
      return;
    }
    soundEngine.playUpgrade();
    spawnParticles(
      sim.isSailing ? sim.boatX : sim.playerX,
      sim.isSailing ? sim.boatY : sim.playerY,
      16,
      '#34D399',
      'GOLD',
      110,
      3.5,
      true
    );
    addFloatingText(
      sim.isSailing ? sim.boatX : sim.playerX,
      (sim.isSailing ? sim.boatY : sim.playerY) - 28 * U2M,
      '+75 Gemi · +40 Kaptan Canı!',
      '#6EE7B7'
    );
    if (onlineActiveRef.current) {
      sim.boatHp = Math.min(maxBoat, sim.boatHp + 75);
      sim.playerHp = Math.min(maxCap, sim.playerHp + 40);
      onlineManagerRef.current?.submitLocalCommand({ type: 'cmd:use_repair_kit' });
      return;
    }
    sim.boatHp = Math.min(maxBoat, sim.boatHp + 75);
    sim.playerHp = Math.min(maxCap, sim.playerHp + 40);
    commitSave((prev) => ({
      ...prev,
      repairKits: Math.max(0, (prev.repairKits ?? 1) - 1),
      boatHp: Math.round(sim.boatHp),
      playerHp: Math.round(sim.playerHp),
    }));
  }, [addFloatingText, commitSave, spawnParticles]);

  const handleCraftRepairKit = useCallback(() => {
    const s = saveRef.current;
    const hasRes = (s.wood ?? 0) >= 2 && (s.iron ?? 0) >= 1;
    if (!hasRes && getAvailableGold() < 60) return;
    if (onlineActiveRef.current) {
      if (!canSubmitOnlinePurchase()) return;
      soundEngine.playUpgrade();
      onlineManagerRef.current?.submitLocalCommand({ type: 'cmd:craft_repair_kit' });
      return;
    }
    if (!hasRes) {
      reserveGoldSpend(60);
    }
    soundEngine.playUpgrade();
    commitSave((prev) => {
      if ((prev.wood ?? 0) >= 2 && (prev.iron ?? 0) >= 1) {
        return {
          ...prev,
          wood: (prev.wood ?? 0) - 2,
          iron: (prev.iron ?? 0) - 1,
          repairKits: (prev.repairKits ?? 0) + 1,
        };
      }
      if (prev.gold >= 60) {
        return {
          ...prev,
          gold: prev.gold - 60,
          repairKits: (prev.repairKits ?? 0) + 1,
        };
      }
      return prev;
    });
  }, [canSubmitOnlinePurchase, commitSave, getAvailableGold, reserveGoldSpend]);

  const handleSellResources = useCallback(() => {
    if (!isNearTraderDockNow()) return;
    const w = saveRef.current.wood ?? 0;
    const ir = saveRef.current.iron ?? 0;
    const total = w * 12 + ir * 18;
    if (total <= 0) return;
    soundEngine.playSellCoins();
    if (onlineActiveRef.current) {
      onlineManagerRef.current?.submitLocalCommand({ type: 'cmd:sell_resources' });
      return;
    }
    commitSave((prev) => ({
      ...prev,
      wood: 0,
      iron: 0,
      gold: prev.gold + total,
      totalGoldEarned: prev.totalGoldEarned + total,
    }));
  }, [commitSave, isNearTraderDockNow]);

  const handleAdoptPet = useCallback(
    (petId: PetId) => {
      const def = PET_DEFS.find((p) => p.id === petId);
      if (!def) return;
      const owned = saveRef.current.ownedPets ?? [];
      if (owned.includes(petId) || getAvailableGold() < def.cost) return;
      if (onlineActiveRef.current) {
        if (!canSubmitOnlinePurchase()) return;
        soundEngine.playUpgrade();
        onlineManagerRef.current?.submitLocalCommand({ type: 'cmd:adopt_pet', petId });
        return;
      }
      reserveGoldSpend(def.cost);
      soundEngine.playUpgrade();
      commitSave((prev) => {
        if ((prev.ownedPets ?? []).includes(petId) || prev.gold < def.cost) return prev;
        return {
          ...prev,
          gold: prev.gold - def.cost,
          ownedPets: [...(prev.ownedPets ?? []), petId],
          activePet: petId,
        };
      });
    },
    [canSubmitOnlinePurchase, commitSave, getAvailableGold, reserveGoldSpend]
  );

  const handleEquipPet = useCallback(
    (petId: PetId | null) => {
      soundEngine.playBoatBoard(true);
      if (onlineActiveRef.current) {
        onlineManagerRef.current?.submitLocalCommand({ type: 'cmd:equip_pet', petId });
        return;
      }
      commitSave((prev) => ({ ...prev, activePet: petId }));
    },
    [commitSave]
  );

  const handleBuildFortTurret = useCallback(
    (islandId: string) => {
      if (onlineActiveRef.current) return;
      const s = saveRef.current;
      const turrets = s.fortTurretIslandIds ?? [];
      if (turrets.includes(islandId)) return;
      if ((s.wood ?? 0) < 2 || (s.iron ?? 0) < 1 || getAvailableGold() < 80) return;
      reserveGoldSpend(80);
      soundEngine.playUpgrade();
      commitSave((prev) => {
        const curTurrets = prev.fortTurretIslandIds ?? [];
        if (
          curTurrets.includes(islandId) ||
          (prev.wood ?? 0) < 2 ||
          (prev.iron ?? 0) < 1 ||
          prev.gold < 80
        ) {
          return prev;
        }
        return {
          ...prev,
          wood: (prev.wood ?? 0) - 2,
          iron: (prev.iron ?? 0) - 1,
          gold: prev.gold - 80,
          fortTurretIslandIds: [...curTurrets, islandId],
        };
      });
    },
    [commitSave, getAvailableGold, reserveGoldSpend]
  );

  const buildSyncedOfflineSave = useCallback((): SaveData => {
    const sim = simRef.current;
    return {
      ...saveRef.current,
      worldTimeSec: sim.worldTimeSec,
      playTimeSec: sim.playTimeSec,
      harvestedNodeIds: Array.from(sim.harvestedNodeIds).slice(-300),
      boatHp: Math.round(sim.boatHp),
      playerHp: Math.round(sim.playerHp),
      kingdom: {
        ...saveRef.current.kingdom,
        soldiers: sim.allySoldiers.map((sol) => ({
          id: sol.id,
          type: sol.type,
          hp: Math.max(1, Math.round(sol.hp)),
          maxHp: sol.maxHp,
        })),
        escortShipCount: sim.allyShips.length,
      },
      player: {
        x: sim.playerX,
        y: sim.playerY,
        angle: sim.playerAngle,
        isSailing: sim.isSailing,
      },
      boat: {
        x: sim.boatX,
        y: sim.boatY,
        angle: sim.boatAngle,
      },
    };
  }, []);

  const handleQuickSave = useCallback(() => {
    if (onlineActiveRef.current) return;
    const snap = buildSyncedOfflineSave();
    saveRef.current = snap;
    setSave(snap);
    persistSaveData(snap);
    saveToSlot(1, snap);
    soundEngine.playSellCoins();
    const sim = simRef.current;
    addFloatingText(
      sim.isSailing ? sim.boatX : sim.playerX,
      (sim.isSailing ? sim.boatY : sim.playerY) - 34 * U2M,
      settingsRef.current.language === 'en' ? 'Quick Saved!' : 'Hızlı Kayıt Alındı!',
      '#6EE7B7'
    );
  }, [addFloatingText, buildSyncedOfflineSave]);

  const handleSaveToSlot = useCallback(
    (slot: number) => {
      if (onlineActiveRef.current) return;
      const snap = buildSyncedOfflineSave();
      saveRef.current = snap;
      setSave(snap);
      persistSaveData(snap);
      saveToSlot(slot, snap);
      soundEngine.playSellCoins();
    },
    [buildSyncedOfflineSave]
  );

  const applyOfflineLoadedSave = useCallback(
    (loaded: SaveData) => {
      worldManagerRef.current.setOnlineMode(false);
      worldManagerRef.current.setSeed(loaded.worldSeed);
      worldManagerRef.current.setLuckLevel(loaded.upgrades.luckLevel);
      saveRef.current = loaded;
      setSave(loaded);
      persistSaveData(loaded);
      setHasSavedProgress(true);
      applySaveSnapshotToSim(loaded, true);
      simRef.current.activeWorldEvent = null;
      setActiveWorldEvent(null);
      setLastRadar(null);
    },
    [applySaveSnapshotToSim]
  );

  const handleLoadFromSlot = useCallback(
    (slot: number) => {
      if (onlineActiveRef.current) return;
      const loaded = loadFromSlot(slot);
      if (!loaded) return;
      applyOfflineLoadedSave(loaded);
      soundEngine.playUpgrade();
      setActiveModal('NONE');
    },
    [applyOfflineLoadedSave]
  );

  const handleStartWithSeed = useCallback(
    (seed: number) => {
      if (onlineActiveRef.current) return;
      clearRenderCaches();
      const fresh = createInitialSave(seed);
      worldManagerRef.current.setOnlineMode(false);
      worldManagerRef.current.setSeed(fresh.worldSeed);
      worldManagerRef.current.setLuckLevel(1);
      const spawn = worldMapProvider.pickRandomCoastalSpawn(fresh.worldSeed);
      const sx = Math.floor(wrapWorldX(spawn.playerX) / WORLD_CONFIG.REGION_SIZE_METERS);
      const sy = Math.floor(clampWorldY(spawn.playerY) / WORLD_CONFIG.REGION_SIZE_METERS);
      fresh.discoveredIslandIds = [`island_${sx}_${sy}`];
      fresh.player.x = spawn.playerX;
      fresh.player.y = spawn.playerY;
      fresh.player.angle = spawn.coastAngle;
      fresh.boat.x = spawn.boatX;
      fresh.boat.y = spawn.boatY;
      fresh.boat.angle = spawn.boatAngle;
      applyOfflineLoadedSave(fresh);
      setActiveModal('NONE');
    },
    [applyOfflineLoadedSave]
  );

  const handleExportSave = useCallback(() => {
    const snap = buildSyncedOfflineSave();
    return JSON.stringify(snap, null, 2);
  }, [buildSyncedOfflineSave]);

  const handleImportSave = useCallback(
    (jsonStr: string): boolean => {
      if (onlineActiveRef.current) return false;
      try {
        const parsed = normalizeSaveData(JSON.parse(jsonStr));
        if (!parsed) return false;
        applyOfflineLoadedSave(parsed);
        soundEngine.playUpgrade();
        return true;
      } catch {
        return false;
      }
    },
    [applyOfflineLoadedSave]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const code = e.code;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        return;
      }

      simRef.current.keys.add(code);

      if (code === 'Escape') {
        if (activeModal !== 'NONE') {
          setActiveModal('NONE');
        } else if (phaseRef.current === 'PLAYING') {
          setActiveModal('SETTINGS');
        }
        return;
      }
      if (phaseRef.current !== 'PLAYING') return;

      if (code === 'F5' && !onlineActiveRef.current) {
        e.preventDefault();
        handleQuickSave();
        return;
      }

      const kb = settingsRef.current.keybindings;
      if (code === kb.map) {
        setActiveModal((prev) => (prev === 'MAP' ? 'NONE' : 'MAP'));
        return;
      }
      if (code === kb.shop) {
        setActiveModal((prev) => (prev === 'SHOP' ? 'NONE' : 'SHOP'));
        return;
      }
      if (code === kb.kingdom) {
        setActiveModal((prev) => (prev === 'KINGDOM' ? 'NONE' : 'KINGDOM'));
        return;
      }
      if (code === kb.journal) {
        setActiveModal((prev) => (prev === 'JOURNAL' ? 'NONE' : 'JOURNAL'));
        return;
      }
      if (modalRef.current !== 'NONE') return;

      if (code === kb.digOrFire || code === 'Space') {
        e.preventDefault();
        if (simRef.current.isSailing) handleFireCannons();
        else handleDig();
      } else if (code === kb.attack) {
        handleAttackLand();
      } else if (code === kb.reload) {
        handleReloadWeapon();
      } else if (code === kb.switchWeapon) {
        handleSwitchWeapon(1);
      } else if (code === 'Digit1' && !Object.values(kb).includes('Digit1')) {
        handleSelectWeaponSlot(0);
      } else if (code === 'Digit2' && !Object.values(kb).includes('Digit2')) {
        handleSelectWeaponSlot(1);
      } else if (code === kb.boat) {
        handlePrimaryInteract();
      } else if (code === kb.radar) {
        handleRadar();
      } else if (code === kb.ability) {
        handleTriggerAbility();
      } else if (code === kb.fish) {
        handleFishAction();
      } else if (code === kb.stance) {
        handleCycleStance();
      } else if (code === kb.repair) {
        handleUseRepairKit();
      } else if (code === kb.chat && onlineActiveRef.current) {
        setChatOpen((prev) => !prev);
      } else if (code === kb.voiceMute && onlineActiveRef.current) {
        handleToggleVoiceMute();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      simRef.current.keys.delete(e.code);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    activeModal,
    handleAttackLand,
    handleCycleStance,
    handleDig,
    handleFireCannons,
    handleFishAction,
    handlePrimaryInteract,
    handleQuickSave,
    handleRadar,
    handleReloadWeapon,
    handleSelectWeaponSlot,
    handleSwitchWeapon,
    handleToggleVoiceMute,
    handleTriggerAbility,
    handleUseRepairKit,
  ]);

  // Main 60fps Loop
  useEffect(() => {
    const prefetch = () => {
      loadMapModal().catch(() => {});
      loadShopModal().catch(() => {});
      loadKingdomModal().catch(() => {});
      loadJournalModal().catch(() => {});
      loadOnlineLobbyModal().catch(() => {});
    };
    const timer = window.setTimeout(prefetch, 2500);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const box = entries[entries.length - 1]?.contentRect;
      if (box) canvasCssSizeRef.current = { width: box.width, height: box.height };
    });
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      canvasCssSizeRef.current = null;
    };
  }, []);

  useEffect(() => {
    const ctx: GameContext = {
      gameRef: simRef,
      saveRef,
      canvasRef,
      canvasCssSizeRef,
      prevHudStateRef,
      perfGovRef,
      worldManagerRef,
      remotePlayersRef,
      onlineProjectilesRef,
      activeEmotesRef,
      lastPoseSendRef,
      lastArmyPoseSendRef,
      lastVoiceProxUpdateRef,
      lastClaimSentRef,
      lastDisembarkScanAtRef,
      cachedDisembarkSpotRef,
      getSettings: () => settingsRef.current,
      getPhase: () => phaseRef.current,
      getModal: () => modalRef.current,
      isLandscapeGateOpen: () => landscapeGateOpenRef.current,
      isCoarseDevice: () => isCoarseDeviceRef.current,
      hasTouchControls: () => hasTouchControlsRef.current,
      getHudLayout: () => hudLayoutRef.current,
      getIdentity: () => identityRef.current,
      isOnlineActive: () => onlineActiveRef.current,
      getOnlineManager: () => onlineManagerRef.current,
      getOnlineRoomInfo: () => onlineRoomInfoRef.current,
      getOnlineIslandOwners: () => onlineIslandOwnersRef.current,
      getOnlineOwnersForRender: () => onlineOwnersForRenderRef.current,
      getOnlineAtWarSet: () => onlineAtWarSetRef.current,
      getRemoteCaveTargets: () => remoteCaveTargetsRef.current,
      getOnlineCaveProjectiles: () => onlineCaveProjectilesRef.current,
      getVoiceManager: () => voiceManagerRef.current,
      getVoiceActiveSpeakers: () => voiceActiveSpeakersRef.current,
      setHudState,
      setActiveWorldEvent,
      addFloatingText,
      spawnParticles,
      commitSave,
      ensureWarWithFaction,
      findStandingIsland,
      findBestDisembarkSpot,
      recordEnemyDefeat,
      grantNextCaptainLog,
      isSiegeableEnemyFort,
      getOrInitFortWall,
      damageFortWall,
      fireBroadside,
      exitCave,
      startOfflineArenaWave,
    };
    const loop = createGameLoop(ctx);
    loop.start();
    return () => loop.stop();
  }, [
    addFloatingText,
    commitSave,
    damageFortWall,
    ensureWarWithFaction,
    exitCave,
    findBestDisembarkSpot,
    findStandingIsland,
    fireBroadside,
    getOrInitFortWall,
    grantNextCaptainLog,
    isSiegeableEnemyFort,
    recordEnemyDefeat,
    spawnParticles,
    startOfflineArenaWave,
  ]);

  const handleSellItem = useCallback(
    (uid: string) => {
      if (!isNearTraderDockNow()) return;
      const item = saveRef.current.bag.find((b) => b.uid === uid);
      if (!item) return;
      soundEngine.playSellCoins();
      if (onlineActiveRef.current) {
        onlineManagerRef.current?.submitLocalCommand({ type: 'cmd:sell_item', uid });
        return;
      }
      commitSave((prev) => ({
        ...prev,
        gold: prev.gold + item.value,
        totalGoldEarned: prev.totalGoldEarned + item.value,
        bag: prev.bag.filter((b) => b.uid !== uid),
      }));
    },
    [commitSave, isNearTraderDockNow]
  );

  const handleSellAll = useCallback(() => {
    if (!isNearTraderDockNow() || saveRef.current.bag.length === 0) return;
    const total = saveRef.current.bag.reduce((sum, i) => sum + i.value, 0);
    soundEngine.playSellCoins();
    markTutorialStep('tut_shop');
    if (onlineActiveRef.current) {
      onlineManagerRef.current?.submitLocalCommand({ type: 'cmd:sell_all' });
      return;
    }
    commitSave((prev) => ({
      ...prev,
      gold: prev.gold + total,
      totalGoldEarned: prev.totalGoldEarned + total,
      bag: [],
    }));
  }, [commitSave, isNearTraderDockNow, markTutorialStep]);

  const handleBuyUpgrade = useCallback(
    (key: UpgradeKey) => {
      if (!isNearTraderDockNow()) return;
      const def = UPGRADE_DEFS.find((d) => d.key === key);
      if (!def) return;
      const currentLvl = saveRef.current.upgrades[key] ?? 1;
      if (currentLvl >= def.maxLevel) return;
      const cost = getUpgradeCost(def, currentLvl);
      if (getAvailableGold() < cost) return;

      markTutorialStep('tut_shop');
      if (onlineActiveRef.current) {
        if (!canSubmitOnlinePurchase()) return;
        soundEngine.playUpgrade();
        onlineManagerRef.current?.submitLocalCommand({ type: 'cmd:buy_upgrade', key });
        return;
      }
      reserveGoldSpend(cost);
      soundEngine.playUpgrade();
      if (key === 'boatLevel') {
        simRef.current.boatHp = getMaxBoatHp(currentLvl + 1);
      }

      commitSave((prev) => {
        const prevLvl = prev.upgrades[key] ?? 1;
        if (prevLvl >= def.maxLevel) return prev;
        const prevCost = getUpgradeCost(def, prevLvl);
        if (prev.gold < prevCost) return prev;
        const nextUpgrades = {
          ...prev.upgrades,
          [key]: prevLvl + 1,
        };
        const nextBoatHp =
          key === 'boatLevel' ? getMaxBoatHp(nextUpgrades.boatLevel) : simRef.current.boatHp;
        if (key === 'boatLevel') {
          simRef.current.boatHp = nextBoatHp;
        }
        return {
          ...prev,
          gold: prev.gold - prevCost,
          boatHp: Math.round(nextBoatHp),
          upgrades: nextUpgrades,
        };
      });
    },
    [canSubmitOnlinePurchase, commitSave, getAvailableGold, isNearTraderDockNow, markTutorialStep, reserveGoldSpend]
  );

  const handleFoundKingdom = useCallback(
    (name: string, bannerColor: string) => {
      if (saveRef.current.kingdom.founded || getAvailableGold() < KINGDOM_COSTS.FOUND_KINGDOM) return;
      if (onlineActiveRef.current) {
        if (!canSubmitOnlinePurchase()) return;
        soundEngine.playConquestFanfare();
        markTutorialStep('tut_kingdom');
        addFloatingText(
          simRef.current.isSailing ? simRef.current.boatX : simRef.current.playerX,
          (simRef.current.isSailing ? simRef.current.boatY : simRef.current.playerY) - 34,
          `${name} İlan Edildi!`,
          '#34D399'
        );
        onlineManagerRef.current?.submitLocalCommand({
          type: 'cmd:found_kingdom',
          name,
          bannerColor,
        });
        return;
      }
      reserveGoldSpend(KINGDOM_COSTS.FOUND_KINGDOM);
      soundEngine.playConquestFanfare();
      markTutorialStep('tut_kingdom');
      addFloatingText(
        simRef.current.isSailing ? simRef.current.boatX : simRef.current.playerX,
        (simRef.current.isSailing ? simRef.current.boatY : simRef.current.playerY) - 34,
        `${name} İlan Edildi!`,
        '#34D399'
      );
      commitSave((prev) => {
        if (prev.kingdom.founded || prev.gold < KINGDOM_COSTS.FOUND_KINGDOM) return prev;
        return {
          ...prev,
          gold: prev.gold - KINGDOM_COSTS.FOUND_KINGDOM,
          kingdom: {
            ...prev.kingdom,
            founded: true,
            name,
            bannerColor,
          },
        };
      });
    },
    [addFloatingText, canSubmitOnlinePurchase, commitSave, getAvailableGold, markTutorialStep, reserveGoldSpend]
  );

  const handleRecruitSoldier = useCallback(
    (type: SoldierType, count = 1) => {
      const spec = SOLDIER_SPECS[type];
      if (!spec) return;
      const k = saveRef.current.kingdom;
      const actualCount = Number.isFinite(count) ? Math.max(1, Math.floor(count)) : 1;
      const totalCost = spec.cost * actualCount;
      if (!k.founded || getAvailableGold() < totalCost) return;

      if (onlineActiveRef.current) {
        if (!canSubmitOnlinePurchase()) return;
        soundEngine.playUpgrade();
        onlineManagerRef.current?.submitLocalCommand({
          type: 'cmd:recruit_soldier',
          soldierType: type,
          count: actualCount,
        });
        return;
      }

      reserveGoldSpend(totalCost);
      soundEngine.playUpgrade();

      const armyLevel = Math.max(1, k.armyLevel || 1);
      const { hpMult } = getSoldierPowerMultiplier(armyLevel);
      const scaledHp = Math.round(spec.maxHp * hpMult);
      const baseX = simRef.current.isSailing ? simRef.current.boatX : simRef.current.playerX;
      const baseY = simRef.current.isSailing ? simRef.current.boatY : simRef.current.playerY;

      const addedRoster: { id: string; type: SoldierType; hp: number; maxHp: number }[] = [];
      const addedSimSoldiers: AllySoldier[] = [];
      const stamp = Date.now();
      for (let i = 0; i < actualCount; i++) {
        const id = `sol_${stamp}_${i}_${Math.random().toString(36).slice(2, 6)}`;
        const angle = Math.random() * Math.PI * 2;
        const radius = (24 + Math.random() * 28) * U2M;
        addedSimSoldiers.push({
          id,
          type,
          hp: scaledHp,
          maxHp: scaledHp,
          x: wrapWorldX(baseX + Math.cos(angle) * radius),
          y: clampWorldY(baseY + Math.sin(angle) * radius),
          angle: simRef.current.playerAngle,
          lastAttackTime: 0,
          hitFlashTime: -1000,
          walkPhase: Math.random() * Math.PI * 2,
          attackSwingTime: 0,
        });
        addedRoster.push({ id, type, hp: scaledHp, maxHp: scaledHp });
      }

      commitSave((prev) => {
        if (!prev.kingdom.founded || prev.gold < totalCost) return prev;
        const prevArmyLevel = Math.max(1, prev.kingdom.armyLevel || 1);
        const { hpMult: prevHpMult } = getSoldierPowerMultiplier(prevArmyLevel);
        const prevScaledHp = Math.round(spec.maxHp * prevHpMult);
        const finalRoster =
          prevScaledHp === scaledHp
            ? addedRoster
            : addedRoster.map((s) => ({ ...s, hp: prevScaledHp, maxHp: prevScaledHp }));
        return {
          ...prev,
          gold: prev.gold - totalCost,
          kingdom: {
            ...prev.kingdom,
            soldiers: [...prev.kingdom.soldiers, ...finalRoster],
          },
        };
      });

      const idSet = new Set(simRef.current.allySoldiers.map((s) => s.id));
      for (const sol of addedSimSoldiers) {
        if (!idSet.has(sol.id)) {
          simRef.current.allySoldiers.push(sol);
        }
      }
    },
    [canSubmitOnlinePurchase, commitSave, getAvailableGold, reserveGoldSpend]
  );

  const handleUpgradeArmy = useCallback(() => {
    const k = saveRef.current.kingdom;
    const curLevel = Math.max(1, k.armyLevel || 1);
    const cost = getArmyUpgradeCost(curLevel);
    if (!k.founded || curLevel >= MAX_ARMY_LEVEL || getAvailableGold() < cost) return;

    if (onlineActiveRef.current) {
      if (!canSubmitOnlinePurchase()) return;
      soundEngine.playUpgrade();
      onlineManagerRef.current?.submitLocalCommand({ type: 'cmd:upgrade_army' });
      return;
    }

    reserveGoldSpend(cost);
    soundEngine.playUpgrade();
    const nextLevel = curLevel + 1;
    const { hpMult } = getSoldierPowerMultiplier(nextLevel);

    for (const sol of simRef.current.allySoldiers) {
      const baseSpec = SOLDIER_SPECS[sol.type] ?? SOLDIER_SPECS.SWORDSMAN;
      const newMax = Math.round(baseSpec.maxHp * hpMult);
      const ratio = sol.maxHp > 0 ? sol.hp / sol.maxHp : 1;
      sol.maxHp = newMax;
      sol.hp = Math.min(newMax, Math.max(1, Math.round(newMax * ratio)));
    }

    commitSave((prev) => {
      const prevLevel = Math.max(1, prev.kingdom.armyLevel || 1);
      const prevCost = getArmyUpgradeCost(prevLevel);
      if (!prev.kingdom.founded || prevLevel >= MAX_ARMY_LEVEL || prev.gold < prevCost) {
        return prev;
      }
      const targetLevel = prevLevel + 1;
      const { hpMult: targetHpMult } = getSoldierPowerMultiplier(targetLevel);
      return {
        ...prev,
        gold: prev.gold - prevCost,
        kingdom: {
          ...prev.kingdom,
          armyLevel: targetLevel,
          soldiers: prev.kingdom.soldiers.map((sol) => {
            const baseSpec = SOLDIER_SPECS[sol.type] ?? SOLDIER_SPECS.SWORDSMAN;
            const newMax = Math.round(baseSpec.maxHp * targetHpMult);
            const ratio = sol.maxHp > 0 ? sol.hp / sol.maxHp : 1;
            return {
              id: sol.id,
              type: sol.type,
              hp: Math.min(newMax, Math.max(1, Math.round(newMax * ratio))),
              maxHp: newMax,
            };
          }),
        },
      };
    });
  }, [canSubmitOnlinePurchase, commitSave, getAvailableGold, reserveGoldSpend]);

  const handleRecruitShip = useCallback(
    (count = 1) => {
      const k = saveRef.current.kingdom;
      const actualCount = Number.isFinite(count) ? Math.max(1, Math.floor(count)) : 1;
      const totalCost = KINGDOM_COSTS.ESCORT_SHIP * actualCount;
      if (!k.founded || getAvailableGold() < totalCost) return;

      if (onlineActiveRef.current) {
        if (!canSubmitOnlinePurchase()) return;
        soundEngine.playUpgrade();
        onlineManagerRef.current?.submitLocalCommand({
          type: 'cmd:recruit_ship',
          count: actualCount,
        });
        return;
      }

      reserveGoldSpend(totalCost);
      soundEngine.playUpgrade();
      for (let i = 0; i < actualCount; i++) {
        const slot = simRef.current.allyShips.length;
        const formA = simRef.current.boatAngle + (slot % 2 === 0 ? 2.1 : -2.1) + i * 0.25;
        const ringDist = (95 + Math.floor(slot / 2) * 32) * U2M;
        simRef.current.allyShips.push({
          id: `ally_ship_${Date.now()}_${slot}_${i}`,
          name: `Korvet ${slot + 1}`,
          x: wrapWorldX(simRef.current.boatX + Math.cos(formA) * (160 * U2M + ringDist)),
          y: clampWorldY(simRef.current.boatY + Math.sin(formA) * (160 * U2M + ringDist)),
          angle: Math.random() * Math.PI * 2,
          hp: ESCORT_SHIP_STATS.maxHp,
          maxHp: ESCORT_SHIP_STATS.maxHp,
          lastFireTime: 0,
          hitFlashTime: -1000,
          slotIndex: slot,
          nextDecisionTime: 0,
          cruiseSpeedMult: 0.86 + Math.random() * 0.28,
          orbitSign: slot % 2 === 0 ? 1 : -1,
        });
      }

      commitSave((prev) => {
        if (!prev.kingdom.founded || prev.gold < totalCost) return prev;
        return {
          ...prev,
          gold: prev.gold - totalCost,
          kingdom: {
            ...prev.kingdom,
            escortShipCount: prev.kingdom.escortShipCount + actualCount,
          },
        };
      });
    },
    [canSubmitOnlinePurchase, commitSave, getAvailableGold, reserveGoldSpend]
  );

  const handleHealArmy = useCallback(() => {
    const k = saveRef.current.kingdom;
    const hasInjured =
      k.soldiers.some((s) => s.hp < s.maxHp) ||
      simRef.current.allySoldiers.some((s) => s.hp < s.maxHp);
    if (!k.founded || !hasInjured || getAvailableGold() < KINGDOM_COSTS.HEAL_ARMY) return;

    if (onlineActiveRef.current) {
      if (!canSubmitOnlinePurchase()) return;
      soundEngine.playSellCoins();
      onlineManagerRef.current?.submitLocalCommand({ type: 'cmd:heal_army' });
      return;
    }

    reserveGoldSpend(KINGDOM_COSTS.HEAL_ARMY);
    soundEngine.playSellCoins();
    for (const sol of simRef.current.allySoldiers) {
      sol.hp = sol.maxHp;
    }
    commitSave((prev) => {
      if (
        !prev.kingdom.founded ||
        prev.gold < KINGDOM_COSTS.HEAL_ARMY ||
        !prev.kingdom.soldiers.some((s) => s.hp < s.maxHp)
      ) {
        return prev;
      }
      return {
        ...prev,
        gold: prev.gold - KINGDOM_COSTS.HEAL_ARMY,
        kingdom: {
          ...prev.kingdom,
          soldiers: prev.kingdom.soldiers.map((s) => ({ ...s, hp: s.maxHp })),
        },
      };
    });
  }, [canSubmitOnlinePurchase, commitSave, getAvailableGold, reserveGoldSpend]);

  const handleDeclareWar = useCallback(
    (factionId: EnemyFactionId) => {
      if (saveRef.current.kingdom.atWarWith.includes(factionId)) return;
      soundEngine.playWarHorn();
      addFloatingText(
        simRef.current.isSailing ? simRef.current.boatX : simRef.current.playerX,
        (simRef.current.isSailing ? simRef.current.boatY : simRef.current.playerY) - 34,
        `${ENEMY_FACTIONS[factionId].shortName} Devleti'ne Savaş Açıldı!`,
        '#FCA5A5'
      );
      commitSave((prev) => ({
        ...prev,
        kingdom: {
          ...prev.kingdom,
          atWarWith: [...prev.kingdom.atWarWith, factionId],
        },
      }));
    },
    [addFloatingText, commitSave]
  );

  const handleDeclareOnlineWar = useCallback(
    (targetPlayerId: string, cancel = false) => {
      if (!onlineActiveRef.current) return;
      if (!cancel) soundEngine.playWarHorn();
      onlineManagerRef.current?.submitLocalCommand({
        type: 'cmd:declare_war',
        targetPlayerId,
        cancel,
      });
    },
    []
  );

  const handleResetSave = useCallback(() => {
    clearSaveData();
    clearRenderCaches();
    const fresh = createInitialSave();
    worldManagerRef.current.setSeed(fresh.worldSeed);
    worldManagerRef.current.setLuckLevel(1);

    const spawn = worldMapProvider.pickRandomCoastalSpawn(fresh.worldSeed);
    const sx = Math.floor(wrapWorldX(spawn.playerX) / WORLD_CONFIG.REGION_SIZE_METERS);
    const sy = Math.floor(clampWorldY(spawn.playerY) / WORLD_CONFIG.REGION_SIZE_METERS);
    fresh.discoveredIslandIds = [`island_${sx}_${sy}`];
    fresh.player.x = spawn.playerX;
    fresh.player.y = spawn.playerY;
    fresh.player.angle = spawn.coastAngle;
    fresh.boat.x = spawn.boatX;
    fresh.boat.y = spawn.boatY;
    fresh.boat.angle = spawn.boatAngle;

    simRef.current.playerX = fresh.player.x;
    simRef.current.playerY = fresh.player.y;
    simRef.current.playerAngle = fresh.player.angle;
    simRef.current.boatX = fresh.boat.x;
    simRef.current.boatY = fresh.boat.y;
    simRef.current.boatAngle = fresh.boat.angle;
    simRef.current.boatVx = 0;
    simRef.current.boatVy = 0;
    simRef.current.boatSpeedRatio = 0;
    simRef.current.boatHp = fresh.boatHp;
    simRef.current.playerHp = fresh.playerHp;
    simRef.current.isSailing = false;
    simRef.current.cameraX = fresh.player.x;
    simRef.current.cameraY = fresh.player.y;
    simRef.current.zoom = WORLD_CONFIG.DEFAULT_FOOT_ZOOM;
    simRef.current.enemies = [];
    simRef.current.allyShips = [];
    simRef.current.islandEnemies = [];
    simRef.current.allySoldiers = [];
    simRef.current.fortCapture = null;
    simRef.current.spawnedIslandIds.clear();
    simRef.current.spawnedFactionByIsland.clear();
    simRef.current.nextCampaignTime = performance.now() + 26000;
    simRef.current.landProjectiles = [];
    simRef.current.cannonballs = [];
    simRef.current.floatingLoot = [];
    simRef.current.waterRipples = [];
    simRef.current.particles = [];
    simRef.current.floatingTexts = [];
    simRef.current.radarPulses = [];
    simRef.current.hazards = [];
    simRef.current.harvestedNodeIds.clear();
    simRef.current.fortTurretFireTimes.clear();
    simRef.current.fortWallsHpByIsland.clear();
    activeEmotesRef.current = [];
    simRef.current.fishing.active = false;
    simRef.current.worldTimeSec = fresh.worldTimeSec ?? 36;
    simRef.current.playTimeSec = 0;
    simRef.current.pendingSync.rosterDirty = false;
    simRef.current.pendingSync.shipCountDirty = false;
    simRef.current.pendingSync.landKills = 0;
    simRef.current.pendingSync.seaKills = 0;
    simRef.current.pendingSync.soldiersLost = 0;
    simRef.current.pendingSync.shipsLost = 0;
    simRef.current.pendingSync.lastSyncAt = 0;
    perfGovRef.current.reset();

    persistSaveData(fresh);
    setSave(fresh);
    setHasSavedProgress(false);
    setLastRadar(null);
    setActiveModal('NONE');
  }, []);

  const nationIslandCounts = useMemo(() => {
    const counts: Record<EnemyFactionId, number> = { CORSAIR: 0, IMPERIAL: 0, SUN_CLAN: 0 };
    const worldIslands = worldManagerRef.current.getVisibleIslands(
      simRef.current.playerX,
      simRef.current.playerY,
      2
    );
    for (const isl of worldIslands) {
      const owner = getEffectiveIslandFaction(isl.factionId, isl.id, isl.isStarter, save.kingdom);
      if (owner !== 'NEUTRAL' && owner !== 'PLAYER') {
        counts[owner] = (counts[owner] ?? 0) + 1;
      }
    }
    return counts;
  }, [save.kingdom, save.worldSeed, save.discoveredIslandIds.length]);

  const ownedIslandsForModal = useMemo(() => {
    return save.kingdom.conqueredIslandIds.map((id) => ({
      id,
      name: worldManagerRef.current.getIslandById(id)?.name ?? id,
    }));
  }, [save.kingdom.conqueredIslandIds, save.worldSeed]);

  const onlineIslandOwnersForDisplay = useMemo(() => {
    if (!onlineActive) return undefined;
    const map: Record<string, { shortName: string; color: string; isCapturable?: boolean }> = {};
    const playerById = new Map<string, RemotePlayerSnapshot>();
    for (const p of onlineLobbyPlayers) {
      playerById.set(p.id, p);
    }

    for (const slot of onlineStarterSlots) {
      const p = playerById.get(slot.playerId);
      const isSelf = slot.playerId === identity.playerId;
      map[slot.islandId] = {
        shortName: isSelf
          ? save.kingdom.founded
            ? save.kingdom.name
            : identity.name
          : p?.kingdomFounded
          ? p.kingdomName
          : slot.ownerName,
        color: isSelf ? save.kingdom.bannerColor : p?.bannerColor ?? slot.bannerColor,
        isCapturable: false,
      };
    }

    for (const [islandId, ownerId] of Object.entries(onlineIslandOwners)) {
      const p = playerById.get(ownerId);
      const isSelf = ownerId === identity.playerId;
      map[islandId] = {
        shortName: isSelf
          ? save.kingdom.founded
            ? save.kingdom.name
            : identity.name
          : p?.kingdomFounded
          ? p.kingdomName
          : p?.name ?? 'Kaptan',
        color: isSelf ? save.kingdom.bannerColor : p?.bannerColor ?? '#F59E0B',
        isCapturable: onlineRoomInfo?.rule === 'PVP' && !isSelf,
      };
    }
    return map;
  }, [
    onlineActive,
    onlineLobbyPlayers,
    onlineStarterSlots,
    onlineIslandOwners,
    onlineRoomInfo?.rule,
    identity.playerId,
    identity.name,
    save.kingdom.founded,
    save.kingdom.name,
    save.kingdom.bannerColor,
  ]);

  useEffect(() => {
    onlineOwnersForRenderRef.current = onlineIslandOwnersForDisplay;
  }, [onlineIslandOwnersForDisplay]);

  // Automatic Achievement Unlocker (Offline & Online Authoritative)
  useEffect(() => {
    if (phase !== 'PLAYING') return;
    const stats: CampaignStatsInput = {
      treasuresFoundCount: save.treasuresFoundCount,
      enemiesSunkCount: save.enemiesSunkCount,
      landEnemiesDefeated: save.landEnemiesDefeated,
      discoveredIslandsCount: save.discoveredIslandIds.length,
      conqueredIslandsCount: save.kingdom.conqueredIslandIds.length,
      kingdomFounded: save.kingdom.founded,
      boatLevel: save.upgrades.boatLevel,
      collectedRelicsCount: (save.collectedRelicIds ?? []).length,
      totalGoldEarned: save.totalGoldEarned,
      stormsSurvivedCount: save.stormsSurvivedCount ?? 0,
      soldiersCount: save.kingdom.soldiers.length,
      escortShipCount: save.kingdom.escortShipCount,
    };
    const already = new Set(save.unlockedAchievementIds ?? []);
    const newlyUnlocked = ACHIEVEMENTS.filter(
      (a) => !already.has(a.id) && !(onlineActive && sentOnlineAchRef.current.has(a.id)) && a.check(stats)
    );
    if (newlyUnlocked.length === 0) return;

    const totalBonus = newlyUnlocked.reduce((sum, a) => sum + a.rewardGold, 0);
    soundEngine.playAchievement();
    const sim = simRef.current;
    const first = newlyUnlocked[0];
    const title = settings.language === 'en' ? first.titleEn : first.title;
    addFloatingText(
      sim.isSailing ? sim.boatX : sim.playerX,
      (sim.isSailing ? sim.boatY : sim.playerY) - 52,
      `${settings.language === 'en' ? 'Achievement' : 'Başarım'}: ${title} (+${totalBonus}G)`,
      '#FDE047'
    );
    if (onlineActive) {
      newlyUnlocked.forEach((a) => sentOnlineAchRef.current.add(a.id));
      onlineManagerRef.current?.submitLocalCommand({
        type: 'cmd:unlock_achievements',
        achievementIds: newlyUnlocked.map((a) => a.id),
      });
      return;
    }
    commitSave((prev) => ({
      ...prev,
      gold: prev.gold + totalBonus,
      totalGoldEarned: prev.totalGoldEarned + totalBonus,
      unlockedAchievementIds: [
        ...(prev.unlockedAchievementIds ?? []),
        ...newlyUnlocked.map((a) => a.id),
      ],
    }));
  }, [
    onlineActive,
    phase,
    save.treasuresFoundCount,
    save.enemiesSunkCount,
    save.landEnemiesDefeated,
    save.discoveredIslandIds.length,
    save.kingdom.conqueredIslandIds.length,
    save.kingdom.founded,
    save.upgrades.boatLevel,
    save.collectedRelicIds,
    save.totalGoldEarned,
    save.stormsSurvivedCount,
    save.kingdom.soldiers.length,
    save.kingdom.escortShipCount,
    save.unlockedAchievementIds,
    settings.language,
    addFloatingText,
    commitSave,
  ]);

  const claimableMilestoneCount = useMemo(() => {
    const stats: CampaignStatsInput = {
      treasuresFoundCount: save.treasuresFoundCount,
      enemiesSunkCount: save.enemiesSunkCount,
      landEnemiesDefeated: save.landEnemiesDefeated,
      discoveredIslandsCount: save.discoveredIslandIds.length,
      conqueredIslandsCount: save.kingdom.conqueredIslandIds.length,
      kingdomFounded: save.kingdom.founded,
      boatLevel: save.upgrades.boatLevel,
      collectedRelicsCount: (save.collectedRelicIds ?? []).length,
      totalGoldEarned: save.totalGoldEarned,
      stormsSurvivedCount: save.stormsSurvivedCount ?? 0,
      soldiersCount: save.kingdom.soldiers.length,
      escortShipCount: save.kingdom.escortShipCount,
    };
    const claimed = new Set(save.claimedMilestoneIds ?? []);
    return CAMPAIGN_MILESTONES.filter((m) => !claimed.has(m.id) && m.isComplete(stats)).length;
  }, [save]);

  const nextTutorialStep = useMemo(() => {
    if (onlineActive || !settings.showTutorialHints || phase !== 'PLAYING' || activeModal !== 'NONE') {
      return null;
    }
    const done = new Set(save.tutorialCompleted ?? []);
    return TUTORIAL_STEPS.find((step) => !done.has(step.id)) ?? null;
  }, [onlineActive, settings.showTutorialHints, phase, activeModal, save.tutorialCompleted]);

  const relicBonusesUi = useMemo(
    () => getRelicSetBonuses(save.collectedRelicIds ?? []),
    [save.collectedRelicIds]
  );
  const effectiveMaxPlayerHpUi = MAX_PLAYER_HP + relicBonusesUi.extraPlayerMaxHp;

  const activeHp = hudState.isSailing ? hudState.boatHp : hudState.playerHp;
  const activeMaxHp = hudState.isSailing ? hudState.maxBoatHp : effectiveMaxPlayerHpUi;
  const hpPct = clamp((activeHp / Math.max(1, activeMaxHp)) * 100, 0, 100);
  const weaponDef = hudState.equippedWeapon ? WEAPONS[hudState.equippedWeapon] : null;
  const isEditingLayout = activeModal === 'LAYOUT_EDIT';
  const controlsDisplayMode: ActionControlsDisplayMode = isEditingLayout
    ? 'TOUCH'
    : settings.touchControls === 'ALWAYS'
    ? 'TOUCH'
    : isCoarseDevice
    ? settings.touchControls === 'HIDDEN'
      ? 'HIDDEN'
      : 'TOUCH'
    : settings.desktopShowActionBar
    ? 'DESKTOP'
    : 'HIDDEN';
  const useTopMobileChatOverlay =
    isCoarseDevice || controlsDisplayMode === 'TOUCH' || visualViewportRect.keyboardOpen;
  const activeTouchLayout = isEditingLayout ? draftTouchLayout : settings.touchLayout;

  const visibleTouchActionKeys = useMemo<ActionButtonKey[]>(() => {
    const keys: ActionButtonKey[] = ['ability', 'radar', 'boatOrInteract', 'digOrFire'];
    if (hudState.repairKits > 0) keys.push('repair');
    if (save.kingdom.soldiers.length > 0 && !hudState.isSailing) keys.push('stance');
    if (hudState.canFish || hudState.isFishing) keys.push('fish');
    if (!hudState.isSailing && Boolean(weaponDef)) keys.push('attack');
    return keys;
  }, [
    hudState.repairKits,
    save.kingdom.soldiers.length,
    hudState.isSailing,
    hudState.canFish,
    hudState.isFishing,
    weaponDef,
  ]);

  const desktopActionButtonCount = useMemo(() => {
    let count = 3; // Order, Radar, Dig/Fire
    if (save.kingdom.soldiers.length > 0 && !hudState.isSailing) count++;
    if (hudState.repairKits > 0) count++;
    if (hudState.canFish || hudState.isFishing) count++;
    if (!hudState.isSailing && Boolean(weaponDef)) count++;
    const boatActionEnabled = hudState.isSailing ? hudState.canDisembark : hudState.canBoard;
    if (hudState.interactLabel || boatActionEnabled) count++;
    return count;
  }, [
    save.kingdom.soldiers.length,
    hudState.isSailing,
    hudState.repairKits,
    hudState.canFish,
    hudState.isFishing,
    weaponDef,
    hudState.interactLabel,
    hudState.canBoard,
    hudState.canDisembark,
  ]);

  const showLandscapeGate =
    isCoarseDevice && isPortrait && phase === 'PLAYING' && !dismissPortraitHint && !isEditingLayout;
  landscapeGateOpenRef.current = showLandscapeGate;
  const showPortraitHintBanner = false;

  const hudLayoutBaseInput = useMemo(
    () => ({
      vw: viewport.vw,
      vh: viewport.vh,
      isCoarseDevice,
      controlsDisplayMode,
      isEditingLayout,
      visibleActionIds: visibleTouchActionKeys,
      desktopActionButtonCount,
      showTopRightHudButtons: isCoarseDevice ? true : settings.desktopShowHudButtons,
      showTopRightSettingsButton: isCoarseDevice ? true : settings.desktopShowSettingsButton,
      gold: save.gold,
      bagCount: save.bag.length,
      nearDock: hudState.nearDock,
      hasWeaponPanel: hudState.weaponSlots.length > 0 && !isEditingLayout,
      hasMultipleWeapons: hudState.weaponSlots.length > 1,
      onlineActive,
      voiceEnabled: voiceState.enabled,
      chatOpen,
      hasTutorial: Boolean(nextTutorialStep),
      showPortraitHint: showPortraitHintBanner,
      hasWorldEvent: Boolean(activeWorldEvent && !onlineActive),
    }),
    [
      viewport.vw,
      viewport.vh,
      isCoarseDevice,
      controlsDisplayMode,
      isEditingLayout,
      visibleTouchActionKeys,
      desktopActionButtonCount,
      settings.desktopShowHudButtons,
      settings.desktopShowSettingsButton,
      save.gold,
      save.bag.length,
      hudState.nearDock,
      hudState.weaponSlots.length,
      onlineActive,
      voiceState.enabled,
      chatOpen,
      nextTutorialStep,
      showPortraitHintBanner,
      activeWorldEvent,
    ]
  );

  const hudLayout = useMemo(
    () =>
      computeUnifiedHudLayout({
        ...hudLayoutBaseInput,
        touchLayout: activeTouchLayout,
      }),
    [hudLayoutBaseInput, activeTouchLayout]
  );

  useEffect(() => {
    hudLayoutRef.current = hudLayout;
  }, [hudLayout]);

  const openLayoutEditor = useCallback(() => {
    setDraftTouchLayout(settings.touchLayout ? { ...settings.touchLayout } : {});
    setSelectedTouchButton(controlsDisplayMode === 'TOUCH' ? 'digOrFire' : 'weaponPanel');
    setActiveModal('LAYOUT_EDIT');
  }, [controlsDisplayMode, settings.touchLayout]);

  const updateDraftButtonTransform = useCallback(
    (id: TouchButtonId, next: TouchButtonTransform) => {
      setDraftTouchLayout((prev) => ({
        ...prev,
        [id]: next,
      }));
    },
    []
  );

  const handleDragResolve = useCallback(
    (id: TouchButtonId, candidate: TouchButtonTransform): TouchButtonTransform =>
      resolveDraggedTouchTransform(id, candidate, hudLayoutBaseInput, draftTouchLayout),
    [hudLayoutBaseInput, draftTouchLayout]
  );

  const getMiniMapLiveSnapshot = useCallback((): MiniMapLiveSnapshot => {
    const s = simRef.current;
    return {
      playerX: s.playerX,
      playerY: s.playerY,
      playerAngle: s.playerAngle,
      boatX: s.boatX,
      boatY: s.boatY,
      boatAngle: s.boatAngle,
      isSailing: s.isSailing,
      activeCave: s.activeCave,
    };
  }, []);

  useEffect(() => {
    hasTouchControlsRef.current = controlsDisplayMode === 'TOUCH';
    if (controlsDisplayMode !== 'TOUCH') {
      simRef.current.joystickVec = { x: 0, y: 0 };
    }
  }, [controlsDisplayMode]);

  return (
    <div className="relative w-full h-full overflow-hidden bg-[#061017] touch-none select-none">
      <canvas ref={canvasRef} className="block w-full h-full touch-none select-none" />

      {phase === 'TITLE_MENU' && !showOnlineLobby && (
        <TitleOverlay
          hasSavedProgress={hasSavedProgress}
          savedGold={save.gold}
          discoveredCount={save.discoveredIslandIds.length}
          treasuresFoundCount={save.treasuresFoundCount}
          boatLevel={save.upgrades.boatLevel}
          captainName={identity.name}
          inviteRoomCode={inviteRoomCode}
          language={settings.language}
          soundEnabled={settings.soundEnabled && settings.masterVolume > 0}
          onToggleLanguage={() =>
            setSettings((prev) => ({
              ...prev,
              language: prev.language === 'en' ? 'tr' : 'en',
            }))
          }
          onToggleSound={() =>
            setSettings((prev) => {
              const nextEnabled = !(prev.soundEnabled && prev.masterVolume > 0);
              return {
                ...prev,
                soundEnabled: nextEnabled,
                masterVolume: nextEnabled && prev.masterVolume === 0 ? 100 : prev.masterVolume,
              };
            })
          }
          onOpenSettings={() => setActiveModal('SETTINGS')}
          onStart={() => {
            if (isCoarseDeviceRef.current) {
              void enterLandscapeGameMode();
            }
            soundEngine.ensureAmbientOcean();
            onlineActiveRef.current = false;
            setOnlineActive(false);
            worldManagerRef.current.setOnlineMode(false);
            const sim = simRef.current;
            const playerInvalid =
              !sim.isSailing &&
              (worldMapProvider.isWaterAt(sim.playerX, sim.playerY) ||
                worldMapProvider.isInlandWaterAt(sim.playerX, sim.playerY) ||
                !worldMapProvider.isWalkableAt(sim.playerX, sim.playerY));
            const boatInvalid =
              !worldMapProvider.isWaterAt(sim.boatX, sim.boatY) ||
              worldMapProvider.isInlandWaterAt(sim.boatX, sim.boatY);
            if (playerInvalid || boatInvalid) {
              const spot = worldMapProvider.findNearestCoastalSpot(
                sim.isSailing ? sim.boatX : sim.playerX,
                sim.isSailing ? sim.boatY : sim.playerY,
                120
              );
              if (playerInvalid) {
                sim.playerX = spot.playerX;
                sim.playerY = spot.playerY;
                sim.playerAngle = spot.coastAngle;
                sim.cameraX = spot.playerX;
                sim.cameraY = spot.playerY;
              }
              if (boatInvalid) {
                sim.boatX = spot.boatX;
                sim.boatY = spot.boatY;
                sim.boatAngle = spot.boatAngle;
                if (sim.isSailing) {
                  sim.playerX = spot.boatX;
                  sim.playerY = spot.boatY;
                  sim.cameraX = spot.boatX;
                  sim.cameraY = spot.boatY;
                }
              }
              commitSave((prev) => ({
                ...prev,
                player: {
                  ...prev.player,
                  x: sim.playerX,
                  y: sim.playerY,
                  angle: sim.playerAngle,
                },
                boat: {
                  ...prev.boat,
                  x: sim.boatX,
                  y: sim.boatY,
                  angle: sim.boatAngle,
                },
              }));
            }
            setPhase('PLAYING');
          }}
          onOpenOnline={() => {
            if (isCoarseDeviceRef.current) {
              void enterLandscapeGameMode();
            }
            soundEngine.ensureAmbientOcean();
            ensureOnlineManager();
            setShowOnlineLobby(true);
          }}
        />
      )}

      {showOnlineLobby && (
        <LazyModalBoundary onError={() => setShowOnlineLobby(false)}>
        <OnlineLobbyModal
          identity={identity}
          onUpdateIdentity={setIdentity}
          status={onlineStatus}
          errorMsg={onlineError}
          role={onlineRole}
          roomInfo={onlineRoomInfo}
          players={onlineLobbyPlayers}
          starterSlots={onlineStarterSlots}
          initialRoomCode={inviteRoomCode}
          language={settings.language}
          onCreateRoom={(rule: OnlineModeRule, resumeRoomId?: string) => {
            if (isCoarseDeviceRef.current) {
              void enterLandscapeGameMode();
            }
            const mgr = ensureOnlineManager();
            void mgr.createOrResumeHostRoom(identity, rule, resumeRoomId).catch(() => {
              // Error surfaced via onStatusChange
            });
          }}
          onJoinRoom={(code: string) => {
            if (isCoarseDeviceRef.current) {
              void enterLandscapeGameMode();
            }
            const mgr = ensureOnlineManager();
            mgr.joinRoom(code, identity);
          }}
          onHostStartGame={() => {
            if (isCoarseDeviceRef.current) {
              void enterLandscapeGameMode();
            }
            onlineManagerRef.current?.hostStartGame();
          }}
          onHostChangeRule={(rule: OnlineModeRule) => {
            onlineManagerRef.current?.hostSetRule(rule);
          }}
          onDisconnect={() => {
            onlineManagerRef.current?.disconnect();
            setOnlineRoomInfo(null);
            setOnlineLobbyPlayers([]);
            setOnlineStarterSlots([]);
          }}
          onClose={() => setShowOnlineLobby(false)}
        />
        </LazyModalBoundary>
      )}

      {phase === 'PLAYING' && (
        <div className="pointer-events-none fixed inset-0 z-20 overflow-hidden">
          {/* Active World Event Banner (Top-Center when gap allows, otherwise inside Top-Left stack) */}
          {activeWorldEvent && !onlineActive && hudLayout.showTopCenterEvent && (
            <div
              style={{
                left: `${hudLayout.topCenterEventLeft}px`,
                maxWidth: `${hudLayout.topCenterEventMaxWidth}px`,
              }}
              className="pointer-events-none fixed top-3 -translate-x-1/2 z-10 flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-[#061017]/88 border border-amber-400/35 text-xs text-slate-100 shadow-[0_12px_30px_rgba(2,8,14,0.55)]"
            >
              {activeWorldEvent.type === 'STORM' ? (
                <CloudLightning className="w-3.5 h-3.5 text-sky-300 shrink-0" />
              ) : (
                <Flame className="w-3.5 h-3.5 text-amber-300 shrink-0" />
              )}
              <span className="font-semibold text-amber-200 truncate">{activeWorldEvent.title}</span>
              <span className="text-[11px] text-slate-400 truncate">
                {activeWorldEvent.description}
              </span>
            </div>
          )}

          {/* Mini Map (Independently positioned & collision-solved) */}
          <div
            style={{ top: `${hudLayout.minimap.pad}px`, left: `${hudLayout.minimap.pad}px` }}
            className={`pointer-events-auto absolute ${isEditingLayout ? 'z-30' : 'z-10'}`}
          >
            <MiniMap
              size={hudLayout.minimap.baseSize}
              worldManager={worldManagerRef.current}
              discoveredIslandIds={save.discoveredIslandIds}
              kingdom={save.kingdom}
              mapPin={save.mapPin ?? null}
              onlineMode={onlineActive}
              onlinePlayers={onlineLobbyPlayers.filter((p) => p.id !== identity.playerId)}
              onlineIslandOwners={onlineIslandOwnersForDisplay}
              colorblindMode={settings.colorblindMode}
              language={settings.language}
              touchLayout={activeTouchLayout}
              resolvedGeom={hudLayout.minimap}
              isEditingLayout={isEditingLayout}
              isSelected={selectedTouchButton === 'minimap'}
              onSelectButton={setSelectedTouchButton}
              onUpdateButtonTransform={updateDraftButtonTransform}
              onDragResolve={handleDragResolve}
              getLiveSnapshot={getMiniMapLiveSnapshot}
              onOpenMap={() => setActiveModal('MAP')}
            />
          </div>

          {/* Top-Left Status Stack (Unified Obsidian Telemetry + Contextual Alerts) */}
          {(() => {
            const compactStack = hudLayout.isCompactTouch;
            const showRoomRow = Boolean(onlineActive && onlineRoomInfo);
            const showHpRow =
              hudState.isSailing || activeHp < activeMaxHp || hudState.nearbyEnemyCount > 0;
            const showIslandRow = Boolean(
              hudState.currentIslandName && hudState.zoneBanner?.tone !== 'CAVE'
            );
            const showZoneRow = Boolean(hudState.zoneBanner);
            const hasPrimaryTelemetry =
              showRoomRow || showHpRow || showIslandRow || showZoneRow;

            return (
              <div
                style={{
                  top: `${hudLayout.topLeftPlacement.top}px`,
                  left: `${hudLayout.topLeftPlacement.left}px`,
                  maxWidth: `${hudLayout.topLeftPlacement.maxWidth}px`,
                  maxHeight: `${hudLayout.topLeftPlacement.maxHeight}px`,
                }}
                className={`pointer-events-auto absolute z-10 overflow-y-auto no-scrollbar flex flex-col items-start min-w-0 ${
                  compactStack ? 'gap-1.5' : 'gap-2'
                } ${isEditingLayout ? 'pointer-events-none opacity-45' : ''}`}
              >
                {hasPrimaryTelemetry && (
                  <div className="rounded-xl bg-[#061017]/84 border border-white/10 shadow-[0_10px_28px_rgba(2,8,14,0.5)] divide-y divide-white/[0.06] max-w-full overflow-hidden shrink-0">
                    {showRoomRow && onlineRoomInfo && (
                      <div
                        className={`${
                          compactStack ? 'px-2.5 py-1 text-[11px]' : 'px-3 py-1.5 text-xs'
                        } font-medium text-sky-200 flex items-center gap-2 max-w-full`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            onlineStatus === 'RECONNECTING' ? 'bg-amber-400' : 'bg-emerald-400'
                          }`}
                        />
                        <span className="truncate font-mono-num">
                          {settings.language === 'en' ? 'Room' : 'Oda'} {onlineRoomInfo.roomId} ·{' '}
                          {onlineLobbyPlayers.filter((p) => p.connected).length} ·{' '}
                          {onlineRoomInfo.rule === 'COOP' ? 'Co-op' : 'PvP'}
                          {!compactStack && onlinePing !== null ? ` · ${onlinePing}ms` : ''}
                        </span>
                      </div>
                    )}

                    {showHpRow && (
                      <div
                        className={`${
                          compactStack ? 'px-2.5 py-1.5 gap-2' : 'px-3 py-2 gap-2.5'
                        } flex items-center max-w-full`}
                      >
                        <Heart
                          className={`${
                            compactStack ? 'w-3.5 h-3.5' : 'w-4 h-4'
                          } ${hpPct > 35 ? 'text-rose-400' : 'text-red-500'} shrink-0`}
                        />
                        <div
                          className={`${
                            compactStack ? 'w-16' : 'w-28'
                          } h-1.5 rounded-full bg-white/10 overflow-hidden shrink-0`}
                        >
                          <div
                            className={`h-full transition-all duration-150 ${
                              hpPct > 55
                                ? 'bg-emerald-400'
                                : hpPct > 28
                                ? 'bg-amber-400'
                                : 'bg-rose-500'
                            }`}
                            style={{ width: `${hpPct}%` }}
                          />
                        </div>
                        <span
                          className={`font-mono-num ${
                            compactStack ? 'text-[11px]' : 'text-xs'
                          } font-semibold text-slate-100 whitespace-nowrap`}
                        >
                          {activeHp}/{activeMaxHp}
                        </span>
                        {hudState.isSailing && !compactStack && (
                          <span className="text-[11px] font-medium text-amber-200/90 border-l border-white/10 pl-2 whitespace-nowrap">
                            {hudState.shipClassName}
                          </span>
                        )}
                      </div>
                    )}

                    {showIslandRow && (
                      <div
                        className={`${
                          compactStack ? 'px-2.5 py-1 text-[11px]' : 'px-3 py-1.5 text-xs'
                        } font-semibold text-slate-100 flex items-center justify-between gap-2 max-w-full`}
                      >
                        <span className="truncate">{hudState.currentIslandName}</span>
                        {!hudState.isSailing && hudState.elevationMeters > 0 && (
                          <span className="font-mono-num text-[11px] font-medium text-emerald-300/90 shrink-0">
                            {hudState.elevationMeters} m
                          </span>
                        )}
                      </div>
                    )}

                    {showZoneRow && hudState.zoneBanner && (
                      <div
                        className={`${
                          compactStack ? 'px-2.5 py-1 text-[11px]' : 'px-3 py-1.5 text-xs'
                        } font-semibold flex items-center gap-1.5 max-w-full whitespace-nowrap ${
                          hudState.zoneBanner.tone === 'CITY'
                            ? 'text-sky-300 bg-sky-500/[0.06]'
                            : hudState.zoneBanner.tone === 'ARENA'
                            ? 'text-orange-300 bg-orange-500/[0.06]'
                            : 'text-purple-300 bg-purple-500/[0.06]'
                        }`}
                      >
                        {hudState.zoneBanner.tone === 'CITY' ? (
                          <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                        ) : hudState.zoneBanner.tone === 'ARENA' ? (
                          <Swords className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <Compass className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span className="truncate">{hudState.zoneBanner.label}</span>
                      </div>
                    )}
                  </div>
                )}

                {(hudState.arenaWaveText ||
                  hudState.nearbyEnemyCount > 0 ||
                  (activeWorldEvent && !onlineActive && !hudLayout.showTopCenterEvent)) && (
                  <div
                    className={`${
                      compactStack || hudLayout.topLeftPlacement.maxHeight < 180
                        ? 'flex flex-wrap items-center gap-1.5'
                        : 'flex flex-col items-start gap-1.5'
                    } max-w-full shrink-0`}
                  >
                    {hudState.arenaWaveText && (
                      <div
                        className={`${
                          compactStack ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'
                        } rounded-lg bg-[#061017]/88 border border-amber-400/45 text-amber-200 font-semibold flex items-center gap-1.5 shadow-md whitespace-nowrap`}
                      >
                        <Swords className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                        <span>{hudState.arenaWaveText}</span>
                      </div>
                    )}

                    {hudState.nearbyEnemyCount > 0 && (
                      <div
                        className={`${
                          compactStack ? 'px-2 py-0.5 text-[11px] gap-1' : 'px-2.5 py-1 text-xs gap-1.5'
                        } rounded-lg bg-[#061017]/88 border border-rose-400/40 text-rose-200 font-semibold flex items-center shadow-md max-w-full`}
                      >
                        <ShieldAlert
                          className={`${
                            compactStack ? 'w-3.5 h-3.5' : 'w-4 h-4'
                          } text-rose-400 shrink-0`}
                        />
                        <span className="whitespace-nowrap font-mono-num">
                          {compactStack
                            ? `${settings.language === 'en' ? 'Hostiles' : 'Düşman'} (${hudState.nearbyEnemyCount})`
                            : hudState.isSailing
                            ? `${settings.language === 'en' ? 'Enemy Ships' : 'Yakın Düşman Gemisi'} (${hudState.nearbyEnemyCount})`
                            : `${settings.language === 'en' ? 'Island Garrison' : 'Adada Düşman'} (${hudState.nearbyEnemyCount})`}
                        </span>
                      </div>
                    )}

                    {activeWorldEvent && !onlineActive && !hudLayout.showTopCenterEvent && (
                      <div
                        className={`${
                          compactStack ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'
                        } rounded-lg bg-[#061017]/88 border border-amber-400/35 text-amber-200 font-semibold flex items-center gap-1.5 shadow-md max-w-full`}
                      >
                        {activeWorldEvent.type === 'STORM' ? (
                          <CloudLightning className="w-3.5 h-3.5 text-sky-300 shrink-0" />
                        ) : (
                          <Flame className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                        )}
                        <span className="truncate">{activeWorldEvent.title}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {/* Top-Right HUD (independently anchored, highest active HUD z-layer so dropdowns stay above Weapon/Action HUDs) */}
          <div
            style={{ top: `${hudLayout.pad}px`, right: `${hudLayout.pad}px` }}
            className={`pointer-events-none absolute ${
              isEditingLayout ? 'z-10 opacity-35 pointer-events-none' : 'z-[36]'
            }`}
          >
            <TopRightHud
              isCompactMode={hudLayout.isTopRightCompact}
              maxWidth={hudLayout.topRightMaxWidth}
              gold={save.gold}
              bagCount={save.bag.length}
              nearDock={hudState.nearDock}
              kingdomFounded={save.kingdom.founded}
              soldierCount={save.kingdom.soldiers.length}
              journalBadgeCount={claimableMilestoneCount}
              weaponOffsetRight={(() => {
                if (
                  hudLayout.isTopRightCompact ||
                  (!hudState.weaponSlots.length && !isEditingLayout)
                ) {
                  return 0;
                }
                const wb = hudLayout.weaponPanel.screenBox;
                const trRow2Top = hudLayout.pad + 46;
                const trRow2Bottom = hudLayout.pad + 86;
                const intersectsRow2 = wb.bottom > trRow2Top && wb.top < trRow2Bottom;
                if (!intersectsRow2) return 0;
                const needed = Math.max(0, Math.round(viewport.vw - hudLayout.pad - wb.left + 8));
                const maxSafe = Math.max(0, hudLayout.topRightMaxWidth - 132);
                return Math.min(needed, maxSafe);
              })()}
              language={settings.language}
              shopKeyLabel={formatKeyCode(settings.keybindings.shop)}
              showSettingsButton={isCoarseDevice ? true : settings.desktopShowSettingsButton}
              showHudButtons={isCoarseDevice ? true : settings.desktopShowHudButtons}
              onOpenSettings={() => setActiveModal('SETTINGS')}
              onOpenShop={() => setActiveModal('SHOP')}
              onOpenKingdom={() => setActiveModal('KINGDOM')}
              onOpenJournal={() => setActiveModal('JOURNAL')}
            />
          </div>

          {/* Weapon & Ammo HUD Panel (Independently positioned, movable & resizable in Layout Editor) */}
          {(hudState.weaponSlots.length > 0 || isEditingLayout) && (
            <div
              style={{
                top: `${hudLayout.weaponPanel.baseTop}px`,
                right: `${hudLayout.weaponPanel.baseRight}px`,
              }}
              className={`pointer-events-none absolute ${isEditingLayout ? 'z-30' : 'z-20'}`}
            >
              <WeaponHudPanel
                weaponSlots={
                  hudState.weaponSlots.length > 0
                    ? hudState.weaponSlots
                    : ['PISTOL', 'CUTLASS']
                }
                equippedWeapon={
                  hudState.weaponSlots.length > 0
                    ? hudState.equippedWeapon
                    : 'PISTOL'
                }
                activeAmmo={hudState.weaponSlots.length > 0 ? hudState.activeAmmo : 6}
                activeMaxAmmo={hudState.weaponSlots.length > 0 ? hudState.activeMaxAmmo : 6}
                isReloading={hudState.weaponSlots.length > 0 ? hudState.isReloading : false}
                reloadProgress={hudState.weaponSlots.length > 0 ? hudState.reloadProgress : 0}
                isTouchMode={hudLayout.useTouchWeaponHud}
                switchKeyLabel={formatKeyCode(settings.keybindings.switchWeapon)}
                reloadKeyLabel={formatKeyCode(settings.keybindings.reload)}
                language={settings.language}
                touchLayout={activeTouchLayout}
                resolvedGeom={hudLayout.weaponPanel}
                isEditingLayout={isEditingLayout}
                isSelected={selectedTouchButton === 'weaponPanel'}
                onSelectButton={setSelectedTouchButton}
                onUpdateButtonTransform={updateDraftButtonTransform}
                onDragResolve={handleDragResolve}
                onSwitchWeapon={handleSwitchWeapon}
                onSelectSlot={handleSelectWeaponSlot}
                onReload={handleReloadWeapon}
              />
            </div>
          )}

          {/* TOUCH mode: Unified Non-Overlapping Bottom Stack (Portrait Hint + Tutorial + Online Chat/Voice) */}
          {controlsDisplayMode === 'TOUCH' &&
            (showPortraitHintBanner ||
              nextTutorialStep ||
              (onlineActive && !isEditingLayout)) && (
              <div
                style={{
                  bottom: `${hudLayout.bottomStackPlacement.bottom}px`,
                  left: `${hudLayout.bottomStackPlacement.left}px`,
                  transform: hudLayout.bottomStackPlacement.translateXMinus50
                    ? 'translateX(-50%)'
                    : undefined,
                  maxWidth: `${hudLayout.bottomStackPlacement.maxWidth}px`,
                  maxHeight: `${hudLayout.bottomStackPlacement.maxHeight}px`,
                }}
                className={`pointer-events-none absolute z-30 w-full flex flex-col gap-1.5 ${
                  hudLayout.bottomStackPlacement.align === 'center' ? 'items-center' : 'items-start'
                }`}
              >
                {nextTutorialStep && !isEditingLayout && (
                  <div className="pointer-events-auto max-w-full px-3 py-1.5 rounded-lg bg-[#061017]/90 border border-amber-400/35 text-xs text-slate-100 flex items-center gap-2 shadow-lg">
                    <HelpCircle className="w-4 h-4 text-amber-300 shrink-0" />
                    <div className="min-w-0">
                      <span className="font-semibold text-amber-200 mr-1.5">
                        {settings.language === 'en' ? nextTutorialStep.titleEn : nextTutorialStep.title}:
                      </span>
                      <span className="text-slate-300">
                        {settings.language === 'en' ? nextTutorialStep.textEn : nextTutorialStep.text}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => markTutorialStep(nextTutorialStep.id)}
                      aria-label="Dismiss hint"
                      className="p-1 rounded-md hover:bg-white/10 text-slate-400 hover:text-white shrink-0 cursor-pointer"
                    >
                      <XIcon className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {onlineActive && !isEditingLayout && (
                  <div
                    className={`pointer-events-auto flex flex-col gap-1.5 max-w-full ${
                      hudLayout.bottomStackPlacement.align === 'center'
                        ? 'items-center'
                        : 'items-start'
                    }`}
                  >
                    {chatOpen && !useTopMobileChatOverlay && (
                      <ChatPanel
                        messages={onlineChat}
                        currentPlayerId={identity.playerId}
                        playerCount={onlineLobbyPlayers.filter((p) => p.connected).length}
                        chatInput={chatInput}
                        onChatInputChange={setChatInput}
                        onSendChat={(text) => onlineManagerRef.current?.sendChat(text)}
                        onSendEmote={(emote) => onlineManagerRef.current?.sendEmote(emote)}
                        onClose={() => setChatOpen(false)}
                        language={settings.language}
                        isTouchOrMobile={false}
                        className="w-[340px] max-w-full max-h-[340px]"
                      />
                    )}

                    {voiceState.error && (
                      <div className="px-2.5 py-1 rounded-lg bg-[#061017]/92 border border-rose-400/45 text-rose-200 text-[11px] flex items-center gap-1.5 shadow-lg max-w-full">
                        <span className="truncate">{voiceState.error}</span>
                        <button
                          type="button"
                          onClick={() => voiceManagerRef.current?.clearError()}
                          className="p-0.5 rounded hover:bg-white/10 text-rose-300 shrink-0 cursor-pointer"
                        >
                          <XIcon className="w-3 h-3" />
                        </button>
                      </div>
                    )}

                    <div
                      className={`flex flex-wrap items-center gap-1.5 max-w-full ${
                        hudLayout.bottomStackPlacement.align === 'center'
                          ? 'justify-center'
                          : 'justify-start'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setChatOpen((prev) => !prev)}
                        className={`min-h-[36px] px-3 py-1 text-[11px] rounded-lg border font-semibold flex items-center gap-1.5 shadow-md cursor-pointer whitespace-nowrap transition-colors active:scale-95 ${
                          chatOpen
                            ? 'bg-sky-500/20 border-sky-400/50 text-sky-100'
                            : 'bg-[#061017]/88 hover:bg-[#0F212C] border-white/12 text-slate-200'
                        }`}
                      >
                        <MessageCircle className="w-3.5 h-3.5 text-sky-300" />
                        <span>{settings.language === 'en' ? 'Chat' : 'Sohbet'}</span>
                        {unreadChatCount > 0 && !chatOpen && (
                          <span className="font-mono-num text-[11px] font-bold text-sky-300">
                            {unreadChatCount}
                          </span>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleToggleVoiceJoin()}
                        disabled={voiceState.connecting}
                        className={`min-h-[36px] px-3 py-1 text-[11px] rounded-lg border font-semibold flex items-center gap-1.5 shadow-md cursor-pointer whitespace-nowrap transition-colors active:scale-95 ${
                          voiceState.enabled
                            ? 'bg-emerald-500/18 border-emerald-400/45 text-emerald-200'
                            : 'bg-[#061017]/88 hover:bg-[#0F212C] border-white/12 text-slate-200'
                        }`}
                      >
                        {voiceState.enabled ? (
                          <Volume2 className="w-3.5 h-3.5 text-emerald-300" />
                        ) : (
                          <Mic className="w-3.5 h-3.5 text-slate-300" />
                        )}
                        <span>
                          {voiceState.connecting
                            ? settings.language === 'en'
                              ? 'Connecting...'
                              : 'Bağlanıyor...'
                            : voiceState.enabled
                            ? settings.language === 'en'
                              ? 'Leave'
                              : 'Sesten Çık'
                            : settings.language === 'en'
                            ? 'Voice'
                            : 'Sesli Sohbet'}
                        </span>
                        {voiceState.enabled && (
                          <span className="font-mono-num text-[10px] font-bold text-emerald-300">
                            · {voiceState.connectedVoicePeerCount}
                            {voicePeersCount > 1 ? `/${Math.max(1, voicePeersCount - 1)}` : ''}
                          </span>
                        )}
                      </button>

                      {voiceState.enabled && (
                        <>
                          <button
                            type="button"
                            onClick={handleToggleVoiceMute}
                            title={
                              voiceState.muted
                                ? settings.language === 'en'
                                  ? 'Unmute Mic'
                                  : 'Mikrofonu Aç'
                                : settings.language === 'en'
                                ? 'Mute Mic'
                                : 'Mikrofonu Kapat'
                            }
                            className={`min-h-[36px] min-w-[36px] p-1.5 rounded-lg border shadow-md cursor-pointer flex items-center justify-center gap-1 transition-colors active:scale-95 ${
                              voiceState.muted
                                ? 'bg-rose-500/20 border-rose-400/50 text-rose-200'
                                : 'bg-[#061017]/88 border-emerald-400/40 text-emerald-200'
                            }`}
                          >
                            {voiceState.muted ? (
                              <MicOff className="w-3.5 h-3.5" />
                            ) : (
                              <Mic className="w-3.5 h-3.5" />
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={handleToggleVoiceMode}
                            className="min-h-[36px] px-2.5 py-1 rounded-lg bg-[#061017]/88 hover:bg-[#0F212C] border border-white/12 text-sky-200 text-[11px] font-semibold flex items-center gap-1 shadow-md cursor-pointer whitespace-nowrap transition-colors active:scale-95"
                          >
                            <Radio className="w-3 h-3 text-sky-300" />
                            <span>
                              {voiceState.mode === 'PROXIMITY'
                                ? settings.language === 'en'
                                  ? 'Proximity'
                                  : 'Yakınlık'
                                : settings.language === 'en'
                                ? 'Room'
                                : 'Oda'}
                            </span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}

              </div>
            )}

          {/* DESKTOP / HIDDEN mode: Guaranteed non-overlapping Tutorial Hint */}
          {controlsDisplayMode !== 'TOUCH' && nextTutorialStep && (
            <div
              style={{
                bottom: `${hudLayout.desktopTutorialPlacement.bottom}px`,
                left: `${hudLayout.desktopTutorialPlacement.left}px`,
                maxWidth: `${hudLayout.desktopTutorialPlacement.maxWidth}px`,
              }}
              className="pointer-events-auto absolute -translate-x-1/2 z-20 px-3.5 py-2 rounded-lg bg-[#061017]/90 border border-amber-400/35 text-xs text-slate-100 flex items-center gap-2.5 shadow-lg"
            >
              <HelpCircle className="w-4 h-4 text-amber-300 shrink-0" />
              <div className="min-w-0">
                <span className="font-semibold text-amber-200 mr-1.5">
                  {settings.language === 'en' ? nextTutorialStep.titleEn : nextTutorialStep.title}:
                </span>
                <span className="text-slate-300">
                  {settings.language === 'en' ? nextTutorialStep.textEn : nextTutorialStep.text}
                </span>
              </div>
              <button
                type="button"
                onClick={() => markTutorialStep(nextTutorialStep.id)}
                aria-label="Dismiss hint"
                className="p-1 rounded-md hover:bg-white/10 text-slate-400 hover:text-white shrink-0 cursor-pointer"
              >
                <XIcon className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* MOBILE / TOUCH / VIRTUAL KEYBOARD: Top-anchored Chat Overlay so keyboard never hides typed text */}
          {onlineActive && !isEditingLayout && chatOpen && useTopMobileChatOverlay && (
            <ChatPanel
              messages={onlineChat}
              currentPlayerId={identity.playerId}
              playerCount={onlineLobbyPlayers.filter((p) => p.connected).length}
              chatInput={chatInput}
              onChatInputChange={setChatInput}
              onSendChat={(text) => onlineManagerRef.current?.sendChat(text)}
              onSendEmote={(emote) => onlineManagerRef.current?.sendEmote(emote)}
              onClose={() => setChatOpen(false)}
              language={settings.language}
              isTouchOrMobile={true}
              keyboardOpen={visualViewportRect.keyboardOpen}
              compactHeight={visualViewportRect.height < 260}
              style={{
                top: `${Math.max(8, visualViewportRect.top + 8)}px`,
                left: `${Math.round(visualViewportRect.left + visualViewportRect.width / 2)}px`,
                width: `${Math.min(400, Math.max(250, visualViewportRect.width - 16))}px`,
                maxHeight: `${Math.min(360, Math.max(118, visualViewportRect.height - 16))}px`,
              }}
              className="absolute -translate-x-1/2 z-40"
            />
          )}

          {/* DESKTOP / HIDDEN mode: Online Chat & Quick Emotes Widget */}
          {controlsDisplayMode !== 'TOUCH' && onlineActive && !isEditingLayout && (
            <div
              style={{
                bottom: `${hudLayout.desktopChatPlacement.bottom}px`,
                left: `${hudLayout.desktopChatPlacement.left}px`,
                maxWidth: `${hudLayout.desktopChatPlacement.maxWidth}px`,
                maxHeight: `${hudLayout.desktopChatPlacement.maxHeight}px`,
              }}
              className="pointer-events-auto absolute z-30 flex flex-col gap-1.5 items-start"
            >
              {chatOpen && !useTopMobileChatOverlay && (
                <ChatPanel
                  messages={onlineChat}
                  currentPlayerId={identity.playerId}
                  playerCount={onlineLobbyPlayers.filter((p) => p.connected).length}
                  chatInput={chatInput}
                  onChatInputChange={setChatInput}
                  onSendChat={(text) => onlineManagerRef.current?.sendChat(text)}
                  onSendEmote={(emote) => onlineManagerRef.current?.sendEmote(emote)}
                  onClose={() => setChatOpen(false)}
                  language={settings.language}
                  isTouchOrMobile={false}
                  style={{
                    maxHeight: `${Math.min(360, Math.max(160, hudLayout.desktopChatPlacement.maxHeight - 44))}px`,
                  }}
                  className="w-[340px] max-w-full"
                />
              )}

              {voiceState.error && (
                <div className="px-2.5 py-1 rounded-lg bg-[#061017]/92 border border-rose-400/45 text-rose-200 text-[11px] flex items-center gap-1.5 shadow-lg max-w-xs">
                  <span className="truncate">{voiceState.error}</span>
                  <button
                    type="button"
                    onClick={() => voiceManagerRef.current?.clearError()}
                    className="p-0.5 rounded hover:bg-white/10 text-rose-300 shrink-0 cursor-pointer"
                  >
                    <XIcon className="w-3 h-3" />
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setChatOpen((prev) => !prev)}
                  className={`px-3 py-1.5 text-xs rounded-lg border font-semibold flex items-center gap-1.5 shadow-md cursor-pointer whitespace-nowrap transition-colors ${
                    chatOpen
                      ? 'bg-sky-500/20 border-sky-400/50 text-sky-100'
                      : 'bg-[#061017]/88 hover:bg-[#0F212C] border-white/12 text-slate-200'
                  }`}
                >
                  <MessageCircle className="w-3.5 h-3.5 text-sky-300" />
                  <span>{settings.language === 'en' ? 'Chat' : 'Sohbet'}</span>
                  {controlsDisplayMode === 'DESKTOP' && (
                    <span className="ui-keycap">{formatKeyCode(settings.keybindings.chat)}</span>
                  )}
                  {unreadChatCount > 0 && !chatOpen && (
                    <span className="font-mono-num text-[11px] font-bold text-sky-300">
                      {unreadChatCount}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => void handleToggleVoiceJoin()}
                  disabled={voiceState.connecting}
                  className={`px-3 py-1.5 text-xs rounded-lg border font-semibold flex items-center gap-1.5 shadow-md cursor-pointer whitespace-nowrap transition-colors ${
                    voiceState.enabled
                      ? 'bg-emerald-500/18 border-emerald-400/45 text-emerald-200'
                      : 'bg-[#061017]/88 hover:bg-[#0F212C] border-white/12 text-slate-200'
                  }`}
                >
                  {voiceState.enabled ? (
                    <Volume2 className="w-3.5 h-3.5 text-emerald-300" />
                  ) : (
                    <Mic className="w-3.5 h-3.5 text-slate-300" />
                  )}
                  <span>
                    {voiceState.connecting
                      ? settings.language === 'en'
                        ? 'Connecting...'
                        : 'Bağlanıyor...'
                      : voiceState.enabled
                      ? settings.language === 'en'
                        ? 'Leave Voice'
                        : 'Sesten Çık'
                      : settings.language === 'en'
                      ? 'Join Voice'
                      : 'Sesli Sohbet'}
                  </span>
                  {voiceState.enabled && (
                    <span className="font-mono-num text-[10px] font-bold text-emerald-300">
                      · {voiceState.connectedVoicePeerCount}
                      {voicePeersCount > 1 ? `/${Math.max(1, voicePeersCount - 1)}` : ''}
                    </span>
                  )}
                </button>

                {voiceState.enabled && (
                  <>
                    <button
                      type="button"
                      onClick={handleToggleVoiceMute}
                      title={
                        voiceState.muted
                          ? settings.language === 'en'
                            ? 'Unmute Mic'
                            : 'Mikrofonu Aç'
                          : settings.language === 'en'
                          ? 'Mute Mic'
                          : 'Mikrofonu Kapat'
                      }
                      className={`px-2 py-1.5 rounded-lg border shadow-md cursor-pointer flex items-center gap-1.5 transition-colors ${
                        voiceState.muted
                          ? 'bg-rose-500/20 border-rose-400/50 text-rose-200'
                          : 'bg-[#061017]/88 border-emerald-400/40 text-emerald-200'
                      }`}
                    >
                      {voiceState.muted ? (
                        <MicOff className="w-3.5 h-3.5" />
                      ) : (
                        <Mic className="w-3.5 h-3.5" />
                      )}
                      {controlsDisplayMode === 'DESKTOP' && (
                        <span className="ui-keycap">
                          {formatKeyCode(settings.keybindings.voiceMute)}
                        </span>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={handleToggleVoiceMode}
                      className="px-2.5 py-1.5 rounded-lg bg-[#061017]/88 hover:bg-[#0F212C] border border-white/12 text-sky-200 text-[11px] font-semibold flex items-center gap-1 shadow-md cursor-pointer whitespace-nowrap"
                      title={
                        settings.language === 'en'
                          ? 'Switch Proximity vs Room-Wide Voice'
                          : 'Yakınlık / Tüm Oda Ses Modunu Değiştir'
                      }
                    >
                      <Radio className="w-3 h-3 text-sky-300" />
                      <span>
                        {voiceState.mode === 'PROXIMITY'
                          ? settings.language === 'en'
                            ? 'Proximity'
                            : 'Yakınlık'
                          : settings.language === 'en'
                          ? 'Room'
                          : 'Oda'}
                      </span>
                    </button>

                    {voiceState.activeSpeakerIds.length > 0 && (
                      <span className="px-2.5 py-1 rounded-lg bg-[#061017]/90 border border-emerald-400/40 text-[11px] font-semibold text-emerald-300 flex items-center gap-1.5 whitespace-nowrap">
                        <Volume2 className="w-3 h-3 shrink-0" />
                        {settings.language === 'en' ? 'Speaking' : 'Konuşuyor'}
                      </span>
                    )}
                  </>
                )}
              </div>
            </div>
          )}

          {/* Bottom-Left Virtual Joystick (independently anchored & collision-solved) */}
          {controlsDisplayMode === 'TOUCH' && (
            <div
              style={{
                bottom: `${hudLayout.joystick.pad}px`,
                left: `${hudLayout.joystick.pad}px`,
              }}
              className={`pointer-events-none absolute ${isEditingLayout ? 'z-30' : 'z-10'}`}
            >
              <VirtualJoystick
                mode={settings.joystickMode}
                compact={hudLayout.isCompactTouch}
                touchLayout={activeTouchLayout}
                resolvedGeom={hudLayout.joystick}
                isEditingLayout={isEditingLayout}
                isSelected={selectedTouchButton === 'joystick'}
                language={settings.language}
                onSelectButton={setSelectedTouchButton}
                onUpdateButtonTransform={updateDraftButtonTransform}
                onDragResolve={handleDragResolve}
                onChange={(vec) => {
                  simRef.current.joystickVec = vec;
                }}
              />
            </div>
          )}

          {/* Bottom-Right Action Controls (independently anchored & collision-solved) */}
          <div
            style={{
              bottom: `${hudLayout.actionContainer.pad}px`,
              right: `${hudLayout.actionContainer.pad}px`,
            }}
            className={`pointer-events-none absolute ${isEditingLayout ? 'z-30' : 'z-10'}`}
          >
            <ActionControls
              displayMode={controlsDisplayMode}
              compact={hudLayout.isCompactTouch}
              isSailing={hudState.isSailing}
              canBoard={hudState.canBoard}
              canDisembark={hudState.canDisembark}
              canDig={hudState.canDig}
              equippedWeapon={hudState.equippedWeapon}
              digCooldownPct={hudState.digCooldownPct}
              cannonCooldownPct={hudState.cannonCooldownPct}
              attackCooldownPct={hudState.attackCooldownPct}
              radarCooldownPct={hudState.radarCooldownPct}
              abilityCooldownPct={hudState.abilityCooldownPct}
              lastRadar={lastRadar}
              colorblindMode={settings.colorblindMode}
              language={settings.language}
              abilityKeyLabel={formatKeyCode(settings.keybindings.ability)}
              keyLabels={{
                digOrFire: formatKeyCode(settings.keybindings.digOrFire),
                attack: formatKeyCode(settings.keybindings.attack),
                boat: formatKeyCode(settings.keybindings.boat),
                radar: formatKeyCode(settings.keybindings.radar),
                ability: formatKeyCode(settings.keybindings.ability),
                fish: formatKeyCode(settings.keybindings.fish),
                stance: formatKeyCode(settings.keybindings.stance),
                repair: formatKeyCode(settings.keybindings.repair),
              }}
              canFish={hudState.canFish}
              isFishing={hudState.isFishing}
              fishingBite={hudState.fishingBite}
              repairKits={hudState.repairKits}
              armyStance={hudState.armyStance}
              hasSoldiers={save.kingdom.soldiers.length > 0}
              interactLabel={hudState.interactLabel}
              touchLayout={activeTouchLayout}
              resolvedContainer={hudLayout.actionContainer}
              resolvedButtons={hudLayout.actionButtons}
              radarToastPlacement={hudLayout.radarToastPlacement}
              desktopMaxWidth={hudLayout.desktopActionBar.maxWidth}
              isEditingLayout={isEditingLayout}
              selectedButtonId={selectedTouchButton}
              onSelectButton={setSelectedTouchButton}
              onUpdateButtonTransform={updateDraftButtonTransform}
              onDragResolve={handleDragResolve}
              onDig={handleDig}
              onFireCannons={handleFireCannons}
              onAttackLand={handleAttackLand}
              onToggleBoat={handleToggleBoat}
              onInteract={handlePrimaryInteract}
              onRadar={handleRadar}
              onTriggerAbility={handleTriggerAbility}
              onFish={handleFishAction}
              onUseRepairKit={handleUseRepairKit}
              onCycleStance={handleCycleStance}
            />
          </div>

          {/* Interactive Touch Button Layout Editor Toolbar (Positioned in open clear space) */}
          {isEditingLayout && (
            <>
              <div className="pointer-events-none fixed inset-0 bg-[#040B11]/45 z-20" />
              <div
                style={{
                  top: `${hudLayout.editorToolbarPlacement.top}px`,
                  left: `${hudLayout.editorToolbarPlacement.left}px`,
                  width: `${hudLayout.editorToolbarPlacement.width}px`,
                }}
                className="pointer-events-auto fixed z-40 rounded-xl bg-[#0A1720]/96 border border-white/12 shadow-[0_24px_60px_rgba(0,0,0,0.75)] divide-y divide-white/[0.07]"
              >
                <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Move className="w-4 h-4 text-amber-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-50 truncate">
                        {settings.language === 'en'
                          ? 'Drag, resize & set opacity'
                          : 'Konum, boyut ve opaklık düzenle'}
                      </div>
                      {selectedTouchButton && (
                        <div className="text-[11px] text-amber-300 truncate">
                          {settings.language === 'en' ? 'Selected: ' : 'Seçili: '}
                          {selectedTouchButton === 'digOrFire'
                            ? settings.language === 'en'
                              ? 'Dig / Fire'
                              : 'Kazı Yap / Top At'
                            : selectedTouchButton === 'boatOrInteract'
                            ? settings.language === 'en'
                              ? 'Ship / Interact'
                              : 'Tekne / Etkileşim'
                            : selectedTouchButton === 'attack'
                            ? settings.language === 'en'
                              ? 'Attack'
                              : 'Saldır'
                            : selectedTouchButton === 'radar'
                            ? 'Radar'
                            : selectedTouchButton === 'ability'
                            ? settings.language === 'en'
                              ? 'Order'
                              : 'Savaş Emri'
                            : selectedTouchButton === 'fish'
                            ? settings.language === 'en'
                              ? 'Fishing'
                              : 'Olta'
                            : selectedTouchButton === 'stance'
                            ? settings.language === 'en'
                              ? 'Army Stance'
                              : 'Ordu Düzeni'
                            : selectedTouchButton === 'repair'
                            ? settings.language === 'en'
                              ? 'Repair Kit'
                              : 'Tamir Kiti'
                            : selectedTouchButton === 'minimap'
                            ? settings.language === 'en'
                              ? 'Mini Map'
                              : 'Mini Harita'
                            : selectedTouchButton === 'weaponPanel'
                            ? settings.language === 'en'
                              ? 'Weapon Panel'
                              : 'Silah Paneli'
                            : settings.language === 'en'
                            ? 'Move Joystick'
                            : 'Hareket Joystick'}
                        </div>
                      )}
                    </div>
                  </div>

                  {selectedTouchButton && (
                    <div className="flex items-center gap-1 shrink-0 bg-[#061017] border border-white/10 rounded-lg px-1 py-1">
                      <button
                        type="button"
                        aria-label="Küçült"
                        onClick={() => {
                          const minScale =
                            selectedTouchButton === 'minimap' ||
                            selectedTouchButton === 'weaponPanel'
                              ? 0.65
                              : 0.75;
                          const cur = draftTouchLayout[selectedTouchButton] ?? { dx: 0, dy: 0, scale: 1 };
                          const nextScale = Math.max(minScale, Math.round(((cur.scale ?? 1) - 0.1) * 100) / 100);
                          const resolved = handleDragResolve(selectedTouchButton, { ...cur, scale: nextScale });
                          updateDraftButtonTransform(selectedTouchButton, resolved);
                        }}
                        className="w-7 h-7 rounded-md hover:bg-white/10 active:scale-95 text-slate-200 flex items-center justify-center cursor-pointer"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="font-mono-num text-[11px] font-bold text-slate-100 w-10 text-center">
                        %{Math.round((draftTouchLayout[selectedTouchButton]?.scale ?? 1) * 100)}
                      </span>
                      <button
                        type="button"
                        aria-label="Büyüt"
                        onClick={() => {
                          const maxScale =
                            selectedTouchButton === 'minimap'
                              ? 1.6
                              : selectedTouchButton === 'weaponPanel'
                              ? 1.45
                              : 1.35;
                          const cur = draftTouchLayout[selectedTouchButton] ?? { dx: 0, dy: 0, scale: 1 };
                          const nextScale = Math.min(maxScale, Math.round(((cur.scale ?? 1) + 0.1) * 100) / 100);
                          const resolved = handleDragResolve(selectedTouchButton, { ...cur, scale: nextScale });
                          updateDraftButtonTransform(selectedTouchButton, resolved);
                        }}
                        className="w-7 h-7 rounded-md hover:bg-white/10 active:scale-95 text-slate-200 flex items-center justify-center cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        title={settings.language === 'en' ? 'Reset Selected' : 'Seçili Öğeyi Sıfırla'}
                        onClick={() => {
                          setDraftTouchLayout((prev) => {
                            const next = { ...prev };
                            delete next[selectedTouchButton];
                            return next;
                          });
                        }}
                        className="w-7 h-7 rounded-md hover:bg-white/10 active:scale-95 text-sky-300 flex items-center justify-center cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                {/* Opacity slider for selected element + Apply to All */}
                {selectedTouchButton && (() => {
                  const curOpacity = draftTouchLayout[selectedTouchButton]?.opacity ?? 1;
                  const opacityPct = Math.round(curOpacity * 100);
                  return (
                    <div className="flex items-center gap-2.5 px-3.5 py-2">
                      <span className="text-[11px] font-semibold text-slate-400 whitespace-nowrap shrink-0">
                        {settings.language === 'en' ? 'Opacity' : 'Opaklık'}
                      </span>
                      <input
                        type="range"
                        min={25}
                        max={100}
                        step={5}
                        value={opacityPct}
                        aria-label={settings.language === 'en' ? 'Control Opacity' : 'Kontrol Opaklığı'}
                        onChange={(e) => {
                          const nextOpacity = Math.max(0.25, Math.min(1, Number(e.target.value) / 100));
                          const cur = draftTouchLayout[selectedTouchButton] ?? { dx: 0, dy: 0, scale: 1 };
                          updateDraftButtonTransform(selectedTouchButton, {
                            ...cur,
                            opacity: nextOpacity,
                          });
                        }}
                        className="flex-1 min-w-0 accent-amber-400 cursor-pointer"
                      />
                      <span className="font-mono-num text-[11px] font-bold text-amber-300 w-9 text-right shrink-0">
                        %{opacityPct}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const targetIds: TouchButtonId[] =
                            controlsDisplayMode === 'TOUCH'
                              ? [...ALL_ACTION_BUTTON_KEYS, 'joystick', 'minimap', 'weaponPanel']
                              : ['minimap', 'weaponPanel'];
                          setDraftTouchLayout((prev) => {
                            const next = { ...prev };
                            for (const id of targetIds) {
                              const cur = next[id] ?? { dx: 0, dy: 0, scale: 1 };
                              next[id] = { ...cur, opacity: curOpacity };
                            }
                            return next;
                          });
                        }}
                        title={
                          settings.language === 'en'
                            ? 'Apply this opacity to all controls'
                            : 'Bu opaklığı tüm kontrollere uygula'
                        }
                        className="min-h-[30px] px-2.5 py-1 rounded-md bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-[11px] font-semibold text-slate-200 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {settings.language === 'en' ? 'All' : 'Tümüne'}
                      </button>
                    </div>
                  );
                })()}

                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 bg-[#08131B] rounded-b-xl">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setDraftTouchLayout({})}
                      className="min-h-[34px] px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 text-xs font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>{settings.language === 'en' ? 'Reset' : 'Varsayılan'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedTouchButton('minimap')}
                      className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                        selectedTouchButton === 'minimap'
                          ? 'bg-sky-500/18 border-sky-400/50 text-sky-200'
                          : 'bg-white/[0.05] hover:bg-white/10 border-white/10 text-slate-300'
                      }`}
                    >
                      {settings.language === 'en' ? 'Mini Map' : 'Mini Harita'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedTouchButton('weaponPanel')}
                      className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                        selectedTouchButton === 'weaponPanel'
                          ? 'bg-amber-400/18 border-amber-400/50 text-amber-200'
                          : 'bg-white/[0.05] hover:bg-white/10 border-white/10 text-slate-300'
                      }`}
                    >
                      {settings.language === 'en' ? 'Weapon Panel' : 'Silah Paneli'}
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setActiveModal('NONE')}
                      className="min-h-[36px] px-3 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 text-xs font-semibold cursor-pointer whitespace-nowrap"
                    >
                      {settings.language === 'en' ? 'Cancel' : 'İptal'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSettings((prev) => ({
                          ...prev,
                          touchControls:
                            prev.touchControls === 'HIDDEN' &&
                            Object.keys(draftTouchLayout).some(
                              (k) => k !== 'minimap' && k !== 'weaponPanel'
                            )
                              ? 'ALWAYS'
                              : prev.touchControls,
                          touchLayout: draftTouchLayout,
                        }));
                        setActiveModal('NONE');
                      }}
                      className="min-h-[36px] px-3.5 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>{settings.language === 'en' ? 'Save' : 'Kaydet'}</span>
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {activeModal === 'MAP' && (
        <LazyModalBoundary onError={() => setActiveModal('NONE')}>
        <MapModal
          worldManager={worldManagerRef.current}
          discoveredIslandIds={save.discoveredIslandIds}
          openedTreasureIds={save.openedTreasureIds}
          dugCraters={save.dugCraters}
          kingdom={save.kingdom}
          playerPos={{ x: simRef.current.playerX, y: simRef.current.playerY }}
          boatPos={{ x: simRef.current.boatX, y: simRef.current.boatY }}
          isSailing={simRef.current.isSailing}
          mapPin={save.mapPin ?? null}
          onlineMode={onlineActive}
          onlinePlayers={onlineLobbyPlayers.filter((p) => p.id !== identity.playerId)}
          onlineIslandOwners={onlineIslandOwnersForDisplay}
          colorblindMode={settings.colorblindMode}
          language={settings.language}
          useMobileLayout={controlsDisplayMode === 'TOUCH' || hudLayout.isCompactTouch}
          onSetMapPin={(pin) => commitSave((prev) => ({ ...prev, mapPin: pin }), false)}
          onFastTravel={handleFastTravel}
          onClose={() => setActiveModal('NONE')}
        />
        </LazyModalBoundary>
      )}

      {activeModal === 'SHOP' && (
        <LazyModalBoundary onError={() => setActiveModal('NONE')}>
        <ShopModal
          gold={save.gold}
          bag={save.bag}
          upgrades={save.upgrades}
          nearDock={hudState.nearDock}
          wood={save.wood ?? 0}
          iron={save.iron ?? 0}
          repairKits={save.repairKits ?? 0}
          caughtFishCount={save.caughtFishCount ?? 0}
          ownedPets={save.ownedPets ?? []}
          activePet={save.activePet ?? null}
          unlockedWeapons={save.unlockedWeapons}
          equippedWeapon={save.equippedWeapon}
          weaponSlots={
            normalizeWeaponSlots(
              save.weaponSlots,
              save.unlockedWeapons,
              save.equippedWeapon
            ).weaponSlots
          }
          language={settings.language}
          onlineMode={onlineActive}
          onSellAll={handleSellAll}
          onSellItem={handleSellItem}
          onBuyUpgrade={handleBuyUpgrade}
          onEquipWeapon={handleEquipWeapon}
          onBuyWeapon={handleBuyWeapon}
          onSellResources={handleSellResources}
          onCraftRepairKit={handleCraftRepairKit}
          onUseRepairKit={handleUseRepairKit}
          onAdoptPet={handleAdoptPet}
          onEquipPet={handleEquipPet}
          onClose={() => setActiveModal('NONE')}
        />
        </LazyModalBoundary>
      )}

      {activeModal === 'KINGDOM' && (
        <LazyModalBoundary onError={() => setActiveModal('NONE')}>
        <KingdomModal
          gold={save.gold}
          kingdom={save.kingdom}
          nationIslandCounts={nationIslandCounts}
          onlineMode={onlineActive}
          onlineRule={onlineRoomInfo?.rule}
          onlineSelfId={identity.playerId}
          onlinePlayers={onlineLobbyPlayers}
          onlineWarDeclarations={onlineWarDeclarations}
          armyStance={save.armyStance ?? 'CHARGE'}
          wood={save.wood ?? 0}
          iron={save.iron ?? 0}
          fortTurretIslandIds={save.fortTurretIslandIds ?? []}
          ownedIslands={ownedIslandsForModal}
          language={settings.language}
          onFoundKingdom={handleFoundKingdom}
          onRecruitSoldier={handleRecruitSoldier}
          onUpgradeArmy={handleUpgradeArmy}
          onRecruitShip={handleRecruitShip}
          onHealArmy={handleHealArmy}
          onDeclareWar={handleDeclareWar}
          onDeclareOnlineWar={handleDeclareOnlineWar}
          onSetArmyStance={handleSetArmyStance}
          onBuildFortTurret={handleBuildFortTurret}
          onClose={() => setActiveModal('NONE')}
        />
        </LazyModalBoundary>
      )}

      {activeModal === 'JOURNAL' && (
        <LazyModalBoundary onError={() => setActiveModal('NONE')}>
        <JournalModal
          save={save}
          language={settings.language}
          onClaimMilestone={handleClaimMilestone}
          onClose={() => setActiveModal('NONE')}
        />
        </LazyModalBoundary>
      )}

      {activeModal === 'SETTINGS' && (
        <SettingsModal
          settings={settings}
          worldSeed={save.worldSeed}
          onlineMode={onlineActive}
          onlineRoomId={onlineRoomInfo?.roomId}
          isTouchDevice={isCoarseDevice}
          onUpdateSettings={setSettings}
          onResetSave={handleResetSave}
          onQuickSave={handleQuickSave}
          onSaveToSlot={handleSaveToSlot}
          onLoadFromSlot={handleLoadFromSlot}
          onStartWithSeed={handleStartWithSeed}
          onExportSave={handleExportSave}
          onImportSave={handleImportSave}
          onLeaveToMenu={phase === 'PLAYING' ? handleLeaveToMenu : undefined}
          onOpenLayoutEditor={phase === 'PLAYING' ? openLayoutEditor : undefined}
          onClose={() => setActiveModal('NONE')}
        />
      )}

      {showLandscapeGate && (
        <LandscapeGateOverlay
          language={settings.language}
          onContinuePortrait={() => setDismissPortraitHint(true)}
        />
      )}
    </div>
  );
}
