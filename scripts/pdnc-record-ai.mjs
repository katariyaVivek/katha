// Records real AI provider answers for PDNC novels chapter by chapter into
// versioned, deterministic, secret-free fixture files under `scores/fixtures/pdnc/`.
//
// Safe without a key: if ANTHROPIC_API_KEY is missing or empty, prints
// "skipped: no key" and exits with code 0 without touching the network or fixtures.
// When a key is present, it is passed solely in the Anthropic request header and
// never logged, printed, or written into any fixture file.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_LOCAL_AI_HOST,
  DEFAULT_LOCAL_AI_PORT,
  DEFAULT_TEXT_AI_PROVIDER,
  isSelectableAiProviderId,
  normalizeLocalAiHost,
  normalizeLocalAiPort,
  normalizeTextAiModel,
  providerRequiresApiKey,
} from '../src/ai/text-provider-catalog.ts';
import { createTextAiProvider, redactApiKey } from '../src/ai/text-providers.ts';
import { computeAiRequestKey } from '../src/ai/fixture-provider.ts';
import { analyzeStory } from '../src/analysis/index.ts';
import {
  DEFAULT_MAX_CHAPTER_CHARS,
  DEFAULT_PDNC_FIXTURES_DIR,
  PDNC_FIXTURE_SCHEMA_VERSION,
  buildPdncFixtureId,
  evaluateNovelWithAi,
  loadNovelAiFixtures,
  loadPdncFixtureManifest,
  verifyFilesContainNoSecrets,
  writeNovelAiFixtures,
  writePdncFixtureManifest,
} from './pdnc-ai.mjs';
import {
  DEFAULT_CORPUS_DIR,
  DEFAULT_SCORE_FILE,
  listPdncNovels,
  parseCharacterInfoCsv,
  parseQuotationInfoCsv,
  roundScore,
} from './pdnc-run.mjs';
import { isBetter, readScoreFile, validateScoreMap } from './score-schema.mjs';
import {
  DEFAULT_OUTPUT_PATH as DEFAULT_SCORES_DOC_PATH,
  DEFAULT_SCORES_PATH as DEFAULT_BASELINE_PATH,
  generateScoresReport,
} from './scores-report.mjs';

export const DEFAULT_ROADMAP_PATH = 'ROADMAP.md';
export const DEFAULT_RECORD_MAX_TOKENS = 8192;
export const DEFAULT_RECORD_TIMEOUT_MS = 90_000;
export const DEFAULT_RETRY_MAX_RETRIES = 3;
export const DEFAULT_RETRY_BASE_DELAY_MS = 2_000;
export const DEFAULT_RETRY_MAX_DELAY_MS = 30_000;

const RETRYABLE_ERROR_CODES = new Set([
  'RATE_LIMIT',
  'OVERLOADED',
  'TIMEOUT',
  'INVALID_RESPONSE',
  'OFFLINE',
]);

function isRetryableAnthropicError(err) {
  return (
    err !== null &&
    typeof err === 'object' &&
    typeof err.code === 'string' &&
    RETRYABLE_ERROR_CODES.has(err.code)
  );
}

