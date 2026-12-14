import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { layoutGraph } from './layout/layeredLayout.ts';
import { buildAstCallActions, type CallGraphContext } from './rust/callGraphBuilder.ts';
import { buildCrateGraph } from './rust/cargoMetadata.ts';
import { buildModuleGraph } from './rust/moduleScanner.ts';
import { buildCriterionActions } from './trace/criterionAdapter.ts';
import { synthesizeStaticActions } from './trace/synthesizer.ts';
import { buildTracingActions } from './trace/tracingAdapter.ts';
import type {
  NeuralAction,
  RawGraphEdge,
  RawGraphModule,
  RawGraphNode,
  SnapshotGranularity,
  TopologySnapshot,
} from './types.ts';

interface CliArgs {
  repo?: string;
  out?: string;
  granularity: Exclude<SnapshotGranularity, 'demo'>;
  focus?: Set<string>;
  includeBenchDeps: boolean;
  pruneIsolated: boolean;
  criterionDir?: string;
  tracePath?: string;
  name?: string;
  help: boolean;
}

function printHelp(): void {
  console.log(`@neural-scope/analyzer — Rust topology & trace snapshot generator

Usage:
  npm run analyze -- --repo <path> [options]

Options:
  --repo <path>              Target Rust workspace directory (required)
  --out <file>               Output TopologySnapshot JSON file (optional)
  --granularity <mode>       "crate" (default) | "module"
  --focus <c1,c2,...>        Comma-separated crates to include/expand
  --include-bench-deps       Include dev-dependencies for benchmark crates
  --prune-isolated           Drop nodes with 0 incoming and 0 outgoing edges
  --criterion <dir>          Path to target/criterion for benchmark timings
  --trace <jsonl>            Path to tracing-subscriber JSON lines log
  --name <label>             Display projectName in the viewer
  --help                     Show this message`);
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    granularity: 'crate',
    includeBenchDeps: false,
    pruneIsolated: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const next = argv[i + 1];
    switch (flag) {
      case '--help':
      case '-h':
        args.help = true;
        break;
      case '--repo':
        args.repo = next;
        i++;
        break;
      case '--out':
        args.out = next;
        i++;
        break;
      case '--granularity':
        if (next === 'crate' || next === 'module') {
          args.granularity = next;
        } else {
          throw new Error(`Unsupported --granularity "${next}", expected "crate" or "module"`);
        }
        i++;
        break;
      case '--focus':
        if (next) {
          args.focus = new Set(
            next
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
          );
        }
        i++;
        break;
      case '--include-bench-deps':
        args.includeBenchDeps = true;
        break;
      case '--prune-isolated':
        args.pruneIsolated = true;
        break;
      case '--criterion':
        args.criterionDir = next;
        i++;
        break;
      case '--trace':
        args.tracePath = next;
        i++;
        break;
      case '--name':
        args.name = next;
        i++;
        break;
      default:
        throw new Error(`Unknown flag: ${flag}`);
    }
  }

  return args;
}

function pruneIsolatedNodes(
  nodes: RawGraphNode[],
  edges: RawGraphEdge[],
  modules: RawGraphModule[],
): { nodes: RawGraphNode[]; edges: RawGraphEdge[]; modules: RawGraphModule[] } {
  const connected = new Set<string>();
  for (const e of edges) {
    connected.add(e.from);
    connected.add(e.to);
  }
  const keptNodes = nodes.filter((n) => connected.has(n.id));
  const keptModules = modules
    .map((m) => ({ ...m, nodeIds: m.nodeIds.filter((id) => connected.has(id)) }))
    .filter((m) => m.nodeIds.length > 0);
  return { nodes: keptNodes, edges, modules: keptModules };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }
  if (!args.repo) {
    printHelp();
    process.exit(1);
  }

  const repoPath = resolve(process.cwd(), args.repo);
  const projectName = args.name ?? basename(repoPath);

  let astCallGraph: CallGraphContext | undefined;
  let rawNodes: RawGraphNode[];
  let rawEdges: RawGraphEdge[];
  let rawModules: RawGraphModule[];

  if (args.granularity === 'module') {
    const modGraph = buildModuleGraph(repoPath, { focusCrates: args.focus });
    rawNodes = modGraph.nodes;
    rawEdges = modGraph.edges;
    rawModules = modGraph.modules;
    astCallGraph = modGraph.astCallGraph;
  } else {
    const crateGraph = buildCrateGraph(repoPath, {
      includeDevDepsForBenches: args.includeBenchDeps,
      focusCrates: args.focus,
    });
    rawNodes = crateGraph.nodes;
    rawEdges = crateGraph.edges;
    rawModules = crateGraph.modules;
  }

  if (args.pruneIsolated) {
    const pruned = pruneIsolatedNodes(rawNodes, rawEdges, rawModules);
    rawNodes = pruned.nodes;
    rawEdges = pruned.edges;
    rawModules = pruned.modules;
  }

  const { nodes, edges, modules } = layoutGraph(rawNodes, rawEdges, rawModules);

  const actions: NeuralAction[] = [];
  if (args.tracePath) {
    actions.push(...buildTracingActions(resolve(process.cwd(), args.tracePath), nodes));
  }
  if (args.criterionDir) {
    actions.push(...buildCriterionActions(resolve(process.cwd(), args.criterionDir), nodes));
  }
  if (actions.length === 0 && astCallGraph) {
    actions.push(...buildAstCallActions(nodes, astCallGraph));
  }
  if (actions.length === 0) {
    actions.push(...synthesizeStaticActions(nodes, edges));
  }

  const snapshot: TopologySnapshot = {
    version: 1,
    projectName,
    granularity: args.granularity,
    generatedAt: new Date().toISOString(),
    nodes,
    edges,
    modules,
    actions,
  };

  if (args.out) {
    const outPath = resolve(process.cwd(), args.out);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(snapshot, null, 2), 'utf8');
    console.log(
      `Snapshot written to ${outPath} (nodes=${nodes.length}, edges=${edges.length}, modules=${modules.length}, actions=${actions.length})`,
    );
  } else {
    console.log(JSON.stringify(snapshot, null, 2));
  }
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
