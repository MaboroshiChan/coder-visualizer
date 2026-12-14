import type {
  ActionHop,
  CodeExecutionStep,
  ModuleTier,
  NeuralAction,
  NeuralLayer,
  NodeTraceDetail,
  Point2D,
  SnapshotGranularity,
  TopologyEdge,
  TopologyModule,
  TopologyNode,
  TopologySnapshot,
} from '../../neural-viewer/src/types/neural.ts';

export type {
  ActionHop,
  CodeExecutionStep,
  ModuleTier,
  NeuralAction,
  NeuralLayer,
  NodeTraceDetail,
  Point2D,
  SnapshotGranularity,
  TopologyEdge,
  TopologyModule,
  TopologyNode,
  TopologySnapshot,
};

export interface RawGraphNode {
  id: string;
  label: string;
  uri: string;
  layer: NeuralLayer;
  weight: number;
  moduleId: string;
  subModuleId?: string;
  isEntry?: boolean;
  metadata?: {
    crateName: string;
    fileCount?: number;
    lineCount?: number;
    fnCount?: number;
    tracingCount?: number;
  };
}

export interface RawGraphEdge {
  id: string;
  from: string;
  to: string;
}

export interface RawGraphModule {
  id: string;
  label: string;
  tier: ModuleTier;
  color: string;
  nodeIds: string[];
  parentId?: string;
}
