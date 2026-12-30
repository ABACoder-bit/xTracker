import { describe, expect, it } from 'vitest';
import {
  addGraphNode,
  addHabit,
  addIdeaVaultItem,
  createEmptyGraphDocument,
  createEmptyHabitsDocument,
} from '../engine/index.ts';
import type { FetchLike } from '../sync/index.ts';
import {
  DEFAULT_GEMINI_MODEL,
  LlmClientError,
  MAX_PREFERENCE_SUMMARY_TOKENS,
  buildStatelessPreferenceSummary,
  createLlmClient,
} from './index.ts';

const DUMMY_GEMINI_KEY = 'dummy-gemini-key-not-real';
const DUMMY_ZDR_KEY = 'dummy-zdr-key-not-real';
const NOW = '2026-12-13T10:00:00.000Z';

describe('createLlmClient (Gemini & ZDR)', () => {
  it('validates config and rejects missing keys, empty model, invalid timeout, unknown provider, or non-HTTPS endpoints', () => {
    expect(() =>
      createLlmClient({
        provider: 'gemini',
        apiKey: '   ',
        model: DEFAULT_GEMINI_MODEL,
      }),
    ).toThrow(LlmClientError);

    expect(() =>
      createLlmClient({
        provider: 'gemini',
        apiKey: DUMMY_GEMINI_KEY,
        model: '   ',
      }),
    ).toThrow(LlmClientError);

    expect(() =>
      createLlmClient({
        provider: 'gemini',
        apiKey: DUMMY_GEMINI_KEY,
        model: DEFAULT_GEMINI_MODEL,
        timeoutMs: 0,
      }),
    ).toThrow(LlmClientError);

    expect(() =>
      createLlmClient({
        provider: 'gemini',
        apiKey: DUMMY_GEMINI_KEY,
        model: DEFAULT_GEMINI_MODEL,
        endpointUrl: 'http://generativelanguage.googleapis.com/v1beta',
      }),
    ).toThrow(/HTTPS/i);

    expect(() =>
      createLlmClient({
        provider: 'openai_compatible_zdr',
        apiKey: DUMMY_ZDR_KEY,
        model: 'zdr-model',
      }),
    ).toThrow(/endpointUrl is required/i);

    expect(() =>
      createLlmClient({
        provider: 'openai_compatible_zdr',
        apiKey: DUMMY_ZDR_KEY,
        model: 'zdr-model',
        endpointUrl: 'http://insecure.example.com/v1/chat/completions',
      }),
    ).toThrow(/HTTPS/i);

    expect(() =>
      createLlmClient({
        provider: 'unknown_provider' as never,
        apiKey: DUMMY_ZDR_KEY,
        model: 'zdr-model',
      }),
    ).toThrow(/Unsupported LLM provider/i);
  });

  it('sends Gemini requests with x-goog-api-key header (never query param) and parses JSON mode response', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const fetchImpl: FetchLike = async (input, init) => {
      capturedUrl = typeof input === 'string' ? input : input.toString();
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;

      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: '{"ok":true}' }],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 95,
            candidatesTokenCount: 12,
          },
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

    const result = await client.complete({
      systemPrompt: 'System instructions',
      userPrompt: 'User prompt',
      jsonMode: true,
      temperature: 0.2,
    });

    expect(capturedUrl).toBe(
      `https://generativelanguage.googleapis.com/v1beta/models/${DEFAULT_GEMINI_MODEL}:generateContent`,
    );
    expect(capturedUrl).not.toContain(DUMMY_GEMINI_KEY);
    expect(capturedHeaders['x-goog-api-key']).toBe(DUMMY_GEMINI_KEY);
    expect(capturedBody.generationConfig).toMatchObject({
      temperature: 0.2,
      responseMimeType: 'application/json',
    });
    expect(result).toEqual({
      text: '{"ok":true}',
      provider: 'gemini',
      model: DEFAULT_GEMINI_MODEL,
      usage: { promptTokens: 95, outputTokens: 12 },
    });
  });

  it('supports OpenAI-compatible ZDR endpoints with Bearer authorization', async () => {
    let capturedAuth = '';
    const fetchImpl: FetchLike = async (_input, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      capturedAuth = headers.Authorization;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"destination":"discard"}' } }],
          usage: { prompt_tokens: 80, completion_tokens: 10 },
        }),
        { status: 200 },
      );
    };

    const client = createLlmClient({
      provider: 'openai_compatible_zdr',
      apiKey: DUMMY_ZDR_KEY,
      model: 'zdr-fast-1',
      endpointUrl: 'https://zdr.example.com/v1/chat/completions',
      fetchImpl,
    });

    const res = await client.complete({
      systemPrompt: 'Sys',
      userPrompt: 'Usr',
      jsonMode: true,
    });

    expect(capturedAuth).toBe(`Bearer ${DUMMY_ZDR_KEY}`);
    expect(res.text).toBe('{"destination":"discard"}');
    expect(res.provider).toBe('openai_compatible_zdr');
  });

  it('maps HTTP, network, timeout, and malformed response errors without leaking API keys', async () => {
    const scenarios: Array<{
      label: string;
      fetchImpl: FetchLike;
      expectedCode: string;
    }> = [
      {
        label: '401',
        fetchImpl: async () => new Response('{}', { status: 401 }),
        expectedCode: 'UNAUTHORIZED',
      },
      {
        label: '403',
        fetchImpl: async () => new Response('{}', { status: 403 }),
        expectedCode: 'UNAUTHORIZED',
      },
      {
        label: '429',
        fetchImpl: async () => new Response('{}', { status: 429 }),
        expectedCode: 'RATE_LIMITED',
      },
      {
        label: 'network',
        fetchImpl: async () => {
          throw new TypeError('Offline');
        },
        expectedCode: 'NETWORK_ERROR',
      },
      {
        label: 'timeout',
        fetchImpl: async () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          throw err;
        },
        expectedCode: 'TIMEOUT',
      },
      {
        label: 'empty candidates',
        fetchImpl: async () => new Response(JSON.stringify({ candidates: [] }), { status: 200 }),
        expectedCode: 'INVALID_RESPONSE',
      },
      {
        label: '500 status',
        fetchImpl: async () => new Response('{}', { status: 500 }),
        expectedCode: 'INVALID_RESPONSE',
      },
      {
        label: 'malformed JSON body',
        fetchImpl: async () => new Response('{not json', { status: 200 }),
        expectedCode: 'INVALID_RESPONSE',
      },
    ];

    for (const scenario of scenarios) {
      const client = createLlmClient({
        provider: 'gemini',
        apiKey: DUMMY_GEMINI_KEY,
        model: DEFAULT_GEMINI_MODEL,
        fetchImpl: scenario.fetchImpl,
      });

      try {
        await client.complete({ systemPrompt: 's', userPrompt: 'u' });
        throw new Error(`Expected ${scenario.label} to throw`);
      } catch (err) {
        expect(err).toBeInstanceOf(LlmClientError);
        const llmErr = err as LlmClientError;
        expect(llmErr.code).toBe(scenario.expectedCode);
        expect(llmErr.message).not.toContain(DUMMY_GEMINI_KEY);
      }
    }

    // ZDR empty choices / 401 never leaks DUMMY_ZDR_KEY
    const zdrClient = createLlmClient({
      provider: 'openai_compatible_zdr',
      apiKey: DUMMY_ZDR_KEY,
      model: 'zdr-1',
      endpointUrl: 'https://zdr.example.com/v1/chat/completions',
      fetchImpl: async () => new Response('{}', { status: 401 }),
    });
    try {
      await zdrClient.complete({ systemPrompt: 's', userPrompt: 'u' });
      throw new Error('Expected ZDR 401 to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(LlmClientError);
      expect((err as LlmClientError).code).toBe('UNAUTHORIZED');
      expect((err as LlmClientError).message).not.toContain(DUMMY_ZDR_KEY);
    }
  });
});

