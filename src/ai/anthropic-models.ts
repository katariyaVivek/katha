export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-6';

export interface AnthropicModelOption {
  readonly id: string;
  readonly label: string;
}

export const ANTHROPIC_MODEL_OPTIONS: readonly AnthropicModelOption[] = [
  { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6 (Default)' },
  { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5 (Faster, lower cost)' },
  { id: 'claude-opus-4-6', label: 'Claude Opus 4.6 (Highest capability)' },
];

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
