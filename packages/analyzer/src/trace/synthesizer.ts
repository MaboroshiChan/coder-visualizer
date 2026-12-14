import type { LineCallHit } from '../rust/lineCallAnalyzer.ts';
import type {
  ActionHop,
  CodeExecutionStep,
  NeuralAction,
  NodeTraceDetail,
  TopologyEdge,
  TopologyNode,
} from '../types.ts';

const SIGNAL_PALETTE = ['#38bdf8', '#22d3ee', '#34d399', '#f59e0b', '#a78bfa', '#38bdf8'];

function shortDomainLabel(label: string): string {
  const parts = label.split('::');
  return parts[parts.length - 1] || label;
}

function collectReachableTree(
  startId: string,
  adj: Map<string, string[]>,
  maxNodes = 24,
): Array<{ from: string; to: string; depth: number }> {
  const visited = new Set<string>([startId]);
  const queue: Array<{ id: string; depth: number }> = [{ id: startId, depth: 1 }];
  const treeEdges: Array<{ from: string; to: string; depth: number }> = [];

  while (queue.length > 0 && visited.size < maxNodes) {
    const curr = queue.shift()!;
    const neighbors = adj.get(curr.id) ?? [];
    for (const next of neighbors) {
      if (visited.has(next)) continue;
      visited.add(next);
      treeEdges.push({ from: curr.id, to: next, depth: curr.depth + 1 });
      queue.push({ id: next, depth: curr.depth + 1 });
      if (visited.size >= maxNodes) break;
    }
  }
  return treeEdges;
}

function distributedY(idx: number, total: number, fallbackY: number): number {
  if (total <= 1) return fallbackY;
  const minY = 64;
  const maxY = 456;
  return Math.round(minY + (idx / (total - 1)) * (maxY - minY));
}

