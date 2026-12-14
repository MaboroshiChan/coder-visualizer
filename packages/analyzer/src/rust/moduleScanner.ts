import { basename, dirname, relative } from 'node:path';
import { classifyRustCrate } from '../presets/rustLayerMap.ts';
import type { RawGraphEdge, RawGraphModule, RawGraphNode } from '../types.ts';
import { runRustAstExtractor } from './astExtractor.ts';
import { buildAstCallGraph, type CallGraphContext } from './callGraphBuilder.ts';
import { loadCargoMetadata, scanRsStats, walkRsFiles } from './cargoMetadata.ts';

function normalizeCrateIdent(name: string): string {
  return name.replace(/-/g, '_');
}

function fileToModuleName(pkgDir: string, filePath: string): string {
  const rel = relative(pkgDir, filePath).replace(/\\/g, '/');
  if (rel === 'src/lib.rs' || rel === 'src/main.rs') return 'root';
  if (rel.startsWith('src/')) {
    return rel
      .slice(4)
      .replace(/\/mod\.rs$/, '')
      .replace(/\.rs$/, '')
      .replace(/\//g, '::');
  }
  return rel.replace(/\.rs$/, '').replace(/\//g, '::');
}

function moduleNodeId(crateName: string, modName: string): string {
  return `mod_${crateName}_${modName}`.replace(/[^a-zA-Z0-9_]/g, '_');
}

export interface ModuleGraphData {
  nodes: RawGraphNode[];
  edges: RawGraphEdge[];
  modules: RawGraphModule[];
  astCallGraph: CallGraphContext;
}

/**
 * Extracts file/module-level nodes and cross-module `use` edges for a focused
 * subset of workspace crates.
 */
export function buildModuleGraph(
  repoPath: string,
  options: { focusCrates?: Set<string> } = {},
): ModuleGraphData {
  const metadata = loadCargoMetadata(repoPath);
  const memberSet = new Set(metadata.workspace_members);
  const allMembers = metadata.packages.filter((p) => memberSet.has(p.id));
  const selected = options.focusCrates
    ? allMembers.filter((p) => options.focusCrates!.has(p.name))
    : allMembers;

  const identToCrate = new Map<string, string>();
  for (const pkg of selected) {
    identToCrate.set(normalizeCrateIdent(pkg.name), pkg.name);
  }

  const nodes: RawGraphNode[] = [];
  const modules: RawGraphModule[] = [];
  const macroMap = new Map<string, RawGraphModule>();
  const rootNodeByCrate = new Map<string, string>();
  const rootNodeByCrateIdent = new Map<string, string>();
  const nodeLabelById = new Map<string, string>();
  const modLookup = new Map<string, string>(); // `${crateIdent}::${modName}` -> nodeId
  const fileEntries: Array<{
    id: string;
    crateName: string;
    crateIdent: string;
    modName: string;
    filePath: string;
  }> = [];

  for (const pkg of selected) {
    const pkgDir = dirname(pkg.manifest_path);
    const rsFiles = walkRsFiles(pkgDir);
    if (rsFiles.length === 0) continue;

    const hasEntryTarget = pkg.targets.some(
      (t) => t.kind.includes('bin') || t.kind.includes('bench'),
    );
    const group = classifyRustCrate(pkg.name, hasEntryTarget);
    const crateIdent = normalizeCrateIdent(pkg.name);

    let macro = macroMap.get(group.macroId);
    if (!macro) {
      macro = {
        id: group.macroId,
        label: group.macroLabel,
        tier: 'macro',
        color: group.color,
        nodeIds: [],
      };
      macroMap.set(group.macroId, macro);
      modules.push(macro);
    }

    const micro: RawGraphModule = {
      id: `micro_${crateIdent}`,
      label: pkg.name,
      tier: 'micro',
      color: group.color,
      nodeIds: [],
      parentId: group.macroId,
    };

    for (const file of rsFiles) {
      const modName = fileToModuleName(pkgDir, file);
      const id = moduleNodeId(pkg.name, modName);
      const stats = scanRsStats([file]);
      const rel = relative(repoPath, file).replace(/\\/g, '/');
      const isEntry =
        group.layer === 'ui' && (modName === 'root' || file.includes('/benches/'));

      const nodeLabel =
        modName === 'root' ? `${pkg.name}::${basename(file, '.rs')}` : `${pkg.name}::${modName}`;
      nodes.push({
        id,
        label: nodeLabel,
        uri: `rust://${rel}`,
        layer: group.layer,
        weight: Math.max(1, stats.lineCount),
        moduleId: group.macroId,
        subModuleId: micro.id,
        isEntry,
        metadata: {
          crateName: pkg.name,
          fileCount: 1,
          lineCount: stats.lineCount,
          fnCount: stats.fnCount,
          tracingCount: stats.tracingCount,
        },
      });

      nodeLabelById.set(id, nodeLabel);
      macro.nodeIds.push(id);
      micro.nodeIds.push(id);
      modLookup.set(`${crateIdent}::${modName}`, id);
      if (modName === 'root' || !rootNodeByCrate.has(pkg.name)) {
        rootNodeByCrate.set(pkg.name, id);
        rootNodeByCrateIdent.set(crateIdent, id);
      }

      fileEntries.push({
        id,
        crateName: pkg.name,
        crateIdent,
        modName,
        filePath: file,
      });
    }

    if (micro.nodeIds.length >= 2) {
      modules.push(micro);
    }
  }

  const edges: RawGraphEdge[] = [];
  const seenEdges = new Set<string>();
  const addEdge = (from: string, to: string) => {
    if (from === to) return;
    const key = `${from}->${to}`;
    if (seenEdges.has(key)) return;
    seenEdges.add(key);
    edges.push({ id: `e_${from}_${to}`, from, to });
  };

  const knownCrates = new Set(identToCrate.keys());
  const reports = runRustAstExtractor(
    fileEntries.map((e) => ({
      nodeId: e.id,
      crateIdent: e.crateIdent,
      path: e.filePath,
    })),
  );

  const astCallGraph = buildAstCallGraph({
    reports,
    knownCrates,
    modLookup,
    nodeLabelById,
    rootNodeByCrateIdent,
  });

  const entryById = new Map(fileEntries.map((e) => [e.id, e]));

  for (const report of reports) {
    const entry = entryById.get(report.nodeId);
    if (!entry) continue;

    // 1. AST `mod foo;` declarations link parent module -> child module
    for (const submod of report.submodules) {
      const childMod = entry.modName === 'root' ? submod : `${entry.modName}::${submod}`;
      const targetId = modLookup.get(`${entry.crateIdent}::${childMod}`);
      if (targetId) addEdge(entry.id, targetId);
    }

    // 2. AST `use` imports link cross-module / cross-crate dependencies
    for (const imp of report.imports) {
      if (imp.path.length === 0) continue;
      const rootSeg = imp.path[0];
      const secondSeg = imp.path[1];
      if (rootSeg === 'crate' && secondSeg) {
        const targetId = modLookup.get(`${entry.crateIdent}::${secondSeg}`);
        if (targetId) addEdge(entry.id, targetId);
      } else if (identToCrate.has(rootSeg)) {
        const targetCrate = identToCrate.get(rootSeg)!;
        if (targetCrate === entry.crateName) continue;
        const specific = secondSeg ? modLookup.get(`${rootSeg}::${secondSeg}`) : undefined;
        const targetId = specific ?? rootNodeByCrate.get(targetCrate);
        if (targetId) addEdge(entry.id, targetId);
      }
    }
  }

  // 3. Resolved AST function/method call edges
  for (const callEdge of astCallGraph.callEdges) {
    addEdge(callEdge.from, callEdge.to);
  }

  return { nodes, edges, modules, astCallGraph };
}
