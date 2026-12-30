import { normalizeWeights } from './scoring.ts';
import {
  DEFAULT_SCORING_WEIGHTS,
  DEFAULT_WIP_CAP,
  DEPENDENCY_MODES,
  ENERGY_LEVELS,
  GRAPH_SCHEMA_VERSION,
  HABITS_SCHEMA_VERSION,
  HABIT_REPEATABILITIES,
  HORIZONS,
  INITIATIVE_REASONS,
  INITIATIVE_SLOTS,
  LIFE_DOMAINS,
  NODE_STATUSES,
  NODE_TYPES,
  QUALITATIVE_PRIORITIES,
  type AdaptiveScoringWeights,
  type GraphDocument,
  type GraphNode,
  type HabitsDocument,
  type IdeaVaultItem,
  type LifeDomain,
  type NodeDependency,
  type RecurringHabit,
  type ThreeWeekCycle,
  type WipConfig,
} from './types.ts';

export class SchemaValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SchemaValidationError';
  }
}

export class UnsupportedSchemaVersionError extends Error {
  readonly schemaVersion: number;
  readonly targetVersion: number;

  constructor(label: string, schemaVersion: number, targetVersion: number) {
    super(
      `${label} schemaVersion ${schemaVersion} is unsupported (max supported: ${targetVersion}).`,
    );
    this.name = 'UnsupportedSchemaVersionError';
    this.schemaVersion = schemaVersion;
    this.targetVersion = targetVersion;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertOneOf<T extends readonly string[]>(
  value: unknown,
  allowed: T,
  field: string,
): T[number] {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new SchemaValidationError(`Invalid ${field}: "${String(value)}".`);
  }
  return value as T[number];
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new SchemaValidationError(`${field} must be a non-empty string.`);
  }
  return value;
}

function assertIsoDateString(value: unknown, field: string): string {
  const str = assertNonEmptyString(value, field);
  if (Number.isNaN(Date.parse(str))) {
    throw new SchemaValidationError(`${field} must be a valid ISO timestamp.`);
  }
  return str;
}

function assertPositiveFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new SchemaValidationError(`${field} must be a positive finite number.`);
  }
  return value;
}

function stripUndefined(obj: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      clean[k] = v;
    }
  }
  return clean;
}

function assertUniqueIds(items: ReadonlyArray<{ id: string }>, label: string): void {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) {
      throw new SchemaValidationError(`Duplicate ${label} id "${item.id}".`);
    }
    seen.add(item.id);
  }
}

/**
 * Deterministic forward migration runner from `0` (legacy unversioned) up to `targetVersion`.
 */
export function runForwardMigrations<T>(
  raw: unknown,
  targetVersion: number,
  steps: Record<number, (doc: Record<string, unknown>) => Record<string, unknown>>,
  label: string,
): T {
  if (!isRecord(raw)) {
    throw new SchemaValidationError(`${label} payload must be a JSON object.`);
  }

  const rawVersion = raw.schemaVersion;
  let version = rawVersion === undefined ? 0 : rawVersion;
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    throw new SchemaValidationError(`${label} schemaVersion must be an integer.`);
  }
  if (version < 0 || version > targetVersion) {
    throw new UnsupportedSchemaVersionError(label, version, targetVersion);
  }

  let current: Record<string, unknown> = { ...raw };
  while (version < targetVersion) {
    const step = steps[version];
    if (!step) {
      throw new UnsupportedSchemaVersionError(label, version, targetVersion);
    }
    current = step(current);
    version += 1;
  }

  return current as T;
}

function assertStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new SchemaValidationError(`${field} must be an array of strings.`);
  }
  return [...value];
}

function normalizeWeightsForSchema(raw: unknown): AdaptiveScoringWeights {
  if (!isRecord(raw)) {
    throw new SchemaValidationError('scoringWeights must be an object.');
  }
  const keys: Array<keyof AdaptiveScoringWeights> = [
    'urgency',
    'moodEnergyFit',
    'graphUnlockValue',
    'activeCycle',
    'staleness',
  ];
  const values: Record<keyof AdaptiveScoringWeights, number> = {
    urgency: 0,
    moodEnergyFit: 0,
    graphUnlockValue: 0,
    activeCycle: 0,
    staleness: 0,
  };

  let sum = 0;
  for (const key of keys) {
    const v = raw[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      throw new SchemaValidationError(`scoringWeights.${key} must be a non-negative number.`);
    }
    values[key] = v;
    sum += v;
  }
  if (sum <= 0) {
    throw new SchemaValidationError('scoringWeights must sum to a positive number.');
  }
  return normalizeWeights({
    urgency: values.urgency / sum,
    moodEnergyFit: values.moodEnergyFit / sum,
    graphUnlockValue: values.graphUnlockValue / sum,
    activeCycle: values.activeCycle / sum,
    staleness: values.staleness / sum,
  });
}

