// Pure, erasable TypeScript catalog of reader-selectable text AI providers.
// Keep this module free of non-erasable TypeScript syntax (enums, namespaces,
// constructor parameter properties) so Node 22 can import it directly without a build step.

import { ANTHROPIC_MODEL_OPTIONS, DEFAULT_ANTHROPIC_MODEL } from './anthropic-models.ts';
import type { AiProviderId, OpenAiCompatiblePresetId, SelectableAiProviderId } from './types.ts';

export type TextAiProviderGroup = 'direct' | 'openai-compatible' | 'local' | 'custom';

export type LocalAiHost = 'localhost' | '127.0.0.1';

export interface TextAiModelSuggestion {
  readonly id: string;
  readonly label: string;
}

export interface TextAiProviderOption {
  readonly id: SelectableAiProviderId;
  readonly label: string;
  readonly shortLabel: string;
  readonly group: TextAiProviderGroup;
  /** Fixed HTTPS origin for cloud providers; empty string for `'local'` (loopback host + port). */
  readonly origin: string;
  /** Fixed API endpoint URL for cloud providers; empty string for `'local'`. */
  readonly endpoint: string;
  readonly hostLabel: string;
  readonly keyPlaceholder: string;
  readonly requiresApiKey: boolean;
  readonly defaultModel: string;
  readonly suggestedModels: readonly TextAiModelSuggestion[];
  readonly envVar: string;
  readonly fallbackEnvVars?: readonly string[];
}

export const DEFAULT_TEXT_AI_PROVIDER: SelectableAiProviderId = 'anthropic';
export const DEFAULT_LOCAL_AI_HOST: LocalAiHost = 'localhost';
export const DEFAULT_LOCAL_AI_PORT = 11434;
export const LM_STUDIO_DEFAULT_PORT = 1234;
export const MIN_LOCAL_AI_PORT = 1;
export const MAX_LOCAL_AI_PORT = 65535;
export const MAX_TEXT_AI_MODEL_LENGTH = 160;

export const ANTHROPIC_MODELS_URL = 'https://api.anthropic.com/v1/models';
export const OPENAI_CHAT_COMPLETIONS_URL = 'https://api.openai.com/v1/chat/completions';
export const GOOGLE_GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
export const OPENROUTER_CHAT_COMPLETIONS_URL = 'https://openrouter.ai/api/v1/chat/completions';
export const GROQ_CHAT_COMPLETIONS_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const MISTRAL_CHAT_COMPLETIONS_URL = 'https://api.mistral.ai/v1/chat/completions';
export const DEEPSEEK_CHAT_COMPLETIONS_URL = 'https://api.deepseek.com/chat/completions';
export const XAI_CHAT_COMPLETIONS_URL = 'https://api.x.ai/v1/chat/completions';
export const TOGETHER_CHAT_COMPLETIONS_URL = 'https://api.together.xyz/v1/chat/completions';

export const OPENAI_COMPATIBLE_PRESET_IDS: readonly OpenAiCompatiblePresetId[] = [
  'openrouter',
  'groq',
  'mistral',
  'deepseek',
  'xai',
  'together',
];

export const SELECTABLE_TEXT_AI_PROVIDER_IDS: readonly SelectableAiProviderId[] = [
  'anthropic',
  'openai',
  'google',
  'openrouter',
  'groq',
  'mistral',
  'deepseek',
  'xai',
  'together',
  'local',
  'custom',
];

