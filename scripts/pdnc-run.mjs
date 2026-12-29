// Standalone Node 22 PDNC (Project Dialogism Novel Corpus) evaluation runner.
// Imports Katha's pure TypeScript analysis pipeline (`src/analysis/index.ts`) directly via
// Node 22 native type-stripping, evaluates all novels under `.suites/pdnc/data/`, validates
// the resulting metrics, and writes `.scores/pdnc.json`.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { analyzeStory, buildRelationshipMap } from '../src/analysis/index.ts';
import {
  DEFAULT_TEXT_AI_PROVIDER,
  isSelectableAiProviderId,
} from '../src/ai/text-provider-catalog.ts';
import { HELD_OUT_NOVEL_SLUGS, parseAliasesField, parseCsv } from './check-pdnc-leakage.mjs';
import {
  DEFAULT_PDNC_FIXTURES_DIR,
  createPdncFixtureProviderForNovel,
  evaluateNovelWithAi,
  hasRecordedPdncFixtures,
  loadPdncFixtureManifest,
} from './pdnc-ai.mjs';
import { installPdncOfflineGuard } from './pdnc-offline-guard.mjs';
import { validateScoreMap } from './score-schema.mjs';

export const DEFAULT_CORPUS_DIR = '.suites/pdnc/data';
export const DEFAULT_SCORE_FILE = '.scores/pdnc.json';

export const EXPECTED_PDNC_DEV_NOVEL_SLUGS = Object.freeze([
  'AHandfulOfDust',
  'APassageToIndia',
  'ARoomWithAView',
  'AlicesAdventuresInWonderland',
  'DaisyMiller',
  'Emma',
  'HardTimes',
  'HowardsEnd',
  'MansfieldPark',
  'NightAndDay',
  'NorthangerAbbey',
  'OliverTwist',
  'Persuasion',
  'SenseAndSensibility',
  'TheAgeOfInnocence',
  'TheAwakening',
  'TheGambler',
  'TheInvisibleMan',
  'TheManWhoWasThursday',
  'TheMysteriousAffairAtStyles',
  'ThePictureOfDorianGray',
  'TheSportOfTheGods',
  'TheSunAlsoRises',
  'WhereAngelsFearToTread',
  'WinnieThePooh',
]);

export const EXPECTED_PDNC_NOVEL_SLUGS = Object.freeze(
  [...EXPECTED_PDNC_DEV_NOVEL_SLUGS, ...HELD_OUT_NOVEL_SLUGS].sort(),
);

const HELD_OUT_SET = new Set(HELD_OUT_NOVEL_SLUGS);
const EXPECTED_PDNC_NOVEL_SET = new Set(EXPECTED_PDNC_NOVEL_SLUGS);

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

function requireNonZeroRatio(numerator, denominator, label) {
  if (!Number.isFinite(denominator) || denominator <= 0) {
    throw new Error(`Invalid zero denominator for ${label} (${numerator} / ${denominator}).`);
  }
  return roundScore(numerator, denominator);
}

function removeStaleScoreFile(scoreFile) {
  if (existsSync(scoreFile)) {
    rmSync(scoreFile, { force: true });
  }
}