function validateWipConfig(raw: unknown): WipConfig {
  if (!isRecord(raw)) {
    throw new SchemaValidationError('wipConfig must be an object.');
  }
  if (
    typeof raw.defaultCap !== 'number' ||
    !Number.isInteger(raw.defaultCap) ||
    raw.defaultCap < 1
  ) {
    throw new SchemaValidationError('wipConfig.defaultCap must be an integer >= 1.');
  }
  if (!isRecord(raw.domainOverrides)) {
    throw new SchemaValidationError('wipConfig.domainOverrides must be an object.');
  }
  const overrides: Partial<Record<LifeDomain, number>> = {};
  for (const [domain, cap] of Object.entries(raw.domainOverrides)) {
    assertOneOf(domain, LIFE_DOMAINS, 'wipConfig.domainOverrides key');
    if (typeof cap !== 'number' || !Number.isInteger(cap) || cap < 1) {
      throw new SchemaValidationError(`wipConfig override for "${domain}" must be integer >= 1.`);
    }
    overrides[domain as LifeDomain] = cap;
  }
  if (
    raw.totalCap !== undefined &&
    (typeof raw.totalCap !== 'number' || !Number.isInteger(raw.totalCap) || raw.totalCap < 1)
  ) {
    throw new SchemaValidationError('wipConfig.totalCap must be an integer >= 1.');
  }
  return {
    defaultCap: raw.defaultCap,
    domainOverrides: overrides,
    ...(raw.totalCap !== undefined ? { totalCap: raw.totalCap } : {}),
  };
}

function validateDependencies(raw: unknown): NodeDependency[] {
  if (!Array.isArray(raw)) {
    throw new SchemaValidationError('node.dependencies must be an array.');
  }
  return raw.map((dep, idx) => {
    if (!isRecord(dep)) {
      throw new SchemaValidationError(`node.dependencies[${idx}] must be an object.`);
    }
    return {
      nodeId: assertNonEmptyString(dep.nodeId, `node.dependencies[${idx}].nodeId`),
      mode: assertOneOf(dep.mode, DEPENDENCY_MODES, `node.dependencies[${idx}].mode`),
    };
  });
}