function buildLineCallActions(
  nodes: TopologyNode[],
  lineCallsByNode: Map<string, LineCallHit[]>,
  executionOrderByNode: Map<string, string[]> | undefined,
  maxActions: number,
): NeuralAction[] {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  const fnGroups: Array<{
    entryNode: TopologyNode;
    fnName: string;
    orderRank: number;
    hits: LineCallHit[];
    distinctTargets: string[];
  }> = [];

  for (const [nodeId, hits] of lineCallsByNode.entries()) {
    const entryNode = nodeMap.get(nodeId);
    if (!entryNode) continue;

    const explicitOrder = executionOrderByNode?.get(nodeId) ?? [];
    const orderIndex = new Map(explicitOrder.map((name, i) => [name, i]));

    const byFn = new Map<string, LineCallHit[]>();
    for (const hit of hits) {
      if (!nodeMap.has(hit.targetNodeId)) continue;
      const list = byFn.get(hit.fnName) ?? [];
      list.push(hit);
      byFn.set(hit.fnName, list);
    }

    for (const [fnName, fnHits] of byFn.entries()) {
      const distinctTargets: string[] = [];
      const seen = new Set<string>();
      for (const h of fnHits) {
        if (!seen.has(h.targetNodeId)) {
          seen.add(h.targetNodeId);
          distinctTargets.push(h.targetNodeId);
        }
      }
      const inExplicitOrder = orderIndex.has(fnName);
      if (explicitOrder.length > 0 && !inExplicitOrder) continue;
      if (inExplicitOrder || distinctTargets.length >= 2 || (entryNode.layer === 'ui' && distinctTargets.length >= 1)) {
        fnGroups.push({
          entryNode,
          fnName,
          orderRank: inExplicitOrder ? orderIndex.get(fnName)! : Number.MAX_SAFE_INTEGER,
          hits: fnHits,
          distinctTargets,
        });
      }
    }
  }

  if (fnGroups.length === 0) return [];

  // When entry-layer (ui) functions exist, focus the execution sequence on them
  // instead of mixing in internal library helpers.
  const entryOnly = fnGroups.filter((g) => g.entryNode.layer === 'ui');
  const activeGroups = entryOnly.length > 0 ? entryOnly : fnGroups;

  // Group by entry file first, then preserve explicit execution order (criterion_group!)
  activeGroups.sort((a, b) => {
    if (a.entryNode.id !== b.entryNode.id) {
      return a.entryNode.label.localeCompare(b.entryNode.label);
    }
    const aOrdered = a.orderRank !== Number.MAX_SAFE_INTEGER;
    const bOrdered = b.orderRank !== Number.MAX_SAFE_INTEGER;
    if (aOrdered && bOrdered) return a.orderRank - b.orderRank;
    if (aOrdered !== bOrdered) return aOrdered ? -1 : 1;
    return b.distinctTargets.length * 10 + b.hits.length - (a.distinctTargets.length * 10 + a.hits.length);
  });

  const hasExplicit = activeGroups.some((g) => g.orderRank !== Number.MAX_SAFE_INTEGER);
  const selected = activeGroups.slice(0, hasExplicit ? Math.max(maxActions, 16) : maxActions);
  const actions: NeuralAction[] = [];

  selected.forEach((group, idx) => {
    const { entryNode, fnName, hits, distinctTargets } = group;
    const hops: ActionHop[] = [];
    const nodeDetails: Record<string, NodeTraceDetail> = {};
    const hopIdByTarget = new Map<string, string>();

    const rootDur = 120;
    hops.push({
      id: `fn_root_${idx}`,
      from: 'ROOT',
      to: entryNode.id,
      startMs: 0,
      durationMs: rootDur,
      payloadType: `fn ${fnName}()`,
    });

    const hitsByTarget = new Map<string, LineCallHit[]>();
    for (const h of hits) {
      const list = hitsByTarget.get(h.targetNodeId) ?? [];
      list.push(h);
      hitsByTarget.set(h.targetNodeId, list);
    }

    nodeDetails[entryNode.id] = {
      inType: `fn ${fnName}()`,
      outType: `${distinctTargets.length} modules (${hits.length} line hits)`,
      durationMs: rootDur,
      logs: hits.slice(0, 16).map((h) => `L${h.line}${h.viaFn ? ` (${h.viaFn})` : ''} -> ${h.targetLabel}: ${h.symbol}`),
    };

    let cursorMs = rootDur;
    let maxEndMs = rootDur;

    distinctTargets.forEach((targetId, tIdx) => {
      const targetNode = nodeMap.get(targetId)!;
      const targetHits = hitsByTarget.get(targetId) ?? [];
      const dur = 140 + Math.min(240, targetHits.length * 25);
      const startMs = cursorMs;
      const endMs = startMs + dur;
      if (endMs > maxEndMs) maxEndMs = endMs;

      const hopId = `fn_${idx}_${tIdx}`;
      hopIdByTarget.set(targetId, hopId);

      const firstSym = targetHits[0]?.symbol ?? targetNode.label;
      hops.push({
        id: hopId,
        from: entryNode.id,
        to: targetId,
        startMs,
        durationMs: dur,
        payloadType: targetHits.length > 1 ? `${firstSym} (+${targetHits.length - 1})` : firstSym,
      });

      nodeDetails[targetId] = {
        inType: `${fnName}::Call`,
        outType: `${targetHits.length} call sites`,
        durationMs: dur,
        logs: targetHits
          .slice(0, 16)
          .map((h) => `L${h.line} [${h.viaFn ? `${fnName} -> ${h.viaFn}` : fnName}] ${h.code}`),
      };

      cursorMs += 65;
    });

    const codeSteps: CodeExecutionStep[] = hits.map((h, sIdx) => ({
      id: `step_${idx}_${sIdx}`,
      line: h.line,
      fnName: h.viaFn ?? h.fnName,
      code: h.code,
      symbol: h.symbol,
      targetNodeId: h.targetNodeId,
      targetLabel: h.targetLabel,
      hopId: hopIdByTarget.get(h.targetNodeId),
    }));

    const originY = distributedY(idx, selected.length, entryNode.globalPos.y);
    actions.push({
      id: `act_fn_${idx + 1}`,
      logNumber: 201 + idx,
      domain: shortDomainLabel(entryNode.label),
      title: `${entryNode.label} :: ${fnName}()`,
      shortTitle: fnName,
      triggerSource: entryNode.uri,
      timestamp: `00:00:${String(idx + 1).padStart(2, '0')}.000`,
      status: 'ok',
      totalMs: maxEndMs,
      globalOriginY: originY,
      localRootY: entryNode.localPos.y,
      signalColor: SIGNAL_PALETTE[idx % SIGNAL_PALETTE.length],
      hops,
      codeSteps,
      nodeDetails,
    });
  });

  return actions;
}

/**
 * Synthesizes representative NeuralAction traces along real static dependency
 * paths (or per-function line-level call hits when available).
 */
