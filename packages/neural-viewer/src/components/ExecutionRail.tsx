import React, { useEffect, useMemo, useRef } from 'react';
import { ArrowDown, ArrowUp, Code2, GitCommitHorizontal } from 'lucide-react';
import type { NeuralAction, TopologyNode } from '../types/neural';

export interface ExecutionListItem {
  key: string;
  actionId: string;
  targetNodeId: string;
  targetLabel: string;
  hopId?: string;
  line?: number;
  code: string;
  isError?: boolean;
}

interface ExecutionRailProps {
  actions: NeuralAction[];
  nodes: TopologyNode[];
  activeActionId: string;
  activeStepKey: string | null;
  onSelectStep: (item: ExecutionListItem) => void;
  onSelectAction: (actionId: string) => void;
}

export const ExecutionRail: React.FC<ExecutionRailProps> = ({
  actions,
  nodes,
  activeActionId,
  activeStepKey,
  onSelectStep,
  onSelectAction,
}) => {
  const nodeLabelMap = useMemo(() => new Map(nodes.map((n) => [n.id, n.label])), [nodes]);
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const { groups, flatItems } = useMemo(() => {
    const grouped: Array<{ action: NeuralAction; items: ExecutionListItem[] }> = [];
    const flat: ExecutionListItem[] = [];

    for (const action of actions) {
      const items: ExecutionListItem[] =
        action.codeSteps && action.codeSteps.length > 0
          ? action.codeSteps.map((step) => ({
              key: `${action.id}:${step.id}`,
              actionId: action.id,
              targetNodeId: step.targetNodeId,
              targetLabel: step.targetLabel,
              hopId: step.hopId,
              line: step.line,
              code: step.code,
            }))
          : action.hops.map((hop) => ({
              key: `${action.id}:${hop.id}`,
              actionId: action.id,
              targetNodeId: hop.to,
              targetLabel: nodeLabelMap.get(hop.to) ?? hop.to,
              hopId: hop.id,
              code: hop.payloadType,
              isError: hop.isError,
            }));

      grouped.push({ action, items });
      flat.push(...items);
    }

    return { groups: grouped, flatItems: flat };
  }, [actions, nodeLabelMap]);

  const resolvedActiveKey = useMemo(() => {
    if (activeStepKey && flatItems.some((item) => item.key === activeStepKey)) {
      return activeStepKey;
    }
    const firstOfAction = flatItems.find((item) => item.actionId === activeActionId);
    return firstOfAction?.key ?? flatItems[0]?.key ?? null;
  }, [activeActionId, activeStepKey, flatItems]);

  // Auto-scroll active execution row into view
  useEffect(() => {
    if (!resolvedActiveKey) return;
    const el = itemRefs.current.get(resolvedActiveKey);
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [resolvedActiveKey]);

  // Global Up/Down keyboard navigation across executed code lines
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (flatItems.length === 0) return;
      e.preventDefault();

      const currIdx = flatItems.findIndex((item) => item.key === resolvedActiveKey);
      const nextIdx =
        e.key === 'ArrowDown'
          ? currIdx < 0
            ? 0
            : Math.min(flatItems.length - 1, currIdx + 1)
          : currIdx <= 0
            ? 0
            : currIdx - 1;

      const nextItem = flatItems[nextIdx];
      if (nextItem) onSelectStep(nextItem);
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [flatItems, onSelectStep, resolvedActiveKey]);

  const activeIndex = flatItems.findIndex((i) => i.key === resolvedActiveKey);

  return (
    <aside className="w-full lg:w-[300px] xl:w-[330px] border-b lg:border-b-0 lg:border-r border-slate-800/80 hud-glass flex flex-col z-20 shrink-0 max-h-[32vh] lg:max-h-none">
      <div className="px-3.5 py-2.5 border-b border-slate-800/80 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Code2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
          <span className="text-xs font-mono font-semibold uppercase tracking-wider text-slate-300 truncate">
            EXECUTION SEQUENCE
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0 text-[11px] font-mono text-slate-400">
          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700/80 text-slate-300">
            <ArrowUp className="w-2.5 h-2.5" />
            <ArrowDown className="w-2.5 h-2.5" />
          </span>
          <span>
            {activeIndex >= 0 ? activeIndex + 1 : 0}/{flatItems.length}
          </span>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-2.5">
        {groups.map(({ action, items }, groupIdx) => {
          const isGroupActive = action.id === activeActionId;
          const isErr = action.status === 'error';

          return (
            <div
              key={action.id}
              className={`rounded-lg border transition-colors ${
                isGroupActive
                  ? isErr
                    ? 'border-red-500/40 bg-red-950/15'
                    : 'border-sky-500/35 bg-slate-900/75'
                  : 'border-slate-800/70 bg-slate-950/40'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  if (items[0]) onSelectStep(items[0]);
                  else onSelectAction(action.id);
                }}
                className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left border-b border-slate-800/60 cursor-pointer hover:bg-slate-800/40 rounded-t-lg"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[11px] font-mono text-slate-500 shrink-0">
                    #{groupIdx + 1}
                  </span>
                  <span
                    className={`text-xs font-mono font-semibold truncate ${
                      isGroupActive ? 'text-sky-200' : 'text-slate-300'
                    }`}
                  >
                    {action.shortTitle}
                  </span>
                </div>
                <span className="text-[10px] font-mono text-slate-500 shrink-0">
                  {items.length}步
                </span>
              </button>

              <div className="p-1 space-y-0.5">
                {items.map((item) => {
                  const isStepActive = item.key === resolvedActiveKey;
                  return (
                    <button
                      key={item.key}
                      ref={(el) => {
                        if (el) itemRefs.current.set(item.key, el);
                        else itemRefs.current.delete(item.key);
                      }}
                      type="button"
                      onClick={() => onSelectStep(item)}
                      className={`w-full text-left px-2 py-1.5 rounded transition cursor-pointer flex flex-col gap-0.5 ${
                        isStepActive
                          ? item.isError
                            ? 'bg-red-500/20 border border-red-400/50 text-red-100'
                            : 'bg-sky-500/20 border border-sky-400/50 text-slate-50 shadow-[0_0_12px_rgba(56,189,248,0.14)]'
                          : 'border border-transparent text-slate-400 hover:bg-slate-800/50 hover:text-slate-200'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0 font-mono text-[11px]">
                        {item.line !== undefined ? (
                          <span
                            className={`shrink-0 px-1 rounded text-[10px] ${
                              isStepActive
                                ? 'bg-sky-400/25 text-sky-200'
                                : 'bg-slate-800 text-slate-400'
                            }`}
                          >
                            L{item.line}
                          </span>
                        ) : (
                          <GitCommitHorizontal className="w-3 h-3 shrink-0 text-slate-500" />
                        )}
                        <span className="truncate">{item.code}</span>
                      </div>
                      <div className="flex items-center justify-end text-[10px] font-mono">
                        <span className={isStepActive ? 'text-amber-300' : 'text-slate-500'}>
                          → {item.targetLabel}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
};