function validateGraphNode(raw: unknown, index: number): GraphNode {
  if (!isRecord(raw)) {
    throw new SchemaValidationError(`nodes[${index}] must be an object.`);
  }
  const createdAt = assertIsoDateString(raw.createdAt, `nodes[${index}].createdAt`);
  const updatedAt = assertIsoDateString(raw.updatedAt, `nodes[${index}].updatedAt`);
  const lastTouchedAt = assertIsoDateString(
    raw.lastTouchedAt,
    `nodes[${index}].lastTouchedAt`,
  );

  return {
    id: assertNonEmptyString(raw.id, `nodes[${index}].id`),
    title: assertNonEmptyString(raw.title, `nodes[${index}].title`),
    description: typeof raw.description === 'string' ? raw.description : '',
    type: assertOneOf(raw.type, NODE_TYPES, `nodes[${index}].type`),
    domain: assertOneOf(raw.domain, LIFE_DOMAINS, `nodes[${index}].domain`),
    status: assertOneOf(raw.status, NODE_STATUSES, `nodes[${index}].status`),
    horizon: assertOneOf(raw.horizon, HORIZONS, `nodes[${index}].horizon`),
    qualitativePriority: assertOneOf(
      raw.qualitativePriority,
      QUALITATIVE_PRIORITIES,
      `nodes[${index}].qualitativePriority`,
    ),
    ...(raw.deadline !== undefined
      ? { deadline: assertIsoDateString(raw.deadline, `nodes[${index}].deadline`) }
      : {}),
    estimatedMinutes: assertPositiveFiniteNumber(
      raw.estimatedMinutes,
      `nodes[${index}].estimatedMinutes`,
    ),
    ...(raw.actualMinutes !== undefined
      ? {
          actualMinutes: assertPositiveFiniteNumber(
            raw.actualMinutes,
            `nodes[${index}].actualMinutes`,
          ),
        }
      : {}),
    energyLevel: assertOneOf(raw.energyLevel, ENERGY_LEVELS, `nodes[${index}].energyLevel`),
    moodTags: assertStringArray(raw.moodTags, `nodes[${index}].moodTags`),
    dependencies: validateDependencies(raw.dependencies),
    ...(typeof raw.skillUnlocked === 'string' && raw.skillUnlocked.trim()
      ? { skillUnlocked: raw.skillUnlocked.trim() }
      : {}),
    ...(typeof raw.parentId === 'string' && raw.parentId.trim()
      ? { parentId: raw.parentId.trim() }
      : {}),
    ...(typeof raw.cycleId === 'string' && raw.cycleId.trim()
      ? { cycleId: raw.cycleId.trim() }
      : {}),
    ...(raw.slot !== undefined
      ? { slot: assertOneOf(raw.slot, INITIATIVE_SLOTS, `nodes[${index}].slot`) }
      : {}),
    ...(raw.reason !== undefined
      ? { reason: assertOneOf(raw.reason, INITIATIVE_REASONS, `nodes[${index}].reason`) }
      : {}),
    ...(typeof raw.doneDefinition === 'string' && raw.doneDefinition.trim()
      ? { doneDefinition: raw.doneDefinition.trim() }
      : {}),
    ...(typeof raw.dropLesson === 'string' && raw.dropLesson.trim()
      ? { dropLesson: raw.dropLesson.trim() }
      : {}),
    ...(raw.cyclesContinued !== undefined
      ? (() => {
          if (
            typeof raw.cyclesContinued !== 'number' ||
            !Number.isInteger(raw.cyclesContinued) ||
            raw.cyclesContinued < 0
          ) {
            throw new SchemaValidationError(
              `nodes[${index}].cyclesContinued must be a non-negative integer.`,
            );
          }
          return { cyclesContinued: raw.cyclesContinued };
        })()
      : {}),
    createdAt,
    updatedAt,
    lastTouchedAt,
    ...(raw.completedAt !== undefined
      ? { completedAt: assertIsoDateString(raw.completedAt, `nodes[${index}].completedAt`) }
      : {}),
  };
}

function validateIdeaVaultItem(raw: unknown, index: number): IdeaVaultItem {
  if (!isRecord(raw)) {
    throw new SchemaValidationError(`ideaVault[${index}] must be an object.`);
  }
  return {
    id: assertNonEmptyString(raw.id, `ideaVault[${index}].id`),
    title: assertNonEmptyString(raw.title, `ideaVault[${index}].title`),
    notes: typeof raw.notes === 'string' ? raw.notes : '',
    domain: assertOneOf(raw.domain, LIFE_DOMAINS, `ideaVault[${index}].domain`),
    tags: assertStringArray(raw.tags, `ideaVault[${index}].tags`),
    createdAt: assertIsoDateString(raw.createdAt, `ideaVault[${index}].createdAt`),
    updatedAt: assertIsoDateString(raw.updatedAt, `ideaVault[${index}].updatedAt`),
  };
}

function validateCycle(raw: unknown, index: number): ThreeWeekCycle {
  if (!isRecord(raw)) {
    throw new SchemaValidationError(`cycles[${index}] must be an object.`);
  }
  const idxInQ = raw.indexInQuarter;
  if (idxInQ !== 1 && idxInQ !== 2 && idxInQ !== 3 && idxInQ !== 4) {
    throw new SchemaValidationError(`cycles[${index}].indexInQuarter must be 1, 2, 3, or 4.`);
  }
  const status = assertOneOf(
    raw.status,
    ['planned', 'active', 'completed'] as const,
    `cycles[${index}].status`,
  );
  const startDate = assertIsoDateString(raw.startDate, `cycles[${index}].startDate`);
  const endDate = assertIsoDateString(raw.endDate, `cycles[${index}].endDate`);
  if (Date.parse(endDate) < Date.parse(startDate)) {
    throw new SchemaValidationError(`cycles[${index}].endDate must be >= startDate.`);
  }
  return {
    id: assertNonEmptyString(raw.id, `cycles[${index}].id`),
    quarterLabel: assertNonEmptyString(raw.quarterLabel, `cycles[${index}].quarterLabel`),
    indexInQuarter: idxInQ,
    title: assertNonEmptyString(raw.title, `cycles[${index}].title`),
    startDate,
    endDate,
    status,
    goalIds: assertStringArray(raw.goalIds, `cycles[${index}].goalIds`),
  };
}

