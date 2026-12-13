import { useState, type FormEvent } from 'react';
import {
  DEPENDENCY_MODES,
  ENERGY_LEVELS,
  HABIT_REPEATABILITIES,
  HORIZONS,
  LIFE_DOMAINS,
  QUALITATIVE_PRIORITIES,
  canActivateInitiative,
  getActiveInitiativesForDomain,
  type DependencyMode,
  type EnergyLevel,
  type GraphDocument,
  type HabitRepeatability,
  type Horizon,
  type LifeDomain,
  type NodeDependency,
  type QualitativePriority,
} from '../engine/index.ts';
import type { PendingInboxCapture, TriageDecision } from '../flows/index.ts';
import { useAppStore } from '../store/appStore.ts';

type DestinationOption =
  | 'active_orbit'
  | 'hibernating'
  | 'idea_vault'
  | 'habit'
  | 'discard';

const DOMAIN_LABELS: Record<LifeDomain, string> = {
  work_career: 'Work & Career',
  learning_skills: 'Learning & Skills',
  fun_projects: 'Fun & Tech Projects',
  health_fitness: 'Health & Fitness',
  social_relationships: 'Social & Relationships',
  admin_maintenance: 'Admin & Maintenance',
};

const HORIZON_LABELS: Record<Horizon, string> = {
  life: 'Life Goal',
  six_month: '6-Month Horizon',
  quarterly: 'Quarterly (3-Month)',
  cycle: '3-Week Cycle / Initiative',
  task: 'Atomic Task',
};

