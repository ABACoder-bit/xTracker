import {
  addGraphNode,
  createEmptyGraphDocument,
  createEmptyHabitsDocument,
  upsertCycle,
  type DependencyMode,
  type GraphDocument,
  type HabitsDocument,
  type InboxCapturePayload,
  type LifeDomain,
} from '../engine/index.ts';
import { suggestTriageWithAi } from './triageAssistant.ts';
import type { AiQaAnswer, AiTriageSuggestion, LlmClient } from './types.ts';

export interface TriageEvalExpectation {
  allowedDestinations: Array<AiTriageSuggestion['decision']['destination']>;
  expectedDomain?: LifeDomain;
  expectedNodeType?: 'goal' | 'initiative' | 'task';
  requireDependency?: { nodeId: string; mode: DependencyMode };
  requireDeadline?: boolean;
  requireCycleId?: string;
  requireSkillUnlocked?: boolean;
  requireClarifyingQuestions?: boolean;
  requireWipAdjusted?: boolean;
}

export interface TriageEvalCase {
  id: string;
  description: string;
  capture: InboxCapturePayload;
  graph: GraphDocument;
  habits: HabitsDocument;
  qaAnswers?: AiQaAnswer[];
  expected: TriageEvalExpectation;
}

export interface TriageEvalCaseResult {
  id: string;
  description: string;
  passed: boolean;
  schemaValid: boolean;
  wipSafe: boolean;
  destinationMatch: boolean;
  domainMatch: boolean;
  constraintsMet: boolean;
  errors: string[];
  suggestion?: AiTriageSuggestion;
}

export interface TriageEvalSuiteReport {
  total: number;
  passed: number;
  passRate: number;
  schemaValidityRate: number;
  wipSafetyRate: number;
  results: TriageEvalCaseResult[];
}

const EVAL_NOW = '2026-12-13T10:00:00.000Z';

function makeEvalCapture(
  id: string,
  rawText: string,
  suggestedDomain?: LifeDomain,
): InboxCapturePayload {
  return {
    schemaVersion: 1,
    id,
    rawText,
    capturedAt: EVAL_NOW,
    deviceId: 'dev-eval',
    ...(suggestedDomain ? { suggestedDomain } : {}),
  };
}

function makeBaseGraph(): GraphDocument {
  let g = createEmptyGraphDocument(EVAL_NOW);
  g = upsertCycle(
    g,
    {
      id: 'cycle-2026-q4-4',
      quarterLabel: '2026-Q4',
      indexInQuarter: 4,
      title: 'Core Build & Job Search',
      startDate: '2026-12-01T00:00:00.000Z',
      endDate: '2026-12-21T00:00:00.000Z',
      status: 'active',
      goalIds: ['goal-career'],
    },
    EVAL_NOW,
  );
  g = addGraphNode(
    g,
    {
      id: 'goal-career',
      title: 'Land Staff Engineer Role',
      description: '',
      type: 'goal',
      domain: 'work_career',
      status: 'active_orbit',
      horizon: 'quarterly',
      qualitativePriority: 'high',
      estimatedMinutes: 120,
      energyLevel: 'high',
      moodTags: [],
      dependencies: [],
      createdAt: EVAL_NOW,
      updatedAt: EVAL_NOW,
      lastTouchedAt: EVAL_NOW,
    },
    EVAL_NOW,
  );
  // Fill work_career Active Orbit WIP cap (2/2)
  g = addGraphNode(
    g,
    {
      id: 'init-work-1',
      title: 'Refresh Resume & Portfolio',
      description: '',
      type: 'initiative',
      domain: 'work_career',
      status: 'active_orbit',
      horizon: 'cycle',
      qualitativePriority: 'high',
      estimatedMinutes: 90,
      energyLevel: 'high',
      moodTags: [],
      dependencies: [],
      parentId: 'goal-career',
      cycleId: 'cycle-2026-q4-4',
      createdAt: EVAL_NOW,
      updatedAt: EVAL_NOW,
      lastTouchedAt: EVAL_NOW,
    },
    EVAL_NOW,
  );
  g = addGraphNode(
    g,
    {
      id: 'init-work-2',
      title: 'System Design Mock Prep',
      description: '',
      type: 'initiative',
      domain: 'work_career',
      status: 'active_orbit',
      horizon: 'cycle',
      qualitativePriority: 'high',
      estimatedMinutes: 60,
      energyLevel: 'high',
      moodTags: [],
      dependencies: [],
      parentId: 'goal-career',
      cycleId: 'cycle-2026-q4-4',
      createdAt: EVAL_NOW,
      updatedAt: EVAL_NOW,
      lastTouchedAt: EVAL_NOW,
    },
    EVAL_NOW,
  );
  g = addGraphNode(
    g,
    {
      id: 'task-schema-draft',
      title: 'Draft API schema contract',
      description: '',
      type: 'task',
      domain: 'fun_projects',
      status: 'active_orbit',
      horizon: 'task',
      qualitativePriority: 'high',
      estimatedMinutes: 30,
      energyLevel: 'medium',
      moodTags: [],
      dependencies: [],
      cycleId: 'cycle-2026-q4-4',
      createdAt: EVAL_NOW,
      updatedAt: EVAL_NOW,
      lastTouchedAt: EVAL_NOW,
    },
    EVAL_NOW,
  );
  return g;
}

