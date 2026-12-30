import {
  DEPENDENCY_MODES,
  ENERGY_LEVELS,
  HABIT_REPEATABILITIES,
  HORIZONS,
  LIFE_DOMAINS,
  QUALITATIVE_PRIORITIES,
  canActivateInitiative,
  getActiveInitiativesForDomain,
  validateWipCaps,
  type GraphDocument,
  type HabitsDocument,
  type InboxCapturePayload,
  type NodeDependency,
} from '../engine/index.ts';
import { applyTriageDecision, type TriageDecision } from '../flows/index.ts';
import type { PresentationMode } from '../vault/index.ts';
import { buildStatelessPreferenceSummary } from './preferenceSummary.ts';
import {
  LlmClientError,
  type AiQaAnswer,
  type AiTriageQuestion,
  type AiTriageSuggestion,
  type LlmClient,
} from './types.ts';

const MAX_CONTEXT_NODES = 20;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stripJsonCodeFences(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

function assertEnum<T extends readonly string[]>(
  value: unknown,
  allowed: T,
  field: string,
): T[number] {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new LlmClientError('SCHEMA_VIOLATION', `Invalid ${field}: "${String(value)}".`);
  }
  return value as T[number];
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new LlmClientError('SCHEMA_VIOLATION', `${field} must be a non-empty string.`);
  }
  return value.trim();
}

function assertStringArray(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new LlmClientError('SCHEMA_VIOLATION', `${field} must be an array of strings.`);
  }
  return value.map((s) => s.trim()).filter(Boolean);
}

function validateQuestions(raw: unknown): AiTriageQuestion[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new LlmClientError('SCHEMA_VIOLATION', 'clarifyingQuestions must be an array.');
  }
  return raw.slice(0, 3).map((q, idx) => {
    if (!isRecord(q)) {
      throw new LlmClientError(
        'SCHEMA_VIOLATION',
        `clarifyingQuestions[${idx}] must be an object.`,
      );
    }
    return {
      id: typeof q.id === 'string' && q.id.trim() ? q.id.trim() : `q-${idx + 1}`,
      question: assertNonEmptyString(q.question, `clarifyingQuestions[${idx}].question`),
      options: assertStringArray(q.options, `clarifyingQuestions[${idx}].options`),
    };
  });
}

export interface BuildTriagePromptResult {
  systemPrompt: string;
  userPrompt: string;
  preferenceSummary: string;
  preferenceTokens: number;
}

/**
 * Builds a compact, stateless prompt for BYOK triage assistance without dumping
 * full vault descriptions or Idea Vault notes.
 */
