// Generates the PDNC speaker attribution and character list scores section in `docs/SCORES.md`
// directly from `scores/baseline.json` (or an explicit score file) so documentation cannot drift.
// Uses Node 22 built-in modules only.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HELD_OUT_NOVEL_SLUGS, slugToTitle } from './check-pdnc-leakage.mjs';
import { readScoreFile } from './score-schema.mjs';

export const DEFAULT_SCORES_PATH = 'scores/baseline.json';
export const DEFAULT_SUITES_MANIFEST = 'scripts/suites.json';
export const DEFAULT_OUTPUT_PATH = 'docs/SCORES.md';

export const PDNC_SECTION_START = '<!-- pdnc-scores:start -->';
export const PDNC_SECTION_END = '<!-- pdnc-scores:end -->';

const HELD_OUT_SET = new Set(HELD_OUT_NOVEL_SLUGS);
const PER_NOVEL_PREFIX = 'pdnc.speakerAccuracy.';
const SPLIT_SUFFIXES = new Set(['dev', 'heldOut', 'ai', 'ai.dev', 'ai.heldOut']);

const REQUIRED_SUMMARY_METRICS = Object.freeze([
  'pdnc.speakerAccuracy',
  'pdnc.speakerAccuracy.dev',
  'pdnc.speakerAccuracy.heldOut',
  'pdnc.characterRecall',
  'pdnc.characterRecall.dev',
  'pdnc.characterRecall.heldOut',
  'pdnc.characterPrecision',
  'pdnc.characterPrecision.dev',
  'pdnc.characterPrecision.heldOut',
  'pdnc.characterF1',
  'pdnc.characterF1.dev',
  'pdnc.characterF1.heldOut',
  'pdnc.mapEdgeAgreement',
  'pdnc.mapEdgeAgreement.dev',
  'pdnc.mapEdgeAgreement.heldOut',
]);

function formatPct(ratio) {
  return `${(ratio * 100).toFixed(1)}%`;
}

function formatScore(value) {
  return value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
}

function formatNovelLabel(slug) {
  const title = slugToTitle(slug);
  return title === slug ? `\`${slug}\`` : `${title} (\`${slug}\`)`;
}

