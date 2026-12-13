import {
  applyRecommendationFeedback,
  completeHabitWithTimeLog,
  completeNodeWithTimeLog,
  logActualMinutesForHabit,
  logActualMinutesForNode,
  type GraphDocument,
  type GraphNode,
  type HabitsDocument,
  type RecommendationFeedback,
  type ScoredCandidate,
} from '../engine/index.ts';
import type { GitHubSyncClient } from '../sync/index.ts';
import type { LocalVault } from '../vault/index.ts';
import { persistGraphAndHabits } from './vaultSession.ts';

export async function recordCompassFeedbackAndPersist(options: {
  vault: LocalVault;
  client: GitHubSyncClient | null;
  graph: GraphDocument;
  habits: HabitsDocument;
  graphSha?: string;
  habitsSha?: string;
  feedback: RecommendationFeedback;
  isOnline?: boolean;
}): Promise<{
  graph: GraphDocument;
  graphSha?: string;
  graphDirty: boolean;
}> {
  const nextGraph = applyRecommendationFeedback(options.graph, options.feedback);
  const persisted = await persistGraphAndHabits({
    vault: options.vault,
    client: options.client,
    graph: nextGraph,
    habits: options.habits,
    graphSha: options.graphSha,
    habitsSha: options.habitsSha,
    isOnline: options.isOnline,
    saveGraph: true,
    saveHabits: false,
    now: options.feedback.now,
  });

  return {
    graph: nextGraph,
    graphSha: persisted.graphSha,
    graphDirty: persisted.graphDirty,
  };
}

export async function completeCompassItemAndPersist(options: {
  vault: LocalVault;
  client: GitHubSyncClient | null;
  graph: GraphDocument;
  habits: HabitsDocument;
  graphSha?: string;
  habitsSha?: string;
  candidate: ScoredCandidate;
  actualMinutes?: number;
  completedAt: string;
  isOnline?: boolean;
}): Promise<{
  graph: GraphDocument;
  habits: HabitsDocument;
  graphSha?: string;
  habitsSha?: string;
  graphDirty: boolean;
  habitsDirty: boolean;
  newlyUnlocked: GraphNode[];
  unlockedSkill?: string;
}> {
  if (options.candidate.kind === 'node') {
    const completed = completeNodeWithTimeLog(options.graph, {
      nodeId: options.candidate.id,
      actualMinutes: options.actualMinutes,
      completedAt: options.completedAt,
    });

    const persisted = await persistGraphAndHabits({
      vault: options.vault,
      client: options.client,
      graph: completed.graph,
      habits: options.habits,
      graphSha: options.graphSha,
      habitsSha: options.habitsSha,
      isOnline: options.isOnline,
      saveGraph: true,
      saveHabits: false,
      now: options.completedAt,
    });

    return {
      graph: completed.graph,
      habits: options.habits,
      graphSha: persisted.graphSha,
      habitsSha: options.habitsSha,
      graphDirty: persisted.graphDirty,
      habitsDirty: persisted.habitsDirty,
      newlyUnlocked: completed.newlyUnlocked,
      unlockedSkill: completed.unlockedSkill,
    };
  }

  const nextHabits = completeHabitWithTimeLog(options.habits, {
    habitId: options.candidate.id,
    actualMinutes: options.actualMinutes,
    completedAt: options.completedAt,
  });

  const persisted = await persistGraphAndHabits({
    vault: options.vault,
    client: options.client,
    graph: options.graph,
    habits: nextHabits,
    graphSha: options.graphSha,
    habitsSha: options.habitsSha,
    isOnline: options.isOnline,
    saveGraph: false,
    saveHabits: true,
    now: options.completedAt,
  });

  return {
    graph: options.graph,
    habits: nextHabits,
    graphSha: options.graphSha,
    habitsSha: persisted.habitsSha,
    graphDirty: persisted.graphDirty,
    habitsDirty: persisted.habitsDirty,
    newlyUnlocked: [],
  };
}

export async function logDeferredNodeTimeAndPersist(options: {
  vault: LocalVault;
  client: GitHubSyncClient | null;
  graph: GraphDocument;
  habits: HabitsDocument;
  graphSha?: string;
  habitsSha?: string;
  nodeId: string;
  actualMinutes: number;
  now: string;
  isOnline?: boolean;
}): Promise<{
  graph: GraphDocument;
  graphSha?: string;
  graphDirty: boolean;
}> {
  const nextGraph = logActualMinutesForNode(
    options.graph,
    options.nodeId,
    options.actualMinutes,
    options.now,
  );
  const persisted = await persistGraphAndHabits({
    vault: options.vault,
    client: options.client,
    graph: nextGraph,
    habits: options.habits,
    graphSha: options.graphSha,
    habitsSha: options.habitsSha,
    isOnline: options.isOnline,
    saveGraph: true,
    saveHabits: false,
    now: options.now,
  });

  return {
    graph: nextGraph,
    graphSha: persisted.graphSha,
    graphDirty: persisted.graphDirty,
  };
}

export async function logDeferredHabitTimeAndPersist(options: {
  vault: LocalVault;
  client: GitHubSyncClient | null;
  graph: GraphDocument;
  habits: HabitsDocument;
  graphSha?: string;
  habitsSha?: string;
  habitId: string;
  actualMinutes: number;
  now: string;
  isOnline?: boolean;
}): Promise<{
  habits: HabitsDocument;
  habitsSha?: string;
  habitsDirty: boolean;
}> {
  const nextHabits = logActualMinutesForHabit(
    options.habits,
    options.habitId,
    options.actualMinutes,
    options.now,
  );
  const persisted = await persistGraphAndHabits({
    vault: options.vault,
    client: options.client,
    graph: options.graph,
    habits: nextHabits,
    graphSha: options.graphSha,
    habitsSha: options.habitsSha,
    isOnline: options.isOnline,
    saveGraph: false,
    saveHabits: true,
    now: options.now,
  });

  return {
    habits: nextHabits,
    habitsSha: persisted.habitsSha,
    habitsDirty: persisted.habitsDirty,
  };
}
