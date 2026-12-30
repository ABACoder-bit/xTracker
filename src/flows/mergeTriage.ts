import {
  addDependency,
  addGraphNode,
  addHabit,
  addIdeaVaultItem,
  setNodeStatus,
  type EnergyLevel,
  type GraphDocument,
  type GraphNode,
  type HabitRepeatability,
  type HabitsDocument,
  type Horizon,
  type InboxCapturePayload,
  type InitiativeReason,
  type InitiativeSlot,
  type LifeDomain,
  type NodeDependency,
  type QualitativePriority,
} from '../engine/index.ts';
import {
  GitHubSyncError,
  type GitHubSyncClient,
} from '../sync/index.ts';
import { decryptJson, type LocalVault } from '../vault/index.ts';
import { persistGraphAndHabits } from './vaultSession.ts';

export type PendingInboxCapture =
  | {
      source: 'remote';
      path: string;
      sha: string;
      localQueueId?: string;
      alreadyCompacted?: boolean;
      capture: InboxCapturePayload;
    }
  | {
      source: 'local_queue';
      queueId: string;
      path: string;
      alreadyCompacted?: boolean;
      capture: InboxCapturePayload;
    };

export type TriageDecision =
  | {
      destination: 'active_orbit' | 'hibernating';
      title: string;
      description?: string;
      nodeType: 'goal' | 'initiative' | 'task';
      domain: LifeDomain;
      horizon: Horizon;
      qualitativePriority: QualitativePriority;
      estimatedMinutes: number;
      energyLevel: EnergyLevel;
      moodTags?: string[];
      deadline?: string;
      dependencies?: NodeDependency[];
      parentId?: string;
      cycleId?: string;
      skillUnlocked?: string;
      swapHibernateId?: string;
      slot?: InitiativeSlot;
      reason?: InitiativeReason;
      doneDefinition?: string;
    }
  | {
      destination: 'idea_vault';
      title: string;
      notes?: string;
      domain: LifeDomain;
      tags?: string[];
    }
  | {
      destination: 'habit';
      title: string;
      domain: LifeDomain;
      parentGoalId?: string;
      targetPerWeek: number;
      repeatability: HabitRepeatability;
      energyLevel: EnergyLevel;
      estimatedMinutes: number;
      moodTags?: string[];
    }
  | {
      destination: 'discard';
    };

function isValidCapturePayload(value: unknown): value is InboxCapturePayload {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<InboxCapturePayload>;
  return (
    typeof candidate.id === 'string' &&
    candidate.id.trim().length > 0 &&
    typeof candidate.rawText === 'string' &&
    candidate.rawText.trim().length > 0 &&
    typeof candidate.capturedAt === 'string' &&
    !Number.isNaN(Date.parse(candidate.capturedAt)) &&
    typeof candidate.deviceId === 'string'
  );
}

/**
 * Loads and decrypts all pending `/inbox/` captures from both local offline queue
 * and remote GitHub `/inbox/` (deduplicated by path, sorted oldest-first).
 */
export async function loadPendingInboxCaptures(options: {
  vault: LocalVault;
  client: GitHubSyncClient | null;
  isOnline?: boolean;
}): Promise<PendingInboxCapture[]> {
  const keyRecord = await options.vault.getVaultKey();
  if (!keyRecord) {
    throw new Error('Vault key is not initialized on this device.');
  }

  const byPath = new Map<string, PendingInboxCapture>();
  const queued = await options.vault.listQueuedCaptures();

  for (const item of queued) {
    try {
      const decrypted = await decryptJson<unknown>(item.envelope, keyRecord.key);
      if (isValidCapturePayload(decrypted)) {
        byPath.set(item.path, {
          source: 'local_queue',
          queueId: item.id,
          path: item.path,
          capture: decrypted,
        });
      }
    } catch {
      // Skip undecryptable local capture so other captures remain accessible.
    }
  }

  if (options.isOnline !== false && options.client !== null) {
    try {
      const files = await options.client.listInboxFiles();
      for (const file of files) {
        try {
          const remote = await options.client.readEncryptedJson<unknown>(
            file.path,
            keyRecord.key,
          );
          if (remote && isValidCapturePayload(remote.data)) {
            const existing = byPath.get(file.path);
            byPath.set(file.path, {
              source: 'remote',
              path: file.path,
              sha: remote.sha,
              ...(existing?.source === 'local_queue'
                ? { localQueueId: existing.queueId }
                : {}),
              capture: remote.data,
            });
          }
        } catch (err) {
          if (err instanceof GitHubSyncError && err.code === 'NETWORK_ERROR') {
            throw err;
          }
          // Skip single corrupt/mismatched-key inbox file instead of failing all captures.
        }
      }
    } catch (err) {
      if (!(err instanceof GitHubSyncError) || err.code !== 'NETWORK_ERROR') {
        throw err;
      }
    }
  }

  return Array.from(byPath.values()).sort((a, b) => {
    const cmp = a.capture.capturedAt.localeCompare(b.capture.capturedAt);
    return cmp !== 0 ? cmp : a.path.localeCompare(b.path);
  });
}

