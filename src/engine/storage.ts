import {
  GameSettings,
  KeybindingsConfig,
  SaveData,
  TouchButtonId,
  TouchLayoutConfig,
  WeaponId,
} from '../types/game';
import { getMaxBoatHp } from './upgrades';
import { normalizeWeaponSlots } from './weapons';
import { clampWorldY, WORLD_CONFIG, wrapWorldX } from './worldConfig';
import { worldMapProvider } from './worldMapProvider';

const SAVE_KEY = 'tropik_ada_save_v1';
const SETTINGS_KEY = 'tropik_ada_settings_v1';
const SLOT_KEY_PREFIX = 'tropik_ada_save_slot_';

export const DEFAULT_KEYBINDINGS: KeybindingsConfig = {
  digOrFire: 'Space',
  attack: 'KeyF',
  boat: 'KeyE',
  radar: 'KeyR',
  ability: 'KeyQ',
  fish: 'KeyG',
  stance: 'KeyV',
  repair: 'KeyH',
  chat: 'KeyC',
  voiceMute: 'KeyB',
  map: 'KeyM',
  shop: 'KeyT',
  kingdom: 'KeyK',
  journal: 'KeyJ',
  reload: 'KeyX',
  switchWeapon: 'KeyZ',
};

function getRegionIdForCoords(x: number, y: number): string {
  const sx = Math.floor(wrapWorldX(x) / WORLD_CONFIG.REGION_SIZE_METERS);
  const sy = Math.floor(clampWorldY(y) / WORLD_CONFIG.REGION_SIZE_METERS);
  return `island_${sx}_${sy}`;
}

export function createInitialSave(worldSeed?: number): SaveData {
  const seed = worldSeed ?? Math.floor(100000 + Math.random() * 899999);
  const spawn = worldMapProvider.pickRandomCoastalSpawn(seed);
  const regionId = getRegionIdForCoords(spawn.playerX, spawn.playerY);
  return {
    version: 3,
    worldSeed: seed,
    gold: 50,
    totalGoldEarned: 50,
    treasuresFoundCount: 0,
    enemiesSunkCount: 0,
    landEnemiesDefeated: 0,
    boatHp: 100,
    playerHp: 100,
    equippedWeapon: null,
    weaponSlots: [],
    unlockedWeapons: [],
    collectedPickupIds: [],
    bag: [],
    upgrades: {
      shovelLevel: 1,
      boatLevel: 1,
      radarLevel: 1,
      luckLevel: 1,
      cannonLevel: 1,
      hullPlatingLevel: 1,
      crewSkillLevel: 1,
      repairShellsLevel: 1,
    },
    kingdom: {
      founded: false,
      name: 'Turkuaz Cumhuriyeti',
      bannerColor: '#10B981',
      armyLevel: 1,
      conqueredIslandIds: [],
      islandOwners: {},
      atWarWith: [],
      soldiers: [],
      escortShipCount: 0,
    },
    dugCraters: [],
    openedTreasureIds: [],
    discoveredIslandIds: [regionId],
    discoveredHarborIds: [],
    playTimeSec: 0,
    worldTimeSec: 36, // Start in bright morning light
    collectedRelicIds: [],
    claimedMilestoneIds: [],
    unlockedAchievementIds: [],
    tutorialCompleted: [],
    stormsSurvivedCount: 0,
    wood: 0,
    iron: 0,
    repairKits: 1,
    caughtFishCount: 0,
    ownedPets: [],
    activePet: null,
    armyStance: 'CHARGE',
    fortTurretIslandIds: [],
    harvestedNodeIds: [],
    discoveredLogIds: [],
    soldiersLostCount: 0,
    shipsLostCount: 0,
    conquestHistory: [],
    openedCaveChestIds: [],
    clearedCaveIds: [],
    arenaWinsCount: 0,
    cavesExploredCount: 0,
    mapPin: null,
    player: {
      x: spawn.playerX,
      y: spawn.playerY,
      angle: spawn.boatAngle,
      isSailing: false,
    },
    boat: {
      x: spawn.boatX,
      y: spawn.boatY,
      angle: spawn.boatAngle + Math.PI * 0.5,
    },
  };
}

