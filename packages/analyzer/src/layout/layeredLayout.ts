import { LAYER_COLORS, LAYER_RANK } from '../presets/rustLayerMap.ts';
import type {
  NeuralLayer,
  RawGraphEdge,
  RawGraphModule,
  RawGraphNode,
  TopologyEdge,
  TopologyModule,
  TopologyNode,
} from '../types.ts';

const GLOBAL_X_MIN = 350;
const GLOBAL_X_MAX = 1040;
const GLOBAL_Y_MIN = 48;
const GLOBAL_Y_MAX = 472;

const LOCAL_X_MIN = 470;
const LOCAL_X_MAX = 1035;
const LOCAL_Y_MIN = 48;
const LOCAL_Y_MAX = 472;

interface PlacedItem {
  raw: RawGraphNode;
  gx: number;
  gy: number;
  lx: number;
  ly: number;
  radius: number;
  bandMinX: number;
  bandMaxX: number;
}

/**
 * Assigns multi-column layered coordinates within the 1120x520 SVG stage,
 * splitting dense layers into balanced sub-columns and relaxing overlaps.
 */
export function layoutGraph(
  rawNodes: RawGraphNode[],
  rawEdges: RawGraphEdge[],
  rawModules: RawGraphModule[],
): {
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  modules: TopologyModule[];
} {
  if (rawNodes.length === 0) {
    return { nodes: [], edges: [], modules: [] };
  }

  const outCount = new Map<string, number>();
  const inCount = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const n of rawNodes) {
    outCount.set(n.id, 0);
    inCount.set(n.id, 0);
    adj.set(n.id, []);
  }
  for (const e of rawEdges) {
    if (!outCount.has(e.from) || !inCount.has(e.to)) continue;
    outCount.set(e.from, (outCount.get(e.from) ?? 0) + 1);
    inCount.set(e.to, (inCount.get(e.to) ?? 0) + 1);
    adj.get(e.from)!.push(e.to);
  }

  // Group nodes by architectural layer
  const layerBuckets = new Map<NeuralLayer, RawGraphNode[]>();
  for (const n of rawNodes) {
    const list = layerBuckets.get(n.layer) ?? [];
    list.push(n);
    layerBuckets.set(n.layer, list);
  }

  const activeLayers = Array.from(layerBuckets.keys()).sort(
    (a, b) => LAYER_RANK[a] - LAYER_RANK[b],
  );

  // Allocate sub-columns proportional to each layer's node count (~5 nodes/sub-column)
  const subColCounts = new Map<NeuralLayer, number>();
  let totalSubCols = 0;
  for (const layer of activeLayers) {
    const count = layerBuckets.get(layer)!.length;
    const subCols = count <= 5 ? 1 : Math.min(3, Math.ceil(count / 5));
    subColCounts.set(layer, subCols);
    totalSubCols += subCols;
  }

  const weights = rawNodes.map((n) => n.weight);
  const maxLogW = Math.max(1, ...weights.map((w) => Math.log10(Math.max(1, w))));
  const colStepGlobal = totalSubCols <= 1 ? 0 : (GLOBAL_X_MAX - GLOBAL_X_MIN) / (totalSubCols - 1);
  const colStepLocal = totalSubCols <= 1 ? 0 : (LOCAL_X_MAX - LOCAL_X_MIN) / (totalSubCols - 1);

  const placed: PlacedItem[] = [];
  let globalSubColOffset = 0;

  for (const layer of activeLayers) {
    const bucket = layerBuckets.get(layer)!;
    const subCols = subColCounts.get(layer)!;

    // Order within layer by structural flow (higher out-degree / root-like first),
    // clustered by subModuleId so module hulls stay cohesive.
    bucket.sort((a, b) => {
      if ((a.subModuleId ?? '') !== (b.subModuleId ?? '')) {
        return (a.subModuleId ?? '').localeCompare(b.subModuleId ?? '');
      }
      const flowA = (inCount.get(a.id) ?? 0) - (outCount.get(a.id) ?? 0);
      const flowB = (inCount.get(b.id) ?? 0) - (outCount.get(b.id) ?? 0);
      if (flowA !== flowB) return flowA - flowB;
      return a.label.localeCompare(b.label);
    });

    const perCol = Math.ceil(bucket.length / subCols);
    const bandMinX = GLOBAL_X_MIN + globalSubColOffset * colStepGlobal - 28;
    const bandMaxX = GLOBAL_X_MIN + (globalSubColOffset + subCols - 1) * colStepGlobal + 28;

    for (let sc = 0; sc < subCols; sc++) {
      const slice = bucket.slice(sc * perCol, (sc + 1) * perCol);
      if (slice.length === 0) continue;

      const absCol = globalSubColOffset + sc;
      const gxBase = totalSubCols === 1 ? (GLOBAL_X_MIN + GLOBAL_X_MAX) / 2 : GLOBAL_X_MIN + absCol * colStepGlobal;
      const lxBase = totalSubCols === 1 ? (LOCAL_X_MIN + LOCAL_X_MAX) / 2 : LOCAL_X_MIN + absCol * colStepLocal;

      slice.forEach((raw, rowIdx) => {
        const tY = slice.length === 1 ? 0.5 : rowIdx / (slice.length - 1);
        const stagger = slice.length >= 5 ? ((rowIdx % 2) - 0.5) * 18 : 0;
        const gy = GLOBAL_Y_MIN + tY * (GLOBAL_Y_MAX - GLOBAL_Y_MIN);
        const ly = LOCAL_Y_MIN + tY * (LOCAL_Y_MAX - LOCAL_Y_MIN);

        const deg = (outCount.get(raw.id) ?? 0) + (inCount.get(raw.id) ?? 0);
        const weightRatio = Math.log10(Math.max(1, raw.weight)) / maxLogW;
        const compactBase = rawNodes.length > 18 ? 7.5 : 9;
        const radius = Math.round(compactBase + weightRatio * 3.5 + Math.min(2, deg * 0.25));

        placed.push({
          raw,
          gx: gxBase + stagger,
          gy,
          lx: lxBase,
          ly,
          radius,
          bandMinX: Math.max(GLOBAL_X_MIN - 20, bandMinX),
          bandMaxX: Math.min(GLOBAL_X_MAX + 20, bandMaxX),
        });
      });
    }

    globalSubColOffset += subCols;
  }

  // Deterministic 2D separation pass so no two nodes overlap in Global view
  const MIN_CENTER_DIST = 44;
  for (let iter = 0; iter < 36; iter++) {
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i];
        const b = placed[j];
        const dx = b.gx - a.gx;
        const dy = b.gy - a.gy;
        const dist = Math.hypot(dx, dy) || 0.01;
        if (dist < MIN_CENTER_DIST) {
          const push = (MIN_CENTER_DIST - dist) * 0.45;
          const px = (dx / dist) * push;
          const py = (dy / dist) * push;
          a.gx = Math.max(a.bandMinX, Math.min(a.bandMaxX, a.gx - px));
          a.gy = Math.max(GLOBAL_Y_MIN, Math.min(GLOBAL_Y_MAX, a.gy - py));
          b.gx = Math.max(b.bandMinX, Math.min(b.bandMaxX, b.gx + px));
          b.gy = Math.max(GLOBAL_Y_MIN, Math.min(GLOBAL_Y_MAX, b.gy + py));
        }
      }
    }
  }

  const layoutNodes: TopologyNode[] = [];
  const nodeMap = new Map<string, TopologyNode>();
  for (const item of placed) {
    const node: TopologyNode = {
      id: item.raw.id,
      label: item.raw.label,
      uri: item.raw.uri,
      layer: item.raw.layer,
      globalPos: { x: Math.round(item.gx), y: Math.round(item.gy) },
      globalRadius: item.radius,
      localPos: { x: Math.round(item.lx), y: Math.round(item.ly) },
      activeColor: LAYER_COLORS[item.raw.layer],
    };
    layoutNodes.push(node);
    nodeMap.set(node.id, node);
  }

  const validEdges: TopologyEdge[] = rawEdges.filter(
    (e) => nodeMap.has(e.from) && nodeMap.has(e.to),
  );
  const validModules: TopologyModule[] = rawModules
    .map((m) => ({
      ...m,
      nodeIds: m.nodeIds.filter((id) => nodeMap.has(id)),
    }))
    .filter((m) => m.nodeIds.length > 0);

  return {
    nodes: layoutNodes,
    edges: validEdges,
    modules: validModules,
  };
}
