import type { AstCallSite, AstFileReport, AstFunction } from './astExtractor.ts';
import type {
  ActionHop,
  CodeExecutionStep,
  NeuralAction,
  NodeTraceDetail,
  RawGraphEdge,
  TopologyNode,
} from '../types.ts';

interface ResolvedImport {
  targetNodeId: string;
  targetCrateIdent: string;
  targetLabel: string;
  /** Trailing segments after the matched module node (e.g. ['OrderBook'] or []) */
  trailingSegments: string[];
}

export interface ResolvedCall {
  fromNodeId: string;
  toNodeId: string;
  toLabel: string;
  line: number;
  callerFn: string;
  calleeQualName: string;
  calleeFn?: AstFunction;
  code: string;
}

export interface CallGraphContext {
  reports: AstFileReport[];
  callEdges: RawGraphEdge[];
  resolvedCallsByFnKey: Map<string, ResolvedCall[]>;
  fnByNodeAndQual: Map<string, { nodeId: string; fn: AstFunction }>;
}

const SIGNAL_PALETTE = ['#38bdf8', '#22d3ee', '#34d399', '#f59e0b', '#a78bfa', '#38bdf8'];

function shortDomainLabel(label: string): string {
  const parts = label.split('::');
  return parts[parts.length - 1] || label;
}

function distributedY(idx: number, total: number, fallbackY: number): number {
  if (total <= 1) return fallbackY;
  const minY = 64;
  const maxY = 456;
  return Math.round(minY + (idx / (total - 1)) * (maxY - minY));
}

function resolvePathToNode(
  crateIdent: string,
  restSegments: string[],
  knownCrates: Set<string>,
  modLookup: Map<string, string>,
  nodeLabelById: Map<string, string>,
  rootNodeByCrateIdent: Map<string, string>,
): ResolvedImport | null {
  if (!knownCrates.has(crateIdent)) return null;

  for (let len = restSegments.length; len >= 1; len--) {
    const modKey = `${crateIdent}::${restSegments.slice(0, len).join('::')}`;
    const nodeId = modLookup.get(modKey);
    if (nodeId) {
      return {
        targetNodeId: nodeId,
        targetCrateIdent: crateIdent,
        targetLabel: nodeLabelById.get(nodeId) ?? modKey,
        trailingSegments: restSegments.slice(len),
      };
    }
  }

  const rootId = rootNodeByCrateIdent.get(crateIdent);
  if (!rootId) return null;
  return {
    targetNodeId: rootId,
    targetCrateIdent: crateIdent,
    targetLabel: nodeLabelById.get(rootId) ?? crateIdent,
    trailingSegments: restSegments,
  };
}

