import { isAiProviderId, isSelectableAiProviderId } from './text-provider-catalog.ts';
import type {
  AiCharacterSuggestion,
  AiProvider,
  AiProviderId,
  AiProviderRequestOptions,
  AiSpeakerSuggestion,
  AiStoryAnalysisRequest,
  AiStoryAnalysisResponse,
  AiSuggestionConfidence,
} from './types.ts';

export interface ValidateAiStoryAnalysisResponseOptions {
  readonly expectedProvider?: AiProviderId | null;
  readonly expectedModel?: string | null;
  readonly requireSelectableProvider?: boolean;
}

export interface RecordedAiFixture {
  readonly id: string;
  readonly description?: string;
  readonly requestKey: string;
  readonly response: AiStoryAnalysisResponse;
}

export interface FixtureAiProviderOptions extends ValidateAiStoryAnalysisResponseOptions {
  readonly displayName?: string;
}

function fnv1a32(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Computes a deterministic, synchronous request key from the canonicalized
 * no-spoiler prefix and rule-based characters/attributions.
 *
 * Changing `chapterTextUpToPosition`, characters, or attributions changes the key.
 */
export function computeAiRequestKey(request: AiStoryAnalysisRequest): string {
  const canonical = JSON.stringify({
    chapterTextUpToPosition: request.chapterTextUpToPosition,
    quotations: (request.quotations ?? []).map((q) => ({
      id: q.id,
      text: q.text,
      spans: q.spans.map((s) => [s.start, s.end]),
    })),
    ruleBasedCharacters: request.ruleBasedCharacters.map((c) => ({
      id: c.id,
      mainName: c.mainName,
      aliases: [...c.aliases],
    })),
    ruleBasedAttributions: request.ruleBasedAttributions.map((a) => ({
      quoteId: a.quoteId,
      speaker: a.speaker,
      characterId: a.characterId,
      ...(a.confidence !== undefined ? { confidence: a.confidence } : {}),
      ...(a.addressee !== undefined ? { addressee: a.addressee } : {}),
      ...(a.addresseeCharacterId !== undefined ? { addresseeCharacterId: a.addresseeCharacterId } : {}),
      ...(a.addresseeConfidence !== undefined ? { addresseeConfidence: a.addresseeConfidence } : {}),
    })),
  });

  const hi = fnv1a32(canonical, 0x811c9dc5).toString(16).padStart(8, '0');
  const lo = fnv1a32(canonical, 0x9e3779b9).toString(16).padStart(8, '0');
  return `req-${hi}${lo}`;
}

function isConfidence(value: unknown): value is AiSuggestionConfidence {
  return value === 'high' || value === 'medium' || value === 'low';
}

function validateSpeakerSuggestion(value: unknown, index: number): AiSpeakerSuggestion {
  if (!value || typeof value !== 'object') {
    throw new Error(`Invalid AI speaker suggestion at index ${index}: expected an object.`);
  }
  const record = value as Record<string, unknown>;
  if (typeof record.quoteId !== 'string' || record.quoteId.trim().length === 0) {
    throw new Error(`Invalid AI speaker suggestion at index ${index}: quoteId must be a non-empty string.`);
  }
  if (record.speaker !== null && typeof record.speaker !== 'string') {
    throw new Error(`Invalid AI speaker suggestion at index ${index}: speaker must be a string or null.`);
  }
  if (record.characterId !== null && typeof record.characterId !== 'string') {
    throw new Error(`Invalid AI speaker suggestion at index ${index}: characterId must be a string or null.`);
  }
  if (record.confidence !== undefined && record.confidence !== null && !isConfidence(record.confidence)) {
    throw new Error(`Invalid AI speaker suggestion at index ${index}: confidence must be high, medium, or low.`);
  }
  if (
    record.addressee !== undefined &&
    record.addressee !== null &&
    typeof record.addressee !== 'string'
  ) {
    throw new Error(`Invalid AI speaker suggestion at index ${index}: addressee must be a string or null.`);
  }
  if (
    record.addresseeCharacterId !== undefined &&
    record.addresseeCharacterId !== null &&
    typeof record.addresseeCharacterId !== 'string'
  ) {
    throw new Error(
      `Invalid AI speaker suggestion at index ${index}: addresseeCharacterId must be a string or null.`,
    );
  }
  if (
    record.addresseeConfidence !== undefined &&
    record.addresseeConfidence !== null &&
    !isConfidence(record.addresseeConfidence)
  ) {
    throw new Error(
      `Invalid AI speaker suggestion at index ${index}: addresseeConfidence must be high, medium, or low.`,
    );
  }
  if (record.rationale !== undefined && record.rationale !== null && typeof record.rationale !== 'string') {
    throw new Error(`Invalid AI speaker suggestion at index ${index}: rationale must be a string.`);
  }

  return {
    quoteId: record.quoteId,
    speaker: record.speaker,
    characterId: record.characterId,
    ...(record.confidence !== undefined && record.confidence !== null ? { confidence: record.confidence } : {}),
    ...(record.addressee !== undefined ? { addressee: record.addressee } : {}),
    ...(record.addresseeCharacterId !== undefined
      ? { addresseeCharacterId: record.addresseeCharacterId }
      : {}),
    ...(record.addresseeConfidence !== undefined && record.addresseeConfidence !== null
      ? { addresseeConfidence: record.addresseeConfidence }
      : {}),
    ...(record.rationale !== undefined && record.rationale !== null ? { rationale: record.rationale } : {}),
  };
}

function validateCharacterSuggestion(value: unknown, index: number): AiCharacterSuggestion {
  if (!value || typeof value !== 'object') {
    throw new Error(`Invalid AI character suggestion at index ${index}: expected an object.`);
  }
  const record = value as Record<string, unknown>;
  if (typeof record.characterId !== 'string' || record.characterId.trim().length === 0) {
    throw new Error(`Invalid AI character suggestion at index ${index}: characterId must be a non-empty string.`);
  }
  if (typeof record.mainName !== 'string' || record.mainName.trim().length === 0) {
    throw new Error(`Invalid AI character suggestion at index ${index}: mainName must be a non-empty string.`);
  }
  if (
    record.aliases !== undefined &&
    record.aliases !== null &&
    (!Array.isArray(record.aliases) || !record.aliases.every((alias) => typeof alias === 'string'))
  ) {
    throw new Error(`Invalid AI character suggestion at index ${index}: aliases must be an array of strings.`);
  }
  if (
    record.descriptionSoFar !== undefined &&
    record.descriptionSoFar !== null &&
    typeof record.descriptionSoFar !== 'string'
  ) {
    throw new Error(`Invalid AI character suggestion at index ${index}: descriptionSoFar must be a string.`);
  }
  if (
    record.mergeWithCharacterId !== undefined &&
    record.mergeWithCharacterId !== null &&
    typeof record.mergeWithCharacterId !== 'string'
  ) {
    throw new Error(
      `Invalid AI character suggestion at index ${index}: mergeWithCharacterId must be a string or null.`,
    );
  }
  if (
    record.splitFromCharacterId !== undefined &&
    record.splitFromCharacterId !== null &&
    typeof record.splitFromCharacterId !== 'string'
  ) {
    throw new Error(
      `Invalid AI character suggestion at index ${index}: splitFromCharacterId must be a string or null.`,
    );
  }

  return {
    characterId: record.characterId,
    mainName: record.mainName,
    ...(record.aliases !== undefined && record.aliases !== null ? { aliases: [...record.aliases] } : {}),
    ...(record.descriptionSoFar !== undefined && record.descriptionSoFar !== null
      ? { descriptionSoFar: record.descriptionSoFar }
      : {}),
    ...(record.mergeWithCharacterId !== undefined ? { mergeWithCharacterId: record.mergeWithCharacterId } : {}),
    ...(record.splitFromCharacterId !== undefined ? { splitFromCharacterId: record.splitFromCharacterId } : {}),
  };
}

/**
 * Validates and clones an AI story analysis response so malformed fixtures or
 * future provider payloads fail loudly with clear errors.
 */
export function validateAiStoryAnalysisResponse(
  value: unknown,
  options: ValidateAiStoryAnalysisResponseOptions = {},
): AiStoryAnalysisResponse {
  if (!value || typeof value !== 'object') {
    throw new Error('Invalid AI story analysis response: expected an object.');
  }
  const record = value as Record<string, unknown>;
  if (!isAiProviderId(record.provider)) {
    throw new Error('Invalid AI story analysis response: unsupported provider.');
  }
  if (options.requireSelectableProvider && !isSelectableAiProviderId(record.provider)) {
    throw new Error(
      `Invalid AI story analysis response: provider "${record.provider}" is not a selectable AI provider.`,
    );
  }
  if (
    typeof options.expectedProvider === 'string' &&
    options.expectedProvider.length > 0 &&
    record.provider !== options.expectedProvider
  ) {
    throw new Error(
      `Invalid AI story analysis response: provider mismatch (got "${record.provider}", expected "${options.expectedProvider}").`,
    );
  }
  if (typeof record.model !== 'string' || record.model.trim().length === 0) {
    throw new Error('Invalid AI story analysis response: model must be a non-empty string.');
  }
  if (
    typeof options.expectedModel === 'string' &&
    options.expectedModel.trim().length > 0 &&
    record.model !== options.expectedModel
  ) {
    throw new Error(
      `Invalid AI story analysis response: model mismatch (got "${record.model}", expected "${options.expectedModel}").`,
    );
  }
  if (record.source !== 'ai') {
    throw new Error('Invalid AI story analysis response: source must be "ai".');
  }
  if (!Array.isArray(record.speakerSuggestions)) {
    throw new Error('Invalid AI story analysis response: speakerSuggestions must be an array.');
  }
  if (!Array.isArray(record.characterSuggestions)) {
    throw new Error('Invalid AI story analysis response: characterSuggestions must be an array.');
  }

  return {
    provider: record.provider,
    model: record.model,
    source: 'ai',
    speakerSuggestions: record.speakerSuggestions.map((item, idx) => validateSpeakerSuggestion(item, idx)),
    characterSuggestions: record.characterSuggestions.map((item, idx) => validateCharacterSuggestion(item, idx)),
  };
}

function createAbortError(): Error {
  const err = new Error('AI suggestion request was aborted.');
  err.name = 'AbortError';
  return err;
}

/**
 * Creates a deterministic, offline AI provider backed by recorded fixtures.
 * Never performs any network request.
 */
export function createFixtureAiProvider(
  fixtures: readonly RecordedAiFixture[],
  options: FixtureAiProviderOptions = {},
): AiProvider {
  const byRequestKey = new Map<string, AiStoryAnalysisResponse>();

  const validationOptions: ValidateAiStoryAnalysisResponseOptions = {
    ...(options.expectedProvider !== undefined ? { expectedProvider: options.expectedProvider } : {}),
    ...(options.expectedModel !== undefined ? { expectedModel: options.expectedModel } : {}),
    ...(options.requireSelectableProvider !== undefined
      ? { requireSelectableProvider: options.requireSelectableProvider }
      : {}),
  };

  for (const fixture of fixtures) {
    if (!fixture || typeof fixture.requestKey !== 'string' || fixture.requestKey.trim().length === 0) {
      throw new Error('Recorded AI fixture must have a non-empty requestKey.');
    }
    if (byRequestKey.has(fixture.requestKey)) {
      throw new Error(`Duplicate recorded AI fixture for requestKey "${fixture.requestKey}".`);
    }
    byRequestKey.set(
      fixture.requestKey,
      validateAiStoryAnalysisResponse(fixture.response, validationOptions),
    );
  }

  return {
    id: 'fixture',
    displayName: options.displayName ?? 'Recorded Fixture AI',
    async suggestStoryAnalysis(
      request: AiStoryAnalysisRequest,
      requestOptions?: AiProviderRequestOptions,
    ): Promise<AiStoryAnalysisResponse> {
      if (requestOptions?.signal?.aborted) {
        throw createAbortError();
      }
      const key = computeAiRequestKey(request);
      const matched = byRequestKey.get(key);
      if (!matched) {
        throw new Error(`No recorded AI fixture found for request key "${key}".`);
      }
      return validateAiStoryAnalysisResponse(matched, validationOptions);
    },
  };
}
