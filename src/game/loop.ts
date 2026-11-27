import {
  AllySoldier,
  EnemyFactionId,
  EnemyShip,
  FactionId,
  Island,
  IslandEnemy,
  SaveData,
  Vec2,
} from '../types/game';
import { persistSaveData } from '../engine/storage';
import { generateIslandGarrison } from '../engine/worldGen';
import {
  clampWorldY,
  shortestWorldDeltaX,
  WORLD_CONFIG,
  worldDistance,
  wrapWorldX,
} from '../engine/worldConfig';
import { worldMapProvider } from '../engine/worldMapProvider';
import {
  getCannonCountPerSide,
  getCrewSkillBonuses,
  getDamageReductionRatio,
  getMaxBoatHp,
  getRepairShellHealRatio,
  getShipClass,
} from '../engine/upgrades';
import {
  ENEMY_FACTIONS,
  ENEMY_FACTION_LIST,
  ESCORT_SHIP_STATS,
  getEffectiveIslandFaction,
  getEnemyShipSpec,
  getIslandArmyStats,
  getSoldierPowerMultiplier,
  SOLDIER_SPECS,
} from '../engine/factions';
import { applyWeaponAcquire, WEAPONS } from '../engine/weapons';
import { getRelicSetBonuses } from '../engine/progression';
import { createWorldEvent, getWorldCycleInfo } from '../engine/worldEvents';
import { clearRenderCaches, renderGameFrame } from '../engine/renderer';
import { isPointInsideCaveWalkable, resolveCaveCollision } from '../engine/caves';
import { renderCaveFrame } from '../engine/caveRenderer';
import { soundEngine } from '../engine/audio';
import { clamp, dist, lerp, lerpAngle } from '../utils/prng';
import {
  CAVE_PLAYER_SPEED,
  ENEMY_NAMES,
  MAX_PLAYER_HP,
  U2M,
} from './constants';
import { GameContext } from './GameContext';
import { buildHudState, shallowEqualHud } from './hud';
import { updateMovement } from './systems/movement';