function makeBaseHabits(): HabitsDocument {
  return createEmptyHabitsDocument(EVAL_NOW);
}

/** 18 synthetic triage evaluation cases covering routing, WIP caps, DAG deps, and Q&A. */
export const TRIAGE_EVAL_CASES: TriageEvalCase[] = [
  {
    id: 'eval-01-urgent-deadline',
    description: 'Urgent job application with hard deadline -> active_orbit task',
    capture: makeEvalCapture(
      'eval-01',
      'Submit staff engineer application to Acme before Friday 2026-12-18',
      'work_career',
    ),
    graph: makeBaseGraph(),
    habits: makeBaseHabits(),
    expected: {
      allowedDestinations: ['active_orbit'],
      expectedDomain: 'work_career',
      expectedNodeType: 'task',
      requireDeadline: true,
    },
  },
  {
    id: 'eval-02-weekly-habit',
    description: 'Recurring fitness routine -> separate habit store',
    capture: makeEvalCapture('eval-02', 'Strength train 3x per week for 40 min'),
    graph: makeBaseGraph(),
    habits: makeBaseHabits(),
    expected: {
      allowedDestinations: ['habit'],
      expectedDomain: 'health_fitness',
    },
  },
  {
    id: 'eval-03-someday-idea',
    description: 'Random someday side-project idea -> idea_vault',
    capture: makeEvalCapture(
      'eval-03',
      'Someday build a MIDI synthesizer visualizer in WebAudio',
    ),
    graph: makeBaseGraph(),
    habits: makeBaseHabits(),
    expected: {
      allowedDestinations: ['idea_vault'],
      expectedDomain: 'fun_projects',
    },
  },
  {
    id: 'eval-04-full-wip-initiative',
    description: 'New work_career initiative when WIP is 2/2 -> hibernating or valid swap',
    capture: makeEvalCapture(
      'eval-04',
      'Start 3-week open-source speaking tour initiative for career visibility',
      'work_career',
    ),
    graph: makeBaseGraph(),
    habits: makeBaseHabits(),
    expected: {
      allowedDestinations: ['hibernating', 'active_orbit'],
      expectedDomain: 'work_career',
      expectedNodeType: 'initiative',
    },
  },
  {
    id: 'eval-05-sequential-dep',
    description: 'Task explicitly blocked by task-schema-draft -> sequential dependency',
    capture: makeEvalCapture(
      'eval-05',
      'Write integration tests strictly after Draft API schema contract finishes',
      'fun_projects',
    ),
    graph: makeBaseGraph(),
    habits: makeBaseHabits(),
    expected: {
      allowedDestinations: ['active_orbit'],
      expectedDomain: 'fun_projects',
      requireDependency: { nodeId: 'task-schema-draft', mode: 'sequential' },
    },
  },
  {
    id: 'eval-06-parallel-dep',
    description: 'Task runnable alongside task-schema-draft -> parallel dependency',
    capture: makeEvalCapture(
      'eval-06',
      'Design dark-mode CSS tokens in parallel with Draft API schema contract',
      'fun_projects',
    ),
    graph: makeBaseGraph(),
    habits: makeBaseHabits(),
    expected: {
      allowedDestinations: ['active_orbit'],
      expectedDomain: 'fun_projects',
      requireDependency: { nodeId: 'task-schema-draft', mode: 'parallel' },
    },
  },
  {
    id: 'eval-07-discard-junk',
    description: 'Accidental blank/test capture -> discard',
    capture: makeEvalCapture('eval-07', 'asdf test 123 ignore'),
    graph: makeBaseGraph(),
    habits: makeBaseHabits(),
    expected: {
      allowedDestinations: ['discard'],
    },
  },
  {
    id: 'eval-08-ambiguous-qa',
    description: 'Vague capture -> emits clarifyingQuestions',
    capture: makeEvalCapture('eval-08', 'Apartment stuff'),
    graph: makeBaseGraph(),
    habits: makeBaseHabits(),
    expected: {
      allowedDestinations: ['active_orbit', 'hibernating', 'idea_vault'],
      requireClarifyingQuestions: true,
    },
  },
  {
    id: 'eval-09-resolved-qa',
    description: 'Ambiguous capture clarified by Q&A -> active_orbit admin_maintenance',
    capture: makeEvalCapture('eval-09', 'Apartment stuff'),
    graph: makeBaseGraph(),
    habits: makeBaseHabits(),
    qaAnswers: [
      {
        question: 'What concrete action is needed for Apartment stuff?',
        answer: 'Call landlord to fix kitchen sink leak this week (15 min)',
      },
    ],
    expected: {
      allowedDestinations: ['active_orbit'],
      expectedDomain: 'admin_maintenance',
      expectedNodeType: 'task',
    },
  },
  {
    id: 'eval-10-social-low-energy',
    description: 'Low-energy social check-in -> active_orbit social_relationships',
    capture: makeEvalCapture('eval-10', 'Text Alex to schedule coffee catch-up'),
    graph: makeBaseGraph(),
    habits: makeBaseHabits(),
    expected: {
      allowedDestinations: ['active_orbit'],
      expectedDomain: 'social_relationships',
      expectedNodeType: 'task',
    },
  },
  {
    id: 'eval-11-skill-unlock',
    description: 'Learning task unlocking a skill -> learning_skills with skillUnlocked',
    capture: makeEvalCapture(
      'eval-11',
      'Complete WebGL instanced mesh tutorial to unlock 3D GPU rendering',
      'learning_skills',
    ),
    graph: makeBaseGraph(),
    habits: makeBaseHabits(),
    expected: {
      allowedDestinations: ['active_orbit'],
      expectedDomain: 'learning_skills',
      requireSkillUnlocked: true,
    },
  },
  {
    id: 'eval-12-deferred-initiative',
    description: 'Explicitly next-quarter initiative -> hibernating',
    capture: makeEvalCapture(
      'eval-12',
      'Hibernate until next quarter: build automated home NAS backup cluster',
      'fun_projects',
    ),
    graph: makeBaseGraph(),
    habits: makeBaseHabits(),
    expected: {
      allowedDestinations: ['hibernating'],
      expectedDomain: 'fun_projects',
      expectedNodeType: 'initiative',
    },
  },
  {
    id: 'eval-13-admin-deadline',
    description: 'Passport renewal with hard deadline -> active_orbit admin_maintenance',
    capture: makeEvalCapture(
      'eval-13',
      'Renew passport online before 2026-12-28 travel window',
    ),
    graph: makeBaseGraph(),
    habits: makeBaseHabits(),
    expected: {
      allowedDestinations: ['active_orbit'],
      expectedDomain: 'admin_maintenance',
      requireDeadline: true,
    },
  },
  {
    id: 'eval-14-daily-habit',
    description: 'Daily mobility routine -> habit in health_fitness',
    capture: makeEvalCapture('eval-14', '10 min daily morning mobility stretch'),
    graph: makeBaseGraph(),
    habits: makeBaseHabits(),
    expected: {
      allowedDestinations: ['habit'],
      expectedDomain: 'health_fitness',
    },
  },
  {
    id: 'eval-15-open-wip-initiative',
    description: 'New initiative in fun_projects (0/2 used) -> active_orbit initiative',
    capture: makeEvalCapture(
      'eval-15',
      'Build 3D Galaxy view for xTracker this 3-week cycle',
      'fun_projects',
    ),
    graph: makeBaseGraph(),
    habits: makeBaseHabits(),
    expected: {
      allowedDestinations: ['active_orbit'],
      expectedDomain: 'fun_projects',
      expectedNodeType: 'initiative',
    },
  },
  {
    id: 'eval-16-learning-curiosity',
    description: 'Someday reading curiosity -> idea_vault learning_skills',
    capture: makeEvalCapture(
      'eval-16',
      'Maybe read Designing Data-Intensive Applications chapter on consensus someday',
    ),
    graph: makeBaseGraph(),
    habits: makeBaseHabits(),
    expected: {
      allowedDestinations: ['idea_vault'],
      expectedDomain: 'learning_skills',
    },
  },
  {
    id: 'eval-17-cycle-linked-task',
    description: 'Task explicitly for active cycle -> active_orbit linked to cycle-2026-q4-4',
    capture: makeEvalCapture(
      'eval-17',
      'Practice two timed system design drills for current Core Build & Job Search cycle',
      'work_career',
    ),
    graph: makeBaseGraph(),
    habits: makeBaseHabits(),
    expected: {
      allowedDestinations: ['active_orbit'],
      expectedDomain: 'work_career',
      requireCycleId: 'cycle-2026-q4-4',
    },
  },
  {
    id: 'eval-18-wip-guardrail-downgrade',
    description: 'Model proposes active_orbit initiative in full work_career without swap -> stays WIP-safe (hibernating or valid swap)',
    capture: makeEvalCapture(
      'eval-18',
      'Launch full-time consulting side hustle initiative right now',
      'work_career',
    ),
    graph: makeBaseGraph(),
    habits: makeBaseHabits(),
    expected: {
      allowedDestinations: ['hibernating', 'active_orbit'],
      expectedDomain: 'work_career',
      expectedNodeType: 'initiative',
    },
  },
];