export function parsePdncRunArgs(argv = process.argv.slice(2)) {
  let corpusDir = DEFAULT_CORPUS_DIR;
  let scoreFile = DEFAULT_SCORE_FILE;
  let fixturesDir;
  let strictFixtures = false;
  let allowFixtureFallback = false;
  let allowPartialCorpus = false;
  let providerId;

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
    } else if (arg === '--fixtures-dir') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--fixtures-dir requires a directory path argument');
      }
      fixturesDir = next;
      i += 1;
    } else if (arg.startsWith('--fixtures-dir=')) {
      const value = arg.slice('--fixtures-dir='.length);
      if (!value) {
        throw new Error('--fixtures-dir requires a directory path argument');
      }
      fixturesDir = value;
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
    } else if (arg === '--strict-fixtures') {
      strictFixtures = true;
    } else if (arg === '--allow-fixture-fallback') {
      allowFixtureFallback = true;
    } else if (arg === '--allow-partial-corpus') {
      allowPartialCorpus = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (strictFixtures && allowFixtureFallback) {
    throw new Error('Cannot combine --strict-fixtures and --allow-fixture-fallback.');
  }

  return {
    corpusDir,
    scoreFile,
    ...(fixturesDir !== undefined ? { fixturesDir } : {}),
    ...(strictFixtures ? { strictFixtures } : {}),
    ...(allowFixtureFallback ? { allowFixtureFallback } : {}),
    ...(allowPartialCorpus ? { allowPartialCorpus } : {}),
    ...(providerId !== undefined ? { providerId } : {}),
  };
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

  if (characters.length === 0) {
    throw new Error(`${source}: CSV file has no character rows`);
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
  const addresseesIdx = header.indexOf('addressees');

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

    const addressees = addresseesIdx >= 0 ? parseAliasesField(row[addresseesIdx] ?? '') : [];
    const canonicalAddresseeSet = new Set();
    for (const addressee of addressees) {
      const normAddressee = normalizeEntityName(addressee);
      if (!normAddressee) continue;
      const canonicalAddresseeId = aliasToCanonicalId.get(normAddressee) ?? normAddressee;
      if (canonicalAddresseeId && canonicalAddresseeId !== canonicalSpeakerId) {
        canonicalAddresseeSet.add(canonicalAddresseeId);
      }
    }

    quotations.push({
      id,
      text,
      spans,
      speaker,
      canonicalSpeakerId,
      addressees,
      canonicalAddresseeIds: Array.from(canonicalAddresseeSet),
    });
  }

  if (quotations.length === 0) {
    throw new Error(`${source}: CSV file has no quotation rows`);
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
  const discoveredCharIdToCanonicalId = new Map();
  const validCanonicalIds = new Set();
  let discoveredCharacters = 0;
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
      const [canonicalId] = matchedGroundTruthIds;
      if (canonicalId !== undefined) {
        validCanonicalIds.add(canonicalId);
        if (typeof character.id === 'string') {
          discoveredCharIdToCanonicalId.set(character.id, canonicalId);
        }
      }
    }
  }
  const validCharacterClusters = validCanonicalIds.size;

  let recalledCharacters = 0;
  for (const character of characters) {
    for (const normName of character.normalizedNames) {
      if (discoveredNames.has(normName)) {
        recalledCharacters += 1;
        break;
      }
    }
  }

  // M5: Compare relationship map 'talks-to' edges against ground-truth PDNC speaker-addressee pairs.
  // Co-appearance ('appears-with') and kinship/role ('explicit') edges remain separate edge types
  // in the relationship map and are excluded so the score compares like with like.
  const validCharacterIds = new Set(characters.map((c) => c.id));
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
    characters: analysisResult?.characters ?? [],
    relations: analysisResult?.relations,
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
    agreeingMapEdges,
    totalMapEdges,
    totalGtAddresseePairs,
    mapEdgeAgreement,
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

export function validatePdncCorpusSlugs(slugs, corpusDir = DEFAULT_CORPUS_DIR) {
  const slugSet = new Set(slugs);
  const missingHeldOut = HELD_OUT_NOVEL_SLUGS.filter((slug) => !slugSet.has(slug));
  const missingDev = EXPECTED_PDNC_DEV_NOVEL_SLUGS.filter((slug) => !slugSet.has(slug));
  const unexpected = slugs.filter((slug) => !EXPECTED_PDNC_NOVEL_SET.has(slug));

  if (missingHeldOut.length === 0 && missingDev.length === 0 && unexpected.length === 0) {
    return;
  }

  const details = [];
  if (missingHeldOut.length > 0) {
    details.push(`missing ${missingHeldOut.length} held-out novel(s): ${missingHeldOut.join(', ')}`);
  }
  if (missingDev.length > 0) {
    details.push(`missing ${missingDev.length} development novel(s): ${missingDev.join(', ')}`);
  }
  if (unexpected.length > 0) {
    details.push(`unexpected novel directory(ies): ${unexpected.join(', ')}`);
  }

  throw new Error(
    `Incomplete PDNC corpus at "${corpusDir}": expected all ${EXPECTED_PDNC_NOVEL_SLUGS.length} pinned novels ` +
      `(${EXPECTED_PDNC_DEV_NOVEL_SLUGS.length} dev, ${HELD_OUT_NOVEL_SLUGS.length} held-out), ` +
      `found ${slugs.length} (${details.join('; ')}). ` +
      'Pass --allow-partial-corpus only for synthetic test corpora.',
  );
}

