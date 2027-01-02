// Chapter-by-chapter PDNC AI evaluation and recorded-fixture management.
// Imports Katha's pure TypeScript analysis and AI story-refinement modules directly
// via Node 22 native type-stripping (zero build step, zero runtime dependencies).
//
// No-spoiler invariant: for every chapter, only `novelText.slice(0, chapter.endOffset)`
// is ever analyzed or sent to an AiProvider.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { analyzeStory } from '../src/analysis/index.ts';
import { buildRelationshipMap } from '../src/analysis/relationship-map.ts';
import {
  computeAiRequestKey,
  createFixtureAiProvider,
  validateAiStoryAnalysisResponse,
} from '../src/ai/fixture-provider.ts';
import { isSelectableAiProviderId } from '../src/ai/text-provider-catalog.ts';
import {
  buildChapterAiAnalysisRequest,
  getTargetAddresseeQuotationsForAi,
  getTargetQuotationsForAi,
  mergeAiAnalysisWithRules,
  validateAndFilterAiResponse,
} from '../src/ai/story-refinement.ts';
import { HELD_OUT_NOVEL_SLUGS } from './check-pdnc-leakage.mjs';

export const DEFAULT_PDNC_FIXTURES_DIR = 'scores/fixtures/pdnc';
export const DEFAULT_MAX_CHAPTER_CHARS = 30_000;
export const PDNC_FIXTURE_SCHEMA_VERSION = 1;

const HELD_OUT_SET = new Set(HELD_OUT_NOVEL_SLUGS);

// Generic literary chapter/part/book/letter/stave/section or standalone Roman numeral heading.
const CHAPTER_HEADING_RE =
  /^(?:[ \t]*(?:CHAPTER|Chapter|BOOK|Book|PART|Part|LETTER|Letter|STAVE|Stave|SECTION|Section)[ \t]+(?:[IVXLCDM]+|\d+|[A-Z][a-z]+)\b.*|[ \t]*[IVXLCDM]+\.?[ \t]*)$/gm;

const SECRET_PATTERNS = [
  /sk-ant-[A-Za-z0-9_-]{6,}/i,
  /sk-proj-[A-Za-z0-9_-]{6,}/i,
  /sk-or-v1-[A-Za-z0-9_-]{6,}/i,
  /AIza[0-9A-Za-z_-]{20,}/,
  /gsk_[A-Za-z0-9_-]{12,}/,
  /xai-[A-Za-z0-9_-]{12,}/,
  /\bx-api-key\b/i,
  /\bx-goog-api-key\b/i,
  /\bAuthorization\s*:\s*Bearer\s+\S+/i,
  /\b(?:ANTHROPIC|OPENAI|GEMINI|GOOGLE|OPENROUTER|GROQ|MISTRAL|DEEPSEEK|XAI|TOGETHER)_API_KEY\b/,
];

function normalizeEntityName(name) {
  return String(name ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function roundScore(numerator, denominator) {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator < 0) {
    throw new Error(`Invalid score ratio: ${numerator} / ${denominator}`);
  }
  if (denominator === 0) return 0;
  return Math.round((numerator / denominator) * 1e6) / 1e6;
}

/**
 * Verifies that a serialized fixture payload contains no API keys or secret headers.
 */
export function assertFixtureContainsNoSecrets(serializedText, apiKey = null) {
  if (typeof serializedText !== 'string') {
    throw new Error('Fixture payload must be a string.');
  }
  const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (trimmedKey.length > 0 && serializedText.includes(trimmedKey)) {
    throw new Error('Refusing to write or load AI fixture: detected live API key in payload.');
  }
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(serializedText)) {
      throw new Error(
        `Refusing to write or load AI fixture: detected secret or API key pattern (${pattern}).`,
      );
    }
  }
}

function collectFilesRecursively(targetPath, out) {
  const stats = statSync(targetPath);
  if (stats.isDirectory()) {
    const entries = readdirSync(targetPath, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      collectFilesRecursively(join(targetPath, entry.name), out);
    }
  } else if (stats.isFile()) {
    out.push(targetPath);
  }
}

/**
 * Runs `assertFixtureContainsNoSecrets` over every file in the given file or
 * directory paths and throws immediately if any file fails the check.
 */
