import type { NeuralLayer } from '../types.ts';

export const LAYER_COLORS: Record<NeuralLayer, string> = {
  root: '#f59e0b',
  ui: '#38bdf8',
  ts: '#60a5fa',
  ipc: '#22d3ee',
  cmd: '#34d399',
  svc: '#10b981',
};

export const LAYER_RANK: Record<NeuralLayer, number> = {
  root: 0,
  ui: 1,
  ts: 2,
  ipc: 3,
  cmd: 4,
  svc: 5,
};

export interface CrateGroupSpec {
  layer: NeuralLayer;
  macroId: string;
  macroLabel: string;
  color: string;
}

const ENTRY_PATTERNS = /^(cli|tui|daemon|web|web-dashboard|dashboard|app|api|server|benchmarks?)$/;
const CORE_LIB_PATTERNS = /^(common|exchange-core)$/;
const GATEWAY_PATTERNS = /^(event_bus|ingestion|exchange|nasdaq|nyse|polymarket|fix|gateway|feed|ws)/;
const DOMAIN_PATTERNS = /^(strategy|signals|feature|model|pricing|risk|compliance|oms|execution|backtest)/;

/**
 * Maps a Rust crate or benchmark target name to a NeuralLayer & Macro Module group.
 */
export function classifyRustCrate(name: string, hasBinOrBenchTarget: boolean): CrateGroupSpec {
  const lower = name.toLowerCase();

  if (ENTRY_PATTERNS.test(lower) || hasBinOrBenchTarget) {
    return {
      layer: 'ui',
      macroId: 'macro_entry',
      macroLabel: 'ENTRY / SURFACE',
      color: LAYER_COLORS.ui,
    };
  }
  if (CORE_LIB_PATTERNS.test(lower)) {
    return {
      layer: 'svc',
      macroId: 'macro_infra',
      macroLabel: 'INFRA & CORE LIB',
      color: LAYER_COLORS.svc,
    };
  }
  if (GATEWAY_PATTERNS.test(lower)) {
    return {
      layer: 'ipc',
      macroId: 'macro_gateway',
      macroLabel: 'FEED & EVENT BUS',
      color: LAYER_COLORS.ipc,
    };
  }
  if (DOMAIN_PATTERNS.test(lower)) {
    return {
      layer: 'cmd',
      macroId: 'macro_core',
      macroLabel: 'CORE TRADING & RISK',
      color: LAYER_COLORS.cmd,
    };
  }

  return {
    layer: 'svc',
    macroId: 'macro_infra',
    macroLabel: 'INFRA & CORE LIB',
    color: LAYER_COLORS.svc,
  };
}
