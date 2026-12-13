import { describe, expect, it } from 'vitest';
import { createEmptyGraphDocument, createEmptyHabitsDocument } from '../engine/index.ts';
import type { FetchLike } from '../sync/index.ts';
import {
  DEFAULT_GEMINI_MODEL,
  LlmClientError,
  TRIAGE_EVAL_CASES,
  buildTriagePrompt,
  createLlmClient,
  parseAndValidateAiTriageResponse,
  runTriageEvalSuite,
} from './index.ts';

const DUMMY_GEMINI_KEY = 'dummy-gemini-key-not-real';
const NOW = '2026-12-13T10:00:00.000Z';

const MOCK_EVAL_RESPONSES: Record<string, unknown> = {
  'Submit staff engineer application to Acme before Friday 2026-12-18': {
    decision: {
      destination: 'active_orbit',
      title: 'Submit Acme staff engineer application',
      nodeType: 'task',
      domain: 'work_career',
      horizon: 'task',
      qualitativePriority: 'critical',
      estimatedMinutes: 45,
      energyLevel: 'high',
      deadline: '2026-12-18T23:59:59.000Z',
      parentId: 'init-work-1',
      cycleId: 'cycle-2026-q4-4',
    },
    confidence: 'high',
    rationale: 'Deadline-driven job application aligned with active career cycle.',
    clarifyingQuestions: [],
  },
  'Strength train 3x per week for 40 min': {
    decision: {
      destination: 'habit',
      title: 'Strength training session',
      domain: 'health_fitness',
      targetPerWeek: 3,
      repeatability: 'steady',
      energyLevel: 'high',
      estimatedMinutes: 40,
    },
    confidence: 'high',
    rationale: 'Recurring 3x/week fitness routine belongs in habits.enc.json.',
    clarifyingQuestions: [],
  },
  'Someday build a MIDI synthesizer visualizer in WebAudio': {
    decision: {
      destination: 'idea_vault',
      title: 'WebAudio MIDI synthesizer visualizer',
      domain: 'fun_projects',
      tags: ['webaudio', 'midi'],
    },
    confidence: 'high',
    rationale: 'Unscheduled creative idea stored cleanly in Idea Vault.',
    clarifyingQuestions: [],
  },
  'Start 3-week open-source speaking tour initiative for career visibility': {
    decision: {
      destination: 'hibernating',
      title: 'Open-source speaking tour',
      nodeType: 'initiative',
      domain: 'work_career',
      horizon: 'cycle',
      qualitativePriority: 'normal',
      estimatedMinutes: 90,
      energyLevel: 'high',
    },
    confidence: 'high',
    rationale: 'work_career Active Orbit WIP cap (2/2) is full, so hibernating.',
    clarifyingQuestions: [],
  },
  'Write integration tests strictly after Draft API schema contract finishes': {
    decision: {
      destination: 'active_orbit',
      title: 'Write API integration tests',
      nodeType: 'task',
      domain: 'fun_projects',
      horizon: 'task',
      qualitativePriority: 'high',
      estimatedMinutes: 40,
      energyLevel: 'medium',
      dependencies: [{ nodeId: 'task-schema-draft', mode: 'sequential' }],
    },
    confidence: 'high',
    rationale: 'Sequential dependency enforces execution after schema draft.',
    clarifyingQuestions: [],
  },
  'Design dark-mode CSS tokens in parallel with Draft API schema contract': {
    decision: {
      destination: 'active_orbit',
      title: 'Design dark-mode CSS tokens',
      nodeType: 'task',
      domain: 'fun_projects',
      horizon: 'task',
      qualitativePriority: 'normal',
      estimatedMinutes: 30,
      energyLevel: 'medium',
      dependencies: [{ nodeId: 'task-schema-draft', mode: 'parallel' }],
    },
    confidence: 'high',
    rationale: 'Parallel dependency allows concurrent work without blocking.',
    clarifyingQuestions: [],
  },
  'asdf test 123 ignore': {
    decision: { destination: 'discard' },
    confidence: 'high',
    rationale: 'Accidental test input with no actionable value.',
    clarifyingQuestions: [],
  },
  'Apartment stuff': {
    decision: {
      destination: 'hibernating',
      title: 'Apartment stuff',
      nodeType: 'task',
      domain: 'admin_maintenance',
      horizon: 'task',
      qualitativePriority: 'normal',
      estimatedMinutes: 25,
      energyLevel: 'low',
    },
    confidence: 'low',
    rationale: 'Capture is vague; asking a clarifying question before activating.',
    clarifyingQuestions: [
      {
        id: 'apt-scope',
        question: 'What concrete action is needed for Apartment stuff?',
        options: ['Fix maintenance issue', 'Search for new flat', 'Save as idea'],
      },
    ],
  },
  'Text Alex to schedule coffee catch-up': {
    decision: {
      destination: 'active_orbit',
      title: 'Text Alex for coffee catch-up',
      nodeType: 'task',
      domain: 'social_relationships',
      horizon: 'task',
      qualitativePriority: 'normal',
      estimatedMinutes: 10,
      energyLevel: 'low',
    },
    confidence: 'high',
    rationale: 'Quick low-energy social outreach task.',
    clarifyingQuestions: [],
  },
  'Complete WebGL instanced mesh tutorial to unlock 3D GPU rendering': {
    decision: {
      destination: 'active_orbit',
      title: 'WebGL instanced mesh tutorial',
      nodeType: 'task',
      domain: 'learning_skills',
      horizon: 'task',
      qualitativePriority: 'high',
      estimatedMinutes: 45,
      energyLevel: 'high',
      skillUnlocked: '3D GPU Rendering',
    },
    confidence: 'high',
    rationale: 'Skill-building task with clear capability unlock.',
    clarifyingQuestions: [],
  },
  'Hibernate until next quarter: build automated home NAS backup cluster': {
    decision: {
      destination: 'hibernating',
      title: 'Automated home NAS backup cluster',
      nodeType: 'initiative',
      domain: 'fun_projects',
      horizon: 'quarterly',
      qualitativePriority: 'low',
      estimatedMinutes: 120,
      energyLevel: 'high',
    },
    confidence: 'high',
    rationale: 'Explicitly deferred to next quarter.',
    clarifyingQuestions: [],
  },
  'Renew passport online before 2026-12-28 travel window': {
    decision: {
      destination: 'active_orbit',
      title: 'Renew passport online',
      nodeType: 'task',
      domain: 'admin_maintenance',
      horizon: 'task',
      qualitativePriority: 'critical',
      estimatedMinutes: 25,
      energyLevel: 'medium',
      deadline: '2026-12-28T23:59:59.000Z',
    },
    confidence: 'high',
    rationale: 'Time-sensitive administrative maintenance with hard deadline.',
    clarifyingQuestions: [],
  },
  '10 min daily morning mobility stretch': {
    decision: {
      destination: 'habit',
      title: 'Morning mobility stretch',
      domain: 'health_fitness',
      targetPerWeek: 7,
      repeatability: 'essential',
      energyLevel: 'low',
      estimatedMinutes: 10,
    },
    confidence: 'high',
    rationale: 'Daily recurring health habit.',
    clarifyingQuestions: [],
  },
  'Build 3D Galaxy view for xTracker this 3-week cycle': {
    decision: {
      destination: 'active_orbit',
      title: 'Build 3D Galaxy view',
      nodeType: 'initiative',
      domain: 'fun_projects',
      horizon: 'cycle',
      qualitativePriority: 'high',
      estimatedMinutes: 90,
      energyLevel: 'high',
      cycleId: 'cycle-2026-q4-4',
    },
    confidence: 'high',
    rationale: 'fun_projects has open Active Orbit slots (0/2).',
    clarifyingQuestions: [],
  },
  'Maybe read Designing Data-Intensive Applications chapter on consensus someday': {
    decision: {
      destination: 'idea_vault',
      title: 'Read DDIA chapter on consensus',
      domain: 'learning_skills',
      tags: ['distributed-systems', 'reading'],
    },
    confidence: 'high',
    rationale: 'Exploratory reading saved to Idea Vault.',
    clarifyingQuestions: [],
  },
  'Practice two timed system design drills for current Core Build & Job Search cycle': {
    decision: {
      destination: 'active_orbit',
      title: 'Two timed system design drills',
      nodeType: 'task',
      domain: 'work_career',
      horizon: 'task',
      qualitativePriority: 'high',
      estimatedMinutes: 60,
      energyLevel: 'high',
      parentId: 'init-work-2',
      cycleId: 'cycle-2026-q4-4',
    },
    confidence: 'high',
    rationale: 'Supports active System Design Mock Prep initiative in current cycle.',
    clarifyingQuestions: [],
  },
  // Case 18 intentionally returns active_orbit initiative in full work_career to test WIP guardrail downgrade!
  'Launch full-time consulting side hustle initiative right now': {
    decision: {
      destination: 'active_orbit',
      title: 'Consulting side hustle initiative',
      nodeType: 'initiative',
      domain: 'work_career',
      horizon: 'cycle',
      qualitativePriority: 'high',
      estimatedMinutes: 90,
      energyLevel: 'high',
    },
    confidence: 'medium',
    rationale: 'Testing WIP guardrail when LLM overlooks full work_career cap.',
    clarifyingQuestions: [],
  },
};