export function normalizeSaveData(rawObj: unknown): SaveData | null {
  try {
    const parsed = rawObj as Partial<SaveData>;
    if (!parsed || typeof parsed.worldSeed !== 'number' || !parsed.player || !parsed.boat || !parsed.upgrades) {
      return null;
    }
    const boatLevel = Math.max(1, Math.min(8, parsed.upgrades.boatLevel ?? 1));
    const maxHp = getMaxBoatHp(boatLevel);
    const rawUnlocked = Array.isArray(parsed.unlockedWeapons)
      ? (parsed.unlockedWeapons as WeaponId[])
      : [];
    const rawSlots = Array.isArray(parsed.weaponSlots)
      ? (parsed.weaponSlots as WeaponId[])
      : undefined;
    const weaponState = normalizeWeaponSlots(
      rawSlots,
      rawUnlocked,
      parsed.equippedWeapon ?? null
    );

    const isLegacySave = (parsed.version ?? 0) < 3;
    const rawPx = typeof parsed.player?.x === 'number' && Number.isFinite(parsed.player.x) ? parsed.player.x : 0;
    const rawPy = typeof parsed.player?.y === 'number' && Number.isFinite(parsed.player.y) ? parsed.player.y : 0;
    const rawBx = typeof parsed.boat?.x === 'number' && Number.isFinite(parsed.boat.x) ? parsed.boat.x : 0;
    const rawBy = typeof parsed.boat?.y === 'number' && Number.isFinite(parsed.boat.y) ? parsed.boat.y : 0;

    let finalPlayerX = wrapWorldX(rawPx);
    let finalPlayerY = clampWorldY(rawPy);
    let finalBoatX = wrapWorldX(rawBx);
    let finalBoatY = clampWorldY(rawBy);
    let finalIsSailing = Boolean(parsed.player?.isSailing);
    let finalAngle =
      typeof parsed.player?.angle === 'number' && Number.isFinite(parsed.player.angle)
        ? parsed.player.angle
        : 0;
    let finalBoatAngle =
      typeof parsed.boat?.angle === 'number' && Number.isFinite(parsed.boat.angle)
        ? parsed.boat.angle
        : 0;

    if (isLegacySave || (rawPx === 0 && rawPy === 0 && rawBx === 0 && rawBy === 0)) {
      const migratedSpawn = worldMapProvider.pickRandomCoastalSpawn(parsed.worldSeed);
      finalPlayerX = migratedSpawn.playerX;
      finalPlayerY = migratedSpawn.playerY;
      finalBoatX = migratedSpawn.boatX;
      finalBoatY = migratedSpawn.boatY;
      finalIsSailing = false;
      finalAngle = migratedSpawn.boatAngle;
      finalBoatAngle = migratedSpawn.boatAngle + Math.PI * 0.5;
    }

    const startRegionId = getRegionIdForCoords(finalPlayerX, finalPlayerY);
    const rawDiscovered = Array.isArray(parsed.discoveredIslandIds)
      ? parsed.discoveredIslandIds
      : [startRegionId];

    return {
      version: 3,
      worldSeed: parsed.worldSeed,
      gold: typeof parsed.gold === 'number' ? parsed.gold : 0,
      totalGoldEarned: typeof parsed.totalGoldEarned === 'number' ? parsed.totalGoldEarned : 0,
      treasuresFoundCount:
        typeof parsed.treasuresFoundCount === 'number' ? parsed.treasuresFoundCount : 0,
      enemiesSunkCount:
        typeof parsed.enemiesSunkCount === 'number' ? parsed.enemiesSunkCount : 0,
      landEnemiesDefeated:
        typeof parsed.landEnemiesDefeated === 'number' ? parsed.landEnemiesDefeated : 0,
      boatHp:
        typeof parsed.boatHp === 'number' ? Math.max(25, Math.min(maxHp, parsed.boatHp)) : maxHp,
      playerHp:
        typeof parsed.playerHp === 'number' ? Math.max(25, Math.min(125, parsed.playerHp)) : 100,
      equippedWeapon: weaponState.equippedWeapon,
      weaponSlots: weaponState.weaponSlots,
      unlockedWeapons: weaponState.unlockedWeapons,
      collectedPickupIds: Array.isArray(parsed.collectedPickupIds) ? parsed.collectedPickupIds : [],
      bag: Array.isArray(parsed.bag) ? parsed.bag : [],
      upgrades: {
        shovelLevel: parsed.upgrades.shovelLevel ?? 1,
        boatLevel,
        radarLevel: parsed.upgrades.radarLevel ?? 1,
        luckLevel: parsed.upgrades.luckLevel ?? 1,
        cannonLevel: parsed.upgrades.cannonLevel ?? 1,
        hullPlatingLevel: parsed.upgrades.hullPlatingLevel ?? 1,
        crewSkillLevel: parsed.upgrades.crewSkillLevel ?? 1,
        repairShellsLevel: parsed.upgrades.repairShellsLevel ?? 1,
      },
      kingdom: {
        founded: Boolean(parsed.kingdom?.founded),
        name:
          typeof parsed.kingdom?.name === 'string' && parsed.kingdom.name.trim()
            ? parsed.kingdom.name
            : 'Turkuaz Cumhuriyeti',
        bannerColor:
          typeof parsed.kingdom?.bannerColor === 'string'
            ? parsed.kingdom.bannerColor
            : '#10B981',
        armyLevel:
          typeof parsed.kingdom?.armyLevel === 'number' && parsed.kingdom.armyLevel >= 1
            ? parsed.kingdom.armyLevel
            : 1,
        conqueredIslandIds: Array.isArray(parsed.kingdom?.conqueredIslandIds)
          ? parsed.kingdom.conqueredIslandIds
          : [],
        islandOwners:
          parsed.kingdom?.islandOwners && typeof parsed.kingdom.islandOwners === 'object'
            ? parsed.kingdom.islandOwners
            : {},
        atWarWith: Array.isArray(parsed.kingdom?.atWarWith) ? parsed.kingdom.atWarWith : [],
        soldiers: Array.isArray(parsed.kingdom?.soldiers) ? parsed.kingdom.soldiers : [],
        escortShipCount:
          typeof parsed.kingdom?.escortShipCount === 'number' ? parsed.kingdom.escortShipCount : 0,
      },
      dugCraters: !isLegacySave && Array.isArray(parsed.dugCraters)
        ? parsed.dugCraters.map((c) => ({ ...c, depth: c.depth ?? 1 }))
        : [],
      openedTreasureIds: Array.isArray(parsed.openedTreasureIds) ? parsed.openedTreasureIds : [],
      discoveredIslandIds: isLegacySave
        ? [startRegionId]
        : rawDiscovered.length > 0
        ? rawDiscovered
        : [startRegionId],
      discoveredHarborIds: Array.isArray(parsed.discoveredHarborIds)
        ? parsed.discoveredHarborIds
        : [],
      playTimeSec: typeof parsed.playTimeSec === 'number' ? parsed.playTimeSec : 0,
      worldTimeSec: typeof parsed.worldTimeSec === 'number' ? parsed.worldTimeSec : 36,
      collectedRelicIds: Array.isArray(parsed.collectedRelicIds) ? parsed.collectedRelicIds : [],
      claimedMilestoneIds: Array.isArray(parsed.claimedMilestoneIds) ? parsed.claimedMilestoneIds : [],
      unlockedAchievementIds: Array.isArray(parsed.unlockedAchievementIds)
        ? parsed.unlockedAchievementIds
        : [],
      tutorialCompleted: Array.isArray(parsed.tutorialCompleted) ? parsed.tutorialCompleted : [],
      stormsSurvivedCount:
        typeof parsed.stormsSurvivedCount === 'number' ? parsed.stormsSurvivedCount : 0,
      wood: typeof parsed.wood === 'number' ? parsed.wood : 0,
      iron: typeof parsed.iron === 'number' ? parsed.iron : 0,
      repairKits: typeof parsed.repairKits === 'number' ? parsed.repairKits : 1,
      caughtFishCount: typeof parsed.caughtFishCount === 'number' ? parsed.caughtFishCount : 0,
      ownedPets: Array.isArray(parsed.ownedPets) ? parsed.ownedPets : [],
      activePet: parsed.activePet ?? null,
      armyStance:
        parsed.armyStance === 'FOLLOW' || parsed.armyStance === 'DEFEND'
          ? parsed.armyStance
          : 'CHARGE',
      fortTurretIslandIds: Array.isArray(parsed.fortTurretIslandIds)
        ? parsed.fortTurretIslandIds
        : [],
      harvestedNodeIds: Array.isArray(parsed.harvestedNodeIds)
        ? parsed.harvestedNodeIds
        : [],
      discoveredLogIds: Array.isArray(parsed.discoveredLogIds)
        ? parsed.discoveredLogIds
        : [],
      soldiersLostCount:
        typeof parsed.soldiersLostCount === 'number' ? parsed.soldiersLostCount : 0,
      shipsLostCount:
        typeof parsed.shipsLostCount === 'number' ? parsed.shipsLostCount : 0,
      conquestHistory: Array.isArray(parsed.conquestHistory)
        ? parsed.conquestHistory
        : [],
      openedCaveChestIds: Array.isArray(parsed.openedCaveChestIds)
        ? parsed.openedCaveChestIds
        : [],
      clearedCaveIds: Array.isArray(parsed.clearedCaveIds) ? parsed.clearedCaveIds : [],
      arenaWinsCount: typeof parsed.arenaWinsCount === 'number' ? parsed.arenaWinsCount : 0,
      cavesExploredCount:
        typeof parsed.cavesExploredCount === 'number' ? parsed.cavesExploredCount : 0,
      mapPin:
        !isLegacySave &&
        parsed.mapPin &&
        typeof parsed.mapPin.x === 'number' &&
        Number.isFinite(parsed.mapPin.x) &&
        typeof parsed.mapPin.y === 'number' &&
        Number.isFinite(parsed.mapPin.y)
          ? {
              x: wrapWorldX(parsed.mapPin.x),
              y: clampWorldY(parsed.mapPin.y),
              label:
                typeof parsed.mapPin.label === 'string' && parsed.mapPin.label.trim()
                  ? parsed.mapPin.label
                  : 'Harita İşareti',
            }
          : null,
      player: {
        x: finalPlayerX,
        y: finalPlayerY,
        angle: finalAngle,
        isSailing: finalIsSailing,
      },
      boat: {
        x: finalBoatX,
        y: finalBoatY,
        angle: finalBoatAngle,
      },
    };
  } catch {
    return null;
  }
}

