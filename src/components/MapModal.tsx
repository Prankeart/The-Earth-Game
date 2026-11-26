import React, { useEffect, useRef, useState } from 'react';
import {
  Anchor,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  Flag,
  Globe,
  Layers,
  MapPin,
  Navigation,
  Ship,
  SlidersHorizontal,
  Store,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { CoastalHarbor, DigCrater, Island, KingdomState, MapWaypoint, Vec2 } from '../types/game';
import { RemotePlayerSnapshot } from '../types/online';
import { SECTOR_SIZE, WorldManager } from '../engine/worldGen';
import { ENEMY_FACTION_LIST, getEffectiveIslandFaction, getFactionDisplay } from '../engine/factions';
import {
  clampWorldY,
  shortestWorldDeltaX,
  WORLD_CONFIG,
  worldDistance,
  wrapWorldX,
} from '../engine/worldConfig';
import { worldMapProvider } from '../engine/worldMapProvider';

type MapFilter = 'ALL' | 'TREASURES' | 'FACTIONS' | 'TRADERS';

interface MapModalProps {
  worldManager: WorldManager;
  discoveredIslandIds: string[];
  openedTreasureIds: string[];
  dugCraters: DigCrater[];
  kingdom: KingdomState;
  playerPos: Vec2;
  boatPos: Vec2;
  isSailing: boolean;
  mapPin?: MapWaypoint | null;
  onlineMode?: boolean;
  onlinePlayers?: RemotePlayerSnapshot[];
  onlineIslandOwners?: Record<string, { shortName: string; color: string }>;
  colorblindMode?: boolean;
  language?: 'tr' | 'en';
  useMobileLayout?: boolean;
  onSetMapPin?: (pin: MapWaypoint | null) => void;
  onFastTravel?: (harbor: CoastalHarbor) => void;
  onClose: () => void;
}

const MIN_MAP_ZOOM = 0.000018;
const MAX_MAP_ZOOM = 8.0;
const INITIAL_MAP_ZOOM = 0.008;

function formatWorldDist(meters: number): string {
  const m = Math.round(meters);
  if (m >= 10000) return `${Math.round(m / 1000)}km`;
  if (m >= 1000) return `${(m / 1000).toFixed(1)}km`;
  return `${m}m`;
}

export const MapModal: React.FC<MapModalProps> = ({
  worldManager,
  discoveredIslandIds,
  openedTreasureIds,
  dugCraters,
  kingdom,
  playerPos,
  boatPos,
  isSailing,
  mapPin = null,
  onlineMode = false,
  onlinePlayers = [],
  onlineIslandOwners = {},
  colorblindMode = false,
  language = 'tr',
  useMobileLayout = false,
  onSetMapPin,
  onFastTravel,
  onClose,
}) => {
  const isEn = language === 'en';
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [zoom, setZoom] = useState(INITIAL_MAP_ZOOM);
  const [filter, setFilter] = useState<MapFilter>('ALL');
  const [showRings, setShowRings] = useState(true);
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [legendMenuOpen, setLegendMenuOpen] = useState(false);
  const [harborsMenuOpen, setHarborsMenuOpen] = useState(false);
  const [isCompactViewport, setIsCompactViewport] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.innerWidth < 768 || window.innerHeight < 540;
  });
  const [offset, setOffset] = useState<Vec2>({
    x: wrapWorldX(isSailing ? boatPos.x : playerPos.x),
    y: clampWorldY(isSailing ? boatPos.y : playerPos.y),
  });
  const [canvasTick, setCanvasTick] = useState(0);
  const localTerrainPatchRef = useRef<{
    canvas: HTMLCanvasElement;
    centerX: number;
    centerY: number;
    minY: number;
    maxY: number;
    halfW: number;
    zoom: number;
    imageReady: boolean;
  } | null>(null);
  const filterMenuRef = useRef<HTMLDivElement | null>(null);
  const legendMenuRef = useRef<HTMLDivElement | null>(null);
  const harborsMenuRef = useRef<HTMLDivElement | null>(null);
  const dismissedMenuRef = useRef(false);
  const zoomRef = useRef(INITIAL_MAP_ZOOM);
  const offsetRef = useRef<Vec2>({
    x: wrapWorldX(isSailing ? boatPos.x : playerPos.x),
    y: clampWorldY(isSailing ? boatPos.y : playerPos.y),
  });
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{ lastDist: number; lastMidX: number; lastMidY: number } | null>(null);
  const wasPinchRef = useRef(false);
  const dragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  }>({
    active: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    moved: false,
  });

  const applyZoom = (nextZoom: number) => {
    const clamped = Math.min(MAX_MAP_ZOOM, Math.max(MIN_MAP_ZOOM, nextZoom));
    zoomRef.current = clamped;
    setZoom(clamped);
    return clamped;
  };

  const applyOffset = (nextOffset: Vec2) => {
    const normalized = {
      x: wrapWorldX(nextOffset.x),
      y: clampWorldY(nextOffset.y),
    };
    offsetRef.current = normalized;
    setOffset(normalized);
  };

  const handleFitGlobe = () => {
    const rect = canvasRef.current?.getBoundingClientRect();
    const cw = rect?.width || 1000;
    const ch = rect?.height || 600;
    const fitZoom =
      Math.min(
        cw / WORLD_CONFIG.WORLD_WIDTH_METERS,
        ch / WORLD_CONFIG.WORLD_HEIGHT_METERS
      ) * 0.94;
    applyZoom(fitZoom);
    applyOffset({
      x: WORLD_CONFIG.WORLD_WIDTH_METERS * 0.5,
      y: WORLD_CONFIG.WORLD_HEIGHT_METERS * 0.5,
    });
  };

  useEffect(() => {
    let mounted = true;
    void worldMapProvider.whenReady().then(() => {
      if (mounted) setCanvasTick((t) => t + 1);
    });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    const updateViewport = () => {
      setIsCompactViewport(window.innerWidth < 768 || window.innerHeight < 540);
    };
    updateViewport();
    window.addEventListener('resize', updateViewport);
    return () => window.removeEventListener('resize', updateViewport);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(() => {
      setCanvasTick((t) => t + 1);
    });
    observer.observe(canvas);

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.18 : 0.85;
      const oldZoom = zoomRef.current;
      const newZoom = applyZoom(oldZoom * factor);
      if (newZoom !== oldZoom) {
        const rect = canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const wx = offsetRef.current.x + (sx - rect.width / 2) / oldZoom;
        const wy = offsetRef.current.y + (sy - rect.height / 2) / oldZoom;
        applyOffset({
          x: wx - (sx - rect.width / 2) / newZoom,
          y: wy - (sy - rect.height / 2) / newZoom,
        });
      }
    };
    canvas.addEventListener('wheel', handleWheel, { passive: false });

    const clearPointers = () => {
      activePointersRef.current.clear();
      pinchRef.current = null;
      dragRef.current.active = false;
      wasPinchRef.current = false;
    };
    window.addEventListener('blur', clearPointers);

    let dprMedia: MediaQueryList | null = null;
    const bindDprWatcher = () => {
      if (typeof window.matchMedia !== 'function') return;
      dprMedia = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      const onDprChange = () => {
        setCanvasTick((t) => t + 1);
        dprMedia?.removeEventListener('change', onDprChange);
        bindDprWatcher();
      };
      dprMedia.addEventListener('change', onDprChange, { once: true });
    };
    bindDprWatcher();

    return () => {
      observer.disconnect();
      canvas.removeEventListener('wheel', handleWheel);
      window.removeEventListener('blur', clearPointers);
      canvas.width = 0;
      canvas.height = 0;
      localTerrainPatchRef.current = null;
    };
  }, []);

  useEffect(() => {
    const handlePointerDownOutside = (e: PointerEvent) => {
      const target = e.target as Node | null;
      let dismissed = false;
      if (filterMenuOpen && filterMenuRef.current && target && !filterMenuRef.current.contains(target)) {
        setFilterMenuOpen(false);
        dismissed = true;
      }
      if (legendMenuOpen && legendMenuRef.current && target && !legendMenuRef.current.contains(target)) {
        setLegendMenuOpen(false);
        dismissed = true;
      }
      if (harborsMenuOpen && harborsMenuRef.current && target && !harborsMenuRef.current.contains(target)) {
        setHarborsMenuOpen(false);
        dismissed = true;
      }
      if (dismissed) {
        dismissedMenuRef.current = true;
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (filterMenuOpen || legendMenuOpen || harborsMenuOpen) {
        e.stopPropagation();
        setFilterMenuOpen(false);
        setLegendMenuOpen(false);
        setHarborsMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', handlePointerDownOutside, true);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDownOutside, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [filterMenuOpen, legendMenuOpen, harborsMenuOpen]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.max(1, Math.floor(rect.width * dpr));
    const targetH = Math.max(1, Math.floor(rect.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const w = rect.width;
    const h = rect.height;

    // Deep chart ocean
    ctx.fillStyle = '#062D42';
    ctx.fillRect(0, 0, w, h);

    // Floating-origin world camera: X is relative to offset.x with longitude wraparound
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(zoom, zoom);
    ctx.translate(0, -offset.y);

    const worldW = WORLD_CONFIG.WORLD_WIDTH_METERS;
    const worldH = WORLD_CONFIG.WORLD_HEIGHT_METERS;
    const preview = worldMapProvider.getPreviewCanvas();
    const originRelX = shortestWorldDeltaX(offset.x, 0);

    if (preview) {
      ctx.imageSmoothingEnabled = true;
      for (const tileShift of [-worldW, 0, worldW]) {
        const drawX = originRelX + tileShift;
        if (drawX + worldW < -w / (2 * zoom) - 100 || drawX > w / (2 * zoom) + 100) continue;
        ctx.drawImage(preview, drawX, 0, worldW, worldH);
      }
    }

    // High-resolution procedural terrain layer matching MiniMap coastlines & elevation 1:1
    if (zoom >= 0.00045) {
      const visHalfW = w / (2 * zoom);
      const visHalfH = h / (2 * zoom);
      const targetHalfW = Math.min(worldW * 0.46, visHalfW * 1.45);
      const targetHalfH = Math.min(worldH * 0.46, visHalfH * 1.45);
      const imageReady = worldMapProvider.isImageReady();
      const cached = localTerrainPatchRef.current;

      const needsResample =
        !cached ||
        cached.imageReady !== imageReady ||
        Math.abs(shortestWorldDeltaX(offset.x, cached.centerX)) > cached.halfW * 0.28 ||
        Math.abs(offset.y - cached.centerY) > targetHalfH * 0.28 ||
        zoom / cached.zoom > 1.35 ||
        cached.zoom / zoom > 1.35;

      if (needsResample) {
        const gridW = 180;
        const gridH = 108;
        const patchCanvas = cached?.canvas ?? document.createElement('canvas');
        if (patchCanvas.width !== gridW || patchCanvas.height !== gridH) {
          patchCanvas.width = gridW;
          patchCanvas.height = gridH;
        }
        const pCtx = patchCanvas.getContext('2d');
        if (pCtx) {
          const minY = Math.max(0, offset.y - targetHalfH);
          const maxY = Math.min(worldH, offset.y + targetHalfH);
          const patchW = targetHalfW * 2;
          const patchH = Math.max(100, maxY - minY);
          const imgData = pCtx.createImageData(gridW, gridH);
          const data = imgData.data;
          const gradStepM = Math.max(8, Math.min(900, (patchW / gridW) * 0.65));
          const shadeScale = zoom >= 0.08 ? 52 : zoom >= 0.01 ? 42 : 28;

          for (let py = 0; py < gridH; py++) {
            const wy = Math.min(worldH - 1, Math.max(0, minY + ((py + 0.5) / gridH) * patchH));
            for (let px = 0; px < gridW; px++) {
              const wx = wrapWorldX(offset.x - targetHalfW + ((px + 0.5) / gridW) * patchW);
              const sample = worldMapProvider.getClimateAndBiomeAt(wx, wy);
              const elev = sample.elevationMeters;
              let r = 8;
              let g = 52;
              let b = 80;

              if (sample.isInlandWater) {
                r = 18;
                g = 154;
                b = 122;
              } else if (sample.isWater) {
                if (elev > -18) {
                  const t = Math.max(0, Math.min(1, (elev + 18) / 18));
                  r = Math.round(18 + t * 28);
                  g = Math.round(112 + t * 52);
                  b = Math.round(146 + t * 44);
                } else {
                  const t = Math.max(0, Math.min(1, (elev + 185) / 167));
                  r = Math.round(6 + t * 14);
                  g = Math.round(44 + t * 54);
                  b = Math.round(74 + t * 56);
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

                const grad = worldMapProvider.getTerrainGradientAt(wx, wy, gradStepM);
                const shade = Math.max(
                  -34,
                  Math.min(34, Math.round((-grad.gx * 0.72 - grad.gy * 0.72) * shadeScale))
                );
                r = Math.max(0, Math.min(255, r + shade));
                g = Math.max(0, Math.min(255, g + shade));
                b = Math.max(0, Math.min(255, b + shade));
              }

              const idx = (py * gridW + px) * 4;
              data[idx] = r;
              data[idx + 1] = g;
              data[idx + 2] = b;
              data[idx + 3] = 255;
            }
          }
          pCtx.putImageData(imgData, 0, 0);
          localTerrainPatchRef.current = {
            canvas: patchCanvas,
            centerX: offset.x,
            centerY: offset.y,
            minY,
            maxY,
            halfW: targetHalfW,
            zoom,
            imageReady,
          };
        }
      }

      const activePatch = localTerrainPatchRef.current;
      if (activePatch) {
        const relPatchCenterX = shortestWorldDeltaX(offset.x, activePatch.centerX);
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(
          activePatch.canvas,
          relPatchCenterX - activePatch.halfW,
          activePatch.minY,
          activePatch.halfW * 2,
          Math.max(100, activePatch.maxY - activePatch.minY)
        );
      }
    }

    if (preview) {
      // Subtle chart contrast wash so overlays stay readable
      ctx.fillStyle = 'rgba(4, 16, 26, 0.16)';
      ctx.fillRect(-w / (2 * zoom) - 100, 0, w / zoom + 200, worldH);
    }

    // Adaptive nautical graticule lines
    const gridCandidates = [200, 1000, 10_000, 100_000, 1_000_000, 5_000_000];
    const gridStep =
      gridCandidates.find((s) => s * zoom >= 68) ?? gridCandidates[gridCandidates.length - 1];
    const halfW = w / (2 * zoom) + gridStep;
    const halfH = h / (2 * zoom) + gridStep;
    const minVisWorldX = offset.x - halfW;
    const maxVisWorldX = offset.x + halfW;
    const startGridX = Math.floor(minVisWorldX / gridStep) * gridStep;
    const startGridY = Math.max(0, Math.floor((offset.y - halfH) / gridStep) * gridStep);
    const endGridY = Math.min(worldH, offset.y + halfH);

    ctx.strokeStyle = 'rgba(226, 232, 240, 0.14)';
    ctx.lineWidth = 1 / zoom;
    for (let gx = startGridX; gx <= maxVisWorldX; gx += gridStep) {
      const rx = gx - offset.x;
      ctx.beginPath();
      ctx.moveTo(rx, startGridY);
      ctx.lineTo(rx, endGridY);
      ctx.stroke();
    }
    for (let gy = startGridY; gy <= endGridY; gy += gridStep) {
      ctx.beginPath();
      ctx.moveTo(-halfW, gy);
      ctx.lineTo(halfW, gy);
      ctx.stroke();
    }

    // Polar bounds frame
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
    ctx.lineWidth = 2 / zoom;
    ctx.beginPath();
    ctx.moveTo(-halfW, 0);
    ctx.lineTo(halfW, 0);
    ctx.moveTo(-halfW, worldH);
    ctx.lineTo(halfW, worldH);
    ctx.stroke();

    const openedSet = new Set(openedTreasureIds);
    const discoveredSet = new Set(discoveredIslandIds);

    // Draw detailed regional overlays when zoomed into local/regional scale
    if (zoom >= 0.004) {
      const islandsToDraw: Array<{ island: Island; discovered: boolean }> = [];
      const minSx = Math.floor((offset.x - halfW) / SECTOR_SIZE);
      const maxSx = Math.ceil((offset.x + halfW) / SECTOR_SIZE);
      const minSy = Math.max(0, Math.floor((offset.y - halfH) / SECTOR_SIZE));
      const maxSy = Math.min(
        Math.floor(worldH / SECTOR_SIZE) - 1,
        Math.ceil((offset.y + halfH) / SECTOR_SIZE)
      );

      if ((maxSx - minSx + 1) * (maxSy - minSy + 1) <= 220) {
        for (let sx = minSx; sx <= maxSx; sx++) {
          for (let sy = minSy; sy <= maxSy; sy++) {
            const isl = worldManager.getIslandAtSector(sx, sy);
            if (isl) {
              islandsToDraw.push({ island: isl, discovered: discoveredSet.has(isl.id) });
            }
          }
        }
      }

      if (onlineMode) {
        for (const isl of worldManager.getStarterIslands()) {
          if (!islandsToDraw.some((item) => item.island.id === isl.id)) {
            islandsToDraw.push({ island: isl, discovered: true });
          } else {
            const found = islandsToDraw.find((item) => item.island.id === isl.id);
            if (found) found.discovered = true;
          }
        }
      }
      for (const id of discoveredIslandIds) {
        if (!islandsToDraw.some((item) => item.island.id === id)) {
          const isl = worldManager.getIslandById(id);
          if (isl && Math.abs(shortestWorldDeltaX(offset.x, isl.centerX)) <= halfW + SECTOR_SIZE) {
            islandsToDraw.push({ island: isl, discovered: true });
          }
        }
      }

      for (const { island, discovered } of islandsToDraw) {
        if (!discovered && island.isSecret) continue;
        const rx = shortestWorldDeltaX(offset.x, island.centerX);
        if (Math.abs(rx) > halfW + SECTOR_SIZE || Math.abs(island.centerY - offset.y) > halfH + SECTOR_SIZE) {
          continue;
        }

        const effFaction = getEffectiveIslandFaction(
          island.factionId,
          island.id,
          island.isStarter,
          kingdom
        );
        const onlineOwner = onlineMode ? onlineIslandOwners[island.id] : undefined;
        const factionInfo = onlineOwner
          ? {
              name: onlineOwner.shortName,
              shortName: onlineOwner.shortName,
              color: onlineOwner.color,
              sailColor: onlineOwner.color,
            }
          : getFactionDisplay(effFaction, kingdom);
        const isOwned = Boolean(onlineOwner) || effFaction !== 'NEUTRAL';
        const isAtWar =
          !onlineMode &&
          effFaction !== 'NEUTRAL' &&
          effFaction !== 'PLAYER' &&
          kingdom.atWarWith.includes(effFaction);

        const remainingTreasures = island.treasures.filter((t) => !openedSet.has(t.id)).length;
        const matchesFilter =
          filter === 'ALL' ||
          (filter === 'TREASURES' && discovered && remainingTreasures > 0) ||
          (filter === 'FACTIONS' && isOwned) ||
          (filter === 'TRADERS' && discovered && Boolean(island.traderDock));

        ctx.save();
        if (!matchesFilter) {
          ctx.globalAlpha = 0.28;
        }

        if (discovered) {
          if (isOwned || island.specialZone) {
            const tx = island.fortPos ? shortestWorldDeltaX(offset.x, island.fortPos.x) : rx;
            const ty = island.fortPos ? island.fortPos.y : island.centerY;
            ctx.strokeStyle =
              island.specialZone === 'CITY'
                ? '#38BDF8'
                : island.specialZone === 'ARENA'
                ? '#F97316'
                : island.specialZone === 'SECRET'
                ? '#E879F9'
                : `${factionInfo.color}AA`;
            ctx.lineWidth = (isAtWar ? 2.5 : 1.5) / zoom;
            ctx.beginPath();
            ctx.arc(tx, ty, SECTOR_SIZE * 0.36, 0, Math.PI * 2);
            ctx.stroke();
          }

          if (zoom >= 0.025) {
            for (const lm of island.landmarks) {
              const lx = shortestWorldDeltaX(offset.x, lm.x);
              ctx.fillStyle =
                lm.type === 'CITY_PLAZA' || lm.type === 'FOUNTAIN'
                  ? '#38BDF8'
                  : lm.type === 'TAVERN'
                  ? '#F59E0B'
                  : lm.type === 'ARENA_RING'
                  ? '#F97316'
                  : lm.type === 'CAVE_ENTRANCE'
                  ? '#A855F7'
                  : lm.type === 'SECRET_SHRINE'
                  ? '#E879F9'
                  : '#CBD5E1';
              ctx.beginPath();
              ctx.arc(lx, lm.y, (lm.type === 'CAVE_ENTRANCE' ? 5 : 4) / zoom, 0, Math.PI * 2);
              ctx.fill();
            }
          }

          if (island.fortPos && isOwned) {
            const fx = shortestWorldDeltaX(offset.x, island.fortPos.x);
            ctx.fillStyle = factionInfo.color;
            ctx.strokeStyle = '#FFFFFF';
            ctx.lineWidth = 1.5 / zoom;
            ctx.beginPath();
            ctx.arc(fx, island.fortPos.y, 5.5 / zoom, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }

          if (island.traderDock) {
            const tx = shortestWorldDeltaX(offset.x, island.traderDock.x);
            ctx.fillStyle = '#F59E0B';
            ctx.beginPath();
            ctx.arc(tx, island.traderDock.y, 5.5 / zoom, 0, Math.PI * 2);
            ctx.fill();
            if (filter === 'TRADERS') {
              ctx.strokeStyle = '#FDE047';
              ctx.lineWidth = 2.2 / zoom;
              ctx.beginPath();
              ctx.arc(tx, island.traderDock.y, 11 / zoom, 0, Math.PI * 2);
              ctx.stroke();
            }
          }

          if (filter === 'TREASURES' && remainingTreasures > 0) {
            ctx.strokeStyle = colorblindMode ? '#22D3EE' : '#FBBF24';
            ctx.lineWidth = 2.4 / zoom;
            ctx.beginPath();
            ctx.arc(rx, island.centerY, SECTOR_SIZE * 0.45, 0, Math.PI * 2);
            ctx.stroke();
          }

          if (zoom >= 0.03) {
            ctx.fillStyle = '#F8FAFC';
            ctx.font = `600 ${Math.round(11 / zoom)}px "Plus Jakarta Sans", sans-serif`;
            ctx.textAlign = 'center';
            const warTag = isAtWar ? (isEn ? ' [War]' : ' [Savaş]') : '';
            const cleanTag = isEn ? ' (Clear)' : ' (Temiz)';
            const ownerSuffix = !isOwned ? '' : ` · ${factionInfo.shortName}${warTag}`;
            ctx.fillText(
              `${island.name}${remainingTreasures === 0 ? cleanTag : ` (${remainingTreasures})`}${ownerSuffix}`,
              rx,
              island.centerY - 18 / zoom
            );
          }
        }
        ctx.restore();
      }
    }

    // Discovered Harbors & Iconic World Ports (visible at every zoom level)
    const harbors = worldManager.getDiscoveredHarbors(discoveredIslandIds);
    for (const harbor of harbors) {
      const hx = shortestWorldDeltaX(offset.x, harbor.x);
      if (Math.abs(hx) > halfW + 50 || Math.abs(harbor.y - offset.y) > halfH + 50) continue;
      ctx.fillStyle = harbor.isHighlandOutpost
        ? '#34D399'
        : harbor.isWorldPort
        ? '#38BDF8'
        : '#F59E0B';
      ctx.strokeStyle = '#061017';
      ctx.lineWidth = 2 / zoom;
      ctx.beginPath();
      ctx.arc(hx, harbor.y, (harbor.isWorldPort ? 6.5 : 5) / zoom, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      if (harbor.isWorldPort || zoom >= 0.004) {
        ctx.font = `700 ${Math.round(10.5 / zoom)}px "Plus Jakarta Sans", sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillStyle = '#061017';
        ctx.fillText(harbor.name, hx + 1 / zoom, harbor.y - 10 / zoom + 1 / zoom);
        ctx.fillStyle = harbor.isHighlandOutpost
          ? '#A7F3D0'
          : harbor.isWorldPort
          ? '#BAE6FD'
          : '#FDE68A';
        ctx.fillText(harbor.name, hx, harbor.y - 10 / zoom);
      }
    }

    // Dug craters (when zoomed in enough to distinguish meters)
    if (zoom >= 0.015) {
      ctx.fillStyle = '#7C5430';
      for (const c of dugCraters) {
        const cx = shortestWorldDeltaX(offset.x, c.x);
        if (Math.abs(cx) > halfW || Math.abs(c.y - offset.y) > halfH) continue;
        ctx.beginPath();
        ctx.arc(cx, c.y, Math.max(2.5 / zoom, 3), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Adaptive Distance Rings around active player position (meters directly, no /10 or *10)
    const centerPos = isSailing ? boatPos : playerPos;
    const centerRelX = shortestWorldDeltaX(offset.x, centerPos.x);
    if (showRings) {
      const ringDists =
        zoom >= 0.015
          ? [100, 500, 2000]
          : zoom >= 0.0005
          ? [5000, 25_000, 100_000]
          : [500_000, 2_000_000, 5_000_000];
      ctx.save();
      ctx.setLineDash([7 / zoom, 6 / zoom]);
      ctx.lineWidth = 1.1 / zoom;
      ctx.font = `600 ${Math.round(10 / zoom)}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      for (const distMeters of ringDists) {
        ctx.strokeStyle = 'rgba(125, 211, 252, 0.34)';
        ctx.beginPath();
        ctx.arc(centerRelX, centerPos.y, distMeters, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = 'rgba(186, 230, 253, 0.78)';
        ctx.fillText(formatWorldDist(distMeters), centerRelX, centerPos.y - distMeters - 4 / zoom);
      }
      ctx.restore();
    }

    // Boat marker
    const boatRelX = shortestWorldDeltaX(offset.x, boatPos.x);
    ctx.fillStyle = '#38BDF8';
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2 / zoom;
    ctx.beginPath();
    ctx.arc(boatRelX, boatPos.y, 7 / zoom, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Player marker
    if (!isSailing) {
      const playerRelX = shortestWorldDeltaX(offset.x, playerPos.x);
      ctx.fillStyle = colorblindMode ? '#22D3EE' : '#10B981';
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2 / zoom;
      ctx.beginPath();
      ctx.arc(playerRelX, playerPos.y, 6 / zoom, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Remote Online Players on map
    if (onlineMode && onlinePlayers.length > 0) {
      for (const rp of onlinePlayers) {
        if (!rp.connected) continue;
        const rawRpx = rp.isSailing ? rp.boatX : rp.x;
        const rpx = shortestWorldDeltaX(offset.x, rawRpx);
        const rpy = rp.isSailing ? rp.boatY : rp.y;
        ctx.fillStyle = rp.bannerColor || '#F59E0B';
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 2 / zoom;
        ctx.beginPath();
        ctx.arc(rpx, rpy, 7 / zoom, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.font = `700 ${Math.round(11 / zoom)}px "Outfit", sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillStyle = rp.bannerColor || '#FDE68A';
        ctx.fillText(rp.name, rpx, rpy - 12 / zoom);
      }
    }

    // Custom User Waypoint Pin + shortest wrap-around route line
    if (mapPin) {
      const routeEndRelX = centerRelX + shortestWorldDeltaX(centerPos.x, mapPin.x);
      const pinRelX = shortestWorldDeltaX(offset.x, mapPin.x);
      ctx.save();
      ctx.setLineDash([8 / zoom, 7 / zoom]);
      ctx.strokeStyle = 'rgba(244, 63, 94, 0.78)';
      ctx.lineWidth = 2 / zoom;
      ctx.beginPath();
      ctx.moveTo(centerRelX, centerPos.y);
      ctx.lineTo(routeEndRelX, mapPin.y);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.strokeStyle = 'rgba(244, 63, 94, 0.6)';
      ctx.lineWidth = 2 / zoom;
      ctx.beginPath();
      ctx.arc(pinRelX, mapPin.y, 16 / zoom, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#F43F5E';
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2 / zoom;
      ctx.beginPath();
      ctx.arc(pinRelX, mapPin.y, 8 / zoom, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      const distM = worldDistance(centerPos.x, centerPos.y, mapPin.x, mapPin.y);
      ctx.font = `700 ${Math.round(12 / zoom)}px "Outfit", sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillStyle = '#FFE4E6';
      ctx.fillText(`${mapPin.label} (${formatWorldDist(distM)})`, pinRelX, mapPin.y - 18 / zoom);
      ctx.restore();
    }

    ctx.restore();
  }, [
    worldManager,
    discoveredIslandIds,
    openedTreasureIds,
    dugCraters,
    kingdom,
    playerPos,
    boatPos,
    isSailing,
    mapPin,
    onlineMode,
    onlinePlayers,
    onlineIslandOwners,
    colorblindMode,
    isEn,
    filter,
    showRings,
    zoom,
    offset,
    canvasTick,
  ]);

  const discoveredCount = discoveredIslandIds.length;
  const totalOpened = openedTreasureIds.length;
  const activeCenter = isSailing ? boatPos : playerPos;
  const pinDistM = mapPin
    ? Math.round(worldDistance(activeCenter.x, activeCenter.y, mapPin.x, mapPin.y))
    : null;
  const sortedHarbors = worldManager
    .getDiscoveredHarbors(discoveredIslandIds)
    .slice()
    .sort((a, b) => {
      const aHigh = a.isHighlandOutpost ? 1 : 0;
      const bHigh = b.isHighlandOutpost ? 1 : 0;
      if (aHigh !== bHigh) return bHigh - aHigh;
      return (
        worldDistance(activeCenter.x, activeCenter.y, a.x, a.y) -
        worldDistance(activeCenter.x, activeCenter.y, b.x, b.y)
      );
    });

  const filterOptions: ReadonlyArray<{ id: MapFilter; label: string }> = [
    { id: 'ALL', label: isEn ? 'All' : 'Tümü' },
    { id: 'TREASURES', label: isEn ? 'Treasures' : 'Hazine' },
    { id: 'FACTIONS', label: isEn ? 'Nations' : 'Devletler' },
    { id: 'TRADERS', label: isEn ? 'Traders' : 'Tüccar' },
  ];
  const isMobileView = useMobileLayout || isCompactViewport;
  const activeFilterLabel = filterOptions.find((f) => f.id === filter)?.label ?? filterOptions[0].label;
  const connectedOnlinePlayers = onlineMode ? onlinePlayers.filter((p) => p.connected) : [];

  useEffect(() => {
    const onEscClose = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !filterMenuOpen && !legendMenuOpen && !harborsMenuOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', onEscClose);
    return () => window.removeEventListener('keydown', onEscClose);
  }, [filterMenuOpen, legendMenuOpen, harborsMenuOpen, onClose]);

  return (
    <div
      className="fixed inset-0 z-50 bg-[#061017] flex flex-col overflow-hidden overscroll-none select-none pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
      role="dialog"
      aria-modal="true"
      aria-label={isEn ? 'Open World Map' : 'Açık Dünya Haritası'}
    >
      <div className="w-full h-full bg-[#061017] flex flex-col overflow-hidden">
        {/* Header - single row obsidian bar */}
        <div
          className={`relative z-30 border-b border-white/[0.08] flex flex-nowrap items-center justify-between gap-2 shrink-0 bg-[#061017]/96 backdrop-blur-md ${
            isMobileView ? 'px-3 h-13' : 'px-5 h-14'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Compass className="w-5 h-5 text-sky-300 shrink-0" />
            <h2
              className={`font-display font-bold text-slate-50 truncate ${
                isMobileView ? 'text-sm' : 'text-lg'
              }`}
            >
              {isEn ? 'World Map' : 'Dünya Haritası'}
            </h2>
            {!isMobileView && (
              <span className="hidden lg:inline text-xs text-slate-400 font-mono-num whitespace-nowrap border-l border-white/[0.08] pl-3">
                {discoveredCount} {isEn ? 'Islands' : 'Ada'} · {totalOpened}{' '}
                {isEn ? 'Treasures' : 'Hazine'} · {kingdom.conqueredIslandIds.length}{' '}
                {isEn ? 'Conquered' : 'Fetih'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <div ref={harborsMenuRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setHarborsMenuOpen((o) => !o);
                  setFilterMenuOpen(false);
                  setLegendMenuOpen(false);
                }}
                aria-expanded={harborsMenuOpen}
                aria-haspopup="dialog"
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                  harborsMenuOpen
                    ? 'bg-amber-400 text-slate-950 border-amber-300'
                    : 'bg-[#0A1720] border-white/[0.1] text-amber-200 hover:bg-[#0F212C]'
                }`}
              >
                <Anchor className="w-3.5 h-3.5 shrink-0" />
                <span>{isEn ? 'Harbors' : 'Limanlar'}</span>
                <span className="font-mono-num text-[11px] opacity-80">{sortedHarbors.length}</span>
              </button>

              {harborsMenuOpen && (
                <div
                  onPointerDown={(e) => e.stopPropagation()}
                  className="absolute right-0 top-full mt-2 w-80 max-w-[calc(100vw-1.5rem)] max-h-[60vh] overflow-y-auto overscroll-contain rounded-xl bg-[#0A1720]/96 backdrop-blur-xl border border-white/12 shadow-[0_20px_50px_rgba(0,0,0,0.8)] p-3 z-50"
                >
                  <div className="flex items-center justify-between pb-2 mb-2 border-b border-white/[0.08]">
                    <div>
                      <p className="text-xs font-display font-bold text-slate-50">
                        {isEn ? 'Coastal Harbors · Fast Travel' : 'Kıyı Limanları · Hızlı Seyahat'}
                      </p>
                      <p className="text-[10px] text-slate-400">
                        {isEn ? 'Jump across 40,000 km coasts' : '40.000 km kıyılar arası anında geçiş'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setHarborsMenuOpen(false)}
                      className="w-7 h-7 rounded-md hover:bg-white/10 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    {sortedHarbors.map((harbor) => {
                      const d = worldDistance(activeCenter.x, activeCenter.y, harbor.x, harbor.y);
                      return (
                        <div
                          key={harbor.id}
                          className="p-2 rounded-lg bg-[#08131B] border border-white/[0.08] flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`w-2 h-2 rounded-full shrink-0 ${
                                  harbor.isHighlandOutpost
                                    ? 'bg-emerald-400'
                                    : harbor.isWorldPort
                                    ? 'bg-sky-400'
                                    : 'bg-amber-400'
                                }`}
                              />
                              <span className="text-xs font-semibold text-slate-100 truncate">
                                {harbor.name}
                              </span>
                            </div>
                            <span className="text-[10px] font-mono-num text-slate-400 pl-3.5">
                              {formatWorldDist(d)} ·{' '}
                              {harbor.isHighlandOutpost
                                ? isEn
                                  ? `Mountain Pier (${harbor.elevationMeters ?? 1400} m)`
                                  : `Dağ Zirvesi İskelesi (${harbor.elevationMeters ?? 1400} m)`
                                : harbor.isWorldPort
                                ? isEn
                                  ? 'World Port'
                                  : 'Dünya Limanı'
                                : isEn
                                ? 'Dock'
                                : 'İskele'}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                applyOffset({ x: harbor.x, y: harbor.y });
                                applyZoom(Math.max(zoomRef.current, 0.08));
                                setHarborsMenuOpen(false);
                              }}
                              title={isEn ? 'Locate' : 'Göster'}
                              className="px-2 py-1 rounded bg-white/[0.06] hover:bg-white/[0.14] text-slate-200 text-[11px] font-semibold cursor-pointer"
                            >
                              {isEn ? 'View' : 'Bak'}
                            </button>
                            {onFastTravel && (
                              <button
                                type="button"
                                onClick={() => {
                                  setHarborsMenuOpen(false);
                                  onFastTravel(harbor);
                                }}
                                className="px-2 py-1 rounded bg-amber-400 hover:bg-amber-300 text-slate-950 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                              >
                                <Navigation className="w-3 h-3" />
                                <span>{isEn ? 'Go' : 'Git'}</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {!isMobileView ? (
              /* Desktop & Tablet Inline Filter Tabs & Rings Toggle */
              <div className="flex items-center gap-2">
                <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[#0A1720] border border-white/[0.08]">
                  {filterOptions.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setFilter(f.id)}
                      className={`px-2.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                        filter === f.id
                          ? 'bg-amber-400 text-slate-950'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setShowRings((r) => !r)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                    showRings
                      ? 'bg-sky-400/15 border-sky-400/40 text-sky-200'
                      : 'bg-[#0A1720] border-white/[0.08] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {isEn ? 'Rings' : 'Mesafe'}
                </button>
              </div>
            ) : (
              /* Mobile Collapsible Filter Dropdown */
              <div ref={filterMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setFilterMenuOpen((o) => !o);
                    setLegendMenuOpen(false);
                    setHarborsMenuOpen(false);
                  }}
                  aria-expanded={filterMenuOpen}
                  aria-haspopup="menu"
                  className={`min-h-[40px] px-3 rounded-lg border flex items-center gap-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    filter !== 'ALL' || filterMenuOpen
                      ? 'bg-amber-400/15 border-amber-400/45 text-amber-200'
                      : 'bg-[#0A1720] border-white/[0.1] text-slate-100 hover:bg-[#0F212C]'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                  <span>{filter === 'ALL' ? (isEn ? 'Filters' : 'Filtreler') : activeFilterLabel}</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 shrink-0 transition-transform ${
                      filterMenuOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {filterMenuOpen && (
                  <div
                    role="menu"
                    onPointerDown={(e) => e.stopPropagation()}
                    className="absolute right-0 top-full mt-2 w-64 max-w-[calc(100vw-1.5rem)] rounded-xl bg-[#0A1720]/96 backdrop-blur-xl border border-white/12 shadow-[0_18px_48px_rgba(0,0,0,0.75)] p-3 z-50"
                  >
                    <div className="flex items-center justify-between pb-2 mb-2.5 border-b border-white/[0.08] text-[11px] text-slate-300 font-mono-num">
                      <span>
                        {discoveredCount} {isEn ? 'Regions' : 'Bölge'}
                      </span>
                      <span>
                        {totalOpened} {isEn ? 'Treasures' : 'Hazine'}
                      </span>
                      <span>
                        {kingdom.conqueredIslandIds.length} {isEn ? 'Conquered' : 'Fetih'}
                      </span>
                    </div>

                    <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold mb-1.5 px-0.5">
                      {isEn ? 'Map Filter' : 'Harita Filtresi'}
                    </p>
                    <div className="grid grid-cols-2 gap-1.5 mb-2.5">
                      {filterOptions.map((f) => {
                        const active = filter === f.id;
                        return (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() => {
                              setFilter(f.id);
                              setFilterMenuOpen(false);
                            }}
                            className={`h-9 px-2.5 rounded-lg text-xs font-semibold flex items-center justify-between border transition-colors cursor-pointer whitespace-nowrap ${
                              active
                                ? 'bg-amber-400 border-amber-300 text-slate-950'
                                : 'bg-[#08131B] border-white/[0.08] text-slate-200 hover:bg-white/[0.06]'
                            }`}
                          >
                            <span>{f.label}</span>
                            {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      onClick={() => setShowRings((r) => !r)}
                      className={`w-full h-9 px-3 rounded-lg text-xs font-semibold flex items-center justify-between border transition-colors cursor-pointer ${
                        showRings
                          ? 'bg-sky-400/15 border-sky-400/40 text-sky-200'
                          : 'bg-[#08131B] border-white/[0.08] text-slate-300 hover:bg-white/[0.06]'
                      }`}
                    >
                      <span>{isEn ? 'Distance Rings' : 'Mesafe Halkaları'}</span>
                      <span
                        className={`text-[10px] font-bold font-mono-num ${
                          showRings ? 'text-sky-300' : 'text-slate-500'
                        }`}
                      >
                        {showRings ? (isEn ? 'ON' : 'AÇIK') : isEn ? 'OFF' : 'KAPALI'}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label={isEn ? 'Close Map' : 'Haritayı Kapat'}
              className="w-10 h-10 rounded-lg hover:bg-white/[0.08] text-slate-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Interactive Map Canvas */}
        <div className="relative flex-1 min-h-0 bg-[#083A52]">
          <canvas
            ref={canvasRef}
            onPointerDown={(e) => {
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                // Ignore if pointer capture is unavailable
              }
              activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

              if (activePointersRef.current.size >= 2) {
                const pts = Array.from(activePointersRef.current.values());
                const p1 = pts[0];
                const p2 = pts[1];
                pinchRef.current = {
                  lastDist: Math.max(8, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
                  lastMidX: (p1.x + p2.x) / 2,
                  lastMidY: (p1.y + p2.y) / 2,
                };
                wasPinchRef.current = true;
                dragRef.current.moved = true;
                dragRef.current.active = false;
              } else {
                wasPinchRef.current = false;
                pinchRef.current = null;
                const dismissedMenu = dismissedMenuRef.current;
                dismissedMenuRef.current = false;
                dragRef.current = {
                  active: true,
                  startX: e.clientX,
                  startY: e.clientY,
                  lastX: e.clientX,
                  lastY: e.clientY,
                  moved: dismissedMenu,
                };
              }
            }}
            onPointerMove={(e) => {
              if (!activePointersRef.current.has(e.pointerId)) return;
              activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

              if (activePointersRef.current.size >= 2) {
                const pts = Array.from(activePointersRef.current.values());
                const p1 = pts[0];
                const p2 = pts[1];
                const newDist = Math.max(8, Math.hypot(p2.x - p1.x, p2.y - p1.y));
                const newMidX = (p1.x + p2.x) / 2;
                const newMidY = (p1.y + p2.y) / 2;

                if (!pinchRef.current) {
                  pinchRef.current = { lastDist: newDist, lastMidX: newMidX, lastMidY: newMidY };
                  return;
                }

                const scaleFactor = newDist / Math.max(8, pinchRef.current.lastDist);
                const oldZoom = zoomRef.current;
                const newZoom = applyZoom(oldZoom * scaleFactor);

                if (canvasRef.current) {
                  const rect = canvasRef.current.getBoundingClientRect();
                  const sx0 = pinchRef.current.lastMidX - rect.left;
                  const sy0 = pinchRef.current.lastMidY - rect.top;
                  const sx1 = newMidX - rect.left;
                  const sy1 = newMidY - rect.top;
                  const wx = offsetRef.current.x + (sx0 - rect.width / 2) / oldZoom;
                  const wy = offsetRef.current.y + (sy0 - rect.height / 2) / oldZoom;
                  applyOffset({
                    x: wx - (sx1 - rect.width / 2) / newZoom,
                    y: wy - (sy1 - rect.height / 2) / newZoom,
                  });
                }

                pinchRef.current = { lastDist: newDist, lastMidX: newMidX, lastMidY: newMidY };
                wasPinchRef.current = true;
                dragRef.current.moved = true;
                return;
              }

              if (!dragRef.current.active) return;
              if (
                Math.hypot(e.clientX - dragRef.current.startX, e.clientY - dragRef.current.startY) >
                12
              ) {
                dragRef.current.moved = true;
              }
              const curZoom = zoomRef.current;
              const dx = (e.clientX - dragRef.current.lastX) / curZoom;
              const dy = (e.clientY - dragRef.current.lastY) / curZoom;
              dragRef.current.lastX = e.clientX;
              dragRef.current.lastY = e.clientY;
              applyOffset({
                x: offsetRef.current.x - dx,
                y: offsetRef.current.y - dy,
              });
            }}
            onPointerUp={(e) => {
              activePointersRef.current.delete(e.pointerId);

              if (activePointersRef.current.size >= 2) {
                const pts = Array.from(activePointersRef.current.values());
                pinchRef.current = {
                  lastDist: Math.max(8, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)),
                  lastMidX: (pts[0].x + pts[1].x) / 2,
                  lastMidY: (pts[0].y + pts[1].y) / 2,
                };
                return;
              }

              pinchRef.current = null;
              if (activePointersRef.current.size === 1) {
                const rem = Array.from(activePointersRef.current.values())[0];
                dragRef.current = {
                  active: true,
                  startX: rem.x,
                  startY: rem.y,
                  lastX: rem.x,
                  lastY: rem.y,
                  moved: true,
                };
                return;
              }

              const wasClick =
                dragRef.current.active && !dragRef.current.moved && !wasPinchRef.current;
              dragRef.current.active = false;
              wasPinchRef.current = false;

              if (wasClick && onSetMapPin && canvasRef.current) {
                const rect = canvasRef.current.getBoundingClientRect();
                const sx = e.clientX - rect.left;
                const sy = e.clientY - rect.top;
                const curZoom = zoomRef.current;
                const wx = wrapWorldX(offsetRef.current.x + (sx - rect.width / 2) / curZoom);
                const wy = clampWorldY(offsetRef.current.y + (sy - rect.height / 2) / curZoom);

                // Clicking existing pin toggles/removes it
                if (
                  mapPin &&
                  worldDistance(wx, wy, mapPin.x, mapPin.y) <= Math.max(150, 26 / curZoom)
                ) {
                  onSetMapPin(null);
                  return;
                }

                // Auto-label with nearby world harbor or discovered region name if close
                let label = isEn ? 'Waypoint' : 'İşaret';
                const nearHarbor = sortedHarbors.find(
                  (hb) => worldDistance(wx, wy, hb.x, hb.y) <= Math.max(400, 32 / curZoom)
                );
                if (nearHarbor) {
                  label = nearHarbor.name;
                } else {
                  const discoveredSet = new Set(discoveredIslandIds);
                  const candidateIslands = [
                    ...worldManager.getVisibleIslands(wx, wy, 1),
                    ...(onlineMode ? worldManager.getStarterIslands() : []),
                  ];
                  const nearIsl = candidateIslands.find(
                    (isl) =>
                      (discoveredSet.has(isl.id) || (onlineMode && isl.isStarter)) &&
                      worldDistance(wx, wy, isl.centerX, isl.centerY) <= isl.maxRadius + 180
                  );
                  if (nearIsl) {
                    label = nearIsl.name;
                  }
                }
                onSetMapPin({ x: Math.round(wx), y: Math.round(wy), label });
              }
            }}
            onPointerCancel={(e) => {
              activePointersRef.current.delete(e.pointerId);
              if (activePointersRef.current.size < 2) {
                pinchRef.current = null;
              }
              if (activePointersRef.current.size === 1) {
                const rem = Array.from(activePointersRef.current.values())[0];
                dragRef.current = {
                  active: true,
                  startX: rem.x,
                  startY: rem.y,
                  lastX: rem.x,
                  lastY: rem.y,
                  moved: true,
                };
              } else if (activePointersRef.current.size === 0) {
                dragRef.current.active = false;
                wasPinchRef.current = false;
              }
            }}
            onLostPointerCapture={(e) => {
              activePointersRef.current.delete(e.pointerId);
              if (activePointersRef.current.size === 0) {
                pinchRef.current = null;
                dragRef.current.active = false;
                wasPinchRef.current = false;
              }
            }}
            className="w-full h-full cursor-crosshair active:cursor-grabbing touch-none"
          />

          {/* Active Waypoint Quick Bar / Placement Hint */}
          {mapPin ? (
            <div className="absolute top-3 left-3 max-w-[calc(100%-1.5rem)] flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#061017]/90 backdrop-blur-md border border-rose-400/45 shadow-lg text-xs">
              <span className="w-2 h-2 rounded-full bg-rose-500 shrink-0" />
              <button
                type="button"
                onClick={() => applyOffset({ x: mapPin.x, y: mapPin.y })}
                className="font-semibold text-rose-100 hover:text-white truncate max-w-[170px] cursor-pointer text-left"
                title={isEn ? 'Center on Waypoint' : 'İşarete Odaklan'}
              >
                {mapPin.label}
                {pinDistM !== null && (
                  <span className="ml-1.5 font-mono-num text-rose-300">
                    ({pinDistM >= 1000 ? `${(pinDistM / 1000).toFixed(1)}km` : `${pinDistM}m`})
                  </span>
                )}
              </button>
              {onSetMapPin && (
                <button
                  type="button"
                  onClick={() => onSetMapPin(null)}
                  className="ml-1 p-1 rounded-md bg-rose-500/15 hover:bg-rose-500/30 text-rose-200 cursor-pointer"
                  title={isEn ? 'Remove Waypoint' : 'İşareti Kaldır'}
                  aria-label={isEn ? 'Remove Waypoint' : 'İşareti Kaldır'}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          ) : (
            <div className="pointer-events-none absolute top-3 left-3 max-w-[calc(100%-1.5rem)] flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#061017]/84 backdrop-blur-md border border-white/10 shadow-md text-[11px] text-slate-300">
              <MapPin className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              <span className="truncate">
                {isEn
                  ? 'Tap to mark · Pinch to zoom'
                  : 'Dokun: işaretle · İki parmak: yakınlaştır'}
              </span>
            </div>
          )}

          {/* Mobile Collapsible Legend & Players Drawer */}
          {isMobileView && (
            <div ref={legendMenuRef} className="absolute bottom-3 left-3 z-30">
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => {
                  setLegendMenuOpen((o) => !o);
                  setFilterMenuOpen(false);
                }}
                aria-expanded={legendMenuOpen}
                aria-haspopup="dialog"
                className={`min-h-[42px] px-3.5 py-2 rounded-lg border shadow-lg flex items-center gap-2 text-xs font-semibold transition-colors active:scale-95 cursor-pointer whitespace-nowrap backdrop-blur-md ${
                  legendMenuOpen
                    ? 'bg-sky-500/20 border-sky-400/50 text-sky-100'
                    : 'bg-[#061017]/90 border-white/12 text-slate-100 hover:bg-[#0F212C]'
                }`}
              >
                <Layers className="w-4 h-4 text-sky-300 shrink-0" />
                <span>{isEn ? 'Legend' : 'Belirteçler'}</span>
                {onlineMode && connectedOnlinePlayers.length > 0 && (
                  <span className="text-emerald-300 text-[11px] font-mono-num font-bold">
                    {connectedOnlinePlayers.length}
                  </span>
                )}
                <ChevronUp
                  className={`w-3.5 h-3.5 shrink-0 transition-transform ${
                    legendMenuOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {legendMenuOpen && (
                <div
                  onPointerDown={(e) => e.stopPropagation()}
                  className="absolute bottom-full left-0 mb-2 w-[min(19.5rem,calc(100vw-1.5rem))] max-h-[52vh] overflow-y-auto overscroll-contain rounded-xl bg-[#0A1720]/96 backdrop-blur-xl border border-white/12 shadow-[0_20px_50px_rgba(0,0,0,0.78)] p-3.5 text-xs text-slate-200 z-50"
                >
                  <div className="flex items-center justify-between pb-2 mb-2.5 border-b border-white/[0.08]">
                    <span className="font-display font-bold text-slate-50">
                      {isEn ? 'Markers & Players' : 'Belirteçler & Oyuncular'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setLegendMenuOpen(false)}
                      aria-label={isEn ? 'Close Legend' : 'Belirteçleri Kapat'}
                      className="w-7 h-7 rounded-md hover:bg-white/10 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-x-3 gap-y-2 mb-3">
                    <span className="flex items-center gap-2">
                      <span
                        className={`w-2.5 h-2.5 rounded-full inline-block shrink-0 ${
                          colorblindMode ? 'bg-cyan-400' : 'bg-emerald-400'
                        }`}
                      />
                      {isEn ? 'Player' : 'Oyuncu'}
                    </span>
                    <span className="flex items-center gap-2">
                      <Ship className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                      {isEn ? 'Ship' : 'Tekne'}
                    </span>
                    <span className="flex items-center gap-2">
                      <Store className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      {isEn ? 'Trader' : 'Tüccar'}
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full inline-block bg-sky-400 shrink-0" />
                      {isEn ? 'City' : 'Kent'}
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full inline-block bg-orange-500 shrink-0" />
                      {isEn ? 'Arena' : 'Arena'}
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full inline-block bg-purple-400 shrink-0" />
                      {isEn ? 'Cave / Secret' : 'Mağara / Gizli'}
                    </span>
                    {kingdom.founded && (
                      <span className="col-span-2 flex items-center gap-2">
                        <Flag className="w-3.5 h-3.5 shrink-0" style={{ color: kingdom.bannerColor }} />
                        <span className="truncate">{kingdom.name}</span>
                      </span>
                    )}
                  </div>

                  {!onlineMode && (
                    <div className="pt-2.5 border-t border-white/[0.08] mb-2.5">
                      <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold mb-1.5">
                        {isEn ? 'Nations' : 'Devletler'}
                      </p>
                      <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                        {ENEMY_FACTION_LIST.map((f) => {
                          const atWar = kingdom.atWarWith.includes(f.id);
                          return (
                            <span key={f.id} className="flex items-center gap-1.5 min-w-0">
                              <span
                                className="w-2.5 h-2.5 rounded-full inline-block shrink-0"
                                style={{ backgroundColor: f.color }}
                              />
                              <span className="truncate">{f.shortName}</span>
                              {atWar && (
                                <span className="text-[9px] font-bold text-rose-300 shrink-0">
                                  {isEn ? 'War' : 'Savaş'}
                                </span>
                              )}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {onlineMode && (
                    <div className="pt-2.5 border-t border-white/[0.08] mb-2.5">
                      <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold mb-1.5">
                        {isEn ? 'Online Players' : 'Çevrimiçi Oyuncular'}
                      </p>
                      {connectedOnlinePlayers.length > 0 ? (
                        <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                          {connectedOnlinePlayers.map((p) => (
                            <span key={p.id} className="flex items-center gap-1.5 min-w-0">
                              <span
                                className="w-2.5 h-2.5 rounded-full inline-block shrink-0"
                                style={{ backgroundColor: p.bannerColor }}
                              />
                              <span className="truncate">{p.name}</span>
                            </span>
                          ))}
                        </div>
                      ) : (
                        <p className="text-[11px] text-slate-400">
                          {isEn ? 'No other players connected' : 'Bağlı başka oyuncu yok'}
                        </p>
                      )}
                    </div>
                  )}

                  <p className="pt-2 border-t border-white/[0.08] text-[11px] text-slate-400 leading-relaxed">
                    {isEn
                      ? 'Tap to place/remove waypoint · Drag to pan · Pinch to zoom.'
                      : 'Dokunarak işaret koyabilir, sürükleyerek gezebilir ve iki parmakla yakınlaştırabilirsiniz.'}
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Zoom & Center Controls */}
          <div
            className={`absolute z-20 flex flex-col gap-1.5 ${
              isMobileView ? 'bottom-3 right-3' : 'bottom-4 right-4'
            }`}
          >
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => applyZoom(zoomRef.current * 1.45)}
              aria-label={isEn ? 'Zoom In' : 'Yakınlaştır'}
              className="w-11 h-11 rounded-lg bg-[#061017]/90 backdrop-blur-md border border-white/12 text-slate-100 hover:bg-[#0F212C] active:scale-95 transition-colors flex items-center justify-center shadow-lg cursor-pointer"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => applyZoom(zoomRef.current * 0.68)}
              aria-label={isEn ? 'Zoom Out' : 'Uzaklaştır'}
              className="w-11 h-11 rounded-lg bg-[#061017]/90 backdrop-blur-md border border-white/12 text-slate-100 hover:bg-[#0F212C] active:scale-95 transition-colors flex items-center justify-center shadow-lg cursor-pointer"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={handleFitGlobe}
              aria-label={isEn ? 'Fit Whole World' : 'Tüm Dünya'}
              title={isEn ? 'Fit Whole World' : 'Tüm Dünya'}
              className="w-11 h-11 rounded-lg bg-[#061017]/90 backdrop-blur-md border border-white/12 text-sky-200 hover:bg-[#0F212C] active:scale-95 transition-colors flex items-center justify-center shadow-lg cursor-pointer"
            >
              <Globe className="w-4 h-4" />
            </button>
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => {
                applyOffset({ x: activeCenter.x, y: activeCenter.y });
                applyZoom(Math.max(zoomRef.current, 0.12));
              }}
              aria-label={isEn ? 'Center on Player' : 'Konumuma Odaklan'}
              title={isEn ? 'Center on Player' : 'Konumuma Odaklan'}
              className="w-11 h-11 rounded-lg bg-amber-400 text-slate-950 hover:bg-amber-300 active:scale-95 transition-colors flex items-center justify-center shadow-lg cursor-pointer"
            >
              <MapPin className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Desktop Legend Footer */}
        {!isMobileView && (
          <div className="flex px-5 py-2.5 border-t border-white/[0.08] bg-[#061017] items-center justify-between gap-x-4 gap-y-1.5 text-xs text-slate-400 shrink-0">
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
              <span className="flex items-center gap-1.5 text-slate-200">
                <span
                  className={`w-2.5 h-2.5 rounded-full inline-block ${
                    colorblindMode ? 'bg-cyan-400' : 'bg-emerald-400'
                  }`}
                />
                {isEn ? 'Player' : 'Oyuncu'}
              </span>
              <span className="flex items-center gap-1.5 text-slate-200">
                <Ship className="w-3.5 h-3.5 text-sky-400" />
                {isEn ? 'Ship' : 'Tekne'}
              </span>
              <span className="flex items-center gap-1.5 text-slate-200">
                <Store className="w-3.5 h-3.5 text-amber-400" />
                {isEn ? 'Trader' : 'Tüccar'}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full inline-block bg-sky-400" />
                {isEn ? 'City' : 'Kent'}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full inline-block bg-orange-500" />
                {isEn ? 'Arena' : 'Arena'}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full inline-block bg-purple-400" />
                {isEn ? 'Cave / Secret' : 'Mağara / Gizli'}
              </span>
              {kingdom.founded && (
                <span className="flex items-center gap-1.5 text-slate-200">
                  <Flag className="w-3.5 h-3.5" style={{ color: kingdom.bannerColor }} />
                  {kingdom.name}
                </span>
              )}
              {!onlineMode &&
                ENEMY_FACTION_LIST.map((f) => (
                  <span key={f.id} className="flex items-center gap-1.5">
                    <span
                      className="w-2.5 h-2.5 rounded-full inline-block"
                      style={{ backgroundColor: f.color }}
                    />
                    {f.shortName}
                  </span>
                ))}
              {onlineMode &&
                connectedOnlinePlayers.map((p) => (
                  <span key={p.id} className="flex items-center gap-1.5">
                    <span
                      className="w-2.5 h-2.5 rounded-full inline-block"
                      style={{ backgroundColor: p.bannerColor }}
                    />
                    {p.name}
                  </span>
                ))}
            </div>
            <span className="text-slate-500 whitespace-nowrap">
              {isEn
                ? 'Click to place/remove waypoint · Drag to pan'
                : 'Tıklayarak konum işareti koyabilir · Sürükleyerek gezebilirsiniz'}
            </span>
          </div>
        )}
      </div>
    </div>
  );
};

