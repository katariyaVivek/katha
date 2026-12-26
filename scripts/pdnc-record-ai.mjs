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
export const ROADMAP_M4_AI_SCORE_UNCHECKED =
  '- [ ] Score: PDNC speaker accuracy with AI above the rule-based score';
export const ROADMAP_M4_AI_SCORE_CHECKED =
  '- [x] Score: PDNC speaker accuracy with AI above the rule-based score';

const AI_BASELINE_METRICS = Object.freeze([
  'pdnc.speakerAccuracy.ai',
  'pdnc.speakerAccuracy.ai.dev',
  'pdnc.speakerAccuracy.ai.heldOut',
]);

export function parseRecordArgs(argv = process.argv.slice(2)) {
  let corpusDir = DEFAULT_CORPUS_DIR;
  let fixturesDir = DEFAULT_PDNC_FIXTURES_DIR;
  let model = DEFAULT_ANTHROPIC_MODEL;
  let novels = null;
  let maxChapters = null;
  let maxChapterChars = DEFAULT_MAX_CHAPTER_CHARS;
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
    } else if (arg === '--verify-no-secrets') {
      verifyNoSecrets = true;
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
    fixturesDir,
    model,
    novels,
    maxChapters,
    maxChapterChars,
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

  const aiOverall = requireMetricValue(replayed, 'pdnc.speakerAccuracy.ai', replayedScoresPath);
  const aiDev = requireMetricValue(replayed, 'pdnc.speakerAccuracy.ai.dev', replayedScoresPath);
  const aiHeldOut = requireMetricValue(replayed, 'pdnc.speakerAccuracy.ai.heldOut', replayedScoresPath);

  const prevAiOverall = baseline['pdnc.speakerAccuracy.ai']?.value ?? null;
  const prevAiDev = baseline['pdnc.speakerAccuracy.ai.dev']?.value ?? null;
  const prevAiHeldOut = baseline['pdnc.speakerAccuracy.ai.heldOut']?.value ?? null;

  const aiAboveRuleOverall = isBetter(aiOverall, ruleOverall, 'higher');
  const aiAboveRuleDev = isBetter(aiDev, ruleDev, 'higher');
  const aiAboveRuleHeldOut = isBetter(aiHeldOut, ruleHeldOut, 'higher');

  const tableLines = [
    '## PDNC AI Live Evaluation Summary',
    '',
    '| Split | Rule-based | AI (replayed) | Previous AI baseline | Above rule-based? |',
    '|---|---:|---:|---:|---|',
    `| **Overall** | ${formatPct(ruleOverall)} (\`${ruleOverall}\`) | ${formatPct(aiOverall)} (\`${aiOverall}\`) | ${prevAiOverall === null ? '—' : `${formatPct(prevAiOverall)} (\`${prevAiOverall}\`)`} | ${aiAboveRuleOverall ? 'Yes' : 'No'} |`,
    `| Dev | ${formatPct(ruleDev)} (\`${ruleDev}\`) | ${formatPct(aiDev)} (\`${aiDev}\`) | ${prevAiDev === null ? '—' : `${formatPct(prevAiDev)} (\`${prevAiDev}\`)`} | ${aiAboveRuleDev ? 'Yes' : 'No'} |`,
    `| Held-out | ${formatPct(ruleHeldOut)} (\`${ruleHeldOut}\`) | ${formatPct(aiHeldOut)} (\`${aiHeldOut}\`) | ${prevAiHeldOut === null ? '—' : `${formatPct(prevAiHeldOut)} (\`${prevAiHeldOut}\`)`} | ${aiAboveRuleHeldOut ? 'Yes' : 'No'} |`,
    '',
  ];

  if (!aiAboveRuleOverall) {
    const summaryMarkdown = [
      ...tableLines,
      `**Baseline not updated:** replayed \`pdnc.speakerAccuracy.ai\` (${aiOverall}) is not above the rule-based \`pdnc.speakerAccuracy\` (${ruleOverall}). Left \`${baselinePath}\`, \`${scoresDocPath}\`, and \`${roadmapPath}\` unchanged.`,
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

  // Raise-only baseline update: never lower an existing baseline score.
  const updatedMetrics = [];
  for (const metric of AI_BASELINE_METRICS) {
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
  let roadmapNote = '';
  if (aiAboveRuleDev && aiAboveRuleHeldOut) {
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
      roadmapNote = `Ticked the M4 AI score box in \`${roadmapPath}\` (AI beat rule-based on both dev and held-out novels).`;
    } else if (roadmapText.includes(ROADMAP_M4_AI_SCORE_CHECKED)) {
      roadmapNote = `M4 AI score box in \`${roadmapPath}\` is already ticked.`;
    } else {
      throw new Error(`Could not find M4 AI score checkbox in "${roadmapPath}".`);
    }
  } else {
    roadmapNote = `Left the M4 AI score box unticked in \`${roadmapPath}\` because AI did not beat rule-based on both dev and held-out novels.`;
  }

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
    aiAboveRuleOverall: true,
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
      apiKey: process.env.ANTHROPIC_API_KEY ?? null,
    });
    console.log(`ok: verified ${filesChecked.length} file(s) contain no secrets.`);
    return;
  }

  if (args.applyReplayedScores) {
    updateBaselineFromReplayedScores({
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
    const rawMessage = err instanceof Error ? err.message : String(err);
    console.error(redactApiKey(rawMessage, process.env.ANTHROPIC_API_KEY ?? null));
    process.exit(1);
  });
}
