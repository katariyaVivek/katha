export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-6';

export interface AnthropicModelOption {
  readonly id: string;
  readonly label: string;
  readonly supportsEffort: boolean;
}

export const ANTHROPIC_MODEL_OPTIONS: readonly AnthropicModelOption[] = [
  { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6 (Default)', supportsEffort: true },
  { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5 (Faster, lower cost)', supportsEffort: false },
  { id: 'claude-opus-4-6', label: 'Claude Opus 4.6 (Highest capability)', supportsEffort: true },
];

const EFFORT_CAPABLE_MODEL_PATTERNS: readonly RegExp[] = [
  /^claude-opus-4-6(?:$|[-@])/,
  /^claude-[a-z]+-5(?:[-.]\d+)*(?:$|[-@])/,
  /^claude-5(?:[-.]\d+)*(?:$|[-@])/,
];

export function supportsAnthropicEffort(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  if (normalized.length === 0) {
    return false;
  }
  const knownOption = ANTHROPIC_MODEL_OPTIONS.find((option) => option.id === normalized);
  if (knownOption) {
    return knownOption.supportsEffort;
  }
  return EFFORT_CAPABLE_MODEL_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isAnthropicModelId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    ANTHROPIC_MODEL_OPTIONS.some((option) => option.id === value)
  );
}

export function normalizeAnthropicModel(value: unknown): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (isAnthropicModelId(trimmed)) {
      return trimmed;
    }
  }
  return DEFAULT_ANTHROPIC_MODEL;
}
