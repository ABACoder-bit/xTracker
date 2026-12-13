import type { TriageDecision } from '../flows/index.ts';
import type { FetchLike } from '../sync/index.ts';

export type LlmProviderKind = 'gemini' | 'openai_compatible_zdr';

export interface LlmClientConfig {
  provider: LlmProviderKind;
  apiKey: string;
  model: string;
  endpointUrl?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export interface LlmCompletionRequest {
  systemPrompt: string;
  userPrompt: string;
  jsonMode?: boolean;
  temperature?: number;
  maxOutputTokens?: number;
}

export interface LlmCompletionResponse {
  text: string;
  provider: LlmProviderKind;
  model: string;
  usage?: {
    promptTokens?: number;
    outputTokens?: number;
  };
}

export interface LlmClient {
  readonly provider: LlmProviderKind;
  readonly model: string;
  complete(request: LlmCompletionRequest): Promise<LlmCompletionResponse>;
}

export type LlmErrorCode =
  | 'MISSING_API_KEY'
  | 'INVALID_CONFIG'
  | 'UNAUTHORIZED'
  | 'RATE_LIMITED'
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'INVALID_RESPONSE'
  | 'SCHEMA_VIOLATION';

/** Typed error for BYOK LLM requests and schema validation without leaking keys. */
export class LlmClientError extends Error {
  readonly code: LlmErrorCode;
  readonly status?: number;

  constructor(
    code: LlmErrorCode,
    message: string,
    options?: { status?: number; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'LlmClientError';
    this.code = code;
    this.status = options?.status;
  }
}

export interface AiTriageQuestion {
  id: string;
  question: string;
  options: string[];
}

export interface AiQaAnswer {
  question: string;
  answer: string;
}

export interface AiTriageSuggestion {
  decision: TriageDecision;
  confidence: 'high' | 'medium' | 'low';
  rationale: string;
  clarifyingQuestions: AiTriageQuestion[];
  wipAdjusted: boolean;
  wipAdjustmentNote?: string;
}