export function buildAstCallGraph(params: {
  reports: AstFileReport[];
  knownCrates: Set<string>;
  modLookup: Map<string, string>;
  nodeLabelById: Map<string, string>;
  rootNodeByCrateIdent: Map<string, string>;
}): CallGraphContext {
  const { reports, knownCrates, modLookup, nodeLabelById, rootNodeByCrateIdent } = params;

  const fnByNodeAndQual = new Map<string, { nodeId: string; fn: AstFunction }>();
  const fnByNodeAndName = new Map<string, { nodeId: string; fn: AstFunction }>();
  const fnByCrateAndQual = new Map<string, { nodeId: string; fn: AstFunction }>();
  const crateIdentByNode = new Map<string, string>();

  for (const r of reports) {
    crateIdentByNode.set(r.nodeId, r.crateIdent);
    for (const fn of r.functions) {
      fnByNodeAndQual.set(`${r.nodeId}::${fn.qualName}`, { nodeId: r.nodeId, fn });
      if (!fn.ownerType) {
        fnByNodeAndName.set(`${r.nodeId}::${fn.name}`, { nodeId: r.nodeId, fn });
      }
      if (!fnByCrateAndQual.has(`${r.crateIdent}::${fn.qualName}`)) {
        fnByCrateAndQual.set(`${r.crateIdent}::${fn.qualName}`, { nodeId: r.nodeId, fn });
      }
    }
  }

  // Build import map per file node
  const importMapByNode = new Map<string, Map<string, ResolvedImport>>();
  for (const r of reports) {
    const map = new Map<string, ResolvedImport>();
    for (const imp of r.imports) {
      if (imp.path.length === 0) continue;
      const head = imp.path[0];
      const crateIdent = head === 'crate' ? r.crateIdent : head;
      if (!knownCrates.has(crateIdent)) continue;
      const resolved = resolvePathToNode(
        crateIdent,
        imp.path.slice(1),
        knownCrates,
        modLookup,
        nodeLabelById,
        rootNodeByCrateIdent,
      );
      if (resolved) {
        map.set(imp.localName, resolved);
      }
    }
    importMapByNode.set(r.nodeId, map);
  }

  const findCalleeFn = (
    targetNodeId: string,
    targetCrateIdent: string,
    qualCandidates: string[],
  ): { nodeId: string; fn: AstFunction } | undefined => {
    for (const q of qualCandidates) {
      const exact = fnByNodeAndQual.get(`${targetNodeId}::${q}`);
      if (exact) return exact;
      const byName = fnByNodeAndName.get(`${targetNodeId}::${q}`);
      if (byName) return byName;
    }
    for (const q of qualCandidates) {
      const inCrate = fnByCrateAndQual.get(`${targetCrateIdent}::${q}`);
      if (inCrate) return inCrate;
    }
    return undefined;
  };

  const resolveCallSite = (
    report: AstFileReport,
    fn: AstFunction,
    call: AstCallSite,
  ): ResolvedCall | null => {
    if (call.kind === 'type_ref') return null;
    const fileImports = importMapByNode.get(report.nodeId);

    // 1. Method call: `var.method()` or `self.method()`
    if (call.kind === 'method' && call.receiverType && call.methodName) {
      const qual = `${call.receiverType}::${call.methodName}`;
      // Intra-file method?
      const localFn = fnByNodeAndQual.get(`${report.nodeId}::${qual}`);
      if (localFn) {
        return {
          fromNodeId: report.nodeId,
          toNodeId: report.nodeId,
          toLabel: nodeLabelById.get(report.nodeId) ?? report.nodeId,
          line: call.line,
          callerFn: fn.qualName,
          calleeQualName: qual,
          calleeFn: localFn.fn,
          code: call.code,
        };
      }

      const imp = fileImports?.get(call.receiverType);
      if (!imp) return null;
      const found = findCalleeFn(imp.targetNodeId, imp.targetCrateIdent, [qual]);
      const actualNodeId = found?.nodeId ?? imp.targetNodeId;
      return {
        fromNodeId: report.nodeId,
        toNodeId: actualNodeId,
        toLabel: nodeLabelById.get(actualNodeId) ?? imp.targetLabel,
        line: call.line,
        callerFn: fn.qualName,
        calleeQualName: qual,
        calleeFn: found?.fn,
        code: call.code,
      };
    }

    // 2. Direct / qualified call: `foo()`, `itch::decode()`, `OrderBook::new()`, `crate::...`
    if (call.path.length === 0) return null;
    const head = call.path[0];

    // Intra-file call (`seeded()`, `itch_hot_path()`, `OrderBook::new()`)
    if (call.path.length === 1) {
      const localFn = fnByNodeAndName.get(`${report.nodeId}::${head}`);
      if (localFn) {
        return {
          fromNodeId: report.nodeId,
          toNodeId: report.nodeId,
          toLabel: nodeLabelById.get(report.nodeId) ?? report.nodeId,
          line: call.line,
          callerFn: fn.qualName,
          calleeQualName: localFn.fn.qualName,
          calleeFn: localFn.fn,
          code: call.code,
        };
      }
    } else if (call.path.length === 2) {
      const localMethod = fnByNodeAndQual.get(`${report.nodeId}::${call.path.join('::')}`);
      if (localMethod) {
        return {
          fromNodeId: report.nodeId,
          toNodeId: report.nodeId,
          toLabel: nodeLabelById.get(report.nodeId) ?? report.nodeId,
          line: call.line,
          callerFn: fn.qualName,
          calleeQualName: localMethod.fn.qualName,
          calleeFn: localMethod.fn,
          code: call.code,
        };
      }
    }

    // Fully-qualified crate path (`nyse::xdp::common::encode_...` or `crate::...`)
    if (head === 'crate' || (knownCrates.has(head) && head !== report.crateIdent)) {
      const crateIdent = head === 'crate' ? report.crateIdent : head;
      const rest = call.path.slice(1);
      const resolved = resolvePathToNode(
        crateIdent,
        rest,
        knownCrates,
        modLookup,
        nodeLabelById,
        rootNodeByCrateIdent,
      );
      if (!resolved) return null;
      const qualCand = resolved.trailingSegments.join('::');
      const found = qualCand
        ? findCalleeFn(resolved.targetNodeId, resolved.targetCrateIdent, [
            qualCand,
            resolved.trailingSegments[resolved.trailingSegments.length - 1],
          ])
        : undefined;
      const actualNodeId = found?.nodeId ?? resolved.targetNodeId;
      return {
        fromNodeId: report.nodeId,
        toNodeId: actualNodeId,
        toLabel: nodeLabelById.get(actualNodeId) ?? resolved.targetLabel,
        line: call.line,
        callerFn: fn.qualName,
        calleeQualName: qualCand || call.callee,
        calleeFn: found?.fn,
        code: call.code,
      };
    }

    // Imported head symbol/module (`itch::decode`, `OrderBook::new`, `encode_symbol_index_mapping`)
    const imp = fileImports?.get(head);
    if (!imp) return null;

    const combined = [...imp.trailingSegments, ...call.path.slice(1)];
    const qualCands: string[] = [];
    if (combined.length >= 2) {
      qualCands.push(combined.slice(-2).join('::'));
    }
    if (combined.length >= 1) {
      qualCands.push(combined[combined.length - 1]);
    }
    const found = findCalleeFn(imp.targetNodeId, imp.targetCrateIdent, qualCands);
    const actualNodeId = found?.nodeId ?? imp.targetNodeId;

    return {
      fromNodeId: report.nodeId,
      toNodeId: actualNodeId,
      toLabel: nodeLabelById.get(actualNodeId) ?? imp.targetLabel,
      line: call.line,
      callerFn: fn.qualName,
      calleeQualName: found?.fn.qualName ?? call.callee,
      calleeFn: found?.fn,
      code: call.code,
    };
  };

  const resolvedCallsByFnKey = new Map<string, ResolvedCall[]>();
  const callEdges: RawGraphEdge[] = [];
  const seenEdge = new Set<string>();

  for (const r of reports) {
    for (const fn of r.functions) {
      const fnKey = `${r.nodeId}::${fn.qualName}`;
      const list: ResolvedCall[] = [];
      for (const call of fn.calls) {
        const res = resolveCallSite(r, fn, call);
        if (!res) continue;
        list.push(res);

        if (res.fromNodeId !== res.toNodeId) {
          const edgeKey = `${res.fromNodeId}->${res.toNodeId}`;
          if (!seenEdge.has(edgeKey)) {
            seenEdge.add(edgeKey);
            callEdges.push({
              id: `e_${res.fromNodeId}_${res.toNodeId}`,
              from: res.fromNodeId,
              to: res.toNodeId,
            });
          }
        }
      }
      if (list.length > 0) {
        resolvedCallsByFnKey.set(fnKey, list);
      }
    }
  }

  return {
    reports,
    callEdges,
    resolvedCallsByFnKey,
    fnByNodeAndQual,
  };
}