export function buildTriagePrompt(options: {
  capture: InboxCapturePayload;
  graph: GraphDocument;
  habits: HabitsDocument;
  presentationMode?: PresentationMode;
  qaAnswers?: AiQaAnswer[];
}): BuildTriagePromptResult {
  const { summary, estimatedTokens } = buildStatelessPreferenceSummary(
    options.graph,
    options.habits,
    { presentationMode: options.presentationMode },
  );

  const systemPrompt = [
    'You are an executive triage assistant for xTracker, a 3D life-graph & task compass.',
    'Return ONLY valid JSON matching this schema:',
    '{',
    '  "decision": {',
    '    "destination": "active_orbit" | "hibernating" | "idea_vault" | "habit" | "discard",',
    '    // For active_orbit / hibernating:',
    '    "title": string, "nodeType": "goal" | "initiative" | "task",',
    '    "domain": "work_career"|"learning_skills"|"fun_projects"|"health_fitness"|"social_relationships"|"admin_maintenance",',
    '    "horizon": "life"|"six_month"|"quarterly"|"cycle"|"task",',
    '    "qualitativePriority": "critical"|"high"|"normal"|"low",',
    '    "estimatedMinutes": number (>0), "energyLevel": "low"|"medium"|"high",',
    '    "moodTags"?: string[], "deadline"?: ISO-8601 string, "parentId"?: string, "cycleId"?: string,',
    '    "skillUnlocked"?: string, "dependencies"?: [{"nodeId": string, "mode": "sequential"|"parallel"}],',
    '    "swapHibernateId"?: string',
    '    // For idea_vault: title, domain, notes?, tags?',
    '    // For habit: title, domain, targetPerWeek (int>=1), repeatability ("essential"|"steady"|"flexible"), energyLevel, estimatedMinutes, parentGoalId?, moodTags?',
    '    // For discard: {"destination":"discard"}',
    '  },',
    '  "confidence": "high" | "medium" | "low",',
    '  "rationale": string,',
    '  "clarifyingQuestions": [{"id": string, "question": string, "options": string[]}]',
    '}',
    'Rules: NEVER use "annual" horizon or numeric priorities. Respect per-domain Active Orbit WIP caps (if full and proposing an active_orbit initiative, provide a valid swapHibernateId from that domain or route to hibernating). Reference ONLY node/cycle IDs provided in context. Include 1-2 clarifyingQuestions only when intent/domain is genuinely ambiguous.',
  ].join('\n');

  const wipLines = LIFE_DOMAINS.map((domain) => {
    const check = canActivateInitiative(options.graph, domain);
    if (!check.allowed) {
      const activeList = getActiveInitiativesForDomain(options.graph, domain)
        .map((n) => `${n.id}:"${n.title}"`)
        .join(', ');
      return `- ${domain}: ${check.activeCount}/${check.cap} FULL [${activeList}]`;
    }
    return `- ${domain}: ${check.activeCount}/${check.cap}`;
  });

  const typePriority: Record<string, number> = { goal: 0, initiative: 1, task: 2 };
  const referenceNodes = options.graph.nodes
    .filter((n) => n.status !== 'archived' && n.status !== 'completed')
    .sort((a, b) => (typePriority[a.type] ?? 9) - (typePriority[b.type] ?? 9))
    .slice(0, MAX_CONTEXT_NODES)
    .map((n) => ({
      id: n.id,
      title: n.title,
      type: n.type,
      domain: n.domain,
    }));

  const referenceCycles = options.graph.cycles
    .filter((c) => c.status !== 'completed')
    .map((c) => ({ id: c.id, title: c.title, status: c.status }));

  const qaBlock =
    options.qaAnswers && options.qaAnswers.length > 0
      ? `User Clarifications:\n${options.qaAnswers
          .map((qa) => `- Q: ${qa.question}\n  A: ${qa.answer}`)
          .join('\n')}`
      : '';

  const userPrompt = [
    `Preference Summary: ${summary}`,
    `Raw Capture: ${JSON.stringify(options.capture.rawText)}`,
    ...(options.capture.suggestedDomain
      ? [`Suggested Domain: ${options.capture.suggestedDomain}`]
      : []),
    ...(qaBlock ? [qaBlock] : []),
    `Domain WIP Status:\n${wipLines.join('\n')}`,
    `Reference Nodes: ${JSON.stringify(referenceNodes)}`,
    `Reference Cycles: ${JSON.stringify(referenceCycles)}`,
  ].join('\n\n');

  return {
    systemPrompt,
    userPrompt,
    preferenceSummary: summary,
    preferenceTokens: estimatedTokens,
  };
}

/**
 * Strictly parses, validates, and WIP-guards an LLM triage JSON response against
 * the current `GraphDocument` and `HabitsDocument`.
 */
