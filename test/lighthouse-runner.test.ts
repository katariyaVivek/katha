import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_MIN_SCORE,
  aggregateRunSummaries,
  bestScore,
  buildLighthouseScoreMap,
  evaluateThresholds,
  parseArgs,
  removeStaleScoreFile,
  runLighthouse,
  worstScore,
  writeLighthouseScoreFile,
  type LighthouseSummary,
} from '../scripts/lighthouse-run.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const LIGHTHOUSE_SCRIPT = join(REPO_ROOT, 'scripts', 'lighthouse-run.mjs');
const SCORES_SCRIPT = join(REPO_ROOT, 'scripts', 'scores.mjs');
const SCHEMA_MODULE = join(REPO_ROOT, 'scripts', 'score-schema.mjs');

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'katha-lighthouse-test-'));
  tempDirs.push(dir);
  return dir;
}

function makeSummary(
  overrides: {
    libraryPerf?: number | null;
    libraryA11y?: number | null;
    libraryBp?: number | null;
    openBookPerf?: number | null;
    openBookBp?: number | null;
    readingA11y?: number | null;
    readingBp?: number | null;
    pwa?: number | null;
  } = {},
): LighthouseSummary {
  return {
    timestamp: '2026-01-01T00:00:00.000Z',
    basePath: '/katha/',
    lighthouseVersion: '13.9.1',
    fixtureBook: 'Synthetic EPUB 3 fixture',
    library: {
      scores: {
        performance: overrides.libraryPerf === undefined ? 100 : overrides.libraryPerf,
        accessibility: overrides.libraryA11y === undefined ? 100 : overrides.libraryA11y,
        'best-practices': overrides.libraryBp === undefined ? 100 : overrides.libraryBp,
      },
      metrics: {},
      issues: [],
    },
    openBook: {
      scores: {
        performance: overrides.openBookPerf === undefined ? 98 : overrides.openBookPerf,
        'best-practices': overrides.openBookBp === undefined ? 100 : overrides.openBookBp,
      },
      metrics: {},
      issues: [],
    },
    reading: {
      scores: {
        accessibility: overrides.readingA11y === undefined ? 100 : overrides.readingA11y,
        'best-practices': overrides.readingBp === undefined ? 100 : overrides.readingBp,
      },
      metrics: {},
      issues: [],
    },
    pwa: {
      score: overrides.pwa === undefined ? 100 : overrides.pwa,
      passedCount: 9,
      totalCount: 9,
      checks: [],
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('scripts/lighthouse-run.mjs', () => {
  describe('parseArgs', () => {
    it('returns diagnostic defaults when no flags are provided', () => {
      expect(parseArgs([])).toEqual({
        skipBuild: false,
        assertMin: null,
        runs: 1,
      });
    });

    it('parses --skip-build, --assert-min (with and without value), and --runs', () => {
      expect(parseArgs(['--skip-build'])).toEqual({
        skipBuild: true,
        assertMin: null,
        runs: 1,
      });

      expect(parseArgs(['--assert-min'])).toEqual({
        skipBuild: false,
        assertMin: DEFAULT_MIN_SCORE,
        runs: 1,
      });

      expect(parseArgs(['--assert-min', '--skip-build'])).toEqual({
        skipBuild: true,
        assertMin: DEFAULT_MIN_SCORE,
        runs: 1,
      });

      expect(parseArgs(['--skip-build', '--assert-min=95', '--runs=3'])).toEqual({
        skipBuild: true,
        assertMin: 95,
        runs: 3,
      });

      expect(parseArgs(['--assert-min', '90', '--runs', '5'])).toEqual({
        skipBuild: false,
        assertMin: 90,
        runs: 5,
      });
    });

    it('rejects invalid or unknown arguments', () => {
      expect(() => parseArgs(['--unknown'])).toThrow(/Unknown argument/);
      expect(() => parseArgs(['--assert-min='])).toThrow(/--assert-min/);
      expect(() => parseArgs(['--assert-min=abc'])).toThrow(/--assert-min/);
      expect(() => parseArgs(['--assert-min=-1'])).toThrow(/between 0 and 100/);
      expect(() => parseArgs(['--assert-min=101'])).toThrow(/between 0 and 100/);
      expect(() => parseArgs(['--runs'])).toThrow(/--runs/);
      expect(() => parseArgs(['--runs=0'])).toThrow(/positive integer/);
      expect(() => parseArgs(['--runs=2.5'])).toThrow(/positive integer/);
      expect(() => parseArgs(['--runs=abc'])).toThrow(/--runs/);
    });
  });

  describe('evaluateThresholds and buildLighthouseScoreMap', () => {
    it('passes and emits 1 for all four metrics when all required scores are >= 95', () => {
      const summary = makeSummary({
        libraryPerf: 95,
        openBookPerf: 95,
        libraryA11y: 95,
        readingA11y: 95,
        libraryBp: 95,
        openBookBp: 95,
        readingBp: 95,
        pwa: 95,
      });

      const evaluation = evaluateThresholds(summary, 95);
      expect(evaluation.passed).toBe(true);
      expect(evaluation.failures).toEqual([]);

      expect(buildLighthouseScoreMap(summary, 95)).toEqual({
        'lighthouse.performance.min95': { value: 1, better: 'higher' },
        'lighthouse.accessibility.min95': { value: 1, better: 'higher' },
        'lighthouse.bestPractices.min95': { value: 1, better: 'higher' },
        'lighthouse.pwa.min95': { value: 1, better: 'higher' },
      });
    });

    it('fails at 94 on any required step and emits 0 for that category only', () => {
      const perfFail = makeSummary({ openBookPerf: 94 });
      expect(evaluateThresholds(perfFail, 95).passed).toBe(false);
      expect(buildLighthouseScoreMap(perfFail, 95)).toEqual({
        'lighthouse.performance.min95': { value: 0, better: 'higher' },
        'lighthouse.accessibility.min95': { value: 1, better: 'higher' },
        'lighthouse.bestPractices.min95': { value: 1, better: 'higher' },
        'lighthouse.pwa.min95': { value: 1, better: 'higher' },
      });

      const a11yFail = makeSummary({ readingA11y: 94 });
      expect(evaluateThresholds(a11yFail, 95).passed).toBe(false);
      expect(buildLighthouseScoreMap(a11yFail, 95)['lighthouse.accessibility.min95'].value).toBe(0);

      const bpFail = makeSummary({ openBookBp: 94 });
      expect(evaluateThresholds(bpFail, 95).passed).toBe(false);
      expect(buildLighthouseScoreMap(bpFail, 95)['lighthouse.bestPractices.min95'].value).toBe(0);

      const pwaFail = makeSummary({ pwa: 94 });
      expect(evaluateThresholds(pwaFail, 95).passed).toBe(false);
      expect(buildLighthouseScoreMap(pwaFail, 95)['lighthouse.pwa.min95'].value).toBe(0);
    });

    it('treats missing, null, or NaN category scores as threshold failures (0)', () => {
      const missingSummary = makeSummary({
        libraryPerf: null,
        readingA11y: null,
        readingBp: Number.NaN,
        pwa: null,
      });

      const evaluation = evaluateThresholds(missingSummary, 95);
      expect(evaluation.passed).toBe(false);
      expect(evaluation.failures.length).toBe(4);
      expect(buildLighthouseScoreMap(missingSummary, 95)).toEqual({
        'lighthouse.performance.min95': { value: 0, better: 'higher' },
        'lighthouse.accessibility.min95': { value: 0, better: 'higher' },
        'lighthouse.bestPractices.min95': { value: 0, better: 'higher' },
        'lighthouse.pwa.min95': { value: 0, better: 'higher' },
      });
    });
  });

  describe('multi-run aggregation', () => {
    it('computes bestScore and worstScore and returns null on missing/null entries', () => {
      expect(bestScore([91, 96, 94])).toBe(96);
      expect(bestScore([91, null, 98])).toBeNull();
      expect(bestScore([])).toBeNull();

      expect(worstScore([100, 94, 100])).toBe(94);
      expect(worstScore([100, null, 100])).toBeNull();
      expect(worstScore([])).toBeNull();
    });

    it('aggregates multiple runs using best Performance and minimum deterministic scores', () => {
      const run1 = makeSummary({ openBookPerf: 91, readingA11y: 100, pwa: 100 });
      const run2 = makeSummary({ openBookPerf: 97, readingA11y: 100, pwa: 100 });
      const run3 = makeSummary({ openBookPerf: 93, readingA11y: 94, pwa: 100 });

      const aggregated = aggregateRunSummaries([run1, run2, run3]);
      expect(aggregated.runs).toBe(3);
      expect(aggregated.openBook.scores.performance).toBe(97);
      expect(aggregated.reading.scores.accessibility).toBe(94);
      expect(aggregated.pwa.score).toBe(100);
      expect(aggregated.runScores).toHaveLength(3);

      const evaluation = evaluateThresholds(aggregated, 95);
      expect(evaluation.categories.performance.passed).toBe(true);
      expect(evaluation.categories.accessibility.passed).toBe(false);
    });
  });

  describe('score file output, validation, and non-zero exit behavior', () => {
    it('validates .scores/lighthouse.json against score-schema and merges via scripts/scores.mjs', () => {
      const dir = createTempDir();
      const scoreFile = join(dir, '.scores', 'lighthouse.json');
      const scoreMap = buildLighthouseScoreMap(makeSummary());

      writeLighthouseScoreFile(scoreMap, scoreFile);
      expect(existsSync(scoreFile)).toBe(true);

      const schemaCheck = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { readScoreFile } from ${JSON.stringify(SCHEMA_MODULE)}; readScoreFile(${JSON.stringify(scoreFile)});`,
        ],
        { encoding: 'utf8' },
      );
      expect(schemaCheck.status).toBe(0);

      const mergeResult = spawnSync(process.execPath, [SCORES_SCRIPT], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(mergeResult.status).toBe(0);

      const latest = JSON.parse(readFileSync(join(dir, 'scores', 'latest.json'), 'utf8')) as Record<
        string,
        { value: number; better: string }
      >;
      expect(latest).toEqual(scoreMap);
    });

    it('removes stale .scores/lighthouse.json before running and writes reports before failing --assert-min', async () => {
      const dir = createTempDir();
      const scoreFile = join(dir, '.scores', 'lighthouse.json');
      const jsonReportPath = join(dir, 'reports', 'lighthouse-report.json');
      const mdReportPath = join(dir, 'reports', 'lighthouse-report.md');

      mkdirSync(join(dir, '.scores'), { recursive: true });
      writeFileSync(
        scoreFile,
        JSON.stringify({ 'lighthouse.performance.min95': { value: 1, better: 'higher' } }),
      );

      // Aborted run removes stale score file and does not leave old passing data behind
      await expect(
        runLighthouse({
          scoreFile,
          jsonReportPath,
          mdReportPath,
          auditRunner: async () => {
            throw new Error('simulated crash');
          },
        }),
      ).rejects.toThrow(/simulated crash/);
      expect(existsSync(scoreFile)).toBe(false);

      // Failing threshold writes reports and .scores/lighthouse.json before throwing
      await expect(
        runLighthouse({
          assertMin: 95,
          scoreFile,
          jsonReportPath,
          mdReportPath,
          auditRunner: async () => ({ summary: makeSummary({ openBookPerf: 94 }) }),
        }),
      ).rejects.toThrow(/Lighthouse score gate failed \(minimum 95\)/);

      expect(existsSync(jsonReportPath)).toBe(true);
      expect(existsSync(mdReportPath)).toBe(true);
      expect(existsSync(scoreFile)).toBe(true);
      const written = JSON.parse(readFileSync(scoreFile, 'utf8')) as Record<
        string,
        { value: number; better: string }
      >;
      expect(written['lighthouse.performance.min95']?.value).toBe(0);

      // Diagnostic mode (assertMin: null) succeeds even when a score is below 95
      const diagnostic = await runLighthouse({
        assertMin: null,
        scoreFile,
        jsonReportPath,
        mdReportPath,
        auditRunner: async () => ({ summary: makeSummary({ openBookPerf: 88 }) }),
      });
      expect(diagnostic.evaluation).toBeNull();
      expect(diagnostic.scoreMap['lighthouse.performance.min95'].value).toBe(0);

      removeStaleScoreFile(scoreFile);
      expect(existsSync(scoreFile)).toBe(false);
    });

    it('exits non-zero from the CLI when invoked with invalid arguments', () => {
      const res = spawnSync(process.execPath, [LIGHTHOUSE_SCRIPT, '--assert-min=200'], {
        encoding: 'utf8',
      });
      expect(res.status).toBe(1);
      expect(res.stderr).toMatch(/between 0 and 100/);
    });
  });
});