describe('buildStatelessPreferenceSummary', () => {
  it('stays under ~120 tokens and never exposes personal node titles or vault notes', () => {
    let graph = createEmptyGraphDocument(NOW);
    graph = {
      ...graph,
      scoringWeights: {
        urgency: 0.42,
        moodEnergyFit: 0.28,
        graphUnlockValue: 0.15,
        activeCycle: 0.1,
        staleness: 0.05,
      },
      learningStats: {
        acceptCount: 14,
        skipCount: 3,
        rerollCount: 2,
        lastUpdatedAt: NOW,
      },
    };
    graph = addGraphNode(
      graph,
      {
        id: 'priv-1',
        title: 'PRIVATE_NODE_TITLE_SECRET',
        description: 'PRIVATE_NODE_DESC_SECRET',
        type: 'initiative',
        domain: 'work_career',
        status: 'active_orbit',
        horizon: 'cycle',
        qualitativePriority: 'high',
        estimatedMinutes: 60,
        energyLevel: 'high',
        moodTags: [],
        dependencies: [],
        createdAt: NOW,
        updatedAt: NOW,
        lastTouchedAt: NOW,
      },
      NOW,
    );
    graph = addGraphNode(
      graph,
      {
        id: 'priv-2',
        title: 'SECOND_PRIVATE_INITIATIVE',
        description: 'PRIVATE_TWO',
        type: 'initiative',
        domain: 'work_career',
        status: 'active_orbit',
        horizon: 'cycle',
        qualitativePriority: 'high',
        estimatedMinutes: 60,
        energyLevel: 'high',
        moodTags: [],
        dependencies: [],
        createdAt: NOW,
        updatedAt: NOW,
        lastTouchedAt: NOW,
      },
      NOW,
    );
    graph = addIdeaVaultItem(
      graph,
      {
        id: 'idea-secret',
        title: 'PRIVATE_IDEA_TITLE',
        notes: 'PRIVATE_IDEA_NOTE',
        domain: 'fun_projects',
        tags: [],
        createdAt: NOW,
        updatedAt: NOW,
      },
      NOW,
    );

    let habits = createEmptyHabitsDocument(NOW);
    habits = addHabit(
      habits,
      {
        id: 'hab-1',
        title: 'PRIVATE_HABIT_TITLE',
        domain: 'health_fitness',
        targetPerWeek: 3,
        completionsThisWeek: [],
        repeatability: 'steady',
        energyLevel: 'medium',
        estimatedMinutes: 20,
        actualMinutesHistory: [],
        moodTags: [],
        createdAt: NOW,
        updatedAt: NOW,
      },
      NOW,
    );

    const { summary, estimatedTokens } = buildStatelessPreferenceSummary(graph, habits, {
      presentationMode: 'quick-win',
    });

    expect(estimatedTokens).toBeGreaterThan(20);
    expect(estimatedTokens).toBeLessThanOrEqual(MAX_PREFERENCE_SUMMARY_TOKENS);
    expect(summary).toContain('urgency=42%');
    expect(summary).toContain('mode=quick-win');
    expect(summary).toContain('full=[work_career]');
    expect(summary).toContain('habits=1');
    expect(summary).not.toContain('PRIVATE_NODE_TITLE_SECRET');
    expect(summary).not.toContain('PRIVATE_NODE_DESC_SECRET');
    expect(summary).not.toContain('PRIVATE_IDEA_TITLE');
    expect(summary).not.toContain('PRIVATE_HABIT_TITLE');

    // Verify truncation cap when all 6 domains are full
    let fullGraph = createEmptyGraphDocument(NOW);
    fullGraph.wipConfig.totalCap = 12;
    const domains = [
      'work_career',
      'learning_skills',
      'fun_projects',
      'health_fitness',
      'social_relationships',
      'admin_maintenance',
    ] as const;
    for (const domain of domains) {
      for (let i = 1; i <= 2; i++) {
        fullGraph = addGraphNode(
          fullGraph,
          {
            id: `full-${domain}-${i}`,
            title: `Init ${i}`,
            description: '',
            type: 'initiative',
            domain,
            status: 'active_orbit',
            horizon: 'cycle',
            qualitativePriority: 'high',
            estimatedMinutes: 60,
            energyLevel: 'medium',
            moodTags: [],
            dependencies: [],
            createdAt: NOW,
            updatedAt: NOW,
            lastTouchedAt: NOW,
          },
          NOW,
        );
      }
    }
    const capped = buildStatelessPreferenceSummary(fullGraph, habits);
    expect(capped.summary.length).toBeLessThanOrEqual(MAX_PREFERENCE_SUMMARY_TOKENS * 4);
    expect(capped.estimatedTokens).toBeLessThanOrEqual(MAX_PREFERENCE_SUMMARY_TOKENS);
  });
});