/**
 * Pure deterministic transition applying one manual/assisted triage decision into
 * `GraphDocument` or separate `HabitsDocument` while enforcing WIP caps and DAG rules.
 */
export function applyTriageDecision(
  docs: { graph: GraphDocument; habits: HabitsDocument },
  capture: InboxCapturePayload,
  decision: TriageDecision,
  now: string,
): {
  graph: GraphDocument;
  habits: HabitsDocument;
  modifiedGraph: boolean;
  modifiedHabits: boolean;
} {
  if (decision.destination === 'discard') {
    return {
      graph: docs.graph,
      habits: docs.habits,
      modifiedGraph: false,
      modifiedHabits: false,
    };
  }

  if (decision.destination === 'idea_vault') {
    const title = decision.title.trim();
    if (!title) {
      throw new Error('Idea Vault title cannot be empty.');
    }
    const nextGraph = addIdeaVaultItem(
      docs.graph,
      {
        id: `idea-${capture.id}`,
        title,
        notes: decision.notes?.trim() ?? capture.rawText,
        domain: decision.domain,
        tags: decision.tags ?? [],
        createdAt: capture.capturedAt,
        updatedAt: now,
      },
      now,
    );
    return {
      graph: nextGraph,
      habits: docs.habits,
      modifiedGraph: true,
      modifiedHabits: false,
    };
  }

  if (decision.destination === 'habit') {
    const title = decision.title.trim();
    if (!title) {
      throw new Error('Habit title cannot be empty.');
    }
    const nextHabits = addHabit(
      docs.habits,
      {
        id: `habit-${capture.id}`,
        title,
        domain: decision.domain,
        ...(decision.parentGoalId?.trim()
          ? { parentGoalId: decision.parentGoalId.trim() }
          : {}),
        targetPerWeek: decision.targetPerWeek,
        completionsThisWeek: [],
        repeatability: decision.repeatability,
        energyLevel: decision.energyLevel,
        estimatedMinutes: decision.estimatedMinutes,
        actualMinutesHistory: [],
        moodTags: decision.moodTags ?? [],
        createdAt: capture.capturedAt,
        updatedAt: now,
      },
      now,
    );
    return {
      graph: docs.graph,
      habits: nextHabits,
      modifiedGraph: false,
      modifiedHabits: true,
    };
  }

  const title = decision.title.trim();
  if (!title) {
    throw new Error('Node title cannot be empty.');
  }

  let nextGraph = docs.graph;
  if (
    decision.destination === 'active_orbit' &&
    decision.nodeType === 'initiative' &&
    decision.swapHibernateId
  ) {
    const swapTarget = nextGraph.nodes.find((n) => n.id === decision.swapHibernateId);
    if (!swapTarget || swapTarget.type !== 'initiative') {
      throw new Error(`Swap target "${decision.swapHibernateId}" is not an initiative.`);
    }
    if (swapTarget.domain !== decision.domain) {
      throw new Error('Swap target must be in the same domain.');
    }
    if (swapTarget.status !== 'active_orbit') {
      throw new Error('Swap target must currently be in Active Orbit.');
    }
    nextGraph = setNodeStatus(nextGraph, decision.swapHibernateId, 'hibernating', now);
  }

  const node: GraphNode = {
    id: `node-${capture.id}`,
    title,
    description: decision.description?.trim() ?? capture.rawText,
    type: decision.nodeType,
    domain: decision.domain,
    status: decision.destination,
    horizon: decision.horizon,
    qualitativePriority: decision.qualitativePriority,
    ...(decision.deadline ? { deadline: decision.deadline } : {}),
    estimatedMinutes: decision.estimatedMinutes,
    energyLevel: decision.energyLevel,
    moodTags: decision.moodTags ?? [],
    dependencies: [],
    ...(decision.skillUnlocked?.trim()
      ? { skillUnlocked: decision.skillUnlocked.trim() }
      : {}),
    ...(decision.parentId?.trim() ? { parentId: decision.parentId.trim() } : {}),
    ...(decision.cycleId?.trim() ? { cycleId: decision.cycleId.trim() } : {}),
    ...(decision.slot ? { slot: decision.slot } : {}),
    ...(decision.reason ? { reason: decision.reason } : {}),
    ...(decision.doneDefinition?.trim()
      ? { doneDefinition: decision.doneDefinition.trim() }
      : {}),
    createdAt: capture.capturedAt,
    updatedAt: now,
    lastTouchedAt: now,
  };

  nextGraph = addGraphNode(nextGraph, node, now);

  for (const dep of decision.dependencies ?? []) {
    nextGraph = addDependency(nextGraph, node.id, dep, now);
  }

  return {
    graph: nextGraph,
    habits: docs.habits,
    modifiedGraph: true,
    modifiedHabits: false,
  };
}

