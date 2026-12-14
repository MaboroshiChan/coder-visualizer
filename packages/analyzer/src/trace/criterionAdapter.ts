import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ActionHop,
  NeuralAction,
  NodeTraceDetail,
  TopologyNode,
} from '../types.ts';

interface CriterionEstimates {
  mean?: { point_estimate?: number };
  median?: { point_estimate?: number };
}

interface CriterionBenchmarkMeta {
  group_id?: string;
  function_id?: string | null;
  full_id?: string;
}

export interface BenchmarkMeasurement {
  fullId: string;
  groupId: string;
  functionId: string;
  meanNs: number;
  medianNs: number;
}

function walkCriterionNewDirs(dir: string): string[] {
  const results: string[] = [];
  if (!existsSync(dir)) return results;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const full = join(dir, entry.name);
    if (entry.name === 'new' && existsSync(join(full, 'estimates.json'))) {
      results.push(full);
    } else if (entry.name !== 'report') {
      results.push(...walkCriterionNewDirs(full));
    }
  }
  return results;
}

export function loadCriterionMeasurements(criterionDir: string): BenchmarkMeasurement[] {
  const newDirs = walkCriterionNewDirs(criterionDir);
  const out: BenchmarkMeasurement[] = [];

  for (const newDir of newDirs) {
    try {
      const est = JSON.parse(readFileSync(join(newDir, 'estimates.json'), 'utf8')) as CriterionEstimates;
      const metaPath = join(newDir, 'benchmark.json');
      const meta = existsSync(metaPath)
        ? (JSON.parse(readFileSync(metaPath, 'utf8')) as CriterionBenchmarkMeta)
        : {};
      const meanNs = est.mean?.point_estimate ?? 0;
      const medianNs = est.median?.point_estimate ?? meanNs;
      if (meanNs <= 0) continue;

      const groupId = meta.group_id ?? 'bench';
      const functionId = meta.function_id ?? groupId;
      out.push({
        fullId: meta.full_id ?? `${groupId}/${functionId}`,
        groupId,
        functionId,
        meanNs,
        medianNs,
      });
    } catch {
      // Skip partial/malformed benchmark outputs
    }
  }
  return out;
}

function formatNs(ns: number): string {
  if (ns >= 1_000_000) return `${(ns / 1_000_000).toFixed(2)} ms`;
  if (ns >= 1_000) return `${(ns / 1_000).toFixed(2)} µs`;
  return `${ns.toFixed(1)} ns`;
}

function matchBenchmarkNode(m: BenchmarkMeasurement, nodes: TopologyNode[]): TopologyNode | undefined {
  const hay = m.fullId.toLowerCase();
  return (
    nodes.find((n) => hay.includes(n.label.toLowerCase())) ??
    nodes.find((n) => {
      const parts = n.label.toLowerCase().split('::');
      return parts.some((p) => p.length >= 3 && hay.includes(p));
    })
  );
}

/**
 * Converts Criterion `estimates.json` benchmark results into scaled playable
 * NeuralActions, preserving true nanosecond timings in logs & payloadType.
 */
export function buildCriterionActions(
  criterionDir: string,
  nodes: TopologyNode[],
): NeuralAction[] {
  const measurements = loadCriterionMeasurements(criterionDir);
  if (measurements.length === 0 || nodes.length === 0) return [];

  // Group measurements by Criterion groupId
  const groups = new Map<string, BenchmarkMeasurement[]>();
  for (const m of measurements) {
    const list = groups.get(m.groupId) ?? [];
    list.push(m);
    groups.set(m.groupId, list);
  }

  const benchRoot =
    nodes.find((n) => n.label.includes('benchmarks') || n.layer === 'ui') ?? nodes[0];

  const actions: NeuralAction[] = [];
  let idx = 0;

  for (const [groupId, items] of groups.entries()) {
    const hops: ActionHop[] = [];
    const nodeDetails: Record<string, NodeTraceDetail> = {};

    const entryDur = 120;
    hops.push({
      id: `cb_root_${idx}`,
      from: 'ROOT',
      to: benchRoot.id,
      startMs: 0,
      durationMs: entryDur,
      payloadType: `Criterion::${groupId}`,
    });
    nodeDetails[benchRoot.id] = {
      inType: 'Criterion::Harness',
      outType: `${items.length} benchmarks`,
      durationMs: entryDur,
      logs: [`[CRITERION] Group: ${groupId}`, `Measurements: ${items.length}`],
    };

    // Scale sub-microsecond/microsecond timings into visible 140..600ms wave durations
    const maxNs = Math.max(...items.map((m) => m.meanNs), 1);
    let cursorMs = entryDur;
    let prevNodeId = benchRoot.id;

    items.slice(0, 8).forEach((m, mIdx) => {
      const matched = matchBenchmarkNode(m, nodes) ?? nodes[(idx + mIdx + 1) % nodes.length];
      if (matched.id === prevNodeId) return;

      const visualMs = Math.round(140 + (m.meanNs / maxNs) * 420);
      hops.push({
        id: `cb_${idx}_${mIdx}`,
        from: prevNodeId,
        to: matched.id,
        startMs: cursorMs,
        durationMs: visualMs,
        payloadType: `${m.functionId} (${formatNs(m.meanNs)})`,
      });

      const existing = nodeDetails[matched.id];
      const logs = existing ? [...existing.logs] : [];
      logs.push(`[CRITERION] ${m.fullId}: mean=${formatNs(m.meanNs)}, median=${formatNs(m.medianNs)}`);

      nodeDetails[matched.id] = {
        inType: 'BenchBatch',
        outType: `Mean(${formatNs(m.meanNs)})`,
        durationMs: visualMs,
        logs,
      };

      cursorMs += Math.round(visualMs * 0.75);
      prevNodeId = matched.id;
    });

    actions.push({
      id: `act_bench_${idx + 1}`,
      logNumber: 301 + idx,
      domain: groupId,
      title: `Bench: ${groupId}`,
      shortTitle: groupId,
      triggerSource: 'criterion/estimates.json',
      timestamp: `00:00:0${idx + 1}.000`,
      status: 'ok',
      totalMs: cursorMs + 120,
      globalOriginY: benchRoot.globalPos.y,
      localRootY: benchRoot.localPos.y,
      signalColor: '#22d3ee',
      hops,
      nodeDetails,
    });
    idx++;
  }

  return actions;
}
