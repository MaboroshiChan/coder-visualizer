import type { ActionHop, NeuralAction, Point2D } from '../types/neural';

export interface CubicBezier {
  p0: Point2D;
  p1: Point2D;
  p2: Point2D;
  p3: Point2D;
}

export type HopPhase = 'dormant' | 'firing' | 'fired';

export interface HopDischargeState {
  hop: ActionHop;
  phase: HopPhase;
  /** 0..1 progress along the axon */
  progress: number;
}

export type NodePhase = 'dormant' | 'depolarizing' | 'fired';

export interface NodeDischargeState {
  phase: NodePhase;
  /** 1 -> 0 decay over 520ms after arrival */
  flashIntensity: number;
  /** 0 -> 1 shockwave expansion progress */
  rippleProgress: number;
  isErrorOrigin: boolean;
}

export interface DischargeSnapshot {
  isComplete: boolean;
  totalWaveMs: number;
  rootState: NodeDischargeState;
  hopStates: Map<string, HopDischargeState>;
  nodeStates: Map<string, NodeDischargeState>;
}

const FLASH_DURATION_MS = 560;

export function makeAxonBezier(from: Point2D, to: Point2D): CubicBezier {
  const dx = to.x - from.x;
  return {
    p0: from,
    p1: { x: from.x + dx * 0.48, y: from.y },
    p2: { x: to.x - dx * 0.45, y: to.y },
    p3: to,
  };
}

export function bezierToSvgPath(b: CubicBezier): string {
  return `M ${b.p0.x.toFixed(2)} ${b.p0.y.toFixed(2)} C ${b.p1.x.toFixed(2)} ${b.p1.y.toFixed(2)}, ${b.p2.x.toFixed(2)} ${b.p2.y.toFixed(2)}, ${b.p3.x.toFixed(2)} ${b.p3.y.toFixed(2)}`;
}

function lerpPt(a: Point2D, b: Point2D, t: number): Point2D {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  };
}

export function sampleCubicBezier(b: CubicBezier, t: number): Point2D {
  const u = Math.max(0, Math.min(1, t));
  const q0 = lerpPt(b.p0, b.p1, u);
  const q1 = lerpPt(b.p1, b.p2, u);
  const q2 = lerpPt(b.p2, b.p3, u);
  const r0 = lerpPt(q0, q1, u);
  const r1 = lerpPt(q1, q2, u);
  return lerpPt(r0, r1, u);
}

/**
 * Returns the tangent vector of a cubic Bezier at parameter t.
 */
export function sampleCubicBezierTangent(b: CubicBezier, t: number): Point2D {
  const u = Math.max(0, Math.min(1, t));
  const omt = 1 - u;
  const dx =
    3 * omt * omt * (b.p1.x - b.p0.x) +
    6 * omt * u * (b.p2.x - b.p1.x) +
    3 * u * u * (b.p3.x - b.p2.x);
  const dy =
    3 * omt * omt * (b.p1.y - b.p0.y) +
    6 * omt * u * (b.p2.y - b.p1.y) +
    3 * u * u * (b.p3.y - b.p2.y);
  return { x: dx, y: dy };
}

/**
 * Approximates the arc length of a cubic Bezier in SVG user units.
 */
export function estimateCubicBezierLength(b: CubicBezier, steps = 12): number {
  let len = 0;
  let prev = b.p0;
  for (let i = 1; i <= steps; i++) {
    const pt = sampleCubicBezier(b, i / steps);
    len += Math.hypot(pt.x - prev.x, pt.y - prev.y);
    prev = pt;
  }
  return len;
}

/**
 * Splits a cubic Bezier at parameter t (De Casteljau) and returns [left, right].
 */
