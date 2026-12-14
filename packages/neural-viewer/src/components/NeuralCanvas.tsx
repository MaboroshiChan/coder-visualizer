import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DORMANT_GRAY } from '../data/mockTopology';
import {
  bezierToSvgPath,
  makeAxonBezier,
  sampleCubicBezier,
  sampleCubicBezierTangent,
  sliceCubicBezier,
  type CubicBezier,
  type DischargeSnapshot,
} from '../engine/discharge';
import { buildModuleHull } from '../engine/hulls';
import { createPhysicsState, stepPhysics, type PhysicsNode, type SpringLink } from '../engine/physics';
import type { ActionHop, NeuralAction, Point2D, ScaleMode, TopologyEdge, TopologyModule, TopologyNode } from '../types/neural';

const GLOBAL_ORIGIN_X = 210;

const WAVE_TIME_SCALE = 1.85;
const TAIL_RAW_MS = 460;
const PAUSE_MS = 2300;
const INITIAL_WAIT_MS = 900;

interface HopBezierEntry {
  hop: ActionHop;
  bezier: CubicBezier;
}

interface SustainedNeuroWaveProps {
  actionId: string;
  isActive: boolean;
  speed: number;
  hopBeziers: HopBezierEntry[];
  pulseAuraColor: string;
  pulseBodyColor: string;
  pulseCoreColor: string;
  haloGradId: string;
  coreGradId: string;
}

/**
 * Emits a single, long, low-frequency neurotransmitter wave from ROOT to terminal leaves,
 * cloning seamlessly at branching nodes.
 */
