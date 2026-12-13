import React from 'react';
import type { NeuralAction, ScaleMode } from '../types/neural';

interface ActionDockProps {
  actions: NeuralAction[];
  activeActionId: string;
  scale: ScaleMode;
  onSelectAction: (actionId: string) => void;
}

export const ActionDock: React.FC<ActionDockProps> = ({
  actions,
  activeActionId,
  scale,
  onSelectAction,
}) => {
  return (
    <div className="px-4 py-2 border-t border-slate-800/80 hud-glass flex flex-wrap items-center justify-between gap-2 z-10 shrink-0">
      <div className="flex flex-wrap items-center gap-2 overflow-x-auto">
        <span className="text-xs font-mono text-slate-500 mr-1">RING BUFFER:</span>
        {actions.map((act) => {
          const isActive = act.id === activeActionId;
          const isErr = act.status === 'error';
          return (
            <button
              key={act.id}
              type="button"
              onClick={() => onSelectAction(act.id)}
              className={`px-2.5 py-1 rounded-full border text-xs font-mono flex items-center gap-2 transition cursor-pointer ${
                isActive
                  ? isErr
                    ? 'bg-red-500/15 border-red-500/60 text-red-200'
                    : 'bg-sky-500/15 border-sky-400/60 text-sky-100'
                  : 'bg-slate-900/70 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  isActive
                    ? isErr
                      ? 'bg-red-500 shadow-[0_0_8px_#ef4444]'
                      : 'bg-sky-400 shadow-[0_0_8px_#38bdf8]'
                    : 'bg-slate-600'
                }`}
              />
              <span>[#{act.logNumber}]</span>
              <span className="hidden sm:inline">{act.shortTitle}</span>
              <span className={isErr ? 'text-red-400' : 'text-slate-500'}>
                {isErr ? 'ERR' : `${act.totalMs}ms`}
              </span>
            </button>
          );
        })}
      </div>

      <div className="text-xs font-mono text-slate-500 hidden lg:block">
        {scale === 'global'
          ? '未命中节点与连线保持冷灰 · 点击原点触发放电波前 · 双击下钻局部视图'
          : '点阵示波器切片 · ⌘/Ctrl+滚轮缩放 · 拖拽画布平移'}
      </div>
    </div>
  );
};
