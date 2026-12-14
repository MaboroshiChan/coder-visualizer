import type { TopologyEdge, TopologyNode } from '../types/neural';

export interface PhysicsNode {
  id: string;
  x: number;
  y: number;
  homeX: number;
  homeY: number;
  vx: number;
  vy: number;
  pinned: boolean;
}

export interface SpringLink {
  from: string;
  to: string;
  restLength: number;
}

export function createPhysicsState(
  nodes: TopologyNode[],
  edges: TopologyEdge[],
  isGlobal: boolean,
): { nodeMap: Map<string, PhysicsNode>; links: SpringLink[] } {
  const nodeMap = new Map<string, PhysicsNode>();
  for (const n of nodes) {
    const pt = isGlobal ? n.globalPos : n.localPos;
    nodeMap.set(n.id, {
      id: n.id,
      x: pt.x,
      y: pt.y,
      homeX: pt.x,
      homeY: pt.y,
      vx: 0,
      vy: 0,
      pinned: false,
    });
  }

  const links: SpringLink[] = [];
  for (const e of edges) {
    const a = nodeMap.get(e.from);
    const b = nodeMap.get(e.to);
    if (!a || !b) continue;
    const dx = b.homeX - a.homeX;
    const dy = b.homeY - a.homeY;
    links.push({
      from: e.from,
      to: e.to,
      restLength: Math.hypot(dx, dy) || 120,
    });
  }

  return { nodeMap, links };
}

const HOME_K = 0.032;
const LINK_K = 0.16;
const REPULSE_DIST = 54;
const REPULSE_DIST_SQ = REPULSE_DIST * REPULSE_DIST;
const REPULSE_K = 0.25;
const REPULSE_FACTOR = REPULSE_K * 14;
const DAMPING = 0.78;
const STOP_SPEED = 0.06;

const CELL_SIZE = REPULSE_DIST;
const SPATIAL_HASH_THRESHOLD = 48;
const CELL_BIAS = 1 << 24;
const CELL_STRIDE = 1 << 25;
const CELL_MIN = -CELL_BIAS;
const CELL_MAX = CELL_BIAS - 1;

// Reusable synchronous scratch buffers to eliminate per-frame heap allocations.
let scratchNodes: (PhysicsNode | undefined)[] = [];
let scratchFx = new Float64Array(64);
let scratchFy = new Float64Array(64);
let cellNext = new Int32Array(64);
const indexById = new Map<string, number>();
const cellHeads = new Map<number, number>();

function ensureCapacity(n: number): void {
  if (n <= scratchFx.length) return;
  let cap = scratchFx.length || 64;
  while (cap < n) cap *= 2;
  scratchFx = new Float64Array(cap);
  scratchFy = new Float64Array(cap);
  cellNext = new Int32Array(cap);
}

function clampCell(c: number): number {
  if (c < CELL_MIN) return CELL_MIN;
  if (c > CELL_MAX) return CELL_MAX;
  return c;
}

function cellKey(cx: number, cy: number): number {
  return (cx + CELL_BIAS) * CELL_STRIDE + (cy + CELL_BIAS);
}

function applyPairRepulsion(i: number, j: number): void {
  const a = scratchNodes[i]!;
  const b = scratchNodes[j]!;
  if (a.pinned && b.pinned) return;

  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const distSq = dx * dx + dy * dy;
  if (distSq >= REPULSE_DIST_SQ || distSq === 0) return;

  const dist = Math.sqrt(distSq);
  const scale = ((REPULSE_DIST - dist) / (REPULSE_DIST * dist)) * REPULSE_FACTOR;
  const px = dx * scale;
  const py = dy * scale;

  if (!a.pinned) {
    scratchFx[i] -= px;
    scratchFy[i] -= py;
  }
  if (!b.pinned) {
    scratchFx[j] += px;
    scratchFy[j] += py;
  }
}