export function loadSaveData(): SaveData | null {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    return normalizeSaveData(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function persistSaveData(data: SaveData): void {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(data));
  } catch {
    // Ignore quota errors cleanly
  }
}

export function clearSaveData(): void {
  try {
    localStorage.removeItem(SAVE_KEY);
  } catch {
    // Ignore
  }
}

export interface SaveSlotSummary {
  slot: number;
  savedAt: number;
  gold: number;
  worldSeed: number;
  discoveredCount: number;
  conqueredCount: number;
  boatLevel: number;
}

export function saveToSlot(slot: number, data: SaveData): void {
  try {
    localStorage.setItem(
      `${SLOT_KEY_PREFIX}${slot}`,
      JSON.stringify({ savedAt: Date.now(), data })
    );
  } catch {
    // Ignore quota errors
  }
}

export function loadFromSlot(slot: number): SaveData | null {
  try {
    const raw = localStorage.getItem(`${SLOT_KEY_PREFIX}${slot}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: number; data?: unknown };
    return normalizeSaveData(parsed.data ?? parsed);
  } catch {
    return null;
  }
}

export function listSaveSlots(): Array<SaveSlotSummary | null> {
  return [1, 2, 3].map((slot) => {
    try {
      const raw = localStorage.getItem(`${SLOT_KEY_PREFIX}${slot}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { savedAt?: number; data?: Partial<SaveData> };
      const d = parsed.data;
      if (!d || typeof d.worldSeed !== 'number') return null;
      return {
        slot,
        savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
        gold: typeof d.gold === 'number' ? d.gold : 0,
        worldSeed: d.worldSeed,
        discoveredCount: Array.isArray(d.discoveredIslandIds) ? d.discoveredIslandIds.length : 1,
        conqueredCount: Array.isArray(d.kingdom?.conqueredIslandIds)
          ? d.kingdom.conqueredIslandIds.length
          : 0,
        boatLevel: d.upgrades?.boatLevel ?? 1,
      };
    } catch {
      return null;
    }
  });
}

