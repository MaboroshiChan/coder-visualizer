import type { Point2D, TopologyEdge, TopologyNode } from '../types/neural';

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

/**
 * Steps one frame of Obsidian-style viscous spring-damper physics.
 * Returns true if the simulation is still moving and needs another frame.
 */
export function stepPhysics(
  nodeMap: Map<string, PhysicsNode>,
  links: SpringLink[],
): boolean {
  const nodes = Array.from(nodeMap.values());
  const forces = new Map<string, Point2D>();
  for (const n of nodes) {
    forces.set(n.id, { x: 0, y: 0 });
  }

  // 1. Gentle home-anchor spring so layout remains coherent
  const HOME_K = 0.032;
  for (const n of nodes) {
    if (n.pinned) continue;
    const f = forces.get(n.id)!;
    f.x += (n.homeX - n.x) * HOME_K;
    f.y += (n.homeY - n.y) * HOME_K;
  }

  // 2. Viscous edge springs (creates the Obsidian-like elastic pull on neighbors)
  const LINK_K = 0.16;
  for (const link of links) {
    const a = nodeMap.get(link.from);
    const b = nodeMap.get(link.to);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy) || 0.001;
    const stretch = dist - link.restLength;
    const fx = (dx / dist) * stretch * LINK_K;
    const fy = (dy / dist) * stretch * LINK_K;

    if (!a.pinned) {
      const fa = forces.get(a.id)!;
      fa.x += fx;
      fa.y += fy;
    }
    if (!b.pinned) {
      const fb = forces.get(b.id)!;
      fb.x -= fx;
      fb.y -= fy;
    }
  }

  // 3. Soft short-range repulsion to prevent node overlap
  const REPULSE_DIST = 54;
  const REPULSE_K = 0.25;
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 0.001;
      if (dist < REPULSE_DIST) {
        const push = ((REPULSE_DIST - dist) / REPULSE_DIST) * REPULSE_K * 14;
        const px = (dx / dist) * push;
        const py = (dy / dist) * push;
        if (!a.pinned) {
          const fa = forces.get(a.id)!;
          fa.x -= px;
          fa.y -= py;
        }
        if (!b.pinned) {
          const fb = forces.get(b.id)!;
          fb.x += px;
          fb.y += py;
        }
      }
    }
  }

  // 4. Viscous damping & integration
  const DAMPING = 0.78;
  let maxSpeed = 0;
  let hasPinned = false;

  for (const n of nodes) {
    if (n.pinned) {
      n.vx = 0;
      n.vy = 0;
      hasPinned = true;
      continue;
    }
    const f = forces.get(n.id)!;
    n.vx = (n.vx + f.x) * DAMPING;
    n.vy = (n.vy + f.y) * DAMPING;
    n.x += n.vx;
    n.y += n.vy;

    const spd = Math.hypot(n.vx, n.vy);
    if (spd > maxSpeed) maxSpeed = spd;
  }

  return hasPinned || maxSpeed > 0.06;
}
