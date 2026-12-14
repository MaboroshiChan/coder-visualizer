export interface ImportedSymbol {
  localName: string;
  crateIdent: string;
  /** Module path segments after the crate name, e.g. ['xdp', 'integrated'] or [] for crate root */
  modSegments: string[];
  /** Full path segments after crate name, including symbol if leaf is a type/fn */
  fullSegments: string[];
}

export interface LineCallHit {
  line: number;
  fnName: string;
  viaFn?: string;
  targetNodeId: string;
  targetLabel: string;
  symbol: string;
  code: string;
}

export interface FileCallAnalysis {
  hits: LineCallHit[];
  executionOrder: string[];
}

/**
 * Strips comments and string literals while preserving newlines so line numbers
 * remain 1:1 with the original Rust source.
 */
function maskCommentsAndStrings(src: string): string {
  const out: string[] = [];
  let i = 0;
  const n = src.length;
  let blockDepth = 0;

  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];

    if (blockDepth > 0) {
      if (ch === '/' && next === '*') {
        blockDepth++;
        out.push('  ');
        i += 2;
      } else if (ch === '*' && next === '/') {
        blockDepth--;
        out.push('  ');
        i += 2;
      } else {
        out.push(ch === '\n' ? '\n' : ' ');
        i++;
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      while (i < n && src[i] !== '\n') {
        out.push(' ');
        i++;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      blockDepth = 1;
      out.push('  ');
      i += 2;
      continue;
    }

    if (ch === '"') {
      out.push('"');
      i++;
      while (i < n) {
        const c = src[i];
        if (c === '\\') {
          out.push(i + 1 < n && src[i + 1] === '\n' ? ' \n' : '  ');
          i += 2;
          continue;
        }
        if (c === '"') {
          out.push('"');
          i++;
          break;
        }
        out.push(c === '\n' ? '\n' : ' ');
        i++;
      }
      continue;
    }

    out.push(ch);
    i++;
  }

  return out.join('');
}

function splitTopLevelCommas(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    else if (ch === ',' && depth === 0) {
      const piece = s.slice(start, i).trim();
      if (piece) parts.push(piece);
      start = i + 1;
    }
  }
  const tail = s.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function expandUseTree(prefix: string[], tree: string, out: ImportedSymbol[]): void {
  const trimmed = tree.trim();
  if (!trimmed) return;

  const braceIdx = trimmed.indexOf('{');
  if (braceIdx !== -1 && trimmed.endsWith('}')) {
    const head = trimmed.slice(0, braceIdx).replace(/::\s*$/, '').trim();
    const inner = trimmed.slice(braceIdx + 1, -1);
    const nextPrefix = head ? [...prefix, ...head.split('::').map((s) => s.trim()).filter(Boolean)] : prefix;
    for (const item of splitTopLevelCommas(inner)) {
      expandUseTree(nextPrefix, item, out);
    }
    return;
  }

  const asMatch = trimmed.match(/^(.*?)\s+as\s+([a-zA-Z_][a-zA-Z0-9_]*)$/);
  const pathPart = (asMatch ? asMatch[1] : trimmed).trim();
  const alias = asMatch ? asMatch[2] : undefined;

  const segs = pathPart.split('::').map((s) => s.trim()).filter(Boolean);
  const full = [...prefix];
  for (const seg of segs) {
    if (seg !== 'self') full.push(seg);
  }
  if (full.length === 0) return;

  const crateIdent = full[0];
  const rest = full.slice(1);
  const localName = alias ?? (rest.length > 0 ? rest[rest.length - 1] : crateIdent);
  if (localName === '*') return;

  out.push({
    localName,
    crateIdent,
    modSegments: rest,
    fullSegments: rest,
  });
}

/**
 * Parses single-line and multi-line Rust `use` statements into imported local symbols.
 */
export function parseUseImports(maskedSrc: string): ImportedSymbol[] {
  const results: ImportedSymbol[] = [];
  const stmtRegex = /(?:^|\n)\s*(?:pub(?:\([^)]*\))?\s+)?use\s+([\s\S]*?);/g;
  for (const m of maskedSrc.matchAll(stmtRegex)) {
    const body = m[1].replace(/\s+/g, ' ').trim();
    expandUseTree([], body, results);
  }
  return results;
}