export function verifyFilesContainNoSecrets(targets, options = {}) {
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new Error('verifyFilesContainNoSecrets requires at least one file or directory path.');
  }

  const cwd = options.cwd ?? process.cwd();
  const apiKey = options.apiKey ?? null;
  const files = [];

  for (const target of targets) {
    const fullPath = resolve(cwd, target);
    if (!existsSync(fullPath)) {
      throw new Error(`Cannot verify secrets: path not found "${target}".`);
    }
    collectFilesRecursively(fullPath, files);
  }

  if (files.length === 0) {
    throw new Error('Cannot verify secrets: no files found in the specified paths.');
  }

  for (const filePath of files) {
    const content = readFileSync(filePath, 'utf8');
    try {
      assertFixtureContainsNoSecrets(content, apiKey);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`${filePath}: ${reason}`);
    }
  }

  return { filesChecked: files };
}

/**
 * Builds a deterministic fixture identifier keyed by novel slug, chapter number,
 * and request hash (`computeAiRequestKey`).
 */
export function buildPdncFixtureId(slug, chapterNumber, requestKey) {
  const padded = String(chapterNumber).padStart(3, '0');
  return `${slug}:ch-${padded}:${requestKey}`;
}

/**
 * Splits a long slice `[start, end]` into paragraph-aligned chunks <= `maxChars`.
 */
function splitRangeByParagraphs(text, start, end, maxChars) {
  if (end - start <= maxChars) {
    return [{ startOffset: start, endOffset: end }];
  }

  const ranges = [];
  let cursor = start;
  while (cursor < end) {
    if (end - cursor <= maxChars) {
      ranges.push({ startOffset: cursor, endOffset: end });
      break;
    }

    const limit = cursor + maxChars;
    const windowText = text.slice(cursor, limit);
    let splitAt = -1;

    // Prefer splitting on a paragraph break (\n\n) in the second half of the window.
    const minBreakOffset = Math.floor(maxChars * 0.4);
    const paraIdx = windowText.lastIndexOf('\n\n');
    if (paraIdx >= minBreakOffset) {
      splitAt = cursor + paraIdx + 2;
    } else {
      const lineIdx = windowText.lastIndexOf('\n');
      if (lineIdx >= minBreakOffset) {
        splitAt = cursor + lineIdx + 1;
      } else {
        const spaceIdx = windowText.lastIndexOf(' ');
        splitAt = spaceIdx >= minBreakOffset ? cursor + spaceIdx + 1 : limit;
      }
    }

    if (splitAt <= cursor) {
      splitAt = limit;
    }
    ranges.push({ startOffset: cursor, endOffset: splitAt });
    cursor = splitAt;
  }

  return ranges;
}

/**
 * Deterministically segments a novel's plain text into contiguous, non-overlapping
 * chapter slices `[startOffset, endOffset]` covering `[0, novelText.length]`.
 *
 * Uses generic chapter heading detection with a paragraph-boundary length cap so
 * every chapter fits cleanly within a single AI request.
 */
export function splitNovelIntoChapters(novelText, options = {}) {
  if (typeof novelText !== 'string' || novelText.length === 0) {
    return [];
  }

  const maxChapterChars =
    typeof options.maxChapterChars === 'number' &&
    Number.isFinite(options.maxChapterChars) &&
    options.maxChapterChars >= 500
      ? Math.floor(options.maxChapterChars)
      : DEFAULT_MAX_CHAPTER_CHARS;

  const headingStarts = [];
  CHAPTER_HEADING_RE.lastIndex = 0;
  let match;
  while ((match = CHAPTER_HEADING_RE.exec(novelText)) !== null) {
    const idx = match.index;
    if (idx === 0 || novelText[idx - 1] === '\n') {
      headingStarts.push(idx);
    }
  }

  const rawRanges = [];
  if (headingStarts.length === 0) {
    rawRanges.push({ startOffset: 0, endOffset: novelText.length });
  } else {
    // Include any front matter before the first heading in Chapter 1 so offsets start at 0.
    const starts = [0];
    for (const idx of headingStarts) {
      const prevStart = starts[starts.length - 1];
      // Avoid tiny empty stub chapters (< 200 chars, e.g. title page + immediate Chapter I).
      if (idx - prevStart >= 200) {
        starts.push(idx);
      }
    }
    for (let i = 0; i < starts.length; i += 1) {
      const startOffset = starts[i];
      const endOffset = i + 1 < starts.length ? starts[i + 1] : novelText.length;
      if (endOffset > startOffset) {
        rawRanges.push({ startOffset, endOffset });
      }
    }
  }

  const chapters = [];
  for (const range of rawRanges) {
    const subRanges = splitRangeByParagraphs(
      novelText,
      range.startOffset,
      range.endOffset,
      maxChapterChars,
    );
    for (const sub of subRanges) {
      chapters.push({
        chapter: chapters.length + 1,
        startOffset: sub.startOffset,
        endOffset: sub.endOffset,
      });
    }
  }

  return chapters;
}

