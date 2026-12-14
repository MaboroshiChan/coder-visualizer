import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExecutionRail, type ExecutionListItem } from './components/ExecutionRail';
import { NeuralCanvas } from './components/NeuralCanvas';
import { SignalInspector } from './components/SignalInspector';
import { TopBar } from './components/TopBar';
import { INITIAL_ACTIONS, TOPOLOGY_EDGES, TOPOLOGY_MODULES, TOPOLOGY_NODES } from './data/mockTopology';
import { computeDischargeSnapshot, getActionWaveDurationMs } from './engine/discharge';
import type { NeuralAction, ScaleMode, TopologySnapshot } from './types/neural';

const DEMO_SNAPSHOT: TopologySnapshot = {
  version: 1,
  projectName: 'Tauri Demo',
  granularity: 'demo',
  nodes: TOPOLOGY_NODES,
  edges: TOPOLOGY_EDGES,
  modules: TOPOLOGY_MODULES,
  actions: INITIAL_ACTIONS,
};

function isValidSnapshot(raw: unknown): raw is TopologySnapshot {
  if (!raw || typeof raw !== 'object') return false;
  const s = raw as Partial<TopologySnapshot>;
  return (
    Array.isArray(s.nodes) &&
    s.nodes.length > 0 &&
    Array.isArray(s.edges) &&
    Array.isArray(s.modules) &&
    Array.isArray(s.actions) &&
    s.actions.length > 0 &&
    typeof s.projectName === 'string'
  );
}

export function App() {
  const [scale, setScale] = useState<ScaleMode>('global');
  const [loadedSnapshot, setLoadedSnapshot] = useState<TopologySnapshot>(DEMO_SNAPSHOT);
  const [isCustomSnapshot, setIsCustomSnapshot] = useState<boolean>(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [actions, setActions] = useState<NeuralAction[]>(DEMO_SNAPSHOT.actions);
  const [activeActionId, setActiveActionId] = useState<string>(DEMO_SNAPSHOT.actions[0].id);
  const [selectedNodeId, setSelectedNodeId] = useState<string>('s_release');
  const [activeStepKey, setActiveStepKey] = useState<string | null>(null);
  const [focusedHopId, setFocusedHopId] = useState<string | null>(null);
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
      setActiveStepKey(null);
      setFocusedHopId(null);
      if (nextScale) setScale(nextScale);
      setFireKey((k) => k + 1);
    },
    [actions],
  );

  const handleSelectStep = useCallback(
    (item: ExecutionListItem) => {
      setActiveStepKey(item.key);
      setFocusedHopId(item.hopId ?? null);
      setSelectedNodeId(item.targetNodeId);
      if (item.actionId !== activeActionId) {
        setActiveActionId(item.actionId);
        setFireKey((k) => k + 1);
      }
    },
    [activeActionId],
  );

  const handleReplay = useCallback(() => {
    setFireKey((k) => k + 1);
  }, []);

  const applySnapshot = useCallback((next: TopologySnapshot, custom: boolean) => {
    setLoadedSnapshot(next);
    setIsCustomSnapshot(custom);
    setImportError(null);
    setActions(next.actions);
    const firstAction = next.actions[0];
    setActiveActionId(firstAction.id);
    const firstStep = firstAction.codeSteps?.[0];
    const lastHop = firstAction.hops[firstAction.hops.length - 1];
    setSelectedNodeId(
      firstAction.errorNodeId ?? firstStep?.targetNodeId ?? lastHop?.to ?? next.nodes[0].id,
    );
    setActiveStepKey(firstStep ? `${firstAction.id}:${firstStep.id}` : null);
    setFocusedHopId(firstStep?.hopId ?? null);
    setFireKey((k) => k + 1);
  }, []);

  const handleImportSnapshot = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const parsed: unknown = JSON.parse(text);
        if (!isValidSnapshot(parsed)) {
          setImportError('JSON 缺少有效的 nodes / actions / projectName');
          return;
        }
        applySnapshot(parsed, true);
      } catch (err) {
        setImportError(err instanceof Error ? err.message : '无法解析 JSON 文件');
      }
    },
    [applySnapshot],
  );

  const handleResetDemo = useCallback(() => {
    applySnapshot(DEMO_SNAPSHOT, false);
  }, [applySnapshot]);

  const handleSimulateBurst = useCallback(() => {
    const baseActions = loadedSnapshot.actions;
    const template = baseActions[simIdxRef.current % baseActions.length];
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
    setSelectedNodeId(cloned.errorNodeId ?? lastHop?.to ?? loadedSnapshot.nodes[0].id);
    setFireKey((k) => k + 1);
  }, [loadedSnapshot]);

  const selectedNode = useMemo(
    () => loadedSnapshot.nodes.find((n) => n.id === selectedNodeId) ?? loadedSnapshot.nodes[0],
    [loadedSnapshot.nodes, selectedNodeId],
  );

  const hasSelectedNodeFired = snapshot.nodeStates.has(selectedNode.id);

  return (
    <div className="h-screen w-screen flex flex-col bg-[#090e16] text-slate-200 overflow-hidden">
      <TopBar
        scale={scale}
        projectName={loadedSnapshot.projectName}
        isCustomSnapshot={isCustomSnapshot}
        importError={importError}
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
        onImportSnapshot={handleImportSnapshot}
        onResetDemo={handleResetDemo}
      />

      <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
        <ExecutionRail
          actions={actions}
          nodes={loadedSnapshot.nodes}
          activeActionId={activeAction.id}
          activeStepKey={activeStepKey}
          onSelectStep={handleSelectStep}
          onSelectAction={(id) => triggerAction(id)}
        />

        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <NeuralCanvas
            scale={scale}
            nodes={loadedSnapshot.nodes}
            edges={loadedSnapshot.edges}
            modules={loadedSnapshot.modules}
            actions={loadedSnapshot.actions}
            activeAction={activeAction}
            snapshot={snapshot}
            speed={speed}
            selectedNodeId={selectedNodeId}
            focusedHopId={focusedHopId}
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