export interface ResolvedImportTarget {
  targetNodeId: string;
  targetLabel: string;
  symbolPrefix: string;
}

function resolveImportToNode(
  imp: ImportedSymbol,
  selfCrateIdent: string,
  knownCrates: Set<string>,
  modLookup: Map<string, string>,
  nodeLabelById: Map<string, string>,
  rootNodeByCrateIdent: Map<string, string>,
): ResolvedImportTarget | null {
  const crateIdent = imp.crateIdent === 'crate' ? selfCrateIdent : imp.crateIdent;
  if (!knownCrates.has(crateIdent)) return null;
  if (crateIdent === selfCrateIdent && imp.crateIdent !== 'crate') return null;

  // Walk from longest path prefix to shortest to match the most specific module node
  for (let len = imp.fullSegments.length; len >= 1; len--) {
    const modKey = `${crateIdent}::${imp.fullSegments.slice(0, len).join('::')}`;
    const nodeId = modLookup.get(modKey);
    if (nodeId) {
      return {
        targetNodeId: nodeId,
        targetLabel: nodeLabelById.get(nodeId) ?? modKey,
        symbolPrefix: imp.fullSegments.join('::') || crateIdent,
      };
    }
  }

  const rootId = rootNodeByCrateIdent.get(crateIdent);
  if (!rootId) return null;
  return {
    targetNodeId: rootId,
    targetLabel: nodeLabelById.get(rootId) ?? crateIdent,
    symbolPrefix: imp.fullSegments.join('::') || crateIdent,
  };
}

interface FnScope {
  name: string;
  startLine: number;
  endLine: number;
}

function extractFnScopes(maskedLines: string[]): FnScope[] {
  const scopes: FnScope[] = [];
  let pendingFn: { name: string; startLine: number; braceDepthAtStart: number } | null = null;
  let activeFn: { name: string; startLine: number; entryDepth: number } | null = null;
  let braceDepth = 0;

  for (let idx = 0; idx < maskedLines.length; idx++) {
    const line = maskedLines[idx];
    const lineNum = idx + 1;

    if (!activeFn && !pendingFn) {
      const fnMatch = line.match(/\b(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*[<(]/);
      if (fnMatch) {
        pendingFn = { name: fnMatch[1], startLine: lineNum, braceDepthAtStart: braceDepth };
      }
    }

    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (ch === '{') {
        braceDepth++;
        if (pendingFn && braceDepth === pendingFn.braceDepthAtStart + 1) {
          activeFn = { name: pendingFn.name, startLine: pendingFn.startLine, entryDepth: pendingFn.braceDepthAtStart };
          pendingFn = null;
        }
      } else if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        if (activeFn && braceDepth === activeFn.entryDepth) {
          scopes.push({ name: activeFn.name, startLine: activeFn.startLine, endLine: lineNum });
          activeFn = null;
        }
      } else if (ch === ';' && pendingFn && braceDepth === pendingFn.braceDepthAtStart) {
        // Trait method signature without body
        pendingFn = null;
      }
    }
  }

  if (activeFn) {
    scopes.push({ name: activeFn.name, startLine: activeFn.startLine, endLine: maskedLines.length });
  }
  return scopes;
}

/**
 * Extracts explicit execution order from `criterion_group!(group, fn1, fn2, ...)`
 * or top-level `fn main()` calls so downstream actions match runtime sequence.
 */
