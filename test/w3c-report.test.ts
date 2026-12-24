import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const REPORT_MODULE = join(REPO_ROOT, 'scripts', 'w3c-report.mjs');
const CHECKS_MODULE = join(REPO_ROOT, 'scripts', 'w3c-checks.mjs');

interface VendorReport {
  file?: string;
  name: string;
  variant: string;
  date: string;
  ref: string;
  passed: number;
  failed: number;
  evaluated: number;
  passRate: number;
  tests: Record<string, boolean>;
}

interface ReportModule {
  listNonTemplateTestIds: (testsDir: string) => string[] | null;
  parseVendorReport: (
    filePath: string,
    validTestIds?: Iterable<string> | null,
  ) => VendorReport;
  loadAllVendorReports: (
    reportsDir?: string,
    validTestIds?: Iterable<string> | null,
  ) => VendorReport[];
  buildScoresMarkdown: (params: {
    katha: { passRate: number; covered?: number };
    vendorReports: VendorReport[];
    totalTests: number;
    coveredCount: number;
    coveredTestIds?: string[];
    commitSha: string;
  }) => string;
  generateW3cReport: (opts?: Record<string, unknown>) => {
    outputPath: string;
    vendorCount: number;
    markdown: string;
  };
}

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'katha-w3c-report-test-'));
  tempDirs.push(dir);
  return dir;
}

