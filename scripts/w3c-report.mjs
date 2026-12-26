// Parses all W3C EPUB 3 vendor implementation reports in `.suites/w3c-epub-tests/reports/*.json`
// and generates `docs/SCORES.md` comparing Katha's `w3c.passRate` and `w3c.covered` alongside
// every reading system report.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readScoreFile } from './score-schema.mjs';
import { extractMarkedPdncSection, mergePdncSection } from './scores-report.mjs';
import { W3C_CHECKS } from './w3c-checks.mjs';

const DEFAULT_REPORTS_DIR = '.suites/w3c-epub-tests/reports';
const DEFAULT_TESTS_DIR = '.suites/w3c-epub-tests/tests';
const DEFAULT_SUITES_MANIFEST = 'scripts/suites.json';
const DEFAULT_OUTPUT_PATH = 'docs/SCORES.md';

export function parseVendorReport(filePath, validTestIds = null) {
  const raw = JSON.parse(readFileSync(filePath, 'utf8'));
  const tests = raw && typeof raw.tests === 'object' && raw.tests !== null ? raw.tests : {};
  const validSet =
    validTestIds == null ? null : validTestIds instanceof Set ? validTestIds : new Set(validTestIds);

  let passed = 0;
  let failed = 0;
  const filteredTests = {};
  for (const [id, val] of Object.entries(tests)) {
    if (validSet && !validSet.has(id)) continue;
    if (val === true) {
      passed += 1;
      filteredTests[id] = true;
    } else if (val === false) {
      failed += 1;
      filteredTests[id] = false;
    }
  }

  const evaluated = passed + failed;
  const passRate = evaluated > 0 ? passed / evaluated : 0;

  return {
    name: typeof raw.name === 'string' ? raw.name : 'Unknown',
    variant: typeof raw.variant === 'string' ? raw.variant : '',
    date: typeof raw.date === 'string' ? raw.date : '',
    ref: typeof raw.ref === 'string' ? raw.ref : '',
    passed,
    failed,
    evaluated,
    passRate,
    tests: filteredTests,
  };
}

export function loadAllVendorReports(reportsDir = DEFAULT_REPORTS_DIR, validTestIds = null) {
  if (!existsSync(reportsDir)) {
    throw new Error(
      `Missing W3C vendor reports at "${reportsDir}". Run "npm run suites:fetch" first.`,
    );
  }
  const files = readdirSync(reportsDir)
    .filter((f) => f.endsWith('.json'))
    .sort();

  return files.map((file) => ({
    file,
    ...parseVendorReport(join(reportsDir, file), validTestIds),
  }));
}

function readKathaW3cScores(cwd) {
  const candidates = ['.scores/w3c.json', 'scores/latest.json', 'scores/baseline.json'];
  for (const rel of candidates) {
    const full = resolve(cwd, rel);
    if (!existsSync(full)) continue;
    const map = readScoreFile(full);
    if ('w3c.passRate' in map && 'w3c.covered' in map) {
      return {
        source: rel,
        passRate: map['w3c.passRate'].value,
        covered: map['w3c.covered'].value,
      };
    }
  }
  throw new Error(
    'Could not find w3c.passRate and w3c.covered in .scores/w3c.json, scores/latest.json, or scores/baseline.json. Run "npm run scores:w3c" first.',
  );
}