export function createGameLoop(ctx: GameContext): { start(): void; stop(): void } {
  let rafId = 0;
  let running = false;
  let stopped = false;
  let lastFrameTime = performance.now();
  let lastHudSync = 0;
  let frameCounter = 0;

  const step = (now: number) => {
    if (stopped) return;
  try {
  frameCounter++;
  const rawDeltaMs = now - lastFrameTime;
  const dt = Number.isFinite(rawDeltaMs) ? Math.max(0, Math.min(0.05, rawDeltaMs / 1000)) : 0.016;
  lastFrameTime = now;

  const sim = ctx.gameRef.current;
  const currentSave = ctx.saveRef.current;
  const currentSettings = ctx.getSettings();

  // Sanitize simulation coordinates if any external state or NaN ever slipped in
  if (!Number.isFinite(sim.playerX) || !Number.isFinite(sim.playerY)) {
    sim.playerX = Number.isFinite(currentSave.player.x) ? currentSave.player.x : 0;
    sim.playerY = Number.isFinite(currentSave.player.y) ? currentSave.player.y : 0;
  }
  if (!Number.isFinite(sim.boatX) || !Number.isFinite(sim.boatY)) {
    sim.boatX = Number.isFinite(currentSave.boat.x) ? currentSave.boat.x : 0;
    sim.boatY = Number.isFinite(currentSave.boat.y) ? currentSave.boat.y : 0;
  }
  if (!Number.isFinite(sim.boatVx) || !Number.isFinite(sim.boatVy)) {
    sim.boatVx = 0;
    sim.boatVy = 0;
  }
  if (!Number.isFinite(sim.cameraX) || !Number.isFinite(sim.cameraY)) {
    sim.cameraX = sim.isSailing ? sim.boatX : sim.playerX;
    sim.cameraY = sim.isSailing ? sim.boatY : sim.playerY;
  }
  if (!Number.isFinite(sim.zoom) || sim.zoom <= 0) {
    sim.zoom = sim.isSailing
      ? WORLD_CONFIG.DEFAULT_SAIL_ZOOM
      : WORLD_CONFIG.DEFAULT_FOOT_ZOOM;
  }

  const isPlaying =
    ctx.getPhase() === 'PLAYING' &&
    ctx.getModal() === 'NONE' &&
    !ctx.isLandscapeGateOpen();
  const maxBoatHp = getMaxBoatHp(currentSave.upgrades.boatLevel);
  const activeUnitCount =
    sim.allySoldiers.length +
    sim.islandEnemies.length +
    sim.allyShips.length +
    sim.enemies.length +
    Math.floor((sim.landProjectiles.length + sim.cannonballs.length) * 0.5);
  const budget = ctx.perfGovRef.current.update(rawDeltaMs, activeUnitCount, now);

  sim.screenShake = Math.max(0, sim.screenShake - dt * 16);

  if (sim.reloadState) {
    const rs = sim.reloadState;
    if (currentSave.equippedWeapon !== rs.weaponId) {
      sim.reloadState = null;
    } else if (now >= rs.startedAt + rs.durationMs) {
      const rDef = WEAPONS[rs.weaponId];
      if (rDef?.magSize) {
        sim.weaponAmmo[rs.weaponId] = rDef.magSize;
      }
      sim.reloadState = null;
    }
  }

  let ix = sim.joystickVec.x;
  let iy = sim.joystickVec.y;
  if (sim.keys.has('KeyW') || sim.keys.has('ArrowUp')) iy -= 1;
  if (sim.keys.has('KeyS') || sim.keys.has('ArrowDown')) iy += 1;
  if (sim.keys.has('KeyA') || sim.keys.has('ArrowLeft')) ix -= 1;
  if (sim.keys.has('KeyD') || sim.keys.has('ArrowRight')) ix += 1;

  const inputMag = Math.hypot(ix, iy);
  if (inputMag > 1) {
    ix /= inputMag;
    iy /= inputMag;
  }

  const activeShipSpec = getShipClass(currentSave.upgrades.boatLevel);
  const activeCenterX = sim.isSailing ? sim.boatX : sim.playerX;
  const activeCenterY = sim.isSailing ? sim.boatY : sim.playerY;
  const visibleIslands = ctx.worldManagerRef.current.getVisibleIslands(activeCenterX, activeCenterY, 2);

  const relicBonuses = getRelicSetBonuses(currentSave.collectedRelicIds ?? []);
  const crewBonuses = getCrewSkillBonuses(currentSave.upgrades.crewSkillLevel ?? 1);
  const totalArmorReduction = Math.min(
    0.6,
    getDamageReductionRatio(currentSave.upgrades.hullPlatingLevel ?? 1) +
      relicBonuses.extraArmorReduction
  );
  const effectiveMaxPlayerHp = MAX_PLAYER_HP + relicBonuses.extraPlayerMaxHp;

  if (isPlaying && !ctx.isOnlineActive()) {
    sim.playTimeSec += dt;
    sim.worldTimeSec += dt;
    // TODO(faz-sonrası): ctx.saveRef doğrudan mutasyonu
    ctx.saveRef.current.playTimeSec = sim.playTimeSec;
    ctx.saveRef.current.worldTimeSec = sim.worldTimeSec;
  }
  const effectiveWorldTimeSec = ctx.isOnlineActive()
    ? 36 + Math.max(0, (Date.now() - (ctx.getOnlineRoomInfo()?.createdAt ?? Date.now())) / 1000)
    : sim.worldTimeSec;
  const cycleInfo = getWorldCycleInfo(effectiveWorldTimeSec);

  // Random World Events Scheduler (Offline)
  if (isPlaying && !ctx.isOnlineActive()) {
    const curEv = sim.activeWorldEvent;
    if (curEv && now >= curEv.endsAt) {
      const endedType = curEv.type;
      sim.activeWorldEvent = null;
      ctx.setActiveWorldEvent(null);
      if (endedType === 'STORM') {
        ctx.addFloatingText(
          activeCenterX,
          activeCenterY - 40 * U2M,
          currentSettings.language === 'en' ? 'Storm Cleared!' : 'Fırtına Dindi!',
          '#7DD3FC'
        );
        ctx.commitSave((prev) => ({
          ...prev,
          stormsSurvivedCount: (prev.stormsSurvivedCount ?? 0) + 1,
        }));
      }
    } else if (!curEv && now >= sim.nextWorldEventTime) {
      sim.nextWorldEventTime = now + 52000 + Math.random() * 28000;
      const ev = createWorldEvent(cycleInfo.season, now);
      sim.activeWorldEvent = ev;
      ctx.setActiveWorldEvent(ev);
      ctx.addFloatingText(activeCenterX, activeCenterY - 48 * U2M, ev.title, '#FDE047');

      if (ev.type === 'STORM') {
        soundEngine.playStormThunder();
      } else if (ev.type === 'TREASURE_TIDE') {
        for (let k = 0; k < 4; k++) {
          const a = Math.random() * Math.PI * 2;
          const r = (240 + Math.random() * 240) * U2M;
          const lx = wrapWorldX(activeCenterX + Math.cos(a) * r);
          const ly = clampWorldY(activeCenterY + Math.sin(a) * r);
          if (worldMapProvider.isWaterAt(lx, ly) && worldMapProvider.getElevationAt(lx, ly) < -10) {
            sim.floatingLoot.push({
              id: `tide_${Date.now()}_${k}`,
              x: lx,
              y: ly,
              goldValue: 55 + Math.floor(Math.random() * 45),
              bobOffset: Math.random() * Math.PI * 2,
              life: 45,
            });
          }
        }
      } else if (ev.type === 'BOUNTY_CONVOY') {
        const ba = Math.random() * Math.PI * 2;
        const bx = wrapWorldX(activeCenterX + Math.cos(ba) * 680 * U2M);
        const by = clampWorldY(activeCenterY + Math.sin(ba) * 680 * U2M);
        if (worldMapProvider.isWaterAt(bx, by) && worldMapProvider.getElevationAt(bx, by) < -10) {
          const spec = getEnemyShipSpec(3);
          const healerSpec = getEnemyShipSpec(2);
          const escortSpec = getEnemyShipSpec(1);
          const aimCenter = Math.atan2(activeCenterY - by, shortestWorldDeltaX(bx, activeCenterX));
          sim.enemies.push(
            {
              id: `bounty_${Date.now()}`,
              name: 'Kraliyet Hazine Kalyonu (Ödül)',
              factionId: 'CORSAIR',
              x: bx,
              y: by,
              angle: aimCenter,
              speed: spec.speed * U2M * 0.92,
              hp: Math.round(spec.maxHp * 1.4),
              maxHp: Math.round(spec.maxHp * 1.4),
              lastFireTime: now,
              hitFlashTime: -1000,
              patrolAngle: Math.random() * Math.PI * 2,
              broadsideSign: 1,
              goldBounty: spec.bounty * 2,
              tier: 3,
              isEventBoss: true,
            },
            {
              id: `bounty_heal_${Date.now()}`,
              name: 'Konvoy Tamir Fırkateyni',
              factionId: 'CORSAIR',
              x: wrapWorldX(bx - 85 * U2M),
              y: clampWorldY(by + 65 * U2M),
              angle: aimCenter,
              speed: healerSpec.speed * U2M,
              hp: healerSpec.maxHp,
              maxHp: healerSpec.maxHp,
              lastFireTime: now,
              hitFlashTime: -1000,
              patrolAngle: Math.random() * Math.PI * 2,
              broadsideSign: -1,
              goldBounty: Math.round(healerSpec.bounty * 1.2),
              tier: 2,
              isHealer: true,
            },
            {
              id: `bounty_esc_${Date.now()}`,
              name: 'Konvoy Koruma Brigantini',
              factionId: 'CORSAIR',
              x: wrapWorldX(bx + 85 * U2M),
              y: clampWorldY(by - 65 * U2M),
              angle: aimCenter,
              speed: escortSpec.speed * U2M,
              hp: escortSpec.maxHp,
              maxHp: escortSpec.maxHp,
              lastFireTime: now,
              hitFlashTime: -1000,
              patrolAngle: Math.random() * Math.PI * 2,
              broadsideSign: 1,
              goldBounty: escortSpec.bounty,
              tier: 1,
            }
          );
          soundEngine.playWarHorn();
        }
      } else if (ev.type === 'CASTAWAY_RESCUE') {
        for (let k = 0; k < 2; k++) {
          const a = Math.random() * Math.PI * 2;
          const r = (260 + Math.random() * 260) * U2M;
          const lx = wrapWorldX(activeCenterX + Math.cos(a) * r);
          const ly = clampWorldY(activeCenterY + Math.sin(a) * r);
          if (worldMapProvider.isWaterAt(lx, ly) && worldMapProvider.getElevationAt(lx, ly) < -10) {
            sim.floatingLoot.push({
              id: `castaway_${Date.now()}_${k}`,
              x: lx,
              y: ly,
              goldValue: 45 + Math.floor(Math.random() * 35),
              bobOffset: Math.random() * Math.PI * 2,
              life: 65,
              kind: 'CASTAWAY_MAP',
            });
          }
        }
      }
    }
  }

  if (sim.activeCave) {
    const caveState = sim.activeCave;
    const cave = caveState.cave;
    if (isPlaying && inputMag > 0.05) {
      const targetAngle = Math.atan2(iy, ix);
      caveState.playerAngle = lerpAngle(caveState.playerAngle, targetAngle, Math.min(1, dt * 14));
      sim.walkPhase += dt * 13 * Math.min(1, inputMag);
      const footSpeed =
        CAVE_PLAYER_SPEED *
        crewBonuses.footSpeedMult *
        (now < sim.abilityAuraUntilMs ? 1.15 : 1);
      const resolved = resolveCaveCollision(
        cave,
        caveState.playerX + ix * footSpeed * dt,
        caveState.playerY + iy * footSpeed * dt,
        11
      );
      caveState.playerX = resolved.x;
      caveState.playerY = resolved.y;
    }
    caveState.cameraX += (caveState.playerX - caveState.cameraX) * Math.min(1, dt * 8);
    caveState.cameraY += (caveState.playerY - caveState.cameraY) * Math.min(1, dt * 8);

    if (isPlaying && !ctx.isOnlineActive()) {
      // Cave Monster & Boss AI (Host-authoritative in Online Co-op)
      for (const ce of cave.enemies) {
        if (ce.hp <= 0) continue;
        const dToPlayer = dist(ce.x, ce.y, caveState.playerX, caveState.playerY);
        if (dToPlayer <= 320) {
          const ang = Math.atan2(caveState.playerY - ce.y, caveState.playerX - ce.x);
          ce.angle = lerpAngle(ce.angle, ang, Math.min(1, dt * 7));
          ce.walkPhase += dt * 10;

          if (ce.isBoss && dToPlayer > 110 && now - ce.lastAttackTime >= 1650) {
            ce.lastAttackTime = now;
            for (let b = -1; b <= 1; b += 2) {
              const shotA = ang + b * 0.14;
              sim.landProjectiles.push({
                id: `cboss_${Date.now()}_${b}`,
                owner: 'ENEMY',
                x: ce.x + Math.cos(shotA) * (ce.radius + 6),
                y: ce.y + Math.sin(shotA) * (ce.radius + 6),
                vx: Math.cos(shotA) * 240,
                vy: Math.sin(shotA) * 240,
                damage: Math.round(ce.damage * 0.85),
                color: '#C084FC',
                life: 1.5,
              });
            }
          }

          if (dToPlayer > ce.radius + 14) {
            const moved = resolveCaveCollision(
              cave,
              ce.x + Math.cos(ang) * ce.speed * dt,
              ce.y + Math.sin(ang) * ce.speed * dt,
              ce.radius
            );
            ce.x = moved.x;
            ce.y = moved.y;
          } else if (now - ce.lastAttackTime >= 900) {
            ce.lastAttackTime = now;
            const dmg = Math.max(2, Math.round(ce.damage * (1 - totalArmorReduction)));
            sim.playerHp = Math.max(0, sim.playerHp - dmg);
            sim.playerHitFlashUntil = now + 180;
            sim.screenShake = Math.max(sim.screenShake, 3.2);
            soundEngine.playSwordSlash();
            ctx.addFloatingText(caveState.playerX, caveState.playerY - 22, `-${dmg}`, '#F87171');
          }
        }
      }

      // Cave Projectiles
      for (let i = sim.landProjectiles.length - 1; i >= 0; i--) {
        const lp = sim.landProjectiles[i];
        lp.x += lp.vx * dt;
        lp.y += lp.vy * dt;
        lp.life -= dt;
        let hit = false;
        if (!isPointInsideCaveWalkable(cave, lp.x, lp.y, 4)) {
          ctx.spawnParticles(lp.x, lp.y, 4, lp.color, 'SPARK', 65, 2.2, true);
          hit = true;
        } else if (lp.owner === 'PLAYER') {
          for (const ce of cave.enemies) {
            if (ce.hp <= 0) continue;
            if (dist(lp.x, lp.y, ce.x, ce.y) <= ce.radius + 7) {
              ce.hp -= lp.damage;
              ce.hitFlashTime = now;
              hit = true;
              soundEngine.playCannonHit();
              ctx.spawnParticles(ce.x, ce.y, 6, '#E879F9', 'SPARK', 80, 2.8, true);
              ctx.addFloatingText(ce.x, ce.y - 20, `-${lp.damage}`, '#FDE047');
              if (ce.hp <= 0) {
                ctx.spawnParticles(ce.x, ce.y, ce.isBoss ? 22 : 10, '#FBBF24', 'GOLD', 120, 3.6, true);
                ctx.addFloatingText(
                  ce.x,
                  ce.y - 32,
                  ce.isBoss ? `${ce.name} Yenildi! +${ce.goldBounty}G` : `+${ce.goldBounty}G`,
                  ce.isBoss ? '#C084FC' : '#FDE047'
                );
                if (ce.isBoss) caveState.bossDefeated = true;
                if (!ctx.isOnlineActive()) {
                  ctx.commitSave((prev) => ({
                    ...prev,
                    gold: prev.gold + ce.goldBounty,
                    totalGoldEarned: prev.totalGoldEarned + ce.goldBounty,
                    landEnemiesDefeated: prev.landEnemiesDefeated + 1,
                  }));
                } else {
                  sim.pendingSync.landKills += 1;
                }
              }
              break;
            }
          }
          cave.enemies = cave.enemies.filter((e) => e.hp > 0);
        } else if (dist(lp.x, lp.y, caveState.playerX, caveState.playerY) <= 15) {
          const dmg = Math.max(2, Math.round(lp.damage * (1 - totalArmorReduction)));
          sim.playerHp = Math.max(0, sim.playerHp - dmg);
          sim.playerHitFlashUntil = now + 180;
          sim.screenShake = Math.max(sim.screenShake, 2.8);
          ctx.spawnParticles(caveState.playerX, caveState.playerY, 6, '#C084FC', 'SPARK', 80, 2.6, true);
          ctx.addFloatingText(caveState.playerX, caveState.playerY - 22, `-${dmg}`, '#F87171');
          hit = true;
        }
        if (hit || lp.life <= 0) {
          sim.landProjectiles[i] = sim.landProjectiles[sim.landProjectiles.length - 1];
          sim.landProjectiles.pop();
        }
      }

      if (sim.playerHp <= 0) {
        ctx.exitCave(true);
      }
    }
  } else {
  // Lazily populate island enemies & refresh garrison when island ownership changes
  for (const isl of visibleIslands) {
    const effFaction = getEffectiveIslandFaction(
      isl.factionId,
      isl.id,
      isl.isStarter,
      currentSave.kingdom
    );
    const prevSpawnedFaction = sim.spawnedFactionByIsland.get(isl.id);
    if (!sim.spawnedIslandIds.has(isl.id) || (prevSpawnedFaction !== undefined && prevSpawnedFaction !== effFaction)) {
      sim.spawnedIslandIds.add(isl.id);
      sim.spawnedFactionByIsland.set(isl.id, effFaction);

      // Remove outdated defenders if island ownership flipped
      if (prevSpawnedFaction !== undefined && prevSpawnedFaction !== effFaction) {
        sim.islandEnemies = sim.islandEnemies.filter((ie) => ie.islandId !== isl.id);
      }

      if (effFaction !== 'PLAYER') {
        const spawns =
          effFaction === isl.factionId ? isl.enemySpawns : generateIslandGarrison(isl, effFaction);
        for (const sp of spawns) {
          const stats = getIslandArmyStats(sp.tier);
          sim.islandEnemies.push({
            ...sp,
            angle: Math.random() * Math.PI * 2,
            hp: stats.hp,
            maxHp: stats.hp,
            alerted: false,
            lastAttackTime: 0,
            hitFlashTime: -1000,
            walkPhase: Math.random() * Math.PI * 2,
            patrolCenter: { x: sp.x, y: sp.y },
            patrolAngle: Math.random() * Math.PI * 2,
            attackSwingTime: 0,
          });
        }
      }
    }
  }

  const abilityActive = now < sim.abilityAuraUntilMs;
  updateMovement(sim, ctx, dt, {
    now,
    isPlaying,
    ix,
    iy,
    inputMag,
    abilityActive,
    relicShipSpeedMult: relicBonuses.shipSpeedMult,
    footSpeedMult: crewBonuses.footSpeedMult,
    activeShipSpec,
    visibleIslands,
    frameCounter,
  });

  // Check Weapon Pickups when on foot
  if (isPlaying && !sim.isSailing) {
    const standingIsl = ctx.findStandingIsland(sim.playerX, sim.playerY);
    if (standingIsl) {
      for (const wp of standingIsl.weaponPickups) {
        if (
          !currentSave.collectedPickupIds.includes(wp.id) &&
          worldDistance(sim.playerX, sim.playerY, wp.x, wp.y) <= 28 * U2M
        ) {
          soundEngine.playWeaponPickup();
          ctx.spawnParticles(wp.x, wp.y, 18, WEAPONS[wp.weaponId].color, 'GOLD', 120, 3.8, true);
          ctx.addFloatingText(
            wp.x,
            wp.y - 24 * U2M,
            `Silah Bulundu: ${WEAPONS[wp.weaponId].name}!`,
            '#FDE047'
          );
          if (WEAPONS[wp.weaponId].magSize) {
            sim.weaponAmmo[wp.weaponId] = WEAPONS[wp.weaponId].magSize;
          }
          ctx.commitSave((prev) => {
            const nextLoadout = applyWeaponAcquire(prev, wp.weaponId, 'PICKUP');
            return {
              ...prev,
              collectedPickupIds: [...prev.collectedPickupIds, wp.id],
              unlockedWeapons: nextLoadout.unlockedWeapons,
              weaponSlots: nextLoadout.weaponSlots,
              equippedWeapon: nextLoadout.equippedWeapon,
            };
          });
          if (ctx.isOnlineActive()) {
            ctx.getOnlineManager()?.submitLocalCommand({
              type: 'cmd:pickup_weapon',
              pickupId: wp.id,
              weaponId: wp.weaponId,
            });
          }
        }
      }
    }
  }

  // Build O(1) visible island lookup map and two-tier SpatialGrids for fast combat & separation
  const visibleIslandMap = new Map<string, Island>();
  for (let i = 0; i < visibleIslands.length; i++) {
    visibleIslandMap.set(visibleIslands[i].id, visibleIslands[i]);
  }

  const standingIsl = !sim.isSailing ? ctx.findStandingIsland(sim.playerX, sim.playerY) : null;
  const standingIslandEnemies: IslandEnemy[] = [];
  const islandFirstFaction = new Map<string, FactionId>();
  const multiFactionIslands = new Set<string>();

  const enemyCombatGrid = sim.grids.enemyCombat;
  const allyCombatGrid = sim.grids.allyCombat;
  const enemySepGrid = sim.grids.enemySep;
  const allySepGrid = sim.grids.allySep;
  const enemyShipGrid = sim.grids.enemyShip;
  const allyShipGrid = sim.grids.allyShip;
  const enemyQueryBuf = sim.queryBufs.enemy;
  const allyQueryBuf = sim.queryBufs.ally;
  const enemyShipQueryBuf = sim.queryBufs.enemyShip;
  const allyShipQueryBuf = sim.queryBufs.allyShip;

  enemyCombatGrid.clear();
  allyCombatGrid.clear();
  enemySepGrid.clear();
  allySepGrid.clear();
  enemyShipGrid.clear();
  allyShipGrid.clear();

  for (let i = 0; i < sim.islandEnemies.length; i++) {
    const ie = sim.islandEnemies[i];
    if (ie.hp > 0) {
      enemyCombatGrid.insert(ie);
      enemySepGrid.insert(ie);
      if (standingIsl && ie.islandId === standingIsl.id) {
        standingIslandEnemies.push(ie);
      }
      const seen = islandFirstFaction.get(ie.islandId);
      if (seen === undefined) {
        islandFirstFaction.set(ie.islandId, ie.factionId);
      } else if (seen !== ie.factionId) {
        multiFactionIslands.add(ie.islandId);
      }
    }
  }
  for (let i = 0; i < sim.allySoldiers.length; i++) {
    const sol = sim.allySoldiers[i];
    if (sol.hp > 0) {
      allyCombatGrid.insert(sol);
      allySepGrid.insert(sol);
    }
  }
  for (let i = 0; i < sim.enemies.length; i++) {
    if (sim.enemies[i].hp > 0) enemyShipGrid.insert(sim.enemies[i]);
  }
  for (let i = 0; i < sim.allyShips.length; i++) {
    if (sim.allyShips[i].hp > 0) allyShipGrid.insert(sim.allyShips[i]);
  }

  // Coordinated Island Enemy & Massive Garrison AI (Two-Tier SpatialGrid + Target Caching)
  if (isPlaying) {
    const squadLeaders = new Map<string, IslandEnemy>();
    for (let ei = 0; ei < sim.islandEnemies.length; ei++) {
      const ie = sim.islandEnemies[ei];
      if (ie.hp > 0 && ie.squadId && ie.role === 'LEADER') {
        squadLeaders.set(ie.squadId, ie);
      }
    }

    if (!sim.isSailing) {
      let alertedSquads: Set<string> | null = null;
      const activeAlertSq = (1550 * U2M) * (1550 * U2M);
      const spotPlayerSq = (255 * U2M) * (255 * U2M);
      const spotAllySq = (250 * U2M) * (250 * U2M);
      for (let ei = 0; ei < sim.islandEnemies.length; ei++) {
        const ie = sim.islandEnemies[ei];
        if (ie.alerted || ie.hp <= 0) continue;
        if (ctx.isOnlineActive() && ie.factionId === 'NEUTRAL') continue;
        if ((ei + frameCounter) % 4 !== 0) continue;
        const adx = shortestWorldDeltaX(activeCenterX, ie.x);
        const ady = ie.y - activeCenterY;
        if (adx * adx + ady * ady > activeAlertSq) continue;

        const pdx = shortestWorldDeltaX(sim.playerX, ie.x);
        const pdy = ie.y - sim.playerY;
        const spotPlayer = pdx * pdx + pdy * pdy < spotPlayerSq;
        let spotAlly = false;
        if (!spotPlayer && sim.allySoldiers.length > 0) {
          const nearestSpot = allyCombatGrid.queryNearest(
            ie.x,
            ie.y,
            250 * U2M,
            (sol) => sol.hp > 0
          );
          spotAlly = nearestSpot.item !== null && nearestSpot.distSq < spotAllySq;
        }
        if (spotPlayer || spotAlly) {
          if (ie.squadId && ie.role === 'LEADER') {
            ctx.addFloatingText(ie.x, ie.y - 26 * U2M, 'Takım Saldırısı!', '#FCA5A5', false);
          }
          ie.alerted = true;
          if (ie.squadId) {
            if (!alertedSquads) alertedSquads = new Set<string>();
            alertedSquads.add(ie.squadId);
          }
        }
      }
      if (alertedSquads && alertedSquads.size > 0) {
        for (let ei = 0; ei < sim.islandEnemies.length; ei++) {
          const ie = sim.islandEnemies[ei];
          if (ie.squadId && alertedSquads.has(ie.squadId)) {
            ie.alerted = true;
          }
        }
      }
    } else if (frameCounter % 6 === 0) {
      const deAlertSq = (520 * U2M) * (520 * U2M);
      for (let ei = 0; ei < sim.islandEnemies.length; ei++) {
        const ie = sim.islandEnemies[ei];
        if (!ie.alerted) continue;
        const dx = shortestWorldDeltaX(sim.playerX, ie.x);
        const dy = ie.y - sim.playerY;
        if (dx * dx + dy * dy > deAlertSq) {
          ie.alerted = false;
        }
      }
    }

    const activeEnemySq = (1600 * U2M) * (1600 * U2M);
    const alertScanSq = (1100 * U2M) * (1100 * U2M);
    for (let ei = 0; ei < sim.islandEnemies.length; ei++) {
      const ie = sim.islandEnemies[ei];
      if (ie.hp <= 0) continue;
      const adx = shortestWorldDeltaX(activeCenterX, ie.x);
      const ady = ie.y - activeCenterY;
      const distActiveSq = adx * adx + ady * ady;
      if (distActiveSq > activeEnemySq) continue;

      const island = visibleIslandMap.get(ie.islandId);
      if (!island) continue;

      const stats = getIslandArmyStats(ie.tier);
      const hasRivalFactions = multiFactionIslands.has(ie.islandId);

      let targetEntityX = sim.playerX;
      let targetEntityY = sim.playerY;
      let targetKind: 'PLAYER' | 'ALLY_SOLDIER' | 'RIVAL_ENEMY' = 'PLAYER';
      let targetAlly: AllySoldier | null = null;
      let targetRival: IslandEnemy | null = null;
      let dToTarget = !sim.isSailing
        ? worldDistance(ie.x, ie.y, sim.playerX, sim.playerY)
        : Infinity;

      // Validate cached target or rescan periodically
      let needsRescan = now >= (ie.aiNextScanTime ?? 0);
      if (!needsRescan) {
        if (ie.cachedTargetKind === 'ALLY_SOLDIER') {
          if (!sim.isSailing && ie.cachedTargetAlly && ie.cachedTargetAlly.hp > 0) {
            const ds = worldDistance(ie.x, ie.y, ie.cachedTargetAlly.x, ie.cachedTargetAlly.y);
            if (ds < 440 * U2M && ds < dToTarget) {
              dToTarget = ds;
              targetEntityX = ie.cachedTargetAlly.x;
              targetEntityY = ie.cachedTargetAlly.y;
              targetKind = 'ALLY_SOLDIER';
              targetAlly = ie.cachedTargetAlly;
            } else {
              needsRescan = true;
            }
          } else {
            needsRescan = true;
          }
        } else if (ie.cachedTargetKind === 'RIVAL_ENEMY') {
          if (ie.cachedTargetRival && ie.cachedTargetRival.hp > 0) {
            const dr = worldDistance(ie.x, ie.y, ie.cachedTargetRival.x, ie.cachedTargetRival.y);
            if (dr < 410 * U2M && dr < dToTarget) {
              dToTarget = dr;
              targetEntityX = ie.cachedTargetRival.x;
              targetEntityY = ie.cachedTargetRival.y;
              targetKind = 'RIVAL_ENEMY';
              targetRival = ie.cachedTargetRival;
            } else {
              needsRescan = true;
            }
          } else {
            needsRescan = true;
          }
        }
      }

      if (needsRescan) {
        ie.aiNextScanTime = now + budget.aiScanIntervalMs + (ei % 7) * 20;
        if (!sim.isSailing && sim.allySoldiers.length > 0 && (ie.alerted || distActiveSq < alertScanSq)) {
          const nearestAlly = allyCombatGrid.queryNearest(
            ie.x,
            ie.y,
            400 * U2M,
            (sol) => sol.hp > 0
          );
          if (nearestAlly.item) {
            const ds = Math.sqrt(nearestAlly.distSq);
            if (ds < dToTarget) {
              dToTarget = ds;
              targetEntityX = nearestAlly.item.x;
              targetEntityY = nearestAlly.item.y;
              targetKind = 'ALLY_SOLDIER';
              targetAlly = nearestAlly.item;
            }
          }
        }

        if (hasRivalFactions) {
          const nearestRival = enemyCombatGrid.queryNearest(
            ie.x,
            ie.y,
            380 * U2M,
            (other) =>
              other !== ie &&
              other.hp > 0 &&
              other.islandId === ie.islandId &&
              other.factionId !== ie.factionId
          );
          if (nearestRival.item) {
            const dr = Math.sqrt(nearestRival.distSq);
            if (dr < dToTarget) {
              dToTarget = dr;
              targetEntityX = nearestRival.item.x;
              targetEntityY = nearestRival.item.y;
              targetKind = 'RIVAL_ENEMY';
              targetRival = nearestRival.item;
            }
          }
        }

        ie.cachedTargetKind = targetKind;
        ie.cachedTargetAlly = targetAlly;
        ie.cachedTargetRival = targetRival;
      }

      const hasTarget =
        targetKind === 'RIVAL_ENEMY' || (!sim.isSailing && ie.alerted && dToTarget < 480 * U2M);

      let targetX = ie.patrolCenter.x;
      let targetY = ie.patrolCenter.y;
      let moveSpeed = 62 * U2M;

      if (hasTarget) {
        moveSpeed = stats.moveSpeed * U2M;
        const lowHpRetreat = ie.hp < ie.maxHp * 0.28 && (ie.combatStyle === 'RANGED' || ie.tier === 1);
        if (lowHpRetreat) {
          const awayA = Math.atan2(ie.y - targetEntityY, shortestWorldDeltaX(targetEntityX, ie.x));
          targetX = wrapWorldX(ie.x + Math.cos(awayA) * 90 * U2M);
          targetY = clampWorldY(ie.y + Math.sin(awayA) * 90 * U2M);
          moveSpeed = stats.moveSpeed * U2M * 1.08;
        } else if (ie.combatStyle === 'MELEE') {
          const flankAngle =
            ie.role === 'FLANKER' ? (ei % 2 === 0 ? 0.55 : -0.55) : 0;
          const approachA =
            Math.atan2(ie.y - targetEntityY, shortestWorldDeltaX(targetEntityX, ie.x)) + flankAngle;
          targetX = wrapWorldX(targetEntityX + Math.cos(approachA) * 26 * U2M);
          targetY = clampWorldY(targetEntityY + Math.sin(approachA) * 26 * U2M);
        } else {
          const awayA = Math.atan2(ie.y - targetEntityY, shortestWorldDeltaX(targetEntityX, ie.x));
          targetX = wrapWorldX(targetEntityX + Math.cos(awayA) * 165 * U2M);
          targetY = clampWorldY(targetEntityY + Math.sin(awayA) * 165 * U2M);
        }
      } else if (ie.squadId && ie.role === 'FLANKER') {
        const leader = squadLeaders.get(ie.squadId);
        if (leader) {
          const cosL = Math.cos(leader.angle);
          const sinL = Math.sin(leader.angle);
          const fx = ie.formationOffset.x * U2M;
          const fy = ie.formationOffset.y * U2M;
          targetX = wrapWorldX(leader.x + cosL * fx - sinL * fy);
          targetY = clampWorldY(leader.y + sinL * fx + cosL * fy);
          moveSpeed = 86 * U2M;
        }
      } else {
        ie.patrolAngle += dt * 0.55;
        targetX = wrapWorldX(ie.patrolCenter.x + Math.cos(ie.patrolAngle) * 72 * U2M);
        targetY = clampWorldY(ie.patrolCenter.y + Math.sin(ie.patrolAngle) * 72 * U2M);
      }

      const dx = shortestWorldDeltaX(ie.x, targetX);
      const dy = targetY - ie.y;
      const distTargetSq = dx * dx + dy * dy;

      if (distTargetSq > (6 * U2M) * (6 * U2M)) {
        const distTarget = Math.sqrt(distTargetSq);
        const desiredA = Math.atan2(dy, dx);
        ie.angle = lerpAngle(ie.angle, desiredA, Math.min(1, dt * 8));
        let nx = wrapWorldX(ie.x + (dx / distTarget) * moveSpeed * dt);
        let ny = clampWorldY(ie.y + (dy / distTarget) * moveSpeed * dt);

        if (!worldMapProvider.isWalkableAt(nx, ny) || worldMapProvider.isInlandWaterAt(nx, ny)) {
          if (worldMapProvider.isWalkableAt(nx, ie.y) && !worldMapProvider.isInlandWaterAt(nx, ie.y)) {
            ny = ie.y;
          } else if (worldMapProvider.isWalkableAt(ie.x, ny) && !worldMapProvider.isInlandWaterAt(ie.x, ny)) {
            nx = ie.x;
          } else {
            nx = ie.x;
            ny = ie.y;
          }
        }
        ie.x = nx;
        ie.y = ny;
        ie.walkPhase += dt * 10;
      } else if (hasTarget) {
        ie.angle = lerpAngle(
          ie.angle,
          Math.atan2(targetEntityY - ie.y, shortestWorldDeltaX(ie.x, targetEntityX)),
          Math.min(1, dt * 10)
        );
      }

      // Capped O(1) neighborhood soft separation via fine SpatialGrid (no atan2/cos/sin)
      if ((ei + frameCounter) % budget.sepStride === 0) {
        const enemyMinSep = 21 * U2M;
        const enemyMinSepSq = enemyMinSep * enemyMinSep;
        enemySepGrid.queryRadiusCapped(ie.x, ie.y, 22 * U2M, enemyQueryBuf, budget.maxSepNeighbors);
        for (let ej = 0; ej < enemyQueryBuf.length; ej++) {
          const other = enemyQueryBuf[ej];
          if (other === ie || other.hp <= 0) continue;
          const sdx = shortestWorldDeltaX(other.x, ie.x);
          const sdy = ie.y - other.y;
          const sdSq = sdx * sdx + sdy * sdy;
          if (sdSq > 0.0004 && sdSq < enemyMinSepSq) {
            const sd = Math.sqrt(sdSq);
            const push = ((enemyMinSep - sd) * 0.35) / sd;
            const px = sdx * push;
            const py = sdy * push;
            ie.x = wrapWorldX(ie.x + px);
            ie.y = clampWorldY(ie.y + py);
            other.x = wrapWorldX(other.x - px);
            other.y = clampWorldY(other.y - py);
          }
        }
      }

      // Enemy Attack Execution
      if (hasTarget) {
        const attackCd = ie.combatStyle === 'MELEE' ? 1120 : 1800;
        if (now - ie.lastAttackTime > attackCd) {
          if (ie.combatStyle === 'MELEE' && dToTarget < 36 * U2M) {
            ie.lastAttackTime = now;
            ie.attackSwingTime = now;
            const dmg = stats.meleeDmg;
            if (now - sim.lastSoldierSfxTime > 95) {
              sim.lastSoldierSfxTime = now;
              soundEngine.playSwordSlash();
            }

            if (targetKind === 'RIVAL_ENEMY' && targetRival && targetRival.hp > 0) {
              targetRival.hp -= dmg;
              targetRival.hitFlashTime = now;
              ctx.addFloatingText(targetRival.x, targetRival.y - 18 * U2M, `-${dmg}`, '#FDE047', false);
            } else if (
              targetKind === 'ALLY_SOLDIER' &&
              targetAlly &&
              targetAlly.hp > 0
            ) {
              const shieldedDmg =
                targetAlly.type === 'SWORDSMAN' && abilityActive
                  ? Math.max(1, Math.round(dmg * 0.55))
                  : dmg;
              targetAlly.hp -= shieldedDmg;
              targetAlly.hitFlashTime = now;
              ctx.addFloatingText(
                targetAlly.x,
                targetAlly.y - 18 * U2M,
                `-${shieldedDmg}`,
                '#FCA5A5',
                false
              );
              if (targetAlly.hp <= 0) {
                sim.pendingSync.rosterDirty = true;
                ctx.addFloatingText(targetAlly.x, targetAlly.y - 26 * U2M, 'Asker Düştü!', '#F87171', false);
              }
            } else if (targetKind === 'PLAYER') {
              const reducedDmg = Math.max(
                1,
                Math.round(dmg * cycleInfo.enemyPowerMult * (1 - totalArmorReduction))
              );
              sim.playerHp = Math.max(0, sim.playerHp - reducedDmg);
              sim.playerHitFlashUntil = now + 150;
              sim.screenShake = Math.max(sim.screenShake, 3);
              ctx.addFloatingText(sim.playerX, sim.playerY - 22 * U2M, `-${reducedDmg}`, '#F87171', false);
            }
          } else if (
            ie.combatStyle === 'RANGED' &&
            dToTarget < 270 * U2M &&
            sim.landProjectiles.length < budget.maxLandProjectiles
          ) {
            ie.lastAttackTime = now;
            const shotA = Math.atan2(targetEntityY - ie.y, shortestWorldDeltaX(ie.x, targetEntityX));
            sim.landProjectiles.push({
              id: `elp_${Date.now()}_${Math.random()}`,
              owner: 'ENEMY',
              x: wrapWorldX(ie.x + Math.cos(shotA) * 14 * U2M),
              y: clampWorldY(ie.y + Math.sin(shotA) * 14 * U2M),
              vx: Math.cos(shotA) * 300 * U2M,
              vy: Math.sin(shotA) * 300 * U2M,
              damage: stats.rangedDmg,
              color: ie.squadColor || '#F87171',
              life: 1.0,
            });
            if (now - sim.lastSoldierSfxTime > 95) {
              sim.lastSoldierSfxTime = now;
              soundEngine.playPistolShot();
            }
          }
        }
      }
    }
  }

  // Autonomous & Organic Allied Soldiers AI (Staggered SpatialGrid + Capped Separation)
  if (isPlaying && !sim.isSailing && sim.allySoldiers.length > 0) {
    const { dmgMult } = getSoldierPowerMultiplier(currentSave.kingdom.armyLevel);

    const pickFreeIslandRoamSpot = (isl: Island): Vec2 => {
      const roll = Math.random();
      if (roll < 0.28 && isl.landmarks.length > 0) {
        const lm = isl.landmarks[Math.floor(Math.random() * isl.landmarks.length)];
        const a = Math.random() * Math.PI * 2;
        const d = lm.radius + (24 + Math.random() * 68) * U2M;
        const cx = wrapWorldX(lm.x + Math.cos(a) * d);
        const cy = clampWorldY(lm.y + Math.sin(a) * d);
        if (worldMapProvider.isWalkableAt(cx, cy)) return { x: cx, y: cy };
      }
      if (roll < 0.42 && isl.fortPos) {
        const a = Math.random() * Math.PI * 2;
        const d = (32 + Math.random() * 88) * U2M;
        const cx = wrapWorldX(isl.fortPos.x + Math.cos(a) * d);
        const cy = clampWorldY(isl.fortPos.y + Math.sin(a) * d);
        if (worldMapProvider.isWalkableAt(cx, cy)) return { x: cx, y: cy };
      }
      for (let t = 0; t < 8; t++) {
        const a = Math.random() * Math.PI * 2;
        const r = (18 + Math.random() * 75) * U2M;
        const rx = wrapWorldX(sim.playerX + Math.cos(a) * r);
        const ry = clampWorldY(sim.playerY + Math.sin(a) * r);
        if (worldMapProvider.isWalkableAt(rx, ry) && !worldMapProvider.isInlandWaterAt(rx, ry)) {
          return { x: rx, y: ry };
        }
      }
      return { x: sim.playerX, y: sim.playerY };
    };

    for (let ai = 0; ai < sim.allySoldiers.length; ai++) {
      const sol = sim.allySoldiers[ai];
      if (sol.hp <= 0) continue;
      if (sol.personalSpeedMult === undefined) {
        sol.personalSpeedMult = 0.86 + Math.random() * 0.28;
      }
      if (sol.wanderSeed === undefined) {
        sol.wanderSeed = Math.random() * 1000;
      }

      const spec = SOLDIER_SPECS[sol.type] ?? SOLDIER_SPECS.SWORDSMAN;
      const abilityBoostMult = abilityActive ? 1.25 : 1;
      const effectiveDmg = Math.round(spec.damage * dmgMult * abilityBoostMult);
      const solSpeedM = spec.speed * U2M;
      const solRangeM = spec.range * U2M;

      // 1. Staggered target acquisition via coarse combat SpatialGrid
      let nearestEnemy: IslandEnemy | null =
        sol.cachedTarget && sol.cachedTarget.hp > 0 ? sol.cachedTarget : null;
      let nearestEnemyDist = Infinity;
      if (nearestEnemy) {
        const edx = shortestWorldDeltaX(sol.x, nearestEnemy.x);
        const edy = nearestEnemy.y - sol.y;
        const edSq = edx * edx + edy * edy;
        if (edSq <= (480 * U2M) * (480 * U2M)) {
          nearestEnemyDist = Math.sqrt(edSq);
        } else {
          nearestEnemy = null;
        }
      }

      if (!nearestEnemy || now >= (sol.aiNextScanTime ?? 0)) {
        sol.aiNextScanTime = now + budget.aiScanIntervalMs + (ai % 9) * 18;
        const res = enemyCombatGrid.queryNearest(
          sol.x,
          sol.y,
          460 * U2M,
          (ie) => ie.hp > 0
        );
        if (res.item) {
          nearestEnemy = res.item;
          nearestEnemyDist = Math.sqrt(res.distSq);
        } else {
          nearestEnemy = null;
        }
        sol.cachedTarget = nearestEnemy;
      }

      // Online PvP enemy acquisition (mutual war OR Battle Arena duel ring, never City safe zone)
      let onlineLandTarget: {
        playerId: string;
        unitKind: 'SOLDIER' | 'PLAYER';
        unitId?: string;
        x: number;
        y: number;
      } | null = null;
      let onlineLandDist = Infinity;
      const solInCity = standingIsl?.specialZone === 'CITY';
      const solInArena =
        standingIsl?.specialZone === 'ARENA' &&
        standingIsl.arenaCenter &&
        worldDistance(sol.x, sol.y, standingIsl.arenaCenter.x, standingIsl.arenaCenter.y) <= 198 * U2M;
      if (!nearestEnemy && ctx.isOnlineActive() && !solInCity) {
        let bestOnlineSq = (520 * U2M) * (520 * U2M);
        for (const rp of ctx.remotePlayersRef.current.values()) {
          if (!rp.connected || rp.isSailing || rp.inCaveId) continue;
          const rpInArena =
            solInArena &&
            standingIsl?.arenaCenter &&
            worldDistance(rp.x, rp.y, standingIsl.arenaCenter.x, standingIsl.arenaCenter.y) <= 198 * U2M;
          if (!ctx.getOnlineAtWarSet().has(rp.id) && !rpInArena) continue;
          const pdx = shortestWorldDeltaX(sol.x, rp.x);
          const pdy = rp.y - sol.y;
          const pdSq = pdx * pdx + pdy * pdy;
          if (pdSq < bestOnlineSq) {
            bestOnlineSq = pdSq;
            onlineLandTarget = { playerId: rp.id, unitKind: 'PLAYER', x: rp.x, y: rp.y };
          }
          if (rp.soldiers) {
            for (let rsi = 0; rsi < rp.soldiers.length; rsi++) {
              const rsol = rp.soldiers[rsi];
              const sdx = shortestWorldDeltaX(sol.x, rsol.x);
              const sdy = rsol.y - sol.y;
              const sdSq = sdx * sdx + sdy * sdy;
              if (sdSq < bestOnlineSq) {
                bestOnlineSq = sdSq;
                onlineLandTarget = {
                  playerId: rp.id,
                  unitKind: 'SOLDIER',
                  unitId: rsol.id,
                  x: rsol.x,
                  y: rsol.y,
                };
              }
            }
          }
        }
        if (onlineLandTarget) {
          onlineLandDist = Math.sqrt(bestOnlineSq);
        }
      }

      // 2. Army Stance & Target Leashing (CHARGE / FOLLOW / DEFEND)
      const armyStance = currentSave.armyStance ?? 'CHARGE';
      let huntTarget: IslandEnemy | null = nearestEnemy;
      if (armyStance === 'FOLLOW' && nearestEnemy && nearestEnemyDist > 185 * U2M) {
        huntTarget = null;
      } else if (
        armyStance === 'CHARGE' &&
        !huntTarget &&
        !onlineLandTarget &&
        standingIslandEnemies.length > 0 &&
        ai % 3 !== 0
      ) {
        const cand = standingIslandEnemies[(ai * 7) % standingIslandEnemies.length];
        if (cand && cand.hp > 0) huntTarget = cand;
      }

      let goalX = sol.x;
      let goalY = sol.y;
      let moveSpd = solSpeedM * sol.personalSpeedMult;
      let isIdling = false;

      const isRangedSoldier = sol.type === 'MUSKETEER' || sol.type === 'GRENADIER';
      const standingFortWall =
        standingIsl && standingIsl.fortPos && ctx.isSiegeableEnemyFort(standingIsl, currentSave)
          ? ctx.getOrInitFortWall(standingIsl)
          : null;
      const siegeFortPos =
        standingIsl?.fortPos && standingFortWall && standingFortWall.hp > 0
          ? standingIsl.fortPos
          : null;

      const activeTargetPos: Vec2 | null = huntTarget
        ? { x: huntTarget.x, y: huntTarget.y }
        : onlineLandTarget
        ? { x: onlineLandTarget.x, y: onlineLandTarget.y }
        : siegeFortPos && armyStance !== 'FOLLOW'
        ? siegeFortPos
        : null;

      if (activeTargetPos) {
        sol.roamWaitUntil = 0;
        if (!isRangedSoldier) {
          const flankOffset = ((ai % 7) - 3) * 0.34;
          const approachA =
            Math.atan2(sol.y - activeTargetPos.y, shortestWorldDeltaX(activeTargetPos.x, sol.x)) + flankOffset;
          const standoff = (!huntTarget && !onlineLandTarget && siegeFortPos ? 40 : 24) * U2M;
          goalX = wrapWorldX(activeTargetPos.x + Math.cos(approachA) * standoff);
          goalY = clampWorldY(activeTargetPos.y + Math.sin(approachA) * standoff);
        } else {
          const spreadOffset = ((ai % 9) - 4) * 0.17;
          const awayA =
            Math.atan2(sol.y - activeTargetPos.y, shortestWorldDeltaX(activeTargetPos.x, sol.x)) + spreadOffset;
          const standDist = ((sol.type === 'GRENADIER' ? 172 : 156) + (ai % 4) * 18) * U2M;
          goalX = wrapWorldX(activeTargetPos.x + Math.cos(awayA) * standDist);
          goalY = clampWorldY(activeTargetPos.y + Math.sin(awayA) * standDist);
        }
      } else if (armyStance === 'FOLLOW') {
        const followA = ai * 2.39996 + now * 0.00035;
        const followR = (38 + (ai % 5) * 18) * U2M;
        goalX = wrapWorldX(sim.playerX + Math.cos(followA) * followR);
        goalY = clampWorldY(sim.playerY + Math.sin(followA) * followR);
        moveSpd = solSpeedM * 0.96;
      } else if (armyStance === 'DEFEND' && standingIsl?.fortPos) {
        const guardA = ai * 2.39996;
        const guardR = (32 + (ai % 5) * 18) * U2M;
        goalX = wrapWorldX(standingIsl.fortPos.x + Math.cos(guardA) * guardR);
        goalY = clampWorldY(standingIsl.fortPos.y + Math.sin(guardA) * guardR);
        moveSpd = solSpeedM * 0.85;
      } else if (standingIsl) {
        if (sol.roamWaitUntil && now < sol.roamWaitUntil) {
          isIdling = true;
          const glanceAngle = Math.sin(now * 0.0012 + sol.wanderSeed) * 1.4;
          sol.angle = lerpAngle(sol.angle, glanceAngle, Math.min(1, dt * 1.8));
        } else {
          if (
            !sol.roamTarget ||
            !worldMapProvider.isWalkableAt(sol.roamTarget.x, sol.roamTarget.y)
          ) {
            sol.roamTarget = pickFreeIslandRoamSpot(standingIsl);
          }
          goalX = sol.roamTarget.x;
          goalY = sol.roamTarget.y;
          moveSpd = solSpeedM * sol.personalSpeedMult * (0.58 + (ai % 5) * 0.06);
          const gdx = shortestWorldDeltaX(goalX, sol.x);
          const gdy = sol.y - goalY;
          if (gdx * gdx + gdy * gdy <= (22 * U2M) * (22 * U2M)) {
            sol.roamTarget = undefined;
            sol.roamWaitUntil = now + 1200 + Math.random() * 2800;
            isIdling = true;
          }
        }
      } else {
        const wanderA = ai * 2.39996 + Math.sin(now * 0.0005 + ai) * 0.5;
        const wanderR = (90 + (ai % 6) * 28) * U2M;
        goalX = wrapWorldX(sim.playerX + Math.cos(wanderA) * wanderR);
        goalY = clampWorldY(sim.playerY + Math.sin(wanderA) * wanderR);
        moveSpd = solSpeedM * 0.9;
      }

      if (!isIdling) {
        const dx = shortestWorldDeltaX(sol.x, goalX);
        const dy = goalY - sol.y;
        const dGoalSq = dx * dx + dy * dy;
        if (dGoalSq > (7 * U2M) * (7 * U2M)) {
          const dGoal = Math.sqrt(dGoalSq);
          sol.angle = lerpAngle(sol.angle, Math.atan2(dy, dx), Math.min(1, dt * 10));
          let nx = wrapWorldX(sol.x + (dx / dGoal) * moveSpd * dt);
          let ny = clampWorldY(sol.y + (dy / dGoal) * moveSpd * dt);
          if (!worldMapProvider.isWalkableAt(nx, ny)) {
            if (worldMapProvider.isWalkableAt(nx, sol.y)) {
              ny = sol.y;
            } else if (worldMapProvider.isWalkableAt(sol.x, ny)) {
              nx = sol.x;
            } else {
              nx = sol.x;
              ny = sol.y;
            }
          }
          sol.x = nx;
          sol.y = ny;
          sol.walkPhase += dt * (activeTargetPos ? 11 : 7.5);
        } else if (nearestEnemy) {
          sol.angle = lerpAngle(
            sol.angle,
            Math.atan2(nearestEnemy.y - sol.y, shortestWorldDeltaX(sol.x, nearestEnemy.x)),
            Math.min(1, dt * 12)
          );
        } else if (onlineLandTarget) {
          sol.angle = lerpAngle(
            sol.angle,
            Math.atan2(onlineLandTarget.y - sol.y, shortestWorldDeltaX(sol.x, onlineLandTarget.x)),
            Math.min(1, dt * 12)
          );
        } else if (siegeFortPos) {
          sol.angle = lerpAngle(
            sol.angle,
            Math.atan2(siegeFortPos.y - sol.y, shortestWorldDeltaX(sol.x, siegeFortPos.x)),
            Math.min(1, dt * 12)
          );
        }
      }

      // Capped O(1) neighborhood separation via fine SpatialGrid (no atan2/cos/sin)
      if ((ai + frameCounter) % budget.sepStride === 0) {
        const solMinSep = 19 * U2M;
        const solMinSepSq = solMinSep * solMinSep;
        allySepGrid.queryRadiusCapped(sol.x, sol.y, 20 * U2M, allyQueryBuf, budget.maxSepNeighbors);
        for (let aj = 0; aj < allyQueryBuf.length; aj++) {
          const other = allyQueryBuf[aj];
          if (other === sol || other.hp <= 0) continue;
          const sdx = shortestWorldDeltaX(other.x, sol.x);
          const sdy = sol.y - other.y;
          const sdSq = sdx * sdx + sdy * sdy;
          if (sdSq > 0.0004 && sdSq < solMinSepSq) {
            const sd = Math.sqrt(sdSq);
            const push = ((solMinSep - sd) * 0.34) / sd;
            const px = sdx * push;
            const py = sdy * push;
            sol.x = wrapWorldX(sol.x + px);
            sol.y = clampWorldY(sol.y + py);
            other.x = wrapWorldX(other.x - px);
            other.y = clampWorldY(other.y - py);
          }
        }
      }

      // Soldier Attack Execution (+ Class Ultimates & Fort Wall Siege)
      if (nearestEnemy && nearestEnemy.hp > 0 && now - sol.lastAttackTime >= spec.cooldownMs) {
        const targetE = nearestEnemy;
        const dE = nearestEnemyDist;
        if (!isRangedSoldier && dE <= solRangeM + 6 * U2M) {
          sol.lastAttackTime = now;
          sol.attackSwingTime = now;
          targetE.hp -= effectiveDmg;
          targetE.hitFlashTime = now;
          targetE.alerted = true;
          ctx.ensureWarWithFaction(targetE.factionId);
          if (now - sim.lastSoldierSfxTime > 95) {
            sim.lastSoldierSfxTime = now;
            soundEngine.playSwordSlash();
          }
          ctx.spawnParticles(targetE.x, targetE.y, 4, '#F8FAFC', 'SPARK', 80, 2.5, true);
          ctx.addFloatingText(targetE.x, targetE.y - 18 * U2M, `-${effectiveDmg}`, '#6EE7B7', false);
          if (targetE.hp <= 0) {
            ctx.recordEnemyDefeat(targetE, now);
            sol.cachedTarget = null;
          }
          if (abilityActive && sol.type === 'HEAVY_GUARD') {
            const cleaveDmg = Math.round(effectiveDmg * 0.65);
            const cleaveR = 48 * U2M;
            enemyCombatGrid.queryRadius(sol.x, sol.y, cleaveR, enemyQueryBuf);
            for (let ci = 0; ci < enemyQueryBuf.length; ci++) {
              const ce = enemyQueryBuf[ci];
              if (ce === targetE || ce.hp <= 0) continue;
              const cdx = shortestWorldDeltaX(sol.x, ce.x);
              const cdy = ce.y - sol.y;
              const cd = Math.hypot(cdx, cdy);
              if (cd <= cleaveR) {
                ce.hp -= cleaveDmg;
                ce.hitFlashTime = now;
                ce.alerted = true;
                if (cd > 0.05) {
                  ce.x = wrapWorldX(ce.x + (cdx / cd) * 14 * U2M);
                  ce.y = clampWorldY(ce.y + (cdy / cd) * 14 * U2M);
                }
                ctx.addFloatingText(ce.x, ce.y - 18 * U2M, `-${cleaveDmg}`, '#FBBF24', false);
                if (ce.hp <= 0) ctx.recordEnemyDefeat(ce, now);
              }
            }
            ctx.spawnParticles(sol.x, sol.y, 7, '#FBBF24', 'SPARK', 105, 3.2, true);
          }
        } else if (
          isRangedSoldier &&
          dE <= solRangeM &&
          sim.landProjectiles.length < budget.maxLandProjectiles
        ) {
          sol.lastAttackTime = now;
          const shotA = Math.atan2(targetE.y - sol.y, shortestWorldDeltaX(sol.x, targetE.x));
          const isGrenadier = sol.type === 'GRENADIER';
          const projSpeed = (isGrenadier ? 335 : 410) * U2M;
          const shotOffsets =
            sol.type === 'MUSKETEER' && abilityActive ? [-0.13, 0, 0.13] : [0];
          const grenRadius = (abilityActive ? 86 : 54) * U2M;
          const shotDmg =
            isGrenadier && abilityActive ? Math.round(effectiveDmg * 1.25) : effectiveDmg;
          for (let si = 0; si < shotOffsets.length; si++) {
            if (sim.landProjectiles.length >= budget.maxLandProjectiles) break;
            const a = shotA + shotOffsets[si];
            sim.landProjectiles.push({
              id: `alp_${Date.now()}_${Math.random()}`,
              owner: 'PLAYER',
              x: wrapWorldX(sol.x + Math.cos(a) * 14 * U2M),
              y: clampWorldY(sol.y + Math.sin(a) * 14 * U2M),
              vx: Math.cos(a) * projSpeed,
              vy: Math.sin(a) * projSpeed,
              damage: shotDmg,
              color: isGrenadier ? '#FB923C' : currentSave.kingdom.bannerColor || '#10B981',
              life: isGrenadier ? 0.9 : 0.85,
              splashRadius: isGrenadier ? grenRadius : undefined,
            });
          }
          if (now - sim.lastSoldierSfxTime > 95) {
            sim.lastSoldierSfxTime = now;
            soundEngine.playPistolShot();
          }
        }
      } else if (
        onlineLandTarget &&
        now - sol.lastAttackTime >= spec.cooldownMs
      ) {
        if (!isRangedSoldier && onlineLandDist <= solRangeM + 10 * U2M) {
          sol.lastAttackTime = now;
          sol.attackSwingTime = now;
          if (now - sim.lastSoldierSfxTime > 95) {
            sim.lastSoldierSfxTime = now;
            soundEngine.playSwordSlash();
          }
          ctx.spawnParticles(onlineLandTarget.x, onlineLandTarget.y, 4, '#F8FAFC', 'SPARK', 80, 2.5, true);
          ctx.getOnlineManager()?.submitLocalCommand({
            type: 'cmd:pvp_army_hit',
            targetPlayerId: onlineLandTarget.playerId,
            targetUnitKind: onlineLandTarget.unitKind,
            targetUnitId: onlineLandTarget.unitId,
            damage: effectiveDmg,
            x: onlineLandTarget.x,
            y: onlineLandTarget.y,
          });
        } else if (isRangedSoldier && onlineLandDist <= solRangeM) {
          sol.lastAttackTime = now;
          const shotA = Math.atan2(
            onlineLandTarget.y - sol.y,
            shortestWorldDeltaX(sol.x, onlineLandTarget.x)
          );
          const isGrenadier = sol.type === 'GRENADIER';
          const shotOffsets =
            sol.type === 'MUSKETEER' && abilityActive ? [-0.13, 0, 0.13] : [0];
          const grenRadius = (abilityActive ? 86 : 54) * U2M;
          const shotDmg =
            isGrenadier && abilityActive ? Math.round(effectiveDmg * 1.25) : effectiveDmg;
          for (let si = 0; si < shotOffsets.length; si++) {
            ctx.getOnlineManager()?.submitLocalCommand({
              type: 'cmd:land_attack',
              x: sol.x,
              y: sol.y,
              angle: shotA + shotOffsets[si],
              weaponId: null,
              damage: shotDmg,
              range: solRangeM,
              isRanged: true,
              splashRadius: isGrenadier ? grenRadius : undefined,
              projColor: isGrenadier ? '#FB923C' : currentSave.kingdom.bannerColor || '#10B981',
            });
          }
          if (now - sim.lastSoldierSfxTime > 95) {
            sim.lastSoldierSfxTime = now;
            soundEngine.playPistolShot();
          }
        }
      } else if (
        standingIsl &&
        siegeFortPos &&
        now - sol.lastAttackTime >= spec.cooldownMs
      ) {
        const dFort = worldDistance(sol.x, sol.y, siegeFortPos.x, siegeFortPos.y);
        if (!isRangedSoldier && dFort <= solRangeM + 36 * U2M) {
          sol.lastAttackTime = now;
          sol.attackSwingTime = now;
          const wallDmg =
            sol.type === 'HEAVY_GUARD'
              ? abilityActive
                ? 42
                : 24
              : Math.max(8, Math.round(effectiveDmg * 0.7));
          ctx.damageFortWall(standingIsl, wallDmg, now);
        } else if (
          isRangedSoldier &&
          dFort <= solRangeM + 16 * U2M &&
          sim.landProjectiles.length < budget.maxLandProjectiles
        ) {
          sol.lastAttackTime = now;
          const shotA = Math.atan2(
            siegeFortPos.y - sol.y,
            shortestWorldDeltaX(sol.x, siegeFortPos.x)
          );
          const isGrenadier = sol.type === 'GRENADIER';
          const projSpeed = (isGrenadier ? 335 : 410) * U2M;
          sim.landProjectiles.push({
            id: `alp_siege_${Date.now()}_${Math.random()}`,
            owner: 'PLAYER',
            x: wrapWorldX(sol.x + Math.cos(shotA) * 14 * U2M),
            y: clampWorldY(sol.y + Math.sin(shotA) * 14 * U2M),
            vx: Math.cos(shotA) * projSpeed,
            vy: Math.sin(shotA) * projSpeed,
            damage: isGrenadier ? (abilityActive ? 38 : 24) : Math.round(effectiveDmg * 0.7),
            color: isGrenadier ? '#FB923C' : currentSave.kingdom.bannerColor || '#10B981',
            life: 0.9,
            splashRadius: isGrenadier ? (abilityActive ? 86 : 54) * U2M : undefined,
          });
        }
      }
    }
  }

  // Land Projectiles Update (SpatialGrid accelerated + swap-and-pop removal)
  if (isPlaying) {
    for (let i = sim.landProjectiles.length - 1; i >= 0; i--) {
      const lp = sim.landProjectiles[i];
      lp.x = wrapWorldX(lp.x + lp.vx * dt);
      lp.y = clampWorldY(lp.y + lp.vy * dt);
      lp.life -= dt;

      let hit = false;
      if (lp.owner === 'PLAYER') {
        enemyCombatGrid.queryRadius(lp.x, lp.y, 24 * U2M, enemyQueryBuf);
        const hitR = (lp.splashRadius ? 20 : 16) * U2M;
        const hitRSq = hitR * hitR;
        for (let ei = 0; ei < enemyQueryBuf.length; ei++) {
          const ie = enemyQueryBuf[ei];
          if (ie.hp <= 0) continue;
          const hdx = shortestWorldDeltaX(ie.x, lp.x);
          const hdy = lp.y - ie.y;
          if (hdx * hdx + hdy * hdy <= hitRSq) {
            if (lp.splashRadius) {
              const blastR = lp.splashRadius;
              const blastRSq = blastR * blastR;
              const splashDmg = Math.round(lp.damage * 0.78);
              if (now - sim.lastSoldierSfxTime > 95) {
                sim.lastSoldierSfxTime = now;
                soundEngine.playCannonHit();
              }
              sim.screenShake = Math.max(sim.screenShake, 2.2);
              ctx.spawnParticles(lp.x, lp.y, 9, '#FB923C', 'MUZZLE', 120, 4.4, true);
              ctx.spawnParticles(lp.x, lp.y, 5, '#475569', 'SMOKE', 65, 5.2, true);
              enemyCombatGrid.queryRadius(lp.x, lp.y, blastR, enemyQueryBuf);
              for (let si = 0; si < enemyQueryBuf.length; si++) {
                const target = enemyQueryBuf[si];
                if (target.hp <= 0) continue;
                const sdx = shortestWorldDeltaX(target.x, lp.x);
                const sdy = lp.y - target.y;
                if (sdx * sdx + sdy * sdy <= blastRSq) {
                  const dealt = target === ie ? lp.damage : splashDmg;
                  target.hp -= dealt;
                  target.hitFlashTime = now;
                  target.alerted = true;
                  ctx.ensureWarWithFaction(target.factionId);
                  ctx.addFloatingText(target.x, target.y - 20 * U2M, `-${dealt}`, '#FB923C', false);
                  if (target.hp <= 0) {
                    ctx.recordEnemyDefeat(target, now);
                  }
                }
              }
            } else {
              ie.hp -= lp.damage;
              ie.hitFlashTime = now;
              ie.alerted = true;
              ctx.ensureWarWithFaction(ie.factionId);
              if (now - sim.lastSoldierSfxTime > 95) {
                sim.lastSoldierSfxTime = now;
                soundEngine.playCannonHit();
              }
              ctx.spawnParticles(ie.x, ie.y, 5, '#FDE047', 'SPARK', 90, 2.8, true);
              ctx.addFloatingText(ie.x, ie.y - 20 * U2M, `-${lp.damage}`, '#FDE047', false);
              if (ie.hp <= 0) {
                ctx.recordEnemyDefeat(ie, now);
              }
            }
            hit = true;
            break;
          }
        }
        if (!hit && standingIsl?.fortPos && ctx.isSiegeableEnemyFort(standingIsl, currentSave)) {
          const fdx = shortestWorldDeltaX(standingIsl.fortPos.x, lp.x);
          const fdy = lp.y - standingIsl.fortPos.y;
          if (fdx * fdx + fdy * fdy <= (34 * U2M) * (34 * U2M)) {
            const wallDmg = lp.splashRadius ? Math.round(lp.damage * 1.45) : lp.damage;
            if (ctx.damageFortWall(standingIsl, wallDmg, now)) {
              if (lp.splashRadius) {
                ctx.spawnParticles(lp.x, lp.y, 9, '#FB923C', 'MUZZLE', 120, 4.4, true);
              }
              hit = true;
            }
          }
        }
      } else if (!sim.isSailing) {
        const pdx = shortestWorldDeltaX(sim.playerX, lp.x);
        const pdy = lp.y - sim.playerY;
        if (pdx * pdx + pdy * pdy <= (14 * U2M) * (14 * U2M)) {
          const reducedDmg = Math.max(
            1,
            Math.round(lp.damage * cycleInfo.enemyPowerMult * (1 - totalArmorReduction))
          );
          sim.playerHp = Math.max(0, sim.playerHp - reducedDmg);
          sim.playerHitFlashUntil = now + 150;
          sim.screenShake = Math.max(sim.screenShake, 2.8);
          if (now - sim.lastSoldierSfxTime > 95) {
            sim.lastSoldierSfxTime = now;
            soundEngine.playCannonHit();
          }
          ctx.addFloatingText(sim.playerX, sim.playerY - 22 * U2M, `-${reducedDmg}`, '#F87171', false);
          hit = true;
        } else {
          allyCombatGrid.queryRadius(lp.x, lp.y, 20 * U2M, allyQueryBuf);
          for (let ai = 0; ai < allyQueryBuf.length; ai++) {
            const ally = allyQueryBuf[ai];
            if (ally.hp <= 0) continue;
            const adx = shortestWorldDeltaX(ally.x, lp.x);
            const ady = lp.y - ally.y;
            if (adx * adx + ady * ady <= (13 * U2M) * (13 * U2M)) {
              const effectiveProjDmg =
                ally.type === 'SWORDSMAN' && abilityActive
                  ? Math.max(1, Math.round(lp.damage * 0.55))
                  : lp.damage;
              ally.hp -= effectiveProjDmg;
              ally.hitFlashTime = now;
              if (now - sim.lastSoldierSfxTime > 95) {
                sim.lastSoldierSfxTime = now;
                soundEngine.playCannonHit();
              }
              ctx.addFloatingText(ally.x, ally.y - 18 * U2M, `-${effectiveProjDmg}`, '#FCA5A5', false);
              if (ally.hp <= 0) {
                sim.pendingSync.rosterDirty = true;
                ctx.addFloatingText(ally.x, ally.y - 24 * U2M, 'Asker Düştü!', '#F87171', false);
              }
              hit = true;
              break;
            }
          }
        }
      }

      if (!hit && lp.life <= 0 && lp.splashRadius && lp.owner === 'PLAYER') {
        const blastR = lp.splashRadius;
        const blastRSq = blastR * blastR;
        const splashDmg = Math.round(lp.damage * 0.78);
        ctx.spawnParticles(lp.x, lp.y, 8, '#FB923C', 'MUZZLE', 110, 4.0, true);
        enemyCombatGrid.queryRadius(lp.x, lp.y, blastR, enemyQueryBuf);
        for (let si = 0; si < enemyQueryBuf.length; si++) {
          const target = enemyQueryBuf[si];
          if (target.hp <= 0) continue;
          const sdx = shortestWorldDeltaX(target.x, lp.x);
          const sdy = lp.y - target.y;
          if (sdx * sdx + sdy * sdy <= blastRSq) {
            target.hp -= splashDmg;
            target.hitFlashTime = now;
            target.alerted = true;
            ctx.ensureWarWithFaction(target.factionId);
            ctx.addFloatingText(target.x, target.y - 20 * U2M, `-${splashDmg}`, '#FB923C', false);
            if (target.hp <= 0) {
              ctx.recordEnemyDefeat(target, now);
            }
          }
        }
      }

      if (hit || lp.life <= 0) {
        sim.landProjectiles[i] = sim.landProjectiles[sim.landProjectiles.length - 1];
        sim.landProjectiles.pop();
      }
    }
  }

  // Single O(N) swap-and-pop compaction pass for defeated land enemies & fallen soldiers
  for (let ei = sim.islandEnemies.length - 1; ei >= 0; ei--) {
    if (sim.islandEnemies[ei].hp <= 0) {
      const dead = sim.islandEnemies[ei];
      if (sim.particles.length < budget.maxParticles) {
        ctx.spawnParticles(dead.x, dead.y, 6, dead.squadColor, 'SPARK', 90, 3, true);
      }
      sim.islandEnemies[ei] = sim.islandEnemies[sim.islandEnemies.length - 1];
      sim.islandEnemies.pop();
    }
  }
  for (let ai = sim.allySoldiers.length - 1; ai >= 0; ai--) {
    if (sim.allySoldiers[ai].hp <= 0) {
      sim.allySoldiers[ai] = sim.allySoldiers[sim.allySoldiers.length - 1];
      sim.allySoldiers.pop();
      sim.pendingSync.rosterDirty = true;
      sim.pendingSync.soldiersLost += 1;
    }
  }

  // Safe recovery if Player HP reaches 0 on foot
  if (isPlaying && !sim.isSailing && sim.playerHp <= 0) {
    const ownStarterId = ctx.isOnlineActive()
      ? `starter_${ctx.getIdentity().playerId}`
      : '';
    const starter = ctx.isOnlineActive()
      ? ctx.worldManagerRef.current.getIslandById(ownStarterId) ??
        ctx.worldManagerRef.current.getStarterIslands()[0] ??
        null
      : null;
    const spot = worldMapProvider.findNearestCoastalSpot(
      starter?.centerX ?? sim.boatX,
      starter?.centerY ?? sim.boatY,
      80
    );
    const safePlayerX = spot.playerX;
    const safePlayerY = spot.playerY;
    const safeBoatX = spot.boatX;
    const safeBoatY = spot.boatY;

    sim.playerX = safePlayerX;
    sim.playerY = safePlayerY;
    sim.boatX = safeBoatX;
    sim.boatY = safeBoatY;
    sim.boatAngle = spot.boatAngle;
    sim.playerHp = 70;
    sim.landProjectiles = [];
    sim.allySoldiers.forEach((sol, idx) => {
      sol.x = wrapWorldX(safePlayerX + ((idx % 3) * 18 - 18) * U2M);
      sol.y = clampWorldY(safePlayerY + (Math.floor(idx / 3) * 18 + 18) * U2M);
    });
    ctx.addFloatingText(safePlayerX, safePlayerY - 26 * U2M, 'Limana Taşındın!', '#FBBF24');
    ctx.commitSave((prev) => ({
      ...prev,
      playerHp: 70,
      player: { ...prev.player, x: safePlayerX, y: safePlayerY, isSailing: false },
      boat: { ...prev.boat, x: safeBoatX, y: safeBoatY, angle: spot.boatAngle },
    }));
  }

  // Gentle player & soldier heal on Starter Capital / Conquered Islands + passive Crew regen
  if (isPlaying && !sim.isSailing) {
    const standing = ctx.findStandingIsland(sim.playerX, sim.playerY);
    const isOwnStarter =
      standing &&
      standing.isStarter &&
      (!ctx.isOnlineActive() || standing.id === `starter_${ctx.getIdentity().playerId}`);
    const isFriendlyTerritory =
      standing &&
      (isOwnStarter ||
        standing.specialZone === 'CITY' ||
        currentSave.kingdom.conqueredIslandIds.includes(standing.id));
    if (isFriendlyTerritory) {
      if (sim.playerHp < effectiveMaxPlayerHp) {
        sim.playerHp = Math.min(effectiveMaxPlayerHp, sim.playerHp + 14 * dt);
      }
      for (const sol of sim.allySoldiers) {
        if (sol.hp < sol.maxHp) {
          sol.hp = Math.min(sol.maxHp, sol.hp + 10 * dt);
        }
      }
    } else if (now - sim.playerHitFlashUntil > 4500 && sim.playerHp < effectiveMaxPlayerHp) {
      sim.playerHp = Math.min(
        effectiveMaxPlayerHp,
        sim.playerHp + crewBonuses.hpRegenPerSec * relicBonuses.regenMult * dt
      );
    }
  }

  // Offline Arena 3-Wave Challenge Progression
  if (isPlaying && !ctx.isOnlineActive() && sim.arenaChallenge?.active) {
    const ac = sim.arenaChallenge;
    const arenaStanding = !sim.isSailing ? ctx.findStandingIsland(sim.playerX, sim.playerY) : null;
    if (sim.isSailing || !arenaStanding || arenaStanding.id !== ac.islandId) {
      sim.islandEnemies = sim.islandEnemies.filter((ie) => !ie.id.startsWith('arena_wave_'));
      sim.arenaChallenge = null;
    } else {
      const remaining = sim.islandEnemies.some(
        (ie) => ie.hp > 0 && ie.id.startsWith('arena_wave_')
      );
      if (!remaining) {
        if (ac.wave < ac.totalWaves) {
          ac.wave += 1;
          ctx.startOfflineArenaWave(arenaStanding, ac.wave);
        } else {
          const rewardGold = 180;
          soundEngine.playArenaBell();
          ctx.spawnParticles(ac.centerX, ac.centerY, 30, '#F97316', 'GOLD', 150, 4.4, true);
          const grantHarpoon = !currentSave.unlockedWeapons.includes('ANCIENT_HARPOON');
          ctx.addFloatingText(
            ac.centerX,
            ac.centerY - 40,
            grantHarpoon
              ? `Arena Şampiyonu! +${rewardGold}G & Kadim Zıpkın!`
              : `Arena Şampiyonu! +${rewardGold} Altın!`,
            '#FBBF24'
          );
          sim.arenaChallenge = null;
          if (grantHarpoon && WEAPONS.ANCIENT_HARPOON.magSize) {
            sim.weaponAmmo.ANCIENT_HARPOON = WEAPONS.ANCIENT_HARPOON.magSize;
          }
          ctx.commitSave((prev) => {
            const nextLoadout = grantHarpoon
              ? applyWeaponAcquire(prev, 'ANCIENT_HARPOON', 'PICKUP')
              : null;
            return {
              ...prev,
              gold: prev.gold + rewardGold,
              totalGoldEarned: prev.totalGoldEarned + rewardGold,
              arenaWinsCount: (prev.arenaWinsCount ?? 0) + 1,
              unlockedWeapons: nextLoadout ? nextLoadout.unlockedWeapons : prev.unlockedWeapons,
              weaponSlots: nextLoadout ? nextLoadout.weaponSlots : prev.weaponSlots,
              equippedWeapon: nextLoadout ? nextLoadout.equippedWeapon : prev.equippedWeapon,
            };
          });
        }
      }
    }
  }

  // Active Turtle Pet Passive Boat Repair + Fishing & Sea Hazards + Fort Turrets
  if (isPlaying && sim.isSailing && currentSave.activePet === 'TURTLE' && sim.boatHp < maxBoatHp) {
    sim.boatHp = Math.min(maxBoatHp, sim.boatHp + 1.5 * dt);
  }

  if (sim.fishing.active) {
    const fx = sim.isSailing ? sim.boatX : sim.playerX;
    const fy = sim.isSailing ? sim.boatY : sim.playerY;
    if (!isPlaying || worldDistance(fx, fy, sim.fishing.x, sim.fishing.y) > 140 * U2M || (sim.isSailing && sim.boatSpeedRatio > 0.35)) {
      sim.fishing.active = false;
      sim.fishing.bite = false;
    } else if (!sim.fishing.bite && now >= sim.fishing.biteAt) {
      sim.fishing.bite = true;
      soundEngine.playRadarPing('WARM');
      sim.waterRipples.push({ x: sim.fishing.x, y: sim.fishing.y, radius: 4 * U2M, maxRadius: 32 * U2M, alpha: 0.95 });
      ctx.addFloatingText(
        sim.fishing.x,
        sim.fishing.y - 20 * U2M,
        currentSettings.language === 'en' ? 'Bite! Press G!' : 'Balık Vurdu! [G]',
        '#FDE047'
      );
    } else if (sim.fishing.bite && now >= sim.fishing.expireAt) {
      sim.fishing.active = false;
      sim.fishing.bite = false;
      ctx.addFloatingText(
        sim.fishing.x,
        sim.fishing.y - 16 * U2M,
        currentSettings.language === 'en' ? 'Fish escaped...' : 'Balık kaçtı...',
        '#94A3B8'
      );
    }
  }

  // Sea Hazards (Mines & Supply Barrels - Offline)
  if (isPlaying && !ctx.isOnlineActive()) {
    sim.hazards = sim.hazards.filter((h) => worldDistance(h.x, h.y, activeCenterX, activeCenterY) < 2200 * U2M);
    if (sim.hazards.length < 12 && frameCounter % 30 === 0) {
      const ha = Math.random() * Math.PI * 2;
      const hd = (480 + Math.random() * 980) * U2M;
      const hx = wrapWorldX(activeCenterX + Math.cos(ha) * hd);
      const hy = clampWorldY(activeCenterY + Math.sin(ha) * hd);
      if (worldMapProvider.isWaterAt(hx, hy) && worldMapProvider.getElevationAt(hx, hy) < -8) {
        sim.hazards.push({
          id: `haz_${Date.now()}_${Math.random()}`,
          kind: Math.random() < 0.58 ? 'MINE' : 'BARREL',
          x: hx,
          y: hy,
          radius: 14 * U2M,
          bobOffset: Math.random() * Math.PI * 2,
        });
      }
    }
    if (sim.isSailing) {
      for (let hi = sim.hazards.length - 1; hi >= 0; hi--) {
        const h = sim.hazards[hi];
        if (worldDistance(sim.boatX, sim.boatY, h.x, h.y) <= activeShipSpec.hullRadius * U2M + h.radius) {
          sim.hazards.splice(hi, 1);
          if (h.kind === 'BARREL') {
            soundEngine.playResourceHarvest();
            const bonusGold = 25 + Math.floor(Math.random() * 25);
            const wAmt = 1 + Math.floor(Math.random() * 2);
            const iAmt = Math.random() < 0.5 ? 1 : 0;
            ctx.addFloatingText(
              h.x,
              h.y - 24 * U2M,
              `+${bonusGold}G · +${wAmt} Odun${iAmt > 0 ? ` · +${iAmt} Demir` : ''}`,
              '#FDE68A'
            );
            ctx.commitSave((prev) => ({
              ...prev,
              gold: prev.gold + bonusGold,
              totalGoldEarned: prev.totalGoldEarned + bonusGold,
              wood: (prev.wood ?? 0) + wAmt,
              iron: (prev.iron ?? 0) + iAmt,
            }));
          } else {
            const rawDmg = currentSave.activePet === 'TURTLE' ? 18 : 28;
            const dmg = Math.max(4, Math.round(rawDmg * (1 - totalArmorReduction)));
            sim.boatHp = Math.max(1, sim.boatHp - dmg);
            sim.boatHitFlashUntil = now + 220;
            sim.screenShake = Math.max(sim.screenShake, 5.5);
            soundEngine.playMineExplosion();
            ctx.spawnParticles(h.x, h.y, 18, '#F97316', 'MUZZLE', 150, 4.8, true);
            ctx.addFloatingText(h.x, h.y - 26 * U2M, `Mayın! -${dmg}`, '#EF4444');
          }
        }
      }
    }
  }

  // Conquered Island Fort Defense Turrets (Offline)
  if (isPlaying && !ctx.isOnlineActive() && (currentSave.fortTurretIslandIds?.length ?? 0) > 0) {
    const turretSet = new Set(currentSave.fortTurretIslandIds ?? []);
    for (const isl of visibleIslands) {
      if (!isl.fortPos || !turretSet.has(isl.id)) continue;
      const lastTurretFire = sim.fortTurretFireTimes.get(isl.id) ?? 0;
      if (now - lastTurretFire < 1550) continue;

      const nearEnemyShip = enemyShipGrid.queryNearest(isl.fortPos.x, isl.fortPos.y, 440 * U2M, (e) => e.hp > 0);
      if (nearEnemyShip.item) {
        sim.fortTurretFireTimes.set(isl.id, now);
        const ang = Math.atan2(
          nearEnemyShip.item.y - isl.fortPos.y,
          shortestWorldDeltaX(isl.fortPos.x, nearEnemyShip.item.x)
        );
        sim.cannonballs.push({
          id: `turret_cb_${Date.now()}_${Math.random()}`,
          owner: 'PLAYER',
          x: isl.fortPos.x,
          y: isl.fortPos.y,
          z: 18 * U2M,
          vx: Math.cos(ang) * 430 * U2M,
          vy: Math.sin(ang) * 430 * U2M,
          vz: 40 * U2M,
          damage: 28,
          life: 1.2,
        });
        soundEngine.playCannonFire(true);
        continue;
      }

      const nearLandEnemy = enemyCombatGrid.queryNearest(isl.fortPos.x, isl.fortPos.y, 380 * U2M, (ie) => ie.hp > 0);
      if (nearLandEnemy.item) {
        sim.fortTurretFireTimes.set(isl.id, now);
        const ang = Math.atan2(
          nearLandEnemy.item.y - isl.fortPos.y,
          shortestWorldDeltaX(isl.fortPos.x, nearLandEnemy.item.x)
        );
        sim.landProjectiles.push({
          id: `turret_lp_${Date.now()}_${Math.random()}`,
          owner: 'PLAYER',
          x: isl.fortPos.x,
          y: isl.fortPos.y,
          vx: Math.cos(ang) * 410 * U2M,
          vy: Math.sin(ang) * 410 * U2M,
          damage: 24,
          color: '#34D399',
          life: 1.0,
        });
        soundEngine.playPistolShot();
      }
    }
  }

  // Periodic Nation Warship Spawner (Offline only — Online removes bot warships)
  if (isPlaying && !ctx.isOnlineActive()) {
    sim.enemies = sim.enemies.filter(
      (e) => worldDistance(e.x, e.y, activeCenterX, activeCenterY) < 2500 * U2M
    );

    if (sim.enemies.length < 15 && now >= sim.nextEnemySpawnTime) {
      sim.nextEnemySpawnTime = now + (sim.isSailing ? 6500 : 11500) + Math.random() * 5000;
      const spawnAngle = Math.random() * Math.PI * 2;
      const spawnDist = (780 + Math.random() * 340) * U2M;
      const sx = wrapWorldX(activeCenterX + Math.cos(spawnAngle) * spawnDist);
      const sy = clampWorldY(activeCenterY + Math.sin(spawnAngle) * spawnDist);

      const inWater =
        worldMapProvider.isWaterAt(sx, sy) && worldMapProvider.getElevationAt(sx, sy) < -12;
      const outsideSafeZone = worldMapProvider
        .getWorldPorts()
        .every((p) => worldDistance(sx, sy, p.x, p.y) > 400 * U2M);

      if (inWater && outsideSafeZone) {
        let factionId: EnemyFactionId =
          ENEMY_FACTION_LIST[Math.floor(Math.random() * ENEMY_FACTION_LIST.length)].id;
        let bestDist = Infinity;
        for (const isl of visibleIslands) {
          const eff = getEffectiveIslandFaction(
            isl.factionId,
            isl.id,
            isl.isStarter,
            currentSave.kingdom
          );
          if (eff !== 'NEUTRAL' && eff !== 'PLAYER') {
            const d = worldDistance(sx, sy, isl.centerX, isl.centerY);
            if (d < bestDist) {
              bestDist = d;
              factionId = eff;
            }
          }
        }

        // Ensure variety when ships already exist so rival fleets clash on the ocean
        if (sim.enemies.length >= 1 && Math.random() < 0.5) {
          const existing = sim.enemies[0].factionId;
          const others = ENEMY_FACTION_LIST.filter((f) => f.id !== existing);
          factionId = others[Math.floor(Math.random() * others.length)].id;
        }

        const progressScore =
          currentSave.enemiesSunkCount + currentSave.kingdom.conqueredIslandIds.length * 2;
        const remainingCap = Math.max(1, 15 - sim.enemies.length);
        const fleetCount = Math.min(
          remainingCap,
          Math.random() < 0.32 ? 4 : Math.random() < 0.65 ? 3 : 2
        );
        for (let fc = 0; fc < fleetCount; fc++) {
          const tierRoll = Math.random();
          const tier: 1 | 2 | 3 =
            progressScore >= 3 && tierRoll > 0.55
              ? 3
              : progressScore >= 1 && tierRoll > 0.28
              ? 2
              : 1;
          const shipSpec = getEnemyShipSpec(tier);
          const shipTitle = ENEMY_NAMES[Math.floor(Math.random() * ENEMY_NAMES.length)];
          const offAngle = fc * 1.45;
          const offX = Math.cos(offAngle) * (fc * 72 * U2M);
          const offY = Math.sin(offAngle) * (fc * 72 * U2M);
          sim.enemies.push({
            id: `enemy_${Date.now()}_${fc}_${Math.random()}`,
            name: `${ENEMY_FACTIONS[factionId].shortName} · ${shipSpec.label} (${shipTitle})`,
            factionId,
            x: wrapWorldX(sx + offX),
            y: clampWorldY(sy + offY),
            angle: Math.random() * Math.PI * 2,
            speed: shipSpec.speed * U2M,
            hp: shipSpec.maxHp,
            maxHp: shipSpec.maxHp,
            lastFireTime: now,
            hitFlashTime: -1000,
            patrolAngle: Math.random() * Math.PI * 2,
            broadsideSign: Math.random() > 0.5 ? 1 : -1,
            goldBounty: shipSpec.bounty,
            tier,
            isHealer: fc > 0 && tier >= 2 && Math.random() < 0.25,
          });
        }
      }
    }
  }

  // Autonomous & Independent Allied Escort Warships AI (SpatialGrid accelerated, zero O(N^2))
  if (isPlaying && sim.allyShips.length > 0) {
    const pickOpenSeaPatrolPoint = (): Vec2 => {
      for (let attempt = 0; attempt < 8; attempt++) {
        const a = Math.random() * Math.PI * 2;
        const r = (280 + Math.random() * 680) * U2M;
        const px = wrapWorldX(sim.boatX + Math.cos(a) * r);
        const py = clampWorldY(sim.boatY + Math.sin(a) * r);
        if (worldMapProvider.isWaterAt(px, py) && worldMapProvider.getElevationAt(px, py) < -10) {
          return { x: px, y: py };
        }
      }
      const fa = Math.random() * Math.PI * 2;
      return {
        x: wrapWorldX(sim.boatX + Math.cos(fa) * 380 * U2M),
        y: clampWorldY(sim.boatY + Math.sin(fa) * 380 * U2M),
      };
    };

    const escortMaxRange = 960 * U2M;
    const escortScanRange = 940 * U2M;
    const escortRepelPlayerDist = 115 * U2M;
    const escortSepDist = 95 * U2M;

    for (let asi = 0; asi < sim.allyShips.length; asi++) {
      const allyShip = sim.allyShips[asi];
      if (allyShip.hp <= 0) continue;
      if (allyShip.cruiseSpeedMult === undefined) {
        allyShip.cruiseSpeedMult = 0.85 + Math.random() * 0.28;
      }
      if (allyShip.orbitSign === undefined) {
        allyShip.orbitSign = allyShip.slotIndex % 2 === 0 ? 1 : -1;
      }

      let targetEnemy: EnemyShip | null =
        allyShip.cachedTarget && allyShip.cachedTarget.hp > 0 ? allyShip.cachedTarget : null;
      let targetEnemyDist = Infinity;
      if (targetEnemy) {
        const edx = shortestWorldDeltaX(allyShip.x, targetEnemy.x);
        const edy = targetEnemy.y - allyShip.y;
        const dSq = edx * edx + edy * edy;
        if (dSq <= escortMaxRange * escortMaxRange) {
          targetEnemyDist = Math.sqrt(dSq);
        } else {
          targetEnemy = null;
        }
      }

      if (!targetEnemy || now >= (allyShip.aiNextScanTime ?? 0)) {
        allyShip.aiNextScanTime = now + budget.aiScanIntervalMs + (asi % 5) * 25;
        if (sim.enemies.length > 0) {
          const res = enemyShipGrid.queryNearest(
            allyShip.x,
            allyShip.y,
            escortScanRange,
            (enemy) =>
              enemy.hp > 0 &&
              (currentSave.kingdom.atWarWith.includes(enemy.factionId) ||
                enemy.factionId === 'CORSAIR')
          );
          if (res.item) {
            targetEnemy = res.item;
            targetEnemyDist = Math.sqrt(res.distSq);
          } else {
            targetEnemy = null;
          }
        } else {
          targetEnemy = null;
        }
        allyShip.cachedTarget = targetEnemy;
      }

      let onlineSeaTarget: { x: number; y: number } | null = null;
      let onlineSeaDist = Infinity;
      if (!targetEnemy && ctx.isOnlineActive() && ctx.getOnlineAtWarSet().size > 0) {
        let bestShipSq = escortScanRange * escortScanRange;
        for (const rp of ctx.remotePlayersRef.current.values()) {
          if (!rp.connected || !ctx.getOnlineAtWarSet().has(rp.id)) continue;
          if (rp.isSailing) {
            const bdx = shortestWorldDeltaX(allyShip.x, rp.boatX);
            const bdy = rp.boatY - allyShip.y;
            const bdSq = bdx * bdx + bdy * bdy;
            if (bdSq < bestShipSq) {
              bestShipSq = bdSq;
              onlineSeaTarget = { x: rp.boatX, y: rp.boatY };
            }
          }
          if (rp.ships) {
            for (let shi = 0; shi < rp.ships.length; shi++) {
              const sh = rp.ships[shi];
              const sdx = shortestWorldDeltaX(allyShip.x, sh.x);
              const sdy = sh.y - allyShip.y;
              const sdSq = sdx * sdx + sdy * sdy;
              if (sdSq < bestShipSq) {
                bestShipSq = sdSq;
                onlineSeaTarget = { x: sh.x, y: sh.y };
              }
            }
          }
        }
        if (onlineSeaTarget) {
          onlineSeaDist = Math.sqrt(bestShipSq);
        }
      }

      const dToPlayerBoat = worldDistance(allyShip.x, allyShip.y, sim.boatX, sim.boatY);
      let desiredAngle = allyShip.angle;
      let moveSpd = ESCORT_SHIP_STATS.speed * U2M * allyShip.cruiseSpeedMult;

      const activeSeaTarget: Vec2 | null = targetEnemy
        ? { x: targetEnemy.x, y: targetEnemy.y }
        : onlineSeaTarget;
      const activeSeaDist = targetEnemy ? targetEnemyDist : onlineSeaDist;

      if (activeSeaTarget) {
        const aToEnemy = Math.atan2(
          activeSeaTarget.y - allyShip.y,
          shortestWorldDeltaX(allyShip.x, activeSeaTarget.x)
        );
        const idealRange = (185 + (allyShip.slotIndex % 3) * 36) * U2M;
        const radial =
          activeSeaDist > idealRange + 45 * U2M
            ? -0.48
            : activeSeaDist < idealRange - 45 * U2M
            ? 0.48
            : 0;
        desiredAngle = aToEnemy + allyShip.orbitSign * (Math.PI / 2 + radial);
        moveSpd = ESCORT_SHIP_STATS.speed * U2M * (0.94 + (allyShip.slotIndex % 3) * 0.05);
      } else if (dToPlayerBoat > 1350 * U2M) {
        const scatterA =
          Math.atan2(sim.boatY - allyShip.y, shortestWorldDeltaX(allyShip.x, sim.boatX)) +
          allyShip.orbitSign * 0.35;
        desiredAngle = scatterA;
        moveSpd = ESCORT_SHIP_STATS.speed * U2M * 1.1;
      } else {
        if (
          !allyShip.patrolTarget ||
          !allyShip.nextDecisionTime ||
          now >= allyShip.nextDecisionTime ||
          worldDistance(allyShip.x, allyShip.y, allyShip.patrolTarget.x, allyShip.patrolTarget.y) < 85 * U2M
        ) {
          allyShip.patrolTarget = pickOpenSeaPatrolPoint();
          allyShip.nextDecisionTime = now + 4500 + Math.random() * 5000;
        }
        desiredAngle = Math.atan2(
          allyShip.patrolTarget.y - allyShip.y,
          shortestWorldDeltaX(allyShip.x, allyShip.patrolTarget.x)
        );
        moveSpd = ESCORT_SHIP_STATS.speed * U2M * 0.68 * allyShip.cruiseSpeedMult;
      }

      // SpatialGrid-bounded ship-to-ship & player-boat collision avoidance
      let repelX = 0;
      let repelY = 0;
      if (sim.isSailing && dToPlayerBoat < escortRepelPlayerDist && dToPlayerBoat > U2M) {
        const w = (escortRepelPlayerDist - dToPlayerBoat) / (escortRepelPlayerDist * dToPlayerBoat);
        repelX += shortestWorldDeltaX(sim.boatX, allyShip.x) * w;
        repelY += (allyShip.y - sim.boatY) * w;
      }
      if ((asi + frameCounter) % budget.sepStride === 0) {
        allyShipGrid.queryRadiusCapped(
          allyShip.x,
          allyShip.y,
          escortSepDist,
          allyShipQueryBuf,
          budget.maxSepNeighbors + 2
        );
        for (let oj = 0; oj < allyShipQueryBuf.length; oj++) {
          const otherAlly = allyShipQueryBuf[oj];
          if (otherAlly === allyShip) continue;
          const sdx = shortestWorldDeltaX(otherAlly.x, allyShip.x);
          const sdy = allyShip.y - otherAlly.y;
          const dSq = sdx * sdx + sdy * sdy;
          if (dSq > 0.01 && dSq < escortSepDist * escortSepDist) {
            const dOther = Math.sqrt(dSq);
            const w = (escortSepDist - dOther) / (escortSepDist * dOther);
            repelX += sdx * w;
            repelY += sdy * w;
          }
        }
      }
      if (repelX !== 0 || repelY !== 0) {
        const steerX = Math.cos(desiredAngle) + repelX * 1.5;
        const steerY = Math.sin(desiredAngle) + repelY * 1.5;
        desiredAngle = Math.atan2(steerY, steerX);
      }

      allyShip.angle = lerpAngle(allyShip.angle, desiredAngle, Math.min(1, dt * 2.6));
      let nx = wrapWorldX(allyShip.x + Math.cos(allyShip.angle) * moveSpd * dt);
      let ny = clampWorldY(allyShip.y + Math.sin(allyShip.angle) * moveSpd * dt);

      const escortHullMargin = 28 * U2M;
      if (
        !worldMapProvider.isWaterAt(nx, ny) ||
        !worldMapProvider.isWaterAt(wrapWorldX(nx + escortHullMargin), ny) ||
        !worldMapProvider.isWaterAt(wrapWorldX(nx - escortHullMargin), ny) ||
        !worldMapProvider.isWaterAt(nx, clampWorldY(ny + escortHullMargin)) ||
        !worldMapProvider.isWaterAt(nx, clampWorldY(ny - escortHullMargin))
      ) {
        const slope = worldMapProvider.getTerrainSlopeAt(nx, ny, 6);
        const awayAng =
          slope.magnitude > 0.005 ? Math.atan2(-slope.dy, -slope.dx) : allyShip.angle + Math.PI;
        nx = wrapWorldX(allyShip.x + Math.cos(awayAng) * moveSpd * dt * 0.65);
        ny = clampWorldY(allyShip.y + Math.sin(awayAng) * moveSpd * dt * 0.65);
        if (!worldMapProvider.isWaterAt(nx, ny)) {
          nx = allyShip.x;
          ny = allyShip.y;
        }
        allyShip.angle = lerpAngle(
          allyShip.angle,
          awayAng + allyShip.orbitSign * (Math.PI * 0.45),
          0.42
        );
        allyShip.patrolTarget = pickOpenSeaPatrolPoint();
      }
      allyShip.x = nx;
      allyShip.y = ny;

      if (
        sim.particles.length < budget.maxParticles &&
        Math.random() < dt * 9 * budget.wakeSpawnScale
      ) {
        sim.particles.push({
          x: wrapWorldX(allyShip.x - Math.cos(allyShip.angle) * 20 * U2M),
          y: clampWorldY(allyShip.y - Math.sin(allyShip.angle) * 20 * U2M),
          vx: 0,
          vy: 0,
          size: 5.5,
          color: '#E0F7FA',
          alpha: 0.4,
          life: 0.45,
          maxLife: 0.45,
          type: 'WAKE',
        });
      }

      if (
        activeSeaTarget &&
        activeSeaDist < 400 * U2M &&
        now - allyShip.lastFireTime >= ESCORT_SHIP_STATS.cooldownMs
      ) {
        const fX = Math.cos(allyShip.angle);
        const fY = Math.sin(allyShip.angle);
        const safeDist = Math.max(U2M, activeSeaDist);
        const toEX = shortestWorldDeltaX(allyShip.x, activeSeaTarget.x) / safeDist;
        const toEY = (activeSeaTarget.y - allyShip.y) / safeDist;
        if (Math.abs(fX * toEX + fY * toEY) < 0.64) {
          allyShip.lastFireTime = now;
          if (ctx.isOnlineActive()) {
            if (now - sim.lastCannonSfxTime > 95) {
              sim.lastCannonSfxTime = now;
              soundEngine.playCannonFire(true);
            }
            ctx.getOnlineManager()?.submitLocalCommand({
              type: 'cmd:fire_cannon',
              x: allyShip.x,
              y: allyShip.y,
              angle: allyShip.angle,
              cannonCount: 2,
              damage: ESCORT_SHIP_STATS.damage,
            });
          } else {
            const side: 1 | -1 = fX * toEY - fY * toEX >= 0 ? 1 : -1;
            ctx.fireBroadside(
              'PLAYER',
              allyShip.x,
              allyShip.y,
              allyShip.angle,
              2,
              ESCORT_SHIP_STATS.damage,
              [side],
              1.05
            );
          }
        }
      }
    }
  }

  // Enemy Ship Broadside AI (SpatialGrid accelerated targeting + terrain coastline bounds)
  if (isPlaying) {
    for (let ei = 0; ei < sim.enemies.length; ei++) {
      const enemy = sim.enemies[ei];
      if (enemy.hp <= 0) continue;
      if (
        enemy.tier === 3 &&
        enemy.hp < enemy.maxHp * 0.85 &&
        now - enemy.hitFlashTime > 6500
      ) {
        enemy.hp = Math.min(enemy.maxHp, enemy.hp + 7 * dt);
      }
      if (enemy.isHealer) {
        enemyShipGrid.queryRadius(enemy.x, enemy.y, 260 * U2M, enemyShipQueryBuf);
        for (let hi = 0; hi < enemyShipQueryBuf.length; hi++) {
          const allyE = enemyShipQueryBuf[hi];
          if (allyE.hp > 0 && allyE.hp < allyE.maxHp && allyE.factionId === enemy.factionId) {
            allyE.hp = Math.min(allyE.maxHp, allyE.hp + 10 * dt);
          }
        }
      }
      const shipSpec = getEnemyShipSpec(enemy.tier);
      const atWarWithPlayer =
        currentSave.kingdom.atWarWith.includes(enemy.factionId) ||
        enemy.factionId === 'CORSAIR';

      let targetX = sim.boatX;
      let targetY = sim.boatY;
      let targetDist = Infinity;

      if (sim.isSailing && atWarWithPlayer) {
        const dBoat = worldDistance(enemy.x, enemy.y, sim.boatX, sim.boatY);
        if (dBoat < 640 * U2M) {
          targetDist = dBoat;
          targetX = sim.boatX;
          targetY = sim.boatY;
        }
        if (sim.allyShips.length > 0) {
          const nearestAlly = allyShipGrid.queryNearest(
            enemy.x,
            enemy.y,
            640 * U2M,
            (a) => a.hp > 0
          );
          if (nearestAlly.item) {
            const dAlly = Math.sqrt(nearestAlly.distSq);
            if (dAlly < targetDist) {
              targetDist = dAlly;
              targetX = nearestAlly.item.x;
              targetY = nearestAlly.item.y;
            }
          }
        }
      }

      const nearestRivalShip = enemyShipGrid.queryNearest(
        enemy.x,
        enemy.y,
        700 * U2M,
        (other) => other !== enemy && other.hp > 0 && other.factionId !== enemy.factionId
      );
      if (nearestRivalShip.item) {
        const dOther = Math.sqrt(nearestRivalShip.distSq);
        if (dOther < targetDist) {
          targetDist = dOther;
          targetX = nearestRivalShip.item.x;
          targetY = nearestRivalShip.item.y;
        }
      }

      let desiredAngle = enemy.patrolAngle;
      const isLowHpShip =
        enemy.tier <= 2 && !enemy.isEventBoss && enemy.hp < enemy.maxHp * 0.32;
      if (isLowHpShip) {
        const nearbyHealer = enemyShipGrid.queryNearest(
          enemy.x,
          enemy.y,
          520 * U2M,
          (other) =>
            other !== enemy &&
            other.hp > 0 &&
            Boolean(other.isHealer) &&
            other.factionId === enemy.factionId
        );
        if (nearbyHealer.item) {
          desiredAngle = Math.atan2(
            nearbyHealer.item.y - enemy.y,
            shortestWorldDeltaX(enemy.x, nearbyHealer.item.x)
          );
        } else if (targetDist < 420 * U2M) {
          const angleToTarget = Math.atan2(
            targetY - enemy.y,
            shortestWorldDeltaX(enemy.x, targetX)
          );
          desiredAngle = angleToTarget + Math.PI + enemy.broadsideSign * 0.38;
        } else {
          enemy.patrolAngle += dt * 0.25 * enemy.broadsideSign;
        }
      } else if (targetDist < 680 * U2M) {
        const angleToTarget = Math.atan2(
          targetY - enemy.y,
          shortestWorldDeltaX(enemy.x, targetX)
        );
        const radialPush =
          targetDist > 260 * U2M ? -0.45 : targetDist < 170 * U2M ? 0.5 : 0;
        desiredAngle = angleToTarget + enemy.broadsideSign * (Math.PI / 2 + radialPush);
      } else {
        enemy.patrolAngle += dt * 0.25 * enemy.broadsideSign;
      }

      enemy.angle = lerpAngle(enemy.angle, desiredAngle, Math.min(1, dt * 2.4));
      let nx = wrapWorldX(enemy.x + Math.cos(enemy.angle) * enemy.speed * dt);
      let ny = clampWorldY(enemy.y + Math.sin(enemy.angle) * enemy.speed * dt);

      const extraR = 26 * shipSpec.scale * U2M;
      if (
        !worldMapProvider.isWaterAt(nx, ny) ||
        !worldMapProvider.isWaterAt(wrapWorldX(nx + extraR), ny) ||
        !worldMapProvider.isWaterAt(wrapWorldX(nx - extraR), ny) ||
        !worldMapProvider.isWaterAt(nx, clampWorldY(ny + extraR)) ||
        !worldMapProvider.isWaterAt(nx, clampWorldY(ny - extraR))
      ) {
        const slope = worldMapProvider.getTerrainSlopeAt(nx, ny, 6);
        const awayAng =
          slope.magnitude > 0.005 ? Math.atan2(-slope.dy, -slope.dx) : enemy.angle + Math.PI;
        nx = wrapWorldX(enemy.x + Math.cos(awayAng) * enemy.speed * dt * 0.65);
        ny = clampWorldY(enemy.y + Math.sin(awayAng) * enemy.speed * dt * 0.65);
        if (!worldMapProvider.isWaterAt(nx, ny)) {
          nx = enemy.x;
          ny = enemy.y;
        }
        enemy.patrolAngle += Math.PI * 0.5;
      }
      enemy.x = nx;
      enemy.y = ny;

      if (
        sim.particles.length < budget.maxParticles &&
        Math.random() < dt * 10 * budget.wakeSpawnScale
      ) {
        sim.particles.push({
          x: wrapWorldX(enemy.x - Math.cos(enemy.angle) * 24 * shipSpec.scale * U2M),
          y: clampWorldY(enemy.y - Math.sin(enemy.angle) * 24 * shipSpec.scale * U2M),
          vx: 0,
          vy: 0,
          size: 6 * shipSpec.scale,
          color: '#E0F7FA',
          alpha: 0.42,
          life: 0.45,
          maxLife: 0.45,
          type: 'WAKE',
        });
      }

      if (targetDist < 420 * U2M && now - enemy.lastFireTime > shipSpec.fireCd) {
        const forwardX = Math.cos(enemy.angle);
        const forwardY = Math.sin(enemy.angle);
        const safeDist = Math.max(U2M, targetDist);
        const toTargetX = shortestWorldDeltaX(enemy.x, targetX) / safeDist;
        const toTargetY = (targetY - enemy.y) / safeDist;
        const forwardDot = forwardX * toTargetX + forwardY * toTargetY;

        if (Math.abs(forwardDot) < 0.58) {
          enemy.lastFireTime = now;
          const rightCross = forwardX * toTargetY - forwardY * toTargetX;
          const firingSide: 1 | -1 = rightCross >= 0 ? 1 : -1;
          ctx.fireBroadside(
            enemy.factionId,
            enemy.x,
            enemy.y,
            enemy.angle,
            shipSpec.cannons,
            shipSpec.damage,
            [firingSide],
            shipSpec.scale
          );
        }
      }
    }
  }

  // Cannonballs Ballistics (SpatialGrid + swap-and-pop)
  if (isPlaying) {
    let playerPulledToDock = false;
    const isStormActive = sim.activeWorldEvent?.type === 'STORM';
    for (let i = sim.cannonballs.length - 1; i >= 0; i--) {
      const cb = sim.cannonballs[i];
      if (isStormActive) {
        cb.vx += Math.sin(now * 0.001) * 32 * U2M * dt;
        cb.vy += 24 * U2M * dt;
      }
      cb.x = wrapWorldX(cb.x + cb.vx * dt);
      cb.y = clampWorldY(cb.y + cb.vy * dt);
      cb.z += cb.vz * dt;
      cb.vz -= 135 * U2M * dt;
      cb.life -= dt;

      if (
        sim.particles.length < budget.maxParticles &&
        Math.random() < dt * 22 * budget.wakeSpawnScale
      ) {
        sim.particles.push({
          x: cb.x,
          y: cb.y,
          z: Math.max(0, cb.z),
          vx: 0,
          vy: 0,
          vz: 8 * U2M,
          size: 3,
          color: 'rgba(226, 232, 240, 0.7)',
          alpha: 0.55,
          life: 0.25,
          maxLife: 0.25,
          type: 'SMOKE',
        });
      }

      let removed = false;

      if (cb.owner === 'PLAYER') {
        enemyShipGrid.queryRadius(cb.x, cb.y, 42 * U2M, enemyShipQueryBuf);
        for (let ei = 0; ei < enemyShipQueryBuf.length; ei++) {
          const enemy = enemyShipQueryBuf[ei];
          if (enemy.hp <= 0) continue;
          const hitR = (enemy.tier === 3 ? 36 : enemy.tier === 2 ? 30 : 25) * U2M;
          const dx = shortestWorldDeltaX(enemy.x, cb.x);
          const dy = cb.y - enemy.y;
          if (dx * dx + dy * dy <= hitR * hitR) {
            ctx.ensureWarWithFaction(enemy.factionId);
            enemy.hp -= cb.damage;
            enemy.hitFlashTime = now;
            const healRatio = getRepairShellHealRatio(currentSave.upgrades.repairShellsLevel ?? 1);
            if (healRatio > 0 && sim.boatHp < maxBoatHp) {
              sim.boatHp = Math.min(maxBoatHp, sim.boatHp + Math.max(1, Math.round(cb.damage * healRatio)));
            }
            sim.screenShake = Math.max(sim.screenShake, 3);
            soundEngine.playCannonHit();
            ctx.spawnParticles(cb.x, cb.y, 8, '#92400E', 'SPLINTER', 120, 3.6, true);
            ctx.spawnParticles(cb.x, cb.y, 5, '#F97316', 'MUZZLE', 90, 4.2, true);
            ctx.addFloatingText(enemy.x, enemy.y - 26 * U2M, `-${cb.damage}`, '#FCA5A5', false);

            if (enemy.hp <= 0) {
              soundEngine.playEnemySunk();
              ctx.spawnParticles(enemy.x, enemy.y, 18, '#78350F', 'SPLINTER', 150, 4.5, true);
              ctx.spawnParticles(enemy.x, enemy.y, 12, '#FBBF24', 'GOLD', 130, 4.0, true);
              if (sim.floatingLoot.length < 75) {
                sim.floatingLoot.push({
                  id: `loot_${Date.now()}_${Math.random()}`,
                  x: enemy.x,
                  y: enemy.y,
                  goldValue: isStormActive ? Math.round(enemy.goldBounty * 1.5) : enemy.goldBounty,
                  bobOffset: Math.random() * Math.PI * 2,
                  life: 45,
                });
              }
              ctx.addFloatingText(enemy.x, enemy.y - 36 * U2M, `${enemy.name} Batırıldı!`, '#FDE047');
              sim.pendingSync.seaKills += 1;
            }

            sim.cannonballs[i] = sim.cannonballs[sim.cannonballs.length - 1];
            sim.cannonballs.pop();
            removed = true;
            break;
          }
        }
        if (!removed && sim.hazards.length > 0) {
          for (let hi = sim.hazards.length - 1; hi >= 0; hi--) {
            const hz = sim.hazards[hi];
            if (hz.kind === 'MINE' && worldDistance(cb.x, cb.y, hz.x, hz.y) <= hz.radius + 10 * U2M) {
              sim.hazards.splice(hi, 1);
              soundEngine.playMineExplosion();
              ctx.spawnParticles(hz.x, hz.y, 14, '#F97316', 'MUZZLE', 140, 4.2, true);
              ctx.addFloatingText(hz.x, hz.y - 20 * U2M, '+15G', '#FDE047', false);
              ctx.commitSave((prev) => ({ ...prev, gold: prev.gold + 15, totalGoldEarned: prev.totalGoldEarned + 15 }));
              sim.cannonballs[i] = sim.cannonballs[sim.cannonballs.length - 1];
              sim.cannonballs.pop();
              removed = true;
              break;
            }
          }
        }
        if (!removed && cb.z <= 12 * U2M) {
          const fortHitR = 48 * U2M;
          for (let ii = 0; ii < visibleIslands.length; ii++) {
            const isl = visibleIslands[ii];
            if (!isl.fortPos || !ctx.isSiegeableEnemyFort(isl, currentSave)) continue;
            const fdx = shortestWorldDeltaX(isl.fortPos.x, cb.x);
            const fdy = cb.y - isl.fortPos.y;
            if (fdx * fdx + fdy * fdy <= fortHitR * fortHitR && ctx.getOrInitFortWall(isl).hp > 0) {
              ctx.damageFortWall(isl, Math.round(cb.damage * 1.35), now);
              sim.cannonballs[i] = sim.cannonballs[sim.cannonballs.length - 1];
              sim.cannonballs.pop();
              removed = true;
              break;
            }
          }
        }
      } else {
        let hitOtherShip = false;
        enemyShipGrid.queryRadius(cb.x, cb.y, 42 * U2M, enemyShipQueryBuf);
        for (let ei = 0; ei < enemyShipQueryBuf.length; ei++) {
          const otherShip = enemyShipQueryBuf[ei];
          if (otherShip.hp <= 0 || otherShip.factionId === cb.owner) continue;
          const hitR = (otherShip.tier === 3 ? 35 : otherShip.tier === 2 ? 29 : 24) * U2M;
          const dx = shortestWorldDeltaX(otherShip.x, cb.x);
          const dy = cb.y - otherShip.y;
          if (dx * dx + dy * dy <= hitR * hitR) {
            otherShip.hp -= cb.damage;
            otherShip.hitFlashTime = now;
            soundEngine.playCannonHit();
            ctx.spawnParticles(cb.x, cb.y, 6, '#92400E', 'SPLINTER', 110, 3.3, true);
            if (otherShip.hp <= 0) {
              soundEngine.playEnemySunk();
              ctx.spawnParticles(otherShip.x, otherShip.y, 14, '#78350F', 'SPLINTER', 140, 4.2, true);
              if (sim.floatingLoot.length < 75) {
                sim.floatingLoot.push({
                  id: `loot_${Date.now()}_${Math.random()}`,
                  x: otherShip.x,
                  y: otherShip.y,
                  goldValue: Math.round(otherShip.goldBounty * 0.75),
                  bobOffset: Math.random() * Math.PI * 2,
                  life: 45,
                });
              }
              ctx.addFloatingText(otherShip.x, otherShip.y - 30 * U2M, `${otherShip.name} Batırıldı!`, '#FDE047');
            }
            sim.cannonballs[i] = sim.cannonballs[sim.cannonballs.length - 1];
            sim.cannonballs.pop();
            removed = true;
            hitOtherShip = true;
            break;
          }
        }

        let hitEscort = false;
        if (!hitOtherShip && sim.allyShips.length > 0) {
          allyShipGrid.queryRadius(cb.x, cb.y, 32 * U2M, allyShipQueryBuf);
          const escortHitR = 23 * U2M;
          for (let ai = 0; ai < allyShipQueryBuf.length; ai++) {
            const allyShip = allyShipQueryBuf[ai];
            if (allyShip.hp <= 0) continue;
            const dx = shortestWorldDeltaX(allyShip.x, cb.x);
            const dy = cb.y - allyShip.y;
            if (dx * dx + dy * dy <= escortHitR * escortHitR) {
              allyShip.hp -= cb.damage;
              allyShip.hitFlashTime = now;
              soundEngine.playCannonHit();
              ctx.spawnParticles(cb.x, cb.y, 6, '#B45309', 'SPLINTER', 100, 3.2, true);
              ctx.addFloatingText(allyShip.x, allyShip.y - 22 * U2M, `-${cb.damage}`, '#FCA5A5', false);
              if (allyShip.hp <= 0) {
                soundEngine.playEnemySunk();
                ctx.spawnParticles(allyShip.x, allyShip.y, 14, '#78350F', 'SPLINTER', 140, 4.0, true);
                ctx.addFloatingText(allyShip.x, allyShip.y - 30 * U2M, 'Refakat Gemisi Battı!', '#EF4444');
                sim.pendingSync.shipCountDirty = true;
              }
              sim.cannonballs[i] = sim.cannonballs[sim.cannonballs.length - 1];
              sim.cannonballs.pop();
              removed = true;
              hitEscort = true;
              break;
            }
          }
        }

        if (
          !hitOtherShip &&
          !hitEscort &&
          sim.isSailing &&
          worldDistance(cb.x, cb.y, sim.boatX, sim.boatY) <= (activeShipSpec.hullRadius + 3) * U2M
        ) {
          const reducedDmg = Math.max(
            1,
            Math.round(cb.damage * cycleInfo.enemyPowerMult * (1 - totalArmorReduction))
          );
          sim.boatHp = Math.max(0, sim.boatHp - reducedDmg);
          sim.boatHitFlashUntil = now + 150;
          sim.screenShake = Math.max(sim.screenShake, 4.5);
          soundEngine.playCannonHit();
          ctx.spawnParticles(cb.x, cb.y, 8, '#B45309', 'SPLINTER', 110, 3.4, true);
          ctx.addFloatingText(sim.boatX, sim.boatY - 26 * U2M, `-${reducedDmg} Gövde`, '#F87171');

          if (sim.boatHp <= 0) {
            const ownStarterId = ctx.isOnlineActive()
              ? `starter_${ctx.getIdentity().playerId}`
              : '';
            const starter = ctx.isOnlineActive()
              ? ctx.worldManagerRef.current.getIslandById(ownStarterId) ??
                ctx.worldManagerRef.current.getStarterIslands()[0] ??
                null
              : currentSave.discoveredIslandIds[0]
              ? ctx.worldManagerRef.current.getIslandById(currentSave.discoveredIslandIds[0])
              : null;
            const dockAnchorX = starter?.traderDock?.x ?? starter?.centerX ?? sim.boatX;
            const dockAnchorY = starter?.traderDock?.y ?? starter?.centerY ?? sim.boatY;
            const safeSpot = worldMapProvider.findNearestCoastalSpot(dockAnchorX, dockAnchorY, 80);
            const safeX = safeSpot.boatX;
            const safeY = safeSpot.boatY;

            sim.boatX = safeX;
            sim.boatY = safeY;
            sim.boatAngle = safeSpot.boatAngle;
            sim.boatVx = 0;
            sim.boatVy = 0;
            sim.boatSpeedRatio = 0;
            sim.playerX = safeX;
            sim.playerY = safeY;
            sim.boatHp = Math.round(maxBoatHp * 0.65);
            sim.enemies = [];
            sim.cannonballs = [];
            ctx.addFloatingText(safeX, safeY - 32 * U2M, 'Gemi Limana Çekildi!', '#FBBF24');
            sim.pendingSync.shipsLost += 1;
            ctx.commitSave((prev) => ({
              ...prev,
              boatHp: sim.boatHp,
              player: { ...prev.player, x: safeX, y: safeY },
              boat: { ...prev.boat, x: safeX, y: safeY, angle: safeSpot.boatAngle },
            }));
            playerPulledToDock = true;
            break;
          }

          sim.cannonballs[i] = sim.cannonballs[sim.cannonballs.length - 1];
          sim.cannonballs.pop();
          removed = true;
        }
      }

      if (removed) continue;

      const hitLand =
        !worldMapProvider.isWaterAt(cb.x, cb.y) && !worldMapProvider.isInlandWaterAt(cb.x, cb.y);
      if (hitLand) {
        ctx.spawnParticles(cb.x, cb.y, 6, '#D9B26F', 'SAND', 80, 3.2, true);
        sim.cannonballs[i] = sim.cannonballs[sim.cannonballs.length - 1];
        sim.cannonballs.pop();
        continue;
      }

      if (cb.z <= 0 || cb.life <= 0) {
        sim.waterRipples.push({
          x: cb.x,
          y: cb.y,
          radius: 4 * U2M,
          maxRadius: 28 * U2M,
          alpha: 0.85,
        });
        ctx.spawnParticles(cb.x, cb.y, 4, '#E0F7FA', 'WATER', 65, 3, true);
        soundEngine.playWaterSplash();
        sim.cannonballs[i] = sim.cannonballs[sim.cannonballs.length - 1];
        sim.cannonballs.pop();
      }
    }

    // Single swap-and-pop compaction for sunk enemy & escort ships
    if (!playerPulledToDock) {
      for (let ei = sim.enemies.length - 1; ei >= 0; ei--) {
        if (sim.enemies[ei].hp <= 0) {
          sim.enemies[ei] = sim.enemies[sim.enemies.length - 1];
          sim.enemies.pop();
        }
      }
      for (let ai = sim.allyShips.length - 1; ai >= 0; ai--) {
        if (sim.allyShips[ai].hp <= 0) {
          sim.allyShips[ai] = sim.allyShips[sim.allyShips.length - 1];
          sim.allyShips.pop();
          sim.pendingSync.shipCountDirty = true;
          sim.pendingSync.shipsLost += 1;
        }
      }
    }
  }

  // Floating Loot pickup (both ocean bounty, castaway rafts & island enemy drops, with Golden Monkey magnet)
  if (isPlaying) {
    const hasMonkey = currentSave.activePet === 'MONKEY';
    for (let i = sim.floatingLoot.length - 1; i >= 0; i--) {
      const loot = sim.floatingLoot[i];
      loot.life -= dt;
      if (loot.life <= 0) {
        sim.floatingLoot.splice(i, 1);
        continue;
      }
      const collectorX = sim.isSailing ? sim.boatX : sim.playerX;
      const collectorY = sim.isSailing ? sim.boatY : sim.playerY;
      const pickupR = (sim.isSailing ? 56 : 34) * U2M;
      const dLoot = worldDistance(collectorX, collectorY, loot.x, loot.y);

      if (hasMonkey && dLoot > pickupR && dLoot <= pickupR + 85 * U2M) {
        const pullAng = Math.atan2(
          collectorY - loot.y,
          shortestWorldDeltaX(loot.x, collectorX)
        );
        loot.x = wrapWorldX(loot.x + Math.cos(pullAng) * 195 * U2M * dt);
        loot.y = clampWorldY(loot.y + Math.sin(pullAng) * 195 * U2M * dt);
      }

      if (dLoot <= pickupR) {
        soundEngine.playSellCoins();
        ctx.spawnParticles(loot.x, loot.y, 14, '#FBBF24', 'GOLD', 110, 3.6, true);
        if (loot.healHp) {
          sim.playerHp = Math.min(effectiveMaxPlayerHp, sim.playerHp + loot.healHp);
        }
        const reward = hasMonkey ? Math.round(loot.goldValue * 1.1) : loot.goldValue;
        if (loot.kind === 'CASTAWAY_MAP') {
          const wideIslands = ctx.worldManagerRef.current.getVisibleIslands(loot.x, loot.y, 4);
          const undiscovered = wideIslands.find(
            (isl) => !ctx.saveRef.current.discoveredIslandIds.includes(isl.id)
          );
          ctx.addFloatingText(
            loot.x,
            loot.y - 24 * U2M,
            undiscovered
              ? `Kazazede Kurtarıldı! +${reward}G · ${undiscovered.name} Haritası`
              : `Kazazede Kurtarıldı! +${reward}G · +2 Kereste`,
            '#38BDF8'
          );
          sim.floatingLoot.splice(i, 1);
          ctx.commitSave((prev) => ({
            ...prev,
            gold: prev.gold + reward,
            totalGoldEarned: prev.totalGoldEarned + reward,
            wood: (prev.wood ?? 0) + 2,
            discoveredIslandIds:
              undiscovered && !prev.discoveredIslandIds.includes(undiscovered.id)
                ? [...prev.discoveredIslandIds, undiscovered.id]
                : prev.discoveredIslandIds,
            playerHp: Math.round(sim.playerHp),
          }));
          if (ctx.isOnlineActive() && undiscovered) {
            ctx.getOnlineManager()?.submitLocalCommand({
              type: 'cmd:discover_islands',
              islandIds: [undiscovered.id],
            });
          }
          ctx.grantNextCaptainLog(loot.x, loot.y - 46 * U2M);
        } else {
          ctx.addFloatingText(
            loot.x,
            loot.y - 22 * U2M,
            loot.healHp
              ? `+${reward} Altın · +${loot.healHp} Can`
              : `+${reward} Altın Ganimet!`,
            '#FDE047'
          );
          sim.floatingLoot.splice(i, 1);
          ctx.commitSave((prev) => ({
            ...prev,
            gold: prev.gold + reward,
            totalGoldEarned: prev.totalGoldEarned + reward,
            playerHp: Math.round(sim.playerHp),
          }));
        }
      }
    }
  }

  const dockRangeM = (115 + (activeShipSpec.hullRadius - 20)) * U2M;
  const nearDock =
    visibleIslands.some(
      (isl) =>
        isl.traderDock &&
        worldDistance(activeCenterX, activeCenterY, isl.traderDock.x, isl.traderDock.y) <=
          dockRangeM
    ) ||
    worldMapProvider
      .getWorldPorts()
      .some((p) => worldDistance(activeCenterX, activeCenterY, p.x, p.y) <= dockRangeM);
  if (isPlaying && nearDock && sim.boatHp < maxBoatHp) {
    sim.boatHp = Math.min(maxBoatHp, sim.boatHp + 18 * dt);
  }

  if (isPlaying) {
    const newlyDiscovered: string[] = [];
    for (const isl of visibleIslands) {
      if (
        !currentSave.discoveredIslandIds.includes(isl.id) &&
        worldDistance(activeCenterX, activeCenterY, isl.centerX, isl.centerY) < 620
      ) {
        newlyDiscovered.push(isl.id);
      }
    }
    const knownHarbors = new Set(currentSave.discoveredHarborIds ?? []);
    const newlyDiscoveredHarbors: string[] = [];
    for (const isl of visibleIslands) {
      if (
        isl.traderDock &&
        worldDistance(activeCenterX, activeCenterY, isl.traderDock.x, isl.traderDock.y) <= 420
      ) {
        const hid = `harbor_${isl.id}`;
        if (!knownHarbors.has(hid)) {
          knownHarbors.add(hid);
          newlyDiscoveredHarbors.push(hid);
        }
      }
    }
    for (const port of worldMapProvider.getWorldPorts()) {
      if (worldDistance(activeCenterX, activeCenterY, port.x, port.y) <= 420 && !knownHarbors.has(port.id)) {
        knownHarbors.add(port.id);
        newlyDiscoveredHarbors.push(port.id);
      }
    }
    if (newlyDiscovered.length > 0 || newlyDiscoveredHarbors.length > 0) {
      const firstIsl = visibleIslands.find((i) => i.id === newlyDiscovered[0]);
      if (firstIsl) {
        ctx.addFloatingText(
          firstIsl.centerX,
          firstIsl.centerY - 40 * U2M,
          `${firstIsl.name} Keşfedildi!`,
          '#7DD3FC'
        );
      }
      ctx.commitSave((prev) => ({
        ...prev,
        discoveredIslandIds: Array.from(new Set([...prev.discoveredIslandIds, ...newlyDiscovered])),
        discoveredHarborIds: Array.from(
          new Set([...(prev.discoveredHarborIds ?? []), ...newlyDiscoveredHarbors])
        ),
      }));
      if (ctx.isOnlineActive() && newlyDiscovered.length > 0) {
        ctx.getOnlineManager()?.submitLocalCommand({
          type: 'cmd:discover_islands',
          islandIds: newlyDiscovered,
        });
      }
    }
  }

  // Island Fort Capture & Progressive Fort Wall Siege Mechanic
  if (isPlaying && !sim.isSailing) {
    const standing = ctx.findStandingIsland(sim.playerX, sim.playerY);
    if (standing && standing.fortPos) {
      const onlineOwnerId = ctx.isOnlineActive()
        ? ctx.getOnlineIslandOwners()[standing.id]
        : undefined;
      const onlineRule = ctx.getOnlineRoomInfo()?.rule ?? 'PVP';
      const canOnlineCapture =
        ctx.isOnlineActive() &&
        !standing.isStarter &&
        onlineOwnerId !== ctx.getIdentity().playerId &&
        (!onlineOwnerId ||
          (onlineRule === 'PVP' && ctx.getOnlineAtWarSet().has(onlineOwnerId)));

      const effFaction = getEffectiveIslandFaction(
        standing.factionId,
        standing.id,
        standing.isStarter,
        currentSave.kingdom
      );
      if ((!ctx.isOnlineActive() && effFaction !== 'NEUTRAL' && effFaction !== 'PLAYER') || canOnlineCapture) {
        const defendersLeft = standingIslandEnemies.length;
        const wall = !ctx.isOnlineActive() ? ctx.getOrInitFortWall(standing) : { hp: 0, maxHp: 0 };
        const prevProg =
          sim.fortCapture && sim.fortCapture.islandId === standing.id
            ? sim.fortCapture.progress
            : 0;
        const fortCaptureR = 78 * U2M;
        const inFortZone =
          worldDistance(sim.playerX, sim.playerY, standing.fortPos.x, standing.fortPos.y) <= fortCaptureR ||
          allyCombatGrid.queryNearest(standing.fortPos.x, standing.fortPos.y, fortCaptureR).item !== null;

        let nextProg = prevProg;
        if (defendersLeft === 0 && wall.hp <= 0 && inFortZone) {
          nextProg = Math.min(1, prevProg + 0.45 * dt);
        } else {
          nextProg = Math.max(0, prevProg - 0.25 * dt);
        }

        if (nextProg >= 1) {
          const conquestBounty = 120;
          soundEngine.playConquestFanfare();
          ctx.spawnParticles(
            standing.fortPos.x,
            standing.fortPos.y,
            28,
            currentSave.kingdom.bannerColor || '#10B981',
            'GOLD',
            150,
            4.4,
            true
          );
          ctx.addFloatingText(
            standing.fortPos.x,
            standing.fortPos.y - 38 * U2M,
            `${standing.name} Fethedildi! +${conquestBounty} Altın`,
            '#34D399'
          );
          sim.fortCapture = null;
          sim.fortWallsHpByIsland.delete(standing.id);
          if (ctx.isOnlineActive()) {
            if (
              ctx.lastClaimSentRef.current.islandId !== standing.id ||
              now - ctx.lastClaimSentRef.current.at > 1500
            ) {
              ctx.lastClaimSentRef.current = { islandId: standing.id, at: now };
              ctx.getOnlineManager()?.submitLocalCommand({
                type: 'cmd:claim_island',
                islandId: standing.id,
              });
            }
          } else {
            const factionShort =
              ENEMY_FACTIONS[effFaction as EnemyFactionId]?.shortName ?? standing.factionId;
            ctx.commitSave((prev) => ({
              ...prev,
              gold: prev.gold + conquestBounty,
              totalGoldEarned: prev.totalGoldEarned + conquestBounty,
              conquestHistory: [
                ...(prev.conquestHistory ?? []).slice(-29),
                {
                  islandName: standing.name,
                  factionName: factionShort,
                  dayNumber: cycleInfo.dayNumber,
                },
              ],
              kingdom: {
                ...prev.kingdom,
                founded: true,
                conqueredIslandIds: prev.kingdom.conqueredIslandIds.includes(standing.id)
                  ? prev.kingdom.conqueredIslandIds
                  : [...prev.kingdom.conqueredIslandIds, standing.id],
              },
            }));
            if (Math.random() < 0.6) {
              ctx.grantNextCaptainLog(standing.fortPos.x, standing.fortPos.y - 56 * U2M);
            }
          }
        } else {
          sim.fortCapture = {
            islandId: standing.id,
            progress: nextProg,
            defendersLeft,
            wallHp: wall.maxHp > 0 ? wall.hp : undefined,
            maxWallHp: wall.maxHp > 0 ? wall.maxHp : undefined,
          };
        }
      } else {
        sim.fortCapture = null;
      }
    } else {
      sim.fortCapture = null;
    }
  } else {
    sim.fortCapture = null;
  }

  // Passive Kingdom Tribute every 20 seconds (Offline)
  if (isPlaying && !ctx.isOnlineActive() && currentSave.kingdom.founded && now - sim.lastTributeTime >= 20000) {
    sim.lastTributeTime = now;
    const tribute = 10 + currentSave.kingdom.conqueredIslandIds.length * 15;
    ctx.addFloatingText(
      activeCenterX,
      activeCenterY - 40 * U2M,
      `Devlet Vergisi: +${tribute} Altın`,
      '#FDE047'
    );
    ctx.commitSave((prev) => ({
      ...prev,
      gold: prev.gold + tribute,
      totalGoldEarned: prev.totalGoldEarned + tribute,
    }));
  }

  // Rival Nations Geopolitics (Offline only — Online has neutral villagers instead of bot empires)
  if (isPlaying && !ctx.isOnlineActive() && now >= sim.nextCampaignTime) {
    sim.nextCampaignTime = now + 22000 + Math.random() * 12000;
    const k = currentSave.kingdom;
    const worldIslands = ctx.worldManagerRef.current.getVisibleIslands(activeCenterX, activeCenterY, 2);

    // 1) Rival Nation War Declaration on Player
    const playerThreat =
      k.founded || k.conqueredIslandIds.length > 0 || k.soldiers.length >= 4;
    if (playerThreat && Math.random() < 0.42) {
      const peacefulRivals = ENEMY_FACTION_LIST.filter((f) => !k.atWarWith.includes(f.id));
      if (peacefulRivals.length > 0) {
        const aggressor = peacefulRivals[Math.floor(Math.random() * peacefulRivals.length)];
        soundEngine.playWarHorn();
        ctx.addFloatingText(
          activeCenterX,
          activeCenterY - 48 * U2M,
          `${aggressor.name} Sana Savaş Açtı!`,
          '#FCA5A5'
        );
        // Dispatch an immediate raiding flagship near player's waters if space in ocean
        if (sim.enemies.length < 7) {
          const ra = Math.random() * Math.PI * 2;
          const rx = wrapWorldX(activeCenterX + Math.cos(ra) * 760 * U2M);
          const ry = clampWorldY(activeCenterY + Math.sin(ra) * 760 * U2M);
          if (worldMapProvider.isWaterAt(rx, ry) && worldMapProvider.getElevationAt(rx, ry) < -10) {
            const raidTier: 1 | 2 | 3 = k.conqueredIslandIds.length >= 2 ? 3 : 2;
            const raidSpec = getEnemyShipSpec(raidTier);
            sim.enemies.push({
              id: `raid_${Date.now()}_${Math.random()}`,
              name: `${aggressor.shortName} Akın Gemisi`,
              factionId: aggressor.id,
              x: rx,
              y: ry,
              angle: Math.atan2(activeCenterY - ry, shortestWorldDeltaX(rx, activeCenterX)),
              speed: raidSpec.speed * U2M,
              hp: raidSpec.maxHp,
              maxHp: raidSpec.maxHp,
              lastFireTime: now,
              hitFlashTime: -1000,
              patrolAngle: Math.random() * Math.PI * 2,
              broadsideSign: Math.random() > 0.5 ? 1 : -1,
              goldBounty: raidSpec.bounty,
              tier: raidTier,
            });
          }
        }
        ctx.commitSave((prev) => ({
          ...prev,
          kingdom: {
            ...prev.kingdom,
            atWarWith: prev.kingdom.atWarWith.includes(aggressor.id)
              ? prev.kingdom.atWarWith
              : [...prev.kingdom.atWarWith, aggressor.id],
          },
        }));
      }
    }

    // 2) Rival Nation Expedition to Conquer Neutral, Rival, or Player Regions
    const attacker = ENEMY_FACTION_LIST[Math.floor(Math.random() * ENEMY_FACTION_LIST.length)].id;
    const attackerIslands = worldIslands.filter(
      (isl) => getEffectiveIslandFaction(isl.factionId, isl.id, isl.isStarter, k) === attacker
    );
    if (attackerIslands.length > 0) {
      const sourceIsl = attackerIslands[Math.floor(Math.random() * attackerIslands.length)];
      const candidateTargets = worldIslands.filter((isl) => {
        if (isl.isStarter || isl.id === sourceIsl.id) return false;
        const owner = getEffectiveIslandFaction(isl.factionId, isl.id, isl.isStarter, k);
        if (owner === attacker) return false;
        if (owner === 'PLAYER' && !k.atWarWith.includes(attacker)) return false;
        return worldDistance(sourceIsl.centerX, sourceIsl.centerY, isl.centerX, isl.centerY) <= 2300;
      });

      if (candidateTargets.length > 0) {
        const target = candidateTargets[Math.floor(Math.random() * candidateTargets.length)];
        const prevOwner = getEffectiveIslandFaction(
          target.factionId,
          target.id,
          target.isStarter,
          k
        );
        const targetDistToPlayer = worldDistance(
          target.centerX,
          target.centerY,
          activeCenterX,
          activeCenterY
        );

        if (targetDistToPlayer > 1100) {
          // Resolve off-screen regional campaign
          const winChance = prevOwner === 'NEUTRAL' ? 0.65 : target.isLarge ? 0.38 : 0.52;
          if (Math.random() < winChance) {
            sim.spawnedIslandIds.delete(target.id);
            sim.spawnedFactionByIsland.delete(target.id);
            sim.islandEnemies = sim.islandEnemies.filter((ie) => ie.islandId !== target.id);

            if (prevOwner === 'PLAYER') {
              soundEngine.playWarHorn();
              ctx.addFloatingText(
                activeCenterX,
                activeCenterY - 58 * U2M,
                `${ENEMY_FACTIONS[attacker].shortName}, ${target.name} Adanı Ele Geçirdi!`,
                '#F87171'
              );
            } else if (currentSave.discoveredIslandIds.includes(target.id)) {
              ctx.addFloatingText(
                activeCenterX,
                activeCenterY - 58 * U2M,
                `${ENEMY_FACTIONS[attacker].shortName}, ${target.name} Adasını Fethetti!`,
                '#FDE047'
              );
            }

            ctx.commitSave((prev) => ({
              ...prev,
              kingdom: {
                ...prev.kingdom,
                conqueredIslandIds: prev.kingdom.conqueredIslandIds.filter(
                  (id) => id !== target.id
                ),
                islandOwners: {
                  ...prev.kingdom.islandOwners,
                  [target.id]: attacker,
                },
              },
            }));
          }
        } else if (prevOwner !== 'PLAYER') {
          // Nearby visible rival region: land a massive live 18-soldier invasion force!
          const invadeSpot = worldMapProvider.findNearestCoastalSpot(target.centerX, target.centerY, 20);
          const landAngle = invadeSpot.coastAngle;
          const squadId = `${target.id}_invade_${Date.now()}`;
          const invaderTier: 1 | 2 | 3 = target.isLarge ? 3 : 2;
          const stats = getIslandArmyStats(invaderTier);
          const factionColor = ENEMY_FACTIONS[attacker].color;
          const perpX = -Math.sin(landAngle);
          const perpY = Math.cos(landAngle);
          const inX = -Math.cos(landAngle);
          const inY = -Math.sin(landAngle);

          for (let m = 0; m < 18; m++) {
            const rank = Math.floor(m / 6);
            const slot = m % 6;
            const rawIx = wrapWorldX(
              invadeSpot.playerX + perpX * ((slot - 2.5) * 10 * U2M) + inX * (rank * 12 * U2M)
            );
            const rawIy = clampWorldY(
              invadeSpot.playerY + perpY * ((slot - 2.5) * 10 * U2M) + inY * (rank * 12 * U2M)
            );
            const safePos = worldMapProvider.isWalkableAt(rawIx, rawIy);
            const ix = safePos ? rawIx : invadeSpot.playerX;
            const iy = safePos ? rawIy : invadeSpot.playerY;
            const isLeader = m === 0 || m === 6 || m === 12;
            sim.islandEnemies.push({
              id: `${squadId}_${m}`,
              islandId: target.id,
              factionId: attacker,
              squadId,
              squadColor: factionColor,
              role: isLeader ? 'LEADER' : 'FLANKER',
              combatStyle: rank === 2 ? 'RANGED' : 'MELEE',
              x: ix,
              y: iy,
              formationOffset: { x: (slot - 2.5) * 22 * U2M, y: -rank * 24 * U2M },
              tier: isLeader ? invaderTier : (Math.max(1, invaderTier - 1) as 1 | 2 | 3),
              angle: landAngle + Math.PI,
              hp: stats.hp,
              maxHp: stats.hp,
              alerted: false,
              lastAttackTime: 0,
              hitFlashTime: -1000,
              walkPhase: m * 0.7,
              patrolCenter: target.fortPos ?? { x: target.centerX, y: target.centerY },
              patrolAngle: Math.random() * Math.PI * 2,
              attackSwingTime: 0,
            });
          }
          ctx.addFloatingText(
            target.centerX,
            target.centerY - 40 * U2M,
            `${ENEMY_FACTIONS[attacker].shortName} Büyük Çıkarması!`,
            factionColor
          );
        }
      }
    }
  }

  const targetCamX = sim.isSailing ? sim.boatX : sim.playerX;
  const targetCamY = sim.isSailing ? sim.boatY : sim.playerY;
  const targetZoom = sim.isSailing
    ? Math.max(WORLD_CONFIG.MIN_ZOOM, WORLD_CONFIG.DEFAULT_SAIL_ZOOM - (activeShipSpec.scale - 1) * 2.2)
    : WORLD_CONFIG.DEFAULT_FOOT_ZOOM;
  sim.cameraX = wrapWorldX(
    sim.cameraX + shortestWorldDeltaX(sim.cameraX, targetCamX) * Math.min(1, dt * 7)
  );
  sim.cameraY = clampWorldY(
    sim.cameraY + (targetCamY - sim.cameraY) * Math.min(1, dt * 7)
  );
  sim.zoom += (targetZoom - sim.zoom) * Math.min(1, dt * 4);
  }

  const effectScale = sim.activeCave ? 1 : U2M;
  for (let i = sim.particles.length - 1; i >= 0; i--) {
    const p = sim.particles[i];
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (p.z !== undefined && p.vz !== undefined) {
      p.z += p.vz * dt;
      p.vz -= 290 * effectScale * dt;
      if (p.z < 0) {
        p.z = 0;
        p.vz = -p.vz * 0.25;
        p.vx *= 0.65;
        p.vy *= 0.65;
      }
    }
    p.vx *= 0.93;
    p.vy *= 0.93;
    p.life -= dt;
    p.alpha = p.life / p.maxLife;
    if (p.life <= 0) {
      sim.particles[i] = sim.particles[sim.particles.length - 1];
      sim.particles.pop();
    }
  }

  for (let i = sim.waterRipples.length - 1; i >= 0; i--) {
    const r = sim.waterRipples[i];
    r.radius += 52 * effectScale * dt;
    r.alpha -= 1.5 * dt;
    if (r.alpha <= 0 || r.radius >= r.maxRadius) {
      sim.waterRipples[i] = sim.waterRipples[sim.waterRipples.length - 1];
      sim.waterRipples.pop();
    }
  }

  for (let i = sim.floatingTexts.length - 1; i >= 0; i--) {
    const ft = sim.floatingTexts[i];
    ft.y -= 28 * effectScale * dt;
    ft.life -= dt;
    if (ft.life <= 0) {
      sim.floatingTexts[i] = sim.floatingTexts[sim.floatingTexts.length - 1];
      sim.floatingTexts.pop();
    }
  }

  sim.radarPulses = sim.radarPulses.filter((rp) => now - rp.startTime < 950);

  // Smooth 60fps Remote Player Interpolation + Projectile Extrapolation in Online Mode
  const digProgress =
    sim.digAnimStart > 0 ? clamp((now - sim.digAnimStart) / 300, 0, 1) : 0;
  if (digProgress >= 1) sim.digAnimStart = 0;

  const attackProgress =
    sim.attackAnimStart > 0 ? clamp((now - sim.attackAnimStart) / 220, 0, 1) : 0;
  if (attackProgress >= 1) sim.attackAnimStart = 0;

  if (ctx.isOnlineActive()) {
    const interp = Math.min(1, dt * 12);
    for (const rp of ctx.remotePlayersRef.current.values()) {
      if (Number.isFinite(rp.targetX) && Number.isFinite(rp.targetY)) {
        rp.x = Number.isFinite(rp.x) ? lerp(rp.x, rp.targetX, interp) : rp.targetX;
        rp.y = Number.isFinite(rp.y) ? lerp(rp.y, rp.targetY, interp) : rp.targetY;
      }
      if (Number.isFinite(rp.targetAngle)) {
        rp.angle = Number.isFinite(rp.angle) ? lerpAngle(rp.angle, rp.targetAngle, interp) : rp.targetAngle;
      }
      if (Number.isFinite(rp.targetBoatX) && Number.isFinite(rp.targetBoatY)) {
        rp.boatX = Number.isFinite(rp.boatX) ? lerp(rp.boatX, rp.targetBoatX, interp) : rp.targetBoatX;
        rp.boatY = Number.isFinite(rp.boatY) ? lerp(rp.boatY, rp.targetBoatY, interp) : rp.targetBoatY;
      }
      if (Number.isFinite(rp.targetBoatAngle)) {
        rp.boatAngle = Number.isFinite(rp.boatAngle)
          ? lerpAngle(rp.boatAngle, rp.targetBoatAngle, interp)
          : rp.targetBoatAngle;
      }
      const caveTarget = rp.inCaveId ? ctx.getRemoteCaveTargets().get(rp.id) : undefined;
      if (caveTarget) {
        rp.caveX = typeof rp.caveX === 'number' ? lerp(rp.caveX, caveTarget.x, interp) : caveTarget.x;
        rp.caveY = typeof rp.caveY === 'number' ? lerp(rp.caveY, caveTarget.y, interp) : caveTarget.y;
        rp.caveAngle =
          typeof rp.caveAngle === 'number'
            ? lerpAngle(rp.caveAngle, caveTarget.angle, interp)
            : caveTarget.angle;
      }

      if (rp.soldiers && rp.soldierTargets) {
        for (let si = 0; si < rp.soldiers.length; si++) {
          const rs = rp.soldiers[si];
          const tgt = rp.soldierTargets.get(rs.id);
          if (tgt) {
            rs.x = lerp(rs.x, tgt.x, interp);
            rs.y = lerp(rs.y, tgt.y, interp);
            rs.angle = lerpAngle(rs.angle, tgt.angle, interp);
          }
        }
      }
      if (rp.ships && rp.shipTargets) {
        for (let shi = 0; shi < rp.ships.length; shi++) {
          const sh = rp.ships[shi];
          const tgt = rp.shipTargets.get(sh.id);
          if (tgt) {
            sh.x = lerp(sh.x, tgt.x, interp);
            sh.y = lerp(sh.y, tgt.y, interp);
            sh.angle = lerpAngle(sh.angle, tgt.angle, interp);
          }
        }
      }
    }
    for (const op of ctx.onlineProjectilesRef.current) {
      op.x = wrapWorldX(op.x + op.vx * dt);
      op.y = clampWorldY(op.y + op.vy * dt);
      if (op.kind === 'CANNON') {
        op.vz -= 210 * U2M * dt;
        op.z = Math.max(0, op.z + op.vz * dt);
      }
    }

    if (isPlaying && now - ctx.lastPoseSendRef.current >= 50) {
      ctx.lastPoseSendRef.current = now;
      const sendArmy = now - ctx.lastArmyPoseSendRef.current >= 100;
      if (sendArmy) ctx.lastArmyPoseSendRef.current = now;
      ctx.getOnlineManager()?.submitLocalPose({
        x: sim.playerX,
        y: sim.playerY,
        angle: sim.playerAngle,
        boatX: sim.boatX,
        boatY: sim.boatY,
        boatAngle: sim.boatAngle,
        isSailing: sim.isSailing,
        speedRatio: sim.boatSpeedRatio,
        walkPhase: sim.walkPhase,
        digAnimProgress: digProgress,
        attackAnimProgress: attackProgress,
        inCaveId: sim.activeCave?.cave.caveId,
        caveX: sim.activeCave ? sim.activeCave.playerX : undefined,
        caveY: sim.activeCave ? sim.activeCave.playerY : undefined,
        caveAngle: sim.activeCave ? sim.activeCave.playerAngle : undefined,
        soldiers:
          sendArmy && !sim.isSailing && !sim.activeCave && sim.allySoldiers.length > 0
            ? sim.allySoldiers.slice(0, 160).map((s) => ({
                id: s.id,
                x: Math.round(s.x),
                y: Math.round(s.y),
                angle: Math.round(s.angle * 100) / 100,
                swinging: now - s.attackSwingTime < 220 ? true : undefined,
              }))
            : undefined,
        ships:
          sendArmy && sim.allyShips.length > 0
            ? sim.allyShips.slice(0, 60).map((sh) => ({
                id: sh.id,
                x: Math.round(sh.x),
                y: Math.round(sh.y),
                angle: Math.round(sh.angle * 100) / 100,
              }))
            : undefined,
      });
    }
    if (now - ctx.lastVoiceProxUpdateRef.current >= 220) {
      ctx.lastVoiceProxUpdateRef.current = now;
      ctx.getVoiceManager()?.updateProximityVolumes(
        activeCenterX,
        activeCenterY,
        ctx.remotePlayersRef.current
      );
    }
  }

  // Flush batched combat losses & kill counts at most every ~380ms to avoid per-death React re-renders
  const pendingSync = sim.pendingSync;
  if (
    !ctx.isOnlineActive() &&
    (pendingSync.rosterDirty ||
      pendingSync.shipCountDirty ||
      pendingSync.landKills > 0 ||
      pendingSync.seaKills > 0 ||
      pendingSync.soldiersLost > 0 ||
      pendingSync.shipsLost > 0) &&
    (ctx.getModal() === 'KINGDOM' || now - pendingSync.lastSyncAt >= 380)
  ) {
    pendingSync.lastSyncAt = now;
    const addLandKills = pendingSync.landKills;
    const addSeaKills = pendingSync.seaKills;
    const addSoldiersLost = pendingSync.soldiersLost;
    const addShipsLost = pendingSync.shipsLost;
    const syncRoster = pendingSync.rosterDirty;
    const syncShips = pendingSync.shipCountDirty;
    pendingSync.landKills = 0;
    pendingSync.seaKills = 0;
    pendingSync.soldiersLost = 0;
    pendingSync.shipsLost = 0;
    pendingSync.rosterDirty = false;
    pendingSync.shipCountDirty = false;

    ctx.commitSave(
      (prev) => ({
        ...prev,
        landEnemiesDefeated: prev.landEnemiesDefeated + addLandKills,
        enemiesSunkCount: prev.enemiesSunkCount + addSeaKills,
        soldiersLostCount: (prev.soldiersLostCount ?? 0) + addSoldiersLost,
        shipsLostCount: (prev.shipsLostCount ?? 0) + addShipsLost,
        kingdom: {
          ...prev.kingdom,
          soldiers: syncRoster
            ? sim.allySoldiers.map((sol) => ({
                id: sol.id,
                type: sol.type,
                hp: Math.max(1, Math.round(sol.hp)),
                maxHp: sol.maxHp,
              }))
            : prev.kingdom.soldiers,
          escortShipCount: syncShips ? sim.allyShips.length : prev.kingdom.escortShipCount,
        },
      }),
      true
    );
  }

  if (
    isPlaying &&
    !ctx.isOnlineActive() &&
    now - sim.lastAutoSaveTime > 2000 &&
    Number.isFinite(sim.playerX) &&
    Number.isFinite(sim.playerY) &&
    Number.isFinite(sim.boatX) &&
    Number.isFinite(sim.boatY)
  ) {
    sim.lastAutoSaveTime = now;
    const updatedSave: SaveData = {
      ...ctx.saveRef.current,
      worldTimeSec: sim.worldTimeSec,
      playTimeSec: sim.playTimeSec,
      harvestedNodeIds: Array.from(sim.harvestedNodeIds).slice(-300),
      boatHp: Math.round(sim.boatHp),
      playerHp: Math.round(sim.playerHp),
      kingdom: {
        ...ctx.saveRef.current.kingdom,
        soldiers: sim.allySoldiers.map((sol) => ({
          id: sol.id,
          type: sol.type,
          hp: Math.round(sol.hp),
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
    ctx.saveRef.current = updatedSave;
    persistSaveData(updatedSave);
  }

  const nearBoat =
    !sim.isSailing &&
    worldDistance(sim.playerX, sim.playerY, sim.boatX, sim.boatY) <=
      (150 + (activeShipSpec.hullRadius - 20)) * U2M;
  let disembarkSpot: {
    island: Island;
    landX: number;
    landY: number;
    coastAngle: number;
  } | null = null;
  if (sim.isSailing) {
    if (now - ctx.lastDisembarkScanAtRef.current >= 100) {
      ctx.lastDisembarkScanAtRef.current = now;
      ctx.cachedDisembarkSpotRef.current = ctx.findBestDisembarkSpot(
        sim.boatX,
        sim.boatY,
        (130 + (activeShipSpec.hullRadius - 20)) * U2M,
        visibleIslands
      );
    }
    disembarkSpot = ctx.cachedDisembarkSpotRef.current;
  } else {
    ctx.cachedDisembarkSpotRef.current = null;
    ctx.lastDisembarkScanAtRef.current = -Infinity;
  }
  const nearShore = disembarkSpot?.island ?? null;
  sim.disembarkHint = disembarkSpot
    ? { x: disembarkSpot.landX, y: disembarkSpot.landY }
    : null;
  const postStandingIsl = !sim.isSailing ? ctx.findStandingIsland(sim.playerX, sim.playerY) : null;
  const nearDock =
    !sim.activeCave &&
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

  let digTarget: Vec2 | null = null;
  if (!sim.isSailing && postStandingIsl) {
    const tx = wrapWorldX(sim.playerX + Math.cos(sim.playerAngle) * 19 * U2M);
    const ty = clampWorldY(sim.playerY + Math.sin(sim.playerAngle) * 19 * U2M);
    digTarget =
      worldMapProvider.isWalkableAt(tx, ty) && !worldMapProvider.isInlandWaterAt(tx, ty)
        ? { x: tx, y: ty }
        : { x: sim.playerX, y: sim.playerY };
  }

  let interactionHint: { x: number; y: number; label: string; color?: string } | null = null;
  let interactLabel: string | null = null;
  const isEnHud = currentSettings.language === 'en';
  if (sim.activeCave) {
    const cave = sim.activeCave.cave;
    const cpx = sim.activeCave.playerX;
    const cpy = sim.activeCave.playerY;
    const nearChest = cave.chests.find((c) => !c.opened && dist(cpx, cpy, c.x, c.y) <= 46);
    const nearAltar = Boolean(
      cave.weaponAltar &&
        !cave.weaponAltar.claimed &&
        dist(cpx, cpy, cave.weaponAltar.x, cave.weaponAltar.y) <= 46
    );
    const nearExit = dist(cpx, cpy, cave.exitPos.x, cave.exitPos.y) <= 50;
    if (nearChest) interactLabel = isEnHud ? 'Open Chest' : 'Sandığı Aç';
    else if (nearAltar) interactLabel = isEnHud ? 'Claim Weapon' : 'Silahı Al';
    else if (nearExit) interactLabel = isEnHud ? 'Exit Cave' : 'Mağaradan Çık';
  } else if (!sim.isSailing && postStandingIsl) {
    const nearCave = postStandingIsl.caves?.find(
      (c) => worldDistance(sim.playerX, sim.playerY, c.x, c.y) <= 46 * U2M
    );
    if (nearCave) {
      interactLabel = isEnHud ? 'Enter Cave' : 'Mağaraya Gir';
      interactionHint = {
        x: nearCave.x,
        y: nearCave.y - 34 * U2M,
        label: `[E] ${interactLabel}`,
        color: '#C084FC',
      };
    } else if (
      !ctx.isOnlineActive() &&
      !sim.arenaChallenge?.active &&
      postStandingIsl.specialZone === 'ARENA' &&
      postStandingIsl.arenaCenter &&
      worldDistance(
        sim.playerX,
        sim.playerY,
        postStandingIsl.arenaCenter.x,
        postStandingIsl.arenaCenter.y
      ) <= 185 * U2M
    ) {
      interactLabel = isEnHud ? 'Start Arena' : 'Arenaya Gir';
      interactionHint = {
        x: sim.playerX,
        y: sim.playerY - 34 * U2M,
        label: `[E] ${interactLabel}`,
        color: '#F97316',
      };
    }
  }

  const canvas = ctx.canvasRef.current;
  if (canvas) {
    const renderCtx = canvas.getContext('2d', { alpha: false });
    if (renderCtx) {
      if (!ctx.canvasCssSizeRef.current) {
        const r = canvas.getBoundingClientRect();
        ctx.canvasCssSizeRef.current = { width: r.width, height: r.height };
      }
      const rect = ctx.canvasCssSizeRef.current;
      const stableDprCap = ctx.isCoarseDevice() ? 1.5 : 2;
      const dpr = Math.min(
        window.devicePixelRatio || 1,
        stableDprCap,
        ctx.perfGovRef.current.getRenderScaleCap()
      );
      const targetW = Math.max(1, Math.floor(rect.width * dpr));
      const targetH = Math.max(1, Math.floor(rect.height * dpr));
      const needsResize =
        Math.abs(canvas.width - targetW) > 2 || Math.abs(canvas.height - targetH) > 2;
      // World is paused and mostly covered while a modal is open: redraw at ~10fps.
      const throttleBehindModal =
        ctx.getModal() !== 'NONE' && !needsResize && frameCounter % 6 !== 0;
      if (rect.width >= 4 && rect.height >= 4 && !throttleBehindModal) {
        if (needsResize) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        renderCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (sim.activeCave) {
        const cave = sim.activeCave.cave;
        const cpx = sim.activeCave.playerX;
        const cpy = sim.activeCave.playerY;
        const nearChest =
          cave.chests.find((c) => !c.opened && dist(cpx, cpy, c.x, c.y) <= 46) ?? null;
        const nearAltar = Boolean(
          cave.weaponAltar &&
            !cave.weaponAltar.claimed &&
            dist(cpx, cpy, cave.weaponAltar.x, cave.weaponAltar.y) <= 46
        );
        const nearExit = dist(cpx, cpy, cave.exitPos.x, cave.exitPos.y) <= 50;

        renderCaveFrame(renderCtx, rect.width, rect.height, {
          timeSec: now / 1000,
          screenShake: sim.screenShake,
          screenShakeIntensity: currentSettings.screenShakeIntensity,
          activeCave: sim.activeCave,
          playerHitFlash: now < sim.playerHitFlashUntil,
          equippedWeapon: currentSave.equippedWeapon,
          attackAnimProgress: attackProgress,
          landProjectiles: sim.landProjectiles,
          onlineCaveProjectiles: ctx.isOnlineActive()
            ? ctx.getOnlineCaveProjectiles()
            : undefined,
          remoteCavePlayers: ctx.isOnlineActive()
            ? Array.from(ctx.remotePlayersRef.current.values()).filter(
                (rp) => rp.connected && rp.inCaveId === cave.caveId
              )
            : undefined,
          activeSpeakerIds: ctx.getVoiceActiveSpeakers(),
          particles: sim.particles,
          floatingTexts: sim.floatingTexts,
          nearChest,
          nearAltar,
          nearExit,
          language: currentSettings.language,
        });
      } else {
        const selfId = ctx.getIdentity().playerId;
        const visibleOnlineProjectiles = ctx.isOnlineActive()
          ? ctx.onlineProjectilesRef.current.filter(
              (op) => !(op.kind === 'LAND' && op.ownerId === selfId)
            )
          : undefined;

        const homeIsl = isPlaying
          ? ctx.isOnlineActive()
            ? ctx.worldManagerRef.current.getIslandById(`starter_${selfId}`) ??
              ctx.worldManagerRef.current.getStarterIslands()[0] ??
              null
            : currentSave.discoveredIslandIds[0]
            ? ctx.worldManagerRef.current.getIslandById(currentSave.discoveredIslandIds[0])
            : null
          : null;
        const homeAccent = ctx.isOnlineActive()
          ? ctx.getIdentity().bannerColor
          : currentSave.kingdom.founded
          ? currentSave.kingdom.bannerColor
          : '#FBBF24';

        const activeEmotes: Array<{ x: number; y: number; emote: string; alpha: number }> = [];
        if (ctx.activeEmotesRef.current.length > 0) {
          ctx.activeEmotesRef.current = ctx.activeEmotesRef.current.filter((e) => e.expiresAt > now);
          for (const e of ctx.activeEmotesRef.current) {
            let ex: number | null = null;
            let ey: number | null = null;
            if (e.targetId === selfId) {
              ex = sim.isSailing ? sim.boatX : sim.playerX;
              ey = (sim.isSailing ? sim.boatY : sim.playerY) - (sim.isSailing ? 48 : 38) * U2M;
            } else {
              const rp = ctx.remotePlayersRef.current.get(e.targetId);
              if (rp && rp.connected && !rp.inCaveId) {
                ex = rp.isSailing ? rp.boatX : rp.x;
                ey = (rp.isSailing ? rp.boatY : rp.y) - (rp.isSailing ? 48 : 38) * U2M;
              }
            }
            if (ex !== null && ey !== null) {
              const remain = e.expiresAt - now;
              const alpha = remain < 500 ? Math.max(0, remain / 500) : 1;
              activeEmotes.push({ x: ex, y: ey, emote: e.emote, alpha });
            }
          }
        }

        renderGameFrame(renderCtx, rect.width, rect.height, {
          timeSec: now / 1000,
          camera: { x: sim.cameraX, y: sim.cameraY },
          zoom: sim.zoom,
          screenShake: sim.screenShake,
          islands: visibleIslands,
          craters: currentSave.dugCraters,
          openedTreasureIds: sim.openedTreasures,
          collectedPickupIds: sim.collectedPickups,
          player: {
            x: sim.playerX,
            y: sim.playerY,
            angle: sim.playerAngle,
            isSailing: sim.isSailing,
            walkPhase: sim.walkPhase,
            digAnimProgress: digProgress,
            attackAnimProgress: attackProgress,
            equippedWeapon: currentSave.equippedWeapon,
            hitFlash: now < sim.playerHitFlashUntil,
            canDig: !sim.isSailing && Boolean(postStandingIsl),
            digTarget,
          },
          boat: {
            x: sim.boatX,
            y: sim.boatY,
            angle: sim.boatAngle,
            speedRatio: sim.boatSpeedRatio,
            boatLevel: currentSave.upgrades.boatLevel,
            cannonCountPerSide: getCannonCountPerSide(currentSave.upgrades.cannonLevel),
            hitFlash: now < sim.boatHitFlashUntil,
          },
          enemies: sim.enemies,
          allyShips: sim.allyShips,
          islandEnemies: sim.islandEnemies,
          allySoldiers: sim.allySoldiers,
          landProjectiles: sim.landProjectiles,
          cannonballs: sim.cannonballs,
          floatingLoot: sim.floatingLoot,
          waterRipples: sim.waterRipples,
          radarPulses: sim.radarPulses,
          particles: sim.particles,
          floatingTexts: sim.floatingTexts,
          kingdom: currentSave.kingdom,
          fortCapture: sim.fortCapture,
          showWaves: currentSettings.showWaves,
          nearBoat,
          nearDock,
          remotePlayers: ctx.isOnlineActive()
            ? Array.from(ctx.remotePlayersRef.current.values()).filter((rp) => !rp.inCaveId)
            : undefined,
          onlineProjectiles: visibleOnlineProjectiles,
          onlineIslandOwners: ctx.getOnlineOwnersForRender(),
          onlineAtWarPlayerIds: ctx.getOnlineAtWarSet(),
          renderLod: budget.renderLod,
          homeIsland: homeIsl
            ? {
                x: homeIsl.centerX,
                y: homeIsl.centerY,
                radius: homeIsl.baseRadius,
                name: homeIsl.name,
                accentColor: homeAccent,
              }
            : null,
          hasTouchControls: ctx.hasTouchControls(),
          colorblindMode: currentSettings.colorblindMode,
          screenShakeIntensity: currentSettings.screenShakeIntensity,
          worldCycle: {
            darknessAlpha: cycleInfo.darknessAlpha,
            tintColor: cycleInfo.tintColor,
          },
          activeWorldEventType: sim.activeWorldEvent?.type ?? null,
          abilityAuraUntilMs: sim.abilityAuraUntilMs,
          abilityActive: now < sim.abilityAuraUntilMs,
          activeEmotes,
          hazards: sim.hazards,
          activePet: currentSave.activePet ?? null,
          fishingState: sim.fishing.active
            ? { active: true, x: sim.fishing.x, y: sim.fishing.y, bite: sim.fishing.bite }
            : null,
          fortTurretIslandIds: new Set(currentSave.fortTurretIslandIds ?? []),
          harvestedNodeIds: sim.harvestedNodeIds,
          interactionHint,
          disembarkHint: sim.disembarkHint,
          mapWaypoint: currentSave.mapPin ?? null,
          maxTerrainBakesPerFrame: budget.maxTerrainBakesPerFrame,
          hudSafeZones: ctx.getHudLayout()?.compassSafeZones,
        });
      }
      }
    }
  }

  if (now - lastHudSync > 90) {
    lastHudSync = now;
    const nextHud = buildHudState(sim, ctx, {
      now,
      maxBoatHp,
      activeShipSpec,
      activeCenterX,
      activeCenterY,
      cycleInfo,
      relicCooldownMult: relicBonuses.cooldownMult,
      nearBoat,
      nearShore,
      nearDock,
      postStandingIsl,
      interactLabel,
    });
    const prevHud = ctx.prevHudStateRef.current;
    if (!prevHud || !shallowEqualHud(nextHud, prevHud)) {
      ctx.prevHudStateRef.current = nextHud;
      ctx.setHudState(nextHud);
    }
  }
  } catch (err) {
    console.error('Frame step recovered:', err);
    clearRenderCaches();
  } finally {
    if (!stopped) {
      rafId = requestAnimationFrame(step);
    }
  }
  };

  return {
    start() {
      if (running) return;
      running = true;
      stopped = false;
      lastFrameTime = performance.now();
      rafId = requestAnimationFrame(step);
    },
    stop() {
      stopped = true;
      running = false;
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    },
  };
}
