import React, { useEffect, useRef } from 'react';
import { Maximize2, Move } from 'lucide-react';
import {
  ActiveCaveState,
  Island,
  KingdomState,
  MapWaypoint,
  TouchButtonId,
  TouchButtonTransform,
  TouchLayoutConfig,
} from '../types/game';
import { RemotePlayerSnapshot } from '../types/online';
import { WorldManager } from '../engine/worldGen';
import { getEffectiveIslandFaction, getFactionDisplay } from '../engine/factions';
import {
  clampWorldY,
  shortestWorldDeltaX,
  WORLD_CONFIG,
  worldDistance,
  wrapWorldX,
} from '../engine/worldConfig';
import { worldMapProvider } from '../engine/worldMapProvider';
import { ResolvedMiniMapGeom } from '../utils/hudLayout';

export interface MiniMapLiveSnapshot {
  playerX: number;
  playerY: number;
  playerAngle: number;
  boatX: number;
  boatY: number;
  boatAngle: number;
  isSailing: boolean;
  activeCave: ActiveCaveState | null;
}

interface MiniMapProps {
  size: number;
  worldManager: WorldManager;
  discoveredIslandIds: string[];
  kingdom: KingdomState;
  mapPin: MapWaypoint | null;
  onlineMode?: boolean;
  onlinePlayers?: RemotePlayerSnapshot[];
  onlineIslandOwners?: Record<string, { shortName: string; color: string }>;
  colorblindMode?: boolean;
  language?: 'tr' | 'en';
  touchLayout?: TouchLayoutConfig;
  resolvedGeom?: ResolvedMiniMapGeom;
  isEditingLayout?: boolean;
  isSelected?: boolean;
  onSelectButton?: (id: TouchButtonId) => void;
  onUpdateButtonTransform?: (id: TouchButtonId, next: TouchButtonTransform) => void;
  onDragResolve?: (id: TouchButtonId, candidate: TouchButtonTransform) => TouchButtonTransform;
  getLiveSnapshot: () => MiniMapLiveSnapshot;
  onOpenMap: () => void;
}

const CAVE_FLOOR_COLORS: Record<string, string> = {
  VOLCANIC: '#451A14',
  CORAL: '#134E4A',
  ANCIENT: '#2E1065',
  SMUGGLER: '#3B2514',
};

function clampMiniMapTransform(
  raw: TouchButtonTransform | undefined,
  baseSize: number,
  pad: number
): { dx: number; dy: number; scale: number; effectiveSize: number } {
  const vw =
    typeof window !== 'undefined' ? window.visualViewport?.width ?? window.innerWidth : 800;
  const vh =
    typeof window !== 'undefined' ? window.visualViewport?.height ?? window.innerHeight : 600;
  const scale = Math.max(0.65, Math.min(1.6, raw?.scale ?? 1));
  const effectiveSize = Math.round(baseSize * scale);
  const minDx = Math.min(0, 8 - pad);
  const maxDx = Math.max(minDx, vw - pad - effectiveSize - 8);
  const minDy = Math.min(0, 8 - pad);
  const maxDy = Math.max(minDy, vh - pad - effectiveSize - 8);
  return {
    dx: Math.max(minDx, Math.min(maxDx, raw?.dx ?? 0)),
    dy: Math.max(minDy, Math.min(maxDy, raw?.dy ?? 0)),
    scale,
    effectiveSize,
  };
}

