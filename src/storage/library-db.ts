/**
 * Browser-only IndexedDB library storage for Katha.
 *
 * Persists book metadata and raw EPUB bytes locally in the reader's browser
 * across reloads and restarts with zero server dependency.
 */

import {
  MAX_SCENE_ILLUSTRATION_BYTES,
  isImageProviderId,
  isSceneIllustrationMimeType,
  matchesIllustrationMagicBytes,
  normalizeImageProvider,
  normalizeSelectableImageModel,
  type ImageProviderId,
  type SceneIllustrationMimeType,
  type SelectableImageProviderId,
} from '../ai/image-types';
import type {
  AiBookCorrections,
  AiDescriptionCorrection,
  AiRelationCorrection,
} from '../ai/story-refinement';
import {
  MAX_TEXT_AI_MODEL_LENGTH,
  SELECTABLE_TEXT_AI_PROVIDER_IDS,
  normalizeLocalAiHost,
  normalizeLocalAiPort,
  normalizeTextAiProvider,
  providerRequiresApiKey,
  resolveApiKeyForOrigin,
  validateAndNormalizeCustomBaseUrl,
  type LocalAiHost,
} from '../ai/text-provider-catalog';
import type {
  AiCharacterSuggestion,
  AiProviderId as StoryAiProviderId,
  AiSpeakerSuggestion,
  AiStoryAnalysisResponse,
  AiSuggestionConfidence,
  SelectableAiProviderId,
} from '../ai/types';
import type {
  StoryTimeline,
  TimelineChapter,
  TimelineCharacterAppearance,
  TimelineEvent,
  TimelineSpeaker,
} from '../analysis/timeline';
import type { WhosWhoCharacter, WhosWhoCharacterRelation } from '../analysis/whos-who';
import type { TextDirection } from '../renderer/contract';

export interface StoredBookMetadata {
  readonly id: string;
  readonly title: string;
  readonly titleDir?: TextDirection;
  readonly authors: readonly string[];
  readonly authorDirs?: readonly (TextDirection | undefined)[];
  readonly language?: string;
  readonly byteSize: number;
  readonly fileName: string;
  readonly contentHash?: string;
  readonly addedAt: number;
  readonly lastOpenedAt: number;
}

export interface LibraryStorageLimits {
  readonly maxTotalBytes: number;
  readonly maxBookCount: number;
  readonly maxBookmarksPerBook: number;
  readonly maxTotalBookmarks: number;
  readonly maxHighlightsPerBook: number;
  readonly maxTotalHighlights: number;
  readonly maxAnalysisCacheEntriesPerBook: number;
  readonly maxAnalysisCacheEntries: number;
  readonly maxAnalysisCacheEntryBytes: number;
  readonly maxAnalysisCacheBytes: number;
  readonly maxAiCorrectionsBytesPerBook: number;
  readonly maxTotalAiCorrectionsBytes: number;
  readonly maxIllustrationsPerBook: number;
  readonly maxTotalIllustrations: number;
  readonly maxIllustrationBytes: number;
  readonly maxTotalIllustrationBytes: number;
}

export const ANALYSIS_CACHE_VERSION = 7;
export const MAX_ANALYSIS_CACHE_ENTRIES_PER_BOOK = 24;

/** Maximum allowed length (in UTF-16 code units) for persisted record and book identifiers. */
export const MAX_STORAGE_ID_LENGTH = 128;

export const ANALYSIS_CACHE_LIMITS = {
  maxIdLength: MAX_STORAGE_ID_LENGTH,
  maxCharactersPerEntry: 200,
  maxAliasesPerCharacter: 16,
  maxMainNameLength: 128,
  maxAliasLength: 128,
  maxDescriptionLength: 512,
  maxSectionTitleLength: 256,
  maxEntryBytes: 64 * 1024, // 64 KiB
  maxEntriesPerBook: MAX_ANALYSIS_CACHE_ENTRIES_PER_BOOK,
  maxTotalEntries: 200,
  maxTotalBytes: 4 * 1024 * 1024, // 4 MiB
} as const;

export const AI_CHAPTER_CACHE_LIMITS = {
  maxIdLength: MAX_STORAGE_ID_LENGTH,
  maxConfigTagLength: 256,
  maxRequestKeyLength: 128,
  maxModelLength: 128,
  maxSpeakerSuggestions: 200,
  maxCharacterSuggestions: 200,
  maxAliasesPerCharacter: ANALYSIS_CACHE_LIMITS.maxAliasesPerCharacter,
  maxQuoteIdLength: MAX_STORAGE_ID_LENGTH,
  maxNameLength: ANALYSIS_CACHE_LIMITS.maxMainNameLength,
  maxRationaleLength: 256,
  maxDescriptionLength: ANALYSIS_CACHE_LIMITS.maxDescriptionLength,
  maxEntryBytes: ANALYSIS_CACHE_LIMITS.maxEntryBytes, // 64 KiB
} as const;

export const AI_CORRECTIONS_LIMITS = {
  maxIdLength: MAX_STORAGE_ID_LENGTH,
  maxRelationKeyLength: MAX_STORAGE_ID_LENGTH * 2 + 1,
  maxDescriptionsPerBook: 200,
  maxRemovedCharactersPerBook: 200,
  maxRenamedCharactersPerBook: 200,
  maxUndoneMergesPerBook: 200,
  maxRelationsPerBook: 400,
  maxDescriptionLength: ANALYSIS_CACHE_LIMITS.maxDescriptionLength,
  maxCharacterNameLength: ANALYSIS_CACHE_LIMITS.maxMainNameLength,
  maxRelationLabelLength: 128,
  maxBytesPerBook: 64 * 1024, // 64 KiB
  maxTotalBytes: 1024 * 1024, // 1 MiB
} as const;

export const DEFAULT_LIBRARY_STORAGE_LIMITS: LibraryStorageLimits = {
  maxTotalBytes: 500 * 1024 * 1024, // 500 MiB
  maxBookCount: 200,
  maxBookmarksPerBook: 500,
  maxTotalBookmarks: 5_000,
  maxHighlightsPerBook: 1_000,
  maxTotalHighlights: 10_000,
  maxAnalysisCacheEntriesPerBook: ANALYSIS_CACHE_LIMITS.maxEntriesPerBook,
  maxAnalysisCacheEntries: ANALYSIS_CACHE_LIMITS.maxTotalEntries,
  maxAnalysisCacheEntryBytes: ANALYSIS_CACHE_LIMITS.maxEntryBytes,
  maxAnalysisCacheBytes: ANALYSIS_CACHE_LIMITS.maxTotalBytes,
  maxAiCorrectionsBytesPerBook: AI_CORRECTIONS_LIMITS.maxBytesPerBook,
  maxTotalAiCorrectionsBytes: AI_CORRECTIONS_LIMITS.maxTotalBytes,
  maxIllustrationsPerBook: 50,
  maxTotalIllustrations: 500,
  maxIllustrationBytes: MAX_SCENE_ILLUSTRATION_BYTES, // 10 MiB
  maxTotalIllustrationBytes: 100 * 1024 * 1024, // 100 MiB
};

export const LIBRARY_METADATA_LIMITS = {
  maxTitleLength: 256,
  maxAuthorLength: 128,
  maxAuthors: 10,
  maxLanguageLength: 32,
  maxFileNameLength: 255,
} as const;

export const BOOKMARK_LIMITS = {
  maxIdLength: MAX_STORAGE_ID_LENGTH,
  maxSectionTitleLength: 256,
  maxSnippetLength: 240,
} as const;

export const HIGHLIGHT_LIMITS = {
  maxIdLength: MAX_STORAGE_ID_LENGTH,
  maxSectionTitleLength: 256,
  maxTextLength: 1000,
  maxNoteLength: 4000,
} as const;

export const ILLUSTRATION_LIMITS = {
  maxIdLength: MAX_STORAGE_ID_LENGTH,
  maxSectionTitleLength: 256,
  maxAltTextLength: 2000,
  maxPassageLength: 2000,
  maxPromptLength: 2000,
  maxModelLength: 128,
} as const;

export const AI_SETTINGS_LIMITS = {
  maxApiKeyLength: 512,
  maxModelLength: MAX_TEXT_AI_MODEL_LENGTH,
  maxCustomApiKeys: 32,
  maxCustomAcknowledgedOrigins: 32,
} as const;

/** Maximum allowed length (in UTF-16 code units) for persisted reading-position CFI strings. */
export const MAX_CFI_LENGTH = 2048;

/**
 * Returns `cfi` when it is a non-empty string within `MAX_CFI_LENGTH`, or
 * `undefined` otherwise so oversized CFIs are omitted instead of truncated into
 * invalid CFIs.
 */
export function normalizeReadingPositionCfi(cfi: unknown): string | undefined {
  if (typeof cfi !== 'string' || cfi.length === 0 || cfi.length > MAX_CFI_LENGTH) {
    return undefined;
  }
  return cfi;
}

export interface SaveBookInput {
  readonly id?: string;
  readonly title: string;
  readonly titleDir?: TextDirection;
  readonly authors: readonly string[];
  readonly authorDirs?: readonly (TextDirection | undefined)[];
  readonly language?: string;
  readonly fileName: string;
  readonly data: ArrayBuffer | Uint8Array;
}

export interface StoredBookRecord {
  readonly metadata: StoredBookMetadata;
  readonly data: ArrayBuffer;
}

export interface StoredReadingPosition {
  readonly bookId: string;
  readonly sectionIndex: number;
  readonly characterOffset: number;
  readonly cfi?: string;
  readonly updatedAt: number;
}

export interface StoredBookmark {
  readonly id: string;
  readonly bookId: string;
  readonly cfi: string;
  readonly sectionIndex: number;
  readonly characterOffset: number;
  readonly sectionTitle: string;
  readonly snippet: string;
  readonly createdAt: number;
}

export interface SaveBookmarkInput {
  readonly id?: string;
  readonly bookId: string;
  readonly cfi: string;
  readonly sectionIndex: number;
  readonly characterOffset: number;
  readonly sectionTitle: string;
  readonly snippet: string;
  readonly createdAt?: number;
}

export interface StoredHighlight {
  readonly id: string;
  readonly bookId: string;
  readonly cfi: string;
  readonly sectionIndex: number;
  readonly characterOffset: number;
  readonly sectionTitle: string;
  readonly text: string;
  readonly note: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface SaveHighlightInput {
  readonly id?: string;
  readonly bookId: string;
  readonly cfi: string;
  readonly sectionIndex: number;
  readonly characterOffset: number;
  readonly sectionTitle: string;
  readonly text: string;
  readonly note?: string;
  readonly createdAt?: number;
  readonly updatedAt?: number;
}

export interface StoredStoryAnalysisEntry {
  readonly key: string;
  readonly bookId: string;
  readonly sectionIndex: number;
  readonly characterOffset: number;
  readonly textLength: number;
  readonly analysisVersion: number;
  readonly characters: readonly WhosWhoCharacter[];
  readonly timeline?: StoryTimeline;
  readonly updatedAt: number;
}

export interface SaveStoryAnalysisInput {
  readonly bookId: string;
  readonly sectionIndex: number;
  readonly characterOffset: number;
  readonly textLength: number;
  readonly analysisVersion?: number;
  readonly characters: readonly WhosWhoCharacter[];
  readonly timeline?: StoryTimeline;
  readonly updatedAt?: number;
}

export function buildStoryAnalysisCacheKey(
  bookId: string,
  sectionIndex: number,
  characterOffset: number,
): string {
  return `${bookId}:${sectionIndex}:${characterOffset}`;
}

export interface StoredAiChapterCacheEntry {
  readonly key: string;
  readonly recordKind: 'ai-chapter';
  readonly bookId: string;
  readonly sectionIndex: number;
  readonly configTag?: string;
  readonly requestKey: string;
  readonly response: AiStoryAnalysisResponse;
  readonly updatedAt: number;
}

export interface SaveAiChapterCacheInput {
  readonly bookId: string;
  readonly sectionIndex: number;
  readonly configTag?: string;
  readonly requestKey: string;
  readonly response: AiStoryAnalysisResponse;
  readonly updatedAt?: number;
}

export interface StoredAiBookCorrections extends AiBookCorrections {
  readonly key: string;
  readonly recordKind: 'ai-corrections';
  readonly bookId: string;
  readonly updatedAt: number;
}

export interface SaveAiBookCorrectionsInput extends AiBookCorrections {
  readonly bookId: string;
  readonly updatedAt?: number;
}

export function buildAiChapterCacheKey(
  bookId: string,
  sectionIndex: number,
  configTag?: string,
): string {
  const normalizedConfigTag =
    typeof configTag === 'string'
      ? clampMetadataString(configTag, AI_CHAPTER_CACHE_LIMITS.maxConfigTagLength)
      : '';
  return normalizedConfigTag.length > 0
    ? `ai-chapter:${bookId}:${sectionIndex}:${normalizedConfigTag}`
    : `ai-chapter:${bookId}:${sectionIndex}`;
}

export function buildAiCorrectionsKey(bookId: string): string {
  return `ai-corrections:${bookId}`;
}

export interface ActiveSessionState {
  readonly key: 'active';
  readonly activeBookId: string | null;
  readonly updatedAt: number;
}

export type AiProviderId = SelectableAiProviderId;

export interface StoredAiSettings {
  readonly key: 'ai';
  readonly enabled: boolean;
  readonly provider: SelectableAiProviderId;
  /** Resolved API key for the active `provider` (and active custom origin when `provider === 'custom'`), or `null`. */
  readonly apiKey: string | null;
  /** Saved API keys isolated by fixed text AI provider ID (excludes `'custom'`, which is keyed per origin). */
  readonly apiKeys?: Partial<Record<SelectableAiProviderId, string>>;
  readonly model?: string;
  /** Saved free-text model IDs isolated by text AI provider ID. */
  readonly models?: Partial<Record<SelectableAiProviderId, string>>;
  /** Loopback host for the `'local'` provider (`'localhost'` or `'127.0.0.1'`). */
  readonly localHost?: LocalAiHost;
  /** Loopback port for the `'local'` provider (1–65535). */
  readonly localPort?: number;
  /** Validated & normalized base URL for the `'custom'` OpenAI-compatible provider. */
  readonly customBaseUrl?: string;
  /** Saved API keys for `'custom'` endpoints, strictly keyed by exact normalized origin. */
  readonly customApiKeys?: Readonly<Record<string, string>>;
  /** Normalized custom origins for which the reader acknowledged the first-request disclosure notice. */
  readonly customAcknowledgedOrigins?: readonly string[];
  readonly updatedAt: number;
}

export interface SaveAiSettingsInput {
  readonly enabled: boolean;
  readonly provider?: SelectableAiProviderId;
  readonly apiKey?: string | null;
  readonly apiKeys?: Partial<Record<SelectableAiProviderId, string | null>>;
  readonly model?: string;
  readonly models?: Partial<Record<SelectableAiProviderId, string | null>>;
  readonly localHost?: LocalAiHost;
  readonly localPort?: number;
  readonly customBaseUrl?: string | null;
  readonly customApiKeys?: Readonly<Record<string, string | null>>;
  readonly customAcknowledgedOrigins?: readonly string[];
  readonly updatedAt?: number;
}

export interface StoredIllustrationSettings {
  readonly key: 'illustrations';
  readonly enabled: boolean;
  readonly provider: SelectableImageProviderId;
  readonly model: string;
  /** Resolved API key for the active `provider`, or `null` if that provider has no saved key. */
  readonly apiKey: string | null;
  /** Saved API keys isolated by image provider ID. */
  readonly apiKeys: Partial<Record<SelectableImageProviderId, string>>;
  readonly updatedAt: number;
}

export interface SaveIllustrationSettingsInput {
  readonly enabled: boolean;
  readonly provider?: SelectableImageProviderId;
  readonly model?: string;
  readonly apiKey?: string | null;
  readonly apiKeys?: Partial<Record<SelectableImageProviderId, string | null>>;
  readonly updatedAt?: number;
}

export interface StoredSceneIllustration {
  readonly id: string;
  readonly bookId: string;
  readonly sectionIndex: number;
  readonly sectionTitle: string;
  readonly characterOffset: number;
  readonly cfi?: string;
  readonly altText: string;
  readonly passage: string;
  readonly promptUsed: string;
  readonly provider: ImageProviderId;
  readonly model: string;
  readonly source: 'ai';
  readonly mimeType: SceneIllustrationMimeType;
  readonly imageData: ArrayBuffer;
  readonly createdAt: number;
}

export interface SaveSceneIllustrationInput {
  readonly id?: string;
  readonly bookId: string;
  readonly sectionIndex: number;
  readonly sectionTitle: string;
  readonly characterOffset: number;
  readonly cfi?: string;
  readonly altText: string;
  readonly passage: string;
  readonly promptUsed: string;
  readonly provider: ImageProviderId;
  readonly model: string;
  readonly source?: 'ai';
  readonly mimeType: SceneIllustrationMimeType;
  readonly imageData: ArrayBuffer | Uint8Array;
  readonly createdAt?: number;
}

/**
 * Masks an API key for safe display in the UI.
 * Never returns the full plaintext key; reveals at most the last 4 characters for keys > 8 characters.
 */
export function maskApiKey(apiKey: string | null | undefined): string {
  if (typeof apiKey !== 'string') {
    return '';
  }
  const trimmed = apiKey.trim();
  if (trimmed.length === 0) {
    return '';
  }
  if (trimmed.length <= 8) {
    return '••••••••';
  }
  return `••••••••${trimmed.slice(-4)}`;
}

function normalizeAiProvider(provider: unknown): SelectableAiProviderId {
  return normalizeTextAiProvider(provider);
}

function normalizeAiApiKey(apiKey: unknown): string | null {
  if (typeof apiKey !== 'string') {
    return null;
  }
  const trimmed = apiKey.trim();
  if (trimmed.length === 0 || trimmed.length > AI_SETTINGS_LIMITS.maxApiKeyLength) {
    return null;
  }
  return trimmed;
}

function normalizeTextAiApiKeys(raw: unknown): Partial<Record<SelectableAiProviderId, string>> {
  const result: Partial<Record<SelectableAiProviderId, string>> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return result;
  }
  const source = raw as Record<string, unknown>;
  for (const providerId of SELECTABLE_TEXT_AI_PROVIDER_IDS) {
    // Custom endpoint keys are strictly stored per origin in `customApiKeys`, never in `apiKeys.custom`.
    if (providerId === 'custom') {
      continue;
    }
    const normalized = normalizeAiApiKey(source[providerId]);
    if (normalized !== null) {
      result[providerId] = normalized;
    }
  }
  return result;
}