/**
 * Parses and validates a PDNC fixture directory `manifest.json`.
 */
export function parsePdncFixtureManifest(rawJson, source = 'manifest.json', options = {}) {
  assertFixtureContainsNoSecrets(rawJson);

  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    throw new Error(
      `${source}: invalid JSON (${err instanceof Error ? err.message : String(err)})`,
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${source}: expected a JSON object`);
  }
  if (parsed.schemaVersion !== PDNC_FIXTURE_SCHEMA_VERSION) {
    throw new Error(
      `${source}: unsupported schemaVersion "${String(parsed.schemaVersion)}" (expected ${PDNC_FIXTURE_SCHEMA_VERSION})`,
    );
  }
  if (!isSelectableAiProviderId(parsed.provider)) {
    throw new Error(
      `${source}: "provider" must be a selectable AI provider ID (got "${String(parsed.provider)}")`,
    );
  }
  if (
    typeof options.expectedProvider === 'string' &&
    options.expectedProvider.length > 0 &&
    parsed.provider !== options.expectedProvider
  ) {
    throw new Error(
      `${source}: provider mismatch (manifest has "${parsed.provider}", expected "${options.expectedProvider}")`,
    );
  }
  if (!parsed.novels || typeof parsed.novels !== 'object' || Array.isArray(parsed.novels)) {
    throw new Error(`${source}: "novels" must be a JSON object`);
  }
  for (const [slug, entry] of Object.entries(parsed.novels)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`${source}: novels["${slug}"] must be a JSON object`);
    }
  }

  const novelCount = Object.keys(parsed.novels).length;
  const requireRecorded = options.requireRecorded === true;

  let normalizedModel = null;
  if (parsed.model === null) {
    if (requireRecorded) {
      throw new Error(
        `${source}: "model" must be a non-empty string for recorded fixtures (found null)`,
      );
    }
    if (novelCount > 0) {
      throw new Error(`${source}: "model" must be a non-empty string when novels are recorded`);
    }
  } else if (typeof parsed.model === 'string' && parsed.model.trim().length > 0) {
    normalizedModel = parsed.model;
    if (
      typeof options.expectedModel === 'string' &&
      options.expectedModel.trim().length > 0 &&
      normalizedModel !== options.expectedModel
    ) {
      throw new Error(
        `${source}: model mismatch (manifest has "${normalizedModel}", expected "${options.expectedModel}")`,
      );
    }
  } else {
    throw new Error(`${source}: "model" must be a non-empty string or null`);
  }

  if (
    parsed.recordedAt !== undefined &&
    parsed.recordedAt !== null &&
    (typeof parsed.recordedAt !== 'string' || parsed.recordedAt.trim().length === 0)
  ) {
    throw new Error(`${source}: "recordedAt" must be a non-empty string or null`);
  }

  return {
    schemaVersion: PDNC_FIXTURE_SCHEMA_VERSION,
    provider: parsed.provider,
    model: normalizedModel,
    recordedAt: parsed.recordedAt ?? null,
    ...(typeof parsed.note === 'string' ? { note: parsed.note } : {}),
    novels: { ...parsed.novels },
  };
}

/**
 * Loads and validates `<fixturesDir>/manifest.json`.
 * Returns `null` when missing unless `options.required` is true.
 */
export function loadPdncFixtureManifest(fixturesDir, options = {}) {
  const filePath = join(fixturesDir, 'manifest.json');
  if (!existsSync(filePath)) {
    if (options.required) {
      throw new Error(`Missing PDNC fixture manifest "${filePath}".`);
    }
    return null;
  }
  const raw = readFileSync(filePath, 'utf8');
  return parsePdncFixtureManifest(raw, filePath, options);
}

/**
 * Parses and validates a per-novel recorded PDNC AI fixture file.
 */
export function parseNovelAiFixtureFile(
  rawJson,
  source = 'pdnc-ai-fixture.json',
  expectedSlug = null,
  options = {},
) {
  assertFixtureContainsNoSecrets(rawJson);

  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    throw new Error(
      `${source}: invalid JSON (${err instanceof Error ? err.message : String(err)})`,
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${source}: expected a JSON object`);
  }
  if (parsed.schemaVersion !== PDNC_FIXTURE_SCHEMA_VERSION) {
    throw new Error(
      `${source}: unsupported schemaVersion "${String(parsed.schemaVersion)}" (expected ${PDNC_FIXTURE_SCHEMA_VERSION})`,
    );
  }
  if (typeof parsed.novel !== 'string' || parsed.novel.trim().length === 0) {
    throw new Error(`${source}: "novel" must be a non-empty string`);
  }
  if (expectedSlug !== null && parsed.novel !== expectedSlug) {
    throw new Error(
      `${source}: novel slug mismatch (file has "${parsed.novel}", expected "${expectedSlug}")`,
    );
  }
  if (!Array.isArray(parsed.chapters)) {
    throw new Error(`${source}: "chapters" must be an array`);
  }

  const provenanceOptions = {
    expectedProvider: options.expectedProvider ?? null,
    expectedModel: options.expectedModel ?? null,
    requireSelectableProvider: options.requireSelectableProvider ?? true,
  };
  let consistentProvider = null;
  let consistentModel = null;

  const chapters = parsed.chapters.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`${source}: chapters[${index}] must be an object`);
    }
    if (typeof entry.id !== 'string' || entry.id.trim().length === 0) {
      throw new Error(`${source}: chapters[${index}].id must be a non-empty string`);
    }
    if (entry.novel !== parsed.novel) {
      throw new Error(`${source}: chapters[${index}].novel must match "${parsed.novel}"`);
    }
    if (!Number.isInteger(entry.chapter) || entry.chapter <= 0) {
      throw new Error(`${source}: chapters[${index}].chapter must be a positive integer`);
    }
    if (typeof entry.requestKey !== 'string' || entry.requestKey.trim().length === 0) {
      throw new Error(`${source}: chapters[${index}].requestKey must be a non-empty string`);
    }
    let validatedResponse;
    try {
      validatedResponse = validateAiStoryAnalysisResponse(entry.response, provenanceOptions);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`${source}: chapters[${index}]: ${reason}`);
    }
    if (consistentProvider === null) {
      consistentProvider = validatedResponse.provider;
    } else if (validatedResponse.provider !== consistentProvider) {
      throw new Error(
        `${source}: chapters[${index}] provider mismatch (got "${validatedResponse.provider}", expected "${consistentProvider}" to match earlier chapters)`,
      );
    }
    if (consistentModel === null) {
      consistentModel = validatedResponse.model;
    } else if (validatedResponse.model !== consistentModel) {
      throw new Error(
        `${source}: chapters[${index}] model mismatch (got "${validatedResponse.model}", expected "${consistentModel}" to match earlier chapters)`,
      );
    }
    return {
      id: entry.id,
      novel: entry.novel,
      chapter: entry.chapter,
      ...(Number.isInteger(entry.startOffset) ? { startOffset: entry.startOffset } : {}),
      ...(Number.isInteger(entry.endOffset) ? { endOffset: entry.endOffset } : {}),
      requestKey: entry.requestKey,
      response: validatedResponse,
    };
  });

  return {
    schemaVersion: PDNC_FIXTURE_SCHEMA_VERSION,
    novel: parsed.novel,
    chapters,
  };
}