function readPinnedPdncCommit(cwd) {
  const manifestPath = resolve(cwd, DEFAULT_SUITES_MANIFEST);
  if (!existsSync(manifestPath)) return 'unknown';
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    return manifest?.pdnc?.commit ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

export function extractPdncScores(scoreMap, source = DEFAULT_SCORES_PATH) {
  for (const key of REQUIRED_SUMMARY_METRICS) {
    if (!Object.prototype.hasOwnProperty.call(scoreMap, key)) {
      throw new Error(`${source}: missing required PDNC metric "${key}"`);
    }
  }

  const novels = [];
  for (const [metric, entry] of Object.entries(scoreMap)) {
    if (!metric.startsWith(PER_NOVEL_PREFIX)) continue;
    const slug = metric.slice(PER_NOVEL_PREFIX.length);
    if (!slug || SPLIT_SUFFIXES.has(slug) || slug.startsWith('ai.')) continue;
    novels.push({
      slug,
      split: HELD_OUT_SET.has(slug) ? 'held-out' : 'dev',
      speakerAccuracy: entry.value,
    });
  }

  novels.sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));

  if (novels.length === 0) {
    throw new Error(`${source}: no per-novel PDNC speaker accuracy metrics found`);
  }

  const devCount = novels.filter((n) => n.split === 'dev').length;
  const heldOutCount = novels.filter((n) => n.split === 'held-out').length;

  const hasAiSpeakerAccuracy =
    Object.prototype.hasOwnProperty.call(scoreMap, 'pdnc.speakerAccuracy.ai') &&
    Object.prototype.hasOwnProperty.call(scoreMap, 'pdnc.speakerAccuracy.ai.dev') &&
    Object.prototype.hasOwnProperty.call(scoreMap, 'pdnc.speakerAccuracy.ai.heldOut');

  const hasAiMapEdgeAgreement =
    Object.prototype.hasOwnProperty.call(scoreMap, 'pdnc.mapEdgeAgreement.ai') &&
    Object.prototype.hasOwnProperty.call(scoreMap, 'pdnc.mapEdgeAgreement.ai.dev') &&
    Object.prototype.hasOwnProperty.call(scoreMap, 'pdnc.mapEdgeAgreement.ai.heldOut');

  return {
    overall: {
      novels: novels.length,
      speakerAccuracy: scoreMap['pdnc.speakerAccuracy'].value,
      ...(hasAiSpeakerAccuracy
        ? { aiSpeakerAccuracy: scoreMap['pdnc.speakerAccuracy.ai'].value }
        : {}),
      characterRecall: scoreMap['pdnc.characterRecall'].value,
      characterPrecision: scoreMap['pdnc.characterPrecision'].value,
      characterF1: scoreMap['pdnc.characterF1'].value,
      mapEdgeAgreement: scoreMap['pdnc.mapEdgeAgreement'].value,
      ...(hasAiMapEdgeAgreement
        ? { aiMapEdgeAgreement: scoreMap['pdnc.mapEdgeAgreement.ai'].value }
        : {}),
    },
    dev: {
      novels: devCount,
      speakerAccuracy: scoreMap['pdnc.speakerAccuracy.dev'].value,
      ...(hasAiSpeakerAccuracy
        ? { aiSpeakerAccuracy: scoreMap['pdnc.speakerAccuracy.ai.dev'].value }
        : {}),
      characterRecall: scoreMap['pdnc.characterRecall.dev'].value,
      characterPrecision: scoreMap['pdnc.characterPrecision.dev'].value,
      characterF1: scoreMap['pdnc.characterF1.dev'].value,
      mapEdgeAgreement: scoreMap['pdnc.mapEdgeAgreement.dev'].value,
      ...(hasAiMapEdgeAgreement
        ? { aiMapEdgeAgreement: scoreMap['pdnc.mapEdgeAgreement.ai.dev'].value }
        : {}),
    },
    heldOut: {
      novels: heldOutCount,
      speakerAccuracy: scoreMap['pdnc.speakerAccuracy.heldOut'].value,
      ...(hasAiSpeakerAccuracy
        ? { aiSpeakerAccuracy: scoreMap['pdnc.speakerAccuracy.ai.heldOut'].value }
        : {}),
      characterRecall: scoreMap['pdnc.characterRecall.heldOut'].value,
      characterPrecision: scoreMap['pdnc.characterPrecision.heldOut'].value,
      characterF1: scoreMap['pdnc.characterF1.heldOut'].value,
      mapEdgeAgreement: scoreMap['pdnc.mapEdgeAgreement.heldOut'].value,
      ...(hasAiMapEdgeAgreement
        ? { aiMapEdgeAgreement: scoreMap['pdnc.mapEdgeAgreement.ai.heldOut'].value }
        : {}),
    },
    novels,
  };
}