export interface CommitTriageBatchOptions {
  vault: LocalVault;
  client: GitHubSyncClient | null;
  graph: GraphDocument;
  habits: HabitsDocument;
  graphSha?: string;
  habitsSha?: string;
  items: Array<{ captureItem: PendingInboxCapture; decision: TriageDecision }>;
  isOnline?: boolean;
  now?: string;
}

export interface CommitTriageBatchResult {
  graph: GraphDocument;
  habits: HabitsDocument;
  graphSha?: string;
  habitsSha?: string;
  graphDirty: boolean;
  habitsDirty: boolean;
  deletedPaths: string[];
  failedCleanupPaths: string[];
}

/**
 * Atomically validates and compacts triage decisions into `graph.enc.json` / `habits.enc.json`
 * FIRST, and only deletes processed `/inbox/` files after compaction persistence succeeds.
 */
export async function commitTriageBatch(
  options: CommitTriageBatchOptions,
): Promise<CommitTriageBatchResult> {
  const now = options.now ?? new Date().toISOString();

  let nextGraph = options.graph;
  let nextHabits = options.habits;
  let modifiedGraph = false;
  let modifiedHabits = false;

  for (const entry of options.items) {
    const applied = applyTriageDecision(
      { graph: nextGraph, habits: nextHabits },
      entry.captureItem.capture,
      entry.decision,
      now,
    );
    nextGraph = applied.graph;
    nextHabits = applied.habits;
    modifiedGraph = modifiedGraph || applied.modifiedGraph;
    modifiedHabits = modifiedHabits || applied.modifiedHabits;
  }

  let graphSha = options.graphSha;
  let habitsSha = options.habitsSha;
  let graphDirty = false;
  let habitsDirty = false;
  let syncedToRemote = options.isOnline !== false && options.client !== null;

  if (modifiedGraph || modifiedHabits) {
    const persisted = await persistGraphAndHabits({
      vault: options.vault,
      client: options.client,
      graph: nextGraph,
      habits: nextHabits,
      graphSha,
      habitsSha,
      isOnline: options.isOnline,
      saveGraph: modifiedGraph,
      saveHabits: modifiedHabits,
      now,
    });
    graphSha = persisted.graphSha;
    habitsSha = persisted.habitsSha;
    graphDirty = persisted.graphDirty;
    habitsDirty = persisted.habitsDirty;
    syncedToRemote = persisted.syncedToRemote;
  }

  const deletedPaths: string[] = [];
  const failedCleanupPaths: string[] = [];

  for (const { captureItem } of options.items) {
    if (captureItem.source === 'local_queue') {
      await options.vault.removeQueuedCapture(captureItem.queueId);
      deletedPaths.push(captureItem.path);
    } else {
      if (captureItem.localQueueId) {
        await options.vault.removeQueuedCapture(captureItem.localQueueId);
      }
      if (syncedToRemote && options.client !== null) {
        try {
          await options.client.deleteInboxFile(captureItem.path, captureItem.sha);
          deletedPaths.push(captureItem.path);
        } catch {
          failedCleanupPaths.push(captureItem.path);
        }
      } else {
        failedCleanupPaths.push(captureItem.path);
      }
    }
  }

  return {
    graph: nextGraph,
    habits: nextHabits,
    graphSha,
    habitsSha,
    graphDirty,
    habitsDirty,
    deletedPaths,
    failedCleanupPaths,
  };
}