function defaultSleep(ms) {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

function mergeRecordedWithRemainingCachedChapters(recordedChapters, existingByRequestKey) {
  if (!existingByRequestKey || existingByRequestKey.size === 0) {
    return recordedChapters;
  }
  const recordedKeys = new Set(recordedChapters.map((entry) => entry.requestKey));
  const merged = [...recordedChapters];
  for (const [requestKey, cachedEntry] of existingByRequestKey) {
    if (!recordedKeys.has(requestKey)) {
      merged.push(cachedEntry);
    }
  }
  return merged;
}

function createRetryingProvider(baseProvider, retryOptions) {
  const maxRetries =
    typeof retryOptions.maxRetries === 'number' &&
    Number.isInteger(retryOptions.maxRetries) &&
    retryOptions.maxRetries >= 0
      ? retryOptions.maxRetries
      : DEFAULT_RETRY_MAX_RETRIES;
  const baseDelayMs =
    typeof retryOptions.baseDelayMs === 'number' &&
    Number.isFinite(retryOptions.baseDelayMs) &&
    retryOptions.baseDelayMs >= 0
      ? retryOptions.baseDelayMs
      : DEFAULT_RETRY_BASE_DELAY_MS;
  const maxDelayMs =
    typeof retryOptions.maxDelayMs === 'number' &&
    Number.isFinite(retryOptions.maxDelayMs) &&
    retryOptions.maxDelayMs >= 0
      ? retryOptions.maxDelayMs
      : DEFAULT_RETRY_MAX_DELAY_MS;
  const sleep = typeof retryOptions.sleep === 'function' ? retryOptions.sleep : defaultSleep;
  const quiet = retryOptions.quiet ?? false;
  const apiKey = retryOptions.apiKey ?? null;

  return {
    id: baseProvider.id,
    displayName: baseProvider.displayName,
    async suggestStoryAnalysis(request, requestOptions) {
      let attempt = 0;
      while (true) {
        try {
          return await baseProvider.suggestStoryAnalysis(request, requestOptions);
        } catch (err) {
          if (!isRetryableAnthropicError(err) || attempt >= maxRetries) {
            throw err;
          }
          const delayMs = Math.min(maxDelayMs, Math.floor(baseDelayMs * 2 ** attempt));
          attempt += 1;
          if (!quiet) {
            const code = typeof err.code === 'string' ? err.code : 'TRANSIENT_ERROR';
            const message = redactApiKey(err instanceof Error ? err.message : String(err), apiKey);
            console.warn(
              `Retry ${attempt}/${maxRetries} after ${code} (waiting ${delayMs}ms): ${message}`,
            );
          }
          await sleep(delayMs);
        }
      }
    },
  };
}
export const ROADMAP_M4_AI_SCORE_UNCHECKED =
  '- [ ] Score: PDNC speaker accuracy with AI above the rule-based score';
export const ROADMAP_M4_AI_SCORE_CHECKED =
  '- [x] Score: PDNC speaker accuracy with AI above the rule-based score';
export const ROADMAP_M5_MAP_AGREEMENT_UNCHECKED =
  '- [ ] Score: relationship map edges agree with PDNC addressee pairs at least 70%';
export const ROADMAP_M5_MAP_AGREEMENT_CHECKED =
  '- [x] Score: relationship map edges agree with PDNC addressee pairs at least 70%';
export const M5_MAP_AGREEMENT_TARGET = 0.7;

const AI_SPEAKER_BASELINE_METRICS = Object.freeze([
  'pdnc.speakerAccuracy.ai',
  'pdnc.speakerAccuracy.ai.dev',
  'pdnc.speakerAccuracy.ai.heldOut',
]);

const AI_MAP_BASELINE_METRICS = Object.freeze([
  'pdnc.mapEdgeAgreement.ai',
  'pdnc.mapEdgeAgreement.ai.dev',
  'pdnc.mapEdgeAgreement.ai.heldOut',
]);

export const PROVIDER_ENV_VARS = Object.freeze({
  anthropic: ['ANTHROPIC_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  google: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY'],
  groq: ['GROQ_API_KEY'],
  mistral: ['MISTRAL_API_KEY'],
  deepseek: ['DEEPSEEK_API_KEY'],
  xai: ['XAI_API_KEY'],
  together: ['TOGETHER_API_KEY'],
  local: ['LOCAL_AI_API_KEY'],
});

export function getProviderApiKeyFromEnv(providerId = DEFAULT_TEXT_AI_PROVIDER, env = process.env) {
  const vars = PROVIDER_ENV_VARS[providerId] ?? [];
  for (const envName of vars) {
    const raw = env?.[envName];
    if (typeof raw === 'string' && raw.trim().length > 0) {
      return raw.trim();
    }
  }
  return '';
}

export function getDefaultFixturesDirForProvider(providerId = DEFAULT_TEXT_AI_PROVIDER) {
  return providerId === DEFAULT_TEXT_AI_PROVIDER
    ? DEFAULT_PDNC_FIXTURES_DIR
    : join(DEFAULT_PDNC_FIXTURES_DIR, providerId);
}

export function parseRecordArgs(argv = process.argv.slice(2)) {
  let corpusDir = DEFAULT_CORPUS_DIR;
  let providerId = DEFAULT_TEXT_AI_PROVIDER;
  let fixturesDir = null;
  let model = null;
  let localHost = DEFAULT_LOCAL_AI_HOST;
  let localPort = DEFAULT_LOCAL_AI_PORT;
  let novels = null;
  let maxChapters = null;
  let maxChapterChars = DEFAULT_MAX_CHAPTER_CHARS;
  let resume = false;
  let applyReplayedScores = false;
  let verifyNoSecrets = false;
  let replayedScoresPath = DEFAULT_SCORE_FILE;
  let baselinePath = DEFAULT_BASELINE_PATH;
  let scoresDocPath = DEFAULT_SCORES_DOC_PATH;
  let roadmapPath = DEFAULT_ROADMAP_PATH;
  let reportPath = null;
  let stepSummaryPath = null;
  const checkFiles = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--apply-replayed-scores') {
      applyReplayedScores = true;
    } else if (arg === '--resume') {
      resume = true;
    } else if (arg === '--verify-no-secrets') {
      verifyNoSecrets = true;
    } else if (arg === '--provider') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--') || !isSelectableAiProviderId(next)) {
        throw new Error(`--provider requires a supported provider ID (got "${next ?? ''}")`);
      }
      providerId = next;
      i += 1;
    } else if (arg.startsWith('--provider=')) {
      const value = arg.slice('--provider='.length);
      if (!value || !isSelectableAiProviderId(value)) {
        throw new Error(`--provider requires a supported provider ID (got "${value}")`);
      }
      providerId = value;
    } else if (arg === '--local-host') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('--local-host requires localhost or 127.0.0.1');
      localHost = normalizeLocalAiHost(next);
      i += 1;
    } else if (arg.startsWith('--local-host=')) {
      const value = arg.slice('--local-host='.length);
      if (!value) throw new Error('--local-host requires localhost or 127.0.0.1');
      localHost = normalizeLocalAiHost(value);
    } else if (arg === '--local-port') {
      const next = argv[i + 1];
      const parsed = Number.parseInt(next ?? '', 10);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        throw new Error('--local-port requires an integer between 1 and 65535');
      }
      localPort = normalizeLocalAiPort(parsed);
      i += 1;
    } else if (arg.startsWith('--local-port=')) {
      const parsed = Number.parseInt(arg.slice('--local-port='.length), 10);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        throw new Error('--local-port requires an integer between 1 and 65535');
      }
      localPort = normalizeLocalAiPort(parsed);
    } else if (arg === '--corpus-dir') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('--corpus-dir requires a directory path');
      corpusDir = next;
      i += 1;
    } else if (arg.startsWith('--corpus-dir=')) {
      const value = arg.slice('--corpus-dir='.length);
      if (!value) throw new Error('--corpus-dir requires a directory path');
      corpusDir = value;
    } else if (arg === '--fixtures-dir') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('--fixtures-dir requires a directory path');
      fixturesDir = next;
      i += 1;
    } else if (arg.startsWith('--fixtures-dir=')) {
      const value = arg.slice('--fixtures-dir='.length);
      if (!value) throw new Error('--fixtures-dir requires a directory path');
      fixturesDir = value;
    } else if (arg === '--model') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('--model requires a model ID');
      model = next;
      i += 1;
    } else if (arg.startsWith('--model=')) {
      const value = arg.slice('--model='.length);
      if (!value) throw new Error('--model requires a model ID');
      model = value;
    } else if (arg === '--novels') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('--novels requires a comma-separated list');
      novels = next.split(',').map((s) => s.trim()).filter(Boolean);
      i += 1;
    } else if (arg.startsWith('--novels=')) {
      const value = arg.slice('--novels='.length);
      if (!value) throw new Error('--novels requires a comma-separated list');
      novels = value.split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg === '--max-chapters') {
      const next = argv[i + 1];
      const parsed = Number.parseInt(next ?? '', 10);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new Error('--max-chapters requires a positive integer');
      }
      maxChapters = parsed;
      i += 1;
    } else if (arg.startsWith('--max-chapters=')) {
      const parsed = Number.parseInt(arg.slice('--max-chapters='.length), 10);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new Error('--max-chapters requires a positive integer');
      }
      maxChapters = parsed;
    } else if (arg === '--max-chapter-chars') {
      const next = argv[i + 1];
      const parsed = Number.parseInt(next ?? '', 10);
      if (!Number.isInteger(parsed) || parsed < 500) {
        throw new Error('--max-chapter-chars requires an integer >= 500');
      }
      maxChapterChars = parsed;
      i += 1;
    } else if (arg.startsWith('--max-chapter-chars=')) {
      const parsed = Number.parseInt(arg.slice('--max-chapter-chars='.length), 10);
      if (!Number.isInteger(parsed) || parsed < 500) {
        throw new Error('--max-chapter-chars requires an integer >= 500');
      }
      maxChapterChars = parsed;
    } else if (arg === '--replayed-scores') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('--replayed-scores requires a file path');
      replayedScoresPath = next;
      i += 1;
    } else if (arg.startsWith('--replayed-scores=')) {
      const value = arg.slice('--replayed-scores='.length);
      if (!value) throw new Error('--replayed-scores requires a file path');
      replayedScoresPath = value;
    } else if (arg === '--baseline') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('--baseline requires a file path');
      baselinePath = next;
      i += 1;
    } else if (arg.startsWith('--baseline=')) {
      const value = arg.slice('--baseline='.length);
      if (!value) throw new Error('--baseline requires a file path');
      baselinePath = value;
    } else if (arg === '--scores-doc') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('--scores-doc requires a file path');
      scoresDocPath = next;
      i += 1;
    } else if (arg.startsWith('--scores-doc=')) {
      const value = arg.slice('--scores-doc='.length);
      if (!value) throw new Error('--scores-doc requires a file path');
      scoresDocPath = value;
    } else if (arg === '--roadmap') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('--roadmap requires a file path');
      roadmapPath = next;
      i += 1;
    } else if (arg.startsWith('--roadmap=')) {
      const value = arg.slice('--roadmap='.length);
      if (!value) throw new Error('--roadmap requires a file path');
      roadmapPath = value;
    } else if (arg === '--report') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('--report requires a file path');
      reportPath = next;
      i += 1;
    } else if (arg.startsWith('--report=')) {
      const value = arg.slice('--report='.length);
      if (!value) throw new Error('--report requires a file path');
      reportPath = value;
    } else if (arg === '--step-summary') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('--step-summary requires a file path');
      stepSummaryPath = next;
      i += 1;
    } else if (arg.startsWith('--step-summary=')) {
      const value = arg.slice('--step-summary='.length);
      if (!value) throw new Error('--step-summary requires a file path');
      stepSummaryPath = value;
    } else if (arg === '--check-file') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('--check-file requires a file path');
      checkFiles.push(next);
      i += 1;
    } else if (arg.startsWith('--check-file=')) {
      const value = arg.slice('--check-file='.length);
      if (!value) throw new Error('--check-file requires a file path');
      checkFiles.push(value);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    corpusDir,
    providerId,
    fixturesDir: fixturesDir ?? getDefaultFixturesDirForProvider(providerId),
    model: model ?? normalizeTextAiModel(providerId, undefined),
    localHost,
    localPort,
    novels,
    maxChapters,
    maxChapterChars,
    resume,
    applyReplayedScores,
    verifyNoSecrets,
    replayedScoresPath,
    baselinePath,
    scoresDocPath,
    roadmapPath,
    reportPath,
    stepSummaryPath,
    checkFiles,
  };
}