export function buildPdncScoresMarkdown({
  pdnc,
  commitSha = 'unknown',
  sourcePath = DEFAULT_SCORES_PATH,
}) {
  const { overall, dev, heldOut, novels } = pdnc;

  const hasAi =
    typeof overall.aiSpeakerAccuracy === 'number' &&
    typeof dev.aiSpeakerAccuracy === 'number' &&
    typeof heldOut.aiSpeakerAccuracy === 'number';

  const hasAiMap =
    typeof overall.aiMapEdgeAgreement === 'number' &&
    typeof dev.aiMapEdgeAgreement === 'number' &&
    typeof heldOut.aiMapEdgeAgreement === 'number';

  const summaryHeader = `| Split | Novels | Speaker Accuracy |${hasAi ? ' Speaker Accuracy (AI) |' : ''} Character Recall | Character Precision | Character F1 | Map Edge Agreement |${hasAiMap ? ' Map Edge Agreement (AI) |' : ''}`;
  const summaryDivider = `|---|---:|---:|${hasAi ? '---:|' : ''}---:|---:|---:|---:|${hasAiMap ? '---:|' : ''}`;
  const formatSummaryRow = (label, row) => {
    const aiCol = hasAi
      ? ` ${formatPct(row.aiSpeakerAccuracy)} (\`${formatScore(row.aiSpeakerAccuracy)}\`) |`
      : '';
    const aiMapCol = hasAiMap
      ? ` ${formatPct(row.aiMapEdgeAgreement)} (\`${formatScore(row.aiMapEdgeAgreement)}\`) |`
      : '';
    return `| ${label} | ${row.novels} | ${formatPct(row.speakerAccuracy)} (\`${formatScore(row.speakerAccuracy)}\`) |${aiCol} ${formatPct(row.characterRecall)} (\`${formatScore(row.characterRecall)}\`) | ${formatPct(row.characterPrecision)} (\`${formatScore(row.characterPrecision)}\`) | ${formatPct(row.characterF1)} (\`${formatScore(row.characterF1)}\`) | ${formatPct(row.mapEdgeAgreement)} (\`${formatScore(row.mapEdgeAgreement)}\`) |${aiMapCol}`;
  };

  const aiStatusNote =
    !hasAi && !hasAiMap
      ? 'AI evaluation status: **unrecorded** — no complete recorded AI fixtures are present in `scores/fixtures/pdnc/`, so `Speaker Accuracy (AI)` and `Map Edge Agreement (AI)` columns are omitted until live fixtures are recorded.'
      : !hasAi
        ? 'AI speaker accuracy status: **unrecorded** — `Speaker Accuracy (AI)` is omitted until complete recorded fixtures exist in `scores/fixtures/pdnc/`.'
        : !hasAiMap
          ? 'AI map edge agreement status: **unrecorded** — `Map Edge Agreement (AI)` is omitted until complete recorded fixtures exist in `scores/fixtures/pdnc/`.'
          : null;

  const lines = [
    PDNC_SECTION_START,
    '## PDNC Speaker Attribution and Character List Scores',
    '',
    `Generated by \`scripts/scores-report.mjs\` (\`npm run scores:report\`) from \`${sourcePath}\` against`,
    `the Project Dialogism Novel Corpus (PDNC) at pinned commit \`${commitSha}\` (${overall.novels} public-domain novels: ${dev.novels} dev, ${heldOut.novels} held-out).`,
    '',
    `Speaker accuracy is the share of dialogue quotations attributed to the right ground-truth speaker by Katha's rule-based analyzer (no AI), matched against each novel's \`character_info.csv\`.${hasAi ? ' Speaker accuracy (AI) replays recorded chapter-by-chapter no-spoiler AI fixtures (`scores/fixtures/pdnc/`) offline through Katha\'s story-refinement pipeline.' : ''} Character recall is the share of ground-truth characters in \`character_info.csv\` that Katha discovers by main name or alias, character precision is the share of discovered character clusters that resolve to a unique ground-truth character (counting each ground-truth character ID at most once, penalizing noise, conflated, and split clusters), character F1 is their harmonic mean, and map edge agreement is the micro-averaged F1 (Sørensen-Dice) agreement between Katha's \`talks-to\` relationship map edges and PDNC speaker-addressee pairs (excluding co-appearance and kinship edges).${hasAiMap ? ' Map edge agreement (AI) evaluates the same `talks-to` edge agreement after replaying recorded chapter-by-chapter no-spoiler AI speaker and addressee fixtures offline.' : ''} All rule tuning uses only the ${dev.novels} dev novels; the ${heldOut.novels} held-out novels are never inspected or tuned on and serve as an unbiased generalization check.`,
    ...(aiStatusNote ? ['', aiStatusNote] : []),
    '',
    '### Summary (Overall, Dev, and Held-Out)',
    '',
    summaryHeader,
    summaryDivider,
    formatSummaryRow('**Overall**', overall),
    formatSummaryRow('Dev', dev),
    formatSummaryRow('Held-out', heldOut),
    '',
    `### Per-Novel Speaker Accuracy (${overall.novels} Novels)`,
    '',
    '| Novel | Split | Speaker Accuracy | Score |',
    '|---|---|---:|---:|',
  ];

  for (const novel of novels) {
    lines.push(
      `| ${formatNovelLabel(novel.slug)} | ${novel.split} | ${formatPct(novel.speakerAccuracy)} | \`${formatScore(novel.speakerAccuracy)}\` |`,
    );
  }

  lines.push('', PDNC_SECTION_END, '');
  return lines.join('\n');
}

export function extractMarkedPdncSection(markdown) {
  const startIdx = markdown.indexOf(PDNC_SECTION_START);
  const endIdx = markdown.indexOf(PDNC_SECTION_END);
  if (startIdx < 0 && endIdx < 0) return null;
  if (startIdx < 0 || endIdx < 0 || endIdx < startIdx) {
    throw new Error(
      `Malformed PDNC section markers in document: expected "${PDNC_SECTION_START}" before "${PDNC_SECTION_END}".`,
    );
  }
  return markdown.slice(startIdx, endIdx + PDNC_SECTION_END.length) + '\n';
}

