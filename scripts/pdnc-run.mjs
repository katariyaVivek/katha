// Standalone Node 22 PDNC (Project Dialogism Novel Corpus) evaluation runner.
// Imports Katha's pure TypeScript analysis pipeline (`src/analysis/index.ts`) directly via
// Node 22 native type-stripping, evaluates all novels under `.suites/pdnc/data/`, validates
// the resulting metrics, and writes `.scores/pdnc.json`.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { analyzeStory } from '../src/analysis/index.ts';
import { HELD_OUT_NOVEL_SLUGS, parseAliasesField, parseCsv } from './check-pdnc-leakage.mjs';
import { validateScoreMap } from './score-schema.mjs';

export const DEFAULT_CORPUS_DIR = '.suites/pdnc/data';
export const DEFAULT_SCORE_FILE = '.scores/pdnc.json';

const HELD_OUT_SET = new Set(HELD_OUT_NOVEL_SLUGS);

export function normalizeEntityName(name) {
  return String(name ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function isHeldOutNovel(slug) {
  return HELD_OUT_SET.has(slug);
}

export function roundScore(numerator, denominator) {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator < 0) {
    throw new Error(`Invalid score ratio: ${numerator} / ${denominator}`);
  }
  if (denominator === 0) return 0;
  return Math.round((numerator / denominator) * 1e6) / 1e6;
}

export function computeF1(precision, recall) {
  return roundScore(2 * precision * recall, precision + recall);
}

function removeStaleScoreFile(scoreFile) {
  if (existsSync(scoreFile)) {
    rmSync(scoreFile, { force: true });
  }
}

export function parsePdncRunArgs(argv = process.argv.slice(2)) {
  let corpusDir = DEFAULT_CORPUS_DIR;
  let scoreFile = DEFAULT_SCORE_FILE;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--corpus-dir') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--corpus-dir requires a directory path argument');
      }
      corpusDir = next;
      i += 1;
    } else if (arg.startsWith('--corpus-dir=')) {
      const value = arg.slice('--corpus-dir='.length);
      if (!value) {
        throw new Error('--corpus-dir requires a directory path argument');
      }
      corpusDir = value;
    } else if (arg === '--score-file') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--score-file requires a file path argument');
      }
      scoreFile = next;
      i += 1;
    } else if (arg.startsWith('--score-file=')) {
      const value = arg.slice('--score-file='.length);
      if (!value) {
        throw new Error('--score-file requires a file path argument');
      }
      scoreFile = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { corpusDir, scoreFile };
}

export function parseQuoteByteSpans(raw, source) {
  let parsed;
  try {
    parsed = JSON.parse(String(raw ?? ''));
  } catch (err) {
    throw new Error(
      `${source}: invalid quoteByteSpans JSON (${err instanceof Error ? err.message : String(err)})`,
    );
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`${source}: quoteByteSpans must be a JSON array`);
  }
  return parsed.map((pair, index) => {
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      !Number.isInteger(pair[0]) ||
      !Number.isInteger(pair[1]) ||
      pair[0] < 0 ||
      pair[1] < pair[0]
    ) {
      throw new Error(`${source}: invalid span at index ${index}`);
    }
    return { start: pair[0], end: pair[1] };
  });
}