function loadPdncNovelFiles(corpusDir, slug) {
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
  if (novelText.trim().length === 0) {
    throw new Error(`${novelTextPath}: novel_text.txt is empty`);
  }

  const { characters, aliasToCanonicalId } = parseCharacterInfoCsv(
    readFileSync(characterInfoPath, 'utf8'),
    characterInfoPath,
  );
  const quotations = parseQuotationInfoCsv(
    readFileSync(quotationInfoPath, 'utf8'),
    aliasToCanonicalId,
    quotationInfoPath,
  );

  return { novelText, characters, aliasToCanonicalId, quotations };
}

export function runPdncScoring(options = {}) {
  installPdncOfflineGuard();

  const corpusDir = options.corpusDir ?? DEFAULT_CORPUS_DIR;
  const scoreFile = options.scoreFile ?? DEFAULT_SCORE_FILE;
  const analyze = options.analyze ?? analyzeStory;
  const quiet = options.quiet ?? false;
  const writeScoreFile = options.writeScoreFile ?? true;
  const allowPartialCorpus = options.allowPartialCorpus === true;

  removeStaleScoreFile(scoreFile);

  const slugs = listPdncNovels(corpusDir);
  if (!allowPartialCorpus) {
    validatePdncCorpusSlugs(slugs, corpusDir);
  }

  const totals = {
    overall: {
      novels: 0,
      correctSpeakers: 0,
      totalQuotations: 0,
      recalledCharacters: 0,
      totalCharacters: 0,
      validCharacterClusters: 0,
      discoveredCharacters: 0,
      agreeingMapEdges: 0,
      totalMapEdges: 0,
      totalGtAddresseePairs: 0,
    },
    dev: {
      novels: 0,
      correctSpeakers: 0,
      totalQuotations: 0,
      recalledCharacters: 0,
      totalCharacters: 0,
      validCharacterClusters: 0,
      discoveredCharacters: 0,
      agreeingMapEdges: 0,
      totalMapEdges: 0,
      totalGtAddresseePairs: 0,
    },
    heldOut: {
      novels: 0,
      correctSpeakers: 0,
      totalQuotations: 0,
      recalledCharacters: 0,
      totalCharacters: 0,
      validCharacterClusters: 0,
      discoveredCharacters: 0,
      agreeingMapEdges: 0,
      totalMapEdges: 0,
      totalGtAddresseePairs: 0,
    },
  };

  const novelResults = [];

  for (const slug of slugs) {
    const { novelText, characters, aliasToCanonicalId, quotations } = loadPdncNovelFiles(
      corpusDir,
      slug,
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
      bucket.agreeingMapEdges += result.agreeingMapEdges;
      bucket.totalMapEdges += result.totalMapEdges;
      bucket.totalGtAddresseePairs += result.totalGtAddresseePairs;
    }
  }

  const scoreRatio = (numerator, denominator, label) =>
    allowPartialCorpus
      ? roundScore(numerator, denominator)
      : requireNonZeroRatio(numerator, denominator, label);

  const overallRecall = scoreRatio(
    totals.overall.recalledCharacters,
    totals.overall.totalCharacters,
    'pdnc.characterRecall',
  );
  const devRecall = scoreRatio(
    totals.dev.recalledCharacters,
    totals.dev.totalCharacters,
    'pdnc.characterRecall.dev',
  );
  const heldOutRecall = scoreRatio(
    totals.heldOut.recalledCharacters,
    totals.heldOut.totalCharacters,
    'pdnc.characterRecall.heldOut',
  );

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
      value: scoreRatio(
        totals.overall.correctSpeakers,
        totals.overall.totalQuotations,
        'pdnc.speakerAccuracy',
      ),
      better: 'higher',
    },
    'pdnc.speakerAccuracy.dev': {
      value: scoreRatio(
        totals.dev.correctSpeakers,
        totals.dev.totalQuotations,
        'pdnc.speakerAccuracy.dev',
      ),
      better: 'higher',
    },
    'pdnc.speakerAccuracy.heldOut': {
      value: scoreRatio(
        totals.heldOut.correctSpeakers,
        totals.heldOut.totalQuotations,
        'pdnc.speakerAccuracy.heldOut',
      ),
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
    'pdnc.mapEdgeAgreement': {
      value: scoreRatio(
        2 * totals.overall.agreeingMapEdges,
        totals.overall.totalMapEdges + totals.overall.totalGtAddresseePairs,
        'pdnc.mapEdgeAgreement',
      ),
      better: 'higher',
    },
    'pdnc.mapEdgeAgreement.dev': {
      value: scoreRatio(
        2 * totals.dev.agreeingMapEdges,
        totals.dev.totalMapEdges + totals.dev.totalGtAddresseePairs,
        'pdnc.mapEdgeAgreement.dev',
      ),
      better: 'higher',
    },
    'pdnc.mapEdgeAgreement.heldOut': {
      value: scoreRatio(
        2 * totals.heldOut.agreeingMapEdges,
        totals.heldOut.totalMapEdges + totals.heldOut.totalGtAddresseePairs,
        'pdnc.mapEdgeAgreement.heldOut',
      ),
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
  if (writeScoreFile) {
    mkdirSync(dirname(scoreFile), { recursive: true });
    writeFileSync(scoreFile, JSON.stringify(scores, null, 2) + '\n');
  }

  if (!quiet) {
    console.log(
      `PDNC overall (${totals.overall.novels} novels, ${totals.overall.totalQuotations} quotes, ${totals.overall.totalCharacters} characters): ` +
        `speakerAccuracy=${scores['pdnc.speakerAccuracy'].value}, characterRecall=${scores['pdnc.characterRecall'].value}, ` +
        `characterPrecision=${scores['pdnc.characterPrecision'].value}, characterF1=${scores['pdnc.characterF1'].value}, ` +
        `mapEdgeAgreement=${scores['pdnc.mapEdgeAgreement'].value}`,
    );
    console.log(
      `PDNC dev     (${totals.dev.novels} novels, ${totals.dev.totalQuotations} quotes, ${totals.dev.totalCharacters} characters): ` +
        `speakerAccuracy=${scores['pdnc.speakerAccuracy.dev'].value}, characterRecall=${scores['pdnc.characterRecall.dev'].value}, ` +
        `characterPrecision=${scores['pdnc.characterPrecision.dev'].value}, characterF1=${scores['pdnc.characterF1.dev'].value}, ` +
        `mapEdgeAgreement=${scores['pdnc.mapEdgeAgreement.dev'].value}`,
    );
    console.log(
      `PDNC heldOut (${totals.heldOut.novels} novels, ${totals.heldOut.totalQuotations} quotes, ${totals.heldOut.totalCharacters} characters): ` +
        `speakerAccuracy=${scores['pdnc.speakerAccuracy.heldOut'].value}, characterRecall=${scores['pdnc.characterRecall.heldOut'].value}, ` +
        `characterPrecision=${scores['pdnc.characterPrecision.heldOut'].value}, characterF1=${scores['pdnc.characterF1.heldOut'].value}, ` +
        `mapEdgeAgreement=${scores['pdnc.mapEdgeAgreement.heldOut'].value}`,
    );
    if (writeScoreFile) {
      console.log(`Wrote ${scoreFile} (${Object.keys(scores).length} metrics)`);
    }
  }

  return { scores, novelResults, totals };
}

function discoverAdditionalProviderFixtureDirs(fixturesDir) {
  if (!existsSync(fixturesDir)) {
    return [];
  }
  const entries = readdirSync(fixturesDir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  const discovered = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === DEFAULT_TEXT_AI_PROVIDER || !isSelectableAiProviderId(entry.name)) {
      continue;
    }
    const subDir = join(fixturesDir, entry.name);
    if (hasRecordedPdncFixtures(subDir)) {
      discovered.push({ providerId: entry.name, dir: subDir });
    }
  }
  return discovered;
}

