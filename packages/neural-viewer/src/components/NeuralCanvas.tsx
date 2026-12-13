import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DORMANT_GRAY } from '../data/mockTopology';
import {
  bezierToSvgPath,
  estimateCubicBezierLength,
  makeAxonBezier,
  sampleCubicBezier,
  sampleCubicBezierTangent,
  sliceCubicBezier,
  type DischargeSnapshot,
} from '../engine/discharge';
import { createPhysicsState, stepPhysics, type PhysicsNode, type SpringLink } from '../engine/physics';
import type { NeuralAction, Point2D, ScaleMode, TopologyEdge, TopologyNode } from '../types/neural';

interface NeuralCanvasProps {
  scale: ScaleMode;
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  actions: NeuralAction[];
  activeAction: NeuralAction;
  snapshot: DischargeSnapshot;
  selectedNodeId: string;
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
  actions,
  activeAction,
  snapshot,
  selectedNodeId,
  showPayloads,
  showDormantLabels,
  onSelectNode,
  onSelectAction,
  onDrillToLocal,
  onBackToGlobal,
}) => {
  const isGlobal = scale === 'global';
  const isActionErr = activeAction.status === 'error';
  const signalColor = isActionErr ? '#ef4444' : activeAction.signalColor;
  const cometCoreColor = isActionErr ? '#fecaca' : '#e0f2fe';
  const pulseAuraColor = isActionErr ? '#dc2626' : '#f97316';
  const pulseBodyColor = isActionErr ? '#f87171' : '#fb923c';
  const haloGradId = isActionErr ? 'neuro-halo-error' : 'neuro-halo-normal';
  const coreGradId = isActionErr ? 'neuro-core-error' : 'neuro-core-normal';

  // Pan & zoom state
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point2D>({ x: 0, y: 0 });
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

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

  const clientToWorld = useCallback(
    (clientX: number, clientY: number): Point2D => {
      const svg = svgRef.current;
      if (!svg) return { x: clientX, y: clientY };
      const ctm = svg.getScreenCTM();
      if (!ctm) return { x: clientX, y: clientY };
      const pt = svg.createSVGPoint();
      pt.x = clientX;
      pt.y = clientY;
      const svgPt = pt.matrixTransform(ctm.inverse());
      // Invert transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`} around (560, 260)
      const cx = 560;
      const cy = 260;
      return {
        x: (svgPt.x - pan.x - cx) / zoom + cx,
        y: (svgPt.y - pan.y - cy) / zoom + cy,
      };
    },
    [pan, zoom],
  );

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
    ? { x: 185, y: activeAction.globalOriginY }
    : { x: 325, y: activeAction.localRootY };

  const activeHopEdgeKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const hop of activeAction.hops) {
      keys.add(`${hop.from}->${hop.to}`);
    }
    return keys;
  }, [activeAction]);

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('[data-interactive="true"]')) return;
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (nodeDragRef.current.nodeId) {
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
      return;
    }
    if (!dragRef.current.active) return;
    setPan({
      x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
      y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
    });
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
    dragRef.current.active = false;
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.08 : -0.08;
      setZoom((z) => Math.max(0.6, Math.min(1.85, +(z + delta).toFixed(2))));
    }
  };

  const resetViewport = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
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
          <div className="inline-flex items-center gap-1 rounded bg-slate-950/75 border border-slate-800 px-1.5 py-0.5 text-xs text-slate-400">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.6, +(z - 0.12).toFixed(2)))}
              className="px-1.5 hover:text-white cursor-pointer"
              title="缩小"
            >
              -
            </button>
            <span className="w-10 text-center text-slate-300">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(1.85, +(z + 0.12).toFixed(2)))}
              className="px-1.5 hover:text-white cursor-pointer"
              title="放大"
            >
              +
            </button>
            <button
              type="button"
              onClick={resetViewport}
              className="px-1.5 text-slate-400 hover:text-white cursor-pointer border-l border-slate-800 ml-0.5"
              title="复位视图"
            >
              适应
            </button>
          </div>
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

      {/* Interactive Pan/Zoom SVG Stage */}
      <div
        className="flex-1 overflow-hidden flex items-center justify-center cursor-grab active:cursor-grabbing select-none"
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onWheel={handleWheel}
      >
        <svg
          ref={svgRef}
          className="w-full h-full max-w-[1180px] min-w-[780px]"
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

          <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`} style={{ transformOrigin: '560px 260px' }}>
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
                          ? { x: 185, y: other.globalOriginY }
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
                        r={node.globalRadius}
                        fill={DORMANT_GRAY.globalOrbFill}
                        fillOpacity={0.34}
                        stroke={isSelected ? '#94a3b8' : DORMANT_GRAY.globalOrbStroke}
                        strokeOpacity={isSelected ? 0.9 : 0.45}
                        strokeWidth={isSelected ? 1.8 : 1}
                      />
                      {showDormantLabels && (
                        <text
                          x={pt.x}
                          y={pt.y + node.globalRadius + 14}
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
                  const tailStart = Math.max(0, p - 0.34);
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
                      {/* Neurotransmitter action-potential wake */}
                      <path
                        d={tailD}
                        fill="none"
                        stroke={pulseAuraColor}
                        strokeWidth={5.2}
                        strokeLinecap="round"
                        opacity={0.45}
                        filter="url(#soft-aura)"
                      />
                      <path
                        d={tailD}
                        fill="none"
                        stroke={pulseBodyColor}
                        strokeWidth={2.6}
                        strokeLinecap="round"
                        opacity={0.9}
                        filter="url(#discharge-bloom)"
                      />
                      {/* Crisp elliptical neurotransmitter vesicle head */}
                      <g transform={`translate(${headPt.x.toFixed(2)}, ${headPt.y.toFixed(2)}) rotate(${headAngleDeg.toFixed(2)})`}>
                        <ellipse cx={0} cy={0} rx={13} ry={5.5} fill={`url(#${haloGradId})`} />
                        <ellipse cx={0} cy={0} rx={6.4} ry={2.4} fill={`url(#${coreGradId})`} />
                        <ellipse cx={0.6} cy={0} rx={2.5} ry={1.15} fill="#ffffff" opacity={0.98} />
                      </g>
                    </g>
                  );
                }

                // phase === 'fired': uniform-speed, evenly-spaced crisp neurotransmitter capsules
                const axonPathId = `axon-${scale}-${activeAction.id}-${hop.id}`;
                const arcLen = estimateCubicBezierLength(fullBezier);
                const durSec = Math.max(0.85, arcLen / 115);
                const pulseCount = Math.max(2, Math.round(arcLen / 95));
                const durStr = `${durSec.toFixed(3)}s`;
                const midX = (fromPt.x + toPt.x) / 2;
                const midY = (fromPt.y + toPt.y) / 2 - 12;

                return (
                  <g key={`fired-${scale}-${activeAction.id}-${hop.id}`}>
                    {/* Cool axon sheath & inner membrane */}
                    <path d={fullD} fill="none" stroke={signalColor} strokeWidth={5} opacity={0.16} filter="url(#soft-aura)" />
                    <path id={axonPathId} d={fullD} fill="none" stroke={signalColor} strokeWidth={2.0} opacity={0.82} />
                    <path d={fullD} fill="none" stroke={cometCoreColor} strokeWidth={0.75} opacity={0.4} />
                    {/* Regular, tangent-aligned neurotransmitter capsules */}
                    {Array.from({ length: pulseCount }, (_, i) => {
                      const beginStr = `${(-((i / pulseCount) * durSec)).toFixed(3)}s`;
                      return (
                        <g key={i}>
                          <ellipse cx={0} cy={0} rx={11.5} ry={4.6} fill={`url(#${haloGradId})`} />
                          <ellipse cx={0} cy={0} rx={5.4} ry={2.05} fill={`url(#${coreGradId})`} />
                          <ellipse cx={0.5} cy={0} rx={2.1} ry={0.95} fill="#ffffff" opacity={0.96} />
                          <animateMotion
                            dur={durStr}
                            begin={beginStr}
                            repeatCount="indefinite"
                            rotate="auto"
                            calcMode="linear"
                          >
                            <mpath href={`#${axonPathId}`} />
                          </animateMotion>
                          <animate
                            attributeName="opacity"
                            values="0;1;1;0"
                            keyTimes="0;0.1;0.9;1"
                            dur={durStr}
                            begin={beginStr}
                            repeatCount="indefinite"
                          />
                        </g>
                      );
                    })}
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
                const rippleR = (isGlobal ? node.globalRadius : 7) + nodeState.rippleProgress * 22;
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
                        r={node.globalRadius + 7 + flash * 8}
                        fill={activeFill}
                        opacity={0.22 + flash * 0.32}
                        filter="url(#soft-aura)"
                      />
                      {/* Soma orb */}
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={node.globalRadius + flash * 2.5}
                        fill={activeFill}
                        fillOpacity={0.86}
                        stroke={isSelected || flash > 0.3 ? '#ffffff' : '#bae6fd'}
                        strokeWidth={isSelected ? 2.6 : 1.5}
                        filter="url(#discharge-bloom)"
                      />
                      {/* White depolarization core flash on spike arrival */}
                      {flash > 0.05 && (
                        <circle
                          cx={pt.x}
                          cy={pt.y}
                          r={node.globalRadius * 0.65}
                          fill="#ffffff"
                          opacity={flash * 0.85}
                        />
                      )}
                      <text
                        x={pt.x}
                        y={pt.y + node.globalRadius + 16}
                        textAnchor="middle"
                        fontSize={12}
                        fontWeight={600}
                        fontFamily="ui-monospace, SFMono-Regular, monospace"
                        fill="#f8fafc"
                      >
                        {node.label}
                      </text>
                      {isErrNode && (
                        <>
                          <rect x={pt.x - 22} y={pt.y - node.globalRadius - 22} width={44} height={18} rx={4} fill="#ef4444" />
                          <text
                            x={pt.x}
                            y={pt.y - node.globalRadius - 9}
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
                        cx={185}
                        cy={a.globalOriginY}
                        r={20}
                        fill={DORMANT_GRAY.globalOrbFill}
                        fillOpacity={0.55}
                        stroke={DORMANT_GRAY.nodeStroke}
                        strokeWidth={1.5}
                      />
                      <text
                        x={152}
                        y={a.globalOriginY - 3}
                        textAnchor="end"
                        fontSize={12}
                        fontWeight={600}
                        fill={DORMANT_GRAY.textPrimary}
                      >
                        {a.domain}
                      </text>
                      <text
                        x={152}
                        y={a.globalOriginY + 13}
                        textAnchor="end"
                        fontSize={12}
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
                const baseR = isGlobal ? 23 : 11;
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
                          x={rootPos.x - 34}
                          y={rootPos.y - 3}
                          textAnchor="end"
                          fontSize={12}
                          fontWeight={700}
                          fill="#f8fafc"
                        >
                          {activeAction.domain}
                        </text>
                        <text
                          x={rootPos.x - 34}
                          y={rootPos.y + 14}
                          textAnchor="end"
                          fontSize={12}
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