const SustainedNeuroWave: React.FC<SustainedNeuroWaveProps> = ({
  actionId,
  isActive,
  speed,
  hopBeziers,
  pulseAuraColor,
  pulseBodyColor,
  pulseCoreColor,
  haloGradId,
  coreGradId,
}) => {
  const [rawHead, setRawHead] = useState<number>(-1);

  const maxEndRaw = useMemo(
    () => hopBeziers.reduce((acc, item) => Math.max(acc, item.hop.startMs + item.hop.durationMs), 0),
    [hopBeziers],
  );

  useEffect(() => {
    if (!isActive || maxEndRaw <= 0) {
      setRawHead(-1);
      return;
    }

    const sweepMs = (maxEndRaw + TAIL_RAW_MS) * WAVE_TIME_SCALE;
    const cycleMs = sweepMs + PAUSE_MS;
    let rafId = 0;
    let startTime: number | null = null;
    let wasResting = true;

    const tick = (now: number) => {
      if (startTime === null) startTime = now;
      const elapsed = (now - startTime) * speed - INITIAL_WAIT_MS;
      if (elapsed < 0) {
        if (!wasResting) {
          wasResting = true;
          setRawHead(-1);
        }
      } else {
        const inCycle = elapsed % cycleMs;
        if (inCycle <= sweepMs) {
          wasResting = false;
          setRawHead(inCycle / WAVE_TIME_SCALE);
        } else if (!wasResting) {
          wasResting = true;
          setRawHead(-1);
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [actionId, isActive, maxEndRaw, speed]);

  if (!isActive || rawHead < 0) return null;

  const rawTail = rawHead - TAIL_RAW_MS;
  const rawMidTail = rawHead - TAIL_RAW_MS * 0.55;
  const rawFrontTail = rawHead - TAIL_RAW_MS * 0.2;

  return (
    <g id="sustained-neuro-wave">
      {hopBeziers.map(({ hop, bezier }) => {
        const hopEnd = hop.startMs + hop.durationMs;
        if (rawHead <= hop.startMs || rawTail >= hopEnd) return null;

        const pHead = Math.max(0, Math.min(1, (rawHead - hop.startMs) / hop.durationMs));
        const pTail = Math.max(0, Math.min(1, (rawTail - hop.startMs) / hop.durationMs));
        if (pHead <= pTail + 0.002) return null;

        const pMid = Math.max(pTail, Math.min(pHead, (rawMidTail - hop.startMs) / hop.durationMs));
        const pFront = Math.max(pMid, Math.min(pHead, (rawFrontTail - hop.startMs) / hop.durationMs));

        const fullWakeD = bezierToSvgPath(sliceCubicBezier(bezier, pTail, pHead));
        const midCoreD = pHead > pMid + 0.002 ? bezierToSvgPath(sliceCubicBezier(bezier, pMid, pHead)) : null;
        const frontCoreD = pHead > pFront + 0.002 ? bezierToSvgPath(sliceCubicBezier(bezier, pFront, pHead)) : null;

        const showHeadCapsule = rawHead >= hop.startMs && rawHead < hopEnd;
        let headPt: Point2D | null = null;
        let headAngleDeg = 0;
        if (showHeadCapsule) {
          headPt = sampleCubicBezier(bezier, pHead);
          const tangent = sampleCubicBezierTangent(bezier, pHead);
          headAngleDeg = (Math.atan2(tangent.y, tangent.x) * 180) / Math.PI;
        }

        return (
          <g key={`wave-${hop.id}`}>
            {/* Long luminous outer aura */}
            <path
              d={fullWakeD}
              fill="none"
              stroke={pulseAuraColor}
              strokeWidth={7.5}
              strokeLinecap="round"
              opacity={0.3}
              filter="url(#soft-aura)"
            />
            {/* Long warm amber/crimson wake */}
            <path
              d={fullWakeD}
              fill="none"
              stroke={pulseBodyColor}
              strokeWidth={3.0}
              strokeLinecap="round"
              opacity={0.82}
              filter="url(#discharge-bloom)"
            />
            {/* Brighter mid-front core */}
            {midCoreD && (
              <path
                d={midCoreD}
                fill="none"
                stroke={pulseCoreColor}
                strokeWidth={2.0}
                strokeLinecap="round"
                opacity={0.92}
              />
            )}
            {/* Hot leading filament */}
            {frontCoreD && (
              <path
                d={frontCoreD}
                fill="none"
                stroke="#ffffff"
                strokeWidth={1.3}
                strokeLinecap="round"
                opacity={0.96}
              />
            )}
            {/* Crisp tangent-aligned action-potential head */}
            {headPt && (
              <g transform={`translate(${headPt.x.toFixed(2)}, ${headPt.y.toFixed(2)}) rotate(${headAngleDeg.toFixed(2)})`}>
                <ellipse cx={0} cy={0} rx={11} ry={4.6} fill={`url(#${haloGradId})`} />
                <ellipse cx={0} cy={0} rx={5.5} ry={2.05} fill={`url(#${coreGradId})`} />
                <ellipse cx={0.6} cy={0} rx={2.2} ry={0.95} fill="#ffffff" opacity={0.98} />
              </g>
            )}
          </g>
        );
      })}
    </g>
  );
};

interface NeuralCanvasProps {
  scale: ScaleMode;
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  modules?: TopologyModule[];
  actions: NeuralAction[];
  activeAction: NeuralAction;
  snapshot: DischargeSnapshot;
  speed?: number;
  selectedNodeId: string;
  focusedHopId?: string | null;
  showPayloads: boolean;
  showDormantLabels: boolean;
  onSelectNode: (nodeId: string) => void;
  onSelectAction: (actionId: string) => void;
  onDrillToLocal: (actionId: string) => void;
  onBackToGlobal: () => void;
}

export const NeuralCanvas: React.FC<NeuralCanvasProps> = ({
  scale,
  nodes,
  edges,
  modules = [],
  actions,
  activeAction,
  snapshot,
  speed = 1,
  selectedNodeId,
  focusedHopId = null,
  showPayloads,
  showDormantLabels,
  onSelectNode,
  onSelectAction,
  onDrillToLocal,
  onBackToGlobal,
}) => {
  const isGlobal = scale === 'global';
  const isActionErr = activeAction.status === 'error';

  // Clamped adaptive node compression: when node count grows, shrink circles proportionally and pack tightly at 1:1
  const radiusScale = isGlobal
    ? Math.max(0.45, Math.min(1, Math.sqrt(24 / Math.max(1, nodes.length))))
    : 1;
  const getGlobalRadius = useCallback(
    (node: TopologyNode) => Math.max(5.5, +(node.globalRadius * radiusScale).toFixed(1)),
    [radiusScale],
  );
  const originScale = Math.max(0.42, Math.min(radiusScale, 7.5 / Math.max(1, actions.length)));
  const originFontSize = actions.length > 8 ? 10 : 12;
  const nodeFontSize = radiusScale < 0.85 ? 10.5 : 11.5;

  const signalColor = isActionErr ? '#ef4444' : activeAction.signalColor;
  const cometCoreColor = isActionErr ? '#fecaca' : '#e0f2fe';
  const pulseAuraColor = isActionErr ? '#dc2626' : '#f97316';
  const pulseBodyColor = isActionErr ? '#f87171' : '#fb923c';
  const pulseCoreColor = isActionErr ? '#fee2e2' : '#fef3c7';
  const haloGradId = isActionErr ? 'neuro-halo-error' : 'neuro-halo-normal';
  const coreGradId = isActionErr ? 'neuro-core-error' : 'neuro-core-normal';

  const svgRef = useRef<SVGSVGElement | null>(null);

  // Obsidian-style viscous spring-damper physics state
  const physicsRef = useRef<{ nodeMap: Map<string, PhysicsNode>; links: SpringLink[] }>(
    createPhysicsState(nodes, edges, isGlobal),
  );
  const physicsRafRef = useRef<number>(0);
  const [, setPhysicsTick] = useState(0);
  const nodeDragRef = useRef<{
    nodeId: string | null;
    startClientX: number;
    startClientY: number;
    moved: boolean;
  }>({ nodeId: null, startClientX: 0, startClientY: 0, moved: false });

  useEffect(() => {
    cancelAnimationFrame(physicsRafRef.current);
    physicsRef.current = createPhysicsState(nodes, edges, isGlobal);
    setPhysicsTick((t) => t + 1);
  }, [nodes, edges, isGlobal]);

  const startPhysicsLoop = useCallback(() => {
    cancelAnimationFrame(physicsRafRef.current);
    const tick = () => {
      const moving = stepPhysics(physicsRef.current.nodeMap, physicsRef.current.links);
      setPhysicsTick((t) => (t + 1) % 1000000);
      if (moving) {
        physicsRafRef.current = requestAnimationFrame(tick);
      }
    };
    physicsRafRef.current = requestAnimationFrame(tick);
  }, []);

  useEffect(() => () => cancelAnimationFrame(physicsRafRef.current), []);

  const clientToWorld = useCallback((clientX: number, clientY: number): Point2D => {
    const svg = svgRef.current;
    if (!svg) return { x: clientX, y: clientY };
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: clientX, y: clientY };
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const svgPt = pt.matrixTransform(ctm.inverse());
    return { x: svgPt.x, y: svgPt.y };
  }, []);

  const handleNodePointerDown = useCallback(
    (e: React.PointerEvent, nodeId: string) => {
      e.stopPropagation();
      const pNode = physicsRef.current.nodeMap.get(nodeId);
      if (!pNode) return;
      pNode.pinned = true;
      const world = clientToWorld(e.clientX, e.clientY);
      pNode.x = world.x;
      pNode.y = world.y;
      nodeDragRef.current = {
        nodeId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        moved: false,
      };
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      startPhysicsLoop();
    },
    [clientToWorld, startPhysicsLoop],
  );

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const getPos = (n: TopologyNode): Point2D => {
    const p = physicsRef.current.nodeMap.get(n.id);
    if (p) return { x: p.x, y: p.y };
    return isGlobal ? n.globalPos : n.localPos;
  };

  const rootPos: Point2D = isGlobal
    ? { x: GLOBAL_ORIGIN_X, y: activeAction.globalOriginY }
    : { x: 325, y: activeAction.localRootY };

  const activeHopEdgeKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const hop of activeAction.hops) {
      keys.add(`${hop.from}->${hop.to}`);
    }
    return keys;
  }, [activeAction]);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!nodeDragRef.current.nodeId) return;
    const pNode = physicsRef.current.nodeMap.get(nodeDragRef.current.nodeId);
    if (pNode) {
      const distMoved = Math.hypot(
        e.clientX - nodeDragRef.current.startClientX,
        e.clientY - nodeDragRef.current.startClientY,
      );
      if (distMoved > 4) nodeDragRef.current.moved = true;
      const world = clientToWorld(e.clientX, e.clientY);
      pNode.x = world.x;
      pNode.y = world.y;
    }
  };

  const handleMouseUp = () => {
    if (nodeDragRef.current.nodeId) {
      const id = nodeDragRef.current.nodeId;
      const wasClick = !nodeDragRef.current.moved;
      const pNode = physicsRef.current.nodeMap.get(id);
      if (pNode) pNode.pinned = false;
      nodeDragRef.current.nodeId = null;
      if (wasClick) onSelectNode(id);
      startPhysicsLoop();
    }
  };

  const firedNodeCount = snapshot.nodeStates.size;
  const dormantPct = Math.round(((nodes.length - firedNodeCount) / nodes.length) * 100);

  return (
    <div
      className={`relative flex-1 flex flex-col min-w-0 min-h-[460px] overflow-hidden transition-colors duration-300 ${
        isGlobal ? 'scope-bg-global' : 'scope-bg-local'
      }`}
    >
      {/* Top Sub-bar inside Canvas */}
      <div className="px-5 pt-3 pb-1 flex flex-wrap items-center justify-between gap-2 text-xs font-mono z-10">
        <div className="flex items-center gap-3 text-slate-400">
          {isGlobal ? (
            <>
              <span className="text-sky-300 font-semibold">GLOBAL NEURAL FIELD</span>
              <span>•</span>
              <span>
                聚焦域: <span className="text-slate-100">{activeAction.domain}</span> ({activeAction.shortTitle})
              </span>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={onBackToGlobal}
                className="text-sky-400 hover:text-sky-300 underline underline-offset-4 cursor-pointer"
              >
                ← 返回整体拓扑
              </button>
              <span>•</span>
              <span>
                LOCAL OSCILLOSCOPE · <span className="text-amber-300">[LOG #{activeAction.logNumber}]</span>
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span className="hidden md:inline text-slate-500">
            休眠灰色节点: {dormantPct}% · 已放电: {firedNodeCount}/{nodes.length}
          </span>
          {isGlobal && (
            <button
              type="button"
              onClick={() => onDrillToLocal(activeAction.id)}
              className="px-3 py-1 rounded-full bg-white/10 hover:bg-white/20 border border-white/20 text-slate-100 text-xs font-mono transition cursor-pointer"
            >
              下钻局部示波器 →
            </button>
          )}
        </div>
      </div>

      {/* Fixed 1:1 SVG Stage (no zoom; nodes compress tightly when dense) */}
      <div
        className="flex-1 overflow-hidden flex items-center justify-center select-none"
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
      >
        <svg
          ref={svgRef}
          className="w-full h-full max-w-[1180px] min-w-0"
          viewBox="0 0 1120 520"
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <filter id="discharge-bloom" x="-60%" y="-60%" width="220%" height="220%">
              <feGaussianBlur stdDeviation="4.5" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <filter id="soft-aura" x="-80%" y="-80%" width="260%" height="260%">
              <feGaussianBlur stdDeviation="8.5" />
            </filter>
            <radialGradient id="neuro-halo-normal" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#fb923c" stopOpacity="0.88" />
              <stop offset="45%" stopColor="#f97316" stopOpacity="0.4" />
              <stop offset="100%" stopColor="#f97316" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="neuro-core-normal" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="1" />
              <stop offset="45%" stopColor="#fef3c7" stopOpacity="0.95" />
              <stop offset="82%" stopColor="#fb923c" stopOpacity="0.55" />
              <stop offset="100%" stopColor="#fb923c" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="neuro-halo-error" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#f87171" stopOpacity="0.88" />
              <stop offset="45%" stopColor="#ef4444" stopOpacity="0.4" />
              <stop offset="100%" stopColor="#dc2626" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="neuro-core-error" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="1" />
              <stop offset="45%" stopColor="#fee2e2" stopOpacity="0.95" />
              <stop offset="82%" stopColor="#f87171" stopOpacity="0.55" />
              <stop offset="100%" stopColor="#ef4444" stopOpacity="0" />
            </radialGradient>
          </defs>

          <g>
            {/* 0. COLOR-GROUPED MACRO & MICRO ARCHITECTURE MODULES */}
            <g id="module-groups">
              {(['macro', 'micro'] as const).map((tier) =>
                modules
                  .filter((m) => m.tier === tier)
                  .map((mod) => {
                    const activeMembers = mod.nodeIds
                      .filter((id) => snapshot.nodeStates.has(id))
                      .map((id) => nodeMap.get(id))
                      .filter((n): n is TopologyNode => Boolean(n));

                    if (tier === 'macro' && activeMembers.length === 0) return null;
                    if (tier === 'micro' && activeMembers.length < 2) return null;

                    const pad =
                      tier === 'macro' ? (isGlobal ? 26 : 20) : isGlobal ? 15 : 13;
                    const bottomExtra =
                      tier === 'macro' ? (isGlobal ? 9 : 8) : isGlobal ? 8 : 6;

                    const hull = buildModuleHull(
                      activeMembers.map((n) => {
                        const pt = getPos(n);
                        return { x: pt.x, y: pt.y, r: isGlobal ? getGlobalRadius(n) : 7 };
                      }),
                      pad,
                      bottomExtra,
                    );
                    if (!hull) return null;

                    const groupColor = isActionErr ? '#ef4444' : mod.color;

                    if (tier === 'macro') {
                      const badgeW = Math.max(92, mod.label.length * 6.8 + 24);
                      const badgeY = Math.max(11, hull.minY);
                      return (
                        <g key={mod.id}>
                          <path
                            d={hull.path}
                            fill={groupColor}
                            fillOpacity={0.042}
                            stroke={groupColor}
                            strokeOpacity={0.32}
                            strokeWidth={1.3}
                            strokeDasharray="6 4"
                          />
                          <g transform={`translate(${hull.topX.toFixed(1)}, ${badgeY.toFixed(1)})`}>
                            <rect
                              x={-badgeW / 2}
                              y={-9}
                              width={badgeW}
                              height={18}
                              rx={5}
                              fill="#07131e"
                              fillOpacity={0.92}
                              stroke={groupColor}
                              strokeOpacity={0.48}
                              strokeWidth={1}
                            />
                            <circle cx={-badgeW / 2 + 10} cy={0} r={2.6} fill={groupColor} />
                            <text
                              x={6}
                              y={3.5}
                              textAnchor="middle"
                              fontSize={10}
                              fontWeight={700}
                              fontFamily="ui-monospace, SFMono-Regular, monospace"
                              letterSpacing="0.05em"
                              fill={groupColor}
                            >
                              {mod.label}
                            </text>
                          </g>
                        </g>
                      );
                    }

                    // Micro submodule nested inside macro
                    return (
                      <g key={mod.id}>
                        <path
                          d={hull.path}
                          fill={groupColor}
                          fillOpacity={0.075}
                          stroke={groupColor}
                          strokeOpacity={0.42}
                          strokeWidth={1.1}
                        />
                        <text
                          x={hull.topX}
                          y={hull.minY + 9.5}
                          textAnchor="middle"
                          fontSize={9.5}
                          fontWeight={600}
                          fontFamily="ui-monospace, SFMono-Regular, monospace"
                          fill={groupColor}
                          opacity={0.86}
                        >
                          {mod.label}
                        </text>
                      </g>
                    );
                  }),
              )}
            </g>

            {/* 1. DORMANT GRAY AXON FIBERS (All inactive edges stay strictly gray) */}
            <g id="dormant-gray-edges">
              {/* Root fan-out guides to entry UI components (gray unless traversed) */}
              {nodes
                .filter((n) => n.layer === 'ui')
                .map((comp) => {
                  const key = `ROOT->${comp.id}`;
                  if (activeHopEdgeKeys.has(key)) return null;
                  const pt = getPos(comp);
                  const d = bezierToSvgPath(makeAxonBezier(rootPos, pt));
                  return (
                    <path
                      key={`ghost-root-${comp.id}`}
                      d={d}
                      fill="none"
                      stroke={DORMANT_GRAY.edgeStroke}
                      strokeWidth={isGlobal ? 1.1 : 1}
                      opacity={isGlobal ? 0.22 : 0.2}
                    />
                  );
                })}

              {/* Other origin connections in Global view remain subtle gray */}
              {isGlobal &&
                actions
                  .filter((a) => a.id !== activeAction.id)
                  .map((other) =>
                    other.hops.map((hop) => {
                      const fromPt =
                        hop.from === 'ROOT'
                          ? { x: GLOBAL_ORIGIN_X, y: other.globalOriginY }
                          : nodeMap.get(hop.from)
                            ? getPos(nodeMap.get(hop.from)!)
                            : null;
                      const toNode = nodeMap.get(hop.to);
                      if (!fromPt || !toNode) return null;
                      const d = bezierToSvgPath(makeAxonBezier(fromPt, getPos(toNode)));
                      return (
                        <path
                          key={`other-${other.id}-${hop.id}`}
                          d={d}
                          fill="none"
                          stroke={DORMANT_GRAY.edgeStroke}
                          strokeWidth={1}
                          opacity={0.18}
                        />
                      );
                    }),
                  )}

              {/* Structural topology edges not yet fired remain gray */}
              {edges.map((edge) => {
                const fromNode = nodeMap.get(edge.from);
                const toNode = nodeMap.get(edge.to);
                if (!fromNode || !toNode) return null;
                const d = bezierToSvgPath(makeAxonBezier(getPos(fromNode), getPos(toNode)));
                return (
                  <path
                    key={edge.id}
                    d={d}
                    fill="none"
                    stroke={DORMANT_GRAY.edgeStroke}
                    strokeWidth={isGlobal ? 1.15 : 1}
                    opacity={isGlobal ? 0.24 : 0.22}
                  />
                );
              })}
            </g>

            {/* 2. DORMANT GRAY NODES (Wait in quiet gray until the discharge spike arrives!) */}
            <g id="dormant-gray-nodes">
              {nodes.map((node) => {
                const nodeState = snapshot.nodeStates.get(node.id);
                if (nodeState && nodeState.phase !== 'dormant') return null;

                const pt = getPos(node);
                const isSelected = selectedNodeId === node.id;

                if (isGlobal) {
                  const r = getGlobalRadius(node);
                  return (
                    <g
                      key={`dormant-g-${node.id}`}
                      data-interactive="true"
                      className="cursor-grab active:cursor-grabbing"
                      onPointerDown={(e) => handleNodePointerDown(e, node.id)}
                    >
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={r}
                        fill={DORMANT_GRAY.globalOrbFill}
                        fillOpacity={0.34}
                        stroke={isSelected ? '#94a3b8' : DORMANT_GRAY.globalOrbStroke}
                        strokeOpacity={isSelected ? 0.9 : 0.45}
                        strokeWidth={isSelected ? 1.8 : 1}
                      />
                      {showDormantLabels && (
                        <text
                          x={pt.x}
                          y={pt.y + r + 14}
                          textAnchor="middle"
                          fontSize={12}
                          fontFamily="ui-monospace, SFMono-Regular, monospace"
                          fill={DORMANT_GRAY.textPrimary}
                          opacity={0.7}
                        >
                          {node.label}
                        </text>
                      )}
                    </g>
                  );
                }

                // Local view dormant hollow gray ring + dim label
                return (
                  <g
                    key={`dormant-l-${node.id}`}
                    data-interactive="true"
                    className="cursor-grab active:cursor-grabbing"
                    opacity={0.28}
                    onPointerDown={(e) => handleNodePointerDown(e, node.id)}
                  >
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={5.5}
                      fill={DORMANT_GRAY.nodeFill}
                      stroke={isSelected ? '#94a3b8' : DORMANT_GRAY.nodeStroke}
                      strokeWidth={1.3}
                    />
                    <text
                      x={pt.x - 12}
                      y={pt.y - 3}
                      textAnchor="end"
                      fontSize={12}
                      fontFamily="ui-monospace, SFMono-Regular, monospace"
                      fill={DORMANT_GRAY.textPrimary}
                    >
                      {node.label}
                    </text>
                    <text
                      x={pt.x - 12}
                      y={pt.y + 12}
                      textAnchor="end"
                      fontSize={12}
                      fontFamily="ui-monospace, SFMono-Regular, monospace"
                      fill={DORMANT_GRAY.textSecondary}
                    >
                      {node.uri}
                    </text>
                  </g>
                );
              })}
            </g>

            {/* 3. ACTIVE NEURAL DISCHARGE PROPAGATION ALONG AXONS */}
            <g id="active-discharge-axons" className={isActionErr && snapshot.isComplete ? 'animate-err-breathe' : ''}>
              {activeAction.hops.map((hop) => {
                const hopState = snapshot.hopStates.get(hop.id);
                if (!hopState || hopState.phase === 'dormant') return null;

                const fromPt =
                  hop.from === 'ROOT'
                    ? rootPos
                    : nodeMap.get(hop.from)
                      ? getPos(nodeMap.get(hop.from)!)
                      : null;
                const toNode = nodeMap.get(hop.to);
                if (!fromPt || !toNode) return null;

                const toPt = getPos(toNode);
                const fullBezier = makeAxonBezier(fromPt, toPt);
                const fullD = bezierToSvgPath(fullBezier);

                if (hopState.phase === 'firing') {
                  const p = hopState.progress;
                  const traveledD = bezierToSvgPath(sliceCubicBezier(fullBezier, 0, p));
                  const tailStart = Math.max(0, p - 0.65);
                  const tailD = bezierToSvgPath(sliceCubicBezier(fullBezier, tailStart, p));
                  const headPt = sampleCubicBezier(fullBezier, p);
                  const tangent = sampleCubicBezierTangent(fullBezier, p);
                  const headAngleDeg = (Math.atan2(tangent.y, tangent.x) * 180) / Math.PI;

                  return (
                    <g key={`firing-${hop.id}`}>
                      {/* Faint pre-charge axon guide */}
                      <path d={fullD} fill="none" stroke={signalColor} strokeWidth={1.5} opacity={0.16} />
                      {/* Illuminated cool axon membrane */}
                      <path
                        d={traveledD}
                        fill="none"
                        stroke={signalColor}
                        strokeWidth={2.2}
                        opacity={0.82}
                        filter="url(#discharge-bloom)"
                      />
                      {/* Long neurotransmitter action-potential wake */}
                      <path
                        d={tailD}
                        fill="none"
                        stroke={pulseAuraColor}
                        strokeWidth={7}
                        strokeLinecap="round"
                        opacity={0.35}
                        filter="url(#soft-aura)"
                      />
                      <path
                        d={tailD}
                        fill="none"
                        stroke={pulseBodyColor}
                        strokeWidth={3.0}
                        strokeLinecap="round"
                        opacity={0.85}
                        filter="url(#discharge-bloom)"
                      />
                      {/* Crisp elliptical neurotransmitter vesicle head */}
                      <g transform={`translate(${headPt.x.toFixed(2)}, ${headPt.y.toFixed(2)}) rotate(${headAngleDeg.toFixed(2)})`}>
                        <ellipse cx={0} cy={0} rx={12} ry={5} fill={`url(#${haloGradId})`} />
                        <ellipse cx={0} cy={0} rx={6} ry={2.2} fill={`url(#${coreGradId})`} />
                        <ellipse cx={0.6} cy={0} rx={2.4} ry={1.05} fill="#ffffff" opacity={0.98} />
                      </g>
                    </g>
                  );
                }

                // phase === 'fired': calm illuminated axon base; single low-frequency wave travels on top
                const midX = (fromPt.x + toPt.x) / 2;
                const midY = (fromPt.y + toPt.y) / 2 - 12;
                const isFocusedHop = focusedHopId === hop.id;

                return (
                  <g key={`fired-${scale}-${activeAction.id}-${hop.id}`}>
                    {/* Cool axon sheath & inner membrane */}
                    <path d={fullD} fill="none" stroke={signalColor} strokeWidth={5} opacity={0.16} filter="url(#soft-aura)" />
                    <path d={fullD} fill="none" stroke={signalColor} strokeWidth={2.0} opacity={0.82} />
                    <path d={fullD} fill="none" stroke={cometCoreColor} strokeWidth={0.75} opacity={0.4} />
                    {isFocusedHop && (
                      <path
                        d={fullD}
                        fill="none"
                        stroke="#fde68a"
                        strokeWidth={3.0}
                        opacity={0.95}
                        filter="url(#discharge-bloom)"
                      />
                    )}
                    {showPayloads && (
                      <g transform={`translate(${midX}, ${midY})`}>
                        <rect
                          x={-58}
                          y={-11}
                          width={116}
                          height={19}
                          rx={4}
                          fill="#09111d"
                          stroke={signalColor}
                          strokeOpacity={0.55}
                          strokeWidth={1}
                        />
                        <text
                          x={0}
                          y={2}
                          textAnchor="middle"
                          fontSize={12}
                          fontFamily="ui-monospace, SFMono-Regular, monospace"
                          fill="#e2e8f0"
                        >
                          {hop.payloadType.length > 15 ? `${hop.payloadType.slice(0, 14)}…` : hop.payloadType}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}

              {/* Single end-to-end long neurotransmitter wave (duplicates at forks) */}
              <SustainedNeuroWave
                actionId={activeAction.id}
                isActive={snapshot.isComplete}
                speed={speed}
                hopBeziers={activeAction.hops.flatMap((hop) => {
                  const fromPt =
                    hop.from === 'ROOT'
                      ? rootPos
                      : nodeMap.get(hop.from)
                        ? getPos(nodeMap.get(hop.from)!)
                        : null;
                  const toNode = nodeMap.get(hop.to);
                  if (!fromPt || !toNode) return [];
                  return [{ hop, bezier: makeAxonBezier(fromPt, getPos(toNode)) }];
                })}
                pulseAuraColor={pulseAuraColor}
                pulseBodyColor={pulseBodyColor}
                pulseCoreColor={pulseCoreColor}
                haloGradId={haloGradId}
                coreGradId={coreGradId}
              />
            </g>

            {/* 4. IGNITED / DEPOLARIZED TARGET SOMA NODES */}
            <g id="active-depolarized-nodes">
              {nodes.map((node, idx) => {
                const nodeState = snapshot.nodeStates.get(node.id);
                if (!nodeState || nodeState.phase === 'dormant') return null;

                const pt = getPos(node);
                const isSelected = selectedNodeId === node.id;
                const isErrNode = nodeState.isErrorOrigin;
                const activeFill = isActionErr ? '#ef4444' : isGlobal ? node.activeColor : '#38bdf8';
                const flash = nodeState.flashIntensity;
                const gRadius = getGlobalRadius(node);
                const rippleR = (isGlobal ? gRadius : 7) + nodeState.rippleProgress * (22 * radiusScale);
                const rippleOpacity = Math.max(0, 0.92 * (1 - nodeState.rippleProgress));

                if (isGlobal) {
                  return (
                    <g
                      key={`fired-g-${node.id}`}
                      data-interactive="true"
                      className={`cursor-grab active:cursor-grabbing ${isErrNode ? 'animate-err-breathe' : ''}`}
                      onPointerDown={(e) => handleNodePointerDown(e, node.id)}
                    >
                      {/* Expanding synaptic depolarization shockwave */}
                      {nodeState.phase === 'depolarizing' && (
                        <circle
                          cx={pt.x}
                          cy={pt.y}
                          r={rippleR}
                          fill="none"
                          stroke={activeFill}
                          strokeWidth={2}
                          opacity={rippleOpacity}
                        />
                      )}
                      {/* Soft luminous soma halo */}
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={gRadius + 5 * radiusScale + flash * 6 * radiusScale}
                        fill={activeFill}
                        opacity={0.22 + flash * 0.32}
                        filter="url(#soft-aura)"
                      />
                      {/* Soma orb */}
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={gRadius + flash * 2}
                        fill={activeFill}
                        fillOpacity={0.86}
                        stroke={isSelected || flash > 0.3 ? '#ffffff' : '#bae6fd'}
                        strokeWidth={isSelected ? 2.2 : 1.3}
                        filter="url(#discharge-bloom)"
                      />
                      {/* White depolarization core flash on spike arrival */}
                      {flash > 0.05 && (
                        <circle
                          cx={pt.x}
                          cy={pt.y}
                          r={gRadius * 0.65}
                          fill="#ffffff"
                          opacity={flash * 0.85}
                        />
                      )}
                      <text
                        x={pt.x}
                        y={pt.y + gRadius + 12}
                        textAnchor="middle"
                        fontSize={nodeFontSize}
                        fontWeight={600}
                        fontFamily="ui-monospace, SFMono-Regular, monospace"
                        fill="#f8fafc"
                      >
                        {node.label}
                      </text>
                      {isErrNode && (
                        <>
                          <rect x={pt.x - 22} y={pt.y - gRadius - 22} width={44} height={18} rx={4} fill="#ef4444" />
                          <text
                            x={pt.x}
                            y={pt.y - gRadius - 9}
                            textAnchor="middle"
                            fontSize={12}
                            fontWeight={700}
                            fontFamily="ui-monospace, SFMono-Regular, monospace"
                            fill="#ffffff"
                          >
                            ERR
                          </text>
                        </>
                      )}
                    </g>
                  );
                }

                // Local view crisp white-ringed illuminated node + 2-line monospace labels
                const isRightEdge = pt.x >= 980;
                const anchor = isRightEdge ? 'end' : idx % 2 === 0 ? 'end' : 'start';
                const tx = anchor === 'end' ? pt.x - 14 : pt.x + 14;

                return (
                  <g
                    key={`fired-l-${node.id}`}
                    data-interactive="true"
                    className={`cursor-grab active:cursor-grabbing ${isErrNode ? 'animate-err-breathe' : ''}`}
                    onPointerDown={(e) => handleNodePointerDown(e, node.id)}
                  >
                    {nodeState.phase === 'depolarizing' && (
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={rippleR}
                        fill="none"
                        stroke={activeFill}
                        strokeWidth={1.8}
                        opacity={rippleOpacity}
                      />
                    )}
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={14 + flash * 7}
                      fill={activeFill}
                      opacity={0.18 + flash * 0.3}
                      filter="url(#soft-aura)"
                    />
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={(isSelected ? 8 : 6.5) + flash * 2}
                      fill={flash > 0.45 ? '#ffffff' : activeFill}
                      stroke="#ffffff"
                      strokeWidth={isSelected ? 2.6 : 2}
                    />
                    <text
                      x={tx}
                      y={pt.y - 3}
                      textAnchor={anchor}
                      fontSize={12}
                      fontWeight={700}
                      fontFamily="ui-monospace, SFMono-Regular, monospace"
                      fill="#f8fafc"
                    >
                      {node.label}
                    </text>
                    <text
                      x={tx}
                      y={pt.y + 13}
                      textAnchor={anchor}
                      fontSize={12}
                      fontFamily="ui-monospace, SFMono-Regular, monospace"
                      fill={isActionErr ? '#fca5a5' : '#38bdf8'}
                    >
                      {node.uri}
                    </text>
                    {isErrNode && (
                      <>
                        <rect x={pt.x - 24} y={pt.y - 30} width={48} height={18} rx={4} fill="#ef4444" />
                        <text
                          x={pt.x}
                          y={pt.y - 17}
                          textAnchor="middle"
                          fontSize={12}
                          fontWeight={700}
                          fontFamily="ui-monospace, SFMono-Regular, monospace"
                          fill="#ffffff"
                        >
                          ERR
                        </text>
                      </>
                    )}
                  </g>
                );
              })}
            </g>

            {/* 5. LEFT TRIGGER ORIGIN NODES */}
            <g id="origin-trigger-nodes">
              {/* Inactive triggers in Global view remain muted gray circles */}
              {isGlobal &&
                actions
                  .filter((a) => a.id !== activeAction.id)
                  .map((a) => (
                    <g
                      key={`dormant-origin-${a.id}`}
                      data-interactive="true"
                      className="cursor-pointer"
                      onClick={() => onSelectAction(a.id)}
                      onDoubleClick={() => onDrillToLocal(a.id)}
                    >
                      <circle
                        cx={GLOBAL_ORIGIN_X}
                        cy={a.globalOriginY}
                        r={+(20 * originScale).toFixed(1)}
                        fill={DORMANT_GRAY.globalOrbFill}
                        fillOpacity={0.55}
                        stroke={DORMANT_GRAY.nodeStroke}
                        strokeWidth={1.5}
                      />
                      <text
                        x={GLOBAL_ORIGIN_X - 22}
                        y={a.globalOriginY - 2}
                        textAnchor="end"
                        fontSize={originFontSize}
                        fontWeight={600}
                        fill={DORMANT_GRAY.textPrimary}
                      >
                        {a.domain}
                      </text>
                      <text
                        x={GLOBAL_ORIGIN_X - 22}
                        y={a.globalOriginY + 10}
                        textAnchor="end"
                        fontSize={originFontSize}
                        fontFamily="ui-monospace, SFMono-Regular, monospace"
                        fill={DORMANT_GRAY.textSecondary}
                      >
                        {a.shortTitle}
                      </text>
                    </g>
                  ))}

              {/* Active Trigger Origin Node with initial firing shockwave */}
              {(() => {
                const rs = snapshot.rootState;
                const originFill = isActionErr ? '#ef4444' : '#f59e0b';
                const baseR = isGlobal ? +(23 * originScale).toFixed(1) : 11;
                const rippleR = baseR + rs.rippleProgress * 26;
                const rippleOpacity = Math.max(0, 0.9 * (1 - rs.rippleProgress));

                return (
                  <g
                    data-interactive="true"
                    className={`cursor-pointer ${isActionErr ? 'animate-err-breathe' : ''}`}
                    onClick={() => (isGlobal ? onDrillToLocal(activeAction.id) : onSelectAction(activeAction.id))}
                  >
                    {rs.phase === 'depolarizing' && (
                      <circle
                        cx={rootPos.x}
                        cy={rootPos.y}
                        r={rippleR}
                        fill="none"
                        stroke={originFill}
                        strokeWidth={2}
                        opacity={rippleOpacity}
                      />
                    )}
                    <circle
                      cx={rootPos.x}
                      cy={rootPos.y}
                      r={baseR + 10 + rs.flashIntensity * 10}
                      fill={originFill}
                      opacity={0.22 + rs.flashIntensity * 0.35}
                      filter="url(#soft-aura)"
                    />
                    <circle
                      cx={rootPos.x}
                      cy={rootPos.y}
                      r={baseR + rs.flashIntensity * 2}
                      fill={rs.flashIntensity > 0.6 ? '#fef3c7' : originFill}
                      stroke="#ffffff"
                      strokeWidth={2.2}
                    />
                    {isGlobal ? (
                      <>
                        <text
                          x={rootPos.x - 24}
                          y={rootPos.y - 2}
                          textAnchor="end"
                          fontSize={originFontSize}
                          fontWeight={700}
                          fill="#f8fafc"
                        >
                          {activeAction.domain}
                        </text>
                        <text
                          x={rootPos.x - 24}
                          y={rootPos.y + 11}
                          textAnchor="end"
                          fontSize={originFontSize}
                          fontFamily="ui-monospace, SFMono-Regular, monospace"
                          fill={isActionErr ? '#fca5a5' : '#fde68a'}
                        >
                          {activeAction.shortTitle}
                        </text>
                      </>
                    ) : (
                      <>
                        <text
                          x={rootPos.x - 18}
                          y={rootPos.y - 2}
                          textAnchor="end"
                          fontSize={13}
                          fontWeight={700}
                          fontFamily="ui-monospace, SFMono-Regular, monospace"
                          fill={isActionErr ? '#fecaca' : '#fef08a'}
                        >
                          [LOG #{activeAction.logNumber}] {activeAction.title}
                        </text>
                        <text
                          x={rootPos.x - 18}
                          y={rootPos.y + 15}
                          textAnchor="end"
                          fontSize={12}
                          fontFamily="ui-monospace, SFMono-Regular, monospace"
                          fill={isActionErr ? '#f87171' : '#f59e0b'}
                        >
                          action_id: {activeAction.id} • {activeAction.timestamp}
                        </text>
                      </>
                    )}
                  </g>
                );
              })()}
            </g>
          </g>
        </svg>
      </div>
    </div>
  );
};