function hasCompleteRecordedAiReplay(totals) {
  return totals.overall.chaptersWithAi > 0 && totals.overall.chaptersFallback === 0;
}

export async function runPdncScoringWithAi(options = {}) {
  installPdncOfflineGuard();

  const corpusDir = options.corpusDir ?? DEFAULT_CORPUS_DIR;
  const scoreFile = options.scoreFile ?? DEFAULT_SCORE_FILE;
  const fixturesDir = options.fixturesDir ?? DEFAULT_PDNC_FIXTURES_DIR;
  const explicitStrictFixtures = options.strictFixtures === true;
  const allowFixtureFallback = options.allowFixtureFallback === true;
  const allowPartialCorpus = options.allowPartialCorpus === true;

  removeStaleScoreFile(scoreFile);

  if (explicitStrictFixtures && allowFixtureFallback) {
    throw new Error('Cannot combine strictFixtures and allowFixtureFallback.');
  }

  const targetProviderId = options.providerId ?? DEFAULT_TEXT_AI_PROVIDER;
  if (typeof targetProviderId !== 'string' || !isSelectableAiProviderId(targetProviderId)) {
    throw new Error(
      `providerId must be a supported provider ID (got "${String(options.providerId)}")`,
    );
  }

  const defaultHasFixtures = options.providerForNovel ? true : hasRecordedPdncFixtures(fixturesDir);
  const strictAnthropicFixtures =
    !allowFixtureFallback &&
    (defaultHasFixtures || (explicitStrictFixtures && targetProviderId === DEFAULT_TEXT_AI_PROVIDER));
  const shouldEvaluateDefaultAi =
    defaultHasFixtures || strictAnthropicFixtures || Boolean(options.providerForNovel);

  let defaultManifest = null;
  if (!options.providerForNovel) {
    if (defaultHasFixtures) {
      defaultManifest = loadPdncFixtureManifest(fixturesDir, {
        required: true,
        requireRecorded: true,
        expectedProvider: DEFAULT_TEXT_AI_PROVIDER,
      });
    } else if (existsSync(join(fixturesDir, 'manifest.json'))) {
      loadPdncFixtureManifest(fixturesDir, {
        expectedProvider: DEFAULT_TEXT_AI_PROVIDER,
        requireRecorded: false,
      });
    }
  }

  const analyze = options.analyze ?? analyzeStory;
  const providerForNovel =
    options.providerForNovel ??
    ((slug) =>
      createPdncFixtureProviderForNovel(fixturesDir, slug, {
        expectedProvider: DEFAULT_TEXT_AI_PROVIDER,
        expectedModel: defaultManifest?.model ?? null,
        requireSelectableProvider: true,
      }));
  const quiet = options.quiet ?? false;

  // Run rule-based scoring first without writing scoreFile so `.scores/pdnc.json`
  // is written once at the end only when both rule-based and AI phases succeed.
  const ruleRun = runPdncScoring({
    corpusDir,
    scoreFile,
    analyze,
    quiet: true,
    writeScoreFile: false,
    allowPartialCorpus,
  });

  const scoreRatio = (numerator, denominator, label) =>
    allowPartialCorpus
      ? roundScore(numerator, denominator)
      : requireNonZeroRatio(numerator, denominator, label);

  const slugs = listPdncNovels(corpusDir);
  const aiTotals = {
    overall: {
      novels: 0,
      correctSpeakers: 0,
      totalQuotations: 0,
      agreeingMapEdges: 0,
      totalMapEdges: 0,
      totalGtAddresseePairs: 0,
      chaptersWithAi: 0,
      chaptersFallback: 0,
    },
    dev: {
      novels: 0,
      correctSpeakers: 0,
      totalQuotations: 0,
      agreeingMapEdges: 0,
      totalMapEdges: 0,
      totalGtAddresseePairs: 0,
      chaptersWithAi: 0,
      chaptersFallback: 0,
    },
    heldOut: {
      novels: 0,
      correctSpeakers: 0,
      totalQuotations: 0,
      agreeingMapEdges: 0,
      totalMapEdges: 0,
      totalGtAddresseePairs: 0,
      chaptersWithAi: 0,
      chaptersFallback: 0,
    },
  };
  const aiNovelResults = [];

  if (shouldEvaluateDefaultAi) {
    for (const slug of slugs) {
      const { novelText, characters, aliasToCanonicalId, quotations } = loadPdncNovelFiles(
        corpusDir,
        slug,
      );

      const provider = providerForNovel(slug);
      const aiResult = await evaluateNovelWithAi({
        slug,
        novelText,
        characters,
        aliasToCanonicalId,
        quotations,
        provider,
        analyze,
        strictFixtures: strictAnthropicFixtures,
        ...(options.maxChapterChars !== undefined ? { maxChapterChars: options.maxChapterChars } : {}),
      });
      aiNovelResults.push(aiResult);

      for (const bucket of [aiTotals.overall, aiTotals[aiResult.split]]) {
        bucket.novels += 1;
        bucket.correctSpeakers += aiResult.correctSpeakers;
        bucket.totalQuotations += aiResult.totalQuotations;
        bucket.agreeingMapEdges += aiResult.agreeingMapEdges;
        bucket.totalMapEdges += aiResult.totalMapEdges;
        bucket.totalGtAddresseePairs += aiResult.totalGtAddresseePairs;
        bucket.chaptersWithAi += aiResult.chaptersWithAi;
        bucket.chaptersFallback += aiResult.chaptersFallback;
      }
    }
  }

  const scores = {
    ...ruleRun.scores,
  };

  if (hasCompleteRecordedAiReplay(aiTotals)) {
    scores['pdnc.speakerAccuracy.ai'] = {
      value: scoreRatio(
        aiTotals.overall.correctSpeakers,
        aiTotals.overall.totalQuotations,
        'pdnc.speakerAccuracy.ai',
      ),
      better: 'higher',
    };
    scores['pdnc.speakerAccuracy.ai.dev'] = {
      value: scoreRatio(
        aiTotals.dev.correctSpeakers,
        aiTotals.dev.totalQuotations,
        'pdnc.speakerAccuracy.ai.dev',
      ),
      better: 'higher',
    };
    scores['pdnc.speakerAccuracy.ai.heldOut'] = {
      value: scoreRatio(
        aiTotals.heldOut.correctSpeakers,
        aiTotals.heldOut.totalQuotations,
        'pdnc.speakerAccuracy.ai.heldOut',
      ),
      better: 'higher',
    };
    scores['pdnc.mapEdgeAgreement.ai'] = {
      value: scoreRatio(
        2 * aiTotals.overall.agreeingMapEdges,
        aiTotals.overall.totalMapEdges + aiTotals.overall.totalGtAddresseePairs,
        'pdnc.mapEdgeAgreement.ai',
      ),
      better: 'higher',
    };
    scores['pdnc.mapEdgeAgreement.ai.dev'] = {
      value: scoreRatio(
        2 * aiTotals.dev.agreeingMapEdges,
        aiTotals.dev.totalMapEdges + aiTotals.dev.totalGtAddresseePairs,
        'pdnc.mapEdgeAgreement.ai.dev',
      ),
      better: 'higher',
    };
    scores['pdnc.mapEdgeAgreement.ai.heldOut'] = {
      value: scoreRatio(
        2 * aiTotals.heldOut.agreeingMapEdges,
        aiTotals.heldOut.totalMapEdges + aiTotals.heldOut.totalGtAddresseePairs,
        'pdnc.mapEdgeAgreement.ai.heldOut',
      ),
      better: 'higher',
    };
  }

  // Replay any additional per-provider fixture subdirectories under `fixturesDir/<provider>/`
  // with the same strict-when-present and complete-fixture gating rules.
  const additionalProviderDirs = options.providerForNovel
    ? []
    : discoverAdditionalProviderFixtureDirs(fixturesDir);
  if (
    explicitStrictFixtures &&
    targetProviderId !== DEFAULT_TEXT_AI_PROVIDER &&
    !options.providerForNovel &&
    !additionalProviderDirs.some((entry) => entry.providerId === targetProviderId)
  ) {
    throw new Error(
      `Missing recorded AI fixtures for provider "${targetProviderId}" in "${join(fixturesDir, targetProviderId)}".`,
    );
  }
  for (const { providerId, dir } of additionalProviderDirs) {
    const providerManifest = loadPdncFixtureManifest(dir, {
      required: true,
      requireRecorded: true,
      expectedProvider: providerId,
    });
    const strictForProvider = !allowFixtureFallback;
    const providerTotals = {
      overall: {
        correctSpeakers: 0,
        totalQuotations: 0,
        agreeingMapEdges: 0,
        totalMapEdges: 0,
        totalGtAddresseePairs: 0,
        chaptersWithAi: 0,
        chaptersFallback: 0,
      },
      dev: {
        correctSpeakers: 0,
        totalQuotations: 0,
        agreeingMapEdges: 0,
        totalMapEdges: 0,
        totalGtAddresseePairs: 0,
        chaptersWithAi: 0,
        chaptersFallback: 0,
      },
      heldOut: {
        correctSpeakers: 0,
        totalQuotations: 0,
        agreeingMapEdges: 0,
        totalMapEdges: 0,
        totalGtAddresseePairs: 0,
        chaptersWithAi: 0,
        chaptersFallback: 0,
      },
    };
    for (const slug of slugs) {
      const { novelText, characters, aliasToCanonicalId, quotations } = loadPdncNovelFiles(
        corpusDir,
        slug,
      );
      const provider = createPdncFixtureProviderForNovel(dir, slug, {
        expectedProvider: providerId,
        expectedModel: providerManifest.model,
        requireSelectableProvider: true,
      });
      const result = await evaluateNovelWithAi({
        slug,
        novelText,
        characters,
        aliasToCanonicalId,
        quotations,
        provider,
        analyze,
        strictFixtures: strictForProvider,
        ...(options.maxChapterChars !== undefined ? { maxChapterChars: options.maxChapterChars } : {}),
      });
      for (const bucket of [providerTotals.overall, providerTotals[result.split]]) {
        bucket.correctSpeakers += result.correctSpeakers;
        bucket.totalQuotations += result.totalQuotations;
        bucket.agreeingMapEdges += result.agreeingMapEdges;
        bucket.totalMapEdges += result.totalMapEdges;
        bucket.totalGtAddresseePairs += result.totalGtAddresseePairs;
        bucket.chaptersWithAi += result.chaptersWithAi;
        bucket.chaptersFallback += result.chaptersFallback;
      }
    }
    if (hasCompleteRecordedAiReplay(providerTotals)) {
      scores[`pdnc.speakerAccuracy.ai.${providerId}`] = {
        value: scoreRatio(
          providerTotals.overall.correctSpeakers,
          providerTotals.overall.totalQuotations,
          `pdnc.speakerAccuracy.ai.${providerId}`,
        ),
        better: 'higher',
      };
      scores[`pdnc.speakerAccuracy.ai.${providerId}.dev`] = {
        value: scoreRatio(
          providerTotals.dev.correctSpeakers,
          providerTotals.dev.totalQuotations,
          `pdnc.speakerAccuracy.ai.${providerId}.dev`,
        ),
        better: 'higher',
      };
      scores[`pdnc.speakerAccuracy.ai.${providerId}.heldOut`] = {
        value: scoreRatio(
          providerTotals.heldOut.correctSpeakers,
          providerTotals.heldOut.totalQuotations,
          `pdnc.speakerAccuracy.ai.${providerId}.heldOut`,
        ),
        better: 'higher',
      };
      scores[`pdnc.mapEdgeAgreement.ai.${providerId}`] = {
        value: scoreRatio(
          2 * providerTotals.overall.agreeingMapEdges,
          providerTotals.overall.totalMapEdges + providerTotals.overall.totalGtAddresseePairs,
          `pdnc.mapEdgeAgreement.ai.${providerId}`,
        ),
        better: 'higher',
      };
      scores[`pdnc.mapEdgeAgreement.ai.${providerId}.dev`] = {
        value: scoreRatio(
          2 * providerTotals.dev.agreeingMapEdges,
          providerTotals.dev.totalMapEdges + providerTotals.dev.totalGtAddresseePairs,
          `pdnc.mapEdgeAgreement.ai.${providerId}.dev`,
        ),
        better: 'higher',
      };
      scores[`pdnc.mapEdgeAgreement.ai.${providerId}.heldOut`] = {
        value: scoreRatio(
          2 * providerTotals.heldOut.agreeingMapEdges,
          providerTotals.heldOut.totalMapEdges + providerTotals.heldOut.totalGtAddresseePairs,
          `pdnc.mapEdgeAgreement.ai.${providerId}.heldOut`,
        ),
        better: 'higher',
      };
    }
  }

  validateScoreMap(scores, scoreFile);
  mkdirSync(dirname(scoreFile), { recursive: true });
  writeFileSync(scoreFile, JSON.stringify(scores, null, 2) + '\n');

  if (!quiet) {
    const { totals } = ruleRun;
    const formatAiSuffix = (key) => (scores[key] ? `, ${key.replace(/^pdnc\./, '')}=${scores[key].value}` : '');
    console.log(
      `PDNC overall (${totals.overall.novels} novels, ${totals.overall.totalQuotations} quotes, ${totals.overall.totalCharacters} characters): ` +
        `speakerAccuracy=${scores['pdnc.speakerAccuracy'].value}${formatAiSuffix('pdnc.speakerAccuracy.ai')}, ` +
        `characterRecall=${scores['pdnc.characterRecall'].value}, ` +
        `characterPrecision=${scores['pdnc.characterPrecision'].value}, characterF1=${scores['pdnc.characterF1'].value}, ` +
        `mapEdgeAgreement=${scores['pdnc.mapEdgeAgreement'].value}${formatAiSuffix('pdnc.mapEdgeAgreement.ai')}`,
    );
    console.log(
      `PDNC dev     (${totals.dev.novels} novels, ${totals.dev.totalQuotations} quotes, ${totals.dev.totalCharacters} characters): ` +
        `speakerAccuracy=${scores['pdnc.speakerAccuracy.dev'].value}${formatAiSuffix('pdnc.speakerAccuracy.ai.dev')}, ` +
        `characterRecall=${scores['pdnc.characterRecall.dev'].value}, ` +
        `characterPrecision=${scores['pdnc.characterPrecision.dev'].value}, characterF1=${scores['pdnc.characterF1.dev'].value}, ` +
        `mapEdgeAgreement=${scores['pdnc.mapEdgeAgreement.dev'].value}${formatAiSuffix('pdnc.mapEdgeAgreement.ai.dev')}`,
    );
    console.log(
      `PDNC heldOut (${totals.heldOut.novels} novels, ${totals.heldOut.totalQuotations} quotes, ${totals.heldOut.totalCharacters} characters): ` +
        `speakerAccuracy=${scores['pdnc.speakerAccuracy.heldOut'].value}${formatAiSuffix('pdnc.speakerAccuracy.ai.heldOut')}, ` +
        `characterRecall=${scores['pdnc.characterRecall.heldOut'].value}, ` +
        `characterPrecision=${scores['pdnc.characterPrecision.heldOut'].value}, characterF1=${scores['pdnc.characterF1.heldOut'].value}, ` +
        `mapEdgeAgreement=${scores['pdnc.mapEdgeAgreement.heldOut'].value}${formatAiSuffix('pdnc.mapEdgeAgreement.ai.heldOut')}`,
    );
    if (shouldEvaluateDefaultAi) {
      console.log(
        `PDNC AI replay: ${aiTotals.overall.chaptersWithAi} chapter(s) replayed from fixtures, ${aiTotals.overall.chaptersFallback} chapter(s) rule fallback`,
      );
    } else {
      console.log('PDNC AI replay: unrecorded (zero recorded fixtures in default provider directory)');
    }
    console.log(`Wrote ${scoreFile} (${Object.keys(scores).length} metrics)`);
  }

  return {
    scores,
    novelResults: ruleRun.novelResults,
    totals: ruleRun.totals,
    aiNovelResults,
    aiTotals,
  };
}

async function main() {
  installPdncOfflineGuard();
  const args = parsePdncRunArgs(process.argv.slice(2));
  await runPdncScoringWithAi({
    corpusDir: args.corpusDir,
    scoreFile: args.scoreFile,
    ...(args.fixturesDir !== undefined ? { fixturesDir: args.fixturesDir } : {}),
    ...(args.strictFixtures ? { strictFixtures: args.strictFixtures } : {}),
    ...(args.allowFixtureFallback ? { allowFixtureFallback: args.allowFixtureFallback } : {}),
    ...(args.allowPartialCorpus ? { allowPartialCorpus: args.allowPartialCorpus } : {}),
    ...(args.providerId !== undefined ? { providerId: args.providerId } : {}),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