export const TEXT_AI_PROVIDER_OPTIONS: readonly TextAiProviderOption[] = [
  {
    id: 'anthropic',
    label: 'Anthropic',
    shortLabel: 'Anthropic',
    group: 'direct',
    origin: 'https://api.anthropic.com',
    endpoint: 'https://api.anthropic.com/v1/messages',
    hostLabel: 'Anthropic (api.anthropic.com)',
    keyPlaceholder: 'sk-ant-...',
    requiresApiKey: true,
    defaultModel: DEFAULT_ANTHROPIC_MODEL,
    suggestedModels: ANTHROPIC_MODEL_OPTIONS.map((m) => ({ id: m.id, label: m.label })),
    envVar: 'ANTHROPIC_API_KEY',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    shortLabel: 'OpenAI',
    group: 'direct',
    origin: 'https://api.openai.com',
    endpoint: OPENAI_CHAT_COMPLETIONS_URL,
    hostLabel: 'OpenAI (api.openai.com)',
    keyPlaceholder: 'sk-...',
    requiresApiKey: true,
    defaultModel: 'gpt-4.1',
    suggestedModels: [
      { id: 'gpt-4.1', label: 'GPT-4.1 (Default)' },
      { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini (Faster, lower cost)' },
      { id: 'gpt-4o', label: 'GPT-4o' },
      { id: 'gpt-4o-mini', label: 'GPT-4o mini' },
    ],
    envVar: 'OPENAI_API_KEY',
  },
  {
    id: 'google',
    label: 'Google Gemini',
    shortLabel: 'Google Gemini',
    group: 'direct',
    origin: 'https://generativelanguage.googleapis.com',
    endpoint: GOOGLE_GEMINI_API_BASE,
    hostLabel: 'Google Gemini (generativelanguage.googleapis.com)',
    keyPlaceholder: 'AIza...',
    requiresApiKey: true,
    defaultModel: 'gemini-2.5-flash',
    suggestedModels: [
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (Default)' },
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro (Highest capability)' },
      { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite (Fastest)' },
    ],
    envVar: 'GEMINI_API_KEY',
    fallbackEnvVars: ['GOOGLE_API_KEY'],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter (OpenAI-compatible)',
    shortLabel: 'OpenRouter',
    group: 'openai-compatible',
    origin: 'https://openrouter.ai',
    endpoint: OPENROUTER_CHAT_COMPLETIONS_URL,
    hostLabel: 'OpenRouter (openrouter.ai)',
    keyPlaceholder: 'sk-or-...',
    requiresApiKey: true,
    defaultModel: 'openai/gpt-4.1-mini',
    suggestedModels: [
      { id: 'openai/gpt-4.1-mini', label: 'OpenAI GPT-4.1 mini (Default)' },
      { id: 'anthropic/claude-sonnet-4', label: 'Anthropic Claude Sonnet 4' },
      { id: 'google/gemini-2.5-flash', label: 'Google Gemini 2.5 Flash' },
      { id: 'meta-llama/llama-3.3-70b-instruct', label: 'Meta Llama 3.3 70B Instruct' },
    ],
    envVar: 'OPENROUTER_API_KEY',
  },
  {
    id: 'groq',
    label: 'Groq (OpenAI-compatible)',
    shortLabel: 'Groq',
    group: 'openai-compatible',
    origin: 'https://api.groq.com',
    endpoint: GROQ_CHAT_COMPLETIONS_URL,
    hostLabel: 'Groq (api.groq.com)',
    keyPlaceholder: 'gsk_...',
    requiresApiKey: true,
    defaultModel: 'llama-3.3-70b-versatile',
    suggestedModels: [
      { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B Versatile (Default)' },
      { id: 'llama-3.1-8b-instant', label: 'Llama 3.1 8B Instant (Fastest)' },
      { id: 'qwen/qwen3-32b', label: 'Qwen 3 32B' },
    ],
    envVar: 'GROQ_API_KEY',
  },
  {
    id: 'mistral',
    label: 'Mistral (OpenAI-compatible)',
    shortLabel: 'Mistral',
    group: 'openai-compatible',
    origin: 'https://api.mistral.ai',
    endpoint: MISTRAL_CHAT_COMPLETIONS_URL,
    hostLabel: 'Mistral (api.mistral.ai)',
    keyPlaceholder: 'mistral-...',
    requiresApiKey: true,
    defaultModel: 'mistral-large-latest',
    suggestedModels: [
      { id: 'mistral-large-latest', label: 'Mistral Large (Default)' },
      { id: 'mistral-medium-latest', label: 'Mistral Medium' },
      { id: 'mistral-small-latest', label: 'Mistral Small (Faster, lower cost)' },
    ],
    envVar: 'MISTRAL_API_KEY',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek (OpenAI-compatible)',
    shortLabel: 'DeepSeek',
    group: 'openai-compatible',
    origin: 'https://api.deepseek.com',
    endpoint: DEEPSEEK_CHAT_COMPLETIONS_URL,
    hostLabel: 'DeepSeek (api.deepseek.com)',
    keyPlaceholder: 'sk-...',
    requiresApiKey: true,
    defaultModel: 'deepseek-chat',
    suggestedModels: [
      { id: 'deepseek-chat', label: 'DeepSeek Chat (Default)' },
      { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner' },
    ],
    envVar: 'DEEPSEEK_API_KEY',
  },
  {
    id: 'xai',
    label: 'xAI (OpenAI-compatible)',
    shortLabel: 'xAI',
    group: 'openai-compatible',
    origin: 'https://api.x.ai',
    endpoint: XAI_CHAT_COMPLETIONS_URL,
    hostLabel: 'xAI (api.x.ai)',
    keyPlaceholder: 'xai-...',
    requiresApiKey: true,
    defaultModel: 'grok-3-mini',
    suggestedModels: [
      { id: 'grok-3-mini', label: 'Grok 3 Mini (Default)' },
      { id: 'grok-3', label: 'Grok 3' },
      { id: 'grok-4', label: 'Grok 4' },
    ],
    envVar: 'XAI_API_KEY',
  },
  {
    id: 'together',
    label: 'Together (OpenAI-compatible)',
    shortLabel: 'Together',
    group: 'openai-compatible',
    origin: 'https://api.together.xyz',
    endpoint: TOGETHER_CHAT_COMPLETIONS_URL,
    hostLabel: 'Together (api.together.xyz)',
    keyPlaceholder: 'tgp_v1_...',
    requiresApiKey: true,
    defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
    suggestedModels: [
      { id: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', label: 'Llama 3.3 70B Turbo (Default)' },
      { id: 'Qwen/Qwen2.5-72B-Instruct-Turbo', label: 'Qwen 2.5 72B Turbo' },
      { id: 'deepseek-ai/DeepSeek-V3', label: 'DeepSeek V3' },
    ],
    envVar: 'TOGETHER_API_KEY',
  },
  {
    id: 'local',
    label: 'Local model (Ollama / LM Studio)',
    shortLabel: 'Local model',
    group: 'local',
    origin: '',
    endpoint: '',
    hostLabel: 'your local server (http://localhost:11434)',
    keyPlaceholder: 'Optional local API key',
    requiresApiKey: false,
    defaultModel: 'llama3.2',
    suggestedModels: [
      { id: 'llama3.2', label: 'Llama 3.2 (Ollama default)' },
      { id: 'qwen2.5:7b', label: 'Qwen 2.5 7B' },
      { id: 'mistral', label: 'Mistral 7B' },
      { id: 'gemma3:4b', label: 'Gemma 3 4B' },
    ],
    envVar: 'LOCAL_AI_API_KEY',
  },
  {
    id: 'custom',
    label: 'Custom (OpenAI-compatible)',
    shortLabel: 'Custom endpoint',
    group: 'custom',
    origin: '',
    endpoint: '',
    hostLabel: 'your custom endpoint',
    keyPlaceholder: 'Optional API key for this origin',
    requiresApiKey: false,
    defaultModel: 'gpt-4o-mini',
    suggestedModels: [
      { id: 'gpt-4o-mini', label: 'gpt-4o-mini (example)' },
      { id: 'llama-3.3-70b-instruct', label: 'llama-3.3-70b-instruct (example)' },
    ],
    envVar: 'CUSTOM_AI_API_KEY',
  },
];

/** Exact `connect-src` entries allowed in `index.html` alongside `'self'`. */
export const ALLOWED_AI_CSP_CONNECT_SOURCES = [
  'https:',
  'http://localhost:*',
  'http://127.0.0.1:*',
] as const;

export const EXPECTED_APP_CSP_CONNECT_SRC = ["'self'", ...ALLOWED_AI_CSP_CONNECT_SOURCES].join(' ');

export const MAX_CUSTOM_AI_URL_LENGTH = 2048;

export type CustomEndpointValidationReason =
  | 'EMPTY'
  | 'TOO_LONG'
  | 'INVALID_URL'
  | 'DISALLOWED_PROTOCOL'
  | 'INSECURE_HTTP'
  | 'CREDENTIALS_NOT_ALLOWED'
  | 'FRAGMENT_NOT_ALLOWED'
  | 'QUERY_NOT_ALLOWED';

export interface ValidatedCustomEndpoint {
  readonly ok: true;
  /** Normalized base URL (lowercase scheme/host, no trailing slash, no credentials/query/fragment). */
  readonly normalizedBaseUrl: string;
  /** Exact normalized origin (e.g. `https://api.example.com` or `http://localhost:8080`). */
  readonly origin: string;
  /** Chat Completions endpoint URL (`.../chat/completions`). */
  readonly endpointUrl: string;
  /** True when using `http://localhost` or `http://127.0.0.1`. */
  readonly isLoopback: boolean;
}

export interface InvalidCustomEndpoint {
  readonly ok: false;
  readonly reason: CustomEndpointValidationReason;
  readonly message: string;
}

export type CustomEndpointValidationResult = ValidatedCustomEndpoint | InvalidCustomEndpoint;

/**
 * Validates and normalizes a reader-supplied OpenAI-compatible base URL.
 *
 * Rules:
 * - `https://` is required for remote hosts.
 * - `http://` is allowed ONLY for `localhost` and `127.0.0.1`.
 * - Credentials (`user:pass@`), fragments (`#...`), and query strings (`?...`) are rejected.
 */
export function validateAndNormalizeCustomBaseUrl(rawUrl: unknown): CustomEndpointValidationResult {
  if (typeof rawUrl !== 'string') {
    return {
      ok: false,
      reason: 'EMPTY',
      message: 'Enter a base URL (for example, https://api.example.com/v1).',
    };
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      reason: 'EMPTY',
      message: 'Enter a base URL (for example, https://api.example.com/v1).',
    };
  }
  if (trimmed.length > MAX_CUSTOM_AI_URL_LENGTH) {
    return {
      ok: false,
      reason: 'TOO_LONG',
      message: `Base URL is too long (maximum ${MAX_CUSTOM_AI_URL_LENGTH} characters).`,
    };
  }
  if (trimmed.includes('#')) {
    return {
      ok: false,
      reason: 'FRAGMENT_NOT_ALLOWED',
      message: 'Base URL must not include a # fragment.',
    };
  }
  if (trimmed.includes('?')) {
    return {
      ok: false,
      reason: 'QUERY_NOT_ALLOWED',
      message: 'Base URL must not include a query string (?).',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      reason: 'INVALID_URL',
      message: 'Enter a valid URL starting with https:// (or http://localhost / http://127.0.0.1).',
    };
  }

  if (parsed.username !== '' || parsed.password !== '' || /^[a-z][a-z0-9+.-]*:\/\/[^/]*@/i.test(trimmed)) {
    return {
      ok: false,
      reason: 'CREDENTIALS_NOT_ALLOWED',
      message: 'Base URL must not include credentials (username or password). Save your API key in the key field instead.',
    };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      ok: false,
      reason: 'DISALLOWED_PROTOCOL',
      message: 'Only https:// URLs (or http:// for localhost / 127.0.0.1) are allowed.',
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  const isLoopbackHost = hostname === 'localhost' || hostname === '127.0.0.1';
  if (parsed.protocol === 'http:' && !isLoopbackHost) {
    return {
      ok: false,
      reason: 'INSECURE_HTTP',
      message: 'HTTPS is required for remote endpoints. HTTP is only allowed for localhost or 127.0.0.1.',
    };
  }

  if (!parsed.origin || parsed.origin === 'null') {
    return {
      ok: false,
      reason: 'INVALID_URL',
      message: 'Enter a valid URL with a host name.',
    };
  }

  const origin = parsed.origin;
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const normalizedBaseUrl = `${origin}${cleanPath}`;
  const endpointUrl = cleanPath.toLowerCase().endsWith('/chat/completions')
    ? normalizedBaseUrl
    : `${normalizedBaseUrl}/chat/completions`;

  return {
    ok: true,
    normalizedBaseUrl,
    origin,
    endpointUrl,
    isLoopback: parsed.protocol === 'http:' && isLoopbackHost,
  };
}

/**
 * Returns the saved API key ONLY for the exact normalized origin of `targetUrl`,
 * never reusing a key saved for a different origin.
 */
export function resolveApiKeyForOrigin(
  keysByOrigin: Readonly<Record<string, string>> | null | undefined,
  targetUrl: unknown,
): string | null {
  if (!keysByOrigin || typeof keysByOrigin !== 'object') {
    return null;
  }
  const validated = validateAndNormalizeCustomBaseUrl(targetUrl);
  if (!validated.ok) {
    return null;
  }
  if (!Object.prototype.hasOwnProperty.call(keysByOrigin, validated.origin)) {
    return null;
  }
  const value = keysByOrigin[validated.origin];
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const SELECTABLE_PROVIDER_SET = new Set<string>(SELECTABLE_TEXT_AI_PROVIDER_IDS);
const OPENAI_COMPATIBLE_SET = new Set<string>(OPENAI_COMPATIBLE_PRESET_IDS);

export function isSelectableAiProviderId(value: unknown): value is SelectableAiProviderId {
  return typeof value === 'string' && SELECTABLE_PROVIDER_SET.has(value);
}

export function isOpenAiCompatiblePresetId(value: unknown): value is OpenAiCompatiblePresetId {
  return typeof value === 'string' && OPENAI_COMPATIBLE_SET.has(value);
}

export function isAiProviderId(value: unknown): value is AiProviderId {
  return isSelectableAiProviderId(value) || value === 'fixture';
}

export function normalizeTextAiProvider(value: unknown): SelectableAiProviderId {
  return isSelectableAiProviderId(value) ? value : DEFAULT_TEXT_AI_PROVIDER;
}

export function getTextAiProviderOption(provider: SelectableAiProviderId): TextAiProviderOption {
  return (
    TEXT_AI_PROVIDER_OPTIONS.find((option) => option.id === provider) ??
    TEXT_AI_PROVIDER_OPTIONS[0]!
  );
}

export function getTextAiProviderDisplayName(provider: AiProviderId): string {
  if (provider === 'fixture') {
    return 'Recorded Fixture AI';
  }
  return getTextAiProviderOption(provider).shortLabel;
}

export function providerRequiresApiKey(provider: SelectableAiProviderId): boolean {
  return getTextAiProviderOption(provider).requiresApiKey;
}

export function normalizeTextAiModel(provider: SelectableAiProviderId, value: unknown): string {
  const option = getTextAiProviderOption(provider);
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length > 0 && trimmed.length <= MAX_TEXT_AI_MODEL_LENGTH) {
      return trimmed;
    }
  }
  return option.defaultModel;
}

export function isLocalAiHost(value: unknown): value is LocalAiHost {
  return value === 'localhost' || value === '127.0.0.1';
}

export function normalizeLocalAiHost(value: unknown): LocalAiHost {
  return value === '127.0.0.1' ? '127.0.0.1' : DEFAULT_LOCAL_AI_HOST;
}

export function isValidLocalAiPort(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_LOCAL_AI_PORT &&
    value <= MAX_LOCAL_AI_PORT
  );
}

export function normalizeLocalAiPort(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const rounded = Math.floor(value);
    if (rounded >= MIN_LOCAL_AI_PORT && rounded <= MAX_LOCAL_AI_PORT) {
      return rounded;
    }
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d{1,5}$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      if (parsed >= MIN_LOCAL_AI_PORT && parsed <= MAX_LOCAL_AI_PORT) {
        return parsed;
      }
    }
  }
  return DEFAULT_LOCAL_AI_PORT;
}

export function buildLocalOrigin(host?: unknown, port?: unknown): string {
  return `http://${normalizeLocalAiHost(host)}:${normalizeLocalAiPort(port)}`;
}

export function buildLocalChatCompletionsUrl(host?: unknown, port?: unknown): string {
  return `${buildLocalOrigin(host, port)}/v1/chat/completions`;
}

export function buildLocalModelsUrl(host?: unknown, port?: unknown): string {
  return `${buildLocalOrigin(host, port)}/v1/models`;
}

/**
 * Derives the `<base>/models` URL for any cloud or local text AI provider.
 * For `'custom'`, validates `customBaseUrl` and returns `null` if invalid.
 */
export function getTextAiModelsUrl(
  provider: SelectableAiProviderId,
  options?: {
    readonly localHost?: unknown;
    readonly localPort?: unknown;
    readonly customBaseUrl?: unknown;
  },
): string | null {
  if (provider === 'anthropic') {
    return ANTHROPIC_MODELS_URL;
  }
  if (provider === 'google') {
    return GOOGLE_GEMINI_API_BASE;
  }
  if (provider === 'local') {
    return buildLocalModelsUrl(options?.localHost, options?.localPort);
  }
  if (provider === 'custom') {
    const validated = validateAndNormalizeCustomBaseUrl(options?.customBaseUrl);
    if (!validated.ok) {
      return null;
    }
    const base = validated.normalizedBaseUrl.replace(/\/chat\/completions$/i, '');
    return `${base}/models`;
  }
  const option = getTextAiProviderOption(provider);
  const base = option.endpoint.replace(/\/chat\/completions$/i, '').replace(/\/messages$/i, '');
  return `${base}/models`;
}

export function getTextAiHostLabel(
  provider: SelectableAiProviderId,
  localConfig?: {
    readonly host?: unknown;
    readonly port?: unknown;
    readonly customBaseUrl?: unknown;
  },
): string {
  if (provider === 'local') {
    return `your local server (${buildLocalOrigin(localConfig?.host, localConfig?.port)})`;
  }
  if (provider === 'custom') {
    const validated = validateAndNormalizeCustomBaseUrl(localConfig?.customBaseUrl);
    if (validated.ok) {
      return `your custom endpoint (${validated.origin})`;
    }
    return 'your custom endpoint';
  }
  return getTextAiProviderOption(provider).hostLabel;
}
