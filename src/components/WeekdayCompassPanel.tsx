import { useMemo, useState } from 'react';
import {
  DEFAULT_MAX_REROLLS,
  DEFAULT_SCORING_WEIGHTS,
  ENERGY_LEVELS,
  MAX_FEATURE_WEIGHT,
  MIN_FEATURE_WEIGHT,
  dropNodeWithLesson,
  normalizeWeights,
  recommendNextAction,
  type AdaptiveScoringWeights,
  type EnergyLevel,
  type ScoredCandidate,
} from '../engine/index.ts';
import { useAppStore } from '../store/appStore.ts';

const TIME_PRESETS = [15, 30, 45, 60, 90] as const;

const WEIGHT_FIELDS: ReadonlyArray<{
  key: keyof AdaptiveScoringWeights;
  label: string;
}> = [
  { key: 'urgency', label: 'Urgency' },
  { key: 'moodEnergyFit', label: 'Mood / Energy Fit' },
  { key: 'graphUnlockValue', label: 'Graph Unlock Value' },
  { key: 'activeCycle', label: 'Active Cycle' },
  { key: 'staleness', label: 'Staleness' },
];

export function WeekdayCompassPanel() {
  const graph = useAppStore((state) => state.graph);
  const habits = useAppStore((state) => state.habits);
  const presentationMode = useAppStore((state) => state.presentationMode);
  const setPresentationMode = useAppStore((state) => state.setPresentationMode);
  const compassMinutesInput = useAppStore((state) => state.compassMinutesInput);
  const setCompassMinutesInput = useAppStore((state) => state.setCompassMinutesInput);
  const compassEnergy = useAppStore((state) => state.compassEnergy);
  const setCompassEnergy = useAppStore((state) => state.setCompassEnergy);
  const compassMoodTagsInput = useAppStore((state) => state.compassMoodTagsInput);
  const setCompassMoodTagsInput = useAppStore((state) => state.setCompassMoodTagsInput);
  const excludedIds = useAppStore((state) => state.compassExcludedIds);
  const rerollsUsed = useAppStore((state) => state.compassRerollsUsed);
  const acceptedId = useAppStore((state) => state.compassAcceptedId);
  const setAcceptedId = useAppStore((state) => state.setCompassAcceptedId);
  const excludeCompassCandidate = useAppStore((state) => state.excludeCompassCandidate);
  const resetCompassSkips = useAppStore((state) => state.resetCompassSkips);
  const pendingHabitTimeLogs = useAppStore((state) => state.pendingHabitTimeLogs);
  const submitCompassFeedback = useAppStore((state) => state.submitCompassFeedback);
  const completeCompassCandidate = useAppStore(
    (state) => state.completeCompassCandidate,
  );
  const logDeferredNodeTime = useAppStore((state) => state.logDeferredNodeTime);
  const logDeferredHabitTime = useAppStore((state) => state.logDeferredHabitTime);
  const focusNodeInGalaxy = useAppStore((state) => state.focusNodeInGalaxy);
  const setActiveTab = useAppStore((state) => state.setActiveTab);
  const mutateGraphAndPersist = useAppStore((state) => state.mutateGraphAndPersist);

  const [completingCandidate, setCompletingCandidate] =
    useState<ScoredCandidate | null>(null);
  const [actualMinutesInput, setActualMinutesInput] = useState('');
  const [deferredMinutesById, setDeferredMinutesById] = useState<Record<string, string>>(
    {},
  );
  const [weightDraft, setWeightDraft] = useState<AdaptiveScoringWeights | null>(null);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  const recommendation = useMemo(() => {
    if (!graph || !habits) return null;
    const context = {
      availableMinutes,
      energyLevel: compassEnergy,
      moodTags,
      now: new Date().toISOString(),
    };
    if (presentationMode === 'reroll') {
      return recommendNextAction(graph, habits, context, {
        mode: 'reroll',
        excludeIds: excludedIds,
        rerollsUsed,
        maxRerolls: DEFAULT_MAX_REROLLS,
      });
    }
    return recommendNextAction(graph, habits, context, {
      mode: 'quick-win',
      excludeIds: excludedIds,
    });
  }, [
    graph,
    habits,
    availableMinutes,
    compassEnergy,
    moodTags,
    presentationMode,
    excludedIds,
    rerollsUsed,
  ]);

  if (!graph || !habits || !recommendation) {
    return (
      <section className="card">
        <p className="card-description">Loading Weekday Compass…</p>
      </section>
    );
  }

  const unloggedCompletedNodes = graph.nodes.filter(
    (node) => node.status === 'completed' && node.actualMinutes === undefined,
  );
  const hasDeferredLogs =
    unloggedCompletedNodes.length > 0 || pendingHabitTimeLogs.length > 0;
  const activeWeightDraft = weightDraft ?? graph.scoringWeights;
  const normalizedPreview = normalizeWeights(activeWeightDraft);
  const minWeightPct = Math.round(MIN_FEATURE_WEIGHT * 100);
  const maxWeightPct = Math.round(MAX_FEATURE_WEIGHT * 100);

  async function handleSaveWeights() {
    setError(null);
    setBanner(null);
    setBusy(true);
    try {
      const nextWeights = normalizeWeights(activeWeightDraft);
      await mutateGraphAndPersist({
        updater: (g, now) => ({
          ...g,
          updatedAt: now,
          scoringWeights: nextWeights,
        }),
      });
      setWeightDraft(null);
      setBanner('Saved custom Compass scoring weights.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save scoring weights.');
    } finally {
      setBusy(false);
    }
  }

  async function handleResetDefaultWeights() {
    setError(null);
    setBanner(null);
    setBusy(true);
    try {
      await mutateGraphAndPersist({
        updater: (g, now) => ({
          ...g,
          updatedAt: now,
          scoringWeights: { ...DEFAULT_SCORING_WEIGHTS },
        }),
      });
      setWeightDraft(null);
      setBanner('Reset Compass scoring weights to defaults.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reset scoring weights.');
    } finally {
      setBusy(false);
    }
  }

  async function handleAccept(
    candidate: ScoredCandidate,
    contrast?: ScoredCandidate | null,
  ) {
    setError(null);
    setBanner(null);
    setBusy(true);
    try {
      await submitCompassFeedback({
        feedback: {
          action: 'accept',
          targetFeatures: candidate.features,
          ...(contrast ? { contrastFeatures: contrast.features } : {}),
          now: new Date().toISOString(),
        },
      });
      setAcceptedId(candidate.id);
      setBanner(`Locked in "${candidate.title}". Log actual time after you finish.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to accept pick.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSkipOrReroll(
    candidate: ScoredCandidate,
    action: 'reroll' | 'skip',
  ) {
    setError(null);
    setBanner(null);
    setBusy(true);
    try {
      await submitCompassFeedback({
        feedback: {
          action,
          targetFeatures: candidate.features,
          now: new Date().toISOString(),
        },
      });
      excludeCompassCandidate(candidate.id, action === 'reroll');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update recommendation.');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmCompletion(withTime: boolean) {
    if (!completingCandidate) return;
    setError(null);
    setBanner(null);

    let parsedTime: number | undefined;
    if (withTime) {
      const n = Number(actualMinutesInput);
      if (!Number.isFinite(n) || n <= 0) {
        setError('Enter a positive number of minutes, or click "Log Time Later".');
        return;
      }
      parsedTime = n;
    }

    setBusy(true);
    try {
      const res = await completeCompassCandidate({
        candidate: completingCandidate,
        actualMinutes: parsedTime,
      });
      const unlockParts: string[] = [];
      if (res.newlyUnlocked.length > 0) {
        unlockParts.push(
          `Unlocked: ${res.newlyUnlocked.map((n) => n.title).join(', ')}`,
        );
      }
      if (res.unlockedSkill) {
        unlockParts.push(`Skill unlocked: ${res.unlockedSkill}`);
      }
      setBanner(
        `Completed "${completingCandidate.title}". ${unlockParts.join(' · ')}`.trim(),
      );
      setCompletingCandidate(null);
      setActualMinutesInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to complete item.');
    } finally {
      setBusy(false);
    }
  }

  async function handleLogDeferredTime(kind: 'node' | 'habit', id: string) {
    const key = `${kind}:${id}`;
    const raw = deferredMinutesById[key];
    const minutes = Number(raw);
    if (!Number.isFinite(minutes) || minutes <= 0) {
      setError('Enter a positive number of minutes.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      if (kind === 'node') {
        await logDeferredNodeTime({ nodeId: id, actualMinutes: minutes });
      } else {
        await logDeferredHabitTime({ habitId: id, actualMinutes: minutes });
      }
      setDeferredMinutesById((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setBanner(`Logged ${minutes} min for calibration.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to log time.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDrop(candidate: ScoredCandidate) {
    if (!window.confirm(`Drop "${candidate.title}"? Compass will stop suggesting it.`)) return;
    const lesson = window.prompt(
      `Optional one-line lesson from dropping "${candidate.title}":`,
      '',
    );
    setError(null);
    setBanner(null);
    setBusy(true);
    try {
      await mutateGraphAndPersist({
        updater: (g, now) => dropNodeWithLesson(g, candidate.id, lesson ?? undefined, now),
      });
      setBanner(
        lesson?.trim()
          ? `Dropped "${candidate.title}" (lesson saved).`
          : `Dropped "${candidate.title}".`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to drop item.');
    } finally {
      setBusy(false);
    }
  }

  function renderCandidateCard(
    candidate: ScoredCandidate,
    label: string,
    contrast?: ScoredCandidate | null,
  ) {
    const isAccepted = acceptedId === candidate.id;
    return (
      <div className="compass-pick">
        <div className="ready-header">
          <span className="badge">{label}</span>
          <span className="muted-note">
            ~{candidate.estimatedMinutes} min · {candidate.energyLevel} energy
          </span>
        </div>
        <h3 className="pick-title">{candidate.title}</h3>
        <p className="pick-reason">{candidate.reason}</p>

        <div className="action-row">
          {!isAccepted ? (
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => void handleAccept(candidate, contrast)}
            >
              Accept Pick
            </button>
          ) : null}
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={() => {
              setCompletingCandidate(candidate);
              setActualMinutesInput(String(candidate.estimatedMinutes));
            }}
          >
            Mark Done
          </button>
          {candidate.kind === 'node' ? (
            <button
              type="button"
              className="btn-inline"
              disabled={busy}
              onClick={() => focusNodeInGalaxy(candidate.id)}
            >
              View in 3D Galaxy
            </button>
          ) : null}
          {candidate.kind === 'node' ? (
            <button
              type="button"
              className="btn-inline"
              disabled={busy}
              onClick={() => void handleDrop(candidate)}
            >
              Drop
            </button>
          ) : null}
          {presentationMode === 'reroll' &&
          recommendation?.mode === 'reroll' &&
          recommendation.rerollsRemaining > 0 ? (
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => void handleSkipOrReroll(candidate, 'reroll')}
            >
              Reroll ({recommendation.rerollsRemaining} left)
            </button>
          ) : (
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => void handleSkipOrReroll(candidate, 'skip')}
            >
              Skip
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <section className="card" aria-labelledby="compass-heading">
      <div className="ready-header">
        <h2 id="compass-heading" className="card-title">
          Weekday Compass
        </h2>
        <div className="mode-toggle" role="group" aria-label="Presentation mode">
          <button
            type="button"
            className={presentationMode === 'reroll' ? 'btn-toggle active' : 'btn-toggle'}
            onClick={() => void setPresentationMode('reroll')}
          >
            Single + Reroll
          </button>
          <button
            type="button"
            className={
              presentationMode === 'quick-win' ? 'btn-toggle active' : 'btn-toggle'
            }
            onClick={() => void setPresentationMode('quick-win')}
          >
            Primary + Quick-Win
          </button>
        </div>
      </div>

      <div className="compass-controls">
        <div className="field">
          <label htmlFor="compass-minutes">Available Free Time (min)</label>
          <div className="preset-row">
            {TIME_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                className={
                  availableMinutes === preset ? 'btn-toggle active' : 'btn-toggle'
                }
                onClick={() => setCompassMinutesInput(String(preset))}
              >
                {preset}m
              </button>
            ))}
            <input
              id="compass-minutes"
              type="number"
              min={1}
              value={compassMinutesInput}
              onChange={(e) => setCompassMinutesInput(e.target.value)}
            />
          </div>
        </div>

        <div className="grid-two">
          <div className="field">
            <label htmlFor="compass-energy">Current Energy</label>
            <select
              id="compass-energy"
              value={compassEnergy}
              onChange={(e) => setCompassEnergy(e.target.value as EnergyLevel)}
            >
              {ENERGY_LEVELS.map((lvl) => (
                <option key={lvl} value={lvl}>
                  {lvl}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="compass-mood">Mood Tags (optional)</label>
            <input
              id="compass-mood"
              type="text"
              placeholder="e.g., deep-focus, creative"
              value={compassMoodTagsInput}
              onChange={(e) => setCompassMoodTagsInput(e.target.value)}
            />
          </div>
        </div>
      </div>

      {error ? (
        <div className="alert-error" role="alert">
          {error}
        </div>
      ) : null}

      {banner ? (
        <div className="alert-success" role="status">
          {banner}
        </div>
      ) : null}

      {completingCandidate ? (
        <div className="compass-pick" role="region" aria-label="Post-completion time log">
          <h3 className="pick-title">
            How much time did &ldquo;{completingCandidate.title}&rdquo; take?
          </h3>
          <p className="card-description">
            After-the-fact logging calibrates future estimates (no upfront timers).
          </p>
          <div className="field">
            <label htmlFor="actual-minutes">Actual Minutes</label>
            <input
              id="actual-minutes"
              type="number"
              min={1}
              value={actualMinutesInput}
              onChange={(e) => setActualMinutesInput(e.target.value)}
              disabled={busy}
            />
          </div>
          <div className="action-row" style={{ marginTop: '0.75rem' }}>
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => void handleConfirmCompletion(true)}
            >
              Complete &amp; Log Time
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => void handleConfirmCompletion(false)}
            >
              Log Time Later
            </button>
            <button
              type="button"
              className="btn-inline"
              disabled={busy}
              onClick={() => setCompletingCandidate(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {!completingCandidate && recommendation.primary ? (
        <div className="picks-stack">
          {renderCandidateCard(
            recommendation.primary,
            'Best Right Now',
            recommendation.mode === 'quick-win' ? recommendation.quickWin : null,
          )}
          {recommendation.mode === 'quick-win' && recommendation.quickWin
            ? renderCandidateCard(
                recommendation.quickWin,
                'Quick-Win Alternative',
                recommendation.primary,
              )
            : null}
        </div>
      ) : null}

      {!completingCandidate && !recommendation.primary ? (
        <div className="empty-state">
          <p className="card-description">
            No unlocked Active Orbit tasks or due habits match {availableMinutes} min right
            now.
          </p>
          <div className="action-row">
            {excludedIds.length > 0 ? (
              <button
                type="button"
                className="btn-secondary"
                onClick={resetCompassSkips}
              >
                Reset Skipped Picks
              </button>
            ) : null}
            <button
              type="button"
              className="btn-primary"
              onClick={() => setActiveTab('capture')}
            >
              Quick Brain Dump
            </button>
          </div>
        </div>
      ) : null}

      {hasDeferredLogs ? (
        <div className="deferred-log-box">
          <h3 className="pick-title">Pending After-the-Fact Time Logs</h3>
          {unloggedCompletedNodes.map((node) => {
            const key = `node:${node.id}`;
            return (
              <div key={key} className="deferred-row">
                <span>{node.title}</span>
                <div className="deferred-inputs">
                  <input
                    type="number"
                    min={1}
                    placeholder="min"
                    aria-label={`Actual minutes for ${node.title}`}
                    value={deferredMinutesById[key] ?? ''}
                    onChange={(e) =>
                      setDeferredMinutesById((prev) => ({
                        ...prev,
                        [key]: e.target.value,
                      }))
                    }
                  />
                  <button
                    type="button"
                    className="btn-inline"
                    disabled={busy}
                    onClick={() => void handleLogDeferredTime('node', node.id)}
                  >
                    Save
                  </button>
                </div>
              </div>
            );
          })}
          {pendingHabitTimeLogs.map((habit) => {
            const key = `habit:${habit.habitId}`;
            return (
              <div key={key} className="deferred-row">
                <span>{habit.title} (Habit)</span>
                <div className="deferred-inputs">
                  <input
                    type="number"
                    min={1}
                    placeholder="min"
                    aria-label={`Actual minutes for ${habit.title}`}
                    value={deferredMinutesById[key] ?? ''}
                    onChange={(e) =>
                      setDeferredMinutesById((prev) => ({
                        ...prev,
                        [key]: e.target.value,
                      }))
                    }
                  />
                  <button
                    type="button"
                    className="btn-inline"
                    disabled={busy}
                    onClick={() => void handleLogDeferredTime('habit', habit.habitId)}
                  >
                    Save
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      <details className="field-help weights-panel">
        <summary>Scoring Weights &amp; Adaptive Learning</summary>
        <div className="weights-body">
          <p className="muted-note" style={{ margin: 0 }}>
            Online learning: {graph.learningStats.acceptCount} accept(s) ·{' '}
            {graph.learningStats.skipCount} skip(s) · {graph.learningStats.rerollCount}{' '}
            reroll(s). Weights auto-normalize to 100%.
          </p>
          <div className="weights-grid">
            {WEIGHT_FIELDS.map(({ key, label }) => {
              const rawPct = Math.round(activeWeightDraft[key] * 100);
              const normalizedPct = Math.round(normalizedPreview[key] * 100);
              return (
                <div key={key} className="weight-row">
                  <div className="weight-header">
                    <label htmlFor={`weight-${key}`}>{label}</label>
                    <span className="muted-note">
                      {normalizedPct}%{weightDraft ? ` (raw ${rawPct}%)` : ''}
                    </span>
                  </div>
                  <input
                    id={`weight-${key}`}
                    type="range"
                    min={minWeightPct}
                    max={maxWeightPct}
                    step={1}
                    value={Math.min(maxWeightPct, Math.max(minWeightPct, rawPct))}
                    disabled={busy}
                    onChange={(e) => {
                      const nextVal = Number(e.target.value) / 100;
                      setWeightDraft({
                        ...activeWeightDraft,
                        [key]: nextVal,
                      });
                    }}
                  />
                </div>
              );
            })}
          </div>
          <div className="action-row">
            <button
              type="button"
              className="btn-primary"
              disabled={busy || !weightDraft}
              onClick={() => void handleSaveWeights()}
            >
              Save Weights
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => void handleResetDefaultWeights()}
            >
              Reset Defaults
            </button>
          </div>
        </div>
      </details>
    </section>
  );
}
