import React from 'react';
import { AlertTriangle, Clock, Code2, Layers } from 'lucide-react';
import type { NeuralAction, TopologyNode } from '../types/neural';

interface SignalInspectorProps {
  node: TopologyNode | null;
  activeAction: NeuralAction;
  hasFired: boolean;
}

export const SignalInspector: React.FC<SignalInspectorProps> = ({
  node,
  activeAction,
  hasFired,
}) => {
  if (!node) return null;

  const detail = activeAction.nodeDetails[node.id];
  const isErrNode = activeAction.status === 'error' && activeAction.errorNodeId === node.id;

  return (
    <aside className="w-full lg:w-[320px] border-t lg:border-t-0 lg:border-l border-slate-800/80 hud-glass flex flex-col z-20 shrink-0 max-h-[42vh] lg:max-h-none">
      <div className="px-4 py-2.5 border-b border-slate-800/80 flex items-center justify-between">
        <span className="text-xs font-mono font-semibold uppercase tracking-wider text-slate-400">
          SIGNAL INSPECTOR
        </span>
        <span
          className={`text-xs font-mono px-2 py-0.5 rounded border ${
            isErrNode
              ? 'border-red-500/50 bg-red-500/15 text-red-300'
              : detail && hasFired
                ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
                : 'border-slate-700 bg-slate-900 text-slate-400'
          }`}
        >
          {isErrNode ? 'ERROR' : detail ? (hasFired ? 'FIRED' : 'PENDING') : 'DORMANT'}
        </span>
      </div>

      <div className="p-4 space-y-4 overflow-y-auto flex-1 text-xs">
        {/* Node Identity */}
        <div className="p-3 rounded-lg bg-slate-900/80 border border-slate-800 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono font-semibold text-sm text-slate-100 truncate">
              {node.label}
            </span>
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                detail && hasFired
                  ? isErrNode
                    ? 'bg-red-500 shadow-[0_0_8px_#ef4444]'
                    : 'bg-sky-400 shadow-[0_0_8px_#38bdf8]'
                  : 'bg-slate-600'
              }`}
            />
          </div>
          <div className="flex items-center gap-1.5 font-mono text-xs text-sky-400 break-all">
            <Code2 className="w-3.5 h-3.5 shrink-0 text-slate-500" />
            <span>{node.uri}</span>
          </div>
          <div className="flex items-center gap-1.5 font-mono text-xs text-slate-500">
            <Layers className="w-3.5 h-3.5 shrink-0" />
            <span>Layer: {node.layer.toUpperCase()}</span>
          </div>
        </div>

        {/* Error Lockpoint */}
        {isErrNode && activeAction.errorMessage && (
          <div className="p-3 rounded-lg border border-red-500/50 bg-red-500/10 space-y-1.5">
            <div className="flex items-center gap-1.5 font-mono font-semibold text-xs text-red-400">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>ERROR LOCKPOINT</span>
            </div>
            <div className="font-mono text-xs text-red-100 break-words">
              {activeAction.errorMessage}
            </div>
          </div>
        )}

        {/* Type Contract & Tracing Stream */}
        {detail ? (
          <>
            <div className="space-y-1.5">
              <div className="font-mono text-xs text-slate-400 uppercase tracking-wider">
                Payload Type &amp; Timing
              </div>
              <div className="p-3 rounded-lg bg-slate-900/80 border border-slate-800 font-mono text-xs space-y-2">
                <div>
                  <span className="text-slate-500">In: </span>
                  <span className="text-slate-200">{detail.inType}</span>
                </div>
                <div>
                  <span className="text-slate-500">Out: </span>
                  <span className={isErrNode ? 'text-red-300' : 'text-emerald-300'}>
                    {detail.outType}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-slate-500" />
                  <span className="text-slate-500">Span: </span>
                  <span className="text-amber-300">{detail.durationMs} ms</span>
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="font-mono text-xs text-slate-400 uppercase tracking-wider">
                Tracing Stream
              </div>
              <div className="space-y-1.5">
                {detail.logs.map((line, i) => (
                  <div
                    key={i}
                    className={`p-2.5 rounded bg-slate-950/90 border border-slate-800/90 font-mono text-xs break-words ${
                      line.includes('[ERROR]') ? 'text-red-300 border-red-500/30' : 'text-slate-300'
                    }`}
                  >
                    {line}
                  </div>
                ))}
              </div>
            </div>
          </>
        ) : (
          <div className="p-3 rounded-lg border border-dashed border-slate-800 text-slate-500 font-mono text-xs leading-relaxed">
            该节点未参与当前 <span className="text-slate-300">{activeAction.id}</span> 的放电链路，保持冷灰休眠状态。
          </div>
        )}
      </div>
    </aside>
  );
};