function normalizeCustomBaseUrl(raw: unknown): string | undefined {
  const validated = validateAndNormalizeCustomBaseUrl(raw);
  return validated.ok ? validated.normalizedBaseUrl : undefined;
}

function normalizeCustomApiKeys(raw: unknown): Record<string, string> {
  const result: Record<string, string> = Object.create(null) as Record<string, string>;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  let count = 0;
  for (const [originKey, rawValue] of Object.entries(raw as Record<string, unknown>)) {
    const validated = validateAndNormalizeCustomBaseUrl(originKey);
    if (!validated.ok || validated.origin !== originKey) {
      continue;
    }
    const normalizedKey = normalizeAiApiKey(rawValue);
    if (normalizedKey !== null) {
      if (!Object.prototype.hasOwnProperty.call(result, validated.origin)) {
        if (count >= AI_SETTINGS_LIMITS.maxCustomApiKeys) {
          break;
        }
        count += 1;
      }
      result[validated.origin] = normalizedKey;
    }
  }
  return { ...result };
}

function normalizeCustomAcknowledgedOrigins(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (result.length >= AI_SETTINGS_LIMITS.maxCustomAcknowledgedOrigins) {
      break;
    }
    if (typeof item !== 'string') {
      continue;
    }
    const validated = validateAndNormalizeCustomBaseUrl(item);
    if (!validated.ok || validated.origin !== item || seen.has(validated.origin)) {
      continue;
    }
    seen.add(validated.origin);
    result.push(validated.origin);
  }
  return result;
}

function extractStoredTextAiApiKeys(
  record: Record<string, unknown>,
  provider: SelectableAiProviderId,
): Partial<Record<SelectableAiProviderId, string>> {
  if (record.apiKeys && typeof record.apiKeys === 'object' && !Array.isArray(record.apiKeys)) {
    return normalizeTextAiApiKeys(record.apiKeys);
  }
  if (provider === 'custom') {
    return {};
  }
  // Legacy single-key migration: assign legacy apiKey strictly to the record's stored provider.
  const legacyKey = normalizeAiApiKey(record.apiKey);
  return legacyKey !== null ? { [provider]: legacyKey } : {};
}

function normalizeTextAiModels(raw: unknown): Partial<Record<SelectableAiProviderId, string>> {
  const result: Partial<Record<SelectableAiProviderId, string>> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return result;
  }
  const source = raw as Record<string, unknown>;
  for (const providerId of SELECTABLE_TEXT_AI_PROVIDER_IDS) {
    const normalized = normalizeAiModel(source[providerId]);
    if (normalized !== undefined) {
      result[providerId] = normalized;
    }
  }
  return result;
}

function extractStoredTextAiModels(
  record: Record<string, unknown>,
  provider: SelectableAiProviderId,
): Partial<Record<SelectableAiProviderId, string>> {
  if (record.models && typeof record.models === 'object' && !Array.isArray(record.models)) {
    return normalizeTextAiModels(record.models);
  }
  const legacyModel = normalizeAiModel(record.model);
  return legacyModel !== undefined ? { [provider]: legacyModel } : {};
}

const SELECTABLE_IMAGE_PROVIDER_IDS: readonly SelectableImageProviderId[] = [
  'openai',
  'google',
  'stability',
];

function normalizeIllustrationApiKeys(
  raw: unknown,
): Partial<Record<SelectableImageProviderId, string>> {
  const result: Partial<Record<SelectableImageProviderId, string>> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return result;
  }
  const source = raw as Record<string, unknown>;
  for (const providerId of SELECTABLE_IMAGE_PROVIDER_IDS) {
    const normalized = normalizeAiApiKey(source[providerId]);
    if (normalized !== null) {
      result[providerId] = normalized;
    }
  }
  return result;
}

function extractStoredIllustrationApiKeys(
  record: Record<string, unknown>,
  provider: SelectableImageProviderId,
): Partial<Record<SelectableImageProviderId, string>> {
  if (record.apiKeys && typeof record.apiKeys === 'object' && !Array.isArray(record.apiKeys)) {
    return normalizeIllustrationApiKeys(record.apiKeys);
  }
  // Legacy single-key migration: assign the legacy apiKey strictly to the record's stored provider.
  const legacyKey = normalizeAiApiKey(record.apiKey);
  return legacyKey !== null ? { [provider]: legacyKey } : {};
}

function normalizeAiModel(model: unknown): string | undefined {
  if (typeof model !== 'string') {
    return undefined;
  }
  const trimmed = model.trim();
  if (trimmed.length === 0 || trimmed.length > AI_SETTINGS_LIMITS.maxModelLength) {
    return undefined;
  }
  return trimmed;
}

export class LibraryStorageError extends Error {
  readonly code: 'UNAVAILABLE' | 'QUOTA_EXCEEDED' | 'STORAGE_ERROR';

  constructor(code: 'UNAVAILABLE' | 'QUOTA_EXCEEDED' | 'STORAGE_ERROR', message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'LibraryStorageError';
    this.code = code;
  }
}

const DEFAULT_DB_NAME = 'katha-library';
export const LIBRARY_DB_VERSION = 7;
const DB_VERSION = LIBRARY_DB_VERSION;
const STORE_BOOKS = 'books';
const STORE_BLOBS = 'blobs';
const STORE_POSITIONS = 'positions';
const STORE_SESSION = 'session';
const STORE_BOOKMARKS = 'bookmarks';
const BOOKMARKS_BY_BOOK_INDEX = 'by_bookId';
const STORE_HIGHLIGHTS = 'highlights';
const HIGHLIGHTS_BY_BOOK_INDEX = 'by_bookId';
const STORE_ANALYSIS_CACHE = 'analysisCache';
const ANALYSIS_CACHE_BY_BOOK_INDEX = 'by_bookId';
const STORE_AI_SETTINGS = 'aiSettings';
const STORE_ILLUSTRATIONS = 'illustrations';
const ILLUSTRATIONS_BY_BOOK_INDEX = 'by_bookId';
const ACTIVE_SESSION_KEY = 'active' as const;
const AI_SETTINGS_KEY = 'ai' as const;
const ILLUSTRATION_SETTINGS_KEY = 'illustrations' as const;

function classifyStorageError(err: unknown, fallbackMessage: string): LibraryStorageError {
  if (err instanceof LibraryStorageError) {
    return err;
  }
  const name = err instanceof Error ? err.name : '';
  if (name === 'QuotaExceededError') {
    return new LibraryStorageError(
      'QUOTA_EXCEEDED',
      'Not enough browser storage space to save this book. Try removing an existing book first.',
      err,
    );
  }
  return new LibraryStorageError('STORAGE_ERROR', fallbackMessage, err);
}

function toArrayBuffer(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof ArrayBuffer) {
    return data.slice(0);
  }
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return copy.buffer;
}

function createBookId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `book-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function createBookmarkId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `bookmark-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeBookmarkSnippet(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (collapsed.length === 0) {
    return '';
  }
  return clampMetadataString(collapsed, BOOKMARK_LIMITS.maxSnippetLength);
}

function validateAndNormalizeBookmarkInput(input: SaveBookmarkInput): StoredBookmark {
  const bookId = typeof input.bookId === 'string' ? input.bookId.trim() : '';
  if (bookId.length === 0) {
    throw new LibraryStorageError('STORAGE_ERROR', 'Could not save bookmark: missing book identifier.');
  }
  if (bookId.length > BOOKMARK_LIMITS.maxIdLength) {
    throw new LibraryStorageError('STORAGE_ERROR', 'Could not save bookmark: book identifier is too long.');
  }

  const trimmedCfi = typeof input.cfi === 'string' ? input.cfi.trim() : '';
  const safeCfi = normalizeReadingPositionCfi(trimmedCfi);
  if (safeCfi === undefined) {
    throw new LibraryStorageError(
      'STORAGE_ERROR',
      'Could not save bookmark: reading location identifier is invalid or too long.',
    );
  }

  if (!Number.isInteger(input.sectionIndex) || input.sectionIndex < 0) {
    throw new LibraryStorageError('STORAGE_ERROR', 'Could not save bookmark: invalid section index.');
  }
  if (!Number.isInteger(input.characterOffset) || input.characterOffset < 0) {
    throw new LibraryStorageError('STORAGE_ERROR', 'Could not save bookmark: invalid character offset.');
  }

  const rawId = typeof input.id === 'string' ? input.id.trim() : '';
  if (rawId.length > BOOKMARK_LIMITS.maxIdLength) {
    throw new LibraryStorageError('STORAGE_ERROR', 'Could not save bookmark: bookmark identifier is too long.');
  }
  const id = rawId.length > 0 ? rawId : createBookmarkId();
  const clampedTitle =
    typeof input.sectionTitle === 'string'
      ? clampMetadataString(input.sectionTitle, BOOKMARK_LIMITS.maxSectionTitleLength)
      : '';
  const sectionTitle = clampedTitle.length > 0 ? clampedTitle : `Section ${input.sectionIndex + 1}`;
  const snippet = normalizeBookmarkSnippet(input.snippet);
  const createdAt =
    typeof input.createdAt === 'number' && Number.isFinite(input.createdAt) ? input.createdAt : Date.now();

  return {
    id,
    bookId,
    cfi: safeCfi,
    sectionIndex: input.sectionIndex,
    characterOffset: input.characterOffset,
    sectionTitle,
    snippet,
    createdAt,
  };
}

function sortBookmarks(bookmarks: readonly StoredBookmark[]): StoredBookmark[] {
  return [...bookmarks].sort(
    (a, b) =>
      a.sectionIndex - b.sectionIndex ||
      a.characterOffset - b.characterOffset ||
      a.createdAt - b.createdAt ||
      a.id.localeCompare(b.id),
  );
}

function createHighlightId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `highlight-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeHighlightText(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (collapsed.length === 0) {
    return '';
  }
  return clampMetadataString(collapsed, HIGHLIGHT_LIMITS.maxTextLength);
}

function normalizeHighlightNote(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  const normalized = value.replace(/\r\n?/g, '\n').trim();
  if (normalized.length === 0) {
    return '';
  }
  return clampMetadataString(normalized, HIGHLIGHT_LIMITS.maxNoteLength);
}

function validateAndNormalizeHighlightInput(input: SaveHighlightInput): StoredHighlight {
  const bookId = typeof input.bookId === 'string' ? input.bookId.trim() : '';
  if (bookId.length === 0) {
    throw new LibraryStorageError('STORAGE_ERROR', 'Could not save highlight: missing book identifier.');
  }
  if (bookId.length > HIGHLIGHT_LIMITS.maxIdLength) {
    throw new LibraryStorageError('STORAGE_ERROR', 'Could not save highlight: book identifier is too long.');
  }

  const trimmedCfi = typeof input.cfi === 'string' ? input.cfi.trim() : '';
  const safeCfi = normalizeReadingPositionCfi(trimmedCfi);
  if (safeCfi === undefined) {
    throw new LibraryStorageError(
      'STORAGE_ERROR',
      'Could not save highlight: reading location identifier is invalid or too long.',
    );
  }

  if (!Number.isInteger(input.sectionIndex) || input.sectionIndex < 0) {
    throw new LibraryStorageError('STORAGE_ERROR', 'Could not save highlight: invalid section index.');
  }
  if (!Number.isInteger(input.characterOffset) || input.characterOffset < 0) {
    throw new LibraryStorageError('STORAGE_ERROR', 'Could not save highlight: invalid character offset.');
  }

  const text = normalizeHighlightText(input.text);
  if (text.length === 0) {
    throw new LibraryStorageError('STORAGE_ERROR', 'Could not save highlight: selected text is empty.');
  }

  const rawId = typeof input.id === 'string' ? input.id.trim() : '';
  if (rawId.length > HIGHLIGHT_LIMITS.maxIdLength) {
    throw new LibraryStorageError('STORAGE_ERROR', 'Could not save highlight: highlight identifier is too long.');
  }
  const id = rawId.length > 0 ? rawId : createHighlightId();
  const clampedTitle =
    typeof input.sectionTitle === 'string'
      ? clampMetadataString(input.sectionTitle, HIGHLIGHT_LIMITS.maxSectionTitleLength)
      : '';
  const sectionTitle = clampedTitle.length > 0 ? clampedTitle : `Section ${input.sectionIndex + 1}`;
  const note = normalizeHighlightNote(input.note);
  const now = Date.now();
  const createdAt =
    typeof input.createdAt === 'number' && Number.isFinite(input.createdAt) ? input.createdAt : now;
  const updatedAt =
    typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt) ? input.updatedAt : createdAt;

  return {
    id,
    bookId,
    cfi: safeCfi,
    sectionIndex: input.sectionIndex,
    characterOffset: input.characterOffset,
    sectionTitle,
    text,
    note,
    createdAt,
    updatedAt,
  };
}

function sortHighlights(highlights: readonly StoredHighlight[]): StoredHighlight[] {
  return [...highlights].sort(
    (a, b) =>
      a.sectionIndex - b.sectionIndex ||
      a.characterOffset - b.characterOffset ||
      a.createdAt - b.createdAt ||
      a.id.localeCompare(b.id),
  );
}

function createIllustrationId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `illustration-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeIllustrationText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') {
    return '';
  }
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (collapsed.length === 0) {
    return '';
  }
  return clampMetadataString(collapsed, maxLength);
}

