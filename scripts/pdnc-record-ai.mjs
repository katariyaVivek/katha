// Records real AI provider answers for PDNC novels chapter by chapter into
// versioned, deterministic, secret-free fixture files under `scores/fixtures/pdnc/`.
//
// Safe without a key: if ANTHROPIC_API_KEY is missing or empty, prints
// "skipped: no key" and exits with code 0 without touching the network or fixtures.
// When a key is present, it is passed solely in the Anthropic request header and
// never logged, printed, or written into any fixture file.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_ANTHROPIC_MODEL,
  createAnthropicAiProvider,
  redactApiKey,
} from '../src/ai/anthropic-provider.ts';
import { analyzeStory } from '../src/analysis/index.ts';
import {
  DEFAULT_MAX_CHAPTER_CHARS,
  DEFAULT_PDNC_FIXTURES_DIR,
  PDNC_FIXTURE_SCHEMA_VERSION,
  buildPdncFixtureId,
  evaluateNovelWithAi,
  writeNovelAiFixtures,
  writePdncFixtureManifest,
} from './pdnc-ai.mjs';
import {
  DEFAULT_CORPUS_DIR,
  listPdncNovels,
  parseCharacterInfoCsv,
  parseQuotationInfoCsv,
  roundScore,
} from './pdnc-run.mjs';

export function parseRecordArgs(argv = process.argv.slice(2)) {
  let corpusDir = DEFAULT_CORPUS_DIR;
  let fixturesDir = DEFAULT_PDNC_FIXTURES_DIR;
  let model = DEFAULT_ANTHROPIC_MODEL;
  let novels = null;
  let maxChapters = null;
  let maxChapterChars = DEFAULT_MAX_CHAPTER_CHARS;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--corpus-dir') {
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
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { corpusDir, fixturesDir, model, novels, maxChapters, maxChapterChars };
}

/**
 * Records chapter-by-chapter AI provider responses for PDNC novels into
 * versioned fixture files under `fixturesDir`.
 *
 * If no custom `provider` is injected and `apiKey` is empty/absent, returns
 * `{ skipped: true, reason: 'no key' }` without making any network calls.
 */
export async function recordPdncAiFixtures(options = {}) {
  const corpusDir = options.corpusDir ?? DEFAULT_CORPUS_DIR;
  const fixturesDir = options.fixturesDir ?? DEFAULT_PDNC_FIXTURES_DIR;
  const model = options.model ?? DEFAULT_ANTHROPIC_MODEL;
  const apiKey =
    typeof options.apiKey === 'string'
      ? options.apiKey.trim()
      : (process.env.ANTHROPIC_API_KEY ?? '').trim();
  const maxChapters = options.maxChapters ?? null;
  const maxChapterChars = options.maxChapterChars ?? DEFAULT_MAX_CHAPTER_CHARS;
  const analyze = options.analyze ?? analyzeStory;
  const quiet = options.quiet ?? false;

  let provider = options.provider ?? null;
  if (!provider) {
    if (apiKey.length === 0) {
      if (!quiet) {
        console.log('skipped: no key (ANTHROPIC_API_KEY is not set)');
      }
      return { skipped: true, reason: 'no key', novelsRecorded: 0, chaptersRecorded: 0 };
    }
    provider = createAnthropicAiProvider({
      enabled: true,
      apiKey,
      model,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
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
  let totalChaptersRecorded = 0;
  const totals = {
    overall: { correctSpeakers: 0, totalQuotations: 0 },
    dev: { correctSpeakers: 0, totalQuotations: 0 },
    heldOut: { correctSpeakers: 0, totalQuotations: 0 },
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
    const { aliasToCanonicalId } = parseCharacterInfoCsv(
      readFileSync(characterInfoPath, 'utf8'),
      characterInfoPath,
    );
    const quotations = parseQuotationInfoCsv(
      readFileSync(quotationInfoPath, 'utf8'),
      aliasToCanonicalId,
      quotationInfoPath,
    );

    const recordedChapters = [];
    const evalResult = await evaluateNovelWithAi({
      slug,
      novelText,
      aliasToCanonicalId,
      quotations,
      provider,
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
        }
      },
    });

    writeNovelAiFixtures(
      fixturesDir,
      { novel: slug, chapters: recordedChapters },
      { apiKey: apiKey || null },
    );

    totalChaptersRecorded += recordedChapters.length;
    manifestNovels[slug] = {
      split: evalResult.split,
      chaptersRecorded: recordedChapters.length,
      speakerAccuracy: evalResult.speakerAccuracy,
    };

    for (const bucket of [totals.overall, totals[evalResult.split]]) {
      bucket.correctSpeakers += evalResult.correctSpeakers;
      bucket.totalQuotations += evalResult.totalQuotations;
    }

    if (!quiet) {
      console.log(
        `Recorded ${slug} (${evalResult.split}): ${recordedChapters.length} chapter(s), speakerAccuracy.ai=${evalResult.speakerAccuracy}`,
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
  };

  if (!quiet) {
    console.log(
      `Recorded ${selectedSlugs.length} novel(s), ${totalChaptersRecorded} chapter fixture(s) into ${fixturesDir}: ` +
        `overall=${summary.overall}, dev=${summary.dev}, heldOut=${summary.heldOut}`,
    );
  }

  return {
    skipped: false,
    novelsRecorded: selectedSlugs.length,
    chaptersRecorded: totalChaptersRecorded,
    summary,
  };
}

async function main() {
  const args = parseRecordArgs(process.argv.slice(2));
  await recordPdncAiFixtures(args);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    const rawMessage = err instanceof Error ? err.message : String(err);
    console.error(redactApiKey(rawMessage, process.env.ANTHROPIC_API_KEY ?? null));
    process.exit(1);
  });
}