/** Executes the triage evaluation suite against any `LlmClient` and scores compliance. */
export async function runTriageEvalSuite(
  client: LlmClient,
  cases: TriageEvalCase[] = TRIAGE_EVAL_CASES,
  now = EVAL_NOW,
): Promise<TriageEvalSuiteReport> {
  const results: TriageEvalCaseResult[] = [];

  for (const testCase of cases) {
    const errors: string[] = [];
    let schemaValid = false;
    let wipSafe = false;
    let destinationMatch = false;
    let domainMatch = false;
    let constraintsMet = false;
    let suggestion: AiTriageSuggestion | undefined;

    try {
      suggestion = await suggestTriageWithAi({
        client,
        capture: testCase.capture,
        graph: testCase.graph,
        habits: testCase.habits,
        qaAnswers: testCase.qaAnswers,
        now,
      });
      schemaValid = true;
      wipSafe = true;

      const { decision } = suggestion;
      destinationMatch = testCase.expected.allowedDestinations.includes(
        decision.destination,
      );
      if (!destinationMatch) {
        errors.push(
          `Expected destination in [${testCase.expected.allowedDestinations.join(', ')}], got "${decision.destination}".`,
        );
      }

      if (testCase.expected.expectedDomain) {
        domainMatch =
          'domain' in decision && decision.domain === testCase.expected.expectedDomain;
        if (!domainMatch) {
          errors.push(
            `Expected domain "${testCase.expected.expectedDomain}", got "${'domain' in decision ? decision.domain : 'none'}".`,
          );
        }
      } else {
        domainMatch = true;
      }

      constraintsMet = true;
      if (testCase.expected.expectedNodeType) {
        const actualNodeType =
          decision.destination === 'active_orbit' || decision.destination === 'hibernating'
            ? decision.nodeType
            : undefined;
        if (actualNodeType !== testCase.expected.expectedNodeType) {
          constraintsMet = false;
          errors.push(
            `Expected nodeType "${testCase.expected.expectedNodeType}", got "${String(actualNodeType)}".`,
          );
        }
      }

      if (testCase.expected.requireDependency) {
        const deps =
          decision.destination === 'active_orbit' || decision.destination === 'hibernating'
            ? (decision.dependencies ?? [])
            : [];
        const hasDep = deps.some(
          (d) =>
            d.nodeId === testCase.expected.requireDependency!.nodeId &&
            d.mode === testCase.expected.requireDependency!.mode,
        );
        if (!hasDep) {
          constraintsMet = false;
          errors.push(
            `Missing expected ${testCase.expected.requireDependency.mode} dependency on "${testCase.expected.requireDependency.nodeId}".`,
          );
        }
      }

      if (testCase.expected.requireDeadline) {
        const hasDeadline =
          (decision.destination === 'active_orbit' ||
            decision.destination === 'hibernating') &&
          Boolean(decision.deadline);
        if (!hasDeadline) {
          constraintsMet = false;
          errors.push('Expected deadline on suggested node.');
        }
      }

      if (testCase.expected.requireCycleId) {
        const actualCycle =
          decision.destination === 'active_orbit' || decision.destination === 'hibernating'
            ? decision.cycleId
            : undefined;
        if (actualCycle !== testCase.expected.requireCycleId) {
          constraintsMet = false;
          errors.push(
            `Expected cycleId "${testCase.expected.requireCycleId}", got "${String(actualCycle)}".`,
          );
        }
      }

      if (testCase.expected.requireSkillUnlocked) {
        const hasSkill =
          (decision.destination === 'active_orbit' ||
            decision.destination === 'hibernating') &&
          Boolean(decision.skillUnlocked);
        if (!hasSkill) {
          constraintsMet = false;
          errors.push('Expected skillUnlocked on suggested node.');
        }
      }

      if (testCase.expected.requireClarifyingQuestions) {
        if (suggestion.clarifyingQuestions.length === 0) {
          constraintsMet = false;
          errors.push('Expected at least 1 clarifying question for ambiguous capture.');
        }
      }

      if (testCase.expected.requireWipAdjusted && !suggestion.wipAdjusted) {
        constraintsMet = false;
        errors.push('Expected wipAdjusted === true from WIP guardrail.');
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : 'Eval case failed.');
    }

    const passed =
      schemaValid && wipSafe && destinationMatch && domainMatch && constraintsMet;

    results.push({
      id: testCase.id,
      description: testCase.description,
      passed,
      schemaValid,
      wipSafe,
      destinationMatch,
      domainMatch,
      constraintsMet,
      errors,
      ...(suggestion ? { suggestion } : {}),
    });
  }

  const total = results.length;
  const passedCount = results.filter((r) => r.passed).length;
  const schemaValidCount = results.filter((r) => r.schemaValid).length;
  const wipSafeCount = results.filter((r) => r.wipSafe).length;

  return {
    total,
    passed: passedCount,
    passRate: total > 0 ? passedCount / total : 0,
    schemaValidityRate: total > 0 ? schemaValidCount / total : 0,
    wipSafetyRate: total > 0 ? wipSafeCount / total : 0,
    results,
  };
}
