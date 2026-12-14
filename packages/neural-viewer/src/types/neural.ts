export type NeuralLayer = 'root' | 'ui' | 'ts' | 'ipc' | 'cmd' | 'svc';

export type ScaleMode = 'global' | 'local';

export interface Point2D {
  x: number;
  y: number;
}

export interface TopologyNode {
  id: string;
  label: string;
  uri: string;
  layer: NeuralLayer;
  /** Position in Global macro neural cloud */
  globalPos: Point2D;
  /** Radius in Global view (architectural weight) */
  globalRadius: number;
  /** Position in Local dot-matrix oscilloscope view */
  localPos: Point2D;
  /** Active accent color when depolarized */
  activeColor: string;
}

export interface TopologyEdge {
  id: string;
  from: string;
  to: string;
}

export type ModuleTier = 'macro' | 'micro';

export interface TopologyModule {
  id: string;
  label: string;
  tier: ModuleTier;
  color: string;
  nodeIds: string[];
  parentId?: string;
}

export interface ActionHop {
  id: string;
  /** 'ROOT' represents the triggering action origin node */
  from: string;
  to: string;
  /** Start offset in milliseconds relative to action trigger */
  startMs: number;
  /** Propagation duration along the axon in milliseconds */
  durationMs: number;
  /** Input -> Output data type label */
  payloadType: string;
  isError?: boolean;
}

export interface NodeTraceDetail {
  inType: string;
  outType: string;
  durationMs: number;
  logs: string[];
}

export interface CodeExecutionStep {
  id: string;
  line: number;
  fnName: string;
  code: string;
  symbol: string;
  targetNodeId: string;
  targetLabel: string;
  hopId?: string;
}

export interface NeuralAction {
  id: string;
  logNumber: number;
  domain: string;
  title: string;
  shortTitle: string;
  triggerSource: string;
  timestamp: string;
  status: 'ok' | 'error';
  totalMs: number;
  globalOriginY: number;
  localRootY: number;
  /** Accent color for the origin & discharge wave (overridden to crimson on error) */
  signalColor: string;
  errorNodeId?: string;
  errorMessage?: string;
  hops: ActionHop[];
  codeSteps?: CodeExecutionStep[];
  nodeDetails: Record<string, NodeTraceDetail>;
}

export type SnapshotGranularity = 'demo' | 'crate' | 'module';

export interface TopologySnapshot {
  version: 1;
  projectName: string;
  granularity: SnapshotGranularity;
  generatedAt?: string;
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  modules: TopologyModule[];
  actions: NeuralAction[];
}
