import { Component, Suspense, lazy, useMemo, useState, type ReactNode } from 'react';
import {
  LIFE_DOMAINS,
  recommendNextAction,
  type LifeDomain,
} from '../engine/index.ts';
import { buildGalaxySceneData } from '../galaxy/index.ts';
import { useAppStore } from '../store/appStore.ts';
import { DOMAIN_LABELS, HORIZON_LABELS } from './labels.ts';

const LazyGalaxy3DCanvas = lazy(() => import('./Galaxy3DCanvas.tsx'));

class CanvasErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error.message };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="alert-error" role="alert">
          3D Galaxy renderer unavailable: {this.state.message}
        </div>
      );
    }
    return this.props.children;
  }
}

export function Galaxy3DPanel() {
  const graph = useAppStore((state) => state.graph);
  const habits = useAppStore((state) => state.habits);
  const presentationMode = useAppStore((state) => state.presentationMode);
  const compassMinutesInput = useAppStore((state) => state.compassMinutesInput);
  const compassEnergy = useAppStore((state) => state.compassEnergy);
  const compassMoodTagsInput = useAppStore((state) => state.compassMoodTagsInput);
  const compassExcludedIds = useAppStore((state) => state.compassExcludedIds);
  const galaxyFocusNodeId = useAppStore((state) => state.galaxyFocusNodeId);
  const setGalaxyFocusNodeId = useAppStore((state) => state.setGalaxyFocusNodeId);

  const [domainFilter, setDomainFilter] = useState<LifeDomain | 'all'>('all');
  const [includeCompleted, setIncludeCompleted] = useState(true);
  const [includeHibernating, setIncludeHibernating] = useState(true);
  const [flyTrigger, setFlyTrigger] = useState(0);

  const parsedMinutes = Number(compassMinutesInput);
  const availableMinutes =
    Number.isFinite(parsedMinutes) && parsedMinutes >= 1 ? Math.floor(parsedMinutes) : 0;
  const moodTags = useMemo(
    () =>
      compassMoodTagsInput
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
    [compassMoodTagsInput],
  );

  const recommendedNodeId = useMemo(() => {
    if (!graph || !habits) return null;
    const context = {
      availableMinutes,
      energyLevel: compassEnergy,
      moodTags,
      now: new Date().toISOString(),
    };
    const rec =
      presentationMode === 'quick-win'
        ? recommendNextAction(graph, habits, context, {
            mode: 'quick-win',
            excludeIds: compassExcludedIds,
          })
        : recommendNextAction(graph, habits, context, {
            mode: 'reroll',
            excludeIds: compassExcludedIds,
          });
    return rec.primary?.kind === 'node' ? rec.primary.id : null;
  }, [
    graph,
    habits,
    presentationMode,
    availableMinutes,
    compassEnergy,
    moodTags,
    compassExcludedIds,
  ]);

  const sceneData = useMemo(
    () =>
      graph
        ? buildGalaxySceneData(graph, {
            domainFilter,
            includeCompleted,
            includeHibernating,
            recommendedNodeId,
          })
        : null,
    [graph, domainFilter, includeCompleted, includeHibernating, recommendedNodeId],
  );

  if (!graph || !sceneData) {
    return (
      <section className="card">
        <p className="card-description">Loading 3D Life-Graph…</p>
      </section>
    );
  }

  const recommendedVisible = Boolean(
    recommendedNodeId && sceneData.nodes.some((n) => n.id === recommendedNodeId),
  );
  const focusVisible = Boolean(
    galaxyFocusNodeId && sceneData.nodes.some((n) => n.id === galaxyFocusNodeId),
  );
  const activeFocusId = focusVisible
    ? galaxyFocusNodeId
    : recommendedVisible
      ? recommendedNodeId
      : null;
  const inspectedNode =
    sceneData.nodes.find((n) => n.id === activeFocusId) ?? sceneData.nodes[0] ?? null;

  return (
    <section className="card" aria-labelledby="galaxy-heading">
      <div className="ready-header">
        <div>
          <h2 id="galaxy-heading" className="card-title">
            3D Life-Graph Galaxy
          </h2>
          <p className="muted-note" style={{ margin: 0 }}>
            {sceneData.stats.completedCount} illuminated · {sceneData.stats.unlockedCount}{' '}
            unlocked · {sceneData.stats.lockedCount} fog-locked (habits kept separate)
          </p>
        </div>

        <button
          type="button"
          className="btn-primary"
          disabled={!recommendedNodeId}
          onClick={() => {
            if (recommendedNodeId) {
              if (!recommendedVisible) {
                setDomainFilter('all');
                setIncludeCompleted(true);
                setIncludeHibernating(true);
              }
              setGalaxyFocusNodeId(recommendedNodeId);
              setFlyTrigger((t) => t + 1);
            }
          }}
        >
          Fly to Recommended
        </button>
      </div>

      <div className="galaxy-toolbar">
        <select
          aria-label="Filter galaxy by life domain"
          value={domainFilter}
          onChange={(e) => setDomainFilter(e.target.value as LifeDomain | 'all')}
        >
          <option value="all">All 6 Domains</option>
          {LIFE_DOMAINS.map((domain) => (
            <option key={domain} value={domain}>
              {DOMAIN_LABELS[domain]}
            </option>
          ))}
        </select>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={includeCompleted}
            onChange={(e) => setIncludeCompleted(e.target.checked)}
          />
          <span>Completed</span>
        </label>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={includeHibernating}
            onChange={(e) => setIncludeHibernating(e.target.checked)}
          />
          <span>Hibernating</span>
        </label>
      </div>

      {sceneData.nodes.length === 0 ? (
        <p className="card-description">
          No graph nodes match the current filters yet. Triage captures into your graph to
          illuminate the 3D galaxy.
        </p>
      ) : (
        <CanvasErrorBoundary>
          <Suspense
            fallback={
              <div className="galaxy-fallback">
                <p className="card-description">Loading 3D WebGL engine…</p>
              </div>
            }
          >
            <LazyGalaxy3DCanvas
              sceneData={sceneData}
              focusNodeId={activeFocusId}
              flyTrigger={flyTrigger}
              onSelectNode={(nodeId) => {
                setGalaxyFocusNodeId(nodeId);
                setFlyTrigger((t) => t + 1);
              }}
            />
          </Suspense>
        </CanvasErrorBoundary>
      )}

      {inspectedNode ? (
        <div className="compass-pick" style={{ marginTop: '1rem' }}>
          <div className="ready-header" style={{ marginBottom: '0.4rem' }}>
            <span className="badge">
              {inspectedNode.fogState} · {HORIZON_LABELS[inspectedNode.horizon]}
            </span>
            <span className="muted-note">
              {DOMAIN_LABELS[inspectedNode.domain]} · ~{inspectedNode.estimatedMinutes} min
            </span>
          </div>
          <h3 className="pick-title">{inspectedNode.title}</h3>
          <p className="muted-note" style={{ margin: 0 }}>
            Status: {inspectedNode.status}
            {inspectedNode.blockingIds.length > 0
              ? ` · Blocked by ${inspectedNode.blockingIds.length} sequential dep(s)`
              : ' · No sequential blockers'}
            {inspectedNode.skillUnlocked
              ? ` · Skill: ${inspectedNode.skillUnlocked}`
              : ''}
          </p>
        </div>
      ) : null}

      {sceneData.stats.unlockedSkills.length > 0 ? (
        <div className="deferred-log-box">
          <h3 className="pick-title">
            Unlocked Skill Tree ({sceneData.stats.unlockedSkills.length})
          </h3>
          <ul className="chip-list">
            {sceneData.stats.unlockedSkills.map((skill) => (
              <li key={skill} className="chip">
                {skill}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
