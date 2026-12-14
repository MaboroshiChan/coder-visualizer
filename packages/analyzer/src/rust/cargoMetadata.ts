import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { classifyRustCrate } from '../presets/rustLayerMap.ts';
import type { RawGraphEdge, RawGraphModule, RawGraphNode } from '../types.ts';

interface CargoTarget {
  name: string;
  kind: string[];
  src_path: string;
}

interface CargoDependency {
  name: string;
  kind: string | null;
}

export interface CargoPackage {
  id: string;
  name: string;
  manifest_path: string;
  targets: CargoTarget[];
  dependencies: CargoDependency[];
}

export interface CargoMetadataResult {
  workspace_root: string;
  workspace_members: string[];
  packages: CargoPackage[];
}

export interface RsCrateStats {
  fileCount: number;
  lineCount: number;
  fnCount: number;
  tracingCount: number;
}

export function walkRsFiles(dir: string): string[] {
  const results: string[] = [];
  if (!existsSync(dir)) return results;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'target' || entry.name === '.git' || entry.name === 'node_modules') {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkRsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.rs')) {
      results.push(full);
    }
  }
  return results;
}

export function scanRsStats(files: string[]): RsCrateStats {
  let lineCount = 0;
  let fnCount = 0;
  let tracingCount = 0;
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    lineCount += text.split('\n').length;
    fnCount += (text.match(/\bfn\s+[a-zA-Z_][a-zA-Z0-9_]*/g) || []).length;
    tracingCount += (text.match(/\btracing::/g) || []).length;
  }
  return { fileCount: files.length, lineCount, fnCount, tracingCount };
}

export function loadCargoMetadata(repoPath: string): CargoMetadataResult {
  const raw = execFileSync('cargo', ['metadata', '--no-deps', '--format-version', '1'], {
    cwd: repoPath,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  return JSON.parse(raw) as CargoMetadataResult;
}

export function crateNodeId(crateName: string): string {
  return `crate_${crateName.replace(/[^a-zA-Z0-9_]/g, '_')}`;
}

export interface CrateGraphData {
  metadata: CargoMetadataResult;
  workspaceCrates: CargoPackage[];
  nodes: RawGraphNode[];
  edges: RawGraphEdge[];
  modules: RawGraphModule[];
}

export function buildCrateGraph(
  repoPath: string,
  options: { includeDevDepsForBenches?: boolean; focusCrates?: Set<string> } = {},
): CrateGraphData {
  const metadata = loadCargoMetadata(repoPath);
  const memberSet = new Set(metadata.workspace_members);
  const allMembers = metadata.packages.filter((p) => memberSet.has(p.id));
  const focus = options.focusCrates;

  const workspaceCrates = focus
    ? allMembers.filter((p) => focus.has(p.name))
    : allMembers;
  const activeNames = new Set(workspaceCrates.map((p) => p.name));

  const nodes: RawGraphNode[] = [];
  const moduleMap = new Map<string, RawGraphModule>();

  for (const pkg of workspaceCrates) {
    const pkgDir = dirname(pkg.manifest_path);
    const rsFiles = walkRsFiles(pkgDir);
    const stats = scanRsStats(rsFiles);
    const hasEntryTarget = pkg.targets.some(
      (t) => t.kind.includes('bin') || t.kind.includes('bench'),
    );
    const group = classifyRustCrate(pkg.name, hasEntryTarget);
    const id = crateNodeId(pkg.name);
    const relPath = relative(repoPath, pkgDir) || pkg.name;

    nodes.push({
      id,
      label: pkg.name,
      uri: `rust://${relPath}`,
      layer: group.layer,
      weight: Math.max(1, stats.lineCount),
      moduleId: group.macroId,
      isEntry: group.layer === 'ui',
      metadata: {
        crateName: pkg.name,
        fileCount: stats.fileCount,
        lineCount: stats.lineCount,
        fnCount: stats.fnCount,
        tracingCount: stats.tracingCount,
      },
    });

    let mod = moduleMap.get(group.macroId);
    if (!mod) {
      mod = {
        id: group.macroId,
        label: group.macroLabel,
        tier: 'macro',
        color: group.color,
        nodeIds: [],
      };
      moduleMap.set(group.macroId, mod);
    }
    mod.nodeIds.push(id);
  }

  const edges: RawGraphEdge[] = [];
  const seenEdge = new Set<string>();

  for (const pkg of workspaceCrates) {
    const fromId = crateNodeId(pkg.name);
    const isBenchPkg = pkg.targets.some((t) => t.kind.includes('bench'));

    for (const dep of pkg.dependencies) {
      if (!activeNames.has(dep.name) || dep.name === pkg.name) continue;
      const isDev = dep.kind === 'dev';
      if (isDev && !(options.includeDevDepsForBenches && isBenchPkg)) continue;

      const toId = crateNodeId(dep.name);
      const key = `${fromId}->${toId}`;
      if (seenEdge.has(key)) continue;
      seenEdge.add(key);

      edges.push({
        id: `e_${fromId}_${toId}`,
        from: fromId,
        to: toId,
      });
    }
  }

  return {
    metadata,
    workspaceCrates,
    nodes,
    edges,
    modules: Array.from(moduleMap.values()),
  };
}