export function parseAndValidateAiTriageResponse(options: {
  rawText: string;
  capture: InboxCapturePayload;
  graph: GraphDocument;
  habits: HabitsDocument;
  now?: string;
}): AiTriageSuggestion {
  const now = options.now ?? new Date().toISOString();
  const cleaned = stripJsonCodeFences(options.rawText);

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    throw new LlmClientError('SCHEMA_VIOLATION', 'AI response is not valid JSON.', {
      cause: err,
    });
  }

  if (!isRecord(parsed) || !isRecord(parsed.decision)) {
    throw new LlmClientError(
      'SCHEMA_VIOLATION',
      'AI response must contain a "decision" object.',
    );
  }

  const confidence = assertEnum(
    parsed.confidence ?? 'medium',
    ['high', 'medium', 'low'] as const,
    'confidence',
  );
  const rationale = assertNonEmptyString(parsed.rationale, 'rationale');
  const clarifyingQuestions = validateQuestions(parsed.clarifyingQuestions);

  const rawDecision = parsed.decision;
  const destination = assertEnum(
    rawDecision.destination,
    ['active_orbit', 'hibernating', 'idea_vault', 'habit', 'discard'] as const,
    'decision.destination',
  );

  const nodeMap = new Map(options.graph.nodes.map((n) => [n.id, n]));
  const cycleIds = new Set(options.graph.cycles.map((c) => c.id));

  let decision: TriageDecision;
  let wipAdjusted = false;
  let wipAdjustmentNote: string | undefined;

  if (destination === 'discard') {
    decision = { destination: 'discard' };
  } else if (destination === 'idea_vault') {
    decision = {
      destination: 'idea_vault',
      title: assertNonEmptyString(rawDecision.title, 'decision.title'),
      domain: assertEnum(rawDecision.domain, LIFE_DOMAINS, 'decision.domain'),
      ...(typeof rawDecision.notes === 'string' && rawDecision.notes.trim()
        ? { notes: rawDecision.notes.trim() }
        : {}),
      tags: assertStringArray(rawDecision.tags, 'decision.tags'),
    };
  } else if (destination === 'habit') {
    const targetPerWeek = rawDecision.targetPerWeek;
    if (
      typeof targetPerWeek !== 'number' ||
      !Number.isInteger(targetPerWeek) ||
      targetPerWeek < 1
    ) {
      throw new LlmClientError(
        'SCHEMA_VIOLATION',
        'Habit targetPerWeek must be an integer >= 1.',
      );
    }
    const estimatedMinutes = rawDecision.estimatedMinutes;
    if (
      typeof estimatedMinutes !== 'number' ||
      !Number.isFinite(estimatedMinutes) ||
      estimatedMinutes <= 0
    ) {
      throw new LlmClientError(
        'SCHEMA_VIOLATION',
        'Habit estimatedMinutes must be a positive finite number.',
      );
    }
    let parentGoalId: string | undefined;
    if (rawDecision.parentGoalId !== undefined && rawDecision.parentGoalId !== null) {
      const id = assertNonEmptyString(rawDecision.parentGoalId, 'decision.parentGoalId');
      const goalTarget = nodeMap.get(id);
      if (!goalTarget || goalTarget.type !== 'goal' || goalTarget.status === 'archived') {
        throw new LlmClientError(
          'SCHEMA_VIOLATION',
          `Referenced parentGoalId "${id}" must be an active/non-archived goal.`,
        );
      }
      parentGoalId = id;
    }

    decision = {
      destination: 'habit',
      title: assertNonEmptyString(rawDecision.title, 'decision.title'),
      domain: assertEnum(rawDecision.domain, LIFE_DOMAINS, 'decision.domain'),
      ...(parentGoalId ? { parentGoalId } : {}),
      targetPerWeek,
      repeatability: assertEnum(
        rawDecision.repeatability,
        HABIT_REPEATABILITIES,
        'decision.repeatability',
      ),
      energyLevel: assertEnum(
        rawDecision.energyLevel,
        ENERGY_LEVELS,
        'decision.energyLevel',
      ),
      estimatedMinutes,
      moodTags: assertStringArray(rawDecision.moodTags, 'decision.moodTags'),
    };
  } else {
    const domain = assertEnum(rawDecision.domain, LIFE_DOMAINS, 'decision.domain');
    const nodeType = assertEnum(
      rawDecision.nodeType,
      ['goal', 'initiative', 'task'] as const,
      'decision.nodeType',
    );
    const horizon = assertEnum(rawDecision.horizon, HORIZONS, 'decision.horizon');
    const qualitativePriority = assertEnum(
      rawDecision.qualitativePriority,
      QUALITATIVE_PRIORITIES,
      'decision.qualitativePriority',
    );
    const energyLevel = assertEnum(
      rawDecision.energyLevel,
      ENERGY_LEVELS,
      'decision.energyLevel',
    );
    const estimatedMinutes = rawDecision.estimatedMinutes;
    if (
      typeof estimatedMinutes !== 'number' ||
      !Number.isFinite(estimatedMinutes) ||
      estimatedMinutes <= 0
    ) {
      throw new LlmClientError(
        'SCHEMA_VIOLATION',
        'Node estimatedMinutes must be a positive finite number.',
      );
    }

    let deadline: string | undefined;
    if (rawDecision.deadline !== undefined && rawDecision.deadline !== null) {
      if (typeof rawDecision.deadline !== 'string') {
        throw new LlmClientError('SCHEMA_VIOLATION', 'decision.deadline must be an ISO string.');
      }
      const trimmedDeadline = rawDecision.deadline.trim();
      if (trimmedDeadline.length > 0) {
        const parsedMs = Date.parse(trimmedDeadline);
        if (Number.isNaN(parsedMs)) {
          throw new LlmClientError(
            'SCHEMA_VIOLATION',
            `Invalid ISO deadline: "${rawDecision.deadline}".`,
          );
        }
        deadline = new Date(parsedMs).toISOString();
      }
    }

    let parentId: string | undefined;
    if (rawDecision.parentId !== undefined && rawDecision.parentId !== null) {
      const id = assertNonEmptyString(rawDecision.parentId, 'decision.parentId');
      const parentTarget = nodeMap.get(id);
      if (
        !parentTarget ||
        (parentTarget.type !== 'goal' && parentTarget.type !== 'initiative') ||
        parentTarget.status === 'archived'
      ) {
        throw new LlmClientError(
          'SCHEMA_VIOLATION',
          `Referenced parentId "${id}" must be a non-archived goal or initiative.`,
        );
      }
      parentId = id;
    }

    let cycleId: string | undefined;
    if (typeof rawDecision.cycleId === 'string' && rawDecision.cycleId.trim()) {
      const id = rawDecision.cycleId.trim();
      if (!cycleIds.has(id)) {
        throw new LlmClientError(
          'SCHEMA_VIOLATION',
          `Referenced cycleId "${id}" does not exist.`,
        );
      }
      cycleId = id;
    }

    const dependencies: NodeDependency[] = [];
    if (rawDecision.dependencies !== undefined && rawDecision.dependencies !== null) {
      if (!Array.isArray(rawDecision.dependencies)) {
        throw new LlmClientError(
          'SCHEMA_VIOLATION',
          'decision.dependencies must be an array.',
        );
      }
      const seenDeps = new Set<string>();
      for (let i = 0; i < rawDecision.dependencies.length; i++) {
        const dep = rawDecision.dependencies[i];
        if (!isRecord(dep)) {
          throw new LlmClientError(
            'SCHEMA_VIOLATION',
            `decision.dependencies[${i}] must be an object.`,
          );
        }
        const depId = assertNonEmptyString(
          dep.nodeId,
          `decision.dependencies[${i}].nodeId`,
        );
        if (!nodeMap.has(depId)) {
          throw new LlmClientError(
            'SCHEMA_VIOLATION',
            `Referenced dependency nodeId "${depId}" does not exist.`,
          );
        }
        if (seenDeps.has(depId)) continue;
        seenDeps.add(depId);
        const mode = assertEnum(
          dep.mode,
          DEPENDENCY_MODES,
          `decision.dependencies[${i}].mode`,
        );
        dependencies.push({ nodeId: depId, mode });
      }
    }

    let swapHibernateId: string | undefined;
    if (
      typeof rawDecision.swapHibernateId === 'string' &&
      rawDecision.swapHibernateId.trim()
    ) {
      const swapId = rawDecision.swapHibernateId.trim();
      const target = nodeMap.get(swapId);
      if (
        !target ||
        target.type !== 'initiative' ||
        target.domain !== domain ||
        target.status !== 'active_orbit'
      ) {
        throw new LlmClientError(
          'SCHEMA_VIOLATION',
          `swapHibernateId "${swapId}" is not an active_orbit initiative in "${domain}".`,
        );
      }
      swapHibernateId = swapId;
    }

    let finalDestination: 'active_orbit' | 'hibernating' = destination;
    if (destination === 'active_orbit' && nodeType === 'initiative') {
      const wipCheck = canActivateInitiative(options.graph, domain);
      if (!wipCheck.allowed && !swapHibernateId) {
        finalDestination = 'hibernating';
        wipAdjusted = true;
        wipAdjustmentNote = wipCheck.totalCapReached
          ? `You already have ${wipCheck.totalCapReached} active initiatives in total; routed to Hibernating.`
          : `Domain "${domain}" is at WIP cap (${wipCheck.activeCount}/${wipCheck.cap}); routed to Hibernating unless you choose an initiative to swap.`;
        const activeTitles = getActiveInitiativesForDomain(options.graph, domain).map(
          (n) => `Swap out "${n.title}"`,
        );
        const swapQuestion: AiTriageQuestion = {
          id: 'wip-swap',
          question: `Active Orbit is full (${wipCheck.activeCount}/${wipCheck.cap}) in ${domain}. Keep hibernating or swap one out?`,
          options: ['Keep in Hibernating', ...activeTitles],
        };
        if (clarifyingQuestions.length >= 3) {
          clarifyingQuestions.splice(clarifyingQuestions.length - 1, 1, swapQuestion);
        } else {
          clarifyingQuestions.push(swapQuestion);
        }
      }
    }

    decision = {
      destination: finalDestination,
      title: assertNonEmptyString(rawDecision.title, 'decision.title'),
      ...(typeof rawDecision.description === 'string' && rawDecision.description.trim()
        ? { description: rawDecision.description.trim() }
        : {}),
      nodeType,
      domain,
      horizon,
      qualitativePriority,
      estimatedMinutes,
      energyLevel,
      moodTags: assertStringArray(rawDecision.moodTags, 'decision.moodTags'),
      ...(deadline ? { deadline } : {}),
      ...(dependencies.length > 0 ? { dependencies } : {}),
      ...(parentId ? { parentId } : {}),
      ...(cycleId ? { cycleId } : {}),
      ...(typeof rawDecision.skillUnlocked === 'string' && rawDecision.skillUnlocked.trim()
        ? { skillUnlocked: rawDecision.skillUnlocked.trim() }
        : {}),
      ...(finalDestination === 'active_orbit' && swapHibernateId
        ? { swapHibernateId }
        : {}),
    };
  }

  // Dry-run invariant check (WIP caps + sequential DAG acyclicity)
  const existingViolations = new Set(
    validateWipCaps(options.graph).map((v) => `${v.domain}:${v.activeIds.join(',')}`),
  );
  let dryRun: ReturnType<typeof applyTriageDecision>;
  try {
    dryRun = applyTriageDecision(
      { graph: options.graph, habits: options.habits },
      options.capture,
      decision,
      now,
    );
  } catch (err) {
    throw new LlmClientError(
      'SCHEMA_VIOLATION',
      err instanceof Error ? err.message : 'AI decision failed engine invariant check.',
      { cause: err },
    );
  }

  const newViolations = validateWipCaps(dryRun.graph).filter(
    (v) => !existingViolations.has(`${v.domain}:${v.activeIds.join(',')}`),
  );
  if (newViolations.length > 0) {
    throw new LlmClientError(
      'SCHEMA_VIOLATION',
      `AI decision would violate WIP cap in ${newViolations[0].domain}.`,
    );
  }

  return {
    decision,
    confidence,
    rationale,
    clarifyingQuestions,
    wipAdjusted,
    ...(wipAdjustmentNote ? { wipAdjustmentNote } : {}),
  };
}

/**
 * Generates and strictly validates an AI-assisted triage suggestion without mutating
 * vault state.
 */
export async function suggestTriageWithAi(options: {
  client: LlmClient;
  capture: InboxCapturePayload;
  graph: GraphDocument;
  habits: HabitsDocument;
  presentationMode?: PresentationMode;
  qaAnswers?: AiQaAnswer[];
  now?: string;
}): Promise<AiTriageSuggestion> {
  const prompt = buildTriagePrompt({
    capture: options.capture,
    graph: options.graph,
    habits: options.habits,
    presentationMode: options.presentationMode,
    qaAnswers: options.qaAnswers,
  });

  const completion = await options.client.complete({
    systemPrompt: prompt.systemPrompt,
    userPrompt: prompt.userPrompt,
    jsonMode: true,
    temperature: 0.2,
    maxOutputTokens: 700,
  });

  return parseAndValidateAiTriageResponse({
    rawText: completion.text,
    capture: options.capture,
    graph: options.graph,
    habits: options.habits,
    now: options.now,
  });
}