/** Migrates and validates `/graph.enc.json` payloads to `GRAPH_SCHEMA_VERSION` (1). */
export function migrateGraphDocument(
  raw: unknown,
  now = new Date(0).toISOString(),
): GraphDocument {
  const migrated = runForwardMigrations<Record<string, unknown>>(
    raw,
    GRAPH_SCHEMA_VERSION,
    {
      0: (doc) => {
        const updatedAt =
          typeof doc.updatedAt === 'string' && !Number.isNaN(Date.parse(doc.updatedAt))
            ? doc.updatedAt
            : now;
        const rawNodes = Array.isArray(doc.nodes) ? doc.nodes : [];
        const normalizedNodes = rawNodes.map((node) => {
          if (!isRecord(node)) return node;
          const clean = stripUndefined(node);
          const created = typeof clean.createdAt === 'string' ? clean.createdAt : updatedAt;
          const updated = typeof clean.updatedAt === 'string' ? clean.updatedAt : created;
          return {
            description: '',
            qualitativePriority: 'normal',
            energyLevel: 'medium',
            estimatedMinutes: 30,
            moodTags: [],
            dependencies: [],
            ...clean,
            createdAt: created,
            updatedAt: updated,
            lastTouchedAt:
              typeof clean.lastTouchedAt === 'string' ? clean.lastTouchedAt : updated,
          };
        });

        return {
          ...doc,
          schemaVersion: 1,
          updatedAt,
          nodes: normalizedNodes,
          ideaVault: Array.isArray(doc.ideaVault) ? doc.ideaVault : [],
          cycles: Array.isArray(doc.cycles) ? doc.cycles : [],
          wipConfig: isRecord(doc.wipConfig)
            ? doc.wipConfig
            : { defaultCap: DEFAULT_WIP_CAP, domainOverrides: {} },
          scoringWeights: isRecord(doc.scoringWeights)
            ? doc.scoringWeights
            : { ...DEFAULT_SCORING_WEIGHTS },
          learningStats: isRecord(doc.learningStats)
            ? doc.learningStats
            : {
                acceptCount: 0,
                skipCount: 0,
                rerollCount: 0,
                lastUpdatedAt: updatedAt,
              },
        };
      },
    },
    'GraphDocument',
  );

  if (!Array.isArray(migrated.nodes)) {
    throw new SchemaValidationError('GraphDocument.nodes must be an array.');
  }
  if (!Array.isArray(migrated.ideaVault)) {
    throw new SchemaValidationError('GraphDocument.ideaVault must be an array.');
  }
  if (!Array.isArray(migrated.cycles)) {
    throw new SchemaValidationError('GraphDocument.cycles must be an array.');
  }
  if (!isRecord(migrated.learningStats)) {
    throw new SchemaValidationError('GraphDocument.learningStats must be an object.');
  }

  const stats = migrated.learningStats;
  for (const field of ['acceptCount', 'skipCount', 'rerollCount'] as const) {
    const val = stats[field];
    if (typeof val !== 'number' || !Number.isInteger(val) || val < 0) {
      throw new SchemaValidationError(`learningStats.${field} must be a non-negative integer.`);
    }
  }

  const nodes = migrated.nodes.map((node, i) => validateGraphNode(node, i));
  const ideaVault = migrated.ideaVault.map((idea, i) => validateIdeaVaultItem(idea, i));
  const cycles = migrated.cycles.map((cycle, i) => validateCycle(cycle, i));
  assertUniqueIds(nodes, 'node');
  assertUniqueIds(ideaVault, 'ideaVault');
  assertUniqueIds(cycles, 'cycle');

  return {
    schemaVersion: GRAPH_SCHEMA_VERSION,
    updatedAt: assertIsoDateString(migrated.updatedAt, 'GraphDocument.updatedAt'),
    nodes,
    ideaVault,
    cycles,
    wipConfig: validateWipConfig(migrated.wipConfig),
    scoringWeights: normalizeWeightsForSchema(migrated.scoringWeights),
    learningStats: {
      acceptCount: stats.acceptCount as number,
      skipCount: stats.skipCount as number,
      rerollCount: stats.rerollCount as number,
      lastUpdatedAt: assertIsoDateString(
        stats.lastUpdatedAt,
        'learningStats.lastUpdatedAt',
      ),
    },
  };
}

