import type { Point2D } from '../types/neural';

export interface HullCircle {
  x: number;
  y: number;
  r: number;
}

export interface ModuleHullResult {
  path: string;
  topX: number;
  minY: number;
  maxY: number;
  minX: number;
  maxX: number;
}

function cross(o: Point2D, a: Point2D, b: Point2D): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function convexHull(points: Point2D[]): Point2D[] {
  if (points.length <= 2) return points;
  const sorted = [...points].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  const lower: Point2D[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Point2D[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

function smoothClosedSpline(pts: Point2D[]): string {
  const n = pts.length;
  if (n < 3) return '';
  const startMidX = (pts[n - 1].x + pts[0].x) / 2;
  const startMidY = (pts[n - 1].y + pts[0].y) / 2;
  let d = `M ${startMidX.toFixed(1)} ${startMidY.toFixed(1)}`;
  for (let i = 0; i < n; i++) {
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const midX = (curr.x + next.x) / 2;
    const midY = (curr.y + next.y) / 2;
    d += ` Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${midX.toFixed(1)} ${midY.toFixed(1)}`;
  }
  return `${d} Z`;
}

/**
 * Computes a silky-smooth padded convex hull envelope around a set of circular nodes.
 * Uniformly handles 1 node (circle), 2 nodes (capsule), and N nodes (organic rounded hull).
 */
export function buildModuleHull(circles: HullCircle[], pad: number, bottomPadExtra = 10): ModuleHullResult | null {
  if (circles.length === 0) return null;

  const SAMPLES = 16;
  const samples: Point2D[] = [];

  for (const c of circles) {
    const rx = c.r + pad;
    const ryTop = c.r + pad;
    const ryBottom = c.r + pad + bottomPadExtra;
    for (let i = 0; i < SAMPLES; i++) {
      const angle = (i / SAMPLES) * Math.PI * 2;
      const sinA = Math.sin(angle);
      const ry = sinA > 0 ? ryBottom : ryTop;
      samples.push({
        x: c.x + Math.cos(angle) * rx,
        y: c.y + sinA * ry,
      });
    }
  }

  const hull = convexHull(samples);
  const path = smoothClosedSpline(hull);
  if (!path) return null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of hull) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  // Average x of vertices right at the top crest for balanced label anchoring
  const topVertices = hull.filter((p) => p.y <= minY + 3);
  const topX =
    topVertices.length > 0
      ? topVertices.reduce((sum, p) => sum + p.x, 0) / topVertices.length
      : (minX + maxX) / 2;

  return { path, topX, minY, maxY, minX, maxX };
}