function extractTableRows(markdown: string, headingPrefix: string): string[] {
  const lines = markdown.split('\n');
  const startIdx = lines.findIndex((line) => line.startsWith(headingPrefix));
  expect(startIdx, `Expected heading starting with "${headingPrefix}"`).toBeGreaterThanOrEqual(0);

  let i = startIdx + 1;
  while (i < lines.length && !lines[i]!.startsWith('|---')) {
    i += 1;
  }
  i += 1; // skip separator row

  const rows: string[] = [];
  while (i < lines.length && lines[i]!.startsWith('|')) {
    rows.push(lines[i]!);
    i += 1;
  }
  return rows;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('scripts/w3c-report.mjs', () => {
  it('lists non-template test IDs sorted and excludes xx-* directories and files', async () => {
    const dir = createTempDir();
    mkdirSync(join(dir, 'pkg-spine-order'));
    mkdirSync(join(dir, 'cnt-xhtml-support'));
    mkdirSync(join(dir, 'xx-epub-template'));
    mkdirSync(join(dir, 'xx-lay-pp-template'));
    writeFileSync(join(dir, 'README.md'), 'not a directory');

    const mod = (await import(REPORT_MODULE)) as ReportModule;
    expect(mod.listNonTemplateTestIds(dir)).toEqual(['cnt-xhtml-support', 'pkg-spine-order']);
    expect(mod.listNonTemplateTestIds(join(dir, 'does-not-exist'))).toBeNull();
  });

  it('filters unknown, deprecated, and xx-* keys when validTestIds is provided, and keeps legacy behavior when omitted', async () => {
    const dir = createTempDir();
    const reportPath = join(dir, 'vendor.json');
    writeFileSync(
      reportPath,
      JSON.stringify({
        name: 'Kobo',
        variant: 'Android',
        date: '2026-12-07',
        tests: {
          'cnt-xhtml-support': true,
          'pkg-spine-order': false,
          'ocf-font_obfuscation-bis': true,
          'xx-epub-template': true,
          'deprecated-unknown': false,
          'mol-media-overlay': null,
          'fxl-spread': 'n/a',
        },
      }),
    );

    const mod = (await import(REPORT_MODULE)) as ReportModule;
    const validIds = new Set(['cnt-xhtml-support', 'pkg-spine-order', 'mol-media-overlay', 'fxl-spread']);

    const filtered = mod.parseVendorReport(reportPath, validIds);
    expect(filtered.passed).toBe(1);
    expect(filtered.failed).toBe(1);
    expect(filtered.evaluated).toBe(2);
    expect(filtered.passRate).toBe(0.5);
    expect(filtered.tests).toEqual({
      'cnt-xhtml-support': true,
      'pkg-spine-order': false,
    });

    const unfiltered = mod.parseVendorReport(reportPath);
    expect(unfiltered.passed).toBe(3);
    expect(unfiltered.failed).toBe(2);
    expect(unfiltered.evaluated).toBe(5);
    expect(unfiltered.passRate).toBeCloseTo(0.6, 5);
    expect(unfiltered.tests).toEqual({
      'cnt-xhtml-support': true,
      'pkg-spine-order': false,
      'ocf-font_obfuscation-bis': true,
      'xx-epub-template': true,
      'deprecated-unknown': false,
    });
  });

  it('ranks Table 1 by overall passes descending, then evaluated descending, then reader name ascending', async () => {
    const mod = (await import(REPORT_MODULE)) as ReportModule;
    const md = mod.buildScoresMarkdown({
      katha: { passRate: 46 / 53, covered: 53 / 206 },
      totalTests: 206,
      coveredCount: 53,
      coveredTestIds: ['t1', 't2'],
      commitSha: 'a5cbe27869c1dcf5c93f28852d89f735a38e14c7',
      vendorReports: [
        {
          name: 'PUBLUS Reader',
          variant: 'Android',
          date: '2026-09-24',
          ref: '',
          passed: 18,
          failed: 2,
          evaluated: 20,
          passRate: 18 / 20,
          tests: { t1: true },
        },
        {
          name: 'Kobo',
          variant: 'Android',
          date: '2026-12-07',
          ref: '',
          passed: 140,
          failed: 34,
          evaluated: 174,
          passRate: 140 / 174,
          tests: { t1: true, t2: true },
        },
        {
          name: 'Apple Books',
          variant: 'iOS',
          date: '2026-12-08',
          ref: '',
          passed: 110,
          failed: 51,
          evaluated: 161,
          passRate: 110 / 161,
          tests: { t1: true, t2: false },
        },
        {
          name: 'Tie Zeta',
          variant: 'Web',
          date: '2026-01-01',
          ref: '',
          passed: 46,
          failed: 14,
          evaluated: 60,
          passRate: 46 / 60,
          tests: {},
        },
        {
          name: 'Tie Alpha',
          variant: 'Web',
          date: '2026-01-01',
          ref: '',
          passed: 46,
          failed: 7,
          evaluated: 53,
          passRate: 46 / 53,
          tests: {},
        },
      ],
    });

    expect(md).toContain(
      '| Reading System | Variant | Overall Pass Rate | Passed / 206 | Evaluated Pass Rate | Passed / Evaluated | Coverage (of 206) | Report Date |',
    );

    const rows = extractTableRows(md, '## Overall Conformance');
    const names = rows.map((row) => row.split('|')[1]!.trim());
    expect(names).toEqual([
      'Kobo',
      'Apple Books',
      'Tie Zeta', // 46 passed, 60 evaluated > 53 evaluated
      '**Katha**', // 46 passed, 53 evaluated; 'Katha' < 'Tie Alpha'
      'Tie Alpha', // 46 passed, 53 evaluated
      'PUBLUS Reader', // 18 passed (90% eval) ranks below Katha (46 passed)
    ]);

    expect(rows[0]).toContain('| 68.0% | 140 / 206 | 80.5% | 140 / 174 | 84.5% |');
    expect(rows[3]).toContain('| 22.3% | 46 / 206 | 86.8% | 46 / 53 | 25.7% |');
    expect(rows[5]).toContain('| 8.7% | 18 / 206 | 90.0% | 18 / 20 | 9.7% |');
  });

  it('computes Table 2 strictly on Katha coveredTestIds and sorts by subset passRate, evaluated, and reader name', async () => {
    const mod = (await import(REPORT_MODULE)) as ReportModule;
    const coveredTestIds = ['cnt-1', 'cnt-2', 'pkg-1', 'pkg-2'];

    const md = mod.buildScoresMarkdown({
      katha: { passRate: 0.75, covered: 4 / 10 },
      totalTests: 10,
      coveredCount: 4,
      coveredTestIds,
      commitSha: 'deadbeef',
      vendorReports: [
        {
          name: 'High Overall Low Subset',
          variant: 'Web',
          date: '2026-01-01',
          ref: '',
          passed: 7,
          failed: 3,
          evaluated: 10,
          passRate: 0.7,
          tests: {
            'cnt-1': true,
            'cnt-2': false,
            'pkg-1': false,
            'pkg-2': false,
            'fxl-1': true,
            'fxl-2': true,
            'fxl-3': true,
            'fxl-4': true,
            'fxl-5': true,
            'fxl-6': true,
          },
        },
        {
          name: 'Perfect Subset Small',
          variant: 'iOS',
          date: '2026-02-01',
          ref: '',
          passed: 2,
          failed: 0,
          evaluated: 2,
          passRate: 1,
          tests: {
            'cnt-1': true,
            'cnt-2': true,
          },
        },
        {
          name: 'Perfect Subset Full',
          variant: 'Android',
          date: '2026-03-01',
          ref: '',
          passed: 4,
          failed: 0,
          evaluated: 4,
          passRate: 1,
          tests: {
            'cnt-1': true,
            'cnt-2': true,
            'pkg-1': true,
            'pkg-2': true,
            'fxl-1': false,
          },
        },
      ],
    });

    const rows = extractTableRows(md, "## Head-to-Head on Katha's 4 Covered Tests");
    const names = rows.map((row) => row.split('|')[1]!.trim());
    expect(names).toEqual([
      'Perfect Subset Full', // 100.0%, 4 / 4
      'Perfect Subset Small', // 100.0%, 2 / 2
      '**Katha**', // 75.0%, 3 / 4
      'High Overall Low Subset', // 25.0%, 1 / 4
    ]);

    expect(rows[0]).toContain('| 100.0% | 4 / 4 | 100.0% |');
    expect(rows[1]).toContain('| 100.0% | 2 / 2 | 50.0% |');
    expect(rows[2]).toContain('| 75.0% | 3 / 4 | 100.0% |');
    expect(rows[3]).toContain('| 25.0% | 1 / 4 | 100.0% |');
    expect(md).not.toContain('Re-run `npm run scores:w3c`');
  });

  it('derives kathaPassed from score file katha.covered instead of live W3C_CHECKS.length and flags stale score files', async () => {
    const dir = createTempDir();
    const testsDir = join(dir, 'tests');
    const reportsDir = join(dir, 'reports');
    mkdirSync(testsDir, { recursive: true });
    mkdirSync(reportsDir, { recursive: true });

    for (let i = 1; i <= 100; i += 1) {
      mkdirSync(join(testsDir, `test-${String(i).padStart(3, '0')}`));
    }
    mkdirSync(join(testsDir, 'xx-template'));

    writeFileSync(
      join(reportsDir, 'reader.json'),
      JSON.stringify({
        name: 'Sample Reader',
        variant: 'Web',
        date: '2026-04-01',
        tests: {
          'test-001': true,
          'test-002': false,
          'xx-template': true,
          'unknown-extra': true,
        },
      }),
    );

    const mod = (await import(REPORT_MODULE)) as ReportModule;
    const checksMod = (await import(CHECKS_MODULE)) as { W3C_CHECKS: Array<{ id: string }> };

    // Score file recorded 40 covered tests (0.40 of 100) and 30/40 = 0.75 passRate,
    // while coveredTestIds has 45 tests (simulating W3C_CHECKS growing before scores:w3c runs).
    const coveredTestIds = Array.from({ length: 45 }, (_, idx) => `test-${String(idx + 1).padStart(3, '0')}`);
    const outPath = join(dir, 'docs', 'SCORES.md');
    const res = mod.generateW3cReport({
      cwd: dir,
      testsDir,
      reportsDir,
      outputPath: outPath,
      commitSha: '1234567890',
      coveredTestIds,
      katha: { passRate: 0.75, covered: 0.4 },
    });

    // Derived coveredCount = Math.round(0.4 * 100) = 40; kathaPassed = Math.round(0.75 * 40) = 30.
    expect(res.markdown).toContain('30 / 40 automated checks passing');
    expect(res.markdown).toContain('40 / 100 non-template W3C tests');
    expect(res.markdown).toContain('| **Katha** | Chromium (automated Playwright runner) | 30.0% | 30 / 100 | 75.0% | 30 / 40 | 40.0% | current |');
    // Stale score notice shown in Table 2 because derived coveredCount (40) !== coveredTestIds.length (45).
    expect(res.markdown).toContain('covers 40 test(s), while the current check set has 45 test ID(s)');
    // Vendor report filtered out xx-template and unknown-extra.
    expect(res.markdown).toContain('| Sample Reader | Web | 1.0% | 1 / 100 | 50.0% | 1 / 2 | 2.0% | 2026-04-01 |');

    // When katha.covered is absent, coveredCount falls back to W3C_CHECKS.length.
    const fallbackRes = mod.generateW3cReport({
      cwd: dir,
      testsDir,
      reportsDir,
      outputPath: join(dir, 'docs', 'SCORES-fallback.md'),
      commitSha: '1234567890',
      katha: { passRate: 1 },
    });
    expect(fallbackRes.markdown).toContain(
      `${checksMod.W3C_CHECKS.length} / ${checksMod.W3C_CHECKS.length} automated checks passing`,
    );
  });

  it('falls back to 206 tests and unfiltered vendor keys when testsDir is absent, and produces deterministic output', async () => {
    const dir = createTempDir();
    const reportsDir = join(dir, 'reports');
    mkdirSync(reportsDir, { recursive: true });

    writeFileSync(
      join(reportsDir, 'synthetic.json'),
      JSON.stringify({
        name: 'Synthetic Reader',
        variant: 'Web',
        date: '2026-05-01',
        tests: {
          'synthetic-a': true,
          'synthetic-b': true,
          'synthetic-c': false,
        },
      }),
    );

    const mod = (await import(REPORT_MODULE)) as ReportModule;
    const out1 = join(dir, 'out1.md');
    const out2 = join(dir, 'out2.md');
    const opts = {
      cwd: dir,
      reportsDir,
      testsDir: join(dir, 'missing-tests-dir'),
      commitSha: 'abc123',
      katha: { passRate: 46 / 53, covered: 53 / 206 },
    };

    mod.generateW3cReport({ ...opts, outputPath: out1 });
    mod.generateW3cReport({ ...opts, outputPath: out2 });

    const md1 = readFileSync(out1, 'utf8');
    const md2 = readFileSync(out2, 'utf8');
    expect(md1).toBe(md2);
    expect(md1).toContain('(206 non-template tests');
    expect(md1).toContain('| Synthetic Reader | Web | 1.0% | 2 / 206 | 66.7% | 2 / 3 | 1.5% | 2026-05-01 |');
  });
});