function extractExecutionOrder(maskedSrc: string, knownFns: Set<string>): string[] {
  const order: string[] = [];
  const seen = new Set<string>();

  const critMatch = maskedSrc.match(/\bcriterion_group!\s*\(([\s\S]*?)\)\s*;/);
  if (critMatch) {
    const tokens = critMatch[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    // First token is the group identifier; subsequent tokens are bench function names
    for (let i = 1; i < tokens.length; i++) {
      const fnName = tokens[i].replace(/.*::/, '');
      if (knownFns.has(fnName) && !seen.has(fnName)) {
        seen.add(fnName);
        order.push(fnName);
      }
    }
    if (order.length > 0) return order;
  }

  return order;
}

/**
 * Analyzes every line inside functions of a Rust source file to find calls and
 * type constructions referencing workspace crates/modules, plus execution order.
 */
export function analyzeLineCallsInFile(params: {
  rawSrc: string;
  selfCrateIdent: string;
  selfNodeId: string;
  knownCrates: Set<string>;
  modLookup: Map<string, string>;
  nodeLabelById: Map<string, string>;
  rootNodeByCrateIdent: Map<string, string>;
}): FileCallAnalysis {
  const {
    rawSrc,
    selfCrateIdent,
    selfNodeId,
    knownCrates,
    modLookup,
    nodeLabelById,
    rootNodeByCrateIdent,
  } = params;

  const masked = maskCommentsAndStrings(rawSrc);
  const imports = parseUseImports(masked);

  const importByLocal = new Map<string, ResolvedImportTarget>();
  for (const imp of imports) {
    const resolved = resolveImportToNode(
      imp,
      selfCrateIdent,
      knownCrates,
      modLookup,
      nodeLabelById,
      rootNodeByCrateIdent,
    );
    if (resolved && resolved.targetNodeId !== selfNodeId) {
      importByLocal.set(imp.localName, resolved);
    }
  }

  const rawLines = rawSrc.split('\n');
  const maskedLines = masked.split('\n');
  const scopes = extractFnScopes(maskedLines);
  const scopeNames = new Set(scopes.map((s) => s.name));
  const executionOrder = extractExecutionOrder(masked, scopeNames);

  const directHitsByFn = new Map<string, LineCallHit[]>();
  const helperCallsByFn = new Map<string, Array<{ line: number; callee: string }>>();

  for (const scope of scopes) {
    // Track local bindings (let x = ImportedType::... and Criterion iter_batched closures)
    const localBindings = new Map<string, ResolvedImportTarget>();
    let pendingSetupType: ResolvedImportTarget | null = null;
    const fnHits: LineCallHit[] = [];
    const helperCalls: Array<{ line: number; callee: string }> = [];

    for (let lineNum = scope.startLine; lineNum <= scope.endLine; lineNum++) {
      const mLine = maskedLines[lineNum - 1] ?? '';
      const trimmedRaw = (rawLines[lineNum - 1] ?? '').trim();
      if (!mLine.trim()) continue;

      // Skip `use` lines inside functions
      if (/^\s*use\s+/.test(mLine)) continue;

      // Record intra-file helper calls (e.g. `itch_hot_path()`, `xdp_session(...)`)
      if (lineNum > scope.startLine) {
        for (const callMatch of mLine.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g)) {
          const callee = callMatch[1];
          if (callee !== scope.name && scopeNames.has(callee)) {
            helperCalls.push({ line: lineNum, callee });
          }
        }
      }

      // 1. Detect `let [mut] var = Symbol::...`
      const letMatch = mLine.match(/\blet\s+(?:mut\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*(?::[^=]+)?=\s*([a-zA-Z_][a-zA-Z0-9_:]*)/);
      if (letMatch) {
        const varName = letMatch[1];
        const rhsHead = letMatch[2].split('::')[0];
        const target = importByLocal.get(rhsHead);
        if (target) {
          localBindings.set(varName, target);
          pendingSetupType = target;
        }
      }

      // 2. Detect Criterion `iter_batched(Type::new, |mut var|)` or `|| Type::new(...)` setup
      for (const symMatch of mLine.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)(?:::[a-zA-Z_][a-zA-Z0-9_]*)+/g)) {
        const head = symMatch[1];
        if (importByLocal.has(head)) {
          pendingSetupType = importByLocal.get(head)!;
        }
      }
      const closureParam = mLine.match(/\|\s*(?:mut\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*\|/);
      if (closureParam && pendingSetupType) {
        localBindings.set(closureParam[1], pendingSetupType);
        pendingSetupType = null;
      }

      const lineMatchedTargets = new Set<string>();

      // 3. Explicit qualified paths (`crate::mod::sym`, `imported::sym`) and bare imported calls/structs (`fn_name(`, `Type {`)
      for (const pathMatch of mLine.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)((?:::[a-zA-Z_][a-zA-Z0-9_]*)+|\s*(?:\(|\{))/g)) {
        const head = pathMatch[1];
        const rawTail = pathMatch[2];
        const isQualified = rawTail.startsWith('::');
        const fullExpr = isQualified ? `${head}${rawTail}` : head;

        // Case A: Fully-qualified crate path without `use`, e.g. `nyse::xdp::common::encode_...`
        if (isQualified && knownCrates.has(head) && head !== selfCrateIdent) {
          const segs = fullExpr.split('::').slice(1);
          const resolved = resolveImportToNode(
            { localName: head, crateIdent: head, modSegments: segs, fullSegments: segs },
            selfCrateIdent,
            knownCrates,
            modLookup,
            nodeLabelById,
            rootNodeByCrateIdent,
          );
          if (resolved && resolved.targetNodeId !== selfNodeId && !lineMatchedTargets.has(resolved.targetNodeId)) {
            lineMatchedTargets.add(resolved.targetNodeId);
            fnHits.push({
              line: lineNum,
              fnName: scope.name,
              targetNodeId: resolved.targetNodeId,
              targetLabel: resolved.targetLabel,
              symbol: fullExpr,
              code: trimmedRaw,
            });
          }
          continue;
        }

        // Case B: Imported symbol/module path or bare imported call/struct literal
        const impTarget = importByLocal.get(head);
        if (impTarget && !lineMatchedTargets.has(impTarget.targetNodeId)) {
          lineMatchedTargets.add(impTarget.targetNodeId);
          fnHits.push({
            line: lineNum,
            fnName: scope.name,
            targetNodeId: impTarget.targetNodeId,
            targetLabel: impTarget.targetLabel,
            symbol: isQualified ? fullExpr : `${impTarget.symbolPrefix} (${head})`,
            code: trimmedRaw,
          });
        }
      }

      // 4. Local bound variable method calls: `book.apply(...)`, `handler.on_message(...)`
      for (const methodMatch of mLine.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s*\.\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g)) {
        const varName = methodMatch[1];
        const methodName = methodMatch[2];
        const boundTarget = localBindings.get(varName);
        if (boundTarget && !lineMatchedTargets.has(boundTarget.targetNodeId)) {
          lineMatchedTargets.add(boundTarget.targetNodeId);
          fnHits.push({
            line: lineNum,
            fnName: scope.name,
            targetNodeId: boundTarget.targetNodeId,
            targetLabel: boundTarget.targetLabel,
            symbol: `${boundTarget.symbolPrefix}.${methodName}()`,
            code: trimmedRaw,
          });
        }
      }
    }

    directHitsByFn.set(scope.name, fnHits);
    helperCallsByFn.set(scope.name, helperCalls);
  }

  // Inline 1-level helper function hits (in execution order) for top-level / ordered functions
  const executionSet = new Set(executionOrder);
  const allHits: LineCallHit[] = [];

  for (const scope of scopes) {
    const direct = directHitsByFn.get(scope.name) ?? [];
    const helpers = helperCallsByFn.get(scope.name) ?? [];
    const shouldExpandHelpers =
      executionSet.size === 0 || executionSet.has(scope.name);

    if (!shouldExpandHelpers || helpers.length === 0) {
      allHits.push(...direct);
      continue;
    }

    const merged: LineCallHit[] = [];
    const seenHelpers = new Set<string>();
    const combinedEvents: Array<{ line: number; kind: 'hit'; hit: LineCallHit } | { line: number; kind: 'helper'; callee: string }> = [
      ...direct.map((hit) => ({ line: hit.line, kind: 'hit' as const, hit })),
      ...helpers.map((h) => ({ line: h.line, kind: 'helper' as const, callee: h.callee })),
    ].sort((a, b) => a.line - b.line);

    for (const ev of combinedEvents) {
      if (ev.kind === 'hit') {
        merged.push(ev.hit);
      } else if (!seenHelpers.has(ev.callee)) {
        seenHelpers.add(ev.callee);
        for (const hHit of directHitsByFn.get(ev.callee) ?? []) {
          merged.push({
            ...hHit,
            fnName: scope.name,
            viaFn: ev.callee,
          });
        }
      }
    }
    allHits.push(...merged);
  }

  return { hits: allHits, executionOrder };
}