/**
 * Generates multi-hop NeuralActions from the AST call graph, starting from
 * entry functions (respecting `criterion_group!` execution order) and walking
 * downstream callees across modules up to `maxCallDepth`.
 */
export function buildAstCallActions(
  nodes: TopologyNode[],
  graph: CallGraphContext,
  options: { maxActions?: number; maxCallDepth?: number } = {},
): NeuralAction[] {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const maxActions = options.maxActions ?? 16;
  const maxCallDepth = options.maxCallDepth ?? 3;

  interface EntryCandidate {
    report: AstFileReport;
    fn: AstFunction;
    orderRank: number;
    directCrossTargets: number;
    totalCalls: number;
  }

  const candidates: EntryCandidate[] = [];

  for (const r of graph.reports) {
    const node = nodeMap.get(r.nodeId);
    if (!node) continue;

    const orderMap = new Map(r.executionOrder.map((name, i) => [name, i]));
    const hasExplicit = r.executionOrder.length > 0;

    for (const fn of r.functions) {
      if (fn.ownerType) continue;
      if (hasExplicit && !orderMap.has(fn.name)) continue;

      const fnKey = `${r.nodeId}::${fn.qualName}`;
      const calls = graph.resolvedCallsByFnKey.get(fnKey) ?? [];
      if (calls.length === 0) continue;

      const crossTargets = new Set(
        calls.filter((c) => c.toNodeId !== r.nodeId).map((c) => c.toNodeId),
      );
      if (hasExplicit || (node.layer === 'ui' && (crossTargets.size >= 1 || calls.length >= 1))) {
        candidates.push({
          report: r,
          fn,
          orderRank: orderMap.get(fn.name) ?? Number.MAX_SAFE_INTEGER,
          directCrossTargets: crossTargets.size,
          totalCalls: calls.length,
        });
      }
    }
  }

  if (candidates.length === 0) return [];

  candidates.sort((a, b) => {
    if (a.report.nodeId !== b.report.nodeId) {
      return a.report.path.localeCompare(b.report.path);
    }
    if (a.orderRank !== b.orderRank) return a.orderRank - b.orderRank;
    return b.directCrossTargets * 10 + b.totalCalls - (a.directCrossTargets * 10 + a.totalCalls);
  });

  const selected = candidates.slice(0, maxActions);
  const actions: NeuralAction[] = [];

  selected.forEach((cand, idx) => {
    const entryNode = nodeMap.get(cand.report.nodeId)!;
    const hops: ActionHop[] = [];
    const nodeDetails: Record<string, NodeTraceDetail> = {};
    const codeSteps: CodeExecutionStep[] = [];

    const rootDur = 120;
    hops.push({
      id: `ast_root_${idx}`,
      from: 'ROOT',
      to: entryNode.id,
      startMs: 0,
      durationMs: rootDur,
      payloadType: `fn ${cand.fn.name}()`,
    });

    const nodeArrivalMs = new Map<string, number>([[entryNode.id, rootDur]]);
    const edgeHopMap = new Map<string, { hopId: string; calls: ResolvedCall[]; arrivalMs: number }>();
    const nodeLogsMap = new Map<string, Set<string>>();
    const nodeSigMap = new Map<string, { inType: string; outType: string }>();

    const appendLog = (nodeId: string, line: string) => {
      let set = nodeLogsMap.get(nodeId);
      if (!set) {
        set = new Set<string>();
        nodeLogsMap.set(nodeId, set);
      }
      if (set.size < 20) set.add(line);
    };

    nodeSigMap.set(entryNode.id, {
      inType: cand.fn.inType,
      outType: cand.fn.outType,
    });

    let hopSeq = 0;
    let stepSeq = 0;
    let maxEndMs = rootDur;
    const visitedFns = new Set<string>();

    const walkFn = (
      currNodeId: string,
      fn: AstFunction,
      depth: number,
      callDepthOffset: number,
    ) => {
      const fnKey = `${currNodeId}::${fn.qualName}`;
      if (visitedFns.has(fnKey)) return;
      visitedFns.add(fnKey);

      const calls = graph.resolvedCallsByFnKey.get(fnKey) ?? [];
      for (const call of calls) {
        if (!nodeMap.has(call.toNodeId)) continue;

        // Intra-module call (e.g. `itch_hot_path()`, `seeded()`, `OrderBook::apply_inner`):
        // follow transparently within the same visual node so its downstream calls attach properly.
        if (call.toNodeId === currNodeId) {
          if (call.calleeFn && depth < maxCallDepth + 1) {
            walkFn(currNodeId, call.calleeFn, depth, callDepthOffset);
          }
          continue;
        }

        const edgeKey = `${currNodeId}->${call.toNodeId}`;
        let edgeInfo = edgeHopMap.get(edgeKey);
        if (!edgeInfo) {
          const startMs = nodeArrivalMs.get(currNodeId) ?? rootDur;
          const dur = 160;
          const endMs = startMs + dur;
          if (endMs > maxEndMs) maxEndMs = endMs;

          const prevArrival = nodeArrivalMs.get(call.toNodeId);
          if (prevArrival === undefined || endMs < prevArrival) {
            nodeArrivalMs.set(call.toNodeId, endMs);
          }

          const hopId = `ast_${idx}_${hopSeq++}`;
          edgeInfo = { hopId, calls: [], arrivalMs: endMs };
          edgeHopMap.set(edgeKey, edgeInfo);

          hops.push({
            id: hopId,
            from: currNodeId,
            to: call.toNodeId,
            startMs,
            durationMs: dur,
            payloadType: call.calleeFn
              ? `${call.calleeQualName} -> ${call.calleeFn.outType}`
              : call.calleeQualName,
          });
        }
        edgeInfo.calls.push(call);

        if (call.calleeFn && !nodeSigMap.has(call.toNodeId)) {
          nodeSigMap.set(call.toNodeId, {
            inType: call.calleeFn.inType,
            outType: call.calleeFn.outType,
          });
        }

        appendLog(
          currNodeId,
          `L${call.line} [${call.callerFn}] -> ${call.toLabel}::${call.calleeQualName}`,
        );
        appendLog(
          call.toNodeId,
          `L${call.line} [${call.callerFn} -> ${call.calleeQualName}] ${call.code}`,
        );

        const indent = depth > 1 ? `${'  '.repeat(depth - 1)}↳ ` : '';
        codeSteps.push({
          id: `step_${idx}_${stepSeq++}`,
          line: call.line,
          fnName: call.callerFn,
          code: `${indent}${call.code}`,
          symbol: call.calleeQualName,
          targetNodeId: call.toNodeId,
          targetLabel: call.toLabel,
          hopId: edgeInfo.hopId,
        });

        // Recurse downstream across modules (multi-hop call chain!)
        if (call.calleeFn && depth < maxCallDepth) {
          walkFn(call.toNodeId, call.calleeFn, depth + 1, callDepthOffset + 1);
        }
      }
    };

    walkFn(entryNode.id, cand.fn, 1, 0);

    // Update hop payload counts & build NodeTraceDetail with real AST signatures
    for (const hop of hops) {
      if (hop.from === 'ROOT') continue;
      const info = edgeHopMap.get(`${hop.from}->${hop.to}`);
      if (info && info.calls.length > 1) {
        const first = info.calls[0];
        hop.payloadType = `${first.calleeQualName} (+${info.calls.length - 1})`;
      }
    }

    for (const [nId, logsSet] of nodeLogsMap.entries()) {
      const sig = nodeSigMap.get(nId);
      const node = nodeMap.get(nId);
      nodeDetails[nId] = {
        inType: sig?.inType ?? `${node?.label ?? nId}::Input`,
        outType: sig?.outType ?? '()',
        durationMs: 160,
        logs: Array.from(logsSet),
      };
    }

    const originY = distributedY(idx, selected.length, entryNode.globalPos.y);
    actions.push({
      id: `act_ast_${idx + 1}`,
      logNumber: 201 + idx,
      domain: shortDomainLabel(entryNode.label),
      title: `${entryNode.label} :: ${cand.fn.name}()`,
      shortTitle: cand.fn.name,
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
