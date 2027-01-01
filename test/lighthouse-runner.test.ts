import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MIN_SCORE,
  HOST_RESOLVER_RULES_ARG,
  aggregateRunSummaries,
  assertLoopbackUrl,
  buildLighthouseScoreMap,
  evaluateThresholds,
  installPuppeteerOfflineGuard,
  isAllowedRequestUrl,
  isAllowedWebSocketUrl,
  medianScore,
  parseArgs,
  removeStaleScoreFile,
  runLighthouse,
  runPwaAudit,
  worstScore,
  writeLighthouseScoreFile,
  type LighthouseSummary,
  type PuppeteerCdpSessionLike,
  type PuppeteerPageLike,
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
        assertCategories: null,
        runs: 1,
      });
    });

    it('parses --skip-build, --assert-min (with and without value), --assert-categories, and --runs', () => {
      expect(parseArgs(['--skip-build'])).toEqual({
        skipBuild: true,
        assertMin: null,
        assertCategories: null,
        runs: 1,
      });

      expect(parseArgs(['--assert-min'])).toEqual({
        skipBuild: false,
        assertMin: DEFAULT_MIN_SCORE,
        assertCategories: null,
        runs: 1,
      });

      expect(parseArgs(['--assert-min', '--skip-build'])).toEqual({
        skipBuild: true,
        assertMin: DEFAULT_MIN_SCORE,
        assertCategories: null,
        runs: 1,
      });

      expect(parseArgs(['--skip-build', '--assert-min=95', '--runs=3'])).toEqual({
        skipBuild: true,
        assertMin: 95,
        assertCategories: null,
        runs: 3,
      });

      expect(
        parseArgs([
          '--skip-build',
          '--assert-min=95',
          '--assert-categories=libraryPerformance,accessibility,bestPractices,pwa',
          '--runs=3',
        ]),
      ).toEqual({
        skipBuild: true,
        assertMin: 95,
        assertCategories: ['libraryPerformance', 'accessibility', 'bestPractices', 'pwa'],
        runs: 3,
      });

      expect(
        parseArgs([
          '--assert-min',
          '90',
          '--assert-categories',
          'accessibility, pwa, accessibility',
          '--runs',
          '5',
        ]),
      ).toEqual({
        skipBuild: false,
        assertMin: 90,
        assertCategories: ['accessibility', 'pwa'],
        runs: 5,
      });
    });

    it('rejects invalid or unknown arguments', () => {
      expect(() => parseArgs(['--unknown'])).toThrow(/Unknown argument/);
      expect(() => parseArgs(['--assert-min='])).toThrow(/--assert-min/);
      expect(() => parseArgs(['--assert-min=abc'])).toThrow(/--assert-min/);
      expect(() => parseArgs(['--assert-min=-1'])).toThrow(/between 0 and 100/);
      expect(() => parseArgs(['--assert-min=101'])).toThrow(/between 0 and 100/);
      expect(() => parseArgs(['--assert-categories'])).toThrow(/--assert-categories/);
      expect(() => parseArgs(['--assert-categories='])).toThrow(/--assert-categories/);
      expect(() => parseArgs(['--assert-categories=accessibility,'])).toThrow(/empty entry/);
      expect(() => parseArgs(['--assert-categories=unknownCat'])).toThrow(/Unknown --assert-categories/);
      expect(() => parseArgs(['--runs'])).toThrow(/--runs/);
      expect(() => parseArgs(['--runs=0'])).toThrow(/positive integer/);
      expect(() => parseArgs(['--runs=2.5'])).toThrow(/positive integer/);
      expect(() => parseArgs(['--runs=abc'])).toThrow(/--runs/);
    });
  });

  describe('evaluateThresholds and buildLighthouseScoreMap', () => {
    it('passes and emits 1 for all five metrics when all required scores are >= 95', () => {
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
        'lighthouse.libraryPerformance.min95': { value: 1, better: 'higher' },
        'lighthouse.accessibility.min95': { value: 1, better: 'higher' },
        'lighthouse.bestPractices.min95': { value: 1, better: 'higher' },
        'lighthouse.pwa.min95': { value: 1, better: 'higher' },
      });
    });

    it('fails at 94 on any required step and emits 0 for affected categories only', () => {
      const openBookPerfFail = makeSummary({ openBookPerf: 94 });
      expect(evaluateThresholds(openBookPerfFail, 95).passed).toBe(false);
      expect(buildLighthouseScoreMap(openBookPerfFail, 95)).toEqual({
        'lighthouse.performance.min95': { value: 0, better: 'higher' },
        'lighthouse.libraryPerformance.min95': { value: 1, better: 'higher' },
        'lighthouse.accessibility.min95': { value: 1, better: 'higher' },
        'lighthouse.bestPractices.min95': { value: 1, better: 'higher' },
        'lighthouse.pwa.min95': { value: 1, better: 'higher' },
      });

      const libraryPerfFail = makeSummary({ libraryPerf: 94 });
      expect(evaluateThresholds(libraryPerfFail, 95).passed).toBe(false);
      expect(buildLighthouseScoreMap(libraryPerfFail, 95)).toEqual({
        'lighthouse.performance.min95': { value: 0, better: 'higher' },
        'lighthouse.libraryPerformance.min95': { value: 0, better: 'higher' },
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

    it('supports asserting a subset of categories while still reporting all category statuses', () => {
      const openBookPerfFail = makeSummary({ libraryPerf: 100, openBookPerf: 81 });
      const selective = evaluateThresholds(openBookPerfFail, 95, [
        'libraryPerformance',
        'accessibility',
        'bestPractices',
        'pwa',
      ]);
      expect(selective.passed).toBe(true);
      expect(selective.failures).toEqual([]);
      expect(selective.categories.performance.passed).toBe(false);
      expect(selective.categories.libraryPerformance.passed).toBe(true);

      const libraryPerfFail = makeSummary({ libraryPerf: 94, openBookPerf: 81 });
      const selectiveFail = evaluateThresholds(libraryPerfFail, 95, [
        'libraryPerformance',
        'accessibility',
        'bestPractices',
        'pwa',
      ]);
      expect(selectiveFail.passed).toBe(false);
      expect(selectiveFail.failures).toEqual(['Library screen performance: 94 < 95']);

      // Even on a lucky run where open-book Performance >= 95, omitting 'performance' from
      // assertCategories keeps lighthouse.performance.min95 deterministically at 0 so
      // scores:check cannot flake with "1 improved over baseline 0".
      const luckyOpenBookPerf = makeSummary({ libraryPerf: 100, openBookPerf: 98 });
      expect(
        buildLighthouseScoreMap(luckyOpenBookPerf, 95, [
          'libraryPerformance',
          'accessibility',
          'bestPractices',
          'pwa',
        ]),
      ).toEqual({
        'lighthouse.performance.min95': { value: 0, better: 'higher' },
        'lighthouse.libraryPerformance.min95': { value: 1, better: 'higher' },
        'lighthouse.accessibility.min95': { value: 1, better: 'higher' },
        'lighthouse.bestPractices.min95': { value: 1, better: 'higher' },
        'lighthouse.pwa.min95': { value: 1, better: 'higher' },
      });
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
        'lighthouse.libraryPerformance.min95': { value: 0, better: 'higher' },
        'lighthouse.accessibility.min95': { value: 0, better: 'higher' },
        'lighthouse.bestPractices.min95': { value: 0, better: 'higher' },
        'lighthouse.pwa.min95': { value: 0, better: 'higher' },
      });
    });
  });

  describe('multi-run aggregation', () => {
    it('computes medianScore for odd/even counts and returns null on missing/null/NaN entries', () => {
      expect(medianScore([96])).toBe(96);
      expect(medianScore([91, 97, 93])).toBe(93);
      expect(medianScore([99, 80, 95, 85, 90])).toBe(90);
      expect(medianScore([90, 96])).toBe(93);
      expect(medianScore([94, 95])).toBe(94.5);
      expect(medianScore([100, 82, 86, 94])).toBe(90);
      expect(medianScore([91, null, 98])).toBeNull();
      expect(medianScore([91, undefined, 98])).toBeNull();
      expect(medianScore([91, Number.NaN, 98])).toBeNull();
      expect(medianScore([])).toBeNull();

      expect(worstScore([100, 94, 100])).toBe(94);
      expect(worstScore([100, null, 100])).toBeNull();
      expect(worstScore([])).toBeNull();
    });

    it('aggregates multiple runs using median Performance and minimum deterministic scores', () => {
      const run1 = makeSummary({ openBookPerf: 91, readingA11y: 100, pwa: 100 });
      run1.timestamp = '2026-01-01T00:00:01.000Z';
      const run2 = makeSummary({ openBookPerf: 97, readingA11y: 100, pwa: 100 });
      run2.timestamp = '2026-01-01T00:00:02.000Z';
      const run3 = makeSummary({ openBookPerf: 93, readingA11y: 94, pwa: 100 });
      run3.timestamp = '2026-01-01T00:00:03.000Z';

      const aggregated = aggregateRunSummaries([run1, run2, run3]);
      expect(aggregated.runs).toBe(3);
      expect(aggregated.openBook.scores.performance).toBe(93);
      expect(aggregated.reading.scores.accessibility).toBe(94);
      expect(aggregated.pwa.score).toBe(100);
      expect(aggregated.timestamp).toBe('2026-01-01T00:00:03.000Z');
      expect(aggregated.runScores).toHaveLength(3);

      const evaluation = evaluateThresholds(aggregated, 95);
      expect(evaluation.categories.performance.passed).toBe(false);
      expect(evaluation.categories.libraryPerformance.passed).toBe(true);
      expect(evaluation.categories.accessibility.passed).toBe(false);
    });

    it('selects the representative run closest to the median open-book Performance for even run counts', () => {
      const run1 = makeSummary({ openBookPerf: 70 });
      run1.timestamp = '2026-01-01T00:00:01.000Z';
      const run2 = makeSummary({ openBookPerf: 96 });
      run2.timestamp = '2026-01-01T00:00:02.000Z';
      const run3 = makeSummary({ openBookPerf: 84 });
      run3.timestamp = '2026-01-01T00:00:03.000Z';
      const run4 = makeSummary({ openBookPerf: 88 });
      run4.timestamp = '2026-01-01T00:00:04.000Z';

      // Sorted: [70, 84, 88, 96] -> median 86; run3 (84) and run4 (88) tie at distance 2, first closest wins.
      const aggregated = aggregateRunSummaries([run1, run2, run3, run4]);
      expect(aggregated.openBook.scores.performance).toBe(86);
      expect(aggregated.timestamp).toBe('2026-01-01T00:00:03.000Z');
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

      // Selective category assertions pass when unasserted performance is below 95,
      // and keep unasserted lighthouse.performance.min95 deterministically at 0 even
      // on a lucky >= 95 run while still reporting the true median in the Markdown report.
      const selective = await runLighthouse({
        assertMin: 95,
        assertCategories: ['libraryPerformance', 'accessibility', 'bestPractices', 'pwa'],
        scoreFile,
        jsonReportPath,
        mdReportPath,
        auditRunner: async () => ({ summary: makeSummary({ libraryPerf: 100, openBookPerf: 81 }) }),
      });
      expect(selective.evaluation?.passed).toBe(true);
      expect(selective.scoreMap['lighthouse.performance.min95'].value).toBe(0);
      expect(selective.scoreMap['lighthouse.libraryPerformance.min95'].value).toBe(1);

      const selectiveLucky = await runLighthouse({
        assertMin: 95,
        assertCategories: ['libraryPerformance', 'accessibility', 'bestPractices', 'pwa'],
        scoreFile,
        jsonReportPath,
        mdReportPath,
        auditRunner: async () => ({ summary: makeSummary({ libraryPerf: 100, openBookPerf: 97 }) }),
      });
      expect(selectiveLucky.evaluation?.passed).toBe(true);
      expect(selectiveLucky.scoreMap['lighthouse.performance.min95'].value).toBe(0);
      expect(selectiveLucky.scoreMap['lighthouse.libraryPerformance.min95'].value).toBe(1);
      expect(selectiveLucky.summary.openBook.scores.performance).toBe(97);
      const writtenLucky = JSON.parse(readFileSync(scoreFile, 'utf8')) as Record<
        string,
        { value: number; better: string }
      >;
      expect(writtenLucky['lighthouse.performance.min95']?.value).toBe(0);
      expect(readFileSync(mdReportPath, 'utf8')).toContain(
        '| Open book to reading screen (timespan) | 97 |',
      );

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
      expect(diagnostic.scoreMap['lighthouse.libraryPerformance.min95'].value).toBe(1);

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

  describe('loopback offline guards and PWA manifest validation', () => {
    const allowedOrigin = 'http://127.0.0.1:4173';
    const pagesUrl = `${allowedOrigin}/katha/`;

    it('filters HTTP, local-protocol, WebSocket, and Node loopback URLs', () => {
      expect(HOST_RESOLVER_RULES_ARG).toBe(
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE [::1]',
      );

      expect(isAllowedRequestUrl(`${pagesUrl}index.html`, pagesUrl)).toBe(true);
      expect(isAllowedRequestUrl('about:blank', allowedOrigin)).toBe(true);
      expect(isAllowedRequestUrl('blob:http://127.0.0.1:4173/chapter-1', allowedOrigin)).toBe(true);
      expect(isAllowedRequestUrl('data:image/png;base64,AAAA', allowedOrigin)).toBe(true);
      expect(isAllowedRequestUrl('https://example.com/tracker.js', allowedOrigin)).toBe(false);
      expect(isAllowedRequestUrl('http://127.0.0.1:9999/other', allowedOrigin)).toBe(false);
      expect(isAllowedRequestUrl('not-a-url', allowedOrigin)).toBe(false);

      expect(isAllowedWebSocketUrl('ws://127.0.0.1:4173/hmr', pagesUrl)).toBe(true);
      expect(isAllowedWebSocketUrl('wss://127.0.0.1:4173/hmr', pagesUrl)).toBe(false);
      expect(isAllowedWebSocketUrl('ws://example.com/socket', pagesUrl)).toBe(false);
      expect(isAllowedWebSocketUrl('wss://example.com/socket', pagesUrl)).toBe(false);
      expect(isAllowedWebSocketUrl('not-a-url', pagesUrl)).toBe(false);

      expect(assertLoopbackUrl(`${pagesUrl}manifest.webmanifest`, pagesUrl)).toBe(
        `${pagesUrl}manifest.webmanifest`,
      );
      expect(() => assertLoopbackUrl('https://example.com/manifest.webmanifest', pagesUrl)).toThrow(
        /Blocked non-loopback URL/,
      );
      expect(() => assertLoopbackUrl('http://127.0.0.1:9999/manifest.webmanifest', pagesUrl)).toThrow(
        /Blocked non-loopback URL/,
      );
      expect(() => assertLoopbackUrl('data:application/json,{}', pagesUrl)).toThrow(
        /Blocked non-loopback URL/,
      );
      expect(() => assertLoopbackUrl('not-a-url', pagesUrl)).toThrow(/Blocked non-loopback URL/);
    });

    it('blocks non-loopback HTTP requests via CDP Fetch and records external WebSockets', async () => {
      const listeners = new Map<string, (payload: Record<string, unknown>) => void>();
      const sent: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];
      let detached = false;

      const cdp: PuppeteerCdpSessionLike = {
        on(event, handler) {
          listeners.set(event, handler);
        },
        async send(method, params) {
          sent.push({ method, params });
          return {};
        },
        async detach() {
          detached = true;
        },
      };

      const guard = await installPuppeteerOfflineGuard(
        { createCDPSession: async () => cdp },
        pagesUrl,
      );

      expect(sent).toContainEqual({ method: 'Network.enable', params: undefined });
      expect(sent).toContainEqual({
        method: 'Fetch.enable',
        params: { patterns: [{ urlPattern: '*', requestStage: 'Request' }] },
      });

      const onPaused = listeners.get('Fetch.requestPaused');
      const onWs = listeners.get('Network.webSocketCreated');
      expect(onPaused).toBeTypeOf('function');
      expect(onWs).toBeTypeOf('function');

      onPaused?.({ requestId: 'req-1', request: { url: `${pagesUrl}app.js` } });
      onPaused?.({ requestId: 'req-2', request: { url: 'blob:http://127.0.0.1:4173/doc' } });
      onPaused?.({ requestId: 'req-3', request: { url: 'https://cdn.example.com/script.js' } });
      onWs?.({ url: 'ws://127.0.0.1:4173/local' });
      onWs?.({ url: 'wss://telemetry.example.com/ws' });

      expect(sent).toContainEqual({
        method: 'Fetch.continueRequest',
        params: { requestId: 'req-1' },
      });
      expect(sent).toContainEqual({
        method: 'Fetch.continueRequest',
        params: { requestId: 'req-2' },
      });
      expect(sent).toContainEqual({
        method: 'Fetch.failRequest',
        params: { requestId: 'req-3', errorReason: 'BlockedByClient' },
      });

      expect(guard.blockedUrls).toEqual([
        'https://cdn.example.com/script.js',
        'wss://telemetry.example.com/ws',
      ]);
      expect(() => guard.assertNoBlockedRequests()).toThrow(
        /https:\/\/cdn\.example\.com\/script\.js.*wss:\/\/telemetry\.example\.com\/ws/,
      );

      await guard.dispose();
      expect(sent).toContainEqual({ method: 'Fetch.disable', params: undefined });
      expect(detached).toBe(true);
    });

    function createMockPwaPage(overrides: {
      manifestHref?: string;
      appleTouchIcon?: string;
      getAppManifest?: () => Promise<Record<string, unknown>>;
    } = {}) {
      let detached = false;
      const cdp: PuppeteerCdpSessionLike = {
        on() {
          return this;
        },
        async send(method) {
          if (method === 'Page.getAppManifest') {
            if (overrides.getAppManifest) {
              return overrides.getAppManifest();
            }
            return { errors: [] };
          }
          return {};
        },
        async detach() {
          detached = true;
        },
      };

      let evaluateCount = 0;
      const page: PuppeteerPageLike = {
        async createCDPSession() {
          return cdp;
        },
        async evaluate() {
          evaluateCount += 1;
          if (evaluateCount === 1) {
            return {
              supported: true,
              scope: pagesUrl,
              scriptURL: `${pagesUrl}sw.js`,
              state: 'activated',
              controlled: true,
            } as never;
          }
          if (evaluateCount === 2) {
            return {
              viewport: 'width=device-width, initial-scale=1',
              themeColor: '#ffffff',
              manifestHref: overrides.manifestHref ?? 'manifest.webmanifest',
              appleTouchIcon: overrides.appleTouchIcon ?? 'icons/apple-touch-icon.png',
            } as never;
          }
          return {
            cacheNames: ['katha-v1'],
            totalEntries: 2,
            outsideBase: 0,
            missingCacheControl: 0,
            hashedAssetsCount: 1,
            hashedImmutableCount: 1,
          } as never;
        },
        async goto() {
          return undefined;
        },
        async $eval() {
          return 'Katha' as never;
        },
      };

      return { page, isDetached: () => detached };
    }

    function createManifestResponse(icons = [
      { src: 'icons/icon-192.png', sizes: '192x192', purpose: 'any' },
      { src: 'icons/icon-512.png', sizes: '512x512', purpose: 'any maskable' },
    ]) {
      return new Response(
        JSON.stringify({
          name: 'Katha',
          short_name: 'Katha',
          display: 'standalone',
          start_url: '/katha/',
          scope: '/katha/',
          background_color: '#ffffff',
          theme_color: '#ffffff',
          icons,
        }),
        { status: 200, headers: { 'content-type': 'application/manifest+json' } },
      );
    }

    it('rejects non-loopback manifest, icon, and apple-touch-icon URLs before calling fetch', async () => {
      const manifestFetch = vi.fn<typeof fetch>();
      const manifestMock = createMockPwaPage({
        manifestHref: 'https://example.com/manifest.webmanifest',
      });
      await expect(
        runPwaAudit(manifestMock.page, pagesUrl, { fetchImpl: manifestFetch }),
      ).rejects.toThrow(/Blocked non-loopback URL.*https:\/\/example\.com\/manifest\.webmanifest/);
      expect(manifestFetch).not.toHaveBeenCalled();
      expect(manifestMock.isDetached()).toBe(true);

      const iconFetch = vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url.endsWith('manifest.webmanifest')) {
          return createManifestResponse([
            { src: 'https://cdn.example.com/icon-192.png', sizes: '192x192', purpose: 'any' },
          ]);
        }
        return new Response('ok', { status: 200 });
      });
      const iconMock = createMockPwaPage();
      await expect(runPwaAudit(iconMock.page, pagesUrl, { fetchImpl: iconFetch })).rejects.toThrow(
        /Blocked non-loopback URL.*https:\/\/cdn\.example\.com\/icon-192\.png/,
      );
      expect(iconFetch).toHaveBeenCalledTimes(1);
      expect(iconMock.isDetached()).toBe(true);

      const appleFetch = vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url.endsWith('manifest.webmanifest')) {
          return createManifestResponse();
        }
        return new Response('ok', { status: 200 });
      });
      const appleMock = createMockPwaPage({
        appleTouchIcon: 'https://cdn.example.com/apple-touch-icon.png',
      });
      await expect(
        runPwaAudit(appleMock.page, pagesUrl, { fetchImpl: appleFetch }),
      ).rejects.toThrow(
        /Blocked non-loopback URL.*https:\/\/cdn\.example\.com\/apple-touch-icon\.png/,
      );
      expect(appleFetch).toHaveBeenCalledTimes(3);
      expect(appleMock.isDetached()).toBe(true);
    });

    it('fails installable-manifest and surfaces the error when Page.getAppManifest rejects', async () => {
      const fetchImpl = vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url.endsWith('manifest.webmanifest')) {
          return createManifestResponse();
        }
        return new Response('ok', { status: 200 });
      });

      const failingMock = createMockPwaPage({
        getAppManifest: async () => {
          throw new Error('Protocol error (Page.getAppManifest): manifest parse failed');
        },
      });

      const result = await runPwaAudit(failingMock.page, pagesUrl, { fetchImpl });
      const manifestCheck = result.checks.find((check) => check.id === 'installable-manifest');
      expect(manifestCheck).toBeDefined();
      expect(manifestCheck?.passed).toBe(false);
      expect(manifestCheck?.score).toBe(0);
      expect(manifestCheck?.detail).toContain('cdpErrors=1');
      expect(manifestCheck?.detail).toContain(
        'Page.getAppManifest failed: Protocol error (Page.getAppManifest): manifest parse failed',
      );
      expect(result.score).toBeLessThan(100);
      expect(failingMock.isDetached()).toBe(true);

      const passingMock = createMockPwaPage();
      const passingResult = await runPwaAudit(passingMock.page, pagesUrl, { fetchImpl });
      const passingCheck = passingResult.checks.find((check) => check.id === 'installable-manifest');
      expect(passingCheck?.passed).toBe(true);
      expect(passingResult.score).toBe(100);
    });
  });
});