/**
 * Returns `true` when `fixturesDir` contains at least one recorded per-novel
 * fixture file (excluding `manifest.json`) or a `manifest.json` listing one or
 * more recorded novels.
 */
export function hasRecordedPdncFixtures(fixturesDir) {
  if (!existsSync(fixturesDir)) {
    return false;
  }
  const entries = readdirSync(fixturesDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith('.json') && entry.name !== 'manifest.json') {
      return true;
    }
  }
  const manifestPath = join(fixturesDir, 'manifest.json');
  if (existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (
        parsed &&
        typeof parsed === 'object' &&
        parsed.novels &&
        typeof parsed.novels === 'object' &&
        !Array.isArray(parsed.novels) &&
        Object.keys(parsed.novels).length > 0
      ) {
        return true;
      }
    } catch {
      // Ignore unreadable manifest here; strict replay or fixture parsing will report schema errors.
    }
  }
  return false;
}

/**
 * Loads recorded AI fixtures for one PDNC novel from `<fixturesDir>/<slug>.json`.
 * Returns `null` when no fixture file exists for that novel.
 */
export function loadNovelAiFixtures(fixturesDir, slug, options = {}) {
  const filePath = join(fixturesDir, `${slug}.json`);
  if (!existsSync(filePath)) {
    return null;
  }
  const raw = readFileSync(filePath, 'utf8');
  return parseNovelAiFixtureFile(raw, filePath, slug, options);
}