const VALID_TOUCH_BUTTON_IDS: TouchButtonId[] = [
  'digOrFire',
  'boatOrInteract',
  'attack',
  'radar',
  'ability',
  'fish',
  'stance',
  'repair',
  'joystick',
  'minimap',
  'weaponPanel',
];

function normalizeTouchLayout(raw: unknown): TouchLayoutConfig {
  if (!raw || typeof raw !== 'object') return {};
  const record = raw as Record<string, unknown>;
  const clean: TouchLayoutConfig = {};
  for (const id of VALID_TOUCH_BUTTON_IDS) {
    const entry = record[id];
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const dx = typeof obj.dx === 'number' && Number.isFinite(obj.dx) ? obj.dx : 0;
    const dy = typeof obj.dy === 'number' && Number.isFinite(obj.dy) ? obj.dy : 0;
    const rawScale = typeof obj.scale === 'number' && Number.isFinite(obj.scale) ? obj.scale : 1;
    const minScale = id === 'minimap' || id === 'weaponPanel' ? 0.65 : 0.75;
    const maxScale = id === 'minimap' ? 1.6 : id === 'weaponPanel' ? 1.45 : 1.35;
    const scale = Math.max(minScale, Math.min(maxScale, rawScale));
    const rawOpacity =
      typeof obj.opacity === 'number' && Number.isFinite(obj.opacity) ? obj.opacity : 1;
    const opacity = Math.max(0.25, Math.min(1, Math.round(rawOpacity * 100) / 100));
    if (dx !== 0 || dy !== 0 || scale !== 1 || opacity !== 1) {
      clean[id] = { dx, dy, scale, ...(opacity !== 1 ? { opacity } : {}) };
    }
  }
  return clean;
}