function validateHabit(raw: unknown, index: number): RecurringHabit {
  if (!isRecord(raw)) {
    throw new SchemaValidationError(`habits[${index}] must be an object.`);
  }
  const targetPerWeek = raw.targetPerWeek;
  if (
    typeof targetPerWeek !== 'number' ||
    !Number.isInteger(targetPerWeek) ||
    targetPerWeek < 1
  ) {
    throw new SchemaValidationError(`habits[${index}].targetPerWeek must be integer >= 1.`);
  }
  if (
    !Array.isArray(raw.actualMinutesHistory) ||
    raw.actualMinutesHistory.some(
      (n) => typeof n !== 'number' || !Number.isFinite(n) || n <= 0,
    )
  ) {
    throw new SchemaValidationError(
      `habits[${index}].actualMinutesHistory must contain positive numbers.`,
    );
  }
  const completionsThisWeek = assertStringArray(
    raw.completionsThisWeek,
    `habits[${index}].completionsThisWeek`,
  ).map((ts, i) => assertIsoDateString(ts, `habits[${index}].completionsThisWeek[${i}]`));

  return {
    id: assertNonEmptyString(raw.id, `habits[${index}].id`),
    title: assertNonEmptyString(raw.title, `habits[${index}].title`),
    domain: assertOneOf(raw.domain, LIFE_DOMAINS, `habits[${index}].domain`),
    ...(typeof raw.parentGoalId === 'string' && raw.parentGoalId.trim()
      ? { parentGoalId: raw.parentGoalId.trim() }
      : {}),
    targetPerWeek,
    ...(raw.lastCompletedAt !== undefined
      ? {
          lastCompletedAt: assertIsoDateString(
            raw.lastCompletedAt,
            `habits[${index}].lastCompletedAt`,
          ),
        }
      : {}),
    completionsThisWeek,
    repeatability: assertOneOf(
      raw.repeatability,
      HABIT_REPEATABILITIES,
      `habits[${index}].repeatability`,
    ),
    energyLevel: assertOneOf(
      raw.energyLevel,
      ENERGY_LEVELS,
      `habits[${index}].energyLevel`,
    ),
    estimatedMinutes: assertPositiveFiniteNumber(
      raw.estimatedMinutes,
      `habits[${index}].estimatedMinutes`,
    ),
    actualMinutesHistory: [...raw.actualMinutesHistory],
    moodTags: assertStringArray(raw.moodTags, `habits[${index}].moodTags`),
    createdAt: assertIsoDateString(raw.createdAt, `habits[${index}].createdAt`),
    updatedAt: assertIsoDateString(raw.updatedAt, `habits[${index}].updatedAt`),
  };
}

/** Migrates and validates `/habits.enc.json` payloads to `HABITS_SCHEMA_VERSION` (1). */
export function migrateHabitsDocument(
  raw: unknown,
  now = new Date(0).toISOString(),
): HabitsDocument {
  const migrated = runForwardMigrations<Record<string, unknown>>(
    raw,
    HABITS_SCHEMA_VERSION,
    {
      0: (doc) => {
        const updatedAt =
          typeof doc.updatedAt === 'string' && !Number.isNaN(Date.parse(doc.updatedAt))
            ? doc.updatedAt
            : now;
        const rawHabits = Array.isArray(doc.habits) ? doc.habits : [];
        const normalizedHabits = rawHabits.map((habit) => {
          if (!isRecord(habit)) return habit;
          const clean = stripUndefined(habit);
          const created = typeof clean.createdAt === 'string' ? clean.createdAt : updatedAt;
          const updated = typeof clean.updatedAt === 'string' ? clean.updatedAt : created;
          return {
            repeatability: 'steady',
            energyLevel: 'medium',
            estimatedMinutes: 20,
            completionsThisWeek: [],
            actualMinutesHistory: [],
            moodTags: [],
            ...clean,
            createdAt: created,
            updatedAt: updated,
          };
        });

        return {
          ...doc,
          schemaVersion: 1,
          updatedAt,
          habits: normalizedHabits,
        };
      },
    },
    'HabitsDocument',
  );

  if (!Array.isArray(migrated.habits)) {
    throw new SchemaValidationError('HabitsDocument.habits must be an array.');
  }

  const habits = migrated.habits.map((habit, i) => validateHabit(habit, i));
  assertUniqueIds(habits, 'habit');

  return {
    schemaVersion: HABITS_SCHEMA_VERSION,
    updatedAt: assertIsoDateString(migrated.updatedAt, 'HabitsDocument.updatedAt'),
    habits,
  };
}