function validateAndNormalizeIllustrationInput(
  input: SaveSceneIllustrationInput,
  maxImageBytes: number,
): StoredSceneIllustration {
  const bookId = typeof input.bookId === 'string' ? input.bookId.trim() : '';
  if (bookId.length === 0) {
    throw new LibraryStorageError('STORAGE_ERROR', 'Could not save scene illustration: missing book identifier.');
  }
  if (bookId.length > ILLUSTRATION_LIMITS.maxIdLength) {
    throw new LibraryStorageError('STORAGE_ERROR', 'Could not save scene illustration: book identifier is too long.');
  }
  if (!Number.isInteger(input.sectionIndex) || input.sectionIndex < 0) {
    throw new LibraryStorageError('STORAGE_ERROR', 'Could not save scene illustration: invalid section index.');
  }
  if (!Number.isInteger(input.characterOffset) || input.characterOffset < 0) {
    throw new LibraryStorageError('STORAGE_ERROR', 'Could not save scene illustration: invalid character offset.');
  }

  const rawId = typeof input.id === 'string' ? input.id.trim() : '';
  if (rawId.length > ILLUSTRATION_LIMITS.maxIdLength) {
    throw new LibraryStorageError(
      'STORAGE_ERROR',
      'Could not save scene illustration: illustration identifier is too long.',
    );
  }
  const id = rawId.length > 0 ? rawId : createIllustrationId();

  const clampedTitle =
    typeof input.sectionTitle === 'string'
      ? clampMetadataString(input.sectionTitle, ILLUSTRATION_LIMITS.maxSectionTitleLength)
      : '';
  const sectionTitle = clampedTitle.length > 0 ? clampedTitle : `Section ${input.sectionIndex + 1}`;
  const safeCfi = normalizeReadingPositionCfi(input.cfi);

  const altText = normalizeIllustrationText(input.altText, ILLUSTRATION_LIMITS.maxAltTextLength);
  if (altText.length === 0) {
    throw new LibraryStorageError('STORAGE_ERROR', 'Could not save scene illustration: alt text is empty.');
  }
  const passage = normalizeIllustrationText(input.passage, ILLUSTRATION_LIMITS.maxPassageLength);
  const promptUsed =
    normalizeIllustrationText(input.promptUsed, ILLUSTRATION_LIMITS.maxPromptLength) || altText;
  const provider: ImageProviderId = isImageProviderId(input.provider) ? input.provider : 'fixture';
  const model =
    normalizeIllustrationText(input.model, ILLUSTRATION_LIMITS.maxModelLength) || 'recorded-fixture';
  if (!isSceneIllustrationMimeType(input.mimeType)) {
    throw new LibraryStorageError('STORAGE_ERROR', 'Could not save scene illustration: unsupported image type.');
  }

  const imageData = toArrayBuffer(input.imageData);
  if (imageData.byteLength === 0) {
    throw new LibraryStorageError('STORAGE_ERROR', 'Could not save scene illustration: image data is empty.');
  }
  if (imageData.byteLength > maxImageBytes) {
    throw new LibraryStorageError(
      'QUOTA_EXCEEDED',
      'This scene illustration is too large to save in browser storage.',
    );
  }
  if (!matchesIllustrationMagicBytes(new Uint8Array(imageData), input.mimeType)) {
    throw new LibraryStorageError(
      'STORAGE_ERROR',
      'Could not save scene illustration: image data does not match the declared image type.',
    );
  }

  const createdAt =
    typeof input.createdAt === 'number' && Number.isFinite(input.createdAt) ? input.createdAt : Date.now();

  return {
    id,
    bookId,
    sectionIndex: input.sectionIndex,
    sectionTitle,
    characterOffset: input.characterOffset,
    ...(safeCfi !== undefined ? { cfi: safeCfi } : {}),
    altText,
    passage,
    promptUsed,
    provider,
    model,
    source: 'ai',
    mimeType: input.mimeType,
    imageData,
    createdAt,
  };
}

function sortIllustrations(illustrations: readonly StoredSceneIllustration[]): StoredSceneIllustration[] {
  return [...illustrations].sort(
    (a, b) =>
      a.sectionIndex - b.sectionIndex ||
      a.characterOffset - b.characterOffset ||
      a.createdAt - b.createdAt ||
      a.id.localeCompare(b.id),
  );
}

const UTF8_ENCODER = new TextEncoder();

function estimateSerializedBytes(value: unknown): number {
  return UTF8_ENCODER.encode(JSON.stringify(value)).byteLength;
}

function normalizeNonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function normalizeAnalysisLocation(
  location: WhosWhoCharacter['firstAppearance'] | undefined,
): WhosWhoCharacter['firstAppearance'] {
  const sectionIndex = normalizeNonNegativeInt(location?.sectionIndex);
  const characterOffset = normalizeNonNegativeInt(location?.characterOffset);
  const clampedTitle =
    typeof location?.sectionTitle === 'string'
      ? clampMetadataString(location.sectionTitle, ANALYSIS_CACHE_LIMITS.maxSectionTitleLength)
      : '';
  const sectionTitle = clampedTitle.length > 0 ? clampedTitle : `Section ${sectionIndex + 1}`;
  return {
    sectionIndex,
    characterOffset,
    sectionTitle,
  };
}

function normalizeAnalysisCharacter(character: WhosWhoCharacter, index: number): WhosWhoCharacter {
  const clampedId =
    typeof character.id === 'string'
      ? clampMetadataString(character.id, ANALYSIS_CACHE_LIMITS.maxIdLength)
      : '';
  const id = clampedId.length > 0 ? clampedId : `char-${index}`;
  const mainName =
    typeof character.mainName === 'string'
      ? clampMetadataString(character.mainName, ANALYSIS_CACHE_LIMITS.maxMainNameLength)
      : '';

  const aliases: string[] = [];
  if (Array.isArray(character.aliases)) {
    for (const rawAlias of character.aliases) {
      if (aliases.length >= ANALYSIS_CACHE_LIMITS.maxAliasesPerCharacter) {
        break;
      }
      if (typeof rawAlias !== 'string') {
        continue;
      }
      const clampedAlias = clampMetadataString(rawAlias, ANALYSIS_CACHE_LIMITS.maxAliasLength);
      if (clampedAlias.length > 0) {
        aliases.push(clampedAlias);
      }
    }
  }

  const rawDescription =
    typeof character.descriptionSoFar === 'string'
      ? clampMetadataString(character.descriptionSoFar, ANALYSIS_CACHE_LIMITS.maxDescriptionLength)
      : '';
  const descriptionSource =
    character.descriptionSource === 'rules' ||
    character.descriptionSource === 'ai' ||
    character.descriptionSource === 'user'
      ? character.descriptionSource
      : undefined;

  const relations: WhosWhoCharacterRelation[] = [];
  if (Array.isArray(character.relations)) {
    for (const rawRel of character.relations) {
      if (relations.length >= 5) {
        break;
      }
      if (!rawRel || typeof rawRel !== 'object') {
        continue;
      }
      const targetCharacterId =
        typeof rawRel.targetCharacterId === 'string'
          ? clampMetadataString(rawRel.targetCharacterId, ANALYSIS_CACHE_LIMITS.maxIdLength)
          : '';
      const targetName =
        typeof rawRel.targetName === 'string'
          ? clampMetadataString(rawRel.targetName, ANALYSIS_CACHE_LIMITS.maxMainNameLength)
          : '';
      const label =
        typeof rawRel.label === 'string'
          ? clampMetadataString(rawRel.label, ANALYSIS_CACHE_LIMITS.maxAliasLength)
          : '';
      const kind =
        rawRel.kind === 'explicit' || rawRel.kind === 'talks-to' || rawRel.kind === 'appears-with'
          ? rawRel.kind
          : null;
      if (targetCharacterId.length === 0 || targetName.length === 0 || label.length === 0 || !kind) {
        continue;
      }
      const relSource =
        rawRel.source === 'rules' || rawRel.source === 'ai' || rawRel.source === 'user'
          ? rawRel.source
          : undefined;
      relations.push({
        targetCharacterId,
        targetName,
        kind,
        label,
        count: Math.max(1, normalizeNonNegativeInt(rawRel.count)),
        evidenceOffset: normalizeNonNegativeInt(rawRel.evidenceOffset),
        passage: normalizeAnalysisLocation(rawRel.passage),
        ...(relSource !== undefined ? { source: relSource } : {}),
      });
    }
  }

  return {
    id,
    mainName,
    aliases,
    firstAppearanceOffset: normalizeNonNegativeInt(character.firstAppearanceOffset),
    lastAppearanceOffset: normalizeNonNegativeInt(character.lastAppearanceOffset),
    mentionCount: normalizeNonNegativeInt(character.mentionCount),
    ...(typeof character.speakingLineCount === 'number'
      ? { speakingLineCount: normalizeNonNegativeInt(character.speakingLineCount) }
      : {}),
    ...(typeof character.totalRelationCount === 'number'
      ? { totalRelationCount: normalizeNonNegativeInt(character.totalRelationCount) }
      : {}),
    firstAppearance: normalizeAnalysisLocation(character.firstAppearance),
    lastAppearance: normalizeAnalysisLocation(character.lastAppearance),
    ...(relations.length > 0 ? { relations } : {}),
    ...(rawDescription.length > 0 ? { descriptionSoFar: rawDescription } : {}),
    ...(rawDescription.length > 0 && descriptionSource !== undefined
      ? { descriptionSource }
      : {}),
  };
}

function normalizeAnalysisTimeline(raw: StoryTimeline | undefined): StoryTimeline | undefined {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.chapters)) {
    return undefined;
  }
  const chapters: TimelineChapter[] = [];
  for (const rawChapter of raw.chapters.slice(0, 200)) {
    if (!rawChapter || typeof rawChapter !== 'object') {
      continue;
    }
    const sectionIndex = normalizeNonNegativeInt(rawChapter.sectionIndex);
    const clampedTitle =
      typeof rawChapter.sectionTitle === 'string'
        ? clampMetadataString(rawChapter.sectionTitle, ANALYSIS_CACHE_LIMITS.maxSectionTitleLength)
        : '';
    const sectionTitle = clampedTitle.length > 0 ? clampedTitle : `Section ${sectionIndex + 1}`;

    const firstAppearances: TimelineCharacterAppearance[] = [];
    if (Array.isArray(rawChapter.firstAppearances)) {
      for (const app of rawChapter.firstAppearances.slice(0, 50)) {
        if (!app || typeof app !== 'object') {
          continue;
        }
        const characterId =
          typeof app.characterId === 'string'
            ? clampMetadataString(app.characterId, ANALYSIS_CACHE_LIMITS.maxIdLength)
            : '';
        const name =
          typeof app.name === 'string'
            ? clampMetadataString(app.name, ANALYSIS_CACHE_LIMITS.maxMainNameLength)
            : '';
        if (characterId.length === 0 || name.length === 0) {
          continue;
        }
        const appSource =
          app.source === 'rules' || app.source === 'ai' || app.source === 'user'
            ? app.source
            : undefined;
        firstAppearances.push({
          characterId,
          name,
          passage: normalizeAnalysisLocation(app.passage),
          ...(appSource !== undefined ? { source: appSource } : {}),
          ...(app.aiMerged === true ? { aiMerged: true } : {}),
        });
      }
    }

    const mainSpeakers: TimelineSpeaker[] = [];
    if (Array.isArray(rawChapter.mainSpeakers)) {
      for (const speaker of rawChapter.mainSpeakers.slice(0, 10)) {
        if (!speaker || typeof speaker !== 'object') {
          continue;
        }
        const characterId =
          typeof speaker.characterId === 'string'
            ? clampMetadataString(speaker.characterId, ANALYSIS_CACHE_LIMITS.maxIdLength)
            : '';
        const name =
          typeof speaker.name === 'string'
            ? clampMetadataString(speaker.name, ANALYSIS_CACHE_LIMITS.maxMainNameLength)
            : '';
        if (characterId.length === 0 || name.length === 0) {
          continue;
        }
        const speakerSource =
          speaker.source === 'rules' || speaker.source === 'ai' || speaker.source === 'user'
            ? speaker.source
            : undefined;
        mainSpeakers.push({
          characterId,
          name,
          quoteCount: Math.max(1, normalizeNonNegativeInt(speaker.quoteCount)),
          passage: normalizeAnalysisLocation(speaker.passage),
          ...(speakerSource !== undefined ? { source: speakerSource } : {}),
          ...(speaker.aiMerged === true ? { aiMerged: true } : {}),
          ...(speaker.hasAiAttribution === true ? { hasAiAttribution: true } : {}),
        });
      }
    }

    const events: TimelineEvent[] = [];
    if (Array.isArray(rawChapter.events)) {
      for (const ev of rawChapter.events.slice(0, 5)) {
        if (!ev || typeof ev !== 'object') {
          continue;
        }
        const text =
          typeof ev.text === 'string'
            ? clampMetadataString(ev.text, ANALYSIS_CACHE_LIMITS.maxDescriptionLength)
            : '';
        if (text.length === 0) {
          continue;
        }
        events.push({
          text,
          passage: normalizeAnalysisLocation(ev.passage),
        });
      }
    }

    chapters.push({
      sectionIndex,
      sectionTitle,
      firstAppearances,
      mainSpeakers,
      events,
    });
  }
  return { chapters };
}

function buildBoundedStoryAnalysisRecord(
  base: Omit<StoredStoryAnalysisEntry, 'characters' | 'timeline'>,
  rawCharacters: readonly WhosWhoCharacter[],
  maxEntryBytes: number,
  rawTimeline?: StoryTimeline,
): StoredStoryAnalysisEntry {
  const capped = rawCharacters
    .slice(0, ANALYSIS_CACHE_LIMITS.maxCharactersPerEntry)
    .map((character, index) => normalizeAnalysisCharacter(character, index));
  const normalizedTimeline = normalizeAnalysisTimeline(rawTimeline);

  const fullRecord: StoredStoryAnalysisEntry = {
    ...base,
    characters: capped,
    ...(normalizedTimeline !== undefined ? { timeline: normalizedTimeline } : {}),
  };
  if (estimateSerializedBytes(fullRecord) <= maxEntryBytes) {
    return fullRecord;
  }

  // If adding the timeline pushed the record over the byte limit, try fitting
  // all characters without the timeline before trimming characters.
  if (normalizedTimeline !== undefined) {
    const withoutTimeline: StoredStoryAnalysisEntry = {
      ...base,
      characters: capped,
    };
    if (estimateSerializedBytes(withoutTimeline) <= maxEntryBytes) {
      return withoutTimeline;
    }
  }

  let low = 0;
  let high = capped.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate: StoredStoryAnalysisEntry = {
      ...base,
      characters: capped.slice(0, mid),
    };
    if (estimateSerializedBytes(candidate) <= maxEntryBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }

  return {
    ...base,
    characters: capped.slice(0, low),
  };
}

type EvictableAnalysisCacheEntry = StoredStoryAnalysisEntry | StoredAiChapterCacheEntry;

function isEvictableAnalysisCacheEntry(entry: unknown): entry is EvictableAnalysisCacheEntry {
  if (!entry || typeof entry !== 'object') {
    return false;
  }
  const candidate = entry as { key?: unknown; bookId?: unknown; recordKind?: unknown };
  if (typeof candidate.key !== 'string' || typeof candidate.bookId !== 'string') {
    return false;
  }
  return candidate.recordKind === undefined || candidate.recordKind === 'ai-chapter';
}

function isAiCorrectionsEntry(entry: unknown): entry is StoredAiBookCorrections {
  if (!entry || typeof entry !== 'object') {
    return false;
  }
  const candidate = entry as { key?: unknown; bookId?: unknown; recordKind?: unknown };
  return (
    typeof candidate.key === 'string' &&
    typeof candidate.bookId === 'string' &&
    candidate.recordKind === 'ai-corrections'
  );
}