function applyPairwiseRepulsion(count: number): void {
  for (let i = 0; i < count; i++) {
    for (let j = i + 1; j < count; j++) {
      applyPairRepulsion(i, j);
    }
  }
}

function applySpatialHashRepulsion(count: number): void {
  cellHeads.clear();

  // Incremental grid insertion guarantees each unordered pair {i, j} within
  // REPULSE_DIST (= CELL_SIZE) is visited exactly once without duplicate checks.
  for (let i = 0; i < count; i++) {
    const a = scratchNodes[i]!;
    if (!Number.isFinite(a.x) || !Number.isFinite(a.y)) continue;

    const cx = clampCell(Math.floor(a.x / CELL_SIZE));
    const cy = clampCell(Math.floor(a.y / CELL_SIZE));

    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        let j = cellHeads.get(cellKey(cx + ox, cy + oy));
        while (j !== undefined && j !== -1) {
          applyPairRepulsion(i, j);
          j = cellNext[j];
        }
      }
    }

    const key = cellKey(cx, cy);
    const prevHead = cellHeads.get(key);
    cellNext[i] = prevHead === undefined ? -1 : prevHead;
    cellHeads.set(key, i);
  }
}

/**
 * Steps one frame of Obsidian-style viscous spring-damper physics.
 * Returns true if the simulation is still moving and needs another frame.
 */
export function stepPhysics(
  nodeMap: Map<string, PhysicsNode>,
  links: SpringLink[],
): boolean {
  const count = nodeMap.size;
  if (count === 0) return false;

  ensureCapacity(count);
  indexById.clear();

  let idx = 0;
  for (const n of nodeMap.values()) {
    scratchNodes[idx] = n;
    scratchFx[idx] = 0;
    scratchFy[idx] = 0;
    indexById.set(n.id, idx);
    idx++;
  }

  // 1. Gentle home-anchor spring so layout remains coherent
  for (let i = 0; i < count; i++) {
    const n = scratchNodes[i]!;
    if (n.pinned) continue;
    scratchFx[i] += (n.homeX - n.x) * HOME_K;
    scratchFy[i] += (n.homeY - n.y) * HOME_K;
  }

  // 2. Viscous edge springs (creates the Obsidian-like elastic pull on neighbors)
  for (let k = 0; k < links.length; k++) {
    const link = links[k];
    const ai = indexById.get(link.from);
    const bi = indexById.get(link.to);
    if (ai === undefined || bi === undefined) continue;

    const a = scratchNodes[ai]!;
    const b = scratchNodes[bi]!;
    if (a.pinned && b.pinned) continue;

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy) || 0.001;
    const stretch = dist - link.restLength;
    const fx = (dx / dist) * stretch * LINK_K;
    const fy = (dy / dist) * stretch * LINK_K;

    if (!a.pinned) {
      scratchFx[ai] += fx;
      scratchFy[ai] += fy;
    }
    if (!b.pinned) {
      scratchFx[bi] -= fx;
      scratchFy[bi] -= fy;
    }
  }

  // 3. Soft short-range repulsion to prevent node overlap
  if (count <= SPATIAL_HASH_THRESHOLD) {
    applyPairwiseRepulsion(count);
  } else {
    applySpatialHashRepulsion(count);
  }

  // 4. Viscous damping & integration
  let maxSpeed = 0;
  let hasPinned = false;

  for (let i = 0; i < count; i++) {
    const n = scratchNodes[i]!;
    scratchNodes[i] = undefined;

    if (n.pinned) {
      n.vx = 0;
      n.vy = 0;
      hasPinned = true;
      continue;
    }

    n.vx = (n.vx + scratchFx[i]) * DAMPING;
    n.vy = (n.vy + scratchFy[i]) * DAMPING;
    n.x += n.vx;
    n.y += n.vy;

    const spd = Math.hypot(n.vx, n.vy);
    if (spd > maxSpeed) maxSpeed = spd;
  }

  indexById.clear();
  cellHeads.clear();

  return hasPinned || maxSpeed > STOP_SPEED;
}
