// Chapter-by-chapter PDNC AI evaluation and recorded-fixture management.
// Imports Katha's pure TypeScript analysis and AI story-refinement modules directly
// via Node 22 native type-stripping (zero build step, zero runtime dependencies).
//
// No-spoiler invariant: for every chapter, only `novelText.slice(0, chapter.endOffset)`
// is ever analyzed or sent to an AiProvider.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { analyzeStory } from '../src/analysis/index.ts';
import {
  computeAiRequestKey,
  createFixtureAiProvider,
  validateAiStoryAnalysisResponse,
} from '../src/ai/fixture-provider.ts';
import {
  buildChapterAiAnalysisRequest,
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
  /\bx-api-key\b/i,
  /\bANTHROPIC_API_KEY\b/,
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
 * Parses and validates a per-novel recorded PDNC AI fixture file.
 */
export function parseNovelAiFixtureFile(rawJson, source = 'pdnc-ai-fixture.json', expectedSlug = null) {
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
    const validatedResponse = validateAiStoryAnalysisResponse(entry.response);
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
 * Loads recorded AI fixtures for one PDNC novel from `<fixturesDir>/<slug>.json`.
 * Returns `null` when no fixture file exists for that novel.
 */
export function loadNovelAiFixtures(fixturesDir, slug) {
  const filePath = join(fixturesDir, `${slug}.json`);
  if (!existsSync(filePath)) {
    return null;
  }
  const raw = readFileSync(filePath, 'utf8');
  return parseNovelAiFixtureFile(raw, filePath, slug);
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
export function createPdncFixtureProviderForNovel(fixturesDir, slug) {
  const loaded = loadNovelAiFixtures(fixturesDir, slug);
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
    const targetQuotations = getTargetQuotationsForAi(request.ruleBasedAttributions);

    const chapterRuleResult = {
      characters: request.ruleBasedCharacters,
      quotations: request.ruleBasedAttributions,
    };

    let finalAttributions = chapterRuleResult.quotations;
    let rawAiResponse = null;
    let usedAi = false;
    let usedFallback = false;

    if (targetQuotations.length > 0) {
      if (provider) {
        try {
          rawAiResponse = await provider.suggestStoryAnalysis(request);
          const validated = validateAndFilterAiResponse(request, rawAiResponse, { prefixText });
          const merged = mergeAiAnalysisWithRules(chapterRuleResult, validated, {
            prefixText,
            quotations: relativeChapterQuotes,
          });
          finalAttributions = merged.quotations;
          usedAi = true;
          chaptersWithAi += 1;
        } catch (err) {
          if (!strictFixtures && isMissingFixtureError(err)) {
            usedFallback = true;
            chaptersFallback += 1;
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
        targetCount: targetQuotations.length,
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

  return {
    slug,
    split: HELD_OUT_SET.has(slug) ? 'heldOut' : 'dev',
    correctSpeakers,
    totalQuotations: quotations.length,
    speakerAccuracy: roundScore(correctSpeakers, quotations.length),
    chaptersTotal: chapters.length,
    chaptersEvaluated,
    chaptersWithAi,
    chaptersFallback,
  };
}