/**
 * Writes a deterministic, secret-free per-novel PDNC AI fixture file.
 */
export function writeNovelAiFixtures(fixturesDir, record, options = {}) {
  const sortedChapters = [...record.chapters]
    .sort((a, b) => a.chapter - b.chapter || a.requestKey.localeCompare(b.requestKey))
    .map((entry) => ({
      id: entry.id ?? buildPdncFixtureId(record.novel, entry.chapter, entry.requestKey),
      novel: record.novel,
      chapter: entry.chapter,
      ...(Number.isInteger(entry.startOffset) ? { startOffset: entry.startOffset } : {}),
      ...(Number.isInteger(entry.endOffset) ? { endOffset: entry.endOffset } : {}),
      requestKey: entry.requestKey,
      response: validateAiStoryAnalysisResponse(entry.response),
    }));

  const payload = {
    schemaVersion: PDNC_FIXTURE_SCHEMA_VERSION,
    novel: record.novel,
    chapters: sortedChapters,
  };

  const serialized = JSON.stringify(payload, null, 2) + '\n';
  assertFixtureContainsNoSecrets(serialized, options.apiKey ?? null);

  const filePath = join(fixturesDir, `${record.novel}.json`);
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, serialized);
  return filePath;
}

/**
 * Writes the top-level `manifest.json` inside `<fixturesDir>`.
 */
export function writePdncFixtureManifest(fixturesDir, manifest, options = {}) {
  const serialized = JSON.stringify(manifest, null, 2) + '\n';
  assertFixtureContainsNoSecrets(serialized, options.apiKey ?? null);

  const filePath = join(fixturesDir, 'manifest.json');
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, serialized);
  return filePath;
}

/**
 * Creates a deterministic offline `AiProvider` backed by the recorded fixtures
 * for a single PDNC novel. Returns `null` when no fixtures exist for that novel.
 */
export function createPdncFixtureProviderForNovel(fixturesDir, slug, options = {}) {
  const provenanceOptions = {
    expectedProvider: options.expectedProvider ?? null,
    expectedModel: options.expectedModel ?? null,
    requireSelectableProvider: options.requireSelectableProvider ?? true,
  };
  const loaded = loadNovelAiFixtures(fixturesDir, slug, provenanceOptions);
  if (!loaded || loaded.chapters.length === 0) {
    return null;
  }

  const fixtures = loaded.chapters.map((entry) => ({
    id: entry.id,
    description: `Recorded PDNC chapter ${entry.chapter} response for ${slug}`,
    requestKey: entry.requestKey,
    response: entry.response,
  }));

  return createFixtureAiProvider(fixtures, {
    displayName: `Recorded PDNC Fixture (${slug})`,
    ...provenanceOptions,
  });
}

function getQuotationLastEnd(quotation) {
  if (!quotation || !Array.isArray(quotation.spans) || quotation.spans.length === 0) {
    return -1;
  }
  return quotation.spans[quotation.spans.length - 1].end;
}

function toChapterRelativeQuotation(quotation, chapterStart, chapterLength) {
  const spans = quotation.spans
    .map((span) => {
      const start = Math.max(0, Math.min(span.start - chapterStart, chapterLength));
      const end = Math.max(start, Math.min(span.end - chapterStart, chapterLength));
      return { start, end };
    })
    .filter((span) => span.end >= span.start);

  return {
    id: quotation.id,
    text: quotation.text,
    spans,
  };
}

function isMissingFixtureError(err) {
  return err instanceof Error && err.message.startsWith('No recorded AI fixture found for request key');
}

/**
 * Runs chapter-by-chapter story refinement over a PDNC novel, strictly sending
 * only text up to each chapter's end (`novelText.slice(0, chapter.endOffset)`).
 *
 * Uses `buildChapterAiAnalysisRequest`, `getTargetQuotationsForAi`,
 * `validateAndFilterAiResponse`, and `mergeAiAnalysisWithRules` from
 * `src/ai/story-refinement.ts`.
 */