function readPinnedCommit(cwd) {
  const manifestPath = resolve(cwd, DEFAULT_SUITES_MANIFEST);
  if (!existsSync(manifestPath)) return 'unknown';
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    return manifest?.['w3c-epub-tests']?.commit ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

export function listNonTemplateTestIds(testsDir) {
  if (!existsSync(testsDir)) return null;
  return readdirSync(testsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('xx-'))
    .map((entry) => entry.name)
    .sort();
}

function formatPct(ratio) {
  return `${(ratio * 100).toFixed(1)}%`;
}

function computeSubsetMetrics(report, coveredIdList) {
  const testsMap = report.tests && typeof report.tests === 'object' ? report.tests : {};
  let passed = 0;
  let failed = 0;
  for (const id of coveredIdList) {
    if (!Object.prototype.hasOwnProperty.call(testsMap, id)) continue;
    const val = testsMap[id];
    if (val === true) passed += 1;
    else if (val === false) failed += 1;
  }
  const evaluated = passed + failed;
  const passRate = evaluated > 0 ? passed / evaluated : 0;
  const coverage = coveredIdList.length > 0 ? evaluated / coveredIdList.length : 0;
  return { passed, failed, evaluated, passRate, coverage };
}

export function buildScoresMarkdown({
  katha,
  vendorReports,
  totalTests,
  coveredCount,
  coveredTestIds = W3C_CHECKS.map((check) => check.id),
  commitSha,
}) {
  const kathaPassed = Math.round(katha.passRate * coveredCount);
  const kathaCoverage =
    typeof katha.covered === 'number' && Number.isFinite(katha.covered)
      ? katha.covered
      : totalTests > 0
        ? coveredCount / totalTests
        : 0;
  const coveredIdList = [...new Set(coveredTestIds)];
  const subsetSize = coveredIdList.length;

  const overallRows = [
    {
      reader: '**Katha**',
      sortName: 'Katha',
      variant: 'Chromium (automated Playwright runner)',
      overallPassRate: totalTests > 0 ? kathaPassed / totalTests : 0,
      evaluatedPassRate: katha.passRate,
      passed: kathaPassed,
      evaluated: coveredCount,
      coverage: kathaCoverage,
      date: 'current',
    },
    ...vendorReports.map((r) => ({
      reader: r.name,
      sortName: r.name,
      variant: r.variant || '—',
      overallPassRate: totalTests > 0 ? r.passed / totalTests : 0,
      evaluatedPassRate: r.passRate,
      passed: r.passed,
      evaluated: r.evaluated,
      coverage: totalTests > 0 ? r.evaluated / totalTests : 0,
      date: r.date || '—',
    })),
  ].sort(
    (a, b) =>
      b.passed - a.passed ||
      b.evaluated - a.evaluated ||
      a.sortName.localeCompare(b.sortName) ||
      a.variant.localeCompare(b.variant),
  );

  const headToHeadRows = [
    {
      reader: '**Katha**',
      sortName: 'Katha',
      variant: 'Chromium (automated Playwright runner)',
      passRate: katha.passRate,
      passed: kathaPassed,
      evaluated: coveredCount,
      coverage: subsetSize > 0 ? coveredCount / subsetSize : 0,
      date: 'current',
    },
    ...vendorReports.map((r) => {
      const sub = computeSubsetMetrics(r, coveredIdList);
      return {
        reader: r.name,
        sortName: r.name,
        variant: r.variant || '—',
        passRate: sub.passRate,
        passed: sub.passed,
        evaluated: sub.evaluated,
        coverage: sub.coverage,
        date: r.date || '—',
      };
    }),
  ].sort(
    (a, b) =>
      b.passRate - a.passRate ||
      b.evaluated - a.evaluated ||
      a.sortName.localeCompare(b.sortName) ||
      a.variant.localeCompare(b.variant),
  );

  const lines = [
    '# W3C EPUB 3 Conformance Scores',
    '',
    'Generated by `scripts/w3c-report.mjs` from `.suites/w3c-epub-tests/reports/*.json` at pinned commit',
    `\`${commitSha}\` (${totalTests} non-template tests, excluding the 3 \`xx-*\` templates).`,
    '',
    '## Katha Summary',
    '',
    `- **\`w3c.passRate\`**: \`${katha.passRate}\` (${formatPct(katha.passRate)} — ${kathaPassed} / ${coveredCount} automated checks passing)`,
    `- **\`w3c.covered\`**: \`${kathaCoverage}\` (${formatPct(kathaCoverage)} — ${coveredCount} / ${totalTests} non-template W3C tests with an automated check)`,
    '- **M1 target**: `>= 60.0%` pass rate (`ROADMAP.md`)',
    '',
    'See [`docs/TEST_SUITES.md`](TEST_SUITES.md) for the complete inventory of automated W3C checks.',
    '',
    `## Overall Conformance Across All ${totalTests} Tests (${vendorReports.length} W3C Reports)`,
    '',
    `Readers are ranked by total passes across all ${totalTests} non-template W3C tests`,
    '(`Overall Pass Rate` = `passed / ' + totalTests + '`), followed by evaluated count and reader name.',
    'Vendor counts exclude `null`, `"n/a"`, unknown/deprecated keys, and `xx-*` template keys when the',
    'W3C suite directory is present.',
    '',
    `| Reading System | Variant | Overall Pass Rate | Passed / ${totalTests} | Evaluated Pass Rate | Passed / Evaluated | Coverage (of ${totalTests}) | Report Date |`,
    '|---|---|---:|---:|---:|---:|---:|---|',
  ];

  for (const row of overallRows) {
    lines.push(
      `| ${row.reader} | ${row.variant} | ${formatPct(row.overallPassRate)} | ${row.passed} / ${totalTests} | ${formatPct(row.evaluatedPassRate)} | ${row.passed} / ${row.evaluated} | ${formatPct(row.coverage)} | ${row.date} |`,
    );
  }

  lines.push(
    '',
    `## Head-to-Head on Katha's ${subsetSize} Covered Tests (${vendorReports.length} W3C Reports)`,
    '',
    `Each reading system is scored strictly on the ${subsetSize} W3C test IDs automated by Katha`,
    '(`scripts/w3c-checks.mjs`). Rows are sorted by subset pass rate, then subset evaluated count, then',
    'reader name.',
    '',
  );

  if (coveredCount !== subsetSize) {
    lines.push(
      `> **Note:** Katha's loaded score file covers ${coveredCount} test(s), while the current check set has ${subsetSize} test ID(s). Re-run \`npm run scores:w3c\` to refresh Katha's scores.`,
      '',
    );
  }

  lines.push(
    `| Reading System | Variant | Pass Rate | Passed / Evaluated | Coverage (of ${subsetSize}) | Report Date |`,
    '|---|---|---:|---:|---:|---|',
  );

  for (const row of headToHeadRows) {
    lines.push(
      `| ${row.reader} | ${row.variant} | ${formatPct(row.passRate)} | ${row.passed} / ${row.evaluated} | ${formatPct(row.coverage)} | ${row.date} |`,
    );
  }

  lines.push('');
  return lines.join('\n');
}

export function generateW3cReport(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const reportsDir = resolve(cwd, options.reportsDir ?? DEFAULT_REPORTS_DIR);
  const testsDir = resolve(cwd, options.testsDir ?? DEFAULT_TESTS_DIR);
  const outputPath = resolve(cwd, options.outputPath ?? DEFAULT_OUTPUT_PATH);

  const validTestIds = listNonTemplateTestIds(testsDir);
  const validTestIdSet = validTestIds ? new Set(validTestIds) : null;
  const vendorReports = loadAllVendorReports(reportsDir, validTestIdSet);
  const katha = options.katha ?? readKathaW3cScores(cwd);
  const totalTests = options.totalTests ?? (validTestIds ? validTestIds.length : 206);
  const hasKathaCovered = typeof katha.covered === 'number' && Number.isFinite(katha.covered);
  const coveredCount =
    options.coveredCount ??
    (hasKathaCovered ? Math.round(katha.covered * totalTests) : W3C_CHECKS.length);
  const coveredTestIds = options.coveredTestIds ?? W3C_CHECKS.map((check) => check.id);
  const commitSha = options.commitSha ?? readPinnedCommit(cwd);

  const w3cMarkdown = buildScoresMarkdown({
    katha,
    vendorReports,
    totalTests,
    coveredCount,
    coveredTestIds,
    commitSha,
  });

  const existingPdncSection = existsSync(outputPath)
    ? extractMarkedPdncSection(readFileSync(outputPath, 'utf8'))
    : null;
  const markdown = existingPdncSection
    ? mergePdncSection(w3cMarkdown, existingPdncSection)
    : w3cMarkdown;

  mkdirSync(resolve(outputPath, '..'), { recursive: true });
  writeFileSync(outputPath, markdown);
  console.log(`Wrote ${outputPath} (${vendorReports.length} vendor reports + Katha)`);
  return { outputPath, vendorCount: vendorReports.length, markdown };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    generateW3cReport();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