export function parseCharacterInfoCsv(content, source = 'character_info.csv') {
  const rows = parseCsv(content);
  if (rows.length === 0) {
    throw new Error(`${source}: CSV file is empty`);
  }

  const header = rows[0].map((cell) => cell.trim());
  const idIdx = header.indexOf('Character ID');
  const mainNameIdx = header.indexOf('Main Name');
  const aliasesIdx = header.indexOf('Aliases');

  if (mainNameIdx < 0 || aliasesIdx < 0) {
    throw new Error(`${source}: missing required "Main Name" or "Aliases" column`);
  }

  const characters = [];
  const aliasToCanonicalId = new Map();

  // Pass 1: parse character rows and register all normalized Main Name entries first
  // so an earlier character's alias can never override a later character's Main Name.
  for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    if (!row.some((cell) => cell.trim() !== '')) continue;

    const rawId = idIdx >= 0 ? (row[idIdx] ?? '').trim() : '';
    const mainName = (row[mainNameIdx] ?? '').trim();
    if (!mainName) continue;

    const canonicalId = rawId || mainName;
    const aliases = parseAliasesField(row[aliasesIdx] ?? '');
    const normalizedNames = new Set();

    const normMain = normalizeEntityName(mainName);
    if (normMain) {
      normalizedNames.add(normMain);
      if (!aliasToCanonicalId.has(normMain)) {
        aliasToCanonicalId.set(normMain, canonicalId);
      }
    }

    for (const alias of aliases) {
      const normAlias = normalizeEntityName(alias);
      if (!normAlias) continue;
      normalizedNames.add(normAlias);
    }

    characters.push({
      id: canonicalId,
      mainName,
      aliases,
      normalizedNames,
    });
  }

  // Pass 2: register aliases only when they do not collide with any Main Name or earlier alias.
  for (const character of characters) {
    for (const alias of character.aliases) {
      const normAlias = normalizeEntityName(alias);
      if (!normAlias) continue;
      if (!aliasToCanonicalId.has(normAlias)) {
        aliasToCanonicalId.set(normAlias, character.id);
      }
    }
  }

  return { characters, aliasToCanonicalId };
}

export function parseQuotationInfoCsv(content, aliasToCanonicalId, source = 'quotation_info.csv') {
  const rows = parseCsv(content);
  if (rows.length === 0) {
    throw new Error(`${source}: CSV file is empty`);
  }

  const header = rows[0].map((cell) => cell.trim());
  const quoteIdIdx = header.indexOf('quoteID');
  const quoteTextIdx = header.indexOf('quoteText');
  const spansIdx = header.indexOf('quoteByteSpans');
  const speakerIdx = header.indexOf('speaker');

  if (quoteIdIdx < 0 || quoteTextIdx < 0 || spansIdx < 0 || speakerIdx < 0) {
    throw new Error(
      `${source}: missing required columns ("quoteID", "quoteText", "quoteByteSpans", "speaker")`,
    );
  }

  const quotations = [];
  for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    if (!row.some((cell) => cell.trim() !== '')) continue;

    const id = (row[quoteIdIdx] ?? '').trim();
    const text = row[quoteTextIdx] ?? '';
    const spans = parseQuoteByteSpans(row[spansIdx], `${source}:${rowIndex + 1}`);
    const speaker = (row[speakerIdx] ?? '').trim();
    const normSpeaker = normalizeEntityName(speaker);
    const canonicalSpeakerId = aliasToCanonicalId.get(normSpeaker) ?? normSpeaker;

    quotations.push({
      id,
      text,
      spans,
      speaker,
      canonicalSpeakerId,
    });
  }

  return quotations;
}