/**
 * Records chapter-by-chapter AI provider responses for PDNC novels into
 * versioned fixture files under `fixturesDir`.
 *
 * If no custom `provider` is injected and `apiKey` is empty/absent (for providers
 * that require a key), returns `{ skipped: true, reason: 'no key' }` without
 * making any network calls.
 */
export async function recordPdncAiFixtures(options = {}) {
  const corpusDir = options.corpusDir ?? DEFAULT_CORPUS_DIR;
  const providerId =
    typeof options.providerId === 'string' && isSelectableAiProviderId(options.providerId)
      ? options.providerId
      : DEFAULT_TEXT_AI_PROVIDER;
  const fixturesDir = options.fixturesDir ?? getDefaultFixturesDirForProvider(providerId);
  const model = options.model ?? normalizeTextAiModel(providerId, undefined);
  const localHost = normalizeLocalAiHost(options.localHost);
  const localPort = normalizeLocalAiPort(options.localPort);
  const apiKey =
    typeof options.apiKey === 'string'
      ? options.apiKey.trim()
      : getProviderApiKeyFromEnv(providerId);
  const maxChapters = options.maxChapters ?? null;
  const maxChapterChars = options.maxChapterChars ?? DEFAULT_MAX_CHAPTER_CHARS;
  const maxTokens = options.maxTokens ?? DEFAULT_RECORD_MAX_TOKENS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_RECORD_TIMEOUT_MS;
  const resume = Boolean(options.resume);
  const analyze = options.analyze ?? analyzeStory;
  const quiet = options.quiet ?? false;

  let baseProvider = options.provider ?? null;
  if (!baseProvider) {
    if (providerRequiresApiKey(providerId) && apiKey.length === 0) {
      const envNames = (PROVIDER_ENV_VARS[providerId] ?? []).join(' or ');
      if (!quiet) {
        console.log(`skipped: no key (${envNames} is not set)`);
      }
      return {
        skipped: true,
        reason: 'no key',
        novelsRecorded: 0,
        chaptersRecorded: 0,
        chaptersSkipped: 0,
      };
    }
    baseProvider = createTextAiProvider({
      provider: providerId,
      enabled: true,
      apiKey: apiKey || null,
      model,
      localHost,
      localPort,
      maxTokens,
      timeoutMs,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }

  const provider = createRetryingProvider(baseProvider, {
    maxRetries: options.maxRetries,
    baseDelayMs: options.retryBaseDelayMs,
    maxDelayMs: options.retryMaxDelayMs,
    sleep: options.sleep,
    quiet,
    apiKey: apiKey || null,
  });

  if (!isSelectableAiProviderId(provider.id)) {
    throw new Error(
      `Refusing to record PDNC AI fixtures with non-selectable provider "${String(provider.id)}".`,
    );
  }

  const allSlugs = listPdncNovels(corpusDir);
  const selectedSlugs =
    Array.isArray(options.novels) && options.novels.length > 0
      ? options.novels
      : allSlugs;

  for (const slug of selectedSlugs) {
    if (!allSlugs.includes(slug)) {
      throw new Error(`Unknown PDNC novel slug "${slug}" in "${corpusDir}".`);
    }
  }

  const manifestNovels = {};
  const preloadedExistingBySlug = new Map();
  if (resume) {
    const existingManifest = loadPdncFixtureManifest(fixturesDir, {
      expectedProvider: provider.id,
      expectedModel: model,
      requireRecorded: false,
    });
    if (existingManifest) {
      Object.assign(manifestNovels, existingManifest.novels);
    }
    for (const slug of selectedSlugs) {
      const existingFixture = loadNovelAiFixtures(fixturesDir, slug, {
        expectedProvider: provider.id,
        expectedModel: model,
        requireSelectableProvider: true,
      });
      if (existingFixture) {
        const byKey = new Map();
        for (const entry of existingFixture.chapters) {
          if (entry.response.provider !== provider.id || entry.response.model !== model) {
            throw new Error(
              `Cached fixture for novel "${slug}" chapter ${entry.chapter} (${entry.requestKey}) has provenance ` +
                `"${entry.response.provider}/${entry.response.model}", expected "${provider.id}/${model}".`,
            );
          }
          byKey.set(entry.requestKey, entry);
        }
        preloadedExistingBySlug.set(slug, byKey);
      }
    }
  }

  let totalChaptersRecorded = 0;
  let totalChaptersSkipped = 0;
  const totals = {
    overall: {
      correctSpeakers: 0,
      totalQuotations: 0,
      agreeingMapEdges: 0,
      totalMapEdges: 0,
      totalGtAddresseePairs: 0,
    },
    dev: {
      correctSpeakers: 0,
      totalQuotations: 0,
      agreeingMapEdges: 0,
      totalMapEdges: 0,
      totalGtAddresseePairs: 0,
    },
    heldOut: {
      correctSpeakers: 0,
      totalQuotations: 0,
      agreeingMapEdges: 0,
      totalMapEdges: 0,
      totalGtAddresseePairs: 0,
    },
  };

  for (const slug of selectedSlugs) {
    const novelDir = join(corpusDir, slug);
    const novelTextPath = join(novelDir, 'novel_text.txt');
    const characterInfoPath = join(novelDir, 'character_info.csv');
    const quotationInfoPath = join(novelDir, 'quotation_info.csv');

    for (const requiredPath of [novelTextPath, characterInfoPath, quotationInfoPath]) {
      if (!existsSync(requiredPath)) {
        throw new Error(`Missing required PDNC file "${requiredPath}" for novel "${slug}".`);
      }
    }

    const novelText = readFileSync(novelTextPath, 'utf8');
    const { characters, aliasToCanonicalId } = parseCharacterInfoCsv(
      readFileSync(characterInfoPath, 'utf8'),
      characterInfoPath,
    );
    const quotations = parseQuotationInfoCsv(
      readFileSync(quotationInfoPath, 'utf8'),
      aliasToCanonicalId,
      quotationInfoPath,
    );

    const existingByRequestKey = preloadedExistingBySlug.get(slug) ?? new Map();

    let novelChaptersSkipped = 0;
    const novelProvider =
      resume && existingByRequestKey.size > 0
        ? {
            id: provider.id,
            displayName: provider.displayName,
            async suggestStoryAnalysis(request, requestOptions) {
              const key = computeAiRequestKey(request);
              const cached = existingByRequestKey.get(key);
              if (cached) {
                if (cached.response.provider !== provider.id || cached.response.model !== model) {
                  throw new Error(
                    `Cached fixture for novel "${slug}" (${key}) has provenance ` +
                      `"${cached.response.provider}/${cached.response.model}", expected "${provider.id}/${model}".`,
                  );
                }
                novelChaptersSkipped += 1;
                return cached.response;
              }
              return provider.suggestStoryAnalysis(request, requestOptions);
            },
          }
        : provider;

    const recordedChapters = [];
    const evalResult = await evaluateNovelWithAi({
      slug,
      novelText,
      characters,
      aliasToCanonicalId,
      quotations,
      provider: novelProvider,
      analyze,
      maxChapterChars,
      maxChapters,
      strictFixtures: true,
      onChapter: (chapterInfo) => {
        if (chapterInfo.usedAi && chapterInfo.response) {
          recordedChapters.push({
            id: buildPdncFixtureId(slug, chapterInfo.chapter, chapterInfo.requestKey),
            novel: slug,
            chapter: chapterInfo.chapter,
            startOffset: chapterInfo.startOffset,
            endOffset: chapterInfo.endOffset,
            requestKey: chapterInfo.requestKey,
            response: chapterInfo.response,
          });
          if (!existingByRequestKey.has(chapterInfo.requestKey)) {
            writeNovelAiFixtures(
              fixturesDir,
              {
                novel: slug,
                chapters: mergeRecordedWithRemainingCachedChapters(
                  recordedChapters,
                  existingByRequestKey,
                ),
              },
              { apiKey: apiKey || null },
            );
          }
        }
      },
    });

    const finalChapters =
      maxChapters !== null
        ? mergeRecordedWithRemainingCachedChapters(recordedChapters, existingByRequestKey)
        : recordedChapters;
    writeNovelAiFixtures(
      fixturesDir,
      { novel: slug, chapters: finalChapters },
      { apiKey: apiKey || null },
    );

    totalChaptersRecorded += recordedChapters.length;
    totalChaptersSkipped += novelChaptersSkipped;
    manifestNovels[slug] = {
      split: evalResult.split,
      chaptersRecorded: recordedChapters.length,
      speakerAccuracy: evalResult.speakerAccuracy,
      mapEdgeAgreement: evalResult.mapEdgeAgreement,
    };

    for (const bucket of [totals.overall, totals[evalResult.split]]) {
      bucket.correctSpeakers += evalResult.correctSpeakers;
      bucket.totalQuotations += evalResult.totalQuotations;
      bucket.agreeingMapEdges += evalResult.agreeingMapEdges;
      bucket.totalMapEdges += evalResult.totalMapEdges;
      bucket.totalGtAddresseePairs += evalResult.totalGtAddresseePairs;
    }

    if (!quiet) {
      const skippedNote =
        novelChaptersSkipped > 0 ? ` (${novelChaptersSkipped} reused via --resume)` : '';
      console.log(
        `Recorded ${slug} (${evalResult.split}): ${recordedChapters.length} chapter(s)${skippedNote}, speakerAccuracy.ai=${evalResult.speakerAccuracy}, mapEdgeAgreement.ai=${evalResult.mapEdgeAgreement}`,
      );
    }
  }

  const manifest = {
    schemaVersion: PDNC_FIXTURE_SCHEMA_VERSION,
    provider: provider.id,
    model,
    recordedAt: options.recordedAt ?? new Date().toISOString(),
    novels: manifestNovels,
  };
  writePdncFixtureManifest(fixturesDir, manifest, { apiKey: apiKey || null });

  const summary = {
    overall: roundScore(totals.overall.correctSpeakers, totals.overall.totalQuotations),
    dev: roundScore(totals.dev.correctSpeakers, totals.dev.totalQuotations),
    heldOut: roundScore(totals.heldOut.correctSpeakers, totals.heldOut.totalQuotations),
    mapEdgeAgreement: {
      overall: roundScore(
        2 * totals.overall.agreeingMapEdges,
        totals.overall.totalMapEdges + totals.overall.totalGtAddresseePairs,
      ),
      dev: roundScore(
        2 * totals.dev.agreeingMapEdges,
        totals.dev.totalMapEdges + totals.dev.totalGtAddresseePairs,
      ),
      heldOut: roundScore(
        2 * totals.heldOut.agreeingMapEdges,
        totals.heldOut.totalMapEdges + totals.heldOut.totalGtAddresseePairs,
      ),
    },
  };

  if (!quiet) {
    console.log(
      `Recorded ${selectedSlugs.length} novel(s), ${totalChaptersRecorded} chapter fixture(s) into ${fixturesDir}: ` +
        `speakerAccuracy.ai overall=${summary.overall}, dev=${summary.dev}, heldOut=${summary.heldOut}; ` +
        `mapEdgeAgreement.ai overall=${summary.mapEdgeAgreement.overall}, dev=${summary.mapEdgeAgreement.dev}, heldOut=${summary.mapEdgeAgreement.heldOut}`,
    );
  }

  return {
    skipped: false,
    novelsRecorded: selectedSlugs.length,
    chaptersRecorded: totalChaptersRecorded,
    chaptersSkipped: totalChaptersSkipped,
    summary,
  };
}

function formatPct(ratio) {
  return `${(ratio * 100).toFixed(2)}%`;
}

function requireMetricValue(scoreMap, metric, source) {
  if (!Object.prototype.hasOwnProperty.call(scoreMap, metric)) {
    throw new Error(`${source}: missing required metric "${metric}".`);
  }
  return scoreMap[metric].value;
}

function writeSummaryOutputs(markdown, { reportPath = null, stepSummaryPath = null }) {
  if (reportPath) {
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, markdown);
  }
  if (stepSummaryPath) {
    mkdirSync(dirname(stepSummaryPath), { recursive: true });
    appendFileSync(stepSummaryPath, markdown);
  }
}

/**
 * Updates `pdnc.speakerAccuracy.ai`, `.ai.dev`, and `.ai.heldOut` in
 * `scores/baseline.json` from the offline-replayed `.scores/pdnc.json` result
 * (raise-only: never lowers any baseline score), regenerates `docs/SCORES.md`,
 * and ticks the M4 score box in `ROADMAP.md` only when AI speaker accuracy is
 * strictly above the rule-based score on both dev and held-out novels.
 *
 * If the replayed overall AI score is not above the rule-based
 * `pdnc.speakerAccuracy`, leaves `scores/baseline.json`, `docs/SCORES.md`, and
 * `ROADMAP.md` untouched and records a clear explanation in the step summary.
 */
export function updateBaselineFromReplayedScores(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const providerId =
    typeof options.providerId === 'string' && isSelectableAiProviderId(options.providerId)
      ? options.providerId
      : DEFAULT_TEXT_AI_PROVIDER;
  const isDefaultAnthropic = providerId === DEFAULT_TEXT_AI_PROVIDER;
  const speakerPrefix = isDefaultAnthropic
    ? 'pdnc.speakerAccuracy.ai'
    : `pdnc.speakerAccuracy.ai.${providerId}`;
  const mapPrefix = isDefaultAnthropic
    ? 'pdnc.mapEdgeAgreement.ai'
    : `pdnc.mapEdgeAgreement.ai.${providerId}`;
  const speakerMetrics = [speakerPrefix, `${speakerPrefix}.dev`, `${speakerPrefix}.heldOut`];
  const mapMetrics = [mapPrefix, `${mapPrefix}.dev`, `${mapPrefix}.heldOut`];
  const replayedScoresPath = options.replayedScoresPath ?? DEFAULT_SCORE_FILE;
  const baselinePath = options.baselinePath ?? DEFAULT_BASELINE_PATH;
  const scoresDocPath = options.scoresDocPath ?? DEFAULT_SCORES_DOC_PATH;
  const roadmapPath = options.roadmapPath ?? DEFAULT_ROADMAP_PATH;
  const reportPath = options.reportPath ? resolve(cwd, options.reportPath) : null;
  const stepSummaryPath =
    options.stepSummaryPath !== undefined
      ? options.stepSummaryPath
      : process.env.GITHUB_STEP_SUMMARY || null;
  const quiet = options.quiet ?? false;

  const replayedFullPath = resolve(cwd, replayedScoresPath);
  const baselineFullPath = resolve(cwd, baselinePath);
  const roadmapFullPath = resolve(cwd, roadmapPath);

  const replayed = readScoreFile(replayedFullPath);
  const baseline = readScoreFile(baselineFullPath);

  const ruleOverall = requireMetricValue(replayed, 'pdnc.speakerAccuracy', replayedScoresPath);
  const ruleDev = requireMetricValue(replayed, 'pdnc.speakerAccuracy.dev', replayedScoresPath);
  const ruleHeldOut = requireMetricValue(replayed, 'pdnc.speakerAccuracy.heldOut', replayedScoresPath);

  const aiOverall = requireMetricValue(replayed, speakerMetrics[0], replayedScoresPath);
  const aiDev = requireMetricValue(replayed, speakerMetrics[1], replayedScoresPath);
  const aiHeldOut = requireMetricValue(replayed, speakerMetrics[2], replayedScoresPath);

  const prevAiOverall = baseline[speakerMetrics[0]]?.value ?? null;
  const prevAiDev = baseline[speakerMetrics[1]]?.value ?? null;
  const prevAiHeldOut = baseline[speakerMetrics[2]]?.value ?? null;

  const aiAboveRuleOverall = isBetter(aiOverall, ruleOverall, 'higher');
  const aiAboveRuleDev = isBetter(aiDev, ruleDev, 'higher');
  const aiAboveRuleHeldOut = isBetter(aiHeldOut, ruleHeldOut, 'higher');

  const hasMapMetrics =
    Object.prototype.hasOwnProperty.call(replayed, mapMetrics[0]) &&
    Object.prototype.hasOwnProperty.call(replayed, mapMetrics[1]) &&
    Object.prototype.hasOwnProperty.call(replayed, mapMetrics[2]) &&
    Object.prototype.hasOwnProperty.call(replayed, 'pdnc.mapEdgeAgreement') &&
    Object.prototype.hasOwnProperty.call(replayed, 'pdnc.mapEdgeAgreement.dev') &&
    Object.prototype.hasOwnProperty.call(replayed, 'pdnc.mapEdgeAgreement.heldOut');

  const ruleMapOverall = hasMapMetrics ? replayed['pdnc.mapEdgeAgreement'].value : null;
  const ruleMapDev = hasMapMetrics ? replayed['pdnc.mapEdgeAgreement.dev'].value : null;
  const ruleMapHeldOut = hasMapMetrics ? replayed['pdnc.mapEdgeAgreement.heldOut'].value : null;
  const aiMapOverall = hasMapMetrics ? replayed[mapMetrics[0]].value : null;
  const aiMapDev = hasMapMetrics ? replayed[mapMetrics[1]].value : null;
  const aiMapHeldOut = hasMapMetrics ? replayed[mapMetrics[2]].value : null;
  const prevAiMapOverall = baseline[mapMetrics[0]]?.value ?? null;
  const prevAiMapDev = baseline[mapMetrics[1]]?.value ?? null;
  const prevAiMapHeldOut = baseline[mapMetrics[2]]?.value ?? null;

  const aiMapAboveRuleOverall =
    hasMapMetrics && isBetter(aiMapOverall, ruleMapOverall, 'higher');
  const aiMapAboveRuleDev = hasMapMetrics && isBetter(aiMapDev, ruleMapDev, 'higher');
  const aiMapAboveRuleHeldOut = hasMapMetrics && isBetter(aiMapHeldOut, ruleMapHeldOut, 'higher');

  const tableLines = [
    '## PDNC AI Live Evaluation Summary',
    '',
    '### Speaker Accuracy',
    '',
    '| Split | Rule-based | AI (replayed) | Previous AI baseline | Above rule-based? |',
    '|---|---:|---:|---:|---|',
    `| **Overall** | ${formatPct(ruleOverall)} (\`${ruleOverall}\`) | ${formatPct(aiOverall)} (\`${aiOverall}\`) | ${prevAiOverall === null ? '—' : `${formatPct(prevAiOverall)} (\`${prevAiOverall}\`)`} | ${aiAboveRuleOverall ? 'Yes' : 'No'} |`,
    `| Dev | ${formatPct(ruleDev)} (\`${ruleDev}\`) | ${formatPct(aiDev)} (\`${aiDev}\`) | ${prevAiDev === null ? '—' : `${formatPct(prevAiDev)} (\`${prevAiDev}\`)`} | ${aiAboveRuleDev ? 'Yes' : 'No'} |`,
    `| Held-out | ${formatPct(ruleHeldOut)} (\`${ruleHeldOut}\`) | ${formatPct(aiHeldOut)} (\`${aiHeldOut}\`) | ${prevAiHeldOut === null ? '—' : `${formatPct(prevAiHeldOut)} (\`${prevAiHeldOut}\`)`} | ${aiAboveRuleHeldOut ? 'Yes' : 'No'} |`,
    '',
  ];

  if (hasMapMetrics) {
    tableLines.push(
      '### Map Edge Agreement',
      '',
      '| Split | Rule-based | AI (replayed) | Previous AI baseline | Above rule-based? |',
      '|---|---:|---:|---:|---|',
      `| **Overall** | ${formatPct(ruleMapOverall)} (\`${ruleMapOverall}\`) | ${formatPct(aiMapOverall)} (\`${aiMapOverall}\`) | ${prevAiMapOverall === null ? '—' : `${formatPct(prevAiMapOverall)} (\`${prevAiMapOverall}\`)`} | ${aiMapAboveRuleOverall ? 'Yes' : 'No'} |`,
      `| Dev | ${formatPct(ruleMapDev)} (\`${ruleMapDev}\`) | ${formatPct(aiMapDev)} (\`${aiMapDev}\`) | ${prevAiMapDev === null ? '—' : `${formatPct(prevAiMapDev)} (\`${prevAiMapDev}\`)`} | ${aiMapAboveRuleDev ? 'Yes' : 'No'} |`,
      `| Held-out | ${formatPct(ruleMapHeldOut)} (\`${ruleMapHeldOut}\`) | ${formatPct(aiMapHeldOut)} (\`${aiMapHeldOut}\`) | ${prevAiMapHeldOut === null ? '—' : `${formatPct(prevAiMapHeldOut)} (\`${prevAiMapHeldOut}\`)`} | ${aiMapAboveRuleHeldOut ? 'Yes' : 'No'} |`,
      '',
    );
  }

  // Raise-only baseline update across every emitted AI metric:
  // write any emitted metric that is missing from baseline or strictly higher,
  // and never lower an existing baseline value.
  const emittedMetrics = [...speakerMetrics, ...(hasMapMetrics ? mapMetrics : [])];
  const updatedMetrics = [];
  for (const metric of emittedMetrics) {
    const nextValue = replayed[metric].value;
    const prevEntry = baseline[metric];
    if (!prevEntry || isBetter(nextValue, prevEntry.value, 'higher')) {
      baseline[metric] = { value: nextValue, better: 'higher' };
      updatedMetrics.push({
        metric,
        before: prevEntry ? prevEntry.value : null,
        after: nextValue,
      });
    }
  }

  const updatedBaseline = updatedMetrics.length > 0;
  if (!updatedBaseline && !aiAboveRuleOverall && !aiMapAboveRuleOverall) {
    const summaryMarkdown = [
      ...tableLines,
      `**Baseline not updated:** replayed \`pdnc.speakerAccuracy.ai\` (${aiOverall}) is not above the rule-based \`pdnc.speakerAccuracy\` (${ruleOverall})${hasMapMetrics ? ` and \`pdnc.mapEdgeAgreement.ai\` (${aiMapOverall}) is not above \`pdnc.mapEdgeAgreement\` (${ruleMapOverall})` : ''}. Left \`${baselinePath}\`, \`${scoresDocPath}\`, and \`${roadmapPath}\` unchanged.`,
      '',
    ].join('\n');

    writeSummaryOutputs(summaryMarkdown, { reportPath, stepSummaryPath });
    if (!quiet) {
      console.log(
        `AI score (${aiOverall}) is not above rule-based pdnc.speakerAccuracy (${ruleOverall}); leaving ${baselinePath}, ${scoresDocPath}, and ${roadmapPath} unchanged.`,
      );
    }

    return {
      aiAboveRuleOverall: false,
      aiAboveRuleDev,
      aiAboveRuleHeldOut,
      updatedMetrics: [],
      updatedBaseline: false,
      updatedScoresDoc: false,
      tickedRoadmap: false,
      summaryMarkdown,
    };
  }

  if (updatedBaseline) {
    validateScoreMap(baseline, baselineFullPath);
    writeFileSync(baselineFullPath, JSON.stringify(baseline, null, 2) + '\n');
  }

  generateScoresReport({
    cwd,
    scoresPath: baselinePath,
    outputPath: scoresDocPath,
    quiet: true,
  });

  let tickedRoadmap = false;
  const roadmapNotes = [];
  if (isDefaultAnthropic && aiAboveRuleOverall && aiAboveRuleDev && aiAboveRuleHeldOut) {
    if (!existsSync(roadmapFullPath)) {
      throw new Error(`Missing roadmap file "${roadmapPath}".`);
    }
    const roadmapText = readFileSync(roadmapFullPath, 'utf8');
    if (roadmapText.includes(ROADMAP_M4_AI_SCORE_UNCHECKED)) {
      const updatedRoadmap = roadmapText.replace(
        ROADMAP_M4_AI_SCORE_UNCHECKED,
        ROADMAP_M4_AI_SCORE_CHECKED,
      );
      writeFileSync(roadmapFullPath, updatedRoadmap);
      tickedRoadmap = true;
      roadmapNotes.push(
        `Ticked the M4 AI score box in \`${roadmapPath}\` (AI beat rule-based on both dev and held-out novels).`,
      );
    } else if (roadmapText.includes(ROADMAP_M4_AI_SCORE_CHECKED)) {
      roadmapNotes.push(`M4 AI score box in \`${roadmapPath}\` is already ticked.`);
    } else {
      throw new Error(`Could not find M4 AI score checkbox in "${roadmapPath}".`);
    }
  } else {
    roadmapNotes.push(
      `Left the M4 AI score box unticked in \`${roadmapPath}\` because AI did not beat rule-based on both dev and held-out novels.`,
    );
  }

  if (isDefaultAnthropic && hasMapMetrics) {
    const m5Met =
      (ruleMapDev >= M5_MAP_AGREEMENT_TARGET && ruleMapHeldOut >= M5_MAP_AGREEMENT_TARGET) ||
      (aiMapDev >= M5_MAP_AGREEMENT_TARGET && aiMapHeldOut >= M5_MAP_AGREEMENT_TARGET);
    if (m5Met && existsSync(roadmapFullPath)) {
      const roadmapText = readFileSync(roadmapFullPath, 'utf8');
      if (roadmapText.includes(ROADMAP_M5_MAP_AGREEMENT_UNCHECKED)) {
        writeFileSync(
          roadmapFullPath,
          roadmapText.replace(ROADMAP_M5_MAP_AGREEMENT_UNCHECKED, ROADMAP_M5_MAP_AGREEMENT_CHECKED),
        );
        tickedRoadmap = true;
        roadmapNotes.push(
          `Ticked the M5 map edge agreement box in \`${roadmapPath}\` (>= 70% on both dev and held-out novels).`,
        );
      }
    }
  }

  const roadmapNote = roadmapNotes.join(' ');

  const baselineNote = updatedBaseline
    ? `Raised ${updatedMetrics.map((m) => `\`${m.metric}\` (${m.before ?? '—'} -> ${m.after})`).join(', ')} in \`${baselinePath}\` and regenerated \`${scoresDocPath}\`.`
    : `No baseline metric needed raising in \`${baselinePath}\` (existing baseline values were already >= replayed scores); regenerated \`${scoresDocPath}\`.`;

  const summaryMarkdown = [...tableLines, `- ${baselineNote}`, `- ${roadmapNote}`, ''].join('\n');

  writeSummaryOutputs(summaryMarkdown, { reportPath, stepSummaryPath });
  if (!quiet) {
    console.log(baselineNote);
    console.log(roadmapNote);
  }

  return {
    aiAboveRuleOverall,
    aiAboveRuleDev,
    aiAboveRuleHeldOut,
    updatedMetrics,
    updatedBaseline,
    updatedScoresDoc: true,
    tickedRoadmap,
    summaryMarkdown,
  };
}

async function main() {
  const args = parseRecordArgs(process.argv.slice(2));

  if (args.verifyNoSecrets) {
    const targets = [args.fixturesDir, ...args.checkFiles];
    const { filesChecked } = verifyFilesContainNoSecrets(targets, {
      apiKey: getProviderApiKeyFromEnv(args.providerId) || null,
    });
    console.log(`ok: verified ${filesChecked.length} file(s) contain no secrets.`);
    return;
  }

  if (args.applyReplayedScores) {
    updateBaselineFromReplayedScores({
      providerId: args.providerId,
      replayedScoresPath: args.replayedScoresPath,
      baselinePath: args.baselinePath,
      scoresDocPath: args.scoresDocPath,
      roadmapPath: args.roadmapPath,
      reportPath: args.reportPath,
      ...(args.stepSummaryPath !== null ? { stepSummaryPath: args.stepSummaryPath } : {}),
    });
    return;
  }

  await recordPdncAiFixtures(args);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    let rawMessage = err instanceof Error ? err.message : String(err);
    for (const vars of Object.values(PROVIDER_ENV_VARS)) {
      for (const envName of vars) {
        const key = process.env[envName];
        if (key) {
          rawMessage = redactApiKey(rawMessage, key);
        }
      }
    }
    console.error(rawMessage);
    process.exit(1);
  });
}