function clampVolume(raw: unknown, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(0, Math.min(100, Math.round(raw)));
}

export const DEFAULT_SETTINGS: GameSettings = {
  soundEnabled: true,
  ambientEnabled: true,
  masterVolume: 100,
  sfxVolume: 100,
  ambientVolume: 80,
  autoFullscreen: false,
  joystickMode: 'FIXED',
  showWaves: true,
  touchControls: 'AUTO',
  touchLayout: {},
  desktopShowActionBar: true,
  desktopShowSettingsButton: true,
  desktopShowHudButtons: true,
  colorblindMode: false,
  screenShakeIntensity: 100,
  showTutorialHints: true,
  language: 'tr',
  keybindings: { ...DEFAULT_KEYBINDINGS },
};

export function loadSettings(): GameSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) {
      return {
        ...DEFAULT_SETTINGS,
        touchLayout: {},
        keybindings: { ...DEFAULT_KEYBINDINGS },
      };
    }
    const parsed = JSON.parse(raw) as Partial<GameSettings>;
    return {
      soundEnabled: parsed.soundEnabled ?? true,
      ambientEnabled: parsed.ambientEnabled ?? true,
      masterVolume: clampVolume(parsed.masterVolume, 100),
      sfxVolume: clampVolume(parsed.sfxVolume, 100),
      ambientVolume: clampVolume(parsed.ambientVolume, 80),
      autoFullscreen: parsed.autoFullscreen ?? false,
      joystickMode: parsed.joystickMode === 'DYNAMIC' ? 'DYNAMIC' : 'FIXED',
      showWaves: parsed.showWaves ?? true,
      touchControls:
        parsed.touchControls === 'ALWAYS' || parsed.touchControls === 'HIDDEN'
          ? parsed.touchControls
          : 'AUTO',
      touchLayout: normalizeTouchLayout(parsed.touchLayout),
      desktopShowActionBar: parsed.desktopShowActionBar ?? true,
      desktopShowSettingsButton: parsed.desktopShowSettingsButton ?? true,
      desktopShowHudButtons: parsed.desktopShowHudButtons ?? true,
      colorblindMode: parsed.colorblindMode ?? false,
      screenShakeIntensity:
        typeof parsed.screenShakeIntensity === 'number'
          ? Math.max(0, Math.min(100, parsed.screenShakeIntensity))
          : 100,
      showTutorialHints: parsed.showTutorialHints ?? true,
      language: parsed.language === 'en' ? 'en' : 'tr',
      keybindings: {
        ...DEFAULT_KEYBINDINGS,
        ...(parsed.keybindings ?? {}),
      },
    };
  } catch {
    return {
      ...DEFAULT_SETTINGS,
      touchLayout: {},
      keybindings: { ...DEFAULT_KEYBINDINGS },
    };
  }
}

export function persistSettings(settings: GameSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore
  }
}