export function scoreNovel({
  slug,
  novelText,
  characters,
  aliasToCanonicalId,
  quotations,
  analyze = analyzeStory,
}) {
  const analysisResult = analyze({
    text: novelText,
    quotations: quotations.map((q) => ({
      id: q.id,
      text: q.text,
      spans: q.spans,
    })),
  });

  const predictedByQuoteId = new Map();
  for (const attribution of analysisResult?.quotations ?? []) {
    if (attribution && typeof attribution.quoteId === 'string') {
      predictedByQuoteId.set(attribution.quoteId, attribution);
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

  const discoveredNames = new Set();
  let discoveredCharacters = 0;
  let validCharacterClusters = 0;
  for (const character of analysisResult?.characters ?? []) {
    if (!character) continue;
    discoveredCharacters += 1;

    const matchedGroundTruthIds = new Set();
    const normMain = normalizeEntityName(character.mainName);
    if (normMain) {
      discoveredNames.add(normMain);
      const matchedId = aliasToCanonicalId.get(normMain);
      if (matchedId !== undefined) matchedGroundTruthIds.add(matchedId);
    }
    for (const alias of character.aliases ?? []) {
      const normAlias = normalizeEntityName(alias);
      if (!normAlias) continue;
      discoveredNames.add(normAlias);
      const matchedId = aliasToCanonicalId.get(normAlias);
      if (matchedId !== undefined) matchedGroundTruthIds.add(matchedId);
    }

    if (matchedGroundTruthIds.size === 1) {
      validCharacterClusters += 1;
    }
  }

  let recalledCharacters = 0;
  for (const character of characters) {
    for (const normName of character.normalizedNames) {
      if (discoveredNames.has(normName)) {
        recalledCharacters += 1;
        break;
      }
    }
  }

  const characterRecall = roundScore(recalledCharacters, characters.length);
  const characterPrecision = roundScore(validCharacterClusters, discoveredCharacters);
  const characterF1 = computeF1(characterPrecision, characterRecall);

  return {
    slug,
    split: isHeldOutNovel(slug) ? 'heldOut' : 'dev',
    correctSpeakers,
    totalQuotations: quotations.length,
    speakerAccuracy: roundScore(correctSpeakers, quotations.length),
    recalledCharacters,
    totalCharacters: characters.length,
    characterRecall,
    validCharacterClusters,
    discoveredCharacters,
    characterPrecision,
    characterF1,
  };
}

export function listPdncNovels(corpusDir = DEFAULT_CORPUS_DIR) {
  if (!existsSync(corpusDir)) {
    throw new Error(
      `Missing PDNC corpus at "${corpusDir}". Run "npm run suites:fetch" first.`,
    );
  }
  const slugs = readdirSync(corpusDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  if (slugs.length === 0) {
    throw new Error(`No PDNC novel directories found in "${corpusDir}".`);
  }

  return slugs;
}

export function runPdncScoring(options = {}) {
  const corpusDir = options.corpusDir ?? DEFAULT_CORPUS_DIR;
  const scoreFile = options.scoreFile ?? DEFAULT_SCORE_FILE;
  const analyze = options.analyze ?? analyzeStory;
  const quiet = options.quiet ?? false;

  removeStaleScoreFile(scoreFile);

  const slugs = listPdncNovels(corpusDir);

  const totals = {
    overall: {
      novels: 0,
      correctSpeakers: 0,
      totalQuotations: 0,
      recalledCharacters: 0,
      totalCharacters: 0,
      validCharacterClusters: 0,
      discoveredCharacters: 0,
    },
    dev: {
      novels: 0,
      correctSpeakers: 0,
      totalQuotations: 0,
      recalledCharacters: 0,
      totalCharacters: 0,
      validCharacterClusters: 0,
      discoveredCharacters: 0,
    },
    heldOut: {
      novels: 0,
      correctSpeakers: 0,
      totalQuotations: 0,
      recalledCharacters: 0,
      totalCharacters: 0,
      validCharacterClusters: 0,
      discoveredCharacters: 0,
    },
  };

  const novelResults = [];

  for (const slug of slugs) {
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

    const result = scoreNovel({
      slug,
      novelText,
      characters,
      aliasToCanonicalId,
      quotations,
      analyze,
    });
    novelResults.push(result);

    for (const bucket of [totals.overall, totals[result.split]]) {
      bucket.novels += 1;
      bucket.correctSpeakers += result.correctSpeakers;
      bucket.totalQuotations += result.totalQuotations;
      bucket.recalledCharacters += result.recalledCharacters;
      bucket.totalCharacters += result.totalCharacters;
      bucket.validCharacterClusters += result.validCharacterClusters;
      bucket.discoveredCharacters += result.discoveredCharacters;
    }
  }

  const overallRecall = roundScore(totals.overall.recalledCharacters, totals.overall.totalCharacters);
  const devRecall = roundScore(totals.dev.recalledCharacters, totals.dev.totalCharacters);
  const heldOutRecall = roundScore(totals.heldOut.recalledCharacters, totals.heldOut.totalCharacters);

  const overallPrecision = roundScore(
    totals.overall.validCharacterClusters,
    totals.overall.discoveredCharacters,
  );
  const devPrecision = roundScore(totals.dev.validCharacterClusters, totals.dev.discoveredCharacters);
  const heldOutPrecision = roundScore(
    totals.heldOut.validCharacterClusters,
    totals.heldOut.discoveredCharacters,
  );

  const scores = {
    'pdnc.speakerAccuracy': {
      value: roundScore(totals.overall.correctSpeakers, totals.overall.totalQuotations),
      better: 'higher',
    },
    'pdnc.speakerAccuracy.dev': {
      value: roundScore(totals.dev.correctSpeakers, totals.dev.totalQuotations),
      better: 'higher',
    },
    'pdnc.speakerAccuracy.heldOut': {
      value: roundScore(totals.heldOut.correctSpeakers, totals.heldOut.totalQuotations),
      better: 'higher',
    },
    'pdnc.characterRecall': {
      value: overallRecall,
      better: 'higher',
    },
    'pdnc.characterRecall.dev': {
      value: devRecall,
      better: 'higher',
    },
    'pdnc.characterRecall.heldOut': {
      value: heldOutRecall,
      better: 'higher',
    },
    'pdnc.characterPrecision': {
      value: overallPrecision,
      better: 'higher',
    },
    'pdnc.characterPrecision.dev': {
      value: devPrecision,
      better: 'higher',
    },
    'pdnc.characterPrecision.heldOut': {
      value: heldOutPrecision,
      better: 'higher',
    },
    'pdnc.characterF1': {
      value: computeF1(overallPrecision, overallRecall),
      better: 'higher',
    },
    'pdnc.characterF1.dev': {
      value: computeF1(devPrecision, devRecall),
      better: 'higher',
    },
    'pdnc.characterF1.heldOut': {
      value: computeF1(heldOutPrecision, heldOutRecall),
      better: 'higher',
    },
  };

  for (const novelResult of novelResults) {
    scores[`pdnc.speakerAccuracy.${novelResult.slug}`] = {
      value: novelResult.speakerAccuracy,
      better: 'higher',
    };
  }

  validateScoreMap(scores, scoreFile);
  mkdirSync(dirname(scoreFile), { recursive: true });
  writeFileSync(scoreFile, JSON.stringify(scores, null, 2) + '\n');

  if (!quiet) {
    console.log(
      `PDNC overall (${totals.overall.novels} novels, ${totals.overall.totalQuotations} quotes, ${totals.overall.totalCharacters} characters): ` +
        `speakerAccuracy=${scores['pdnc.speakerAccuracy'].value}, characterRecall=${scores['pdnc.characterRecall'].value}, ` +
        `characterPrecision=${scores['pdnc.characterPrecision'].value}, characterF1=${scores['pdnc.characterF1'].value}`,
    );
    console.log(
      `PDNC dev     (${totals.dev.novels} novels, ${totals.dev.totalQuotations} quotes, ${totals.dev.totalCharacters} characters): ` +
        `speakerAccuracy=${scores['pdnc.speakerAccuracy.dev'].value}, characterRecall=${scores['pdnc.characterRecall.dev'].value}, ` +
        `characterPrecision=${scores['pdnc.characterPrecision.dev'].value}, characterF1=${scores['pdnc.characterF1.dev'].value}`,
    );
    console.log(
      `PDNC heldOut (${totals.heldOut.novels} novels, ${totals.heldOut.totalQuotations} quotes, ${totals.heldOut.totalCharacters} characters): ` +
        `speakerAccuracy=${scores['pdnc.speakerAccuracy.heldOut'].value}, characterRecall=${scores['pdnc.characterRecall.heldOut'].value}, ` +
        `characterPrecision=${scores['pdnc.characterPrecision.heldOut'].value}, characterF1=${scores['pdnc.characterF1.heldOut'].value}`,
    );
    console.log(`Wrote ${scoreFile} (${Object.keys(scores).length} metrics)`);
  }

  return { scores, novelResults, totals };
}

function main() {
  const { corpusDir, scoreFile } = parsePdncRunArgs(process.argv.slice(2));
  runPdncScoring({ corpusDir, scoreFile });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
