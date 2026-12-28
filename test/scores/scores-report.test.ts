import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HELD_OUT_NOVEL_SLUGS } from '../../scripts/check-pdnc-leakage.mjs';
import {
  PDNC_SECTION_END,
  PDNC_SECTION_START,
  buildPdncScoresMarkdown,
  extractMarkedPdncSection,
  extractPdncScores,
  generateScoresReport,
  mergePdncSection,
  parseScoresReportArgs,
} from '../../scripts/scores-report.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const REPORT_SCRIPT = join(REPO_ROOT, 'scripts', 'scores-report.mjs');
const W3C_REPORT_MODULE = join(REPO_ROOT, 'scripts', 'w3c-report.mjs');

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'katha-scores-report-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('docs/SCORES.md PDNC report consistency', () => {
  it('matches scores/baseline.json with zero drift', () => {
    const baselinePath = join(REPO_ROOT, 'scores', 'baseline.json');
    const docsPath = join(REPO_ROOT, 'docs', 'SCORES.md');
    const suitesPath = join(REPO_ROOT, 'scripts', 'suites.json');

    const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Record<
      string,
      { value: number; better: 'higher' | 'lower' }
    >;
    const suites = JSON.parse(readFileSync(suitesPath, 'utf8')) as {
      pdnc?: { commit?: string };
    };
    const actualDoc = readFileSync(docsPath, 'utf8');

    const pdnc = extractPdncScores(baseline, 'scores/baseline.json');
    const expectedSection = buildPdncScoresMarkdown({
      pdnc,
      commitSha: suites.pdnc?.commit ?? 'unknown',
      sourcePath: 'scores/baseline.json',
    });
    const expectedDoc = mergePdncSection(actualDoc, expectedSection);

    expect(actualDoc).toBe(expectedDoc);
    expect(actualDoc).toContain(PDNC_SECTION_START);
    expect(actualDoc).toContain(PDNC_SECTION_END);

    // Verify all 28 novels are reported and split labels match HELD_OUT_NOVEL_SLUGS.
    expect(pdnc.overall.novels).toBe(28);
    expect(pdnc.dev.novels).toBe(25);
    expect(pdnc.heldOut.novels).toBe(3);

    const heldOutSet = new Set<string>(HELD_OUT_NOVEL_SLUGS);
    for (const novel of pdnc.novels) {
      const expectedSplit = heldOutSet.has(novel.slug) ? 'held-out' : 'dev';
      expect(novel.split).toBe(expectedSplit);
      expect(actualDoc).toContain(`\`${novel.slug}\``);
      expect(actualDoc).toContain(`| ${expectedSplit} | ${(novel.speakerAccuracy * 100).toFixed(1)}% |`);
    }

    // Verify overall, dev, and held-out summary metrics are all present.
    expect(actualDoc).toContain(`\`${baseline['pdnc.speakerAccuracy']!.value}\``);
    expect(actualDoc).toContain(`\`${baseline['pdnc.speakerAccuracy.dev']!.value}\``);
    expect(actualDoc).toContain(`\`${baseline['pdnc.speakerAccuracy.heldOut']!.value}\``);
    expect(actualDoc).toContain(`\`${baseline['pdnc.characterRecall']!.value}\``);
    expect(actualDoc).toContain(`\`${baseline['pdnc.characterPrecision']!.value}\``);
    expect(actualDoc).toContain(`\`${baseline['pdnc.characterF1']!.value}\``);
    expect(actualDoc).toContain(`\`${baseline['pdnc.mapEdgeAgreement']!.value}\``);
    expect(actualDoc).toContain('tuning uses only the 25 dev novels');
    expect(actualDoc).toContain('AI evaluation status: **unrecorded**');
    expect(actualDoc).not.toContain('| Speaker Accuracy (AI) |');
    expect(actualDoc).not.toContain('| Map Edge Agreement (AI) |');
  });

  it('passes CLI --check on the repository docs/SCORES.md', () => {
    const res = spawnSync(process.execPath, [REPORT_SCRIPT, '--check'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('ok: docs/SCORES.md matches scores/baseline.json');
  });
});

