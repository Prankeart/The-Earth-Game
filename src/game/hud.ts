import {
  getCannonCooldownMs,
  getDigCooldownMs,
  getMaxBoatHp,
  getRadarCooldownMs,
  getShipClass,
  ShipClassSpec,
} from '../engine/upgrades';
import { getRelicSetBonuses } from '../engine/progression';
import { normalizeWeaponSlots, WEAPONS } from '../engine/weapons';
import { shortestWorldDeltaX, worldDistance } from '../engine/worldConfig';
import { getWorldCycleInfo, WorldCycleInfo } from '../engine/worldEvents';
import { worldMapProvider } from '../engine/worldMapProvider';
import { Island } from '../types/game';
import { clamp, dist } from '../utils/prng';
import { ABILITY_BASE_COOLDOWN_MS, U2M } from './constants';
import { GameContext, HudStateSnapshot } from './GameContext';
import { GameState } from './GameState';

export type HudState = HudStateSnapshot;

export interface HudBuildInput {
  now: number;
  maxBoatHp: number;
  activeShipSpec: ShipClassSpec;
  activeCenterX: number;
  activeCenterY: number;
  cycleInfo: WorldCycleInfo;
  relicCooldownMult: number;
  nearBoat: boolean;
  nearShore: Island | null;
  nearDock: boolean;
  postStandingIsl: Island | null;
  interactLabel: string | null;
}

