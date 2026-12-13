import type { FetchLike } from '../sync/index.ts';
import {
  LlmClientError,
  type LlmClient,
  type LlmClientConfig,
  type LlmCompletionRequest,
  type LlmCompletionResponse,
} from './types.ts';

export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash' as const;
export const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta' as const;
export const DEFAULT_LLM_TIMEOUT_MS = 25_000 as const;

function validateHttpsEndpoint(endpointUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(endpointUrl);
  } catch (err) {
    throw new LlmClientError('INVALID_CONFIG', 'Invalid LLM endpoint URL.', {
      cause: err,
    });
  }
  if (parsed.protocol !== 'https:') {
    throw new LlmClientError('INVALID_CONFIG', 'LLM endpoint URL must use HTTPS.');
  }
  return endpointUrl.replace(/\/+$/, '');
}

function mapHttpStatus(status: number, providerLabel: string): LlmClientError {
  if (status === 401 || status === 403) {
    return new LlmClientError(
      'UNAUTHORIZED',
      `${providerLabel} authentication failed (${status}). Check your API key.`,
      { status },
    );
  }
  if (status === 429) {
    return new LlmClientError(
      'RATE_LIMITED',
      `${providerLabel} rate limit exceeded (${status}).`,
      { status },
    );
  }
  return new LlmClientError(
    'INVALID_RESPONSE',
    `${providerLabel} API returned HTTP ${status}.`,
    { status },
  );
}

async function fetchJsonWithTimeout<T>(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  providerLabel: string,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    });

    if (!response.ok) {
      throw mapHttpStatus(response.status, providerLabel);
    }

    try {
      return (await response.json()) as T;
    } catch (err) {
      throw new LlmClientError(
        'INVALID_RESPONSE',
        `${providerLabel} API returned malformed JSON.`,
        { status: response.status, cause: err },
      );
    }
  } catch (err) {
    if (err instanceof LlmClientError) {
      throw err;
    }
    if (err instanceof Error && err.name === 'AbortError') {
      throw new LlmClientError('TIMEOUT', `${providerLabel} request timed out.`, {
        cause: err,
      });
    }
    throw new LlmClientError(
      'NETWORK_ERROR',
      `Network error communicating with ${providerLabel}.`,
      { cause: err },
    );
  } finally {
    clearTimeout(timer);
  }
}

interface GeminiGenerateContentResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
  };
}

interface OpenAiChatCompletionsResponse {
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
}

/**
 * Creates a provider-agnostic browser BYOK LLM client (`gemini` or `openai_compatible_zdr`).
 * Never passes API keys in URLs or includes them in thrown errors.
 */
export function createLlmClient(config: LlmClientConfig): LlmClient {
  const apiKey = config.apiKey.trim();
  const model = config.model.trim();
  if (!apiKey) {
    throw new LlmClientError('MISSING_API_KEY', 'LLM API key is required.');
  }
  if (!model) {
    throw new LlmClientError('INVALID_CONFIG', 'LLM model name must be non-empty.');
  }

  const fetchImpl = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const timeoutMs = config.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new LlmClientError('INVALID_CONFIG', 'timeoutMs must be positive.');
  }

  if (config.provider !== 'gemini' && config.provider !== 'openai_compatible_zdr') {
    throw new LlmClientError(
      'INVALID_CONFIG',
      `Unsupported LLM provider: "${String(config.provider)}".`,
    );
  }

  if (config.provider === 'gemini') {
    const baseUrl = config.endpointUrl
      ? validateHttpsEndpoint(config.endpointUrl)
      : GEMINI_API_BASE_URL;

    return {
      provider: 'gemini',
      model,
      async complete(request: LlmCompletionRequest): Promise<LlmCompletionResponse> {
        const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
        const generationConfig: Record<string, unknown> = {
          ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
          ...(request.maxOutputTokens !== undefined
            ? { maxOutputTokens: request.maxOutputTokens }
            : {}),
          ...(request.jsonMode ? { responseMimeType: 'application/json' } : {}),
        };

        const body = JSON.stringify({
          systemInstruction: {
            parts: [{ text: request.systemPrompt }],
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: request.userPrompt }],
            },
          ],
          generationConfig,
        });

        const data = await fetchJsonWithTimeout<GeminiGenerateContentResponse>(
          fetchImpl,
          url,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': apiKey,
            },
            body,
          },
          timeoutMs,
          'Gemini',
        );

        const text = data.candidates?.[0]?.content?.parts
          ?.map((part) => part.text ?? '')
          .join('')
          .trim();

        if (!text) {
          throw new LlmClientError(
            'INVALID_RESPONSE',
            'Gemini response did not contain completion text.',
          );
        }

        return {
          text,
          provider: 'gemini',
          model,
          ...(data.usageMetadata
            ? {
                usage: {
                  promptTokens: data.usageMetadata.promptTokenCount,
                  outputTokens: data.usageMetadata.candidatesTokenCount,
                },
              }
            : {}),
        };
      },
    };
  }

  if (!config.endpointUrl?.trim()) {
    throw new LlmClientError(
      'INVALID_CONFIG',
      'endpointUrl is required for openai_compatible_zdr provider.',
    );
  }
  const endpointUrl = validateHttpsEndpoint(config.endpointUrl);

  return {
    provider: 'openai_compatible_zdr',
    model,
    async complete(request: LlmCompletionRequest): Promise<LlmCompletionResponse> {
      const payload: Record<string, unknown> = {
        model,
        messages: [
          { role: 'system', content: request.systemPrompt },
          { role: 'user', content: request.userPrompt },
        ],
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
        ...(request.maxOutputTokens !== undefined
          ? { max_tokens: request.maxOutputTokens }
          : {}),
        ...(request.jsonMode ? { response_format: { type: 'json_object' } } : {}),
      };

      const data = await fetchJsonWithTimeout<OpenAiChatCompletionsResponse>(
        fetchImpl,
        endpointUrl,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(payload),
        },
        timeoutMs,
        'ZDR LLM',
      );

      const text = data.choices?.[0]?.message?.content?.trim();
      if (!text) {
        throw new LlmClientError(
          'INVALID_RESPONSE',
          'ZDR LLM response did not contain completion text.',
        );
      }

      return {
        text,
        provider: 'openai_compatible_zdr',
        model,
        ...(data.usage
          ? {
              usage: {
                promptTokens: data.usage.prompt_tokens,
                outputTokens: data.usage.completion_tokens,
              },
            }
          : {}),
      };
    },
  };
}