function computeAnalysisCacheEvictions(
  allEntries: readonly unknown[],
  record: EvictableAnalysisCacheEntry,
  limits: LibraryStorageLimits,
): Set<string> {
  const compareNewestFirst = (a: EvictableAnalysisCacheEntry, b: EvictableAnalysisCacheEntry): number =>
    (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || b.key.localeCompare(a.key);

  const otherEntries = allEntries.filter(
    (entry): entry is EvictableAnalysisCacheEntry =>
      isEvictableAnalysisCacheEntry(entry) && entry.key !== record.key,
  );
  const keysToEvict = new Set<string>();

  // Per-book entry count cap (shared across rule-based and ai-chapter records)
  const maxPerBook = Math.max(1, limits.maxAnalysisCacheEntriesPerBook);
  const otherBookEntries = otherEntries
    .filter((entry) => entry.bookId === record.bookId)
    .sort(compareNewestFirst);
  if (otherBookEntries.length >= maxPerBook) {
    for (const stale of otherBookEntries.slice(maxPerBook - 1)) {
      keysToEvict.add(stale.key);
    }
  }

  // Global entry count and serialized byte caps across all books
  const maxTotalEntries = Math.max(1, limits.maxAnalysisCacheEntries);
  const maxTotalBytes = limits.maxAnalysisCacheBytes;
  const remainingGlobalEntries = otherEntries
    .filter((entry) => !keysToEvict.has(entry.key))
    .sort(compareNewestFirst);

  let keptCount = 1; // reserve slot for `record`
  let keptBytes = estimateSerializedBytes(record);
  for (const entry of remainingGlobalEntries) {
    const entryBytes = estimateSerializedBytes(entry);
    if (keptCount + 1 > maxTotalEntries || keptBytes + entryBytes > maxTotalBytes) {
      keysToEvict.add(entry.key);
    } else {
      keptCount += 1;
      keptBytes += entryBytes;
    }
  }

  return keysToEvict;
}

function normalizeAiSuggestionConfidence(value: unknown): AiSuggestionConfidence | undefined {
  return value === 'high' || value === 'medium' || value === 'low' ? value : undefined;
}

function normalizeAiSpeakerSuggestion(suggestion: AiSpeakerSuggestion): AiSpeakerSuggestion | null {
  if (!suggestion || typeof suggestion !== 'object') {
    return null;
  }
  const quoteId =
    typeof suggestion.quoteId === 'string'
      ? clampMetadataString(suggestion.quoteId, AI_CHAPTER_CACHE_LIMITS.maxQuoteIdLength)
      : '';
  if (quoteId.length === 0) {
    return null;
  }
  const speaker =
    typeof suggestion.speaker === 'string'
      ? clampMetadataString(suggestion.speaker, AI_CHAPTER_CACHE_LIMITS.maxNameLength) || null
      : null;
  const characterId =
    typeof suggestion.characterId === 'string'
      ? clampMetadataString(suggestion.characterId, AI_CHAPTER_CACHE_LIMITS.maxIdLength) || null
      : null;
  const confidence = normalizeAiSuggestionConfidence(suggestion.confidence);
  const addressee =
    suggestion.addressee === null
      ? null
      : typeof suggestion.addressee === 'string'
        ? clampMetadataString(suggestion.addressee, AI_CHAPTER_CACHE_LIMITS.maxNameLength) || null
        : undefined;
  const addresseeCharacterId =
    suggestion.addresseeCharacterId === null
      ? null
      : typeof suggestion.addresseeCharacterId === 'string'
        ? clampMetadataString(suggestion.addresseeCharacterId, AI_CHAPTER_CACHE_LIMITS.maxIdLength) || null
        : undefined;
  const addresseeConfidence = normalizeAiSuggestionConfidence(suggestion.addresseeConfidence);
  const rationale =
    typeof suggestion.rationale === 'string'
      ? clampMetadataString(suggestion.rationale, AI_CHAPTER_CACHE_LIMITS.maxRationaleLength)
      : '';

  return {
    quoteId,
    speaker,
    characterId,
    ...(confidence !== undefined ? { confidence } : {}),
    ...(addressee !== undefined ? { addressee } : {}),
    ...(addresseeCharacterId !== undefined ? { addresseeCharacterId } : {}),
    ...(addresseeConfidence !== undefined ? { addresseeConfidence } : {}),
    ...(rationale.length > 0 ? { rationale } : {}),
  };
}

function normalizeAiCharacterSuggestion(suggestion: AiCharacterSuggestion): AiCharacterSuggestion | null {
  if (!suggestion || typeof suggestion !== 'object') {
    return null;
  }
  const characterId =
    typeof suggestion.characterId === 'string'
      ? clampMetadataString(suggestion.characterId, AI_CHAPTER_CACHE_LIMITS.maxIdLength)
      : '';
  const mainName =
    typeof suggestion.mainName === 'string'
      ? clampMetadataString(suggestion.mainName, AI_CHAPTER_CACHE_LIMITS.maxNameLength)
      : '';
  if (characterId.length === 0 || mainName.length === 0) {
    return null;
  }

  const aliases: string[] = [];
  if (Array.isArray(suggestion.aliases)) {
    for (const rawAlias of suggestion.aliases) {
      if (aliases.length >= AI_CHAPTER_CACHE_LIMITS.maxAliasesPerCharacter) {
        break;
      }
      if (typeof rawAlias !== 'string') {
        continue;
      }
      const clampedAlias = clampMetadataString(rawAlias, AI_CHAPTER_CACHE_LIMITS.maxNameLength);
      if (clampedAlias.length > 0) {
        aliases.push(clampedAlias);
      }
    }
  }

  const descriptionSoFar =
    typeof suggestion.descriptionSoFar === 'string'
      ? clampMetadataString(suggestion.descriptionSoFar, AI_CHAPTER_CACHE_LIMITS.maxDescriptionLength)
      : '';
  const mergeWithCharacterId =
    suggestion.mergeWithCharacterId === null
      ? null
      : typeof suggestion.mergeWithCharacterId === 'string'
        ? clampMetadataString(suggestion.mergeWithCharacterId, AI_CHAPTER_CACHE_LIMITS.maxIdLength) || undefined
        : undefined;
  const splitFromCharacterId =
    suggestion.splitFromCharacterId === null
      ? null
      : typeof suggestion.splitFromCharacterId === 'string'
        ? clampMetadataString(suggestion.splitFromCharacterId, AI_CHAPTER_CACHE_LIMITS.maxIdLength) || undefined
        : undefined;

  return {
    characterId,
    mainName,
    ...(aliases.length > 0 ? { aliases } : {}),
    ...(descriptionSoFar.length > 0 ? { descriptionSoFar } : {}),
    ...(mergeWithCharacterId !== undefined ? { mergeWithCharacterId } : {}),
    ...(splitFromCharacterId !== undefined ? { splitFromCharacterId } : {}),
  };
}

function normalizeAiStoryProvider(provider: unknown): StoryAiProviderId {
  return provider === 'fixture' ? 'fixture' : normalizeTextAiProvider(provider);
}

function buildBoundedAiChapterCacheRecord(
  base: Omit<StoredAiChapterCacheEntry, 'response'>,
  rawResponse: AiStoryAnalysisResponse,
  maxEntryBytes: number,
): StoredAiChapterCacheEntry {
  const provider = normalizeAiStoryProvider(rawResponse.provider);
  const rawModel =
    typeof rawResponse.model === 'string'
      ? clampMetadataString(rawResponse.model, AI_CHAPTER_CACHE_LIMITS.maxModelLength)
      : '';
  const model = rawModel.length > 0 ? rawModel : 'unknown';

  const speakers: AiSpeakerSuggestion[] = [];
  if (Array.isArray(rawResponse.speakerSuggestions)) {
    for (const rawItem of rawResponse.speakerSuggestions) {
      if (speakers.length >= AI_CHAPTER_CACHE_LIMITS.maxSpeakerSuggestions) {
        break;
      }
      const normalized = normalizeAiSpeakerSuggestion(rawItem);
      if (normalized) {
        speakers.push(normalized);
      }
    }
  }

  const characters: AiCharacterSuggestion[] = [];
  if (Array.isArray(rawResponse.characterSuggestions)) {
    for (const rawItem of rawResponse.characterSuggestions) {
      if (characters.length >= AI_CHAPTER_CACHE_LIMITS.maxCharacterSuggestions) {
        break;
      }
      const normalized = normalizeAiCharacterSuggestion(rawItem);
      if (normalized) {
        characters.push(normalized);
      }
    }
  }

  const buildRecord = (
    speakerList: readonly AiSpeakerSuggestion[],
    characterList: readonly AiCharacterSuggestion[],
  ): StoredAiChapterCacheEntry => ({
    ...base,
    response: {
      provider,
      model,
      source: 'ai',
      speakerSuggestions: speakerList,
      characterSuggestions: characterList,
    },
  });

  const fullRecord = buildRecord(speakers, characters);
  if (estimateSerializedBytes(fullRecord) <= maxEntryBytes) {
    return fullRecord;
  }

  // First try keeping all characterSuggestions and binary-searching speakerSuggestions.
  const charsOnlyRecord = buildRecord([], characters);
  if (estimateSerializedBytes(charsOnlyRecord) <= maxEntryBytes) {
    let low = 0;
    let high = speakers.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (estimateSerializedBytes(buildRecord(speakers.slice(0, mid), characters)) <= maxEntryBytes) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    return buildRecord(speakers.slice(0, low), characters);
  }

  // Otherwise drop speakerSuggestions and binary-search characterSuggestions.
  let low = 0;
  let high = characters.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (estimateSerializedBytes(buildRecord([], characters.slice(0, mid))) <= maxEntryBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return buildRecord([], characters.slice(0, low));
}

function normalizeAndValidateAiCorrections(
  input: SaveAiBookCorrectionsInput,
  bookId: string,
  updatedAt: number,
): StoredAiBookCorrections {
  const descriptions: Record<string, AiDescriptionCorrection> = Object.create(null) as Record<
    string,
    AiDescriptionCorrection
  >;
  let descriptionCount = 0;
  if (input.descriptions && typeof input.descriptions === 'object') {
    for (const [rawKey, rawValue] of Object.entries(input.descriptions)) {
      const key = clampMetadataString(rawKey, AI_CORRECTIONS_LIMITS.maxIdLength);
      if (key.length === 0 || key === '__proto__' || !rawValue || typeof rawValue !== 'object') {
        continue;
      }
      if (rawValue.action !== 'edit' && rawValue.action !== 'remove') {
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(descriptions, key)) {
        descriptionCount += 1;
        if (descriptionCount > AI_CORRECTIONS_LIMITS.maxDescriptionsPerBook) {
          throw new LibraryStorageError(
            'QUOTA_EXCEEDED',
            `This book has reached its limit of ${AI_CORRECTIONS_LIMITS.maxDescriptionsPerBook} saved AI description corrections.`,
          );
        }
      }
      if (rawValue.action === 'edit') {
        const text =
          typeof rawValue.text === 'string'
            ? clampMetadataString(rawValue.text, AI_CORRECTIONS_LIMITS.maxDescriptionLength)
            : '';
        descriptions[key] = text.length > 0 ? { action: 'edit', text } : { action: 'edit' };
      } else {
        descriptions[key] = { action: 'remove' };
      }
    }
  }

  const removedCharacterIds: string[] = [];
  const seenRemoved = new Set<string>();
  if (Array.isArray(input.removedCharacterIds)) {
    for (const rawId of input.removedCharacterIds) {
      if (typeof rawId !== 'string') {
        continue;
      }
      const id = clampMetadataString(rawId, AI_CORRECTIONS_LIMITS.maxIdLength);
      if (id.length === 0 || seenRemoved.has(id)) {
        continue;
      }
      if (removedCharacterIds.length >= AI_CORRECTIONS_LIMITS.maxRemovedCharactersPerBook) {
        throw new LibraryStorageError(
          'QUOTA_EXCEEDED',
          `This book has reached its limit of ${AI_CORRECTIONS_LIMITS.maxRemovedCharactersPerBook} removed AI characters.`,
        );
      }
      seenRemoved.add(id);
      removedCharacterIds.push(id);
    }
  }

  const renamedCharacters: Record<string, string> = Object.create(null) as Record<string, string>;
  let renamedCount = 0;
  if (input.renamedCharacters && typeof input.renamedCharacters === 'object') {
    for (const [rawKey, rawName] of Object.entries(input.renamedCharacters)) {
      if (typeof rawName !== 'string') {
        continue;
      }
      const key = clampMetadataString(rawKey, AI_CORRECTIONS_LIMITS.maxIdLength);
      const name = clampMetadataString(rawName, AI_CORRECTIONS_LIMITS.maxCharacterNameLength);
      if (key.length === 0 || key === '__proto__' || name.length === 0) {
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(renamedCharacters, key)) {
        renamedCount += 1;
        if (renamedCount > AI_CORRECTIONS_LIMITS.maxRenamedCharactersPerBook) {
          throw new LibraryStorageError(
            'QUOTA_EXCEEDED',
            `This book has reached its limit of ${AI_CORRECTIONS_LIMITS.maxRenamedCharactersPerBook} renamed AI characters.`,
          );
        }
      }
      renamedCharacters[key] = name;
    }
  }

  const undoneMergeIds: string[] = [];
  const seenUndone = new Set<string>();
  if (Array.isArray(input.undoneMergeIds)) {
    for (const rawId of input.undoneMergeIds) {
      if (typeof rawId !== 'string') {
        continue;
      }
      const id = clampMetadataString(rawId, AI_CORRECTIONS_LIMITS.maxIdLength);
      if (id.length === 0 || seenUndone.has(id)) {
        continue;
      }
      if (undoneMergeIds.length >= AI_CORRECTIONS_LIMITS.maxUndoneMergesPerBook) {
        throw new LibraryStorageError(
          'QUOTA_EXCEEDED',
          `This book has reached its limit of ${AI_CORRECTIONS_LIMITS.maxUndoneMergesPerBook} undone AI merges.`,
        );
      }
      seenUndone.add(id);
      undoneMergeIds.push(id);
    }
  }

  const relations: Record<string, AiRelationCorrection> = Object.create(null) as Record<
    string,
    AiRelationCorrection
  >;
  let relationCount = 0;
  if (input.relations && typeof input.relations === 'object') {
    for (const [rawKey, rawValue] of Object.entries(input.relations)) {
      const key = clampMetadataString(rawKey, AI_CORRECTIONS_LIMITS.maxRelationKeyLength);
      if (key.length === 0 || key === '__proto__' || !rawValue || typeof rawValue !== 'object') {
        continue;
      }
      if (rawValue.action !== 'edit' && rawValue.action !== 'remove') {
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(relations, key)) {
        relationCount += 1;
        if (relationCount > AI_CORRECTIONS_LIMITS.maxRelationsPerBook) {
          throw new LibraryStorageError(
            'QUOTA_EXCEEDED',
            `This book has reached its limit of ${AI_CORRECTIONS_LIMITS.maxRelationsPerBook} saved AI relation corrections.`,
          );
        }
      }
      if (rawValue.action === 'edit') {
        const label =
          typeof rawValue.label === 'string'
            ? clampMetadataString(rawValue.label, AI_CORRECTIONS_LIMITS.maxRelationLabelLength)
            : '';
        relations[key] = label.length > 0 ? { action: 'edit', label } : { action: 'edit' };
      } else {
        relations[key] = { action: 'remove' };
      }
    }
  }

  return {
    key: buildAiCorrectionsKey(bookId),
    recordKind: 'ai-corrections',
    bookId,
    descriptions,
    removedCharacterIds,
    renamedCharacters,
    undoneMergeIds,
    relations,
    updatedAt,
  };
}

function clampMetadataString(value: string, maxLength: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  let end = maxLength;
  const lastCodeUnit = trimmed.charCodeAt(end - 1);
  if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) {
    end -= 1;
  }
  return trimmed.slice(0, end).trimEnd();
}

function normalizeMetadataDirection(value: unknown): TextDirection | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const lower = value.trim().toLowerCase();
  if (lower === 'ltr' || lower === 'rtl' || lower === 'auto') {
    return lower;
  }
  return undefined;
}

function clampSaveMetadata(input: SaveBookInput): {
  readonly title: string;
  readonly titleDir?: TextDirection;
  readonly authors: readonly string[];
  readonly authorDirs?: readonly (TextDirection | undefined)[];
  readonly language?: string;
  readonly fileName: string;
} {
  const clampedTitle = clampMetadataString(input.title, LIBRARY_METADATA_LIMITS.maxTitleLength);
  const title = clampedTitle.length > 0 ? clampedTitle : 'Untitled Book';
  const titleDir = clampedTitle.length > 0 ? normalizeMetadataDirection(input.titleDir) : undefined;

  const authors: string[] = [];
  const authorDirs: Array<TextDirection | undefined> = [];
  for (let i = 0; i < input.authors.length; i++) {
    const author = input.authors[i]!;
    if (authors.length >= LIBRARY_METADATA_LIMITS.maxAuthors) {
      break;
    }
    const clampedAuthor = clampMetadataString(author, LIBRARY_METADATA_LIMITS.maxAuthorLength);
    if (clampedAuthor.length > 0) {
      authors.push(clampedAuthor);
      authorDirs.push(normalizeMetadataDirection(input.authorDirs?.[i]));
    }
  }
  const hasAuthorDirs = authorDirs.some((dir) => dir !== undefined);

  const clampedLanguage =
    input.language !== undefined
      ? clampMetadataString(input.language, LIBRARY_METADATA_LIMITS.maxLanguageLength)
      : '';
  const language = clampedLanguage.length > 0 ? clampedLanguage : undefined;

  const clampedFileName = clampMetadataString(input.fileName, LIBRARY_METADATA_LIMITS.maxFileNameLength);
  const fileName = clampedFileName.length > 0 ? clampedFileName : 'book.epub';

  return {
    title,
    ...(titleDir !== undefined ? { titleDir } : {}),
    authors,
    ...(hasAuthorDirs ? { authorDirs } : {}),
    ...(language !== undefined ? { language } : {}),
    fileName,
  };
}

