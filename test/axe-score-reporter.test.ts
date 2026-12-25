import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { FullResult, TestCase, TestResult } from '@playwright/test/reporter';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AxeScoreReporter, { AXE_VIOLATIONS_ATTACHMENT } from '../e2e/axe-score-reporter';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'katha-axe-reporter-test-'));
  tempDirs.push(dir);
  return dir;
}

function makeTestCase(overrides: { title?: string; expectedStatus?: TestCase['expectedStatus'] } = {}): TestCase {
  return {
    title: overrides.title ?? 'sample accessibility test',
    expectedStatus: overrides.expectedStatus ?? 'passed',
  } as unknown as TestCase;
}

function makeAttachment(payload: unknown): TestResult['attachments'][number] {
  return {
    name: AXE_VIOLATIONS_ATTACHMENT,
    contentType: 'application/json',
    body: Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload)),
  };
}

function makeTestResult(
  overrides: {
    status?: TestResult['status'];
    attachments?: TestResult['attachments'];
  } = {},
): TestResult {
  return {
    status: overrides.status ?? 'passed',
    attachments: overrides.attachments ?? [],
  } as unknown as TestResult;
}

function makeFullResult(status: FullResult['status'] = 'passed'): FullResult {
  return { status } as unknown as FullResult;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('AxeScoreReporter', () => {
  it('writes .scores/axe.json with summed violations on a valid passing run', () => {
    const dir = createTempDir();
    const outputPath = join(dir, '.scores', 'axe.json');
    const attachmentFile = join(dir, 'attachment.json');
    writeFileSync(attachmentFile, JSON.stringify({ mode: 'from-path', violations: 2 }));

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const reporter = new AxeScoreReporter({ outputPath, minScans: 3 });

    reporter.onBegin();
    reporter.onTestEnd(
      makeTestCase({ title: 'scan 1' }),
      makeTestResult({
        attachments: [
          makeAttachment({ mode: 'desktop light', violations: 0 }),
          { name: 'unrelated-attachment', contentType: 'text/plain', body: Buffer.from('ignored') },
        ],
      }),
    );
    reporter.onTestEnd(
      makeTestCase({ title: 'scan 2' }),
      makeTestResult({
        attachments: [
          makeAttachment({ mode: 'desktop dark', violations: 1 }),
          { name: AXE_VIOLATIONS_ATTACHMENT, contentType: 'application/json', path: attachmentFile },
        ],
      }),
    );
    reporter.onEnd(makeFullResult('passed'));

    expect(errorSpy).not.toHaveBeenCalled();
    expect(existsSync(outputPath)).toBe(true);
    expect(JSON.parse(readFileSync(outputPath, 'utf8'))).toEqual({
      'axe.violations': {
        value: 3,
        better: 'lower',
      },
      'axe.scans': {
        value: 3,
        better: 'higher',
      },
    });
  });

  it.each(['failed', 'timedout', 'interrupted'] as const)(
    'withholds .scores/axe.json when FullResult.status is "%s"',
    (fullStatus) => {
      const dir = createTempDir();
      const outputPath = join(dir, '.scores', 'axe.json');
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const reporter = new AxeScoreReporter({ outputPath, minScans: 1 });

      reporter.onBegin();
      reporter.onTestEnd(makeTestCase(), makeTestResult({ attachments: [makeAttachment({ violations: 0 })] }));
      reporter.onEnd(makeFullResult(fullStatus));

      expect(existsSync(outputPath)).toBe(false);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(`status "${fullStatus}"`));
    },
  );

  it.each(['skipped', 'failed', 'timedOut', 'interrupted'] as const)(
    'withholds .scores/axe.json when any test has TestResult.status "%s"',
    (testStatus) => {
      const dir = createTempDir();
      const outputPath = join(dir, '.scores', 'axe.json');
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const reporter = new AxeScoreReporter({ outputPath, minScans: 1 });

      reporter.onBegin();
      reporter.onTestEnd(
        makeTestCase({ title: 'passing scan' }),
        makeTestResult({ attachments: [makeAttachment({ violations: 0 })] }),
      );
      reporter.onTestEnd(
        makeTestCase({
          title: 'problematic test',
          expectedStatus: testStatus === 'skipped' ? 'skipped' : 'passed',
        }),
        makeTestResult({ status: testStatus }),
      );
      reporter.onEnd(makeFullResult('passed'));

      expect(existsSync(outputPath)).toBe(false);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(`ended with status "${testStatus}"`));
    },
  );

  it('allows expected-fail non-axe tests (test.fail) but rejects expected-fail tests with axe attachments', () => {
    const dir = createTempDir();
    const outputPath = join(dir, '.scores', 'axe.json');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // Non-axe expected-fail test (like e2e/network-guard.spec.ts) should not invalidate the run
    const reporter = new AxeScoreReporter({ outputPath, minScans: 1 });
    reporter.onBegin();
    reporter.onTestEnd(
      makeTestCase({ title: 'passing scan' }),
      makeTestResult({ attachments: [makeAttachment({ violations: 0 })] }),
    );
    reporter.onTestEnd(
      makeTestCase({ title: 'expected-fail network test', expectedStatus: 'failed' }),
      makeTestResult({ status: 'failed' }),
    );
    reporter.onEnd(makeFullResult('passed'));

    expect(existsSync(outputPath)).toBe(true);
    expect(errorSpy).not.toHaveBeenCalled();

    // Expected-fail test carrying an axe attachment must invalidate the run
    const reporterWithAxeFail = new AxeScoreReporter({ outputPath, minScans: 1 });
    reporterWithAxeFail.onBegin();
    reporterWithAxeFail.onTestEnd(
      makeTestCase({ title: 'expected-fail axe test', expectedStatus: 'failed' }),
      makeTestResult({ status: 'failed', attachments: [makeAttachment({ violations: 0 })] }),
    );
    reporterWithAxeFail.onEnd(makeFullResult('passed'));

    expect(existsSync(outputPath)).toBe(false);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('ended with status "failed"'));
  });

  it('withholds .scores/axe.json when an attachment contains malformed JSON', () => {
    const dir = createTempDir();
    const outputPath = join(dir, '.scores', 'axe.json');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const reporter = new AxeScoreReporter({ outputPath, minScans: 1 });

    reporter.onBegin();
    reporter.onTestEnd(
      makeTestCase({ title: 'passing scan' }),
      makeTestResult({ attachments: [makeAttachment({ violations: 0 })] }),
    );
    reporter.onTestEnd(
      makeTestCase({ title: 'corrupt scan' }),
      makeTestResult({ attachments: [makeAttachment('{not-valid-json')] }),
    );
    reporter.onEnd(makeFullResult('passed'));

    expect(existsSync(outputPath)).toBe(false);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('invalid JSON'));
  });

  it.each([
    ['missing violations field', {}],
    ['null violations', { violations: null }],
    ['string violations', { violations: '0' }],
    ['negative violations', { violations: -1 }],
    ['fractional violations', { violations: 1.5 }],
    ['boolean violations', { violations: false }],
    ['array root payload', []],
    ['null root payload', null],
    ['primitive root payload', 0],
  ])('withholds .scores/axe.json on invalid payload (%s)', (_label, payload) => {
    const dir = createTempDir();
    const outputPath = join(dir, '.scores', 'axe.json');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const reporter = new AxeScoreReporter({ outputPath, minScans: 1 });

    reporter.onBegin();
    reporter.onTestEnd(
      makeTestCase({ title: 'passing scan' }),
      makeTestResult({ attachments: [makeAttachment({ violations: 0 })] }),
    );
    reporter.onTestEnd(
      makeTestCase({ title: 'bad payload scan' }),
      makeTestResult({ attachments: [makeAttachment(payload)] }),
    );
    reporter.onEnd(makeFullResult('passed'));

    expect(existsSync(outputPath)).toBe(false);
    expect(errorSpy).toHaveBeenCalled();
  });

  it('withholds .scores/axe.json when attachment has neither body nor path or path is unreadable', () => {
    const dir = createTempDir();
    const outputPath = join(dir, '.scores', 'axe.json');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const reporterMissing = new AxeScoreReporter({ outputPath, minScans: 1 });
    reporterMissing.onBegin();
    reporterMissing.onTestEnd(
      makeTestCase({ title: 'passing scan' }),
      makeTestResult({ attachments: [makeAttachment({ violations: 0 })] }),
    );
    reporterMissing.onTestEnd(
      makeTestCase({ title: 'empty attachment' }),
      makeTestResult({
        attachments: [{ name: AXE_VIOLATIONS_ATTACHMENT, contentType: 'application/json' }],
      }),
    );
    reporterMissing.onEnd(makeFullResult('passed'));

    expect(existsSync(outputPath)).toBe(false);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('no body or path'));

    errorSpy.mockClear();

    const reporterBadPath = new AxeScoreReporter({ outputPath, minScans: 1 });
    reporterBadPath.onBegin();
    reporterBadPath.onTestEnd(
      makeTestCase({ title: 'passing scan' }),
      makeTestResult({ attachments: [makeAttachment({ violations: 0 })] }),
    );
    reporterBadPath.onTestEnd(
      makeTestCase({ title: 'missing file attachment' }),
      makeTestResult({
        attachments: [
          {
            name: AXE_VIOLATIONS_ATTACHMENT,
            contentType: 'application/json',
            path: join(dir, 'does-not-exist.json'),
          },
        ],
      }),
    );
    reporterBadPath.onEnd(makeFullResult('passed'));

    expect(existsSync(outputPath)).toBe(false);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('failed to read'));
  });

  it('withholds .scores/axe.json when recordedCount is below minScans', () => {
    const dir = createTempDir();
    const outputPath = join(dir, '.scores', 'axe.json');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // Default minScans is 1
    const defaultReporter = new AxeScoreReporter({ outputPath });
    defaultReporter.onBegin();
    defaultReporter.onEnd(makeFullResult('passed'));
    expect(existsSync(outputPath)).toBe(false);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('below required minimum of 1'));

    errorSpy.mockClear();

    // Custom minScans (e.g. filtered run with 7 of 17 scans)
    const thresholdReporter = new AxeScoreReporter({ outputPath, minScans: 17 });
    thresholdReporter.onBegin();
    for (let i = 0; i < 7; i += 1) {
      thresholdReporter.onTestEnd(
        makeTestCase({ title: `scan ${i + 1}` }),
        makeTestResult({ attachments: [makeAttachment({ violations: 0 })] }),
      );
    }
    thresholdReporter.onEnd(makeFullResult('passed'));

    expect(existsSync(outputPath)).toBe(false);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('recorded 7 axe scan(s), below required minimum of 17'));
  });

  it('removes stale .scores/axe.json on onBegin and leaves it absent when run is invalid', () => {
    const dir = createTempDir();
    const outputPath = join(dir, '.scores', 'axe.json');
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(
      outputPath,
      JSON.stringify({ 'axe.violations': { value: 0, better: 'lower' } }, null, 2) + '\n',
    );
    expect(existsSync(outputPath)).toBe(true);

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const reporter = new AxeScoreReporter({ outputPath, minScans: 1 });
    reporter.onBegin();
    expect(existsSync(outputPath)).toBe(false);

    reporter.onEnd(makeFullResult('failed'));
    expect(existsSync(outputPath)).toBe(false);
    expect(errorSpy).toHaveBeenCalled();
  });

  it('accepts valid incomplete and unexpectedIncomplete payloads', () => {
    const dir = createTempDir();
    const outputPath = join(dir, '.scores', 'axe.json');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const reporter = new AxeScoreReporter({ outputPath, minScans: 2 });

    reporter.onBegin();
    reporter.onTestEnd(
      makeTestCase({ title: 'clean scan with zero incomplete' }),
      makeTestResult({
        attachments: [
          makeAttachment({
            mode: 'desktop light',
            violations: 0,
            incomplete: { nodes: 0, ruleIds: [] },
            unexpectedIncomplete: { nodes: 0, ruleIds: [] },
          }),
        ],
      }),
    );
    reporter.onTestEnd(
      makeTestCase({ title: 'scan with allowlisted incomplete rule' }),
      makeTestResult({
        attachments: [
          makeAttachment({
            mode: 'desktop dark',
            violations: 0,
            incomplete: { nodes: 2, ruleIds: ['color-contrast'] },
            unexpectedIncomplete: { nodes: 0, ruleIds: [] },
          }),
        ],
      }),
    );
    reporter.onEnd(makeFullResult('passed'));

    expect(errorSpy).not.toHaveBeenCalled();
    expect(existsSync(outputPath)).toBe(true);
    expect(JSON.parse(readFileSync(outputPath, 'utf8'))).toEqual({
      'axe.violations': {
        value: 0,
        better: 'lower',
      },
      'axe.scans': {
        value: 2,
        better: 'higher',
      },
    });
  });

  it('withholds .scores/axe.json when unexpectedIncomplete has a positive node count', () => {
    const dir = createTempDir();
    const outputPath = join(dir, '.scores', 'axe.json');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const reporter = new AxeScoreReporter({ outputPath, minScans: 1 });

    reporter.onBegin();
    reporter.onTestEnd(
      makeTestCase({ title: 'inconclusive contrast scan' }),
      makeTestResult({
        attachments: [
          makeAttachment({
            mode: 'desktop light',
            violations: 0,
            incomplete: { nodes: 2, ruleIds: ['color-contrast'] },
            unexpectedIncomplete: { nodes: 2, ruleIds: ['color-contrast'] },
          }),
        ],
      }),
    );
    reporter.onEnd(makeFullResult('passed'));

    expect(existsSync(outputPath)).toBe(false);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('2 unexpected incomplete node(s): color-contrast'));
  });

  it.each([
    ['null incomplete', { violations: 0, incomplete: null }],
    ['array incomplete', { violations: 0, incomplete: [] }],
    ['primitive incomplete', { violations: 0, incomplete: 0 }],
    ['missing incomplete.nodes', { violations: 0, incomplete: { ruleIds: [] } }],
    ['negative incomplete.nodes', { violations: 0, incomplete: { nodes: -1, ruleIds: [] } }],
    ['fractional incomplete.nodes', { violations: 0, incomplete: { nodes: 1.5, ruleIds: ['color-contrast'] } }],
    ['non-array incomplete.ruleIds', { violations: 0, incomplete: { nodes: 0, ruleIds: 'color-contrast' } }],
    ['empty string in incomplete.ruleIds', { violations: 0, incomplete: { nodes: 1, ruleIds: [''] } }],
    ['non-string in incomplete.ruleIds', { violations: 0, incomplete: { nodes: 1, ruleIds: [42] } }],
    ['zero nodes with non-empty ruleIds', { violations: 0, incomplete: { nodes: 0, ruleIds: ['color-contrast'] } }],
    ['positive nodes with empty ruleIds', { violations: 0, incomplete: { nodes: 1, ruleIds: [] } }],
    ['fewer nodes than ruleIds', { violations: 0, incomplete: { nodes: 1, ruleIds: ['a', 'b'] } }],
    ['positive incomplete without unexpectedIncomplete', { violations: 0, incomplete: { nodes: 1, ruleIds: ['color-contrast'] } }],
    ['null unexpectedIncomplete', { violations: 0, unexpectedIncomplete: null }],
    ['invalid unexpectedIncomplete.nodes', { violations: 0, unexpectedIncomplete: { nodes: '0', ruleIds: [] } }],
    ['invalid unexpectedIncomplete.ruleIds', { violations: 0, unexpectedIncomplete: { nodes: 0, ruleIds: null } }],
    [
      'unexpectedIncomplete.nodes exceeds incomplete.nodes',
      {
        violations: 0,
        incomplete: { nodes: 1, ruleIds: ['color-contrast'] },
        unexpectedIncomplete: { nodes: 2, ruleIds: ['color-contrast'] },
      },
    ],
  ])('withholds .scores/axe.json on malformed incomplete metadata (%s)', (_label, payload) => {
    const dir = createTempDir();
    const outputPath = join(dir, '.scores', 'axe.json');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const reporter = new AxeScoreReporter({ outputPath, minScans: 1 });

    reporter.onBegin();
    reporter.onTestEnd(
      makeTestCase({ title: 'passing scan' }),
      makeTestResult({ attachments: [makeAttachment({ violations: 0 })] }),
    );
    reporter.onTestEnd(
      makeTestCase({ title: 'malformed incomplete scan' }),
      makeTestResult({ attachments: [makeAttachment(payload)] }),
    );
    reporter.onEnd(makeFullResult('passed'));

    expect(existsSync(outputPath)).toBe(false);
    expect(errorSpy).toHaveBeenCalled();
  });

  it('rejects invalid minScans configuration', () => {
    expect(() => new AxeScoreReporter({ minScans: 0 })).toThrow(/positive integer/);
    expect(() => new AxeScoreReporter({ minScans: -3 })).toThrow(/positive integer/);
    expect(() => new AxeScoreReporter({ minScans: 1.5 })).toThrow(/positive integer/);
    expect(() => new AxeScoreReporter({ minScans: Number.NaN })).toThrow(/positive integer/);
  });
});