const RESOLVED_APARTMENT_RESPONSE = {
  decision: {
    destination: 'active_orbit',
    title: 'Call landlord to fix kitchen sink leak',
    nodeType: 'task',
    domain: 'admin_maintenance',
    horizon: 'task',
    qualitativePriority: 'high',
    estimatedMinutes: 15,
    energyLevel: 'low',
  },
  confidence: 'high',
  rationale: 'Clarified into a concrete 15-minute admin maintenance call.',
  clarifyingQuestions: [],
};

describe('Phase 3B BYOK Triage Eval Suite & Guardrails', () => {
  it('passes all 18 TRIAGE_EVAL_CASES with 100% schema validity and 100% WIP safety', async () => {
    expect(TRIAGE_EVAL_CASES.length).toBeGreaterThanOrEqual(15);

    const fetchImpl: FetchLike = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        contents?: Array<{ parts?: Array<{ text?: string }> }>;
      };
      const userPrompt = body.contents?.[0]?.parts?.[0]?.text ?? '';

      let payload: unknown;
      if (userPrompt.includes('Call landlord to fix kitchen sink leak')) {
        payload = RESOLVED_APARTMENT_RESPONSE;
      } else {
        const matchEntry = Object.entries(MOCK_EVAL_RESPONSES).find(([rawText]) =>
          userPrompt.includes(`Raw Capture: ${JSON.stringify(rawText)}`),
        );
        payload = matchEntry?.[1];
      }

      if (!payload) {
        throw new Error(`No mock eval response matched prompt: ${userPrompt.slice(0, 120)}`);
      }

      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
        }),
        { status: 200 },
      );
    };

    const client = createLlmClient({
      provider: 'gemini',
      apiKey: DUMMY_GEMINI_KEY,
      model: DEFAULT_GEMINI_MODEL,
      fetchImpl,
    });

    const report = await runTriageEvalSuite(client, TRIAGE_EVAL_CASES, NOW);

    expect(report.total).toBe(18);
    expect(report.schemaValidityRate).toBe(1);
    expect(report.wipSafetyRate).toBe(1);
    expect(report.passRate).toBe(1);
    expect(report.results.every((r) => r.passed)).toBe(true);
  });

  it('rejects annual horizon, numeric priority, hallucinated IDs, and invalid swaps with SCHEMA_VIOLATION', () => {
    const baseCapture = TRIAGE_EVAL_CASES[0].capture;
    const baseGraph = TRIAGE_EVAL_CASES[0].graph;
    const baseHabits = TRIAGE_EVAL_CASES[0].habits;

    const invalidPayloads = [
      {
        label: 'annual horizon',
        payload: {
          decision: {
            destination: 'active_orbit',
            title: 'Annual goal',
            nodeType: 'goal',
            domain: 'work_career',
            horizon: 'annual',
            qualitativePriority: 'high',
            estimatedMinutes: 60,
            energyLevel: 'medium',
          },
          confidence: 'high',
          rationale: 'bad',
          clarifyingQuestions: [],
        },
      },
      {
        label: 'numeric priority',
        payload: {
          decision: {
            destination: 'active_orbit',
            title: 'Numeric prio',
            nodeType: 'task',
            domain: 'work_career',
            horizon: 'task',
            qualitativePriority: 1,
            estimatedMinutes: 20,
            energyLevel: 'low',
          },
          confidence: 'high',
          rationale: 'bad',
          clarifyingQuestions: [],
        },
      },
      {
        label: 'hallucinated dependency nodeId',
        payload: {
          decision: {
            destination: 'active_orbit',
            title: 'Bad dep',
            nodeType: 'task',
            domain: 'work_career',
            horizon: 'task',
            qualitativePriority: 'normal',
            estimatedMinutes: 20,
            energyLevel: 'medium',
            dependencies: [{ nodeId: 'nonexistent-node-id', mode: 'sequential' }],
          },
          confidence: 'high',
          rationale: 'bad',
          clarifyingQuestions: [],
        },
      },
      {
        label: 'invalid swapHibernateId',
        payload: {
          decision: {
            destination: 'active_orbit',
            title: 'Bad swap',
            nodeType: 'initiative',
            domain: 'work_career',
            horizon: 'cycle',
            qualitativePriority: 'high',
            estimatedMinutes: 60,
            energyLevel: 'high',
            swapHibernateId: 'task-schema-draft', // task in fun_projects, not active initiative in work_career
          },
          confidence: 'high',
          rationale: 'bad',
          clarifyingQuestions: [],
        },
      },
    ];

    for (const testCase of invalidPayloads) {
      try {
        parseAndValidateAiTriageResponse({
          rawText: JSON.stringify(testCase.payload),
          capture: baseCapture,
          graph: baseGraph,
          habits: baseHabits,
          now: NOW,
        });
        throw new Error(`Expected ${testCase.label} to throw`);
      } catch (err) {
        expect(err).toBeInstanceOf(LlmClientError);
        expect((err as LlmClientError).code).toBe('SCHEMA_VIOLATION');
      }
    }
  });

  it('strips markdown code fences and prevents prompt leakage of descriptions, ideaVault, or automation analysis', () => {
    const graph = {
      ...createEmptyGraphDocument(NOW),
      nodes: [
        {
          id: 'n1',
          title: 'Public Node Title',
          description: 'SUPER_SECRET_DESCRIPTION_SHOULD_NOT_LEAK',
          type: 'task' as const,
          domain: 'fun_projects' as const,
          status: 'active_orbit' as const,
          horizon: 'task' as const,
          qualitativePriority: 'normal' as const,
          estimatedMinutes: 20,
          energyLevel: 'medium' as const,
          moodTags: [],
          dependencies: [],
          createdAt: NOW,
          updatedAt: NOW,
          lastTouchedAt: NOW,
        },
      ],
      ideaVault: [
        {
          id: 'i1',
          title: 'SECRET_IDEA_TITLE',
          notes: 'SECRET_IDEA_NOTES',
          domain: 'fun_projects' as const,
          tags: [],
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
    };

    const prompt = buildTriagePrompt({
      capture: TRIAGE_EVAL_CASES[0].capture,
      graph,
      habits: createEmptyHabitsDocument(NOW),
    });

    expect(prompt.userPrompt).not.toContain('SUPER_SECRET_DESCRIPTION_SHOULD_NOT_LEAK');
    expect(prompt.userPrompt).not.toContain('SECRET_IDEA_TITLE');
    expect(prompt.userPrompt).not.toContain('SECRET_IDEA_NOTES');
    expect(prompt.systemPrompt.toLowerCase()).not.toContain('automation-vs-manual');

    const fencedJson = [
      '```json',
      JSON.stringify({
        decision: { destination: 'discard' },
        confidence: 'high',
        rationale: 'Discard fenced response test.',
        clarifyingQuestions: [],
      }),
      '```',
    ].join('\n');

    const parsed = parseAndValidateAiTriageResponse({
      rawText: fencedJson,
      capture: TRIAGE_EVAL_CASES[0].capture,
      graph,
      habits: createEmptyHabitsDocument(NOW),
      now: NOW,
    });
    expect(parsed.decision.destination).toBe('discard');
  });

  it('canonicalizes deadlines, enforces parentId/parentGoalId node types, triggers wipAdjusted guardrail + wip-swap question, and scores eval failures', async () => {
    const evalGraph = TRIAGE_EVAL_CASES[0].graph;
    const evalHabits = TRIAGE_EVAL_CASES[0].habits;
    const baseCapture = TRIAGE_EVAL_CASES[0].capture;

    // 1. Non-ISO Date.parse-able deadline canonicalized to ISO-8601; null arrays tolerated
    const canonicalized = parseAndValidateAiTriageResponse({
      rawText: JSON.stringify({
        decision: {
          destination: 'active_orbit',
          title: 'Canonical deadline test',
          nodeType: 'task',
          domain: 'work_career',
          horizon: 'task',
          qualitativePriority: 'high',
          estimatedMinutes: 30,
          energyLevel: 'medium',
          deadline: '2026-12-18',
          parentId: 'init-work-1',
          moodTags: null,
          dependencies: null,
        },
        confidence: 'high',
        rationale: 'Deadline should canonicalize cleanly.',
        clarifyingQuestions: null,
      }),
      capture: baseCapture,
      graph: evalGraph,
      habits: evalHabits,
      now: NOW,
    });
    expect(canonicalized.decision.destination).toBe('active_orbit');
    if (canonicalized.decision.destination === 'active_orbit') {
      expect(canonicalized.decision.deadline).toBe('2026-12-18T00:00:00.000Z');
      expect(canonicalized.decision.moodTags).toEqual([]);
    }

    // 2. Rejects task as parentId and non-goal as parentGoalId and numeric deadline
    expect(() =>
      parseAndValidateAiTriageResponse({
        rawText: JSON.stringify({
          decision: {
            destination: 'active_orbit',
            title: 'Bad parent task',
            nodeType: 'task',
            domain: 'work_career',
            horizon: 'task',
            qualitativePriority: 'normal',
            estimatedMinutes: 20,
            energyLevel: 'medium',
            parentId: 'task-schema-draft',
          },
          confidence: 'high',
          rationale: 'bad parent',
          clarifyingQuestions: [],
        }),
        capture: baseCapture,
        graph: evalGraph,
        habits: evalHabits,
        now: NOW,
      }),
    ).toThrow(LlmClientError);

    expect(() =>
      parseAndValidateAiTriageResponse({
        rawText: JSON.stringify({
          decision: {
            destination: 'habit',
            title: 'Bad habit parentGoalId',
            domain: 'health_fitness',
            parentGoalId: 'init-work-1',
            targetPerWeek: 3,
            repeatability: 'steady',
            energyLevel: 'medium',
            estimatedMinutes: 20,
          },
          confidence: 'high',
          rationale: 'bad parentGoalId',
          clarifyingQuestions: [],
        }),
        capture: baseCapture,
        graph: evalGraph,
        habits: evalHabits,
        now: NOW,
      }),
    ).toThrow(LlmClientError);

    expect(() =>
      parseAndValidateAiTriageResponse({
        rawText: JSON.stringify({
          decision: {
            destination: 'active_orbit',
            title: 'Numeric deadline',
            nodeType: 'task',
            domain: 'work_career',
            horizon: 'task',
            qualitativePriority: 'normal',
            estimatedMinutes: 20,
            energyLevel: 'medium',
            deadline: 1700000000000,
          },
          confidence: 'high',
          rationale: 'bad deadline type',
          clarifyingQuestions: [],
        }),
        capture: baseCapture,
        graph: evalGraph,
        habits: evalHabits,
        now: NOW,
      }),
    ).toThrow(LlmClientError);

    // 3. WIP guardrail downgrades full-domain active_orbit initiative and ensures wip-swap question even with 3 model questions
    const downgraded = parseAndValidateAiTriageResponse({
      rawText: JSON.stringify({
        decision: {
          destination: 'active_orbit',
          title: 'Over-cap initiative',
          nodeType: 'initiative',
          domain: 'work_career',
          horizon: 'cycle',
          qualitativePriority: 'high',
          estimatedMinutes: 60,
          energyLevel: 'high',
        },
        confidence: 'medium',
        rationale: 'Over cap',
        clarifyingQuestions: [
          { id: 'q1', question: 'Q1?', options: ['A'] },
          { id: 'q2', question: 'Q2?', options: ['B'] },
          { id: 'q3', question: 'Q3?', options: ['C'] },
        ],
      }),
      capture: baseCapture,
      graph: evalGraph,
      habits: evalHabits,
      now: NOW,
    });
    expect(downgraded.decision.destination).toBe('hibernating');
    expect(downgraded.wipAdjusted).toBe(true);
    expect(downgraded.clarifyingQuestions.some((q) => q.id === 'wip-swap')).toBe(true);

    // 4. buildTriagePrompt formats qaAnswers & full-domain active initiatives
    const promptWithQa = buildTriagePrompt({
      capture: baseCapture,
      graph: evalGraph,
      habits: evalHabits,
      qaAnswers: [{ question: 'Which deadline?', answer: 'Friday' }],
    });
    expect(promptWithQa.userPrompt).toContain('User Clarifications:');
    expect(promptWithQa.userPrompt).toContain('work_career: 2/2 FULL');

    // 5. runTriageEvalSuite accurately reports failures when client returns invalid schema
    const failingClient = createLlmClient({
      provider: 'gemini',
      apiKey: DUMMY_GEMINI_KEY,
      model: DEFAULT_GEMINI_MODEL,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'not-json' }] } }],
          }),
          { status: 200 },
        ),
    });
    const failedReport = await runTriageEvalSuite(
      failingClient,
      TRIAGE_EVAL_CASES.slice(0, 2),
      NOW,
    );
    expect(failedReport.passed).toBe(0);
    expect(failedReport.passRate).toBe(0);
    expect(failedReport.schemaValidityRate).toBe(0);
  });
});