async function computeContentHash(buffer: ArrayBuffer): Promise<string | undefined> {
  if (typeof globalThis.crypto?.subtle?.digest !== 'function') {
    return undefined;
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionComplete(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export interface LibraryStore {
  listBooks(): Promise<StoredBookMetadata[]>;
  saveBook(input: SaveBookInput): Promise<StoredBookMetadata>;
  getBook(id: string): Promise<StoredBookRecord | null>;
  touchBook(id: string): Promise<void>;
  deleteBook(id: string): Promise<void>;
  getReadingPosition(bookId: string): Promise<StoredReadingPosition | null>;
  saveReadingPosition(position: StoredReadingPosition): Promise<void>;
  deleteReadingPosition(bookId: string): Promise<void>;
  getActiveSession(): Promise<ActiveSessionState | null>;
  setActiveSession(activeBookId: string | null, updatedAt?: number): Promise<void>;
  listBookmarks(bookId: string): Promise<StoredBookmark[]>;
  saveBookmark(input: SaveBookmarkInput): Promise<StoredBookmark>;
  deleteBookmark(id: string): Promise<void>;
  listHighlights?(bookId: string): Promise<StoredHighlight[]>;
  saveHighlight?(input: SaveHighlightInput): Promise<StoredHighlight>;
  deleteHighlight?(id: string): Promise<void>;
  getStoryAnalysis?(
    bookId: string,
    sectionIndex: number,
    characterOffset: number,
  ): Promise<StoredStoryAnalysisEntry | null>;
  saveStoryAnalysis?(input: SaveStoryAnalysisInput): Promise<StoredStoryAnalysisEntry>;
  deleteStoryAnalysisForBook?(bookId: string): Promise<void>;
  getAiChapterCache?(
    bookId: string,
    sectionIndex: number,
    configTag?: string,
  ): Promise<StoredAiChapterCacheEntry | null>;
  saveAiChapterCache?(input: SaveAiChapterCacheInput): Promise<StoredAiChapterCacheEntry>;
  getAiCorrections?(bookId: string): Promise<StoredAiBookCorrections | null>;
  saveAiCorrections?(input: SaveAiBookCorrectionsInput): Promise<StoredAiBookCorrections>;
  getAiSettings?(): Promise<StoredAiSettings | null>;
  saveAiSettings?(input: SaveAiSettingsInput): Promise<StoredAiSettings>;
  clearAiSettings?(): Promise<void>;
  getIllustrationSettings?(): Promise<StoredIllustrationSettings | null>;
  saveIllustrationSettings?(input: SaveIllustrationSettingsInput): Promise<StoredIllustrationSettings>;
  clearIllustrationSettings?(): Promise<void>;
  listIllustrations?(bookId: string): Promise<StoredSceneIllustration[]>;
  saveIllustration?(input: SaveSceneIllustrationInput): Promise<StoredSceneIllustration>;
  deleteIllustration?(id: string): Promise<void>;
  pruneOrphanedRecords?(): Promise<void>;
}

export interface IndexedDbLibraryStore extends LibraryStore {
  listHighlights(bookId: string): Promise<StoredHighlight[]>;
  saveHighlight(input: SaveHighlightInput): Promise<StoredHighlight>;
  deleteHighlight(id: string): Promise<void>;
  getStoryAnalysis(
    bookId: string,
    sectionIndex: number,
    characterOffset: number,
  ): Promise<StoredStoryAnalysisEntry | null>;
  saveStoryAnalysis(input: SaveStoryAnalysisInput): Promise<StoredStoryAnalysisEntry>;
  deleteStoryAnalysisForBook(bookId: string): Promise<void>;
  getAiChapterCache(
    bookId: string,
    sectionIndex: number,
    configTag?: string,
  ): Promise<StoredAiChapterCacheEntry | null>;
  saveAiChapterCache(input: SaveAiChapterCacheInput): Promise<StoredAiChapterCacheEntry>;
  getAiCorrections(bookId: string): Promise<StoredAiBookCorrections | null>;
  saveAiCorrections(input: SaveAiBookCorrectionsInput): Promise<StoredAiBookCorrections>;
  getAiSettings(): Promise<StoredAiSettings | null>;
  saveAiSettings(input: SaveAiSettingsInput): Promise<StoredAiSettings>;
  clearAiSettings(): Promise<void>;
  getIllustrationSettings(): Promise<StoredIllustrationSettings | null>;
  saveIllustrationSettings(input: SaveIllustrationSettingsInput): Promise<StoredIllustrationSettings>;
  clearIllustrationSettings(): Promise<void>;
  listIllustrations(bookId: string): Promise<StoredSceneIllustration[]>;
  saveIllustration(input: SaveSceneIllustrationInput): Promise<StoredSceneIllustration>;
  deleteIllustration(id: string): Promise<void>;
  pruneOrphanedRecords(): Promise<void>;
}

/**
 * Opens or creates the browser-only IndexedDB library database.
 */
export function createIndexedDbLibraryStore(
  dbName = DEFAULT_DB_NAME,
  idbFactory: IDBFactory | undefined = globalThis.indexedDB,
  limits?: Partial<LibraryStorageLimits>,
): IndexedDbLibraryStore {
  const effectiveLimits: LibraryStorageLimits = {
    maxTotalBytes: limits?.maxTotalBytes ?? DEFAULT_LIBRARY_STORAGE_LIMITS.maxTotalBytes,
    maxBookCount: limits?.maxBookCount ?? DEFAULT_LIBRARY_STORAGE_LIMITS.maxBookCount,
    maxBookmarksPerBook: limits?.maxBookmarksPerBook ?? DEFAULT_LIBRARY_STORAGE_LIMITS.maxBookmarksPerBook,
    maxTotalBookmarks: limits?.maxTotalBookmarks ?? DEFAULT_LIBRARY_STORAGE_LIMITS.maxTotalBookmarks,
    maxHighlightsPerBook: limits?.maxHighlightsPerBook ?? DEFAULT_LIBRARY_STORAGE_LIMITS.maxHighlightsPerBook,
    maxTotalHighlights: limits?.maxTotalHighlights ?? DEFAULT_LIBRARY_STORAGE_LIMITS.maxTotalHighlights,
    maxAnalysisCacheEntriesPerBook:
      limits?.maxAnalysisCacheEntriesPerBook ?? DEFAULT_LIBRARY_STORAGE_LIMITS.maxAnalysisCacheEntriesPerBook,
    maxAnalysisCacheEntries:
      limits?.maxAnalysisCacheEntries ?? DEFAULT_LIBRARY_STORAGE_LIMITS.maxAnalysisCacheEntries,
    maxAnalysisCacheEntryBytes:
      limits?.maxAnalysisCacheEntryBytes ?? DEFAULT_LIBRARY_STORAGE_LIMITS.maxAnalysisCacheEntryBytes,
    maxAnalysisCacheBytes:
      limits?.maxAnalysisCacheBytes ?? DEFAULT_LIBRARY_STORAGE_LIMITS.maxAnalysisCacheBytes,
    maxAiCorrectionsBytesPerBook:
      limits?.maxAiCorrectionsBytesPerBook ?? DEFAULT_LIBRARY_STORAGE_LIMITS.maxAiCorrectionsBytesPerBook,
    maxTotalAiCorrectionsBytes:
      limits?.maxTotalAiCorrectionsBytes ?? DEFAULT_LIBRARY_STORAGE_LIMITS.maxTotalAiCorrectionsBytes,
    maxIllustrationsPerBook:
      limits?.maxIllustrationsPerBook ?? DEFAULT_LIBRARY_STORAGE_LIMITS.maxIllustrationsPerBook,
    maxTotalIllustrations:
      limits?.maxTotalIllustrations ?? DEFAULT_LIBRARY_STORAGE_LIMITS.maxTotalIllustrations,
    maxIllustrationBytes:
      limits?.maxIllustrationBytes ?? DEFAULT_LIBRARY_STORAGE_LIMITS.maxIllustrationBytes,
    maxTotalIllustrationBytes:
      limits?.maxTotalIllustrationBytes ?? DEFAULT_LIBRARY_STORAGE_LIMITS.maxTotalIllustrationBytes,
  };
  let dbPromise: Promise<IDBDatabase> | null = null;

  const openDb = (): Promise<IDBDatabase> => {
    if (!idbFactory) {
      return Promise.reject(
        new LibraryStorageError(
          'UNAVAILABLE',
          'Browser storage (IndexedDB) is unavailable in this environment.',
        ),
      );
    }

    if (dbPromise) {
      return dbPromise;
    }

    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = idbFactory.open(dbName, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_BOOKS)) {
          db.createObjectStore(STORE_BOOKS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_BLOBS)) {
          db.createObjectStore(STORE_BLOBS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_POSITIONS)) {
          db.createObjectStore(STORE_POSITIONS, { keyPath: 'bookId' });
        }
        if (!db.objectStoreNames.contains(STORE_SESSION)) {
          db.createObjectStore(STORE_SESSION, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_BOOKMARKS)) {
          const bookmarkStore = db.createObjectStore(STORE_BOOKMARKS, { keyPath: 'id' });
          bookmarkStore.createIndex(BOOKMARKS_BY_BOOK_INDEX, 'bookId', { unique: false });
        } else {
          const bookmarkStore = request.transaction?.objectStore(STORE_BOOKMARKS);
          if (bookmarkStore && !bookmarkStore.indexNames.contains(BOOKMARKS_BY_BOOK_INDEX)) {
            bookmarkStore.createIndex(BOOKMARKS_BY_BOOK_INDEX, 'bookId', { unique: false });
          }
        }
        if (!db.objectStoreNames.contains(STORE_HIGHLIGHTS)) {
          const highlightStore = db.createObjectStore(STORE_HIGHLIGHTS, { keyPath: 'id' });
          highlightStore.createIndex(HIGHLIGHTS_BY_BOOK_INDEX, 'bookId', { unique: false });
        } else {
          const highlightStore = request.transaction?.objectStore(STORE_HIGHLIGHTS);
          if (highlightStore && !highlightStore.indexNames.contains(HIGHLIGHTS_BY_BOOK_INDEX)) {
            highlightStore.createIndex(HIGHLIGHTS_BY_BOOK_INDEX, 'bookId', { unique: false });
          }
        }
        if (!db.objectStoreNames.contains(STORE_ANALYSIS_CACHE)) {
          const analysisStore = db.createObjectStore(STORE_ANALYSIS_CACHE, { keyPath: 'key' });
          analysisStore.createIndex(ANALYSIS_CACHE_BY_BOOK_INDEX, 'bookId', { unique: false });
        } else {
          const analysisStore = request.transaction?.objectStore(STORE_ANALYSIS_CACHE);
          if (analysisStore && !analysisStore.indexNames.contains(ANALYSIS_CACHE_BY_BOOK_INDEX)) {
            analysisStore.createIndex(ANALYSIS_CACHE_BY_BOOK_INDEX, 'bookId', { unique: false });
          }
        }
        if (!db.objectStoreNames.contains(STORE_AI_SETTINGS)) {
          db.createObjectStore(STORE_AI_SETTINGS, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_ILLUSTRATIONS)) {
          const illustrationStore = db.createObjectStore(STORE_ILLUSTRATIONS, { keyPath: 'id' });
          illustrationStore.createIndex(ILLUSTRATIONS_BY_BOOK_INDEX, 'bookId', { unique: false });
        } else {
          const illustrationStore = request.transaction?.objectStore(STORE_ILLUSTRATIONS);
          if (illustrationStore && !illustrationStore.indexNames.contains(ILLUSTRATIONS_BY_BOOK_INDEX)) {
            illustrationStore.createIndex(ILLUSTRATIONS_BY_BOOK_INDEX, 'bookId', { unique: false });
          }
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        dbPromise = null;
        reject(classifyStorageError(request.error, 'Could not open the local book library.'));
      };
    });

    return dbPromise;
  };

  return {
    async listBooks(): Promise<StoredBookMetadata[]> {
      try {
        const db = await openDb();
        const tx = db.transaction(STORE_BOOKS, 'readonly');
        const done = transactionComplete(tx);
        const store = tx.objectStore(STORE_BOOKS);
        const books = await requestToPromise<StoredBookMetadata[]>(store.getAll());
        await done;
        return [...books].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt || b.addedAt - a.addedAt);
      } catch (err) {
        throw classifyStorageError(err, 'Could not read saved books from browser storage.');
      }
    },

    async saveBook(input: SaveBookInput): Promise<StoredBookMetadata> {
      try {
        let normalizedBookId: string | undefined;
        if (input.id !== undefined) {
          const trimmedId = typeof input.id === 'string' ? input.id.trim() : '';
          if (trimmedId.length === 0) {
            throw new LibraryStorageError('STORAGE_ERROR', 'Could not save book: invalid book identifier.');
          }
          if (trimmedId.length > MAX_STORAGE_ID_LENGTH) {
            throw new LibraryStorageError('STORAGE_ERROR', 'Could not save book: book identifier is too long.');
          }
          normalizedBookId = trimmedId;
        }

        const db = await openDb();
        const buffer = toArrayBuffer(input.data);
        const contentHash = await computeContentHash(buffer);
        const clamped = clampSaveMetadata(input);

        const tx = db.transaction([STORE_BOOKS, STORE_BLOBS], 'readwrite');
        const done = transactionComplete(tx);
        try {
          const booksStore = tx.objectStore(STORE_BOOKS);
          const existingBooks = await requestToPromise<StoredBookMetadata[]>(booksStore.getAll());
          const now = Date.now();

          const existingById =
            normalizedBookId !== undefined ? existingBooks.find((book) => book.id === normalizedBookId) : undefined;
          const existingByHash =
            contentHash !== undefined
              ? existingBooks.find(
                  (book) => typeof book.contentHash === 'string' && book.contentHash === contentHash,
                )
              : undefined;
          const existing = existingById ?? existingByHash;

          const currentTotalBytes = existingBooks.reduce(
            (sum, book) =>
              sum + (typeof book.byteSize === 'number' && Number.isFinite(book.byteSize) ? book.byteSize : 0),
            0,
          );

          const isSameContentHash =
            existing !== undefined &&
            contentHash !== undefined &&
            typeof existing.contentHash === 'string' &&
            existing.contentHash === contentHash;

          if (!existing) {
            if (existingBooks.length + 1 > effectiveLimits.maxBookCount) {
              throw new LibraryStorageError(
                'QUOTA_EXCEEDED',
                `Your local library has reached its limit of ${effectiveLimits.maxBookCount} books. Remove an existing book to save a new one.`,
              );
            }
            if (currentTotalBytes + buffer.byteLength > effectiveLimits.maxTotalBytes) {
              throw new LibraryStorageError(
                'QUOTA_EXCEEDED',
                'Not enough library storage space to save this book. Remove an existing book to free space.',
              );
            }
          } else if (!isSameContentHash) {
            const existingBytes =
              typeof existing.byteSize === 'number' && Number.isFinite(existing.byteSize)
                ? existing.byteSize
                : 0;
            const nextTotalBytes = currentTotalBytes - existingBytes + buffer.byteLength;
            if (buffer.byteLength > existingBytes && nextTotalBytes > effectiveLimits.maxTotalBytes) {
              throw new LibraryStorageError(
                'QUOTA_EXCEEDED',
                'Not enough library storage space to save this book. Remove an existing book to free space.',
              );
            }
          }

          const existingLastOpenedAt =
            existing && typeof existing.lastOpenedAt === 'number' && Number.isFinite(existing.lastOpenedAt)
              ? existing.lastOpenedAt
              : -Infinity;

          const metadata: StoredBookMetadata = {
            id: existing ? existing.id : (normalizedBookId ?? createBookId()),
            title: clamped.title,
            ...(clamped.titleDir !== undefined ? { titleDir: clamped.titleDir } : {}),
            authors: clamped.authors,
            ...(clamped.authorDirs !== undefined ? { authorDirs: clamped.authorDirs } : {}),
            ...(clamped.language !== undefined ? { language: clamped.language } : {}),
            byteSize: buffer.byteLength,
            fileName: clamped.fileName,
            ...(contentHash !== undefined ? { contentHash } : {}),
            addedAt: existing ? existing.addedAt : now,
            lastOpenedAt: Math.max(existingLastOpenedAt, now),
          };

          booksStore.put(metadata);
          if (!isSameContentHash) {
            tx.objectStore(STORE_BLOBS).put({ id: metadata.id, data: buffer });
          }
          await done;
          return metadata;
        } catch (err) {
          done.catch(() => undefined);
          if (typeof tx.abort === 'function') {
            try {
              tx.abort();
            } catch {
              // Ignore InvalidStateError if the transaction already finished or aborted.
            }
          }
          throw err;
        }
      } catch (err) {
        throw classifyStorageError(err, 'Could not save the book to browser storage.');
      }
    },

    async getBook(id: string): Promise<StoredBookRecord | null> {
      try {
        const db = await openDb();
        const tx = db.transaction([STORE_BOOKS, STORE_BLOBS], 'readonly');
        const done = transactionComplete(tx);
        const metadataReq = tx.objectStore(STORE_BOOKS).get(id) as IDBRequest<StoredBookMetadata | undefined>;
        const blobReq = tx.objectStore(STORE_BLOBS).get(id) as IDBRequest<{ id: string; data: ArrayBuffer } | undefined>;
        const [metadata, blobRecord] = await Promise.all([
          requestToPromise(metadataReq),
          requestToPromise(blobReq),
        ]);
        await done;

        if (!metadata || !blobRecord?.data) {
          return null;
        }
        return { metadata, data: blobRecord.data };
      } catch (err) {
        throw classifyStorageError(err, 'Could not load the saved book from browser storage.');
      }
    },

    async touchBook(id: string): Promise<void> {
      try {
        const db = await openDb();
        const tx = db.transaction(STORE_BOOKS, 'readwrite');
        const done = transactionComplete(tx);
        const store = tx.objectStore(STORE_BOOKS);
        const existing = await requestToPromise<StoredBookMetadata | undefined>(
          store.get(id) as IDBRequest<StoredBookMetadata | undefined>,
        );
        if (existing) {
          const existingLastOpenedAt =
            typeof existing.lastOpenedAt === 'number' && Number.isFinite(existing.lastOpenedAt)
              ? existing.lastOpenedAt
              : -Infinity;
          store.put({ ...existing, lastOpenedAt: Math.max(existingLastOpenedAt, Date.now()) });
        }
        await done;
      } catch (err) {
        throw classifyStorageError(err, 'Could not update the book timestamp in browser storage.');
      }
    },

    async deleteBook(id: string): Promise<void> {
      try {
        const db = await openDb();
        const tx = db.transaction(
          [
            STORE_BOOKS,
            STORE_BLOBS,
            STORE_POSITIONS,
            STORE_SESSION,
            STORE_BOOKMARKS,
            STORE_HIGHLIGHTS,
            STORE_ANALYSIS_CACHE,
            STORE_ILLUSTRATIONS,
          ],
          'readwrite',
        );
        const done = transactionComplete(tx);
        tx.objectStore(STORE_BOOKS).delete(id);
        tx.objectStore(STORE_BLOBS).delete(id);
        tx.objectStore(STORE_POSITIONS).delete(id);
        const bookmarksStore = tx.objectStore(STORE_BOOKMARKS);
        const bookmarkKeys = await requestToPromise<IDBValidKey[]>(
          bookmarksStore.index(BOOKMARKS_BY_BOOK_INDEX).getAllKeys(id),
        );
        for (const key of bookmarkKeys) {
          bookmarksStore.delete(key);
        }
        const highlightsStore = tx.objectStore(STORE_HIGHLIGHTS);
        const highlightKeys = await requestToPromise<IDBValidKey[]>(
          highlightsStore.index(HIGHLIGHTS_BY_BOOK_INDEX).getAllKeys(id),
        );
        for (const key of highlightKeys) {
          highlightsStore.delete(key);
        }
        const analysisStore = tx.objectStore(STORE_ANALYSIS_CACHE);
        const analysisKeys = await requestToPromise<IDBValidKey[]>(
          analysisStore.index(ANALYSIS_CACHE_BY_BOOK_INDEX).getAllKeys(id),
        );
        for (const key of analysisKeys) {
          analysisStore.delete(key);
        }
        const illustrationsStore = tx.objectStore(STORE_ILLUSTRATIONS);
        const illustrationKeys = await requestToPromise<IDBValidKey[]>(
          illustrationsStore.index(ILLUSTRATIONS_BY_BOOK_INDEX).getAllKeys(id),
        );
        for (const key of illustrationKeys) {
          illustrationsStore.delete(key);
        }
        const sessionStore = tx.objectStore(STORE_SESSION);
        const currentSession = await requestToPromise<ActiveSessionState | undefined>(
          sessionStore.get(ACTIVE_SESSION_KEY) as IDBRequest<ActiveSessionState | undefined>,
        );
        if (currentSession?.activeBookId === id) {
          sessionStore.put({
            key: ACTIVE_SESSION_KEY,
            activeBookId: null,
            updatedAt: Date.now(),
          } satisfies ActiveSessionState);
        }
        await done;
      } catch (err) {
        throw classifyStorageError(err, 'Could not remove the book from browser storage.');
      }
    },

    async getReadingPosition(bookId: string): Promise<StoredReadingPosition | null> {
      try {
        const db = await openDb();
        const tx = db.transaction(STORE_POSITIONS, 'readonly');
        const done = transactionComplete(tx);
        const record = await requestToPromise<StoredReadingPosition | undefined>(
          tx.objectStore(STORE_POSITIONS).get(bookId) as IDBRequest<StoredReadingPosition | undefined>,
        );
        await done;
        if (!record) return null;
        const safeCfi = normalizeReadingPositionCfi(record.cfi);
        if (record.cfi === safeCfi) {
          return record;
        }
        return {
          bookId: record.bookId,
          sectionIndex: record.sectionIndex,
          characterOffset: record.characterOffset,
          ...(safeCfi !== undefined ? { cfi: safeCfi } : {}),
          updatedAt: record.updatedAt,
        };
      } catch (err) {
        throw classifyStorageError(err, 'Could not read saved reading position from browser storage.');
      }
    },

    async saveReadingPosition(position: StoredReadingPosition): Promise<void> {
      try {
        const db = await openDb();
        const tx = db.transaction([STORE_BOOKS, STORE_POSITIONS], 'readwrite');
        const done = transactionComplete(tx);
        const existingBook = await requestToPromise<StoredBookMetadata | undefined>(
          tx.objectStore(STORE_BOOKS).get(position.bookId) as IDBRequest<StoredBookMetadata | undefined>,
        );
        if (existingBook) {
          const safeCfi = normalizeReadingPositionCfi(position.cfi);
          const record: StoredReadingPosition = {
            bookId: position.bookId,
            sectionIndex: position.sectionIndex,
            characterOffset: position.characterOffset,
            ...(safeCfi !== undefined ? { cfi: safeCfi } : {}),
            updatedAt: position.updatedAt,
          };
          tx.objectStore(STORE_POSITIONS).put(record);
        }
        await done;
      } catch (err) {
        throw classifyStorageError(err, 'Could not save reading position to browser storage.');
      }
    },

    async deleteReadingPosition(bookId: string): Promise<void> {
      try {
        const db = await openDb();
        const tx = db.transaction(STORE_POSITIONS, 'readwrite');
        const done = transactionComplete(tx);
        tx.objectStore(STORE_POSITIONS).delete(bookId);
        await done;
      } catch (err) {
        throw classifyStorageError(err, 'Could not remove reading position from browser storage.');
      }
    },

    async getActiveSession(): Promise<ActiveSessionState | null> {
      try {
        const db = await openDb();
        const tx = db.transaction(STORE_SESSION, 'readonly');
        const done = transactionComplete(tx);
        const record = await requestToPromise<ActiveSessionState | undefined>(
          tx.objectStore(STORE_SESSION).get(ACTIVE_SESSION_KEY) as IDBRequest<ActiveSessionState | undefined>,
        );
        await done;
        return record ?? null;
      } catch (err) {
        throw classifyStorageError(err, 'Could not read active session from browser storage.');
      }
    },

    async setActiveSession(activeBookId: string | null, updatedAt = Date.now()): Promise<void> {
      try {
        const db = await openDb();
        const tx = db.transaction(STORE_SESSION, 'readwrite');
        const done = transactionComplete(tx);
        const record: ActiveSessionState = {
          key: ACTIVE_SESSION_KEY,
          activeBookId,
          updatedAt,
        };
        tx.objectStore(STORE_SESSION).put(record);
        await done;
      } catch (err) {
        throw classifyStorageError(err, 'Could not save active session to browser storage.');
      }
    },

    async listBookmarks(bookId: string): Promise<StoredBookmark[]> {
      try {
        const db = await openDb();
        const tx = db.transaction(STORE_BOOKMARKS, 'readonly');
        const done = transactionComplete(tx);
        const store = tx.objectStore(STORE_BOOKMARKS);
        const records = await requestToPromise<StoredBookmark[]>(
          store.index(BOOKMARKS_BY_BOOK_INDEX).getAll(bookId),
        );
        await done;
        const valid: StoredBookmark[] = [];
        for (const record of records) {
          if (!record || typeof record !== 'object') {
            continue;
          }
          const safeCfi = normalizeReadingPositionCfi(record.cfi);
          if (safeCfi === undefined) {
            continue;
          }
          valid.push(record.cfi === safeCfi ? record : { ...record, cfi: safeCfi });
        }
        return sortBookmarks(valid);
      } catch (err) {
        throw classifyStorageError(err, 'Could not read saved bookmarks from browser storage.');
      }
    },

    async saveBookmark(input: SaveBookmarkInput): Promise<StoredBookmark> {
      try {
        const record = validateAndNormalizeBookmarkInput(input);
        const db = await openDb();
        const tx = db.transaction([STORE_BOOKS, STORE_BOOKMARKS], 'readwrite');
        const done = transactionComplete(tx);
        try {
          const existingBook = await requestToPromise<StoredBookMetadata | undefined>(
            tx.objectStore(STORE_BOOKS).get(record.bookId) as IDBRequest<StoredBookMetadata | undefined>,
          );
          if (!existingBook) {
            throw new LibraryStorageError(
              'STORAGE_ERROR',
              'Could not save bookmark because the book is no longer in the library.',
            );
          }
          const bookmarksStore = tx.objectStore(STORE_BOOKMARKS);
          const existingBookmarks = await requestToPromise<StoredBookmark[]>(bookmarksStore.getAll());
          const existingRecord = existingBookmarks.find(
            (item) => item && typeof item === 'object' && item.id === record.id,
          );
          if (!existingRecord && existingBookmarks.length >= effectiveLimits.maxTotalBookmarks) {
            throw new LibraryStorageError(
              'QUOTA_EXCEEDED',
              `You have reached the limit of ${effectiveLimits.maxTotalBookmarks} saved bookmarks. Remove an existing bookmark to save a new one.`,
            );
          }
          if (!existingRecord || existingRecord.bookId !== record.bookId) {
            const bookBookmarkCount = existingBookmarks.filter(
              (item) => item && typeof item === 'object' && item.bookId === record.bookId,
            ).length;
            if (bookBookmarkCount >= effectiveLimits.maxBookmarksPerBook) {
              throw new LibraryStorageError(
                'QUOTA_EXCEEDED',
                `This book has reached its limit of ${effectiveLimits.maxBookmarksPerBook} bookmarks. Remove an existing bookmark to save a new one.`,
              );
            }
          }
          bookmarksStore.put(record);
          await done;
          return record;
        } catch (err) {
          done.catch(() => undefined);
          if (typeof tx.abort === 'function') {
            try {
              tx.abort();
            } catch {
              // Ignore InvalidStateError if the transaction already finished or aborted.
            }
          }
          throw err;
        }
      } catch (err) {
        throw classifyStorageError(err, 'Could not save bookmark to browser storage.');
      }
    },

    async deleteBookmark(id: string): Promise<void> {
      try {
        const db = await openDb();
        const tx = db.transaction(STORE_BOOKMARKS, 'readwrite');
        const done = transactionComplete(tx);
        tx.objectStore(STORE_BOOKMARKS).delete(id);
        await done;
      } catch (err) {
        throw classifyStorageError(err, 'Could not remove bookmark from browser storage.');
      }
    },

    async listHighlights(bookId: string): Promise<StoredHighlight[]> {
      try {
        const db = await openDb();
        const tx = db.transaction(STORE_HIGHLIGHTS, 'readonly');
        const done = transactionComplete(tx);
        const store = tx.objectStore(STORE_HIGHLIGHTS);
        const records = await requestToPromise<StoredHighlight[]>(
          store.index(HIGHLIGHTS_BY_BOOK_INDEX).getAll(bookId),
        );
        await done;
        const valid: StoredHighlight[] = [];
        for (const record of records) {
          if (!record || typeof record !== 'object') {
            continue;
          }
          const safeCfi = normalizeReadingPositionCfi(record.cfi);
          if (safeCfi === undefined) {
            continue;
          }
          const safeText = normalizeHighlightText(record.text);
          if (safeText.length === 0) {
            continue;
          }
          const safeNote = normalizeHighlightNote(record.note);
          const createdAt =
            typeof record.createdAt === 'number' && Number.isFinite(record.createdAt) ? record.createdAt : 0;
          const updatedAt =
            typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) ? record.updatedAt : createdAt;
          valid.push({
            ...record,
            cfi: safeCfi,
            text: safeText,
            note: safeNote,
            createdAt,
            updatedAt,
          });
        }
        return sortHighlights(valid);
      } catch (err) {
        throw classifyStorageError(err, 'Could not read saved highlights from browser storage.');
      }
    },

    async saveHighlight(input: SaveHighlightInput): Promise<StoredHighlight> {
      try {
        const record = validateAndNormalizeHighlightInput(input);
        const db = await openDb();
        const tx = db.transaction([STORE_BOOKS, STORE_HIGHLIGHTS], 'readwrite');
        const done = transactionComplete(tx);
        try {
          const existingBook = await requestToPromise<StoredBookMetadata | undefined>(
            tx.objectStore(STORE_BOOKS).get(record.bookId) as IDBRequest<StoredBookMetadata | undefined>,
          );
          if (!existingBook) {
            throw new LibraryStorageError(
              'STORAGE_ERROR',
              'Could not save highlight because the book is no longer in the library.',
            );
          }
          const highlightsStore = tx.objectStore(STORE_HIGHLIGHTS);
          const existingHighlights = await requestToPromise<StoredHighlight[]>(highlightsStore.getAll());
          const existingRecord = existingHighlights.find(
            (item) => item && typeof item === 'object' && item.id === record.id,
          );
          if (!existingRecord && existingHighlights.length >= effectiveLimits.maxTotalHighlights) {
            throw new LibraryStorageError(
              'QUOTA_EXCEEDED',
              `You have reached the limit of ${effectiveLimits.maxTotalHighlights} saved highlights. Remove an existing highlight to save a new one.`,
            );
          }
          if (!existingRecord || existingRecord.bookId !== record.bookId) {
            const bookHighlightCount = existingHighlights.filter(
              (item) => item && typeof item === 'object' && item.bookId === record.bookId,
            ).length;
            if (bookHighlightCount >= effectiveLimits.maxHighlightsPerBook) {
              throw new LibraryStorageError(
                'QUOTA_EXCEEDED',
                `This book has reached its limit of ${effectiveLimits.maxHighlightsPerBook} highlights. Remove an existing highlight to save a new one.`,
              );
            }
          }
          highlightsStore.put(record);
          await done;
          return record;
        } catch (err) {
          done.catch(() => undefined);
          if (typeof tx.abort === 'function') {
            try {
              tx.abort();
            } catch {
              // Ignore InvalidStateError if the transaction already finished or aborted.
            }
          }
          throw err;
        }
      } catch (err) {
        throw classifyStorageError(err, 'Could not save highlight to browser storage.');
      }
    },

    async deleteHighlight(id: string): Promise<void> {
      try {
        const db = await openDb();
        const tx = db.transaction(STORE_HIGHLIGHTS, 'readwrite');
        const done = transactionComplete(tx);
        tx.objectStore(STORE_HIGHLIGHTS).delete(id);
        await done;
      } catch (err) {
        throw classifyStorageError(err, 'Could not remove highlight from browser storage.');
      }
    },

    async getStoryAnalysis(
      bookId: string,
      sectionIndex: number,
      characterOffset: number,
    ): Promise<StoredStoryAnalysisEntry | null> {
      try {
        const trimmedBookId = typeof bookId === 'string' ? bookId.trim() : '';
        if (
          trimmedBookId.length === 0 ||
          trimmedBookId.length > ANALYSIS_CACHE_LIMITS.maxIdLength ||
          !Number.isInteger(sectionIndex) ||
          sectionIndex < 0 ||
          !Number.isInteger(characterOffset) ||
          characterOffset < 0
        ) {
          return null;
        }
        const key = buildStoryAnalysisCacheKey(trimmedBookId, sectionIndex, characterOffset);
        const db = await openDb();
        const tx = db.transaction(STORE_ANALYSIS_CACHE, 'readonly');
        const done = transactionComplete(tx);
        const record = await requestToPromise<StoredStoryAnalysisEntry | undefined>(
          tx.objectStore(STORE_ANALYSIS_CACHE).get(key) as IDBRequest<
            StoredStoryAnalysisEntry | undefined
          >,
        );
        await done;
        if (
          !record ||
          typeof record !== 'object' ||
          record.bookId !== trimmedBookId ||
          record.analysisVersion !== ANALYSIS_CACHE_VERSION ||
          !Array.isArray(record.characters)
        ) {
          return null;
        }
        return record;
      } catch (err) {
        throw classifyStorageError(err, 'Could not read cached story analysis from browser storage.');
      }
    },

    async saveStoryAnalysis(input: SaveStoryAnalysisInput): Promise<StoredStoryAnalysisEntry> {
      try {
        const bookId = typeof input.bookId === 'string' ? input.bookId.trim() : '';
        if (bookId.length === 0) {
          throw new LibraryStorageError('STORAGE_ERROR', 'Could not cache story analysis: missing book identifier.');
        }
        if (bookId.length > ANALYSIS_CACHE_LIMITS.maxIdLength) {
          throw new LibraryStorageError('STORAGE_ERROR', 'Could not cache story analysis: book identifier is too long.');
        }
        if (!Number.isInteger(input.sectionIndex) || input.sectionIndex < 0) {
          throw new LibraryStorageError('STORAGE_ERROR', 'Could not cache story analysis: invalid section index.');
        }
        if (!Number.isInteger(input.characterOffset) || input.characterOffset < 0) {
          throw new LibraryStorageError('STORAGE_ERROR', 'Could not cache story analysis: invalid character offset.');
        }
        if (!Number.isInteger(input.textLength) || input.textLength < 0) {
          throw new LibraryStorageError('STORAGE_ERROR', 'Could not cache story analysis: invalid text length.');
        }

        const key = buildStoryAnalysisCacheKey(bookId, input.sectionIndex, input.characterOffset);
        const updatedAt =
          typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt)
            ? input.updatedAt
            : Date.now();
        const maxEntryBytes = Math.min(
          effectiveLimits.maxAnalysisCacheEntryBytes,
          effectiveLimits.maxAnalysisCacheBytes,
        );
        const record = buildBoundedStoryAnalysisRecord(
          {
            key,
            bookId,
            sectionIndex: input.sectionIndex,
            characterOffset: input.characterOffset,
            textLength: input.textLength,
            analysisVersion: input.analysisVersion ?? ANALYSIS_CACHE_VERSION,
            updatedAt,
          },
          Array.isArray(input.characters) ? input.characters : [],
          maxEntryBytes,
          input.timeline,
        );

        const db = await openDb();
        const tx = db.transaction([STORE_BOOKS, STORE_ANALYSIS_CACHE], 'readwrite');
        const done = transactionComplete(tx);
        try {
          const existingBook = await requestToPromise<StoredBookMetadata | undefined>(
            tx.objectStore(STORE_BOOKS).get(bookId) as IDBRequest<StoredBookMetadata | undefined>,
          );
          if (existingBook) {
            const store = tx.objectStore(STORE_ANALYSIS_CACHE);
            const allEntries = await requestToPromise<unknown[]>(store.getAll());
            const keysToEvict = computeAnalysisCacheEvictions(allEntries, record, effectiveLimits);

            store.put(record);
            for (const staleKey of keysToEvict) {
              store.delete(staleKey);
            }
          }
          await done;
          return record;
        } catch (err) {
          done.catch(() => undefined);
          if (typeof tx.abort === 'function') {
            try {
              tx.abort();
            } catch {
              // Ignore InvalidStateError if the transaction already finished or aborted.
            }
          }
          throw err;
        }
      } catch (err) {
        throw classifyStorageError(err, 'Could not cache story analysis in browser storage.');
      }
    },

    async deleteStoryAnalysisForBook(bookId: string): Promise<void> {
      try {
        const db = await openDb();
        const tx = db.transaction(STORE_ANALYSIS_CACHE, 'readwrite');
        const done = transactionComplete(tx);
        const analysisStore = tx.objectStore(STORE_ANALYSIS_CACHE);
        const keys = await requestToPromise<IDBValidKey[]>(
          analysisStore.index(ANALYSIS_CACHE_BY_BOOK_INDEX).getAllKeys(bookId),
        );
        for (const key of keys) {
          analysisStore.delete(key);
        }
        await done;
      } catch (err) {
        throw classifyStorageError(err, 'Could not remove cached story analysis from browser storage.');
      }
    },

    async getAiChapterCache(
      bookId: string,
      sectionIndex: number,
      configTag?: string,
    ): Promise<StoredAiChapterCacheEntry | null> {
      try {
        const trimmedBookId = typeof bookId === 'string' ? bookId.trim() : '';
        if (
          trimmedBookId.length === 0 ||
          trimmedBookId.length > ANALYSIS_CACHE_LIMITS.maxIdLength ||
          !Number.isInteger(sectionIndex) ||
          sectionIndex < 0
        ) {
          return null;
        }
        const key = buildAiChapterCacheKey(trimmedBookId, sectionIndex, configTag);
        const db = await openDb();
        const tx = db.transaction(STORE_ANALYSIS_CACHE, 'readonly');
        const done = transactionComplete(tx);
        const record = await requestToPromise<StoredAiChapterCacheEntry | undefined>(
          tx.objectStore(STORE_ANALYSIS_CACHE).get(key) as IDBRequest<
            StoredAiChapterCacheEntry | undefined
          >,
        );
        await done;
        if (
          !record ||
          typeof record !== 'object' ||
          record.recordKind !== 'ai-chapter' ||
          record.bookId !== trimmedBookId ||
          typeof record.requestKey !== 'string' ||
          !record.response ||
          record.response.source !== 'ai'
        ) {
          return null;
        }
        return record;
      } catch (err) {
        throw classifyStorageError(err, 'Could not read cached AI chapter analysis from browser storage.');
      }
    },

    async saveAiChapterCache(input: SaveAiChapterCacheInput): Promise<StoredAiChapterCacheEntry> {
      try {
        const bookId = typeof input.bookId === 'string' ? input.bookId.trim() : '';
        if (bookId.length === 0 || bookId.length > AI_CHAPTER_CACHE_LIMITS.maxIdLength) {
          throw new LibraryStorageError('STORAGE_ERROR', 'Could not cache AI chapter analysis: invalid book identifier.');
        }
        if (!Number.isInteger(input.sectionIndex) || input.sectionIndex < 0) {
          throw new LibraryStorageError('STORAGE_ERROR', 'Could not cache AI chapter analysis: invalid section index.');
        }
        const requestKey =
          typeof input.requestKey === 'string'
            ? clampMetadataString(input.requestKey, AI_CHAPTER_CACHE_LIMITS.maxRequestKeyLength)
            : '';
        if (requestKey.length === 0) {
          throw new LibraryStorageError('STORAGE_ERROR', 'Could not cache AI chapter analysis: missing request key.');
        }
        if (!input.response || typeof input.response !== 'object') {
          throw new LibraryStorageError('STORAGE_ERROR', 'Could not cache AI chapter analysis: missing response.');
        }
        const updatedAt =
          typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt)
            ? input.updatedAt
            : Date.now();
        const maxEntryBytes = Math.min(
          effectiveLimits.maxAnalysisCacheEntryBytes,
          effectiveLimits.maxAnalysisCacheBytes,
        );
        const normalizedConfigTag =
          typeof input.configTag === 'string'
            ? clampMetadataString(input.configTag, AI_CHAPTER_CACHE_LIMITS.maxConfigTagLength)
            : '';
        const record = buildBoundedAiChapterCacheRecord(
          {
            key: buildAiChapterCacheKey(bookId, input.sectionIndex, normalizedConfigTag),
            recordKind: 'ai-chapter',
            bookId,
            sectionIndex: input.sectionIndex,
            ...(normalizedConfigTag.length > 0 ? { configTag: normalizedConfigTag } : {}),
            requestKey,
            updatedAt,
          },
          input.response,
          maxEntryBytes,
        );

        const db = await openDb();
        const tx = db.transaction([STORE_BOOKS, STORE_ANALYSIS_CACHE], 'readwrite');
        const done = transactionComplete(tx);
        try {
          const existingBook = await requestToPromise<StoredBookMetadata | undefined>(
            tx.objectStore(STORE_BOOKS).get(bookId) as IDBRequest<StoredBookMetadata | undefined>,
          );
          if (existingBook) {
            const store = tx.objectStore(STORE_ANALYSIS_CACHE);
            const allEntries = await requestToPromise<unknown[]>(store.getAll());
            const keysToEvict = computeAnalysisCacheEvictions(allEntries, record, effectiveLimits);

            store.put(record);
            for (const staleKey of keysToEvict) {
              store.delete(staleKey);
            }
          }
          await done;
          return record;
        } catch (err) {
          done.catch(() => undefined);
          if (typeof tx.abort === 'function') {
            try {
              tx.abort();
            } catch {
              // Ignore InvalidStateError if the transaction already finished or aborted.
            }
          }
          throw err;
        }
      } catch (err) {
        throw classifyStorageError(err, 'Could not cache AI chapter analysis in browser storage.');
      }
    },

    async getAiCorrections(bookId: string): Promise<StoredAiBookCorrections | null> {
      try {
        const trimmedBookId = typeof bookId === 'string' ? bookId.trim() : '';
        if (trimmedBookId.length === 0 || trimmedBookId.length > ANALYSIS_CACHE_LIMITS.maxIdLength) {
          return null;
        }
        const key = buildAiCorrectionsKey(trimmedBookId);
        const db = await openDb();
        const tx = db.transaction(STORE_ANALYSIS_CACHE, 'readonly');
        const done = transactionComplete(tx);
        const record = await requestToPromise<StoredAiBookCorrections | undefined>(
          tx.objectStore(STORE_ANALYSIS_CACHE).get(key) as IDBRequest<
            StoredAiBookCorrections | undefined
          >,
        );
        await done;
        if (
          !record ||
          typeof record !== 'object' ||
          record.recordKind !== 'ai-corrections' ||
          record.bookId !== trimmedBookId
        ) {
          return null;
        }
        return {
          key: record.key,
          recordKind: 'ai-corrections',
          bookId: trimmedBookId,
          descriptions: record.descriptions && typeof record.descriptions === 'object' ? { ...record.descriptions } : {},
          removedCharacterIds: Array.isArray(record.removedCharacterIds) ? [...record.removedCharacterIds] : [],
          renamedCharacters:
            record.renamedCharacters && typeof record.renamedCharacters === 'object'
              ? { ...record.renamedCharacters }
              : {},
          undoneMergeIds: Array.isArray(record.undoneMergeIds) ? [...record.undoneMergeIds] : [],
          relations: record.relations && typeof record.relations === 'object' ? { ...record.relations } : {},
          updatedAt: typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) ? record.updatedAt : 0,
        };
      } catch (err) {
        throw classifyStorageError(err, 'Could not read AI corrections from browser storage.');
      }
    },

    async saveAiCorrections(input: SaveAiBookCorrectionsInput): Promise<StoredAiBookCorrections> {
      try {
        const bookId = typeof input.bookId === 'string' ? input.bookId.trim() : '';
        if (bookId.length === 0 || bookId.length > AI_CORRECTIONS_LIMITS.maxIdLength) {
          throw new LibraryStorageError('STORAGE_ERROR', 'Could not save AI corrections: invalid book identifier.');
        }
        const updatedAt =
          typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt)
            ? input.updatedAt
            : Date.now();
        const record = normalizeAndValidateAiCorrections(input, bookId, updatedAt);
        const recordBytes = estimateSerializedBytes(record);
        if (recordBytes > effectiveLimits.maxAiCorrectionsBytesPerBook) {
          throw new LibraryStorageError(
            'QUOTA_EXCEEDED',
            'Saved AI corrections for this book have reached the browser storage limit. Remove some existing corrections to save new changes.',
          );
        }
        if (recordBytes > effectiveLimits.maxTotalAiCorrectionsBytes) {
          throw new LibraryStorageError(
            'QUOTA_EXCEEDED',
            'Saved AI corrections have reached the browser storage limit. Remove some existing corrections or delete unused books to free space.',
          );
        }

        const db = await openDb();
        const tx = db.transaction([STORE_BOOKS, STORE_ANALYSIS_CACHE], 'readwrite');
        const done = transactionComplete(tx);
        try {
          const existingBook = await requestToPromise<StoredBookMetadata | undefined>(
            tx.objectStore(STORE_BOOKS).get(bookId) as IDBRequest<StoredBookMetadata | undefined>,
          );
          if (existingBook) {
            const store = tx.objectStore(STORE_ANALYSIS_CACHE);
            const allEntries = await requestToPromise<unknown[]>(store.getAll());
            let otherCorrectionsBytes = 0;
            for (const entry of allEntries) {
              if (isAiCorrectionsEntry(entry) && entry.key !== record.key) {
                otherCorrectionsBytes += estimateSerializedBytes(entry);
              }
            }
            if (otherCorrectionsBytes + recordBytes > effectiveLimits.maxTotalAiCorrectionsBytes) {
              throw new LibraryStorageError(
                'QUOTA_EXCEEDED',
                'Saved AI corrections have reached the browser storage limit. Remove some existing corrections or delete unused books to free space.',
              );
            }
            store.put(record);
          }
          await done;
          return record;
        } catch (err) {
          done.catch(() => undefined);
          if (typeof tx.abort === 'function') {
            try {
              tx.abort();
            } catch {
              // Ignore InvalidStateError if the transaction already finished or aborted.
            }
          }
          throw err;
        }
      } catch (err) {
        throw classifyStorageError(err, 'Could not save AI corrections to browser storage.');
      }
    },

    async getAiSettings(): Promise<StoredAiSettings | null> {
      try {
        const db = await openDb();
        const tx = db.transaction(STORE_AI_SETTINGS, 'readonly');
        const done = transactionComplete(tx);
        const record = await requestToPromise<Record<string, unknown> | undefined>(
          tx.objectStore(STORE_AI_SETTINGS).get(AI_SETTINGS_KEY) as IDBRequest<
            Record<string, unknown> | undefined
          >,
        );
        await done;
        if (!record || typeof record !== 'object') {
          return null;
        }
        const provider = normalizeAiProvider(record.provider);
        const apiKeys = extractStoredTextAiApiKeys(record, provider);
        const customBaseUrl = normalizeCustomBaseUrl(record.customBaseUrl);
        const customApiKeys = normalizeCustomApiKeys(record.customApiKeys);
        const customAcknowledgedOrigins = normalizeCustomAcknowledgedOrigins(
          record.customAcknowledgedOrigins,
        );
        const apiKey =
          provider === 'custom'
            ? resolveApiKeyForOrigin(customApiKeys, customBaseUrl)
            : (apiKeys[provider] ?? null);
        const models = extractStoredTextAiModels(record, provider);
        const model = models[provider] ?? normalizeAiModel(record.model);
        const customValidated =
          provider === 'custom' ? validateAndNormalizeCustomBaseUrl(customBaseUrl) : null;
        const canEnable =
          provider === 'custom'
            ? customValidated !== null &&
              customValidated.ok &&
              customAcknowledgedOrigins.includes(customValidated.origin)
            : !providerRequiresApiKey(provider) || apiKey !== null;
        const enabled = canEnable && record.enabled === true;
        const localHost =
          record.localHost !== undefined ? normalizeLocalAiHost(record.localHost) : undefined;
        const localPort =
          record.localPort !== undefined ? normalizeLocalAiPort(record.localPort) : undefined;
        const updatedAt =
          typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) ? record.updatedAt : 0;
        return {
          key: AI_SETTINGS_KEY,
          enabled,
          provider,
          apiKey,
          apiKeys,
          ...(model !== undefined ? { model } : {}),
          ...(Object.keys(models).length > 0 ? { models } : {}),
          ...(localHost !== undefined ? { localHost } : {}),
          ...(localPort !== undefined ? { localPort } : {}),
          ...(customBaseUrl !== undefined ? { customBaseUrl } : {}),
          ...(Object.keys(customApiKeys).length > 0 ? { customApiKeys } : {}),
          ...(customAcknowledgedOrigins.length > 0 ? { customAcknowledgedOrigins } : {}),
          updatedAt,
        };
      } catch (err) {
        throw classifyStorageError(err, 'Could not read AI settings from browser storage.');
      }
    },

    async saveAiSettings(input: SaveAiSettingsInput): Promise<StoredAiSettings> {
      try {
        const provider = normalizeAiProvider(input.provider);
        const updatedAt =
          typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt) ? input.updatedAt : Date.now();
        const db = await openDb();
        const tx = db.transaction(STORE_AI_SETTINGS, 'readwrite');
        const done = transactionComplete(tx);
        const store = tx.objectStore(STORE_AI_SETTINGS);

        const existing = await requestToPromise<Record<string, unknown> | undefined>(
          store.get(AI_SETTINGS_KEY) as IDBRequest<Record<string, unknown> | undefined>,
        );

        let apiKeys: Partial<Record<SelectableAiProviderId, string>>;
        if (input.apiKeys !== undefined) {
          apiKeys = normalizeTextAiApiKeys(input.apiKeys);
        } else if (existing && typeof existing === 'object') {
          const existingProvider = normalizeAiProvider(existing.provider);
          apiKeys = extractStoredTextAiApiKeys(existing, existingProvider);
        } else {
          apiKeys = {};
        }

        let customBaseUrl: string | undefined;
        if (input.customBaseUrl !== undefined) {
          customBaseUrl =
            input.customBaseUrl === null ? undefined : normalizeCustomBaseUrl(input.customBaseUrl);
        } else if (existing && typeof existing === 'object') {
          customBaseUrl = normalizeCustomBaseUrl(existing.customBaseUrl);
        } else {
          customBaseUrl = undefined;
        }

        let customApiKeys: Record<string, string>;
        if (input.customApiKeys !== undefined) {
          customApiKeys = normalizeCustomApiKeys(input.customApiKeys);
        } else if (existing && typeof existing === 'object') {
          customApiKeys = normalizeCustomApiKeys(existing.customApiKeys);
        } else {
          customApiKeys = {};
        }

        let customAcknowledgedOrigins: string[];
        if (input.customAcknowledgedOrigins !== undefined) {
          customAcknowledgedOrigins = normalizeCustomAcknowledgedOrigins(
            input.customAcknowledgedOrigins,
          );
        } else if (existing && typeof existing === 'object') {
          customAcknowledgedOrigins = normalizeCustomAcknowledgedOrigins(
            existing.customAcknowledgedOrigins,
          );
        } else {
          customAcknowledgedOrigins = [];
        }

        if (input.apiKey !== undefined) {
          const normalizedKey = normalizeAiApiKey(input.apiKey);
          if (provider === 'custom') {
            const validatedCustom = validateAndNormalizeCustomBaseUrl(customBaseUrl);
            if (validatedCustom.ok) {
              if (normalizedKey !== null) {
                if (!Object.prototype.hasOwnProperty.call(customApiKeys, validatedCustom.origin)) {
                  const existingOrigins = Object.keys(customApiKeys);
                  while (existingOrigins.length >= AI_SETTINGS_LIMITS.maxCustomApiKeys) {
                    const oldestOrigin = existingOrigins.shift();
                    if (oldestOrigin !== undefined) {
                      delete customApiKeys[oldestOrigin];
                    }
                  }
                }
                customApiKeys[validatedCustom.origin] = normalizedKey;
              } else {
                delete customApiKeys[validatedCustom.origin];
              }
            }
          } else if (normalizedKey !== null) {
            apiKeys[provider] = normalizedKey;
          } else {
            delete apiKeys[provider];
          }
        }

        let models: Partial<Record<SelectableAiProviderId, string>>;
        if (input.models !== undefined) {
          models = normalizeTextAiModels(input.models);
        } else if (existing && typeof existing === 'object') {
          const existingProvider = normalizeAiProvider(existing.provider);
          models = extractStoredTextAiModels(existing, existingProvider);
        } else {
          models = {};
        }

        if (input.model !== undefined) {
          const normalizedModel = normalizeAiModel(input.model);
          if (normalizedModel !== undefined) {
            models[provider] = normalizedModel;
          } else {
            delete models[provider];
          }
        }

        const apiKey =
          provider === 'custom'
            ? resolveApiKeyForOrigin(customApiKeys, customBaseUrl)
            : (apiKeys[provider] ?? null);
        const model = models[provider];
        const validatedCustom =
          provider === 'custom' ? validateAndNormalizeCustomBaseUrl(customBaseUrl) : null;
        const canEnable =
          provider === 'custom'
            ? validatedCustom !== null &&
              validatedCustom.ok &&
              customAcknowledgedOrigins.includes(validatedCustom.origin)
            : !providerRequiresApiKey(provider) || apiKey !== null;
        const enabled = canEnable && input.enabled === true;

        const localHost =
          input.localHost !== undefined
            ? normalizeLocalAiHost(input.localHost)
            : existing && typeof existing === 'object' && existing.localHost !== undefined
              ? normalizeLocalAiHost(existing.localHost)
              : undefined;
        const localPort =
          input.localPort !== undefined
            ? normalizeLocalAiPort(input.localPort)
            : existing && typeof existing === 'object' && existing.localPort !== undefined
              ? normalizeLocalAiPort(existing.localPort)
              : undefined;

        const record: StoredAiSettings = {
          key: AI_SETTINGS_KEY,
          enabled,
          provider,
          apiKey,
          apiKeys,
          ...(model !== undefined ? { model } : {}),
          ...(Object.keys(models).length > 0 ? { models } : {}),
          ...(localHost !== undefined ? { localHost } : {}),
          ...(localPort !== undefined ? { localPort } : {}),
          ...(customBaseUrl !== undefined ? { customBaseUrl } : {}),
          ...(Object.keys(customApiKeys).length > 0 ? { customApiKeys } : {}),
          ...(customAcknowledgedOrigins.length > 0 ? { customAcknowledgedOrigins } : {}),
          updatedAt,
        };

        store.put(record);
        await done;
        return record;
      } catch (err) {
        throw classifyStorageError(err, 'Could not save AI settings to browser storage.');
      }
    },

    async clearAiSettings(): Promise<void> {
      try {
        const db = await openDb();
        const tx = db.transaction(STORE_AI_SETTINGS, 'readwrite');
        const done = transactionComplete(tx);
        tx.objectStore(STORE_AI_SETTINGS).delete(AI_SETTINGS_KEY);
        await done;
      } catch (err) {
        throw classifyStorageError(err, 'Could not remove AI settings from browser storage.');
      }
    },

    async getIllustrationSettings(): Promise<StoredIllustrationSettings | null> {
      try {
        const db = await openDb();
        const tx = db.transaction(STORE_AI_SETTINGS, 'readonly');
        const done = transactionComplete(tx);
        const record = await requestToPromise<Record<string, unknown> | undefined>(
          tx.objectStore(STORE_AI_SETTINGS).get(ILLUSTRATION_SETTINGS_KEY) as IDBRequest<
            Record<string, unknown> | undefined
          >,
        );
        await done;
        if (!record || typeof record !== 'object') {
          return null;
        }
        const provider = normalizeImageProvider(record.provider);
        const model = normalizeSelectableImageModel(provider, record.model);
        const apiKeys = extractStoredIllustrationApiKeys(record, provider);
        const apiKey = apiKeys[provider] ?? null;
        const enabled = apiKey !== null && record.enabled === true;
        const updatedAt =
          typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) ? record.updatedAt : 0;
        return {
          key: ILLUSTRATION_SETTINGS_KEY,
          enabled,
          provider,
          model,
          apiKey,
          apiKeys,
          updatedAt,
        };
      } catch (err) {
        throw classifyStorageError(err, 'Could not read illustration settings from browser storage.');
      }
    },

    async saveIllustrationSettings(
      input: SaveIllustrationSettingsInput,
    ): Promise<StoredIllustrationSettings> {
      try {
        const provider = normalizeImageProvider(input.provider);
        const model = normalizeSelectableImageModel(provider, input.model);
        const updatedAt =
          typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt) ? input.updatedAt : Date.now();
        const db = await openDb();
        const tx = db.transaction(STORE_AI_SETTINGS, 'readwrite');
        const done = transactionComplete(tx);
        const store = tx.objectStore(STORE_AI_SETTINGS);

        let apiKeys: Partial<Record<SelectableImageProviderId, string>>;
        if (input.apiKeys !== undefined) {
          apiKeys = normalizeIllustrationApiKeys(input.apiKeys);
        } else {
          const existing = await requestToPromise<Record<string, unknown> | undefined>(
            store.get(ILLUSTRATION_SETTINGS_KEY) as IDBRequest<Record<string, unknown> | undefined>,
          );
          if (existing && typeof existing === 'object') {
            const existingProvider = normalizeImageProvider(existing.provider);
            apiKeys = extractStoredIllustrationApiKeys(existing, existingProvider);
          } else {
            apiKeys = {};
          }
        }

        if (input.apiKey !== undefined) {
          const normalizedKey = normalizeAiApiKey(input.apiKey);
          if (normalizedKey !== null) {
            apiKeys[provider] = normalizedKey;
          } else {
            delete apiKeys[provider];
          }
        }

        const apiKey = apiKeys[provider] ?? null;
        const enabled = apiKey !== null && input.enabled === true;
        const record: StoredIllustrationSettings = {
          key: ILLUSTRATION_SETTINGS_KEY,
          enabled,
          provider,
          model,
          apiKey,
          apiKeys,
          updatedAt,
        };
        store.put(record);
        await done;
        return record;
      } catch (err) {
        throw classifyStorageError(err, 'Could not save illustration settings to browser storage.');
      }
    },

    async clearIllustrationSettings(): Promise<void> {
      try {
        const db = await openDb();
        const tx = db.transaction(STORE_AI_SETTINGS, 'readwrite');
        const done = transactionComplete(tx);
        tx.objectStore(STORE_AI_SETTINGS).delete(ILLUSTRATION_SETTINGS_KEY);
        await done;
      } catch (err) {
        throw classifyStorageError(err, 'Could not remove illustration settings from browser storage.');
      }
    },

    async listIllustrations(bookId: string): Promise<StoredSceneIllustration[]> {
      try {
        const db = await openDb();
        const tx = db.transaction(STORE_ILLUSTRATIONS, 'readonly');
        const done = transactionComplete(tx);
        const store = tx.objectStore(STORE_ILLUSTRATIONS);
        const records = await requestToPromise<StoredSceneIllustration[]>(
          store.index(ILLUSTRATIONS_BY_BOOK_INDEX).getAll(bookId),
        );
        await done;
        const valid: StoredSceneIllustration[] = [];
        for (const record of records) {
          if (!record || typeof record !== 'object') {
            continue;
          }
          if (
            !(record.imageData instanceof ArrayBuffer) ||
            record.imageData.byteLength === 0 ||
            record.imageData.byteLength > effectiveLimits.maxIllustrationBytes
          ) {
            continue;
          }
          if (!isSceneIllustrationMimeType(record.mimeType)) {
            continue;
          }
          if (!matchesIllustrationMagicBytes(new Uint8Array(record.imageData), record.mimeType)) {
            continue;
          }
          const altText = normalizeIllustrationText(record.altText, ILLUSTRATION_LIMITS.maxAltTextLength);
          if (altText.length === 0) {
            continue;
          }
          const safeCfi = normalizeReadingPositionCfi(record.cfi);
          valid.push({
            ...record,
            ...(safeCfi !== undefined ? { cfi: safeCfi } : {}),
            altText,
            source: 'ai',
          });
        }
        return sortIllustrations(valid);
      } catch (err) {
        throw classifyStorageError(err, 'Could not read saved scene illustrations from browser storage.');
      }
    },

    async saveIllustration(input: SaveSceneIllustrationInput): Promise<StoredSceneIllustration> {
      try {
        const record = validateAndNormalizeIllustrationInput(input, effectiveLimits.maxIllustrationBytes);
        const db = await openDb();
        const tx = db.transaction([STORE_BOOKS, STORE_ILLUSTRATIONS], 'readwrite');
        const done = transactionComplete(tx);
        try {
          const existingBook = await requestToPromise<StoredBookMetadata | undefined>(
            tx.objectStore(STORE_BOOKS).get(record.bookId) as IDBRequest<StoredBookMetadata | undefined>,
          );
          if (!existingBook) {
            throw new LibraryStorageError(
              'STORAGE_ERROR',
              'Could not save scene illustration because the book is no longer in the library.',
            );
          }
          const store = tx.objectStore(STORE_ILLUSTRATIONS);
          const allIllustrations = await requestToPromise<StoredSceneIllustration[]>(store.getAll());
          const existingRecord = allIllustrations.find(
            (item) => item && typeof item === 'object' && item.id === record.id,
          );
          if (!existingRecord && allIllustrations.length >= effectiveLimits.maxTotalIllustrations) {
            throw new LibraryStorageError(
              'QUOTA_EXCEEDED',
              `You have reached the limit of ${effectiveLimits.maxTotalIllustrations} saved illustrations. Remove an existing illustration to save a new one.`,
            );
          }
          if (!existingRecord || existingRecord.bookId !== record.bookId) {
            const bookCount = allIllustrations.filter(
              (item) => item && typeof item === 'object' && item.bookId === record.bookId,
            ).length;
            if (bookCount >= effectiveLimits.maxIllustrationsPerBook) {
              throw new LibraryStorageError(
                'QUOTA_EXCEEDED',
                `This book has reached its limit of ${effectiveLimits.maxIllustrationsPerBook} illustrations. Remove an existing illustration to save a new one.`,
              );
            }
          }
          const existingBytes = allIllustrations.reduce(
            (sum, item) =>
              sum +
              (item && item.id !== record.id && item.imageData instanceof ArrayBuffer
                ? item.imageData.byteLength
                : 0),
            0,
          );
          if (existingBytes + record.imageData.byteLength > effectiveLimits.maxTotalIllustrationBytes) {
            throw new LibraryStorageError(
              'QUOTA_EXCEEDED',
              'Not enough browser storage space to save this scene illustration. Remove an existing illustration first.',
            );
          }
          store.put(record);
          await done;
          return record;
        } catch (err) {
          done.catch(() => undefined);
          if (typeof tx.abort === 'function') {
            try {
              tx.abort();
            } catch {
              // Ignore InvalidStateError if the transaction already finished or aborted.
            }
          }
          throw err;
        }
      } catch (err) {
        throw classifyStorageError(err, 'Could not save scene illustration to browser storage.');
      }
    },

    async deleteIllustration(id: string): Promise<void> {
      try {
        const db = await openDb();
        const tx = db.transaction(STORE_ILLUSTRATIONS, 'readwrite');
        const done = transactionComplete(tx);
        tx.objectStore(STORE_ILLUSTRATIONS).delete(id);
        await done;
      } catch (err) {
        throw classifyStorageError(err, 'Could not remove scene illustration from browser storage.');
      }
    },

    async pruneOrphanedRecords(): Promise<void> {
      try {
        const db = await openDb();
        const tx = db.transaction(
          [
            STORE_BOOKS,
            STORE_BLOBS,
            STORE_POSITIONS,
            STORE_BOOKMARKS,
            STORE_HIGHLIGHTS,
            STORE_ANALYSIS_CACHE,
            STORE_ILLUSTRATIONS,
          ],
          'readwrite',
        );
        const done = transactionComplete(tx);
        const booksStore = tx.objectStore(STORE_BOOKS);
        const blobsStore = tx.objectStore(STORE_BLOBS);
        const positionsStore = tx.objectStore(STORE_POSITIONS);
        const bookmarksStore = tx.objectStore(STORE_BOOKMARKS);
        const highlightsStore = tx.objectStore(STORE_HIGHLIGHTS);
        const analysisStore = tx.objectStore(STORE_ANALYSIS_CACHE);
        const illustrationsStore = tx.objectStore(STORE_ILLUSTRATIONS);

        const books = await requestToPromise<StoredBookMetadata[]>(booksStore.getAll());
        const validBookIds = new Set(books.map((book) => book.id));

        const blobKeys = await requestToPromise<IDBValidKey[]>(blobsStore.getAllKeys());
        for (const key of blobKeys) {
          if (key !== null && key !== undefined && (typeof key !== 'string' || !validBookIds.has(key))) {
            blobsStore.delete(key);
          }
        }

        const positions = await requestToPromise<StoredReadingPosition[]>(positionsStore.getAll());
        for (const pos of positions) {
          if (pos && typeof pos.bookId === 'string' && !validBookIds.has(pos.bookId)) {
            positionsStore.delete(pos.bookId);
          }
        }

        const bookmarks = await requestToPromise<StoredBookmark[]>(bookmarksStore.getAll());
        for (const bookmark of bookmarks) {
          if (
            bookmark &&
            typeof bookmark.id === 'string' &&
            (typeof bookmark.bookId !== 'string' || !validBookIds.has(bookmark.bookId))
          ) {
            bookmarksStore.delete(bookmark.id);
          }
        }

        const highlights = await requestToPromise<StoredHighlight[]>(highlightsStore.getAll());
        for (const highlight of highlights) {
          if (
            highlight &&
            typeof highlight.id === 'string' &&
            (typeof highlight.bookId !== 'string' || !validBookIds.has(highlight.bookId))
          ) {
            highlightsStore.delete(highlight.id);
          }
        }

        const analysisEntries = await requestToPromise<StoredStoryAnalysisEntry[]>(analysisStore.getAll());
        for (const entry of analysisEntries) {
          if (
            entry &&
            typeof entry.key === 'string' &&
            (typeof entry.bookId !== 'string' || !validBookIds.has(entry.bookId))
          ) {
            analysisStore.delete(entry.key);
          }
        }

        const illustrations = await requestToPromise<StoredSceneIllustration[]>(illustrationsStore.getAll());
        for (const illustration of illustrations) {
          if (
            illustration &&
            typeof illustration.id === 'string' &&
            (typeof illustration.bookId !== 'string' || !validBookIds.has(illustration.bookId))
          ) {
            illustrationsStore.delete(illustration.id);
          }
        }

        await done;
      } catch (err) {
        throw classifyStorageError(err, 'Could not prune orphaned records from browser storage.');
      }
    },
  };
}