function splitBezierAt(b: CubicBezier, t: number): [CubicBezier, CubicBezier] {
  const u = Math.max(0, Math.min(1, t));
  const q0 = lerpPt(b.p0, b.p1, u);
  const q1 = lerpPt(b.p1, b.p2, u);
  const q2 = lerpPt(b.p2, b.p3, u);
  const r0 = lerpPt(q0, q1, u);
  const r1 = lerpPt(q1, q2, u);
  const s = lerpPt(r0, r1, u);
  return [
    { p0: b.p0, p1: q0, p2: r0, p3: s },
    { p0: s, p1: r1, p2: q2, p3: b.p3 },
  ];
}

/**
 * Extracts exact sub-segment [tStart, tEnd] of a cubic Bezier for comet tails and partial beams.
 */
export function sliceCubicBezier(b: CubicBezier, tStart: number, tEnd: number): CubicBezier {
  const start = Math.max(0, Math.min(1, tStart));
  const end = Math.max(start, Math.min(1, tEnd));
  if (start <= 0.0001) {
    return splitBezierAt(b, end)[0];
  }
  const [, right] = splitBezierAt(b, start);
  const remappedEnd = end >= 0.9999 ? 1 : (end - start) / (1 - start);
  return splitBezierAt(right, remappedEnd)[0];
}

function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

export function getActionWaveDurationMs(action: NeuralAction): number {
  const maxEnd = action.hops.reduce((acc, h) => Math.max(acc, h.startMs + h.durationMs), 0);
  return maxEnd + FLASH_DURATION_MS;
}

export function computeDischargeSnapshot(action: NeuralAction, elapsedMs: number): DischargeSnapshot {
  const hopStates = new Map<string, HopDischargeState>();
  const arrivalByNode = new Map<string, number>();

  for (const hop of action.hops) {
    if (elapsedMs < hop.startMs) {
      hopStates.set(hop.id, { hop, phase: 'dormant', progress: 0 });
    } else if (elapsedMs < hop.startMs + hop.durationMs) {
      const raw = (elapsedMs - hop.startMs) / hop.durationMs;
      hopStates.set(hop.id, { hop, phase: 'firing', progress: easeInOutQuad(raw) });
    } else {
      hopStates.set(hop.id, { hop, phase: 'fired', progress: 1 });
      const prevArrival = arrivalByNode.get(hop.to);
      const arrival = hop.startMs + hop.durationMs;
      if (prevArrival === undefined || arrival < prevArrival) {
        arrivalByNode.set(hop.to, arrival);
      }
    }
  }

  const nodeStates = new Map<string, NodeDischargeState>();
  for (const [nodeId, arrivalMs] of arrivalByNode.entries()) {
    const dt = elapsedMs - arrivalMs;
    const isErrNode = action.status === 'error' && action.errorNodeId === nodeId;
    if (dt < FLASH_DURATION_MS) {
      const p = Math.max(0, Math.min(1, dt / FLASH_DURATION_MS));
      nodeStates.set(nodeId, {
        phase: 'depolarizing',
        flashIntensity: 1 - p,
        rippleProgress: p,
        isErrorOrigin: isErrNode,
      });
    } else {
      nodeStates.set(nodeId, {
        phase: 'fired',
        flashIntensity: 0,
        rippleProgress: 1,
        isErrorOrigin: isErrNode,
      });
    }
  }

  const rootDt = Math.max(0, elapsedMs);
  const rootFlash = rootDt < FLASH_DURATION_MS ? 1 - rootDt / FLASH_DURATION_MS : 0;
  const rootState: NodeDischargeState = {
    phase: rootDt < FLASH_DURATION_MS ? 'depolarizing' : 'fired',
    flashIntensity: rootFlash,
    rippleProgress: Math.min(1, rootDt / FLASH_DURATION_MS),
    isErrorOrigin: action.status === 'error',
  };

  const totalWaveMs = getActionWaveDurationMs(action);
  return {
    isComplete: elapsedMs >= totalWaveMs,
    totalWaveMs,
    rootState,
    hopStates,
    nodeStates,
  };
}
