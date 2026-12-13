import { describe, expect, it } from 'vitest';
import {
  SchemaValidationError,
  UnsupportedSchemaVersionError,
  migrateGraphDocument,
  migrateHabitsDocument,
  runForwardMigrations,
} from './migrations.ts';
import {
  DEFAULT_WIP_CAP,
  GRAPH_SCHEMA_VERSION,
  HABITS_SCHEMA_VERSION,
  HORIZONS,
  LIFE_DOMAINS,
  createEmptyGraphDocument,
  createEmptyHabitsDocument,
} from './types.ts';

const NOW = '2026-12-13T10:00:00.000Z';

describe('schema invariants & forward migrations', () => {
  it('enforces 5 horizons (no annual) and 6 life domains', () => {
    expect(HORIZONS).toEqual(['life', 'six_month', 'quarterly', 'cycle', 'task']);
    expect(LIFE_DOMAINS).toHaveLength(6);
  });

  it('migrates legacy v0 GraphDocument payloads deterministically to v1', () => {
    const legacyV0 = {
      nodes: [
        {
          id: 'n1',
          title: 'Write resume',
          type: 'task',
          domain: 'work_career',
          status: 'active_orbit',
          horizon: 'task',
        },
      ],
    };

    const migrated = migrateGraphDocument(legacyV0, NOW);
    expect(migrated.schemaVersion).toBe(GRAPH_SCHEMA_VERSION);
    expect(migrated.updatedAt).toBe(NOW);
    expect(migrated.wipConfig).toEqual({
      defaultCap: DEFAULT_WIP_CAP,
      domainOverrides: {},
    });
    expect(migrated.nodes[0]).toMatchObject({
      id: 'n1',
      qualitativePriority: 'normal',
      energyLevel: 'medium',
      estimatedMinutes: 30,
      moodTags: [],
      dependencies: [],
      lastTouchedAt: NOW,
    });

    // Idempotent on v1
    expect(migrateGraphDocument(migrated, NOW)).toEqual(migrated);
  });

  it('migrates legacy v0 HabitsDocument payloads deterministically to v1', () => {
    const legacyV0 = {
      habits: [
        {
          id: 'h1',
          title: 'Morning mobility',
          domain: 'health_fitness',
          targetPerWeek: 4,
        },
      ],
    };

    const migrated = migrateHabitsDocument(legacyV0, NOW);
    expect(migrated.schemaVersion).toBe(HABITS_SCHEMA_VERSION);
    expect(migrated.habits[0]).toMatchObject({
      id: 'h1',
      repeatability: 'steady',
      energyLevel: 'medium',
      estimatedMinutes: 20,
      completionsThisWeek: [],
      actualMinutesHistory: [],
      moodTags: [],
    });

    expect(migrateHabitsDocument(migrated, NOW)).toEqual(migrated);
  });

  it('supports multi-step forward migrations via runForwardMigrations (0 -> 1 -> 2)', () => {
    const result = runForwardMigrations<{ schemaVersion: number; stepOne: boolean; stepTwo: boolean }>(
      { initial: true },
      2,
      {
        0: (doc) => ({ ...doc, schemaVersion: 1, stepOne: true }),
        1: (doc) => ({ ...doc, schemaVersion: 2, stepTwo: true }),
      },
      'TestDoc',
    );

    expect(result).toEqual({
      initial: true,
      schemaVersion: 2,
      stepOne: true,
      stepTwo: true,
    });
  });

  it('rejects unsupported future schemaVersions and invalid fields', () => {
    const emptyGraph = createEmptyGraphDocument(NOW);
    expect(() =>
      migrateGraphDocument({ ...emptyGraph, schemaVersion: 99 }, NOW),
    ).toThrow(UnsupportedSchemaVersionError);

    const emptyHabits = createEmptyHabitsDocument(NOW);
    expect(() =>
      migrateHabitsDocument({ ...emptyHabits, schemaVersion: -1 }, NOW),
    ).toThrow(UnsupportedSchemaVersionError);

    expect(() =>
      migrateGraphDocument(
        {
          ...emptyGraph,
          nodes: [
            {
              id: 'bad',
              title: 'Bad horizon',
              description: '',
              type: 'task',
              domain: 'work_career',
              status: 'active_orbit',
              horizon: 'annual',
              qualitativePriority: 'normal',
              estimatedMinutes: 15,
              energyLevel: 'low',
              moodTags: [],
              dependencies: [],
              createdAt: NOW,
              updatedAt: NOW,
              lastTouchedAt: NOW,
            },
          ],
        },
        NOW,
      ),
    ).toThrow(SchemaValidationError);

    expect(() =>
      migrateGraphDocument(
        {
          ...emptyGraph,
          nodes: [
            {
              id: 'bad-prio',
              title: 'Numeric priority',
              description: '',
              type: 'task',
              domain: 'work_career',
              status: 'active_orbit',
              horizon: 'task',
              qualitativePriority: 1,
              estimatedMinutes: 15,
              energyLevel: 'low',
              moodTags: [],
              dependencies: [],
              createdAt: NOW,
              updatedAt: NOW,
              lastTouchedAt: NOW,
            },
          ],
        },
        NOW,
      ),
    ).toThrow(SchemaValidationError);
  });

  it('rejects duplicate IDs, out-of-range cycles, invalid weights, and malformed habits during migration', () => {
    const emptyGraph = createEmptyGraphDocument(NOW);
    const nodeBase = {
      id: 'dup-1',
      title: 'Node',
      description: '',
      type: 'task',
      domain: 'work_career',
      status: 'active_orbit',
      horizon: 'task',
      qualitativePriority: 'normal',
      estimatedMinutes: 20,
      energyLevel: 'medium',
      moodTags: [],
      dependencies: [],
      createdAt: NOW,
      updatedAt: NOW,
      lastTouchedAt: NOW,
    };

    expect(() =>
      migrateGraphDocument({ ...emptyGraph, nodes: [nodeBase, { ...nodeBase }] }, NOW),
    ).toThrow(SchemaValidationError);

    expect(() =>
      migrateGraphDocument(
        {
          ...emptyGraph,
          cycles: [
            {
              id: 'c1',
              quarterLabel: '2026-Q4',
              indexInQuarter: 1,
              title: 'Bad range',
              startDate: '2026-12-20T00:00:00.000Z',
              endDate: '2026-12-01T00:00:00.000Z',
              status: 'active',
              goalIds: [],
            },
          ],
        },
        NOW,
      ),
    ).toThrow(SchemaValidationError);

    const normalizedGraph = migrateGraphDocument(
      {
        ...emptyGraph,
        scoringWeights: {
          urgency: 0.99,
          moodEnergyFit: 0,
          graphUnlockValue: 0,
          activeCycle: 0.01,
          staleness: 0,
        },
      },
      NOW,
    );
    expect(normalizedGraph.scoringWeights.urgency).toBeCloseTo(0.6, 6);
    expect(normalizedGraph.scoringWeights.moodEnergyFit).toBeCloseTo(0.1, 6);

    const emptyHabits = createEmptyHabitsDocument(NOW);
    const habitBase = {
      id: 'h-dup',
      title: 'Stretch',
      domain: 'health_fitness',
      targetPerWeek: 3,
      completionsThisWeek: [],
      repeatability: 'steady',
      energyLevel: 'low',
      estimatedMinutes: 10,
      actualMinutesHistory: [],
      moodTags: [],
      createdAt: NOW,
      updatedAt: NOW,
    };
    expect(() =>
      migrateHabitsDocument({ ...emptyHabits, habits: [habitBase, { ...habitBase }] }, NOW),
    ).toThrow(SchemaValidationError);
  });
});