export async function evaluateNovelWithAi({
  slug,
  novelText,
  characters = null,
  aliasToCanonicalId,
  quotations,
  provider = null,
  analyze = analyzeStory,
  maxChapterChars = DEFAULT_MAX_CHAPTER_CHARS,
  maxChapters = null,
  strictFixtures = false,
  onChapter = null,
}) {
  const allChapters = splitNovelIntoChapters(novelText, { maxChapterChars });
  const chapters =
    typeof maxChapters === 'number' && Number.isInteger(maxChapters) && maxChapters > 0
      ? allChapters.slice(0, maxChapters)
      : allChapters;

  // Assign each quotation to the first chapter whose endOffset covers its last span
  // so no quotation ever requires text beyond its chapter's end.
  const quotesByChapterIdx = chapters.map(() => []);
  for (const quotation of quotations) {
    const lastEnd = getQuotationLastEnd(quotation);
    if (lastEnd < 0 || chapters.length === 0) continue;
    let assignedIdx = -1;
    for (let i = 0; i < chapters.length; i += 1) {
      if (lastEnd <= chapters[i].endOffset) {
        assignedIdx = i;
        break;
      }
    }
    if (assignedIdx === -1 && maxChapters === null) {
      assignedIdx = chapters.length - 1;
    }
    if (assignedIdx >= 0) {
      quotesByChapterIdx[assignedIdx].push(quotation);
    }
  }

  const predictedByQuoteId = new Map();
  const aiExtraCharactersById = new Map();
  const aiDerivedTalksTo = [];
  let lastPrefixRuleResult = null;
  let lastMergedCharacters = null;
  let lastEvaluatedEndOffset = 0;
  let chaptersEvaluated = 0;
  let chaptersWithAi = 0;
  let chaptersFallback = 0;

  for (let i = 0; i < chapters.length; i += 1) {
    const chapter = chapters[i];
    const chapterQuotes = quotesByChapterIdx[i];
    if (chapterQuotes.length === 0) {
      continue;
    }

    chaptersEvaluated += 1;

    // Strict no-spoiler prefix: ONLY text up to this chapter's end.
    const prefixText = novelText.slice(0, chapter.endOffset);
    const chapterText = novelText.slice(chapter.startOffset, chapter.endOffset);

    const prefixQuotes = quotations
      .filter((q) => {
        const lastEnd = getQuotationLastEnd(q);
        return lastEnd >= 0 && lastEnd <= chapter.endOffset;
      })
      .map((q) => ({
        id: q.id,
        text: q.text,
        spans: q.spans,
      }));

    const prefixRuleResult = analyze({
      text: prefixText,
      quotations: prefixQuotes,
    });
    lastPrefixRuleResult = prefixRuleResult;
    lastEvaluatedEndOffset = chapter.endOffset;

    const chapterQuoteIds = new Set(chapterQuotes.map((q) => q.id));
    const chapterRuleAttributions = (prefixRuleResult?.quotations ?? []).filter((attr) =>
      chapterQuoteIds.has(attr.quoteId),
    );
    const relativeChapterQuotes = chapterQuotes.map((q) =>
      toChapterRelativeQuotation(q, chapter.startOffset, chapterText.length),
    );

    const request = buildChapterAiAnalysisRequest({
      chapterText,
      positionOffset: chapterText.length,
      prefixText,
      quotations: relativeChapterQuotes,
      ruleBasedCharacters: prefixRuleResult?.characters ?? [],
      ruleBasedAttributions: chapterRuleAttributions,
    });
    const requestKey = computeAiRequestKey(request);
    const targetSpeakerQuotes = getTargetQuotationsForAi(request.ruleBasedAttributions);
    const targetAddresseeQuotes = getTargetAddresseeQuotationsForAi(request.ruleBasedAttributions);
    const targetQuoteIdSet = new Set([
      ...targetSpeakerQuotes.map((q) => q.quoteId),
      ...targetAddresseeQuotes.map((q) => q.quoteId),
    ]);
    const targetCount = targetQuoteIdSet.size;

    const chapterRuleResult = {
      characters: request.ruleBasedCharacters,
      quotations: request.ruleBasedAttributions,
      relations: prefixRuleResult?.relations ?? [],
    };

    let finalAttributions = chapterRuleResult.quotations;
    let rawAiResponse = null;
    let usedAi = false;
    let usedFallback = false;

    if (targetCount > 0) {
      if (provider) {
        try {
          rawAiResponse = await provider.suggestStoryAnalysis(request);
          const validated = validateAndFilterAiResponse(request, rawAiResponse, { prefixText });
          const absoluteChapterQuotes = chapterQuotes.map((q) => ({
            id: q.id,
            text: q.text,
            spans: q.spans,
          }));
          const merged = mergeAiAnalysisWithRules(chapterRuleResult, validated, {
            prefixText,
            quotations: absoluteChapterQuotes,
          });
          finalAttributions = merged.quotations;
          lastMergedCharacters = merged.characters;
          for (const ch of merged.characters) {
            if (ch.source === 'ai' || (ch.aiMergedFrom && ch.aiMergedFrom.length > 0)) {
              aiExtraCharactersById.set(ch.id, ch);
            }
          }
          for (const rel of merged.relations ?? []) {
            if (rel.kind === 'talks-to' && rel.source === 'ai') {
              aiDerivedTalksTo.push(rel);
            }
          }
          usedAi = true;
          chaptersWithAi += 1;
        } catch (err) {
          if (!strictFixtures && isMissingFixtureError(err)) {
            usedFallback = true;
            chaptersFallback += 1;
          } else if (strictFixtures && isMissingFixtureError(err)) {
            throw new Error(
              `Missing recorded AI fixture (or stale requestKey) for novel "${slug}" chapter ${chapter.chapter} (${requestKey}).`,
            );
          } else {
            throw err;
          }
        }
      } else if (strictFixtures) {
        throw new Error(
          `Missing recorded AI fixture for novel "${slug}" chapter ${chapter.chapter} (${requestKey}).`,
        );
      } else {
        usedFallback = true;
        chaptersFallback += 1;
      }
    }

    for (const attribution of finalAttributions) {
      if (attribution && typeof attribution.quoteId === 'string') {
        predictedByQuoteId.set(attribution.quoteId, attribution);
      }
    }

    if (typeof onChapter === 'function') {
      onChapter({
        slug,
        chapter: chapter.chapter,
        startOffset: chapter.startOffset,
        endOffset: chapter.endOffset,
        request,
        requestKey,
        targetCount,
        response: rawAiResponse,
        usedAi,
        usedFallback,
      });
    }
  }

  let correctSpeakers = 0;
  for (const quotation of quotations) {
    const predicted = predictedByQuoteId.get(quotation.id);
    const predictedSpeaker = typeof predicted?.speaker === 'string' ? predicted.speaker : '';
    const normPredicted = normalizeEntityName(predictedSpeaker);
    if (!normPredicted) continue;

    const resolvedPredictedId = aliasToCanonicalId.get(normPredicted) ?? normPredicted;
    if (resolvedPredictedId === quotation.canonicalSpeakerId) {
      correctSpeakers += 1;
    }
  }

  // Evaluate AI relationship map 'talks-to' edge agreement against PDNC ground-truth pairs.
  // When no chapters used AI (pure fallback), use the full-text rule-based analysis so
  // pdnc.mapEdgeAgreement.ai matches rule-based pdnc.mapEdgeAgreement.
  const baseRuleForMap =
    lastPrefixRuleResult !== null && lastEvaluatedEndOffset === novelText.length
      ? lastPrefixRuleResult
      : analyze({
          text: novelText,
          quotations: quotations.map((q) => ({
            id: q.id,
            text: q.text,
            spans: q.spans,
          })),
        });

  const finalCharactersById = new Map();
  for (const ch of baseRuleForMap?.characters ?? []) {
    finalCharactersById.set(ch.id, ch);
  }
  const mergedIdRedirect = new Map();
  if (chaptersWithAi > 0) {
    for (const ch of lastMergedCharacters ?? []) {
      finalCharactersById.set(ch.id, ch);
      for (const oldId of ch.aiMergedFrom ?? []) {
        if (typeof oldId === 'string' && oldId !== ch.id) {
          mergedIdRedirect.set(oldId, ch.id);
        }
      }
    }
    for (const [id, ch] of aiExtraCharactersById) {
      if (!finalCharactersById.has(id)) {
        finalCharactersById.set(id, ch);
      }
      for (const oldId of ch.aiMergedFrom ?? []) {
        if (typeof oldId === 'string' && oldId !== ch.id && !mergedIdRedirect.has(oldId)) {
          mergedIdRedirect.set(oldId, ch.id);
        }
      }
    }
    for (const oldId of mergedIdRedirect.keys()) {
      finalCharactersById.delete(oldId);
    }
  }
  const resolveMergedCharId = (id) => {
    let cur = id;
    const seen = new Set();
    while (mergedIdRedirect.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = mergedIdRedirect.get(cur);
    }
    return cur;
  };
  const finalCharacters = Array.from(finalCharactersById.values());
  const rawFinalRelations =
    chaptersWithAi > 0
      ? [...(baseRuleForMap?.relations ?? []), ...aiDerivedTalksTo]
      : (baseRuleForMap?.relations ?? []);
  const finalRelations =
    mergedIdRedirect.size > 0
      ? rawFinalRelations
          .map((rel) => ({
            ...rel,
            sourceCharacterId: resolveMergedCharId(rel.sourceCharacterId),
            targetCharacterId: resolveMergedCharId(rel.targetCharacterId),
          }))
          .filter((rel) => rel.sourceCharacterId !== rel.targetCharacterId)
      : rawFinalRelations;

  const discoveredCharIdToCanonicalId = new Map();
  for (const character of finalCharacters) {
    if (!character) continue;
    const matchedGroundTruthIds = new Set();
    const normMain = normalizeEntityName(character.mainName);
    if (normMain) {
      const matchedId = aliasToCanonicalId.get(normMain);
      if (matchedId !== undefined) matchedGroundTruthIds.add(matchedId);
    }
    for (const alias of character.aliases ?? []) {
      const normAlias = normalizeEntityName(alias);
      if (!normAlias) continue;
      const matchedId = aliasToCanonicalId.get(normAlias);
      if (matchedId !== undefined) matchedGroundTruthIds.add(matchedId);
    }
    if (matchedGroundTruthIds.size === 1) {
      const [canonicalId] = matchedGroundTruthIds;
      if (typeof character.id === 'string' && canonicalId !== undefined) {
        discoveredCharIdToCanonicalId.set(character.id, canonicalId);
      }
    }
  }

  const validCharacterIds = Array.isArray(characters)
    ? new Set(characters.map((c) => c.id))
    : new Set(aliasToCanonicalId.values());
  const gtAddresseePairs = new Set();
  for (const quotation of quotations) {
    const speakerId = quotation.canonicalSpeakerId;
    if (!speakerId || !validCharacterIds.has(speakerId)) continue;
    for (const addresseeId of quotation.canonicalAddresseeIds ?? []) {
      if (!addresseeId || !validCharacterIds.has(addresseeId) || addresseeId === speakerId) {
        continue;
      }
      const pairKey =
        speakerId < addresseeId ? `${speakerId}|${addresseeId}` : `${addresseeId}|${speakerId}`;
      gtAddresseePairs.add(pairKey);
    }
  }

  const relationshipMap = buildRelationshipMap({
    characters: finalCharacters,
    relations: finalRelations,
    kinds: ['talks-to'],
  });
  const totalMapEdges = relationshipMap.edges.length;
  const agreeingPairs = new Set();
  for (const edge of relationshipMap.edges) {
    const canonA = discoveredCharIdToCanonicalId.get(edge.sourceId);
    const canonB = discoveredCharIdToCanonicalId.get(edge.targetId);
    if (!canonA || !canonB || canonA === canonB) continue;
    const pairKey = canonA < canonB ? `${canonA}|${canonB}` : `${canonB}|${canonA}`;
    if (gtAddresseePairs.has(pairKey)) {
      agreeingPairs.add(pairKey);
    }
  }
  const agreeingMapEdges = agreeingPairs.size;
  const totalGtAddresseePairs = gtAddresseePairs.size;
  const mapEdgeAgreement = roundScore(2 * agreeingMapEdges, totalMapEdges + totalGtAddresseePairs);

  return {
    slug,
    split: HELD_OUT_SET.has(slug) ? 'heldOut' : 'dev',
    correctSpeakers,
    totalQuotations: quotations.length,
    speakerAccuracy: roundScore(correctSpeakers, quotations.length),
    agreeingMapEdges,
    totalMapEdges,
    totalGtAddresseePairs,
    mapEdgeAgreement,
    chaptersTotal: chapters.length,
    chaptersEvaluated,
    chaptersWithAi,
    chaptersFallback,
  };
}