function MergeTriageItemForm({
  currentItem,
  graph,
  onCommitted,
}: {
  currentItem: PendingInboxCapture;
  graph: GraphDocument;
  onCommitted: (msg: string) => void;
}) {
  const commitSingleTriage = useAppStore((state) => state.commitSingleTriage);

  const [destination, setDestination] = useState<DestinationOption>('active_orbit');
  const [titleOverride, setTitleOverride] = useState<string | null>(null);
  const [domainOverride, setDomainOverride] = useState<LifeDomain | ''>('');
  const [nodeType, setNodeType] = useState<'goal' | 'initiative' | 'task'>('task');
  const [horizon, setHorizon] = useState<Horizon>('task');
  const [priority, setPriority] = useState<QualitativePriority>('normal');
  const [estimatedMinutes, setEstimatedMinutes] = useState('25');
  const [energyLevel, setEnergyLevel] = useState<EnergyLevel>('medium');
  const [deadline, setDeadline] = useState('');
  const [skillUnlocked, setSkillUnlocked] = useState('');
  const [parentId, setParentId] = useState('');
  const [cycleId, setCycleId] = useState('');
  const [parentGoalId, setParentGoalId] = useState('');
  const [moodTagsInput, setMoodTagsInput] = useState('');
  const [swapHibernateId, setSwapHibernateId] = useState('');
  const [selectedDepId, setSelectedDepId] = useState('');
  const [selectedDepMode, setSelectedDepMode] = useState<DependencyMode>('sequential');
  const [dependencies, setDependencies] = useState<NodeDependency[]>([]);
  const [targetPerWeek, setTargetPerWeek] = useState('3');
  const [repeatability, setRepeatability] = useState<HabitRepeatability>('steady');
  const [tagsInput, setTagsInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveDomain: LifeDomain =
    (domainOverride || currentItem.capture.suggestedDomain || 'fun_projects') as LifeDomain;
  const effectiveTitle = titleOverride ?? currentItem.capture.rawText.slice(0, 80);

  const wipStatus = canActivateInitiative(graph, effectiveDomain);
  const activeDomainInitiatives = getActiveInitiativesForDomain(graph, effectiveDomain);
  const needsSwap =
    destination === 'active_orbit' && nodeType === 'initiative' && !wipStatus.allowed;

  const goalNodes = graph.nodes.filter((n) => n.type === 'goal');
  const parentCandidates = graph.nodes.filter(
    (n) => n.type === 'goal' || n.type === 'initiative',
  );

  function handleAddDependency() {
    if (!selectedDepId) return;
    if (dependencies.some((d) => d.nodeId === selectedDepId)) return;
    setDependencies([...dependencies, { nodeId: selectedDepId, mode: selectedDepMode }]);
    setSelectedDepId('');
  }

  async function handleRetryCleanup() {
    setError(null);
    setSubmitting(true);
    try {
      await commitSingleTriage({
        captureItem: currentItem,
        decision: { destination: 'discard' },
      });
      onCommitted('Removed compacted capture from remote /inbox/.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clean remote inbox file.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCommit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    let decision: TriageDecision;
    const trimmedTitle = effectiveTitle.trim();
    const parsedMoodTags = moodTagsInput
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    if (destination === 'discard') {
      decision = { destination: 'discard' };
    } else if (destination === 'idea_vault') {
      if (!trimmedTitle) {
        setError('Title is required.');
        return;
      }
      decision = {
        destination: 'idea_vault',
        title: trimmedTitle,
        notes: currentItem.capture.rawText,
        domain: effectiveDomain,
        tags: tagsInput
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
      };
    } else if (destination === 'habit') {
      const minutes = Number(estimatedMinutes);
      const target = Number(targetPerWeek);
      if (
        !trimmedTitle ||
        !Number.isFinite(minutes) ||
        minutes <= 0 ||
        !Number.isInteger(target) ||
        target < 1
      ) {
        setError('Provide a title, positive minutes estimate, and target/week >= 1.');
        return;
      }
      decision = {
        destination: 'habit',
        title: trimmedTitle,
        domain: effectiveDomain,
        ...(parentGoalId ? { parentGoalId } : {}),
        targetPerWeek: target,
        repeatability,
        energyLevel,
        estimatedMinutes: minutes,
        ...(parsedMoodTags.length > 0 ? { moodTags: parsedMoodTags } : {}),
      };
    } else {
      const minutes = Number(estimatedMinutes);
      if (!trimmedTitle || !Number.isFinite(minutes) || minutes <= 0) {
        setError('Provide a title and positive minutes estimate.');
        return;
      }
      if (needsSwap && !swapHibernateId) {
        setError(
          `Active Orbit WIP cap (${wipStatus.cap}) reached for ${DOMAIN_LABELS[effectiveDomain]}. Select an initiative to hibernate or choose Hibernating.`,
        );
        return;
      }

      let isoDeadline: string | undefined;
      if (deadline.trim()) {
        try {
          const parsed = new Date(`${deadline.trim()}T23:59:59.000Z`);
          if (Number.isNaN(parsed.getTime())) {
            setError('Invalid deadline date.');
            return;
          }
          isoDeadline = parsed.toISOString();
        } catch {
          setError('Invalid deadline date.');
          return;
        }
      }

      decision = {
        destination,
        title: trimmedTitle,
        description: currentItem.capture.rawText,
        nodeType,
        domain: effectiveDomain,
        horizon,
        qualitativePriority: priority,
        estimatedMinutes: minutes,
        energyLevel,
        ...(parsedMoodTags.length > 0 ? { moodTags: parsedMoodTags } : {}),
        ...(isoDeadline ? { deadline: isoDeadline } : {}),
        ...(dependencies.length > 0 ? { dependencies } : {}),
        ...(parentId ? { parentId } : {}),
        ...(cycleId ? { cycleId } : {}),
        ...(skillUnlocked.trim() ? { skillUnlocked: skillUnlocked.trim() } : {}),
        ...(needsSwap && swapHibernateId ? { swapHibernateId } : {}),
      };
    }

    setSubmitting(true);
    try {
      await commitSingleTriage({ captureItem: currentItem, decision });
      onCommitted('Compacted capture and cleaned processed /inbox/ item.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to compact capture.');
    } finally {
      setSubmitting(false);
    }
  }

  if (currentItem.alreadyCompacted) {
    return (
      <div className="onboarding-form">
        <div className="capture-preview">
          <span className="badge">Already Compacted · Remote Cleanup Pending</span>
          <p className="capture-raw">{currentItem.capture.rawText}</p>
          <span className="muted-note">{currentItem.path}</span>
        </div>
        {error ? (
          <div className="alert-error" role="alert">
            {error}
          </div>
        ) : null}
        <button
          type="button"
          className="btn-primary"
          disabled={submitting}
          onClick={() => void handleRetryCleanup()}
        >
          {submitting ? 'Deleting from Remote Inbox…' : 'Retry Delete from Remote Inbox'}
        </button>
      </div>
    );
  }

  return (
    <form className="onboarding-form" onSubmit={handleCommit} noValidate>
      <div className="capture-preview">
        <span className="badge">
          {currentItem.source === 'local_queue' ? 'Queued Offline' : 'Remote Inbox'}
        </span>
        <p className="capture-raw">{currentItem.capture.rawText}</p>
        <span className="muted-note">
          Captured {new Date(currentItem.capture.capturedAt).toLocaleString()}
        </span>
      </div>

      <div className="field">
        <label htmlFor="triage-destination">Route To</label>
        <select
          id="triage-destination"
          value={destination}
          onChange={(e) => setDestination(e.target.value as DestinationOption)}
          disabled={submitting}
        >
          <option value="active_orbit">Active Orbit (Eligible for Compass)</option>
          <option value="hibernating">Hibernating / Backlog</option>
          <option value="idea_vault">Idea Vault (Catalog)</option>
          <option value="habit">Recurring Habit (/habits.enc.json)</option>
          <option value="discard">Discard Capture</option>
        </select>
      </div>

      {destination !== 'discard' ? (
        <>
          <div className="field">
            <label htmlFor="triage-title">Title</label>
            <input
              id="triage-title"
              type="text"
              value={effectiveTitle}
              onChange={(e) => setTitleOverride(e.target.value)}
              disabled={submitting}
            />
          </div>

          <div className="field">
            <label htmlFor="triage-domain">Life Domain</label>
            <select
              id="triage-domain"
              value={effectiveDomain}
              onChange={(e) => setDomainOverride(e.target.value as LifeDomain)}
              disabled={submitting}
            >
              {LIFE_DOMAINS.map((domain) => (
                <option key={domain} value={domain}>
                  {DOMAIN_LABELS[domain]}
                </option>
              ))}
            </select>
          </div>
        </>
      ) : null}

      {destination === 'active_orbit' || destination === 'hibernating' ? (
        <>
          <div className="grid-two">
            <div className="field">
              <label htmlFor="triage-node-type">Node Type</label>
              <select
                id="triage-node-type"
                value={nodeType}
                onChange={(e) =>
                  setNodeType(e.target.value as 'goal' | 'initiative' | 'task')
                }
                disabled={submitting}
              >
                <option value="task">Atomic Task</option>
                <option value="initiative">Initiative (WIP-Capped)</option>
                <option value="goal">Goal</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="triage-horizon">Horizon</label>
              <select
                id="triage-horizon"
                value={horizon}
                onChange={(e) => setHorizon(e.target.value as Horizon)}
                disabled={submitting}
              >
                {HORIZONS.map((h) => (
                  <option key={h} value={h}>
                    {HORIZON_LABELS[h]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {destination === 'active_orbit' && nodeType === 'initiative' ? (
            <div className="wip-banner">
              Active Orbit slots in {DOMAIN_LABELS[effectiveDomain]}:{' '}
              <strong>
                {wipStatus.activeCount} / {wipStatus.cap}
              </strong>
              {needsSwap ? (
                <div className="field" style={{ marginTop: '0.6rem' }}>
                  <label htmlFor="triage-swap">
                    Cap full — choose an active initiative to hibernate:
                  </label>
                  <select
                    id="triage-swap"
                    value={swapHibernateId}
                    onChange={(e) => setSwapHibernateId(e.target.value)}
                    disabled={submitting}
                  >
                    <option value="">Select initiative to swap out…</option>
                    {activeDomainInitiatives.map((initNode) => (
                      <option key={initNode.id} value={initNode.id}>
                        {initNode.title}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="grid-three">
            <div className="field">
              <label htmlFor="triage-priority">Priority</label>
              <select
                id="triage-priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value as QualitativePriority)}
                disabled={submitting}
              >
                {QUALITATIVE_PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="triage-energy">Energy</label>
              <select
                id="triage-energy"
                value={energyLevel}
                onChange={(e) => setEnergyLevel(e.target.value as EnergyLevel)}
                disabled={submitting}
              >
                {ENERGY_LEVELS.map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {lvl}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="triage-minutes">Est. Minutes</label>
              <input
                id="triage-minutes"
                type="number"
                min={1}
                value={estimatedMinutes}
                onChange={(e) => setEstimatedMinutes(e.target.value)}
                disabled={submitting}
              />
            </div>
          </div>

          <div className="grid-two">
            <div className="field">
              <label htmlFor="triage-parent">Parent Goal / Initiative (optional)</label>
              <select
                id="triage-parent"
                value={parentId}
                onChange={(e) => setParentId(e.target.value)}
                disabled={submitting}
              >
                <option value="">None</option>
                {parentCandidates.map((node) => (
                  <option key={node.id} value={node.id}>
                    {node.title} ({node.type})
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="triage-cycle">3-Week Cycle (optional)</label>
              <select
                id="triage-cycle"
                value={cycleId}
                onChange={(e) => setCycleId(e.target.value)}
                disabled={submitting}
              >
                <option value="">None</option>
                {graph.cycles.map((cycle) => (
                  <option key={cycle.id} value={cycle.id}>
                    {cycle.quarterLabel} · C{cycle.indexInQuarter}: {cycle.title}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid-two">
            <div className="field">
              <label htmlFor="triage-deadline">Deadline (optional)</label>
              <input
                id="triage-deadline"
                type="date"
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
                disabled={submitting}
              />
            </div>

            <div className="field">
              <label htmlFor="triage-skill">Skill Unlocked (optional)</label>
              <input
                id="triage-skill"
                type="text"
                placeholder="e.g., WebGL Shaders"
                value={skillUnlocked}
                onChange={(e) => setSkillUnlocked(e.target.value)}
                disabled={submitting}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="triage-mood-tags">Mood Tags (optional, comma-separated)</label>
            <input
              id="triage-mood-tags"
              type="text"
              placeholder="e.g., deep-focus, creative"
              value={moodTagsInput}
              onChange={(e) => setMoodTagsInput(e.target.value)}
              disabled={submitting}
            />
          </div>

          {graph.nodes.length > 0 ? (
            <div className="field">
              <label htmlFor="triage-dep-node">Dependencies (optional)</label>
              <div className="dep-builder">
                <select
                  id="triage-dep-node"
                  value={selectedDepId}
                  onChange={(e) => setSelectedDepId(e.target.value)}
                  disabled={submitting}
                >
                  <option value="">Select prerequisite node…</option>
                  {graph.nodes.map((node) => (
                    <option key={node.id} value={node.id}>
                      {node.title} ({node.status})
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Dependency mode"
                  value={selectedDepMode}
                  onChange={(e) => setSelectedDepMode(e.target.value as DependencyMode)}
                  disabled={submitting}
                >
                  {DEPENDENCY_MODES.map((mode) => (
                    <option key={mode} value={mode}>
                      {mode}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn-inline"
                  onClick={handleAddDependency}
                  disabled={!selectedDepId || submitting}
                >
                  Add
                </button>
              </div>
              {dependencies.length > 0 ? (
                <ul className="chip-list">
                  {dependencies.map((dep) => {
                    const target = graph.nodes.find((n) => n.id === dep.nodeId);
                    return (
                      <li key={dep.nodeId} className="chip">
                        <span>
                          {dep.mode}: {target?.title ?? dep.nodeId}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setDependencies(
                              dependencies.filter((d) => d.nodeId !== dep.nodeId),
                            )
                          }
                        >
                          ×
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}

      {destination === 'habit' ? (
        <>
          <div className="grid-three">
            <div className="field">
              <label htmlFor="habit-target">Target / Week</label>
              <input
                id="habit-target"
                type="number"
                min={1}
                value={targetPerWeek}
                onChange={(e) => setTargetPerWeek(e.target.value)}
                disabled={submitting}
              />
            </div>
            <div className="field">
              <label htmlFor="habit-repeat">Commitment</label>
              <select
                id="habit-repeat"
                value={repeatability}
                onChange={(e) => setRepeatability(e.target.value as HabitRepeatability)}
                disabled={submitting}
              >
                {HABIT_REPEATABILITIES.map((rep) => (
                  <option key={rep} value={rep}>
                    {rep}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="habit-minutes">Est. Minutes</label>
              <input
                id="habit-minutes"
                type="number"
                min={1}
                value={estimatedMinutes}
                onChange={(e) => setEstimatedMinutes(e.target.value)}
                disabled={submitting}
              />
            </div>
          </div>

          <div className="grid-two">
            <div className="field">
              <label htmlFor="habit-parent-goal">Parent Goal (optional)</label>
              <select
                id="habit-parent-goal"
                value={parentGoalId}
                onChange={(e) => setParentGoalId(e.target.value)}
                disabled={submitting}
              >
                <option value="">None</option>
                {goalNodes.map((goal) => (
                  <option key={goal.id} value={goal.id}>
                    {goal.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="habit-mood-tags">Mood Tags (optional)</label>
              <input
                id="habit-mood-tags"
                type="text"
                placeholder="e.g., outdoors, recharge"
                value={moodTagsInput}
                onChange={(e) => setMoodTagsInput(e.target.value)}
                disabled={submitting}
              />
            </div>
          </div>
        </>
      ) : null}

      {destination === 'idea_vault' ? (
        <div className="field">
          <label htmlFor="idea-tags">Tags (comma-separated)</label>
          <input
            id="idea-tags"
            type="text"
            placeholder="e.g., 3d, side-quest"
            value={tagsInput}
            onChange={(e) => setTagsInput(e.target.value)}
            disabled={submitting}
          />
        </div>
      ) : null}

      {error ? (
        <div className="alert-error" role="alert">
          {error}
        </div>
      ) : null}

      <button className="btn-primary" type="submit" disabled={submitting}>
        {submitting
          ? 'Compacting & Cleaning Inbox…'
          : destination === 'discard'
            ? 'Discard & Remove from Inbox'
            : 'Compact & Save to Vault'}
      </button>
    </form>
  );
}

export function MergeTriagePanel() {
  const graph = useAppStore((state) => state.graph);
  const pendingInbox = useAppStore((state) => state.pendingInbox);
  const refreshPendingInbox = useAppStore((state) => state.refreshPendingInbox);
  const setActiveTab = useAppStore((state) => state.setActiveTab);

  const currentItem = pendingInbox[0] ?? null;
  const [notice, setNotice] = useState<string | null>(null);

  if (!graph) {
    return (
      <section className="card">
        <p className="card-description">Loading encrypted graph…</p>
      </section>
    );
  }

  return (
    <section className="card" aria-labelledby="merge-heading">
      <div className="ready-header">
        <h2 id="merge-heading" className="card-title">
          Fast Merge &amp; Triage
        </h2>
        <button
          type="button"
          className="btn-inline"
          onClick={() => void refreshPendingInbox()}
        >
          Refresh ({pendingInbox.length})
        </button>
      </div>

      {notice ? (
        <div className="alert-success" role="status">
          {notice}
        </div>
      ) : null}

      {!currentItem ? (
        <div className="empty-state">
          <p className="card-description">
            Inbox is clear — zero unprocessed captures waiting.
          </p>
          <div className="action-row">
            <button
              type="button"
              className="btn-primary"
              onClick={() => setActiveTab('compass')}
            >
              Open Weekday Compass
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setActiveTab('capture')}
            >
              Add Brain Dump
            </button>
          </div>
        </div>
      ) : (
        <MergeTriageItemForm
          key={currentItem.path}
          currentItem={currentItem}
          graph={graph}
          onCommitted={(msg) => setNotice(msg)}
        />
      )}
    </section>
  );
}
