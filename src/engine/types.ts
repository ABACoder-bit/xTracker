export const GRAPH_SCHEMA_VERSION = 1 as const;
export const HABITS_SCHEMA_VERSION = 1 as const;
export const INBOX_CAPTURE_SCHEMA_VERSION = 1 as const;

/** Strictly 5 actionable horizons (no annual horizon per SPEC.md). */
export const HORIZONS = ['life', 'six_month', 'quarterly', 'cycle', 'task'] as const;
export type Horizon = (typeof HORIZONS)[number];

/** 6 covered life domains per SPEC.md. */
export const LIFE_DOMAINS = [
  'work_career',
  'learning_skills',
  'fun_projects',
  'health_fitness',
  'social_relationships',
  'admin_maintenance',
] as const;
export type LifeDomain = (typeof LIFE_DOMAINS)[number];

export const NODE_TYPES = ['goal', 'initiative', 'task'] as const;
export type NodeType = (typeof NODE_TYPES)[number];

export const NODE_STATUSES = [
  'active_orbit',
  'hibernating',
  'completed',
  'archived',
] as const;
export type NodeStatus = (typeof NODE_STATUSES)[number];

/** Qualitative, strictly non-numeric priority levels. */
export const QUALITATIVE_PRIORITIES = ['critical', 'high', 'normal', 'low'] as const;
export type QualitativePriority = (typeof QUALITATIVE_PRIORITIES)[number];

export const ENERGY_LEVELS = ['low', 'medium', 'high'] as const;
export type EnergyLevel = (typeof ENERGY_LEVELS)[number];

export const DEPENDENCY_MODES = ['sequential', 'parallel'] as const;
export type DependencyMode = (typeof DEPENDENCY_MODES)[number];

export const HABIT_REPEATABILITIES = ['essential', 'steady', 'flexible'] as const;
export type HabitRepeatability = (typeof HABIT_REPEATABILITIES)[number];

/** Active initiative slot types from IDEAS.md v1.1. */
export const INITIATIVE_SLOTS = ['main', 'small', 'trial'] as const;
export type InitiativeSlot = (typeof INITIATIVE_SLOTS)[number];

/** Reason classification for initiatives before activation. */
export const INITIATIVE_REASONS = ['want_to', 'have_to', 'feel_should'] as const;
export type InitiativeReason = (typeof INITIATIVE_REASONS)[number];

export const DEFAULT_WIP_CAP = 2 as const;
/** Active initiatives allowed across all domains together. */
export const DEFAULT_TOTAL_WIP_CAP = 3 as const;
/** Fixed Compass boost for `slot: 'main'` initiatives and their tasks (immune to weight learning). */
export const MAIN_SLOT_SCORE_BOOST = 0.25 as const;

export interface AdaptiveScoringWeights {
  urgency: number;
  moodEnergyFit: number;
  graphUnlockValue: number;
  activeCycle: number;
  staleness: number;
}

export const DEFAULT_SCORING_WEIGHTS: AdaptiveScoringWeights = {
  urgency: 0.25,
  moodEnergyFit: 0.25,
  graphUnlockValue: 0.2,
  activeCycle: 0.15,
  staleness: 0.15,
};

export interface NodeDependency {
  nodeId: string;
  mode: DependencyMode;
}

export interface GraphNode {
  id: string;
  title: string;
  description: string;
  type: NodeType;
  domain: LifeDomain;
  status: NodeStatus;
  horizon: Horizon;
  qualitativePriority: QualitativePriority;
  deadline?: string;
  estimatedMinutes: number;
  /** Recorded strictly after completion (never via upfront countdown timers). */
  actualMinutes?: number;
  energyLevel: EnergyLevel;
  moodTags: string[];
  dependencies: NodeDependency[];
  skillUnlocked?: string;
  parentId?: string;
  cycleId?: string;
  /** Optional v1.1 slot for active initiatives (`main`, `small`, `trial`). */
  slot?: InitiativeSlot;
  /** Optional v1.1 reason (`feel_should` cannot be activated until restated). */
  reason?: InitiativeReason;
  /** One sentence describing what "done" means for this initiative/task. */
  doneDefinition?: string;
  /** One-line reflection saved when dropping (`archived`) an item. */
  dropLesson?: string;
  /** Consecutive cycles an initiative has been continued. */
  cyclesContinued?: number;
  createdAt: string;
  updatedAt: string;
  lastTouchedAt: string;
  completedAt?: string;
}

export interface IdeaVaultItem {
  id: string;
  title: string;
  notes: string;
  domain: LifeDomain;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ThreeWeekCycle {
  id: string;
  quarterLabel: string;
  indexInQuarter: 1 | 2 | 3 | 4;
  title: string;
  startDate: string;
  endDate: string;
  status: 'planned' | 'active' | 'completed';
  goalIds: string[];
}

export interface WipConfig {
  defaultCap: number;
  domainOverrides: Partial<Record<LifeDomain, number>>;
  /** Cap across all domains; `DEFAULT_TOTAL_WIP_CAP` when absent. */
  totalCap?: number;
}

export interface WeightLearningStats {
  acceptCount: number;
  skipCount: number;
  rerollCount: number;
  lastUpdatedAt: string;
}

export interface GraphDocument {
  schemaVersion: number;
  updatedAt: string;
  nodes: GraphNode[];
  ideaVault: IdeaVaultItem[];
  cycles: ThreeWeekCycle[];
  wipConfig: WipConfig;
  scoringWeights: AdaptiveScoringWeights;
  learningStats: WeightLearningStats;
}

export interface RecurringHabit {
  id: string;
  title: string;
  domain: LifeDomain;
  parentGoalId?: string;
  targetPerWeek: number;
  lastCompletedAt?: string;
  completionsThisWeek: string[];
  repeatability: HabitRepeatability;
  energyLevel: EnergyLevel;
  estimatedMinutes: number;
  actualMinutesHistory: number[];
  moodTags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface HabitsDocument {
  schemaVersion: number;
  updatedAt: string;
  habits: RecurringHabit[];
}

export interface InboxCapturePayload {
  schemaVersion: number;
  id: string;
  rawText: string;
  capturedAt: string;
  deviceId: string;
  suggestedDomain?: LifeDomain;
}

export function createEmptyGraphDocument(
  now = new Date(0).toISOString(),
): GraphDocument {
  return {
    schemaVersion: GRAPH_SCHEMA_VERSION,
    updatedAt: now,
    nodes: [],
    ideaVault: [],
    cycles: [],
    wipConfig: {
      defaultCap: DEFAULT_WIP_CAP,
      domainOverrides: {},
    },
    scoringWeights: { ...DEFAULT_SCORING_WEIGHTS },
    learningStats: {
      acceptCount: 0,
      skipCount: 0,
      rerollCount: 0,
      lastUpdatedAt: now,
    },
  };
}

export function createEmptyHabitsDocument(
  now = new Date(0).toISOString(),
): HabitsDocument {
  return {
    schemaVersion: HABITS_SCHEMA_VERSION,
    updatedAt: now,
    habits: [],
  };
}
