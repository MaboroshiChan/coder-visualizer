import { existsSync, readFileSync } from 'node:fs';
import type {
  ActionHop,
  NeuralAction,
  NodeTraceDetail,
  TopologyNode,
} from '../types.ts';

interface TracingSpanRef {
  id?: string | number;
  name?: string;
}

interface TracingJsonEvent {
  timestamp?: string;
  level?: string;
  target?: string;
  span?: TracingSpanRef;
  spans?: TracingSpanRef[];
  fields?: Record<string, unknown>;
}

function matchTargetNode(target: string, spanName: string | undefined, nodes: TopologyNode[]): TopologyNode | undefined {
  const hay = `${target} ${spanName ?? ''}`.toLowerCase().replace(/-/g, '_');
  return (
    nodes.find((n) => hay.includes(n.label.toLowerCase().replace(/-/g, '_'))) ??
    nodes.find((n) => {
      const seg = n.label.split('::')[0].toLowerCase().replace(/-/g, '_');
      return seg.length >= 2 && hay.includes(seg);
    })
  );
}

/**
 * Converts `tracing-subscriber` JSON lines (.jsonl) into NeuralAction traces.
 * Consecutive matched events within a trace stream are chained as hops, and
 * `ERROR` level events mark the failing node lockpoint.
 */
export function buildTracingActions(
  jsonlPath: string,
  nodes: TopologyNode[],
): NeuralAction[] {
  if (!existsSync(jsonlPath) || nodes.length === 0) return [];

  const lines = readFileSync(jsonlPath, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const events: TracingJsonEvent[] = [];
  for (const line of lines) {
    try {
      events.push(JSON.parse(line) as TracingJsonEvent);
    } catch {
      // Ignore non-JSON lines (e.g. Cargo compiler/test runner banner lines)
    }
  }
  if (events.length === 0) return [];

  const matchedSteps: Array<{ node: TopologyNode; event: TracingJsonEvent; ms: number }> = [];
  let baseEpochMs: number | null = null;

  for (const ev of events) {
    const target = ev.target ?? '';
    const spanName = ev.span?.name ?? ev.spans?.[ev.spans.length - 1]?.name;
    const node = matchTargetNode(target, spanName, nodes);
    if (!node) continue;

    const parsedMs = ev.timestamp ? Date.parse(ev.timestamp) : NaN;
    if (baseEpochMs === null && Number.isFinite(parsedMs)) {
      baseEpochMs = parsedMs;
    }
    const relMs =
      baseEpochMs !== null && Number.isFinite(parsedMs)
        ? Math.max(0, parsedMs - baseEpochMs)
        : matchedSteps.length * 140;

    matchedSteps.push({ node, event: ev, ms: relMs });
  }

  if (matchedSteps.length === 0) return [];

  const first = matchedSteps[0];
  const hops: ActionHop[] = [
    {
      id: 'tr_root',
      from: 'ROOT',
      to: first.node.id,
      startMs: 0,
      durationMs: 120,
      payloadType: first.event.span?.name ?? 'tracing::root',
    },
  ];

  const nodeDetails: Record<string, NodeTraceDetail> = {};
  let cursorMs = 120;
  let errorNodeId: string | undefined;
  let errorMessage: string | undefined;

  for (let i = 0; i < matchedSteps.length; i++) {
    const curr = matchedSteps[i];
    const isErr = curr.event.level?.toUpperCase() === 'ERROR';
    const msg = String(curr.event.fields?.message ?? curr.event.span?.name ?? 'event');

    if (isErr && !errorNodeId) {
      errorNodeId = curr.node.id;
      errorMessage = msg;
    }

    const existing = nodeDetails[curr.node.id];
    const logs = existing ? [...existing.logs] : [];
    logs.push(`[${curr.event.level ?? 'INFO'}] ${curr.event.target ?? ''}: ${msg}`);

    nodeDetails[curr.node.id] = {
      inType: curr.event.span?.name ?? 'TracingSpan',
      outType: isErr ? `Err(${msg.slice(0, 32)})` : 'TracingEvent',
      durationMs: 140,
      logs,
    };

    if (i > 0) {
      const prev = matchedSteps[i - 1];
      if (prev.node.id !== curr.node.id) {
        const dt = Math.max(120, Math.min(480, curr.ms - prev.ms || 160));
        hops.push({
          id: `tr_${i}`,
          from: prev.node.id,
          to: curr.node.id,
          startMs: cursorMs,
          durationMs: dt,
          payloadType: isErr ? `Err(${msg.slice(0, 24)})` : curr.event.span?.name ?? 'span',
          isError: isErr || undefined,
        });
        cursorMs += dt;
      }
    }
  }

  return [
    {
      id: 'act_trace_1',
      logNumber: 401,
      domain: first.node.label,
      title: 'Tracing JSON Replay',
      shortTitle: 'Tracing Replay',
      triggerSource: jsonlPath,
      timestamp: first.event.timestamp ?? '00:00:00.000',
      status: errorNodeId ? 'error' : 'ok',
      totalMs: cursorMs + 120,
      globalOriginY: first.node.globalPos.y,
      localRootY: first.node.localPos.y,
      signalColor: errorNodeId ? '#ef4444' : '#34d399',
      errorNodeId,
      errorMessage,
      hops,
      nodeDetails,
    },
  ];
}
