import { ShipClassSpec } from '../../engine/upgrades';
import {
  clampWorldY,
  shortestWorldDeltaX,
  WORLD_CONFIG,
  wrapWorldX,
} from '../../engine/worldConfig';
import { worldMapProvider } from '../../engine/worldMapProvider';
import { Island } from '../../types/game';
import { clamp, lerpAngle } from '../../utils/prng';
import { PLAYER_WALK_SPEED, U2M } from '../constants';
import { GameContext } from '../GameContext';
import { GameState } from '../GameState';

export interface MovementInput {
  now: number;
  isPlaying: boolean;
  ix: number;
  iy: number;
  inputMag: number;
  abilityActive: boolean;
  relicShipSpeedMult: number;
  footSpeedMult: number;
  activeShipSpec: ShipClassSpec;
  visibleIslands: Island[];
  frameCounter: number;
}

export function updateMovement(
  state: GameState,
  _ctx: GameContext,
  dt: number,
  input: MovementInput
): void {
  const {
    now,
    isPlaying,
    ix,
    iy,
    inputMag,
    abilityActive,
    relicShipSpeedMult,
    footSpeedMult,
    activeShipSpec,
    visibleIslands,
    frameCounter,
  } = input;

  // Player & Realistic Hydrodynamic Boat Movement
  const shipSpeedMult = relicShipSpeedMult * (abilityActive ? 1.2 : 1);
  const effectiveMaxBoatSpeed = activeShipSpec.maxSpeed * U2M * shipSpeedMult;
  if (state.isSailing) {
    if (isPlaying) {
      const curCos = Math.cos(state.boatAngle);
      const curSin = Math.sin(state.boatAngle);
      const curForward = state.boatVx * curCos + state.boatVy * curSin;
      const speedFactor = clamp(Math.abs(curForward) / Math.max(0.1, effectiveMaxBoatSpeed), 0, 1);

      if (inputMag > 0.05) {
        const targetAngle = Math.atan2(iy, ix);
        const angleDiff = Math.atan2(
          Math.sin(targetAngle - state.boatAngle),
          Math.cos(targetAngle - state.boatAngle)
        );
        // Rudder turns faster under headway while retaining dockside maneuverability
        const maxTurnStep = activeShipSpec.turnRate * (0.48 + 0.52 * speedFactor) * dt;
        const turnStep = clamp(angleDiff, -maxTurnStep, maxTurnStep);
        state.boatAngle += turnStep;

        // Sail thrust acts along the hull's current bow heading
        const alignFactor = clamp((Math.cos(angleDiff) + 1) * 0.5, 0.24, 1);
        const bowX = Math.cos(state.boatAngle);
        const bowY = Math.sin(state.boatAngle);
        state.boatVx += bowX * activeShipSpec.accel * U2M * shipSpeedMult * inputMag * alignFactor * dt;
        state.boatVy += bowY * activeShipSpec.accel * U2M * shipSpeedMult * inputMag * alignFactor * dt;
      }

      // Decompose velocity into forward & lateral components for keel carving & water drag
      const fX = Math.cos(state.boatAngle);
      const fY = Math.sin(state.boatAngle);
      const rX = -fY;
      const rY = fX;
      let fwd = state.boatVx * fX + state.boatVy * fY;
      let lat = state.boatVx * rX + state.boatVy * rY;

      // Strong lateral keel grip reduces sideways skidding while preserving carving drift
      lat *= Math.exp(-activeShipSpec.lateralGrip * dt);

      // Hydrodynamic hull drag (higher coasting resistance when sails are slackened)
      const coastFactor = inputMag > 0.05 ? 1 : 1.25;
      fwd *= Math.exp(-activeShipSpec.waterDrag * coastFactor * dt);
      fwd = clamp(fwd, -effectiveMaxBoatSpeed * 0.35, effectiveMaxBoatSpeed);

      if (inputMag <= 0.05 && Math.hypot(fwd, lat) < 3 * U2M) {
        fwd = 0;
        lat = 0;
      }

      state.boatVx = fX * fwd + rX * lat;
      state.boatVy = fY * fwd + rY * lat;

      let nextX = wrapWorldX(state.boatX + state.boatVx * dt);
      let nextY = clampWorldY(state.boatY + state.boatVy * dt);

      // Align boat coastline collision against SEA_LEVEL & terrain slope
      const hullR = activeShipSpec.hullRadius * U2M;
      let pushX = 0;
      let pushY = 0;
      let hitLand = false;
      for (let h = 0; h < 8; h++) {
        const ha = (h / 8) * Math.PI * 2;
        const hx = wrapWorldX(nextX + Math.cos(ha) * hullR);
        const hy = clampWorldY(nextY + Math.sin(ha) * hullR);
        if (!worldMapProvider.isWaterAt(hx, hy)) {
          hitLand = true;
          pushX -= Math.cos(ha);
          pushY -= Math.sin(ha);
        }
      }
      if (!worldMapProvider.isWaterAt(nextX, nextY)) {
        hitLand = true;
        const slope = worldMapProvider.getTerrainSlopeAt(nextX, nextY, 4);
        if (slope.magnitude > 0.001) {
          pushX -= slope.dx;
          pushY -= slope.dy;
        }
      }
      if (hitLand) {
        const slope = worldMapProvider.getTerrainSlopeAt(nextX, nextY, 4);
        let nx = pushX - slope.dx * 1.6;
        let ny = pushY - slope.dy * 1.6;
        let nLen = Math.hypot(nx, ny);
        if (nLen < 0.001) {
          nx = shortestWorldDeltaX(nextX, state.boatX);
          ny = state.boatY - nextY;
          nLen = Math.hypot(nx, ny);
        }
        if (nLen > 0.001) {
          nx /= nLen;
          ny /= nLen;
          for (let s = 0; s < 4; s++) {
            const testX = wrapWorldX(nextX + nx * (0.45 + s * 0.45));
            const testY = clampWorldY(nextY + ny * (0.45 + s * 0.45));
            if (worldMapProvider.isWaterAt(testX, testY)) {
              nextX = testX;
              nextY = testY;
              break;
            }
          }
          const inwardVel = state.boatVx * nx + state.boatVy * ny;
          if (inwardVel < 0) {
            state.boatVx -= inwardVel * nx * 1.05;
            state.boatVy -= inwardVel * ny * 1.05;
          }
          state.boatVx *= 0.9;
          state.boatVy *= 0.9;
        }
        if (!worldMapProvider.isWaterAt(nextX, nextY) && worldMapProvider.isWaterAt(state.boatX, state.boatY)) {
          nextX = state.boatX;
          nextY = state.boatY;
        }
      }

      state.boatX = nextX;
      state.boatY = nextY;
      state.playerX = nextX;
      state.playerY = nextY;

      const totalSpeed = Math.hypot(state.boatVx, state.boatVy);
      state.boatSpeedRatio = clamp(totalSpeed / Math.max(0.1, effectiveMaxBoatSpeed), 0, 1);

      if (
        state.boatSpeedRatio > 0.08 &&
        now - state.lastWakeTime > 58 - state.boatSpeedRatio * 18
      ) {
        state.lastWakeTime = now;
        const sternDist = 20 * activeShipSpec.scale * U2M;
        const sternX = wrapWorldX(state.boatX - fX * sternDist);
        const sternY = clampWorldY(state.boatY - fY * sternDist);
        const wakeSize = (5.5 + Math.random() * 4) * (0.8 + activeShipSpec.scale * 0.45);
        state.particles.push({
          x: wrapWorldX(sternX + (Math.random() - 0.5) * 10 * activeShipSpec.scale * U2M),
          y: clampWorldY(sternY + (Math.random() - 0.5) * 10 * activeShipSpec.scale * U2M),
          vx: -fX * 22 * U2M,
          vy: -fY * 22 * U2M,
          size: wakeSize,
          color: '#E0F7FA',
          alpha: 0.48,
          life: 0.6,
          maxLife: 0.6,
          type: 'WAKE',
        });

        // Side bow spray when carving through a turn at speed
        if (Math.abs(lat) > 22 * U2M && state.boatSpeedRatio > 0.35) {
          const spraySide = lat > 0 ? -1 : 1;
          const bowOffset = 14 * activeShipSpec.scale * U2M;
          const sideOffset = 9 * activeShipSpec.scale * U2M * spraySide;
          state.particles.push({
            x: wrapWorldX(state.boatX + fX * bowOffset + rX * sideOffset),
            y: clampWorldY(state.boatY + fY * bowOffset + rY * sideOffset),
            vx: (rX * spraySide * 32 - fX * 14) * U2M,
            vy: (rY * spraySide * 32 - fY * 14) * U2M,
            size: 3.5 * activeShipSpec.scale,
            color: '#F0FDFA',
            alpha: 0.55,
            life: 0.35,
            maxLife: 0.35,
            type: 'WATER',
          });
        }
      }
    } else {
      state.boatVx *= Math.exp(-6 * dt);
      state.boatVy *= Math.exp(-6 * dt);
      state.boatSpeedRatio = Math.max(0, state.boatSpeedRatio - dt * 4);
    }
  } else {
    state.boatVx = 0;
    state.boatVy = 0;
    state.boatSpeedRatio = Math.max(0, state.boatSpeedRatio - dt * 4);

    if (isPlaying && inputMag > 0.05) {
      const targetAngle = Math.atan2(iy, ix);
      state.playerAngle = lerpAngle(state.playerAngle, targetAngle, Math.min(1, dt * 14));
      state.walkPhase += dt * 13 * Math.min(1, inputMag);

      const inInlandWater = worldMapProvider.isInlandWaterAt(state.playerX, state.playerY);
      const footSpeed =
        PLAYER_WALK_SPEED *
        footSpeedMult *
        (abilityActive ? 1.15 : 1) *
        (inInlandWater ? WORLD_CONFIG.INLAND_WATER_SPEED_MULT : 1);
      let nextX = wrapWorldX(state.playerX + ix * footSpeed * dt);
      let nextY = clampWorldY(state.playerY + iy * footSpeed * dt);

      // Ocean & impassable steep mountains block movement with smooth axis-sliding + downhill escape
      if (!worldMapProvider.isWalkableAt(nextX, nextY)) {
        if (worldMapProvider.isWalkableAt(nextX, state.playerY)) {
          nextY = state.playerY;
        } else if (worldMapProvider.isWalkableAt(state.playerX, nextY)) {
          nextX = state.playerX;
        } else if (!worldMapProvider.isWalkableAt(state.playerX, state.playerY)) {
          // If ever standing on impassable high ground/slope, allow moving downhill toward walkable land
          const curElev = worldMapProvider.getElevationMeters(state.playerX, state.playerY);
          const nextElev = worldMapProvider.getElevationMeters(nextX, nextY);
          if (worldMapProvider.isWaterAt(nextX, nextY) || nextElev > curElev + 0.5) {
            nextX = state.playerX;
            nextY = state.playerY;
          }
        } else {
          nextX = state.playerX;
          nextY = state.playerY;
        }
      }

      if (inInlandWater && frameCounter % 18 === 0) {
        state.waterRipples.push({
          x: nextX,
          y: nextY,
          radius: 0.35,
          maxRadius: 2.1,
          alpha: 0.6,
        });
      }

      // Collide with nearby trees, rocks, and landmarks in meters
      for (const isl of visibleIslands) {
        if (
          Math.abs(shortestWorldDeltaX(nextX, isl.centerX)) > isl.maxRadius + 30 ||
          Math.abs(nextY - isl.centerY) > isl.maxRadius + 30
        ) {
          continue;
        }
        for (const palm of isl.palms) {
          const pdx = shortestWorldDeltaX(palm.x, nextX);
          const pdy = nextY - palm.y;
          const pd = Math.hypot(pdx, pdy);
          const palmMinD = 0.9 + WORLD_CONFIG.PLAYER_RADIUS_METERS;
          if (pd < palmMinD && pd > 0.01) {
            const pushA = Math.atan2(pdy, pdx);
            nextX = wrapWorldX(palm.x + Math.cos(pushA) * palmMinD);
            nextY = clampWorldY(palm.y + Math.sin(pushA) * palmMinD);
          }
        }
        for (const rock of isl.rocks) {
          const rdx = shortestWorldDeltaX(rock.x, nextX);
          const rdy = nextY - rock.y;
          const rd = Math.hypot(rdx, rdy);
          const minD = rock.radius + WORLD_CONFIG.PLAYER_RADIUS_METERS;
          if (rd < minD && rd > 0.01) {
            const pushA = Math.atan2(rdy, rdx);
            nextX = wrapWorldX(rock.x + Math.cos(pushA) * minD);
            nextY = clampWorldY(rock.y + Math.sin(pushA) * minD);
          }
        }
        for (const lm of isl.landmarks) {
          if ((lm.type === 'VILLAGE' || lm.type === 'CAMP') && lm.subOffsets) {
            for (const sub of lm.subOffsets) {
              const hx = wrapWorldX(lm.x + sub.dx * U2M);
              const hy = clampWorldY(lm.y + sub.dy * U2M);
              const hdx = shortestWorldDeltaX(hx, nextX);
              const hdy = nextY - hy;
              const hd = Math.hypot(hdx, hdy);
              const subMinD = 21 * U2M;
              if (hd < subMinD && hd > 0.01) {
                const pushA = Math.atan2(hdy, hdx);
                nextX = wrapWorldX(hx + Math.cos(pushA) * subMinD);
                nextY = clampWorldY(hy + Math.sin(pushA) * subMinD);
              }
            }
          } else {
            const ldx = shortestWorldDeltaX(lm.x, nextX);
            const ldy = nextY - lm.y;
            const ld = Math.hypot(ldx, ldy);
            const minLD = lm.radius + WORLD_CONFIG.PLAYER_RADIUS_METERS;
            if (ld < minLD && ld > 0.01) {
              const pushA = Math.atan2(ldy, ldx);
              nextX = wrapWorldX(lm.x + Math.cos(pushA) * minLD);
              nextY = clampWorldY(lm.y + Math.sin(pushA) * minLD);
            }
          }
        }
      }

      state.playerX = nextX;
      state.playerY = nextY;
    }
  }
}
