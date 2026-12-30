import { useMemo, useState } from 'react';
import {
  ENERGY_LEVELS,
  HORIZONS,
  INITIATIVE_SLOTS,
  LIFE_DOMAINS,
  QUALITATIVE_PRIORITIES,
  dropNodeWithLesson,
  getActiveInitiatives,
  getTotalWipCap,
  getUnlockedSkills,
  setNodeStatus,
  swapActiveInitiative,
  updateInitiativeMeta,
  updateWipConfig,
  type EnergyLevel,
  type GraphNode,
  type Horizon,
  type IdeaVaultItem,
  type InitiativeSlot,
  type LifeDomain,
  type QualitativePriority,
} from '../engine/index.ts';
import {
  filterIdeaVault,
  getActiveCycleProgress,
  getWeekendDomainOverview,
  promoteIdeaToNode,
} from '../rituals/index.ts';
import { useAppStore } from '../store/appStore.ts';
import { DOMAIN_LABELS, HORIZON_LABELS } from './labels.ts';

export function WeekendPlanningPanel() {
  const graph = useAppStore((state) => state.graph);
  const mutateGraphAndPersist = useAppStore((state) => state.mutateGraphAndPersist);

  const [ideaSearch, setIdeaSearch] = useState('');
  const [ideaDomainFilter, setIdeaDomainFilter] = useState<LifeDomain | 'all'>('all');
  const [promotingIdea, setPromotingIdea] = useState<IdeaVaultItem | null>(null);
  const [promoteStatus, setPromoteStatus] = useState<'active_orbit' | 'hibernating'>(
    'active_orbit',
  );
  const [promoteNodeType, setPromoteNodeType] = useState<'initiative' | 'task'>('task');
  const [promoteHorizon, setPromoteHorizon] = useState<Horizon>('task');
  const [promotePriority, setPromotePriority] =
    useState<QualitativePriority>('normal');
  const [promoteMinutes, setPromoteMinutes] = useState('30');
  const [promoteEnergy, setPromoteEnergy] = useState<EnergyLevel>('medium');
  const [promoteCycleId, setPromoteCycleId] = useState('');
  const [promoteSwapId, setPromoteSwapId] = useState('');
  const [swapOutByDomain, setSwapOutByDomain] = useState<
    Partial<Record<LifeDomain, string>>
  >({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const domainOverview = useMemo(
    () => (graph ? getWeekendDomainOverview(graph) : []),
    [graph],
  );
  const cycleProgress = useMemo(
    () => (graph ? getActiveCycleProgress(graph) : null),
    [graph],
  );
  const filteredIdeas = useMemo(
    () =>
      graph
        ? filterIdeaVault(graph, {
            search: ideaSearch,
            domain: ideaDomainFilter,
          })
        : [],
    [graph, ideaSearch, ideaDomainFilter],
  );
  const unlockedSkills = useMemo(
    () => (graph ? getUnlockedSkills(graph) : []),
    [graph],
  );

  if (!graph || !cycleProgress) {
    return (
      <section className="card">
        <p className="card-description">Loading Weekend Macro-Planning…</p>
      </section>
    );
  }

  const activeTotal = getActiveInitiatives(graph).length;
  const totalCap = getTotalWipCap(graph.wipConfig);

  async function runMutation(
    fn: Parameters<typeof mutateGraphAndPersist>[0]['updater'],
    successMsg: string,
  ): Promise<boolean> {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await mutateGraphAndPersist({ updater: fn });
      setNotice(successMsg);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update graph.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  function renderFinishButtons(init: GraphNode) {
    return (
      <>
        <button
          type="button"
          className="btn-inline"
          disabled={busy}
          onClick={() =>
            void runMutation(
              (g, now) => setNodeStatus(g, init.id, 'completed', now),
              `Finished "${init.title}".`,
            )
          }
        >
          Done
        </button>
        <button
          type="button"
          className="btn-inline"
          disabled={busy}
          onClick={() => {
            if (!window.confirm(`Drop "${init.title}"? Compass will stop suggesting it.`)) return;
            const lesson = window.prompt(
              `Optional one-line lesson from dropping "${init.title}":`,
              '',
            );
            void runMutation(
              (g, now) => dropNodeWithLesson(g, init.id, lesson ?? undefined, now),
              lesson?.trim()
                ? `Dropped "${init.title}" (lesson saved).`
                : `Dropped "${init.title}".`,
            );
          }}
        >
          Drop
        </button>
      </>
    );
  }

  function openPromoteModal(idea: IdeaVaultItem) {
    setError(null);
    setPromotingIdea(idea);
    setPromoteStatus('active_orbit');
    setPromoteNodeType('task');
    setPromoteHorizon('task');
    setPromotePriority('normal');
    setPromoteMinutes('30');
    setPromoteEnergy('medium');
    setPromoteCycleId('');
    setPromoteSwapId('');
  }

  async function handlePromoteIdea() {
    if (!promotingIdea) return;
    const minutes = Number(promoteMinutes);
    if (!Number.isFinite(minutes) || minutes <= 0) {
      setError('Estimated minutes must be a positive number.');
      return;
    }

    const ok = await runMutation(
      (g, now) =>
        promoteIdeaToNode(g, {
          ideaId: promotingIdea.id,
          status: promoteStatus,
          nodeType: promoteNodeType,
          horizon: promoteHorizon,
          qualitativePriority: promotePriority,
          estimatedMinutes: minutes,
          energyLevel: promoteEnergy,
          ...(promoteCycleId ? { cycleId: promoteCycleId } : {}),
          ...(promoteSwapId ? { swapHibernateId: promoteSwapId } : {}),
          now,
        }),
      `Promoted "${promotingIdea.title}" from Idea Vault.`,
    );
    if (ok) {
      setPromotingIdea(null);
      setPromoteCycleId('');
      setPromoteSwapId('');
    }
  }

  return (
    <div className="ritual-stack">
      <section className="card" aria-labelledby="weekend-cycle-heading">
        <div className="ready-header">
          <h2 id="weekend-cycle-heading" className="card-title">
            Active 3-Week Cycle Progress
          </h2>
          {cycleProgress.cycle ? (
            <span className="badge">{cycleProgress.completionPct}% complete</span>
          ) : null}
        </div>
        {cycleProgress.cycle ? (
          <div className="cycle-summary">
            <p className="capture-raw">
              <strong>{cycleProgress.cycle.title}</strong> ({cycleProgress.cycle.quarterLabel})
            </p>
            <p className="muted-note">
              {cycleProgress.completedNodes} / {cycleProgress.totalNodes} nodes completed ·{' '}
              {cycleProgress.activeNodes} in Active Orbit
            </p>
          </div>
        ) : (
          <p className="card-description" style={{ marginBottom: 0 }}>
            No active 3-week cycle yet. Start one in the Quarterly Sit-Down tab.
          </p>
        )}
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

      <section className="card" aria-labelledby="weekend-wip-heading">
        <div className="ready-header">
          <h2 id="weekend-wip-heading" className="card-title">
            Active Orbit Slots (Per-Domain WIP Control)
          </h2>
          <span className="badge">
            {activeTotal} / {totalCap} active in total
          </span>
        </div>
        <div className="wip-cap-row">
          <label htmlFor="cap-total" className="muted-note">
            Total Cap (all domains):
          </label>
          <select
            id="cap-total"
            value={totalCap}
            disabled={busy}
            onChange={(e) => {
              const nextTotal = Number(e.target.value);
              void runMutation(
                (g, now) => updateWipConfig(g, { ...g.wipConfig, totalCap: nextTotal }, now),
                `Updated total cap to ${nextTotal}.`,
              );
            }}
          >
            {Array.from({ length: Math.max(6, totalCap) }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n} disabled={n < activeTotal}>
                {n}
              </option>
            ))}
          </select>
        </div>

        <div className="domain-grid">
          {domainOverview.map((entry) => {
            const rawSwapOutId = swapOutByDomain[entry.domain];
            const swapOutId = entry.activeInitiatives.some((a) => a.id === rawSwapOutId)
              ? rawSwapOutId!
              : (entry.activeInitiatives[0]?.id ?? '');
            const needsSwap = entry.slotsRemaining === 0;
            return (
              <div key={entry.domain} className="domain-card">
                <div className="ready-header" style={{ marginBottom: '0.5rem' }}>
                  <strong>{DOMAIN_LABELS[entry.domain]}</strong>
                  <span className="badge">
                    {entry.activeInitiatives.length} / {entry.cap} initiatives
                  </span>
                </div>

                <div className="wip-cap-row">
                  <label htmlFor={`cap-${entry.domain}`} className="muted-note">
                    Domain Cap:
                  </label>
                  <select
                    id={`cap-${entry.domain}`}
                    value={entry.cap}
                    disabled={busy}
                    onChange={(e) => {
                      const nextCap = Number(e.target.value);
                      if (nextCap < entry.activeInitiatives.length) {
                        setError(
                          `Cannot lower ${DOMAIN_LABELS[entry.domain]} cap to ${nextCap} while ${entry.activeInitiatives.length} initiatives are active.`,
                        );
                        return;
                      }
                      void runMutation(
                        (g, now) =>
                          updateWipConfig(
                            g,
                            {
                              defaultCap: g.wipConfig.defaultCap,
                              domainOverrides: {
                                ...g.wipConfig.domainOverrides,
                                [entry.domain]: nextCap,
                              },
                            },
                            now,
                          ),
                        `Updated WIP cap for ${DOMAIN_LABELS[entry.domain]} to ${nextCap}.`,
                      );
                    }}
                  >
                    {[1, 2, 3, 4, 5].map((n) => (
                      <option
                        key={n}
                        value={n}
                        disabled={n < entry.activeInitiatives.length}
                      >
                        {n}
                      </option>
                    ))}
                  </select>
                </div>

                {entry.activeInitiatives.length > 0 ? (
                  <ul className="ritual-list">
                    {entry.activeInitiatives.map((init) => (
                      <li key={init.id} className="ritual-list-row">
                        <div style={{ flex: '1 1 12rem' }}>
                          <strong>{init.title}</strong>
                          {init.slot ? (
                            <span className="badge" style={{ marginLeft: '0.45rem' }}>
                              {init.slot}
                            </span>
                          ) : null}
                          {init.doneDefinition ? (
                            <div className="muted-note">Done: {init.doneDefinition}</div>
                          ) : null}
                        </div>
                        <select
                          aria-label={`Slot for ${init.title}`}
                          value={init.slot ?? ''}
                          disabled={busy}
                          onChange={(e) => {
                            const nextSlot = e.target.value as InitiativeSlot | '';
                            void runMutation(
                              (g, now) =>
                                updateInitiativeMeta(
                                  g,
                                  init.id,
                                  { slot: nextSlot || undefined },
                                  now,
                                ),
                              `Updated slot for "${init.title}".`,
                            );
                          }}
                        >
                          <option value="">No slot</option>
                          {INITIATIVE_SLOTS.map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="btn-inline"
                          disabled={busy}
                          onClick={() =>
                            void runMutation(
                              (g, now) => setNodeStatus(g, init.id, 'hibernating', now),
                              `Hibernated "${init.title}".`,
                            )
                          }
                        >
                          Hibernate
                        </button>
                        {renderFinishButtons(init)}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted-note">No active initiatives in this domain.</p>
                )}

                {entry.hibernatingInitiatives.length > 0 ? (
                  <div className="hibernating-box">
                    <span className="muted-note">Hibernating Initiatives:</span>
                    {needsSwap && entry.activeInitiatives.length > 0 ? (
                      <select
                        aria-label={`Swap target for ${DOMAIN_LABELS[entry.domain]}`}
                        value={swapOutId}
                        onChange={(e) =>
                          setSwapOutByDomain((prev) => ({
                            ...prev,
                            [entry.domain]: e.target.value,
                          }))
                        }
                      >
                        {entry.activeInitiatives.map((act) => (
                          <option key={act.id} value={act.id}>
                            Swap out: {act.title}
                          </option>
                        ))}
                      </select>
                    ) : null}
                    <ul className="ritual-list">
                      {entry.hibernatingInitiatives.map((hib) => (
                        <li key={hib.id} className="ritual-list-row">
                          <span>{hib.title}</span>
                          <button
                            type="button"
                            className="btn-inline"
                            disabled={busy || (needsSwap && !swapOutId)}
                            onClick={() =>
                              void runMutation(
                                (g, now) =>
                                  needsSwap && swapOutId
                                    ? swapActiveInitiative(g, hib.id, swapOutId, now)
                                    : setNodeStatus(g, hib.id, 'active_orbit', now),
                                needsSwap
                                  ? `Swapped "${hib.title}" into Active Orbit.`
                                  : `Activated "${hib.title}".`,
                              )
                            }
                          >
                            {needsSwap ? 'Swap In' : 'Activate'}
                          </button>
                          {renderFinishButtons(hib)}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>

      <section className="card" aria-labelledby="idea-vault-heading">
        <div className="ready-header">
          <h2 id="idea-vault-heading" className="card-title">
            Idea Vault ({graph.ideaVault.length})
          </h2>
        </div>

        <div className="grid-two" style={{ marginBottom: '0.85rem' }}>
          <div className="field">
            <label htmlFor="idea-search">Search Ideas</label>
            <input
              id="idea-search"
              type="text"
              placeholder="Keyword or tag…"
              value={ideaSearch}
              onChange={(e) => setIdeaSearch(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="idea-domain-filter">Filter Domain</label>
            <select
              id="idea-domain-filter"
              value={ideaDomainFilter}
              onChange={(e) =>
                setIdeaDomainFilter(e.target.value as LifeDomain | 'all')
              }
            >
              <option value="all">All Domains</option>
              {LIFE_DOMAINS.map((d) => (
                <option key={d} value={d}>
                  {DOMAIN_LABELS[d]}
                </option>
              ))}
            </select>
          </div>
        </div>

        {promotingIdea ? (
          <div className="compass-pick" style={{ marginBottom: '1rem' }}>
            <h3 className="pick-title">Promote &ldquo;{promotingIdea.title}&rdquo;</h3>
            <div className="grid-three">
              <div className="field">
                <label htmlFor="promote-status">Status</label>
                <select
                  id="promote-status"
                  value={promoteStatus}
                  onChange={(e) =>
                    setPromoteStatus(e.target.value as 'active_orbit' | 'hibernating')
                  }
                >
                  <option value="active_orbit">Active Orbit</option>
                  <option value="hibernating">Hibernating</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="promote-type">Type</label>
                <select
                  id="promote-type"
                  value={promoteNodeType}
                  onChange={(e) =>
                    setPromoteNodeType(e.target.value as 'initiative' | 'task')
                  }
                >
                  <option value="task">Task</option>
                  <option value="initiative">Initiative</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="promote-horizon">Horizon</label>
                <select
                  id="promote-horizon"
                  value={promoteHorizon}
                  onChange={(e) => setPromoteHorizon(e.target.value as Horizon)}
                >
                  {HORIZONS.map((h) => (
                    <option key={h} value={h}>
                      {HORIZON_LABELS[h]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid-three" style={{ marginTop: '0.6rem' }}>
              <div className="field">
                <label htmlFor="promote-priority">Priority</label>
                <select
                  id="promote-priority"
                  value={promotePriority}
                  onChange={(e) =>
                    setPromotePriority(e.target.value as QualitativePriority)
                  }
                >
                  {QUALITATIVE_PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="promote-energy">Energy</label>
                <select
                  id="promote-energy"
                  value={promoteEnergy}
                  onChange={(e) => setPromoteEnergy(e.target.value as EnergyLevel)}
                >
                  {ENERGY_LEVELS.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {lvl}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="promote-minutes">Est. Minutes</label>
                <input
                  id="promote-minutes"
                  type="number"
                  min={1}
                  value={promoteMinutes}
                  onChange={(e) => setPromoteMinutes(e.target.value)}
                />
              </div>
            </div>
            {graph.cycles.length > 0 ? (
              <div className="field" style={{ marginTop: '0.6rem' }}>
                <label htmlFor="promote-cycle">Cycle (optional)</label>
                <select
                  id="promote-cycle"
                  value={promoteCycleId}
                  onChange={(e) => setPromoteCycleId(e.target.value)}
                >
                  <option value="">None</option>
                  {graph.cycles.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            {promoteStatus === 'active_orbit' &&
            promoteNodeType === 'initiative' &&
            (domainOverview.find((d) => d.domain === promotingIdea.domain)?.slotsRemaining ??
              0) === 0 ? (
              <div className="field" style={{ marginTop: '0.6rem' }}>
                <label htmlFor="promote-swap">Swap out active initiative:</label>
                <select
                  id="promote-swap"
                  value={promoteSwapId}
                  onChange={(e) => setPromoteSwapId(e.target.value)}
                >
                  <option value="">Select initiative…</option>
                  {(
                    domainOverview.find((d) => d.domain === promotingIdea.domain)
                      ?.activeInitiatives ?? []
                  ).map((act) => (
                    <option key={act.id} value={act.id}>
                      {act.title}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            <div className="action-row" style={{ marginTop: '0.75rem' }}>
              <button
                type="button"
                className="btn-primary"
                disabled={busy}
                onClick={() => void handlePromoteIdea()}
              >
                Confirm Promote
              </button>
              <button
                type="button"
                className="btn-inline"
                disabled={busy}
                onClick={() => setPromotingIdea(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : null}

        {filteredIdeas.length === 0 ? (
          <p className="muted-note">No matching Idea Vault entries.</p>
        ) : (
          <ul className="ritual-list">
            {filteredIdeas.map((idea) => (
              <li key={idea.id} className="ritual-list-row">
                <div>
                  <strong>{idea.title}</strong>
                  <div className="muted-note">
                    {DOMAIN_LABELS[idea.domain]}
                    {idea.tags.length > 0 ? ` · ${idea.tags.join(', ')}` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-inline"
                  disabled={busy}
                  onClick={() => openPromoteModal(idea)}
                >
                  Promote
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {unlockedSkills.length > 0 ? (
        <section className="card" aria-label="Skill Tree Unlocks">
          <h2 className="card-title">Unlocked Skill Tree ({unlockedSkills.length})</h2>
          <ul className="chip-list">
            {unlockedSkills.map((skill) => (
              <li key={skill} className="chip">
                {skill}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