export function mergePdncSection(existingMarkdown, pdncSection) {
  const trimmedSection = pdncSection.trimEnd();
  if (!existingMarkdown || existingMarkdown.trim() === '') {
    return trimmedSection + '\n';
  }

  const startIdx = existingMarkdown.indexOf(PDNC_SECTION_START);
  const endIdx = existingMarkdown.indexOf(PDNC_SECTION_END);

  if (startIdx < 0 && endIdx < 0) {
    return `${existingMarkdown.trimEnd()}\n\n${trimmedSection}\n`;
  }

  if (startIdx < 0 || endIdx < 0 || endIdx < startIdx) {
    throw new Error(
      `Malformed PDNC section markers in document: expected "${PDNC_SECTION_START}" before "${PDNC_SECTION_END}".`,
    );
  }

  const before = existingMarkdown.slice(0, startIdx);
  const after = existingMarkdown.slice(endIdx + PDNC_SECTION_END.length);
  const cleanAfter = after.replace(/^\n*/, '');
  if (cleanAfter.length > 0) {
    return `${before}${trimmedSection}\n\n${cleanAfter}`;
  }
  return `${before}${trimmedSection}\n`;
}

export function parseScoresReportArgs(argv = process.argv.slice(2)) {
  let scoresPath = DEFAULT_SCORES_PATH;
  let outputPath = DEFAULT_OUTPUT_PATH;
  let check = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') {
      check = true;
    } else if (arg === '--scores') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--scores requires a file path argument');
      }
      scoresPath = next;
      i += 1;
    } else if (arg.startsWith('--scores=')) {
      const value = arg.slice('--scores='.length);
      if (!value) {
        throw new Error('--scores requires a file path argument');
      }
      scoresPath = value;
    } else if (arg === '--output') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--output requires a file path argument');
      }
      outputPath = next;
      i += 1;
    } else if (arg.startsWith('--output=')) {
      const value = arg.slice('--output='.length);
      if (!value) {
        throw new Error('--output requires a file path argument');
      }
      outputPath = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { scoresPath, outputPath, check };
}

export function generateScoresReport(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const scoresPathRel = options.scoresPath ?? DEFAULT_SCORES_PATH;
  const outputPathRel = options.outputPath ?? DEFAULT_OUTPUT_PATH;
  const check = options.check ?? false;
  const quiet = options.quiet ?? false;

  const scoresFullPath = resolve(cwd, scoresPathRel);
  const outputFullPath = resolve(cwd, outputPathRel);

  const scoreMap = readScoreFile(scoresFullPath);
  const pdnc = extractPdncScores(scoreMap, scoresPathRel);
  const commitSha = options.commitSha ?? readPinnedPdncCommit(cwd);
  const pdncSection = buildPdncScoresMarkdown({
    pdnc,
    commitSha,
    sourcePath: scoresPathRel,
  });

  const existingMarkdown = existsSync(outputFullPath) ? readFileSync(outputFullPath, 'utf8') : '';
  const mergedMarkdown = mergePdncSection(existingMarkdown, pdncSection);

  if (check) {
    if (existingMarkdown !== mergedMarkdown) {
      throw new Error(
        `${outputPathRel} is out of date with ${scoresPathRel}. Run "npm run scores:report" to update it.`,
      );
    }
    if (!quiet) {
      console.log(`ok: ${outputPathRel} matches ${scoresPathRel} (${pdnc.overall.novels} PDNC novels)`);
    }
    return { outputPath: outputFullPath, markdown: mergedMarkdown, pdnc, updated: false };
  }

  mkdirSync(dirname(outputFullPath), { recursive: true });
  writeFileSync(outputFullPath, mergedMarkdown);
  if (!quiet) {
    console.log(
      `Wrote PDNC scores report to ${outputFullPath} (${pdnc.overall.novels} novels: ${pdnc.dev.novels} dev, ${pdnc.heldOut.novels} held-out)`,
    );
  }
  return { outputPath: outputFullPath, markdown: mergedMarkdown, pdnc, updated: true };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const args = parseScoresReportArgs(process.argv.slice(2));
    generateScoresReport(args);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