export const MiniMap: React.FC<MiniMapProps> = ({
  size,
  worldManager,
  discoveredIslandIds,
  kingdom,
  mapPin,
  onlineMode = false,
  onlinePlayers = [],
  onlineIslandOwners = {},
  colorblindMode = false,
  language = 'tr',
  touchLayout,
  resolvedGeom,
  isEditingLayout = false,
  isSelected = false,
  onSelectButton,
  onUpdateButtonTransform,
  onDragResolve,
  getLiveSnapshot,
  onOpenMap,
}) => {
  const isEn = language === 'en';
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const terrainSampleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastTerrainSampleRef = useRef<{
    x: number;
    y: number;
    at: number;
    imageReady: boolean;
  }>({ x: -999999, y: -999999, at: 0, imageReady: false });
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startDx: number;
    startDy: number;
    scale: number;
  } | null>(null);
  const baseSize = resolvedGeom?.baseSize ?? size;
  const pad = resolvedGeom?.pad ?? (baseSize < 100 ? 8 : 20);
  const fallback = clampMiniMapTransform(touchLayout?.minimap, baseSize, pad);
  const dx = resolvedGeom?.dx ?? fallback.dx;
  const dy = resolvedGeom?.dy ?? fallback.dy;
  const scale = resolvedGeom?.scale ?? fallback.scale;
  const effectiveSize = resolvedGeom?.effectiveSize ?? fallback.effectiveSize;
  const opacity = resolvedGeom?.opacity ?? touchLayout?.minimap?.opacity ?? 1;
  const displayOpacity = isEditingLayout ? Math.max(0.35, opacity) : opacity;
  const latestPropsRef = useRef({
    worldManager,
    discoveredIslandIds,
    kingdom,
    mapPin,
    onlineMode,
    onlinePlayers,
    onlineIslandOwners,
    colorblindMode,
    getLiveSnapshot,
  });

  latestPropsRef.current = {
    worldManager,
    discoveredIslandIds,
    kingdom,
    mapPin,
    onlineMode,
    onlinePlayers,
    onlineIslandOwners,
    colorblindMode,
    getLiveSnapshot,
  };

  useEffect(() => {
    const clearDrag = () => {
      dragRef.current = null;
    };
    window.addEventListener('blur', clearDrag);
    return () => window.removeEventListener('blur', clearDrag);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const renderMiniMap = () => {
      const {
        worldManager: wm,
        discoveredIslandIds: discoveredIds,
        kingdom: kd,
        mapPin: pin,
        onlineMode: isOnline,
        onlinePlayers: remotes,
        onlineIslandOwners: onlineOwners,
        colorblindMode: cbMode,
        getLiveSnapshot: readLive,
      } = latestPropsRef.current;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetPx = Math.max(1, Math.round(effectiveSize * dpr));
      if (canvas.width !== targetPx || canvas.height !== targetPx) {
        canvas.width = targetPx;
        canvas.height = targetPx;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const live = readLive();
      const half = effectiveSize * 0.5;

      ctx.clearRect(0, 0, effectiveSize, effectiveSize);
      ctx.fillStyle = live.activeCave ? '#070F1C' : '#051A25';
      ctx.fillRect(0, 0, effectiveSize, effectiveSize);

      if (live.activeCave) {
        const cave = live.activeCave.cave;
        const cavePad = 10;
        const avail = Math.max(20, effectiveSize - cavePad * 2);
        const cScale = Math.min(avail / cave.width, avail / cave.height);
        const offsetX = (effectiveSize - cave.width * cScale) * 0.5;
        const offsetY = (effectiveSize - cave.height * cScale) * 0.5;
        const floorColor = CAVE_FLOOR_COLORS[cave.theme] ?? '#1E293B';

        ctx.save();
        ctx.translate(offsetX, offsetY);

        ctx.strokeStyle = floorColor;
        ctx.lineCap = 'round';
        for (const cor of cave.corridors) {
          ctx.lineWidth = Math.max(2.5, cor.width * cScale);
          ctx.beginPath();
          ctx.moveTo(cor.x1 * cScale, cor.y1 * cScale);
          ctx.lineTo(cor.x2 * cScale, cor.y2 * cScale);
          ctx.stroke();
        }

        ctx.fillStyle = floorColor;
        for (const ch of cave.chambers) {
          ctx.beginPath();
          ctx.ellipse(
            ch.cx * cScale,
            ch.cy * cScale,
            Math.max(2, ch.rx * cScale),
            Math.max(2, ch.ry * cScale),
            0,
            0,
            Math.PI * 2
          );
          ctx.fill();
        }

        ctx.fillStyle = '#38BDF8';
        ctx.beginPath();
        ctx.arc(cave.exitPos.x * cScale, cave.exitPos.y * cScale, 3, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#FBBF24';
        for (const chest of cave.chests) {
          if (chest.opened) continue;
          ctx.beginPath();
          ctx.arc(chest.x * cScale, chest.y * cScale, chest.tier === 'BOSS' ? 2.8 : 2, 0, Math.PI * 2);
          ctx.fill();
        }

        for (const rp of remotes) {
          if (!rp.connected || rp.inCaveId !== cave.caveId) continue;
          if (rp.caveX === undefined || rp.caveY === undefined) continue;
          ctx.fillStyle = rp.bannerColor || '#38BDF8';
          ctx.beginPath();
          ctx.arc(rp.caveX * cScale, rp.caveY * cScale, 2.6, 0, Math.PI * 2);
          ctx.fill();
        }

        const px = live.activeCave.playerX * cScale;
        const py = live.activeCave.playerY * cScale;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(live.playerAngle);
        ctx.fillStyle = cbMode ? '#22D3EE' : '#10B981';
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(4.2, 0);
        ctx.lineTo(-3, -2.8);
        ctx.lineTo(-1.8, 0);
        ctx.lineTo(-3, 2.8);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();

        ctx.restore();
        return;
      }

      const rawCx = live.isSailing ? live.boatX : live.playerX;
      const rawCy = live.isSailing ? live.boatY : live.playerY;
      const cx = Number.isFinite(rawCx) ? wrapWorldX(rawCx) : WORLD_CONFIG.WORLD_WIDTH_METERS * 0.5;
      const cy = Number.isFinite(rawCy) ? clampWorldY(rawCy) : WORLD_CONFIG.WORLD_HEIGHT_METERS * 0.5;
      const worldRadius = 280;
      const sampleRadius = 330;
      const zoom = half / worldRadius;

      // Cached 64x64 local terrain patch with hillshade (re-sampled every >=180ms or >=10m move)
      let terrainCanvas = terrainSampleCanvasRef.current;
      if (!terrainCanvas) {
        terrainCanvas = document.createElement('canvas');
        terrainCanvas.width = 64;
        terrainCanvas.height = 64;
        terrainSampleCanvasRef.current = terrainCanvas;
      }

      const nowMs = performance.now();
      const prevSample = lastTerrainSampleRef.current;
      const imageReady = worldMapProvider.isImageReady();
      const movedSinceSample =
        prevSample.x < 0 ? 9999 : worldDistance(cx, cy, prevSample.x, prevSample.y);
      if (
        movedSinceSample >= 10 ||
        nowMs - prevSample.at >= 180 ||
        prevSample.imageReady !== imageReady
      ) {
        const tCtx = terrainCanvas.getContext('2d');
        if (tCtx) {
          const gridN = 64;
          const imgData = tCtx.createImageData(gridN, gridN);
          const data = imgData.data;
          const stepM = (sampleRadius * 2) / gridN;
          for (let py = 0; py < gridN; py++) {
            const wy = clampWorldY(cy - sampleRadius + (py + 0.5) * stepM);
            for (let px = 0; px < gridN; px++) {
              const wx = wrapWorldX(cx - sampleRadius + (px + 0.5) * stepM);
              const sample = worldMapProvider.getClimateAndBiomeAt(wx, wy);
              const elev = sample.elevationMeters;
              let r = 8;
              let g = 46;
              let b = 68;

              if (sample.isInlandWater) {
                r = 18;
                g = 154;
                b = 122;
              } else if (sample.isWater) {
                if (elev > -18) {
                  r = 22;
                  g = 126;
                  b = 156;
                } else {
                  r = 8;
                  g = 52;
                  b = 80;
                }
              } else {
                switch (sample.zone) {
                  case 'COASTAL':
                    r = 236;
                    g = 212;
                    b = 148;
                    break;
                  case 'TROPICAL':
                    r = 76;
                    g = 172;
                    b = 76;
                    break;
                  case 'ARID':
                    r = 216;
                    g = 178;
                    b = 112;
                    break;
                  case 'TEMPERATE':
                    r = 122;
                    g = 192;
                    b = 92;
                    break;
                  case 'BOREAL':
                    r = 76;
                    g = 130;
                    b = 88;
                    break;
                  case 'ALPINE':
                    if (elev >= 2450 || Math.abs(sample.lat) >= 71) {
                      r = 220;
                      g = 228;
                      b = 236;
                    } else {
                      r = 136;
                      g = 114;
                      b = 102;
                    }
                    break;
                }

                if (sample.zone !== 'ALPINE' && elev > 550) {
                  const rockT = Math.min(0.68, (elev - 550) / 1300);
                  r = Math.round(r * (1 - rockT) + 162 * rockT);
                  g = Math.round(g * (1 - rockT) + 122 * rockT);
                  b = Math.round(b * (1 - rockT) + 84 * rockT);
                }

                const grad = worldMapProvider.getTerrainGradientAt(wx, wy, 10);
                const shade = Math.max(
                  -34,
                  Math.min(34, Math.round((-grad.gx * 0.72 - grad.gy * 0.72) * 52))
                );
                r = Math.max(0, Math.min(255, r + shade));
                g = Math.max(0, Math.min(255, g + shade));
                b = Math.max(0, Math.min(255, b + shade));
              }

              const idx = (py * gridN + px) * 4;
              data[idx] = r;
              data[idx + 1] = g;
              data[idx + 2] = b;
              data[idx + 3] = 255;
            }
          }
          tCtx.putImageData(imgData, 0, 0);
        }
        lastTerrainSampleRef.current = { x: cx, y: cy, at: nowMs, imageReady };
      }

      const sampleAnchor = lastTerrainSampleRef.current;
      const sampleShiftX = shortestWorldDeltaX(cx, sampleAnchor.x);
      const sampleShiftY = sampleAnchor.y - cy;

      ctx.save();
      ctx.translate(half, half);
      ctx.scale(zoom, zoom);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(
        terrainCanvas,
        sampleShiftX - sampleRadius,
        sampleShiftY - sampleRadius,
        sampleRadius * 2,
        sampleRadius * 2
      );
      ctx.restore();

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(half, half, half * 0.45, 0, Math.PI * 2);
      ctx.arc(half, half, half * 0.85, 0, Math.PI * 2);
      ctx.moveTo(half, 4);
      ctx.lineTo(half, effectiveSize - 4);
      ctx.moveTo(4, half);
      ctx.lineTo(effectiveSize - 4, half);
      ctx.stroke();

      const discoveredSet = new Set(discoveredIds);
      const nearbyRegions: Array<{ island: Island; discovered: boolean }> = [];
      const seenIds = new Set<string>();

      for (const isl of wm.getVisibleIslands(cx, cy, 1)) {
        seenIds.add(isl.id);
        nearbyRegions.push({ island: isl, discovered: discoveredSet.has(isl.id) });
      }
      if (isOnline) {
        for (const isl of wm.getStarterIslands()) {
          if (!seenIds.has(isl.id)) {
            seenIds.add(isl.id);
            nearbyRegions.push({ island: isl, discovered: true });
          } else {
            const match = nearbyRegions.find((it) => it.island.id === isl.id);
            if (match) match.discovered = true;
          }
        }
      }

      ctx.save();
      ctx.translate(half, half);
      ctx.scale(zoom, zoom);

      const maxCheckDist = worldRadius + 140;
      for (const { island, discovered } of nearbyRegions) {
        if (!discovered && island.isSecret) continue;

        const effFaction = getEffectiveIslandFaction(
          island.factionId,
          island.id,
          island.isStarter,
          kd
        );
        const onlineOwner = isOnline ? onlineOwners[island.id] : undefined;
        const factionInfo = onlineOwner
          ? { color: onlineOwner.color }
          : getFactionDisplay(effFaction, kd);
        const isOwned = Boolean(onlineOwner) || effFaction !== 'NEUTRAL';

        if (island.fortPos && isOwned) {
          const fx = shortestWorldDeltaX(cx, island.fortPos.x);
          const fy = island.fortPos.y - cy;
          if (Math.hypot(fx, fy) <= maxCheckDist) {
            ctx.fillStyle = factionInfo.color;
            ctx.strokeStyle = '#FFFFFF';
            ctx.lineWidth = 1.2 / zoom;
            ctx.beginPath();
            ctx.arc(fx, fy, 2.8 / zoom, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
        }

        if (discovered && island.traderDock) {
          const tx = shortestWorldDeltaX(cx, island.traderDock.x);
          const ty = island.traderDock.y - cy;
          if (Math.hypot(tx, ty) <= maxCheckDist) {
            ctx.fillStyle = '#F59E0B';
            ctx.beginPath();
            ctx.arc(tx, ty, 2.4 / zoom, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }

      // World ports & discovered harbors
      for (const harbor of wm.getDiscoveredHarbors(discoveredIds)) {
        const hx = shortestWorldDeltaX(cx, harbor.x);
        const hy = harbor.y - cy;
        if (Math.hypot(hx, hy) > maxCheckDist) continue;
        ctx.fillStyle = harbor.isWorldPort ? '#38BDF8' : '#FBBF24';
        ctx.strokeStyle = '#061017';
        ctx.lineWidth = 1.1 / zoom;
        ctx.beginPath();
        ctx.arc(hx, hy, 2.8 / zoom, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      if (!live.isSailing) {
        const bx = shortestWorldDeltaX(cx, live.boatX);
        const by = live.boatY - cy;
        if (Math.hypot(bx, by) <= maxCheckDist) {
          ctx.fillStyle = '#38BDF8';
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 1.2 / zoom;
          ctx.beginPath();
          ctx.arc(bx, by, 3 / zoom, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }

      if (isOnline && remotes.length > 0) {
        for (const rp of remotes) {
          if (!rp.connected || rp.inCaveId) continue;
          const rx = shortestWorldDeltaX(cx, rp.isSailing ? rp.boatX : rp.x);
          const ry = (rp.isSailing ? rp.boatY : rp.y) - cy;
          if (Math.hypot(rx, ry) > maxCheckDist) continue;
          ctx.fillStyle = rp.bannerColor || '#F59E0B';
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 1.1 / zoom;
          ctx.beginPath();
          ctx.arc(rx, ry, 2.9 / zoom, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }

      if (pin) {
        const dx = shortestWorldDeltaX(cx, pin.x);
        const dy = pin.y - cy;
        const d = Math.hypot(dx, dy);

        ctx.save();
        ctx.setLineDash([4 / zoom, 4 / zoom]);
        ctx.strokeStyle = 'rgba(244, 63, 94, 0.72)';
        ctx.lineWidth = 1.5 / zoom;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(dx, dy);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();

        if (d <= worldRadius * 0.92) {
          ctx.fillStyle = '#F43F5E';
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 1.4 / zoom;
          ctx.beginPath();
          ctx.arc(dx, dy, 3.6 / zoom, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }

      ctx.restore();

      if (pin) {
        const dx = shortestWorldDeltaX(cx, pin.x);
        const dy = pin.y - cy;
        const d = Math.hypot(dx, dy);
        if (d > worldRadius * 0.92 && d > 1) {
          const angle = Math.atan2(dy, dx);
          const edgeR = half - 8;
          const ex = half + Math.cos(angle) * edgeR;
          const ey = half + Math.sin(angle) * edgeR;
          ctx.save();
          ctx.translate(ex, ey);
          ctx.rotate(angle);
          ctx.fillStyle = '#F43F5E';
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(5, 0);
          ctx.lineTo(-3.5, -3.5);
          ctx.lineTo(-3.5, 3.5);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }

      const heading = live.isSailing ? live.boatAngle : live.playerAngle;
      ctx.save();
      ctx.translate(half, half);
      ctx.rotate(heading);
      ctx.fillStyle = live.isSailing ? '#38BDF8' : cbMode ? '#22D3EE' : '#10B981';
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(5.5, 0);
      ctx.lineTo(-4, -3.6);
      ctx.lineTo(-2.2, 0);
      ctx.lineTo(-4, 3.6);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    };

    renderMiniMap();
    const timer = window.setInterval(renderMiniMap, 80);
    return () => window.clearInterval(timer);
  }, [effectiveSize]);

  const liveNow = getLiveSnapshot();
  const activePosX = liveNow.isSailing ? liveNow.boatX : liveNow.playerX;
  const activePosY = liveNow.isSailing ? liveNow.boatY : liveNow.playerY;
  const pinDistM = mapPin
    ? Math.round(worldDistance(activePosX, activePosY, mapPin.x, mapPin.y))
    : null;

  return (
    <div
      style={{
        width: effectiveSize,
        height: effectiveSize,
        transform: `translate(${dx}px, ${dy}px)`,
        opacity: displayOpacity,
      }}
      className="relative shrink-0"
    >
      <button
        type="button"
        onClick={() => {
          if (isEditingLayout) {
            onSelectButton?.('minimap');
            return;
          }
          onOpenMap();
        }}
        onPointerDown={(e) => {
          if (!isEditingLayout) return;
          e.preventDefault();
          e.stopPropagation();
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Ignore capture failure
          }
          onSelectButton?.('minimap');
          dragRef.current = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            startDx: dx,
            startDy: dy,
            scale,
          };
        }}
        onPointerMove={(e) => {
          if (!isEditingLayout || !dragRef.current || dragRef.current.pointerId !== e.pointerId) {
            return;
          }
          const nextDx = dragRef.current.startDx + (e.clientX - dragRef.current.startX);
          const nextDy = dragRef.current.startDy + (e.clientY - dragRef.current.startY);
          const candidate: TouchButtonTransform = {
            dx: nextDx,
            dy: nextDy,
            scale: dragRef.current.scale,
            opacity,
          };
          const resolved = onDragResolve
            ? onDragResolve('minimap', candidate)
            : { ...clampMiniMapTransform(candidate, baseSize, pad), opacity };
          onUpdateButtonTransform?.('minimap', resolved);
        }}
        onPointerUp={(e) => {
          if (dragRef.current && dragRef.current.pointerId === e.pointerId) {
            dragRef.current = null;
          }
        }}
        onPointerCancel={(e) => {
          if (dragRef.current && dragRef.current.pointerId === e.pointerId) {
            dragRef.current = null;
          }
        }}
        onLostPointerCapture={(e) => {
          if (dragRef.current && dragRef.current.pointerId === e.pointerId) {
            dragRef.current = null;
          }
        }}
        aria-label={isEn ? 'Open Fullscreen Map (M)' : 'Tam Ekran Haritayı Aç (M)'}
        title={isEn ? 'Open Fullscreen Map (M)' : 'Tam Ekran Haritayı Aç (M)'}
        className={`group relative w-full h-full rounded-xl overflow-hidden bg-[#051A25]/95 shadow-[0_12px_28px_rgba(0,0,0,0.5)] transition-transform duration-100 touch-none focus-visible:outline-2 focus-visible:outline-amber-400 ${
          isEditingLayout
            ? `cursor-move border-2 border-dashed ${
                isSelected ? 'border-amber-400' : 'border-sky-300/75 hover:border-amber-300'
              }`
            : 'border border-white/14 hover:border-amber-400/60 active:scale-95 cursor-pointer'
        }`}
      >
        <canvas ref={canvasRef} className="block w-full h-full pointer-events-none" />

        <span className="pointer-events-none absolute top-1 left-1/2 -translate-x-1/2 text-[9px] font-bold tracking-wider text-slate-300/80 hud-text-shadow leading-none">
          {isEn ? 'N' : 'K'}
        </span>

        {pinDistM !== null && (
          <span className="pointer-events-none absolute bottom-1 left-1.5 font-mono-num text-[9px] font-bold text-rose-300 hud-text-shadow leading-none flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-rose-400 shrink-0" />
            {pinDistM >= 1000 ? `${(pinDistM / 1000).toFixed(1)}km` : `${pinDistM}m`}
          </span>
        )}

        <span className="pointer-events-none absolute bottom-1 right-1 w-4 h-4 rounded bg-[#061017]/75 text-slate-300 group-hover:text-amber-300 flex items-center justify-center transition-colors">
          {isEditingLayout ? <Move className="w-2.5 h-2.5 text-amber-300" /> : <Maximize2 className="w-2.5 h-2.5" />}
        </span>
      </button>

      {isEditingLayout && (
        <span className="pointer-events-none absolute -bottom-2.5 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded bg-[#061017]/95 border border-white/15 text-[9px] font-bold text-amber-300 whitespace-nowrap">
          {isEn ? 'Mini Map' : 'Mini Harita'} · %{Math.round(scale * 100)}
        </span>
      )}
    </div>
  );
};