describe('scripts/scores-report.mjs unit behavior', () => {
  const syntheticScores: Record<string, { value: number; better: 'higher' | 'lower' }> = {
    'pdnc.speakerAccuracy': { value: 0.6, better: 'higher' },
    'pdnc.speakerAccuracy.dev': { value: 0.55, better: 'higher' },
    'pdnc.speakerAccuracy.heldOut': { value: 0.7, better: 'higher' },
    'pdnc.characterRecall': { value: 0.65, better: 'higher' },
    'pdnc.characterRecall.dev': { value: 0.66, better: 'higher' },
    'pdnc.characterRecall.heldOut': { value: 0.62, better: 'higher' },
    'pdnc.characterPrecision': { value: 0.3, better: 'higher' },
    'pdnc.characterPrecision.dev': { value: 0.28, better: 'higher' },
    'pdnc.characterPrecision.heldOut': { value: 0.35, better: 'higher' },
    'pdnc.characterF1': { value: 0.410526, better: 'higher' },
    'pdnc.characterF1.dev': { value: 0.393191, better: 'higher' },
    'pdnc.characterF1.heldOut': { value: 0.447423, better: 'higher' },
    'pdnc.mapEdgeAgreement': { value: 0.25, better: 'higher' },
    'pdnc.mapEdgeAgreement.dev': { value: 0.24, better: 'higher' },
    'pdnc.mapEdgeAgreement.heldOut': { value: 0.28, better: 'higher' },
    'pdnc.speakerAccuracy.PrideAndPrejudice': { value: 0.7, better: 'higher' },
    'pdnc.speakerAccuracy.Emma': { value: 0.55, better: 'higher' },
  };

  it('extracts and formats dev and held-out novels alphabetically', () => {
    const pdnc = extractPdncScores(syntheticScores, 'synthetic.json');
    expect(pdnc.overall.novels).toBe(2);
    expect(pdnc.dev.novels).toBe(1);
    expect(pdnc.heldOut.novels).toBe(1);
    expect(pdnc.novels.map((n) => [n.slug, n.split])).toEqual([
      ['Emma', 'dev'],
      ['PrideAndPrejudice', 'held-out'],
    ]);

    const md = buildPdncScoresMarkdown({
      pdnc,
      commitSha: 'deadbeef',
      sourcePath: 'synthetic.json',
    });
    expect(md).toContain('| `Emma` | dev | 55.0% | `0.55` |');
    expect(md).toContain('| Pride And Prejudice (`PrideAndPrejudice`) | held-out | 70.0% | `0.7` |');
    expect(md).toContain(
      '| **Overall** | 2 | 60.0% (`0.6`) | 65.0% (`0.65`) | 30.0% (`0.3`) | 41.1% (`0.410526`) | 25.0% (`0.25`) |',
    );
  });

  it('merges idempotently while preserving W3C content and detects drift with --check', () => {
    const dir = createTempDir();
    const scoresFile = join(dir, 'scores', 'baseline.json');
    const docsFile = join(dir, 'docs', 'SCORES.md');
    mkdirSync(join(dir, 'scores'), { recursive: true });
    mkdirSync(join(dir, 'docs'), { recursive: true });

    writeFileSync(scoresFile, JSON.stringify(syntheticScores, null, 2) + '\n');
    const initialW3c = '# W3C EPUB 3 Conformance Scores\n\nExisting W3C table.\n';
    writeFileSync(docsFile, initialW3c);

    const first = generateScoresReport({
      cwd: dir,
      commitSha: 'abc123',
      quiet: true,
    });
    expect(first.updated).toBe(true);
    expect(first.markdown).toContain('# W3C EPUB 3 Conformance Scores');
    expect(first.markdown).toContain('Existing W3C table.');
    expect(first.markdown).toContain('## PDNC Speaker Attribution and Character List Scores');

    // Second run is idempotent.
    const second = generateScoresReport({
      cwd: dir,
      commitSha: 'abc123',
      quiet: true,
    });
    expect(second.markdown).toBe(first.markdown);

    // Check mode succeeds when up to date.
    expect(() =>
      generateScoresReport({ cwd: dir, commitSha: 'abc123', check: true, quiet: true }),
    ).not.toThrow();

    // Mutate the score file so docs/SCORES.md drifts, then verify --check fails.
    const drifted = {
      ...syntheticScores,
      'pdnc.speakerAccuracy.Emma': { value: 0.88, better: 'higher' as const },
    };
    writeFileSync(scoresFile, JSON.stringify(drifted, null, 2) + '\n');
    expect(() =>
      generateScoresReport({ cwd: dir, commitSha: 'abc123', check: true, quiet: true }),
    ).toThrow(/out of date/i);
  });

  it('rejects missing required metrics, malformed markers, and invalid CLI args', () => {
    expect(() => extractPdncScores({}, 'empty.json')).toThrow(/missing required PDNC metric/);
    expect(() => extractMarkedPdncSection(`${PDNC_SECTION_START}\nmissing end`)).toThrow(
      /Malformed PDNC section markers/,
    );
    expect(() => mergePdncSection(`${PDNC_SECTION_END}\n${PDNC_SECTION_START}`, 'x')).toThrow(
      /Malformed PDNC section markers/,
    );
    expect(() => parseScoresReportArgs(['--unknown'])).toThrow(/Unknown argument/);
    expect(() => parseScoresReportArgs(['--scores'])).toThrow(/requires a file path/);
    expect(() => parseScoresReportArgs(['--output='])).toThrow(/requires a file path/);
  });

  it('preserves the PDNC section when w3c-report.mjs regenerates docs/SCORES.md', async () => {
    const dir = createTempDir();
    const reportsDir = join(dir, 'reports');
    const docsFile = join(dir, 'docs', 'SCORES.md');
    mkdirSync(reportsDir, { recursive: true });
    mkdirSync(join(dir, 'docs'), { recursive: true });

    writeFileSync(
      join(reportsDir, 'reader.json'),
      JSON.stringify({
        name: 'Sample Reader',
        variant: 'Web',
        date: '2026-05-01',
        tests: { 'test-001': true },
      }),
    );

    const pdncSection = buildPdncScoresMarkdown({
      pdnc: extractPdncScores(syntheticScores),
      commitSha: 'deadbeef',
    });
    writeFileSync(docsFile, `# Old W3C\n\n${pdncSection}`);

    const w3cMod = (await import(W3C_REPORT_MODULE)) as {
      generateW3cReport: (opts: Record<string, unknown>) => { markdown: string };
    };
    const res = w3cMod.generateW3cReport({
      cwd: dir,
      reportsDir,
      testsDir: join(dir, 'missing-tests'),
      outputPath: docsFile,
      commitSha: 'w3csha',
      katha: { passRate: 0.9, covered: 0.5 },
    });

    expect(res.markdown).toContain('# W3C EPUB 3 Conformance Scores');
    expect(res.markdown).toContain(PDNC_SECTION_START);
    expect(res.markdown).toContain('| `Emma` | dev | 55.0% | `0.55` |');
    expect(res.markdown).toContain(PDNC_SECTION_END);
  });

  it('includes Speaker Accuracy (AI) column and excludes ai split keys from per-novel rows', () => {
    const withAi = {
      ...syntheticScores,
      'pdnc.speakerAccuracy.ai': { value: 0.72, better: 'higher' as const },
      'pdnc.speakerAccuracy.ai.dev': { value: 0.7, better: 'higher' as const },
      'pdnc.speakerAccuracy.ai.heldOut': { value: 0.8, better: 'higher' as const },
    };

    const pdnc = extractPdncScores(withAi, 'with-ai.json');
    expect(pdnc.overall.novels).toBe(2);
    expect(pdnc.overall.aiSpeakerAccuracy).toBe(0.72);
    expect(pdnc.dev.aiSpeakerAccuracy).toBe(0.7);
    expect(pdnc.heldOut.aiSpeakerAccuracy).toBe(0.8);
    expect(pdnc.novels.map((n) => n.slug)).toEqual(['Emma', 'PrideAndPrejudice']);

    const md = buildPdncScoresMarkdown({
      pdnc,
      commitSha: 'deadbeef',
      sourcePath: 'with-ai.json',
    });
    expect(md).toContain('| Split | Novels | Speaker Accuracy | Speaker Accuracy (AI) |');
    expect(md).toContain('| **Overall** | 2 | 60.0% (`0.6`) | 72.0% (`0.72`) |');
    expect(md).toContain('| Dev | 1 | 55.0% (`0.55`) | 70.0% (`0.7`) |');
    expect(md).toContain('| Held-out | 1 | 70.0% (`0.7`) | 80.0% (`0.8`) |');
  });

  it('includes Map Edge Agreement (AI) column when pdnc.mapEdgeAgreement.ai metrics are present', () => {
    const withAiMap = {
      ...syntheticScores,
      'pdnc.speakerAccuracy.ai': { value: 0.72, better: 'higher' as const },
      'pdnc.speakerAccuracy.ai.dev': { value: 0.7, better: 'higher' as const },
      'pdnc.speakerAccuracy.ai.heldOut': { value: 0.8, better: 'higher' as const },
      'pdnc.mapEdgeAgreement.ai': { value: 0.42, better: 'higher' as const },
      'pdnc.mapEdgeAgreement.ai.dev': { value: 0.41, better: 'higher' as const },
      'pdnc.mapEdgeAgreement.ai.heldOut': { value: 0.48, better: 'higher' as const },
    };

    const pdnc = extractPdncScores(withAiMap, 'with-ai-map.json');
    expect(pdnc.overall.aiMapEdgeAgreement).toBe(0.42);
    expect(pdnc.dev.aiMapEdgeAgreement).toBe(0.41);
    expect(pdnc.heldOut.aiMapEdgeAgreement).toBe(0.48);

    const md = buildPdncScoresMarkdown({
      pdnc,
      commitSha: 'deadbeef',
      sourcePath: 'with-ai-map.json',
    });
    expect(md).toContain('| Map Edge Agreement | Map Edge Agreement (AI) |');
    expect(md).toContain('42.0% (`0.42`)');
    expect(md).toContain('41.0% (`0.41`)');
    expect(md).toContain('48.0% (`0.48`)');
  });
});
