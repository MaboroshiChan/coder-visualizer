import React, { useRef } from 'react';
import { Activity, Eye, EyeOff, PanelRight, Play, RotateCcw, Upload, Zap } from 'lucide-react';
import type { NeuralAction, ScaleMode } from '../types/neural';

interface TopBarProps {
  scale: ScaleMode;
  projectName: string;
  isCustomSnapshot: boolean;
  importError: string | null;
  activeAction: NeuralAction;
  speed: number;
  showPayloads: boolean;
  showDormantLabels: boolean;
  inspectorOpen: boolean;
  isFiring: boolean;
  onChangeScale: (scale: ScaleMode) => void;
  onReplay: () => void;
  onSimulateBurst: () => void;
  onChangeSpeed: (speed: number) => void;
  onToggleSecondary: () => void;
  onToggleInspector: () => void;
  onImportSnapshot: (file: File) => void;
  onResetDemo: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  scale,
  projectName,
  isCustomSnapshot,
  importError,
  activeAction,
  speed,
  showPayloads,
  showDormantLabels,
  inspectorOpen,
  isFiring,
  onChangeScale,
  onReplay,
  onSimulateBurst,
  onChangeSpeed,
  onToggleSecondary,
  onToggleInspector,
  onImportSnapshot,
  onResetDemo,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const isErr = activeAction.status === 'error';

  return (
    <header className="px-4 py-2.5 border-b border-slate-800/80 hud-glass flex flex-wrap items-center justify-between gap-3 z-20 shrink-0">
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2">
          <span
            className={`w-2.5 h-2.5 rounded-full transition-all ${
              isFiring
                ? 'bg-sky-400 shadow-[0_0_12px_#38bdf8] scale-110'
                : isErr
                  ? 'bg-red-500 shadow-[0_0_8px_#ef4444]'
                  : 'bg-amber-400 shadow-[0_0_8px_#f59e0b]'
            }`}
          />
          <span className="font-mono font-semibold tracking-wider text-sm text-slate-100">
            NEURAL//SCOPE
          </span>
          <span className="hidden md:inline-flex items-center px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-[11px] font-mono text-slate-400">
            {projectName}
          </span>
        </div>

        <div className="inline-flex rounded-full bg-slate-950/90 border border-slate-800 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => onChangeScale('global')}
            className={`px-3 py-1 rounded-full font-medium transition cursor-pointer ${
              scale === 'global'
                ? 'bg-sky-500 text-slate-950 shadow-[0_0_10px_rgba(56,189,248,0.35)]'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            整体拓扑 (Global)
          </button>
          <button
            type="button"
            onClick={() => onChangeScale('local')}
            className={`px-3 py-1 rounded-full font-medium transition cursor-pointer ${
              scale === 'local'
                ? 'bg-sky-500 text-slate-950 shadow-[0_0_10px_rgba(56,189,248,0.35)]'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            局部因果 (Local)
          </button>
        </div>

        <span
          className={`hidden sm:inline-flex items-center gap-1.5 text-xs font-mono px-2.5 py-0.5 rounded border ${
            isErr
              ? 'border-red-500/50 bg-red-500/15 text-red-300'
              : 'border-slate-700/70 bg-slate-900/70 text-sky-300'
          }`}
        >
          <Activity className="w-3.5 h-3.5" />
          <span>{activeAction.id}</span>
          <span>•</span>
          <span>{activeAction.totalMs}ms</span>
          <span>•</span>
          <span>{isFiring ? 'FIRING' : isErr ? 'LOCKED ERR' : 'READY'}</span>
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onToggleSecondary}
          className="px-2.5 py-1 rounded-md border border-slate-700/70 bg-slate-900/80 hover:bg-slate-800 text-xs font-mono text-slate-300 flex items-center gap-1.5 transition cursor-pointer"
        >
          {(scale === 'global' ? showDormantLabels : showPayloads) ? (
            <Eye className="w-3.5 h-3.5 text-sky-400" />
          ) : (
            <EyeOff className="w-3.5 h-3.5 text-slate-500" />
          )}
          <span>
            {scale === 'global'
              ? showDormantLabels
                ? '休眠标签: 显示'
                : '休眠标签: 隐藏'
              : showPayloads
                ? '载荷类型: 显示'
                : '载荷类型: 隐藏'}
          </span>
        </button>

        <select
          value={speed}
          onChange={(e) => onChangeSpeed(parseFloat(e.target.value))}
          className="px-2 py-1 rounded-md border border-slate-700/70 bg-slate-900/80 text-xs font-mono text-slate-300 cursor-pointer"
          title="放电传播倍速"
        >
          <option value={0.5}>0.5x 慢放</option>
          <option value={1}>1.0x</option>
          <option value={2}>2.0x</option>
        </select>

        <button
          type="button"
          onClick={onReplay}
          className="px-3 py-1 rounded-md text-xs font-mono font-semibold bg-sky-400 text-slate-950 hover:bg-sky-300 transition flex items-center gap-1.5 shadow-[0_0_12px_rgba(56,189,248,0.3)] cursor-pointer"
        >
          <Play className="w-3.5 h-3.5 fill-current" />
          <span>重放放电</span>
        </button>

        <button
          type="button"
          onClick={onSimulateBurst}
          className="px-3 py-1 rounded-md text-xs font-mono font-semibold bg-amber-400/15 border border-amber-400/50 text-amber-200 hover:bg-amber-400/25 transition flex items-center gap-1.5 cursor-pointer"
          title="模拟主应用里刚发生一次新的交互触发"
        >
          <Zap className="w-3.5 h-3.5" />
          <span>模拟触发</span>
        </button>

        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onImportSnapshot(file);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="px-2.5 py-1 rounded-md border border-slate-700/70 bg-slate-900/80 hover:bg-slate-800 text-xs font-mono text-slate-300 flex items-center gap-1.5 transition cursor-pointer"
          title="导入 analyzer 生成的 TopologySnapshot JSON"
        >
          <Upload className="w-3.5 h-3.5 text-sky-400" />
          <span>导入快照</span>
        </button>
        {isCustomSnapshot && (
          <button
            type="button"
            onClick={onResetDemo}
            className="px-2 py-1 rounded-md border border-slate-700/70 bg-slate-900/80 hover:bg-slate-800 text-xs font-mono text-slate-400 hover:text-slate-200 flex items-center gap-1 transition cursor-pointer"
            title="恢复默认示例"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>示例</span>
          </button>
        )}
        {importError && (
          <span className="text-xs font-mono text-red-400" title={importError}>
            导入失败
          </span>
        )}

        <button
          type="button"
          onClick={onToggleInspector}
          className={`px-2.5 py-1 rounded-md border text-xs flex items-center gap-1.5 transition cursor-pointer ${
            inspectorOpen
              ? 'border-sky-500/50 bg-sky-500/15 text-sky-200'
              : 'border-slate-700/70 bg-slate-900/80 text-slate-400 hover:text-slate-200'
          }`}
        >
          <PanelRight className="w-3.5 h-3.5" />
          <span>检查器</span>
        </button>
      </div>
    </header>
  );
};