export function synthesizeStaticActions(
  nodes: TopologyNode[],
  edges: TopologyEdge[],
  options: {
    lineCallsByNode?: Map<string, LineCallHit[]>;
    executionOrderByNode?: Map<string, string[]>;
    maxActions?: number;
    maxNodesPerAction?: number;
  } = {},
): NeuralAction[] {
  if (nodes.length === 0) return [];

  const maxActions = options.maxActions ?? 6;
  const maxNodesPerAction = options.maxNodesPerAction ?? 24;

  if (options.lineCallsByNode && options.lineCallsByNode.size > 0) {
    const fnActions = buildLineCallActions(
      nodes,
      options.lineCallsByNode,
      options.executionOrderByNode,
      maxActions,
    );
    if (fnActions.length > 0) return fnActions;
  }

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const adj = new Map<string, string[]>();
  const inDeg = new Map<string, number>();

  for (const n of nodes) {
    adj.set(n.id, []);
    inDeg.set(n.id, 0);
  }
  for (const e of edges) {
    adj.get(e.from)?.push(e.to);
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
  }

  const connected = nodes.filter((n) => (adj.get(n.id)?.length ?? 0) > 0);
  const pool = connected.length > 0 ? connected : nodes;

  const candidates = [...pool].sort((a, b) => {
    const aScore = (a.layer === 'ui' ? 1000 : 0) + (adj.get(a.id)?.length ?? 0) * 10 - (inDeg.get(a.id) ?? 0);
    const bScore = (b.layer === 'ui' ? 1000 : 0) + (adj.get(b.id)?.length ?? 0) * 10 - (inDeg.get(b.id) ?? 0);
    return bScore - aScore;
  });

  const roots = candidates.slice(0, Math.min(4, candidates.length));
  const actions: NeuralAction[] = [];

  roots.forEach((rootNode, idx) => {
    const treeEdges = collectReachableTree(rootNode.id, adj, maxNodesPerAction);
    const hops: ActionHop[] = [];
    const nodeDetails: Record<string, NodeTraceDetail> = {};

    const rootDur = 140;
    hops.push({
      id: `h_root_${idx}`,
      from: 'ROOT',
      to: rootNode.id,
      startMs: 0,
      durationMs: rootDur,
      payloadType: `Trigger -> ${rootNode.label}`,
    });

    nodeDetails[rootNode.id] = {
      inType: 'EntrySignal',
      outType: `${rootNode.label}::Context`,
      durationMs: rootDur,
      logs: [
        `[STATIC] Entry node ${rootNode.label} (${rootNode.uri})`,
        `Outgoing dependencies: ${adj.get(rootNode.id)?.length ?? 0}`,
      ],
    };

    const arrivalMs = new Map<string, number>([[rootNode.id, rootDur]]);
    let maxEndMs = rootDur;
    const isSimulatedErr = idx === roots.length - 1 && treeEdges.length >= 2;
    const errTargetId = isSimulatedErr ? treeEdges[treeEdges.length - 1].to : undefined;

    treeEdges.forEach((edge, eIdx) => {
      const startMs = arrivalMs.get(edge.from) ?? rootDur;
      const durationMs = 150 + (eIdx % 3) * 45;
      const endMs = startMs + durationMs;
      arrivalMs.set(edge.to, endMs);
      if (endMs > maxEndMs) maxEndMs = endMs;

      const targetNode = nodeMap.get(edge.to);
      const isErrHop = errTargetId !== undefined && edge.to === errTargetId;

      hops.push({
        id: `h_${idx}_${eIdx}`,
        from: edge.from,
        to: edge.to,
        startMs,
        durationMs,
        payloadType: isErrHop
          ? 'Err(SimulatedFault)'
          : `${edge.from.replace(/^(crate|mod)_/, '')} -> ${targetNode?.label ?? edge.to}`,
        isError: isErrHop || undefined,
      });

      if (targetNode) {
        nodeDetails[targetNode.id] = {
          inType: `${nodeMap.get(edge.from)?.label ?? edge.from}::Call`,
          outType: isErrHop ? 'Result::Err(SimulatedFault)' : 'Result::Ok(())',
          durationMs,
          logs: [
            `[STATIC] Traversed edge from ${nodeMap.get(edge.from)?.label ?? edge.from}`,
            `Target URI: ${targetNode.uri}`,
            isErrHop
              ? 'ERR: Simulated fault lockpoint for static smoke test'
              : 'OK: Static dependency hop synthesized',
          ],
        };
      }
    });

    const originY = distributedY(idx, roots.length, rootNode.globalPos.y);
    actions.push({
      id: `act_static_${idx + 1}`,
      logNumber: 201 + idx,
      domain: shortDomainLabel(rootNode.label),
      title: `${rootNode.label} Dependency Flow`,
      shortTitle: rootNode.label,
      triggerSource: rootNode.uri,
      timestamp: `00:00:0${idx + 1}.000`,
      status: isSimulatedErr ? 'error' : 'ok',
      totalMs: maxEndMs,
      globalOriginY: originY,
      localRootY: rootNode.localPos.y,
      signalColor: isSimulatedErr ? '#ef4444' : SIGNAL_PALETTE[idx % SIGNAL_PALETTE.length],
      errorNodeId: errTargetId,
      errorMessage: isSimulatedErr
        ? `Simulated fault at ${nodeMap.get(errTargetId!)?.label ?? errTargetId} (replace with --trace or --criterion for real telemetry)`
        : undefined,
      hops,
      nodeDetails,
    });
  });

  return actions;
}
