import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActionDock } from './components/ActionDock';
import { NeuralCanvas } from './components/NeuralCanvas';
import { SignalInspector } from './components/SignalInspector';
import { TopBar } from './components/TopBar';
import { INITIAL_ACTIONS, TOPOLOGY_EDGES, TOPOLOGY_MODULES, TOPOLOGY_NODES } from './data/mockTopology';
import { computeDischargeSnapshot, getActionWaveDurationMs } from './engine/discharge';
import type { NeuralAction, ScaleMode } from './types/neural';

export function App() {
  const [scale, setScale] = useState<ScaleMode>('global');
  const [actions, setActions] = useState<NeuralAction[]>(INITIAL_ACTIONS);
  const [activeActionId, setActiveActionId] = useState<string>(INITIAL_ACTIONS[0].id);
  const [selectedNodeId, setSelectedNodeId] = useState<string>('s_release');
  const [speed, setSpeed] = useState<number>(1);
  const [showPayloads, setShowPayloads] = useState<boolean>(false);
  const [showDormantLabels, setShowDormantLabels] = useState<boolean>(false);
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(true);

  // Elapsed time in ms since the current neural discharge started
  const [elapsedMs, setElapsedMs] = useState<number>(0);
  const [fireKey, setFireKey] = useState<number>(0);
  const logSeqRef = useRef<number>(109);
  const simIdxRef = useRef<number>(1);

  const activeAction = useMemo(
    () => actions.find((a) => a.id === activeActionId) ?? actions[0],
    [actions, activeActionId],
  );

  // 60fps requestAnimationFrame discharge propagation clock
  useEffect(() => {
    const totalMs = getActionWaveDurationMs(activeAction);
    let rafId = 0;
    let startTime: number | null = null;
    setElapsedMs(0);

    const tick = (now: number) => {
      if (startTime === null) startTime = now;
      const elapsed = (now - startTime) * speed;
      setElapsedMs(elapsed);
      if (elapsed < totalMs) {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [activeAction, speed, fireKey]);

  const snapshot = useMemo(
    () => computeDischargeSnapshot(activeAction, elapsedMs),
    [activeAction, elapsedMs],
  );

  const triggerAction = useCallback(
    (actionId: string, nextScale?: ScaleMode) => {
      const target = actions.find((a) => a.id === actionId);
      if (!target) return;
      setActiveActionId(actionId);
      const lastHop = target.hops[target.hops.length - 1];
      setSelectedNodeId(target.errorNodeId ?? lastHop?.to ?? 'c_toolbar');
      if (nextScale) setScale(nextScale);
      setFireKey((k) => k + 1);
    },
    [actions],
  );

  const handleReplay = useCallback(() => {
    setFireKey((k) => k + 1);
  }, []);

  const handleSimulateBurst = useCallback(() => {
    const template = INITIAL_ACTIONS[simIdxRef.current % INITIAL_ACTIONS.length];
    simIdxRef.current += 1;
    const nextLogNum = logSeqRef.current;
    logSeqRef.current += 1;

    const now = new Date();
    const pad = (n: number, w = 2) => String(n).padStart(w, '0');
    const ts = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`;
    const randomId = `act_${Math.random().toString(36).slice(2, 6)}`;

    const cloned: NeuralAction = {
      ...template,
      id: randomId,
      logNumber: nextLogNum,
      timestamp: ts,
    };

    setActions((prev) => [cloned, ...prev].slice(0, 8));
    setActiveActionId(cloned.id);
    const lastHop = cloned.hops[cloned.hops.length - 1];
    setSelectedNodeId(cloned.errorNodeId ?? lastHop?.to ?? 'c_toolbar');
    setFireKey((k) => k + 1);
  }, []);

  const selectedNode = useMemo(
    () => TOPOLOGY_NODES.find((n) => n.id === selectedNodeId) ?? TOPOLOGY_NODES[0],
    [selectedNodeId],
  );

  const hasSelectedNodeFired = snapshot.nodeStates.has(selectedNode.id);

  return (
    <div className="h-screen w-screen flex flex-col bg-[#090e16] text-slate-200 overflow-hidden">
      <TopBar
        scale={scale}
        activeAction={activeAction}
        speed={speed}
        showPayloads={showPayloads}
        showDormantLabels={showDormantLabels}
        inspectorOpen={inspectorOpen}
        isFiring={!snapshot.isComplete}
        onChangeScale={(next) => {
          setScale(next);
          setFireKey((k) => k + 1);
        }}
        onReplay={handleReplay}
        onSimulateBurst={handleSimulateBurst}
        onChangeSpeed={(nextSpeed) => {
          setSpeed(nextSpeed);
          setFireKey((k) => k + 1);
        }}
        onToggleSecondary={() => {
          if (scale === 'global') setShowDormantLabels((v) => !v);
          else setShowPayloads((v) => !v);
        }}
        onToggleInspector={() => setInspectorOpen((v) => !v)}
      />

      <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <NeuralCanvas
            scale={scale}
            nodes={TOPOLOGY_NODES}
            edges={TOPOLOGY_EDGES}
            modules={TOPOLOGY_MODULES}
            actions={INITIAL_ACTIONS}
            activeAction={activeAction}
            snapshot={snapshot}
            speed={speed}
            selectedNodeId={selectedNodeId}
            showPayloads={showPayloads}
            showDormantLabels={showDormantLabels}
            onSelectNode={(id) => {
              setSelectedNodeId(id);
              setInspectorOpen(true);
            }}
            onSelectAction={(id) => triggerAction(id)}
            onDrillToLocal={(id) => triggerAction(id, 'local')}
            onBackToGlobal={() => {
              setScale('global');
              setFireKey((k) => k + 1);
            }}
          />

          <ActionDock
            actions={actions}
            activeActionId={activeAction.id}
            scale={scale}
            onSelectAction={(id) => triggerAction(id)}
          />
        </div>

        {inspectorOpen && (
          <SignalInspector
            node={selectedNode}
            activeAction={activeAction}
            hasFired={hasSelectedNodeFired}
          />
        )}
      </div>
    </div>
  );
}

export default App;
