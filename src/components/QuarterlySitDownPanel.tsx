import { useMemo, useState, type FormEvent } from 'react';
import {
  LIFE_DOMAINS,
  type LifeDomain,
  type ThreeWeekCycle,
} from '../engine/index.ts';
import {
  STRATEGIC_HORIZONS,
  addAlignedGoal,
  assignNodeToCycle,
  buildQuarterlyReflectionSummary,
  planQuarterWithFourCycles,
  setCycleStatus,
  type StrategicHorizon,
} from '../rituals/index.ts';
import { useAppStore } from '../store/appStore.ts';
import {
  DOMAIN_LABELS,
  HORIZON_LABELS,
  getDefaultQuarterPlan,
} from './labels.ts';

const STRATEGIC_LABELS: Record<StrategicHorizon, string> = {
  life: 'Life Goal (North Star)',
  six_month: '6-Month Horizon (Sector)',
  quarterly: 'Quarterly Goal (3-Month System)',
};

export function QuarterlySitDownPanel() {
  const graph = useAppStore((state) => state.graph);
  const mutateGraphAndPersist = useAppStore((state) => state.mutateGraphAndPersist);

  const [goalTitle, setGoalTitle] = useState('');
  const [goalDomain, setGoalDomain] = useState<LifeDomain>('work_career');
  const [goalHorizon, setGoalHorizon] = useState<StrategicHorizon>('quarterly');
  const [goalParentId, setGoalParentId] = useState('');

  const [initialQuarterPlan] = useState(() => getDefaultQuarterPlan());
  const [quarterLabel, setQuarterLabel] = useState(initialQuarterPlan.quarterLabel);
  const [quarterStartDate, setQuarterStartDate] = useState(initialQuarterPlan.startDate);
  const [cycleTitles, setCycleTitles] = useState<[string, string, string, string]>([
    '',
    '',
    '',
    '',
  ]);
  const [selectedGoalIds, setSelectedGoalIds] = useState<string[]>([]);
  const [activateFirst, setActivateFirst] = useState(true);

  const [assignNodeId, setAssignNodeId] = useState('');
  const [assignCycleId, setAssignCycleId] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reflection = useMemo(
    () => (graph ? buildQuarterlyReflectionSummary(graph, new Date().toISOString()) : null),
    [graph],
  );

  if (!graph || !reflection) {
    return (
      <section className="card">
        <p className="card-description">Loading Quarterly Sit-Down…</p>
      </section>
    );
  }

  const eligibleParents = graph.nodes.filter((node) => {
    if (node.status === 'archived') return false;
    if (goalHorizon === 'six_month') return node.horizon === 'life';
    if (goalHorizon === 'quarterly') {
      return node.horizon === 'six_month' || node.horizon === 'life';
    }
    return false;
  });

  const quarterlyGoals = graph.nodes.filter(
    (n) => n.horizon === 'quarterly' && n.status !== 'archived',
  );
  const validSelectedGoalIds = selectedGoalIds.filter((id) =>
    quarterlyGoals.some((g) => g.id === id),
  );
  const assignableNodes = graph.nodes.filter(
    (n) =>
      n.status !== 'archived' &&
      (n.type === 'initiative' || n.type === 'task'),
  );

  async function runMutation(
    fn: Parameters<typeof mutateGraphAndPersist>[0]['updater'],
    msg: string,
  ): Promise<boolean> {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await mutateGraphAndPersist({ updater: fn });
      setNotice(msg);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save ritual changes.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleAddGoal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!goalTitle.trim()) {
      setError('Goal title cannot be empty.');
      return;
    }
    const ok = await runMutation(
      (g, now) =>
        addAlignedGoal(g, {
          title: goalTitle,
          domain: goalDomain,
          horizon: goalHorizon,
          ...(goalHorizon !== 'life' && goalParentId ? { parentId: goalParentId } : {}),
          now,
        }),
      `Added ${STRATEGIC_LABELS[goalHorizon]} "${goalTitle.trim()}".`,
    );
    if (ok) {
      setGoalTitle('');
      setGoalParentId('');
    }
  }

  async function handleGenerateQuarter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!quarterLabel.trim() || !quarterStartDate.trim()) {
      setError('Provide quarter label and start date.');
      return;
    }
    await runMutation(
      (g, now) =>
        planQuarterWithFourCycles(g, {
          quarterLabel,
          startDate: `${quarterStartDate}T00:00:00.000Z`,
          cycleTitles,
          goalIds: validSelectedGoalIds,
          activateFirst,
          now,
        }).graph,
      `Generated 4 × 3-week cycles for ${quarterLabel}.`,
    );
  }

  return (
    <div className="ritual-stack">
      <section className="card" aria-labelledby="quarterly-reflect-heading">
        <h2 id="quarterly-reflect-heading" className="card-title">
          90-Day Reflection Summary
        </h2>
        <dl className="vault-meta">
          <div>
            <dt>Completed (Last 90 Days)</dt>
            <dd>
              {reflection.completedTotal} total ({reflection.completedGoals} goals,{' '}
              {reflection.completedInitiatives} initiatives, {reflection.completedTasks}{' '}
              tasks)
            </dd>
          </div>
          <div>
            <dt>Time Estimate Calibration</dt>
            <dd>
              {reflection.calibrationFactor.toFixed(2)}x ({reflection.calibrationSamples}{' '}
              samples)
            </dd>
          </div>
          <div>
            <dt>Aligned Horizons</dt>
            <dd>
              {reflection.strategicCounts.life} Life · {reflection.strategicCounts.six_month}{' '}
              6-Month · {reflection.strategicCounts.quarterly} Quarterly
            </dd>
          </div>
          <div>
            <dt>Skills Unlocked</dt>
            <dd>
              {reflection.unlockedSkills.length > 0
                ? reflection.unlockedSkills.join(', ')
                : 'None yet'}
            </dd>
          </div>
        </dl>
      </section>

      {error ? (
        <div className="alert-error" role="alert">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="alert-success" role="status">
          {notice}
        </div>
      ) : null}

      <section className="card" aria-labelledby="quarterly-align-heading">
        <h2 id="quarterly-align-heading" className="card-title">
          Align Strategic Horizons (No Annual Tracking)
        </h2>
        <form className="onboarding-form" onSubmit={handleAddGoal} noValidate>
          <div className="field">
            <label htmlFor="q-goal-title">Goal Title</label>
            <input
              id="q-goal-title"
              type="text"
              placeholder="e.g., Ship open-source 3D compass or Run half-marathon"
              value={goalTitle}
              onChange={(e) => setGoalTitle(e.target.value)}
              disabled={busy}
            />
          </div>

          <div className="grid-two">
            <div className="field">
              <label htmlFor="q-goal-horizon">Horizon</label>
              <select
                id="q-goal-horizon"
                value={goalHorizon}
                onChange={(e) => {
                  setGoalHorizon(e.target.value as StrategicHorizon);
                  setGoalParentId('');
                }}
                disabled={busy}
              >
                {STRATEGIC_HORIZONS.map((h) => (
                  <option key={h} value={h}>
                    {STRATEGIC_LABELS[h]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="q-goal-domain">Life Domain</label>
              <select
                id="q-goal-domain"
                value={goalDomain}
                onChange={(e) => setGoalDomain(e.target.value as LifeDomain)}
                disabled={busy}
              >
                {LIFE_DOMAINS.map((d) => (
                  <option key={d} value={d}>
                    {DOMAIN_LABELS[d]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {goalHorizon !== 'life' && eligibleParents.length > 0 ? (
            <div className="field">
              <label htmlFor="q-goal-parent">Align Under Parent Horizon</label>
              <select
                id="q-goal-parent"
                value={goalParentId}
                onChange={(e) => setGoalParentId(e.target.value)}
                disabled={busy}
              >
                <option value="">Standalone</option>
                {eligibleParents.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} ({HORIZON_LABELS[p.horizon]})
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <button type="submit" className="btn-primary" disabled={busy}>
            Add Aligned Goal
          </button>
        </form>
      </section>

      <section className="card" aria-labelledby="quarterly-cycles-heading">
        <h2 id="quarterly-cycles-heading" className="card-title">
          Break Quarter into 4 × 3-Week Cycles
        </h2>
        <form className="onboarding-form" onSubmit={handleGenerateQuarter} noValidate>
          <div className="grid-two">
            <div className="field">
              <label htmlFor="quarter-label">Quarter Label</label>
              <input
                id="quarter-label"
                type="text"
                value={quarterLabel}
                onChange={(e) => setQuarterLabel(e.target.value)}
                disabled={busy}
              />
            </div>
            <div className="field">
              <label htmlFor="quarter-start">Start Date</label>
              <input
                id="quarter-start"
                type="date"
                value={quarterStartDate}
                onChange={(e) => setQuarterStartDate(e.target.value)}
                disabled={busy}
              />
            </div>
          </div>

          <div className="grid-two">
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="field">
                <label htmlFor={`cycle-title-${idx + 1}`}>
                  Cycle {idx + 1} Focus (optional)
                </label>
                <input
                  id={`cycle-title-${idx + 1}`}
                  type="text"
                  placeholder={`${quarterLabel} · Cycle ${idx + 1}`}
                  value={cycleTitles[idx]}
                  onChange={(e) => {
                    const next: [string, string, string, string] = [...cycleTitles] as [
                      string,
                      string,
                      string,
                      string,
                    ];
                    next[idx] = e.target.value;
                    setCycleTitles(next);
                  }}
                  disabled={busy}
                />
              </div>
            ))}
          </div>

          {quarterlyGoals.length > 0 ? (
            <div className="field">
              <span className="muted-note">Link Quarterly Goals:</span>
              <div className="preset-row">
                {quarterlyGoals.map((goal) => {
                  const selected = validSelectedGoalIds.includes(goal.id);
                  return (
                    <button
                      key={goal.id}
                      type="button"
                      className={selected ? 'btn-toggle active' : 'btn-toggle'}
                      onClick={() =>
                        setSelectedGoalIds((prev) =>
                          selected
                            ? prev.filter((id) => id !== goal.id)
                            : [...prev, goal.id],
                        )
                      }
                    >
                      {goal.title}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={activateFirst}
              onChange={(e) => setActivateFirst(e.target.checked)}
              disabled={busy}
            />
            <span>Activate Cycle 1 immediately</span>
          </label>

          <button type="submit" className="btn-primary" disabled={busy}>
            Generate 4 × 3-Week Cycles
          </button>
        </form>

        {graph.cycles.length > 0 ? (
          <div className="deferred-log-box">
            <h3 className="pick-title">Cycles ({graph.cycles.length})</h3>
            {(() => {
              const latestEndMs = Math.max(
                ...graph.cycles.map((c) => Date.parse(c.endDate)).filter((n) => !Number.isNaN(n)),
              );
              if (!Number.isFinite(latestEndMs)) return null;
              const restStart = new Date(latestEndMs + 1).toISOString().slice(0, 10);
              const restEnd = new Date(latestEndMs + 7 * 86_400_000).toISOString().slice(0, 10);
              return (
                <p className="muted-note" style={{ margin: 0 }}>
                  Suggested review &amp; rest week after Cycle 4: <strong>{restStart}</strong> →{' '}
                  <strong>{restEnd}</strong>
                </p>
              );
            })()}
            <ul className="ritual-list">
              {graph.cycles.map((cycle) => (
                <li key={cycle.id} className="ritual-list-row">
                  <div>
                    <strong>{cycle.title}</strong>
                    <div className="muted-note">
                      {cycle.startDate.slice(0, 10)} → {cycle.endDate.slice(0, 10)} ·{' '}
                      {cycle.status}
                    </div>
                  </div>
                  <select
                    aria-label={`Status for ${cycle.title}`}
                    value={cycle.status}
                    disabled={busy}
                    onChange={(e) =>
                      void runMutation(
                        (g, now) =>
                          setCycleStatus(
                            g,
                            cycle.id,
                            e.target.value as ThreeWeekCycle['status'],
                            now,
                          ),
                        `Updated "${cycle.title}" status.`,
                      )
                    }
                  >
                    <option value="planned">planned</option>
                    <option value="active">active</option>
                    <option value="completed">completed</option>
                  </select>
                </li>
              ))}
            </ul>

            {assignableNodes.length > 0 ? (
              <div className="dep-builder" style={{ marginTop: '0.65rem' }}>
                <select
                  aria-label="Node to assign to cycle"
                  value={assignNodeId}
                  onChange={(e) => setAssignNodeId(e.target.value)}
                  disabled={busy}
                >
                  <option value="">Assign node to cycle…</option>
                  {assignableNodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.title}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Target cycle"
                  value={assignCycleId}
                  onChange={(e) => setAssignCycleId(e.target.value)}
                  disabled={busy}
                >
                  <option value="">Unassign</option>
                  {graph.cycles.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn-inline"
                  disabled={!assignNodeId || busy}
                  onClick={() =>
                    void runMutation(
                      (g, now) =>
                        assignNodeToCycle(
                          g,
                          assignNodeId,
                          assignCycleId || undefined,
                          now,
                        ),
                      'Updated cycle assignment.',
                    )
                  }
                >
                  Assign
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