export function buildHudState(
  state: GameState,
  ctx: GameContext,
  input?: HudBuildInput
): HudState {
  const currentSave = ctx.saveRef.current;
  const currentSettings = ctx.getSettings();
  const isEn = currentSettings.language === 'en';

  const now = input?.now ?? performance.now();
  const maxBoatHp = input?.maxBoatHp ?? getMaxBoatHp(currentSave.upgrades.boatLevel);
  const activeShipSpec = input?.activeShipSpec ?? getShipClass(currentSave.upgrades.boatLevel);
  const activeCenterX = input?.activeCenterX ?? (state.isSailing ? state.boatX : state.playerX);
  const activeCenterY = input?.activeCenterY ?? (state.isSailing ? state.boatY : state.playerY);
  const relicCooldownMult =
    input?.relicCooldownMult ??
    getRelicSetBonuses(currentSave.collectedRelicIds ?? []).cooldownMult;

  const cycleInfo =
    input?.cycleInfo ??
    getWorldCycleInfo(
      ctx.isOnlineActive()
        ? 36 + Math.max(0, (Date.now() - (ctx.getOnlineRoomInfo()?.createdAt ?? Date.now())) / 1000)
        : state.worldTimeSec
    );

  const nearBoat =
    input?.nearBoat ??
    (!state.isSailing &&
      worldDistance(state.playerX, state.playerY, state.boatX, state.boatY) <=
        (150 + (activeShipSpec.hullRadius - 20)) * U2M);

  const nearShore =
    input !== undefined
      ? input.nearShore
      : state.isSailing
      ? ctx.cachedDisembarkSpotRef.current?.island ?? null
      : null;

  const postStandingIsl =
    input !== undefined
      ? input.postStandingIsl
      : !state.isSailing
      ? ctx.findStandingIsland(state.playerX, state.playerY)
      : null;

  let nearDock = input?.nearDock ?? false;
  let interactLabel = input !== undefined ? input.interactLabel : null;

  if (!input) {
    const visibleIslands = ctx.worldManagerRef.current.getVisibleIslands(
      activeCenterX,
      activeCenterY,
      2
    );
    nearDock =
      !state.activeCave &&
      (visibleIslands.some(
        (isl) =>
          isl.traderDock &&
          worldDistance(activeCenterX, activeCenterY, isl.traderDock.x, isl.traderDock.y) <=
            (115 + (activeShipSpec.hullRadius - 20)) * U2M
      ) ||
        worldMapProvider
          .getWorldPorts()
          .some(
            (p) =>
              worldDistance(activeCenterX, activeCenterY, p.x, p.y) <=
              (115 + (activeShipSpec.hullRadius - 20)) * U2M
          ));

    if (state.activeCave) {
      const cave = state.activeCave.cave;
      const cpx = state.activeCave.playerX;
      const cpy = state.activeCave.playerY;
      const nearChest = cave.chests.find((c) => !c.opened && dist(cpx, cpy, c.x, c.y) <= 46);
      const nearAltar = Boolean(
        cave.weaponAltar &&
          !cave.weaponAltar.claimed &&
          dist(cpx, cpy, cave.weaponAltar.x, cave.weaponAltar.y) <= 46
      );
      const nearExit = dist(cpx, cpy, cave.exitPos.x, cave.exitPos.y) <= 50;
      if (nearChest) interactLabel = isEn ? 'Open Chest' : 'Sandığı Aç';
      else if (nearAltar) interactLabel = isEn ? 'Claim Weapon' : 'Silahı Al';
      else if (nearExit) interactLabel = isEn ? 'Exit Cave' : 'Mağaradan Çık';
    } else if (!state.isSailing && postStandingIsl) {
      const nearCave = postStandingIsl.caves?.find(
        (c) => worldDistance(state.playerX, state.playerY, c.x, c.y) <= 46 * U2M
      );
      if (nearCave) {
        interactLabel = isEn ? 'Enter Cave' : 'Mağaraya Gir';
      } else if (
        !ctx.isOnlineActive() &&
        !state.arenaChallenge?.active &&
        postStandingIsl.specialZone === 'ARENA' &&
        postStandingIsl.arenaCenter &&
        worldDistance(
          state.playerX,
          state.playerY,
          postStandingIsl.arenaCenter.x,
          postStandingIsl.arenaCenter.y
        ) <= 185 * U2M
      ) {
        interactLabel = isEn ? 'Start Arena' : 'Arenaya Gir';
      }
    }
  }

  const digCd = getDigCooldownMs(currentSave.upgrades.shovelLevel);
  const cannonCd = getCannonCooldownMs(currentSave.upgrades.cannonLevel);
  const radarCd = getRadarCooldownMs(currentSave.upgrades.radarLevel) * relicCooldownMult;
  const abilityCd = ABILITY_BASE_COOLDOWN_MS * relicCooldownMult;
  const attackCd = currentSave.equippedWeapon ? WEAPONS[currentSave.equippedWeapon].cooldownMs : 400;

  let nearbySeaEnemies = 0;
  const seaCheckR = 620 * U2M;
  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    const dx = shortestWorldDeltaX(activeCenterX, e.x);
    const dy = e.y - activeCenterY;
    if (dx * dx + dy * dy < seaCheckR * seaCheckR) nearbySeaEnemies++;
  }
  let nearbyLandEnemies = 0;
  if (state.activeCave) {
    nearbyLandEnemies = state.activeCave.cave.enemies.length;
  } else {
    const landCheckR = 420 * U2M;
    for (let i = 0; i < state.islandEnemies.length; i++) {
      const ie = state.islandEnemies[i];
      if (!ie.alerted) continue;
      const dx = shortestWorldDeltaX(activeCenterX, ie.x);
      const dy = ie.y - activeCenterY;
      if (dx * dx + dy * dy < landCheckR * landCheckR) nearbyLandEnemies++;
    }
  }

  const cLabel = isEn
    ? `Day ${cycleInfo.dayNumber} · ${cycleInfo.seasonLabelEn} · ${cycleInfo.periodLabelEn}`
    : `Gün ${cycleInfo.dayNumber} · ${cycleInfo.seasonLabel} · ${cycleInfo.periodLabel}`;
  const canFishNow = !state.activeCave && (!state.isSailing || state.boatSpeedRatio <= 0.28);

  let zoneBanner: { label: string; tone: 'CITY' | 'ARENA' | 'SECRET' | 'CAVE' } | null = null;
  if (state.activeCave) {
    zoneBanner = { label: state.activeCave.cave.name, tone: 'CAVE' };
  } else if (!state.isSailing && postStandingIsl) {
    if (postStandingIsl.specialZone === 'CITY') {
      zoneBanner = {
        label: isEn ? 'Grand City · Safe Gathering Hub' : 'Sosyal Kent · Barış Alanı',
        tone: 'CITY',
      };
    } else if (postStandingIsl.specialZone === 'ARENA') {
      const inRing =
        postStandingIsl.arenaCenter &&
        worldDistance(
          state.playerX,
          state.playerY,
          postStandingIsl.arenaCenter.x,
          postStandingIsl.arenaCenter.y
        ) <= 198 * U2M;
      zoneBanner = {
        label: inRing
          ? isEn
            ? 'Arena Ring · Open Duel'
            : 'Savaş Arenası · Düello Alanı'
          : isEn
          ? 'Battle Arena Island'
          : 'Savaş Arenası Adası',
        tone: 'ARENA',
      };
    } else if (postStandingIsl.specialZone === 'SECRET') {
      zoneBanner = {
        label: isEn ? 'Hidden Sanctuary' : 'Gizli Sığınak',
        tone: 'SECRET',
      };
    }
  }

  const normWeapons = normalizeWeaponSlots(
    currentSave.weaponSlots,
    currentSave.unlockedWeapons,
    currentSave.equippedWeapon
  );
  const eqId = normWeapons.equippedWeapon;
  const eqDef = eqId ? WEAPONS[eqId] : null;
  const eqIsRanged = Boolean(eqDef && eqDef.kind === 'RANGED' && eqDef.magSize);
  const eqMaxAmmo = eqIsRanged ? eqDef!.magSize! : null;
  const eqAmmo =
    eqId && eqIsRanged
      ? typeof state.weaponAmmo[eqId] === 'number'
        ? state.weaponAmmo[eqId]!
        : eqMaxAmmo
      : null;
  const rs = state.reloadState;
  const reloadingNow = Boolean(rs && rs.weaponId === eqId);
  const reloadProg =
    reloadingNow && rs ? clamp((now - rs.startedAt) / Math.max(1, rs.durationMs), 0, 1) : 0;

  return {
    canBoard: !state.activeCave && nearBoat,
    canDisembark: Boolean(nearShore),
    canDig: !state.activeCave && !state.isSailing && Boolean(postStandingIsl),
    nearDock: !state.activeCave && nearDock,
    isSailing: state.isSailing,
    shipClassName: activeShipSpec.name,
    boatHp: Math.round(state.boatHp),
    maxBoatHp,
    playerHp: Math.round(state.playerHp),
    equippedWeapon: eqId,
    weaponSlots: normWeapons.weaponSlots,
    activeAmmo: eqAmmo,
    activeMaxAmmo: eqMaxAmmo,
    isReloading: reloadingNow,
    reloadProgress: Math.round(reloadProg * 100) / 100,
    nearbyEnemyCount: state.isSailing ? nearbySeaEnemies : nearbyLandEnemies,
    currentIslandName: state.activeCave
      ? state.activeCave.cave.name
      : postStandingIsl
      ? postStandingIsl.name
      : nearShore
      ? `${nearShore.name} Açıkları`
      : isEn
      ? 'Open Sea'
      : 'Açık Deniz',
    elevationMeters: state.activeCave
      ? 0
      : Math.round(worldMapProvider.getElevationMeters(activeCenterX, activeCenterY)),
    digCooldownPct: Math.round(clamp(1 - (now - state.lastDigTime) / digCd, 0, 1) * 100) / 100,
    cannonCooldownPct:
      Math.round(clamp(1 - (now - state.lastCannonTime) / cannonCd, 0, 1) * 100) / 100,
    attackCooldownPct:
      Math.round(clamp(1 - (now - state.lastAttackTime) / attackCd, 0, 1) * 100) / 100,
    radarCooldownPct:
      Math.round(clamp(1 - (now - state.lastRadarTime) / radarCd, 0, 1) * 100) / 100,
    abilityCooldownPct:
      Math.round(clamp(1 - (now - state.lastAbilityTime) / abilityCd, 0, 1) * 100) / 100,
    cycleLabel: cLabel,
    canFish: canFishNow,
    isFishing: state.fishing.active,
    fishingBite: state.fishing.bite,
    repairKits: currentSave.repairKits ?? 0,
    armyStance: currentSave.armyStance ?? 'CHARGE',
    interactLabel,
    zoneBanner,
    arenaWaveText: state.arenaChallenge?.active
      ? isEn
        ? `Arena Wave ${state.arenaChallenge.wave}/${state.arenaChallenge.totalWaves}`
        : `Arena Dalgası ${state.arenaChallenge.wave}/${state.arenaChallenge.totalWaves}`
      : null,
  };
}

export function shallowEqualHud(a: HudState, b: HudState): boolean {
  if (a === b) return true;
  if (a.zoneBanner?.label !== b.zoneBanner?.label || a.zoneBanner?.tone !== b.zoneBanner?.tone) {
    return false;
  }
  if (
    a.weaponSlots.length !== b.weaponSlots.length ||
    a.weaponSlots.some((w, idx) => w !== b.weaponSlots[idx])
  ) {
    return false;
  }
  const keys = Object.keys(a) as Array<keyof HudState>;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (key === 'zoneBanner' || key === 'weaponSlots') continue;
    if (a[key] !== b[key]) return false;
  }
  return true;
}
