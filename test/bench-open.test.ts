import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_MS,
  DEFAULT_RUNS,
  buildBenchOpenScoreMap,
  evaluateOpenThresholds,
  parseBenchOpenArgs,
  removeStaleScoreFile,
  runBenchOpen,
  writeBenchOpenScoreFile,
  type MetricStats,
} from '../scripts/bench-open.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const BENCH_OPEN_SCRIPT = join(REPO_ROOT, 'scripts', 'bench-open.mjs');
const SCORES_SCRIPT = join(REPO_ROOT, 'scripts', 'scores.mjs');
const SCHEMA_MODULE = join(REPO_ROOT, 'scripts', 'score-schema.mjs');

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'katha-bench-open-test-'));
  tempDirs.push(dir);
  return dir;
}

function makeStats(median: number, runs = [median]): MetricStats {
  return {
    median,
    worst: Math.max(...runs),
    best: Math.min(...runs),
    runs,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('scripts/bench-open.mjs', () => {
  describe('parseBenchOpenArgs', () => {
    it('returns local benchmark defaults when no flags are provided', () => {
      expect(parseBenchOpenArgs([])).toEqual({
        runs: DEFAULT_RUNS,
        skipBuild: false,
        skipLighthouse: false,
        assertMaxMs: null,
      });
    });

    it('parses --runs, --skip-build, --skip-lighthouse, and --assert-max-ms in both = and space forms', () => {
      expect(
        parseBenchOpenArgs(['--runs=3', '--skip-build', '--skip-lighthouse', '--assert-max-ms=1000']),
      ).toEqual({
        runs: 3,
        skipBuild: true,
        skipLighthouse: true,
        assertMaxMs: 1000,
      });

      expect(parseBenchOpenArgs(['--runs', '7', '--assert-max-ms', '850.5'])).toEqual({
        runs: 7,
        skipBuild: false,
        skipLighthouse: false,
        assertMaxMs: 850.5,
      });
    });

    it('rejects invalid or unknown arguments', () => {
      expect(() => parseBenchOpenArgs(['--unknown'])).toThrow(/Unknown argument/);
      expect(() => parseBenchOpenArgs(['--runs'])).toThrow(/--runs/);
      expect(() => parseBenchOpenArgs(['--runs', '--skip-build'])).toThrow(/--runs/);
      expect(() => parseBenchOpenArgs(['--runs='])).toThrow(/--runs/);
      expect(() => parseBenchOpenArgs(['--runs=0'])).toThrow(/positive integer/);
      expect(() => parseBenchOpenArgs(['--runs=-2'])).toThrow(/positive integer/);
      expect(() => parseBenchOpenArgs(['--runs=2.5'])).toThrow(/positive integer/);
      expect(() => parseBenchOpenArgs(['--runs=abc'])).toThrow(/--runs/);
      expect(() => parseBenchOpenArgs(['--assert-max-ms'])).toThrow(/--assert-max-ms/);
      expect(() => parseBenchOpenArgs(['--assert-max-ms', '--skip-lighthouse'])).toThrow(
        /--assert-max-ms/,
      );
      expect(() => parseBenchOpenArgs(['--assert-max-ms='])).toThrow(/--assert-max-ms/);
      expect(() => parseBenchOpenArgs(['--assert-max-ms=0'])).toThrow(/greater than 0/);
      expect(() => parseBenchOpenArgs(['--assert-max-ms=-100'])).toThrow(/greater than 0/);
      expect(() => parseBenchOpenArgs(['--assert-max-ms=abc'])).toThrow(/--assert-max-ms/);
    });
  });

  describe('evaluateOpenThresholds and buildBenchOpenScoreMap', () => {
    it('passes when both cold import and library reopen medians are strictly under maxMs', () => {
      const summary = {
        coldOpenMs: makeStats(158.5, [152.1, 158.5, 162.7]),
        reopenMs: makeStats(79.2, [74.0, 79.2, 93.0]),
      };

      const evaluation = evaluateOpenThresholds(summary, DEFAULT_MAX_MS);
      expect(evaluation).toEqual({
        maxMs: 1000,
        passed: true,
        coldPassed: true,
        reopenPassed: true,
        failures: [],
      });

      expect(buildBenchOpenScoreMap(summary, DEFAULT_MAX_MS)).toEqual({
        'benchOpen.underOneSecond': { value: 1, better: 'higher' },
      });
    });

    it('fails when cold import median reaches or exceeds maxMs', () => {
      const atBoundary = {
        coldOpenMs: makeStats(1000),
        reopenMs: makeStats(80),
      };
      const boundaryEval = evaluateOpenThresholds(atBoundary, 1000);
      expect(boundaryEval.passed).toBe(false);
      expect(boundaryEval.coldPassed).toBe(false);
      expect(boundaryEval.reopenPassed).toBe(true);
      expect(boundaryEval.failures).toHaveLength(1);
      expect(buildBenchOpenScoreMap(atBoundary, 1000)['benchOpen.underOneSecond'].value).toBe(0);

      const overLimit = {
        coldOpenMs: makeStats(1250.4),
        reopenMs: makeStats(80),
      };
      expect(evaluateOpenThresholds(overLimit, 1000).passed).toBe(false);
      expect(buildBenchOpenScoreMap(overLimit, 1000)['benchOpen.underOneSecond'].value).toBe(0);
    });

    it('fails when library reopen median reaches or exceeds maxMs', () => {
      const reopenFail = {
        coldOpenMs: makeStats(180),
        reopenMs: makeStats(1000),
      };
      const evaluation = evaluateOpenThresholds(reopenFail, 1000);
      expect(evaluation.passed).toBe(false);
      expect(evaluation.coldPassed).toBe(true);
      expect(evaluation.reopenPassed).toBe(false);
      expect(evaluation.failures).toHaveLength(1);
      expect(buildBenchOpenScoreMap(reopenFail, 1000)['benchOpen.underOneSecond'].value).toBe(0);
    });

    it('fails when both medians exceed maxMs or are non-finite', () => {
      const bothFail = {
        coldOpenMs: makeStats(Number.NaN),
        reopenMs: makeStats(1500),
      };
      const evaluation = evaluateOpenThresholds(bothFail, 1000);
      expect(evaluation.passed).toBe(false);
      expect(evaluation.coldPassed).toBe(false);
      expect(evaluation.reopenPassed).toBe(false);
      expect(evaluation.failures).toHaveLength(2);
      expect(buildBenchOpenScoreMap(bothFail, 1000)['benchOpen.underOneSecond'].value).toBe(0);
    });
  });

  describe('score file output, validation, and runBenchOpen behavior', () => {
    it('validates .scores/bench-open.json against score-schema and merges via scripts/scores.mjs', () => {
      const dir = createTempDir();
      const scoreFile = join(dir, '.scores', 'bench-open.json');
      const scoreMap = buildBenchOpenScoreMap({
        coldOpenMs: makeStats(158.5),
        reopenMs: makeStats(79.2),
      });

      writeBenchOpenScoreFile(scoreMap, scoreFile);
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
      expect(latest).toEqual({
        'benchOpen.underOneSecond': { value: 1, better: 'higher' },
      });
    });

    it('skips Lighthouse when skipLighthouse is true, writes .scores on pass/fail, and skips .scores in local mode', async () => {
      const dir = createTempDir();
      const scoreFile = join(dir, '.scores', 'bench-open.json');
      const jsonReportPath = join(dir, 'reports', 'bench-open.json');
      let lighthouseCalled = false;

      // Local mode (assertMaxMs: null): does not write .scores/bench-open.json
      const localResult = await runBenchOpen({
        runs: 2,
        skipLighthouse: true,
        assertMaxMs: null,
        scoreFile,
        jsonReportPath,
        openRunner: async () => ({
          epubBytes: 1_060_412,
          coldOpenMs: makeStats(150, [145, 155]),
          reopenMs: makeStats(80, [75, 85]),
        }),
        lighthouseRunner: async () => {
          lighthouseCalled = true;
          return {
            performanceScore: makeStats(95),
            totalBlockingTimeMs: makeStats(120),
            cumulativeLayoutShift: makeStats(0),
          };
        },
      });
      expect(lighthouseCalled).toBe(false);
      expect(localResult.summary.lighthouseOpenBook).toBeNull();
      expect(localResult.scoreMap).toBeNull();
      expect(existsSync(jsonReportPath)).toBe(true);
      expect(existsSync(scoreFile)).toBe(false);

      // Gated pass writes .scores/bench-open.json with value 1
      const passResult = await runBenchOpen({
        runs: 3,
        skipLighthouse: true,
        assertMaxMs: 1000,
        scoreFile,
        jsonReportPath,
        openRunner: async () => ({
          epubBytes: 1_060_412,
          coldOpenMs: makeStats(160, [150, 160, 170]),
          reopenMs: makeStats(85, [80, 85, 90]),
        }),
      });
      expect(passResult.evaluation?.passed).toBe(true);
      expect(existsSync(scoreFile)).toBe(true);
      const passWritten = JSON.parse(readFileSync(scoreFile, 'utf8')) as Record<
        string,
        { value: number; better: string }
      >;
      expect(passWritten['benchOpen.underOneSecond']).toEqual({ value: 1, better: 'higher' });

      // Aborted gated run removes stale passing score file
      await expect(
        runBenchOpen({
          assertMaxMs: 1000,
          skipLighthouse: true,
          scoreFile,
          jsonReportPath,
          openRunner: async () => {
            throw new Error('simulated crash');
          },
        }),
      ).rejects.toThrow(/simulated crash/);
      expect(existsSync(scoreFile)).toBe(false);

      // Gated fail writes value 0 before throwing
      mkdirSync(join(dir, '.scores'), { recursive: true });
      writeFileSync(
        scoreFile,
        JSON.stringify({ 'benchOpen.underOneSecond': { value: 1, better: 'higher' } }),
      );
      await expect(
        runBenchOpen({
          assertMaxMs: 1000,
          skipLighthouse: true,
          scoreFile,
          jsonReportPath,
          openRunner: async () => ({
            epubBytes: 1_060_412,
            coldOpenMs: makeStats(1050, [1010, 1050, 1100]),
            reopenMs: makeStats(85, [80, 85, 90]),
          }),
        }),
      ).rejects.toThrow(/1 MB EPUB open latency gate failed/);

      const failWritten = JSON.parse(readFileSync(scoreFile, 'utf8')) as Record<
        string,
        { value: number; better: string }
      >;
      expect(failWritten['benchOpen.underOneSecond']).toEqual({ value: 0, better: 'higher' });

      removeStaleScoreFile(scoreFile);
      expect(existsSync(scoreFile)).toBe(false);
    });

    it('exits non-zero from the CLI when invoked with invalid arguments', () => {
      const res = spawnSync(process.execPath, [BENCH_OPEN_SCRIPT, '--assert-max-ms=0'], {
        encoding: 'utf8',
      });
      expect(res.status).toBe(1);
      expect(res.stderr).toMatch(/greater than 0/);
    });
  });
});
