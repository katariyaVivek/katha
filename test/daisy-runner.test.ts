import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const CHECKS_MODULE = join(REPO_ROOT, 'scripts', 'daisy-checks.mjs');
const RUN_SCRIPT = join(REPO_ROOT, 'scripts', 'daisy-run.mjs');
const TEST_SUITES_DOC = join(REPO_ROOT, 'docs', 'TEST_SUITES.md');
const PINNED_DAISY_CONTENT_DIR = join(REPO_ROOT, '.suites', 'daisy-accessibility', 'content');

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'katha-daisy-test-'));
  tempDirs.push(dir);
  return dir;
}

function writeSyntheticDaisySuite(
  dir: string,
  checks: Array<{ id: string; book: string }>,
  options: { omitBooks?: number; uncoveredCriteria?: number; totalBooks?: number } = {},
): void {
  const { omitBooks = 0, uncoveredCriteria = 23, totalBooks = 12 } = options;
  const byBook = new Map<string, string[]>();
  for (const check of checks) {
    const list = byBook.get(check.book) ?? [];
    list.push(check.id);
    byBook.set(check.book, list);
  }
  for (let i = 1; byBook.size < totalBooks; i += 1) {
    byBook.set(`uncovered-book-${String(i).padStart(2, '0')}`, []);
  }

  const entries = [...byBook.entries()].slice(0, Math.max(0, byBook.size - omitBooks));
  if (entries.length > 0 && uncoveredCriteria > 0) {
    const firstBookIds = entries[0]?.[1];
    if (firstBookIds) {
      for (let i = 1; i <= uncoveredCriteria; i += 1) {
        firstBookIds.push(`uncovered-placeholder-${String(i).padStart(2, '0')}`);
      }
    }
  }

  for (const [bookId, ids] of entries) {
    const navDir = join(dir, '.suites', 'daisy-accessibility', 'content', bookId, 'EPUB', 'xhtml');
    mkdirSync(navDir, { recursive: true });
    const items = ids.map((id) => `<li class="test"><a href="t.xhtml#${id}">${id}</a></li>`).join('\n');
    writeFileSync(join(navDir, 'nav.xhtml'), `<ol>${items}</ol>`);
  }
}

function writeStaleDaisyScoreFile(dir: string): string {
  const scorePath = join(dir, '.scores', 'daisy.json');
  mkdirSync(join(dir, '.scores'), { recursive: true });
  writeFileSync(
    scorePath,
    JSON.stringify({
      'daisy.passRate': { value: 0.5, better: 'higher' },
      'daisy.covered': { value: 0.2, better: 'higher' },
    }),
  );
  return scorePath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('scripts/daisy-run.mjs', () => {
  it('discovers <li class="test"> criteria across all three DAISY nav document paths', async () => {
    const dir = createTempDir();

    mkdirSync(join(dir, 'book-a', 'EPUB', 'xhtml'), { recursive: true });
    writeFileSync(
      join(dir, 'book-a', 'EPUB', 'xhtml', 'nav.xhtml'),
      `<html xmlns="http://www.w3.org/1999/xhtml"><body><nav><ol>
        <li><a href="cover.xhtml">Cover</a></li>
        <li class="test"><a href="tests.xhtml#crit-010">First criterion</a></li>
        <li class="featured test"><a href="tests.xhtml#crit-020">Second &amp; third</a></li>
      </ol></nav></body></html>`,
    );

    mkdirSync(join(dir, 'book-b', 'EPUB', 'Text'), { recursive: true });
    writeFileSync(
      join(dir, 'book-b', 'EPUB', 'Text', 'nav.xhtml'),
      `<html xmlns="http://www.w3.org/1999/xhtml"><body><nav><ol>
        <li class="test"><a href="math.xhtml#math-010">Math test</a></li>
      </ol></nav></body></html>`,
    );

    mkdirSync(join(dir, 'book-c', 'EPUB', 'Text'), { recursive: true });
    writeFileSync(
      join(dir, 'book-c', 'EPUB', 'Text', 'index.xhtml'),
      `<html xmlns="http://www.w3.org/1999/xhtml"><body><nav><ol>
        <li class="test"><a href="ext.xhtml#ext-010">Extended description</a></li>
      </ol></nav></body></html>`,
    );

    const mod = (await import(RUN_SCRIPT)) as {
      discoverDaisyCriteria: (contentDir: string) => {
        books: string[];
        criteria: Array<{ bookId: string; id: string; href: string; label: string }>;
      };
    };

    const discovered = mod.discoverDaisyCriteria(dir);
    expect(discovered.books).toEqual(['book-a', 'book-b', 'book-c']);
    expect(discovered.criteria).toEqual([
      { bookId: 'book-a', id: 'crit-010', href: 'tests.xhtml#crit-010', label: 'First criterion' },
      { bookId: 'book-a', id: 'crit-020', href: 'tests.xhtml#crit-020', label: 'Second & third' },
      { bookId: 'book-b', id: 'math-010', href: 'math.xhtml#math-010', label: 'Math test' },
      { bookId: 'book-c', id: 'ext-010', href: 'ext.xhtml#ext-010', label: 'Extended description' },
    ]);
  });

  it('throws when a book directory is missing a navigation document or has duplicate criterion IDs', async () => {
    const mod = (await import(RUN_SCRIPT)) as {
      discoverDaisyCriteria: (contentDir: string) => unknown;
    };

    const missingNavDir = createTempDir();
    mkdirSync(join(missingNavDir, 'book-empty', 'EPUB'), { recursive: true });
    expect(() => mod.discoverDaisyCriteria(missingNavDir)).toThrow(/Missing navigation document/);

    const dupeDir = createTempDir();
    mkdirSync(join(dupeDir, 'book-1', 'EPUB', 'xhtml'), { recursive: true });
    mkdirSync(join(dupeDir, 'book-2', 'EPUB', 'xhtml'), { recursive: true });
    const navHtml = '<ol><li class="test"><a href="a.xhtml#dup-1">Test</a></li></ol>';
    writeFileSync(join(dupeDir, 'book-1', 'EPUB', 'xhtml', 'nav.xhtml'), navHtml);
    writeFileSync(join(dupeDir, 'book-2', 'EPUB', 'xhtml', 'nav.xhtml'), navHtml);
    expect(() => mod.discoverDaisyCriteria(dupeDir)).toThrow(/Duplicate DAISY criterion ID "dup-1"/);
  });

  it('deletes stale .scores/daisy.json and exits non-zero when .suites/daisy-accessibility is missing', () => {
    const dir = createTempDir();
    mkdirSync(join(dir, '.scores'), { recursive: true });
    writeFileSync(
      join(dir, '.scores', 'daisy.json'),
      JSON.stringify({
        'daisy.passRate': { value: 0.5, better: 'higher' },
        'daisy.covered': { value: 0.2, better: 'higher' },
      }),
    );

    const res = spawnSync(process.execPath, [RUN_SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
    });

    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('Missing DAISY test suite');
    expect(existsSync(join(dir, '.scores', 'daisy.json'))).toBe(false);
  });

  it('parses --skip-build CLI flag and rejects unknown arguments', async () => {
    const mod = (await import(RUN_SCRIPT)) as {
      parseDaisyRunArgs: (argv?: string[]) => { skipBuild: boolean };
    };

    expect(mod.parseDaisyRunArgs([])).toEqual({ skipBuild: false });
    expect(mod.parseDaisyRunArgs(['--skip-build'])).toEqual({ skipBuild: true });
    expect(() => mod.parseDaisyRunArgs(['--unknown-flag'])).toThrow(/Unknown argument: --unknown-flag/);
  });

  it('rebuilds dist by default even when dist/index.html exists, and handles --skip-build', async () => {
    const mod = (await import(RUN_SCRIPT)) as {
      ensureDistBuilt: (
        cwd: string,
        options?: { skipBuild?: boolean; runBuild?: (cwd: string) => void },
      ) => boolean;
    };

    const dirWithDist = createTempDir();
    mkdirSync(join(dirWithDist, 'dist'), { recursive: true });
    writeFileSync(join(dirWithDist, 'dist', 'index.html'), '<!doctype html>');

    let buildCalls = 0;
    const ranDefault = mod.ensureDistBuilt(dirWithDist, {
      runBuild: () => {
        buildCalls += 1;
      },
    });
    expect(ranDefault).toBe(true);
    expect(buildCalls).toBe(1);

    const ranSkipped = mod.ensureDistBuilt(dirWithDist, {
      skipBuild: true,
      runBuild: () => {
        buildCalls += 1;
      },
    });
    expect(ranSkipped).toBe(false);
    expect(buildCalls).toBe(1);

    const dirWithoutDist = createTempDir();
    expect(() => mod.ensureDistBuilt(dirWithoutDist, { skipBuild: true })).toThrow(
      /dist\/index\.html.*--skip-build/,
    );
  });

  it('validates expected DAISY corpus book and criterion counts', async () => {
    const mod = (await import(RUN_SCRIPT)) as {
      EXPECTED_DAISY_BOOKS: number;
      EXPECTED_DAISY_CRITERIA: number;
      validateDaisyCorpusCounts: (
        discovered: { books: string[]; criteria: Array<{ bookId: string; id: string; href: string; label: string }> },
        options?: { expectedBooks?: number; expectedCriteria?: number; contentDir?: string },
      ) => void;
    };

    expect(mod.EXPECTED_DAISY_BOOKS).toBe(12);
    expect(mod.EXPECTED_DAISY_CRITERIA).toBe(120);

    const makeDiscovered = (bookCount: number, criteriaCount: number) => ({
      books: Array.from({ length: bookCount }, (_, i) => `book-${i + 1}`),
      criteria: Array.from({ length: criteriaCount }, (_, i) => ({
        bookId: 'book-1',
        id: `crit-${i + 1}`,
        href: `t.xhtml#crit-${i + 1}`,
        label: `Criterion ${i + 1}`,
      })),
    });

    expect(() => mod.validateDaisyCorpusCounts(makeDiscovered(12, 120))).not.toThrow();
    expect(() =>
      mod.validateDaisyCorpusCounts(makeDiscovered(2, 5), { expectedBooks: 2, expectedCriteria: 5 }),
    ).not.toThrow();
    expect(() => mod.validateDaisyCorpusCounts(makeDiscovered(11, 120))).toThrow(
      /expected 12 books, found 11/,
    );
    expect(() => mod.validateDaisyCorpusCounts(makeDiscovered(12, 97))).toThrow(
      /expected 120 criteria, found 97/,
    );
  });

  it('exits non-zero under --skip-build when dist/index.html is missing and removes stale score file', async () => {
    const dir = createTempDir();
    const checksMod = (await import(CHECKS_MODULE)) as {
      DAISY_CHECKS: Array<{ id: string; book: string }>;
    };

    const uncoveredCriteria = 120 - checksMod.DAISY_CHECKS.length;
    writeSyntheticDaisySuite(dir, checksMod.DAISY_CHECKS, { uncoveredCriteria });
    const scorePath = writeStaleDaisyScoreFile(dir);

    const res = spawnSync(process.execPath, [RUN_SCRIPT, '--skip-build'], {
      cwd: dir,
      encoding: 'utf8',
    });

    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('--skip-build');
    expect(existsSync(scorePath)).toBe(false);
  });

  it('rejects CLI runs when DAISY books or uncovered criteria are missing and removes stale score file', async () => {
    const checksMod = (await import(CHECKS_MODULE)) as {
      DAISY_CHECKS: Array<{ id: string; book: string }>;
    };
    const uncoveredCriteria = 120 - checksMod.DAISY_CHECKS.length;

    const missingBookDir = createTempDir();
    writeSyntheticDaisySuite(missingBookDir, checksMod.DAISY_CHECKS, { omitBooks: 1, uncoveredCriteria });
    const missingBookScore = writeStaleDaisyScoreFile(missingBookDir);
    const missingBookRes = spawnSync(process.execPath, [RUN_SCRIPT, '--skip-build'], {
      cwd: missingBookDir,
      encoding: 'utf8',
    });
    expect(missingBookRes.status).not.toBe(0);
    expect(missingBookRes.stderr).toContain('expected 12 books, found 11');
    expect(existsSync(missingBookScore)).toBe(false);

    const missingCriteriaDir = createTempDir();
    writeSyntheticDaisySuite(missingCriteriaDir, checksMod.DAISY_CHECKS, { uncoveredCriteria: 0 });
    const missingCriteriaScore = writeStaleDaisyScoreFile(missingCriteriaDir);
    const missingCriteriaRes = spawnSync(process.execPath, [RUN_SCRIPT, '--skip-build'], {
      cwd: missingCriteriaDir,
      encoding: 'utf8',
    });
    expect(missingCriteriaRes.status).not.toBe(0);
    expect(missingCriteriaRes.stderr).toContain(`expected 120 criteria, found ${checksMod.DAISY_CHECKS.length}`);
    expect(existsSync(missingCriteriaScore)).toBe(false);
  });

  it('supports programmatic expectedBooks and expectedCriteria overrides in runDaisySuite', async () => {
    const dir = createTempDir();
    const runMod = (await import(RUN_SCRIPT)) as {
      runDaisySuite: (options?: {
        cwd?: string;
        skipBuild?: boolean;
        checks?: Array<{ id: string; book: string }>;
        expectedBooks?: number;
        expectedCriteria?: number;
      }) => Promise<unknown>;
    };

    const navDir = join(dir, '.suites', 'daisy-accessibility', 'content', 'book-1', 'EPUB', 'xhtml');
    mkdirSync(navDir, { recursive: true });
    writeFileSync(navDir + '/nav.xhtml', '<ol><li class="test"><a href="t.xhtml#c-1">C1</a></li></ol>');
    const scorePath = writeStaleDaisyScoreFile(dir);

    await expect(
      runMod.runDaisySuite({
        cwd: dir,
        skipBuild: true,
        checks: [{ id: 'c-1', book: 'book-1' }],
        expectedBooks: 1,
        expectedCriteria: 1,
      }),
    ).rejects.toThrow(/--skip-build/);
    expect(existsSync(scorePath)).toBe(false);
  });

  it('allow-lists only preview loopback origin and safe local protocols for HTTP requests', async () => {
    const mod = (await import(RUN_SCRIPT)) as {
      isAllowedRequestUrl: (rawUrl: string, allowedOrigin: string) => boolean;
    };
    const origin = 'http://127.0.0.1:4173';

    expect(mod.isAllowedRequestUrl('http://127.0.0.1:4173/', origin)).toBe(true);
    expect(mod.isAllowedRequestUrl('http://127.0.0.1:4173/assets/index.js', origin)).toBe(true);
    expect(mod.isAllowedRequestUrl('data:text/plain;base64,SGk=', origin)).toBe(true);
    expect(mod.isAllowedRequestUrl('blob:http://127.0.0.1:4173/abc', origin)).toBe(true);
    expect(mod.isAllowedRequestUrl('about:blank', origin)).toBe(true);

    expect(mod.isAllowedRequestUrl('https://example.com/script.js', origin)).toBe(false);
    expect(mod.isAllowedRequestUrl('http://127.0.0.1:9999/other', origin)).toBe(false);
    expect(mod.isAllowedRequestUrl('http://localhost:4173/', origin)).toBe(false);
    expect(mod.isAllowedRequestUrl('https://127.0.0.1:4173/', origin)).toBe(false);
    expect(mod.isAllowedRequestUrl('not-a-url', origin)).toBe(false);
  });

  it('allow-lists only ws: connections to the preview loopback origin for WebSockets', async () => {
    const mod = (await import(RUN_SCRIPT)) as {
      isAllowedWebSocketUrl: (rawUrl: string, allowedOrigin: string) => boolean;
    };
    const origin = 'http://127.0.0.1:4173';

    expect(mod.isAllowedWebSocketUrl('ws://127.0.0.1:4173/', origin)).toBe(true);
    expect(mod.isAllowedWebSocketUrl('ws://127.0.0.1:4173/hmr', origin)).toBe(true);

    expect(mod.isAllowedWebSocketUrl('wss://127.0.0.1:4173/hmr', origin)).toBe(false);
    expect(mod.isAllowedWebSocketUrl('ws://127.0.0.1:9999/hmr', origin)).toBe(false);
    expect(mod.isAllowedWebSocketUrl('ws://localhost:4173/hmr', origin)).toBe(false);
    expect(mod.isAllowedWebSocketUrl('ws://example.com/socket', origin)).toBe(false);
    expect(mod.isAllowedWebSocketUrl('http://127.0.0.1:4173/', origin)).toBe(false);
    expect(mod.isAllowedWebSocketUrl('not-a-url', origin)).toBe(false);
  });

  it('fails passing checks when blockedUrls is non-empty while preserving existing failure details', async () => {
    const mod = (await import(RUN_SCRIPT)) as {
      finalizeCheckOutcome: (
        outcome: { pass: boolean; detail: string },
        blockedUrls: string[],
      ) => { pass: boolean; detail: string };
    };

    expect(mod.finalizeCheckOutcome({ pass: true, detail: 'Passed check' }, [])).toEqual({
      pass: true,
      detail: 'Passed check',
    });

    const forcedFail = mod.finalizeCheckOutcome(
      { pass: true, detail: 'Passed check' },
      ['https://evil.example/a.js', 'wss://evil.example/ws'],
    );
    expect(forcedFail.pass).toBe(false);
    expect(forcedFail.detail).toContain('https://evil.example/a.js');
    expect(forcedFail.detail).toContain('wss://evil.example/ws');

    const preservedFail = mod.finalizeCheckOutcome(
      { pass: false, detail: 'Explicit check failure' },
      ['https://evil.example/a.js'],
    );
    expect(preservedFail).toEqual({
      pass: false,
      detail: 'Explicit check failure',
    });
  });
});

describe('DAISY automated check inventory consistency', () => {
  it('lists every automated check in scripts/daisy-checks.mjs uniquely in docs/TEST_SUITES.md', async () => {
    const mod = (await import(CHECKS_MODULE)) as {
      DAISY_CHECKS: Array<{ id: string; book: string; description: string }>;
    };
    const doc = readFileSync(TEST_SUITES_DOC, 'utf8');

    expect(mod.DAISY_CHECKS.length).toBeGreaterThan(0);
    const seen = new Set<string>();
    for (const check of mod.DAISY_CHECKS) {
      expect(seen.has(check.id), `Duplicate DAISY check ID "${check.id}"`).toBe(false);
      seen.add(check.id);
      expect(check.description.trim().length, `Missing description for "${check.id}"`).toBeGreaterThan(0);
      expect(
        doc,
        `docs/TEST_SUITES.md must list DAISY criterion ID "${check.id}" under book "${check.book}"`,
      ).toContain(`| \`${check.id}\` | \`${check.book}\` |`);
    }

    const checksSource = readFileSync(CHECKS_MODULE, 'utf8');
    expect(
      checksSource,
      'scripts/daisy-checks.mjs must not stub Web Speech APIs (installDeterministicSpeechStub)',
    ).not.toContain('installDeterministicSpeechStub');
    expect(
      checksSource,
      'scripts/daisy-checks.mjs must not define window.__daisySpeechStub',
    ).not.toContain('__daisySpeechStub');
    expect(
      checksSource,
      'scripts/daisy-checks.mjs must not override window.speechSynthesis',
    ).not.toContain('speechSynthesis');
    expect(
      checksSource,
      'scripts/daisy-checks.mjs must not stub SpeechSynthesisUtterance',
    ).not.toContain('SpeechSynthesisUtterance');
    expect(
      doc,
      'docs/TEST_SUITES.md must not claim DAISY checks use installDeterministicSpeechStub',
    ).not.toContain('installDeterministicSpeechStub');
    const checksWithInitPage = (
      mod.DAISY_CHECKS as Array<{ id: string; initPage?: unknown }>
    ).filter((c) => typeof c.initPage === 'function');
    expect(
      checksWithInitPage.map((c) => c.id),
      'Only MOA-NAV-100 may define initPage (for HTMLAudioElement playbackRate acceleration)',
    ).toEqual(['MOA-NAV-100']);
    expect(
      doc,
      'docs/TEST_SUITES.md must disclose installMediaOverlayPlaybackRateHook for MOA-NAV-100',
    ).toContain('installMediaOverlayPlaybackRateHook');
  });

  it('validates paginated page direction and destination viewport helpers for MOA-NAV checks', async () => {
    const mod = (await import(CHECKS_MODULE)) as {
      DAISY_CHECKS: Array<{ id: string; initPage?: unknown; run: (...args: unknown[]) => unknown }>;
      parseSectionIndicator: (text: string) => { current: number; total: number } | null;
      didPaginatedPositionAdvance: (
        before: { sec: string; sectionIndex: number | null; pageNum: number },
        after: { sec: string; sectionIndex: number | null; pageNum: number },
        direction: 'forward' | 'backward',
      ) => boolean;
      isHighlightInVisiblePageViewport: (
        highlight: {
          viewportHeight: number;
          rects: Array<{ left: number; right: number; top: number; bottom: number; width: number; height: number }>;
        },
        pageState: { start: number; end: number; size: number },
      ) => boolean;
    };

    expect(mod.parseSectionIndicator('Section 3 of 4')).toEqual({ current: 3, total: 4 });
    expect(mod.parseSectionIndicator('unknown')).toBeNull();

    const p4 = { sec: 'Section 3 of 4', sectionIndex: 3, pageNum: 4 };
    const p5 = { sec: 'Section 3 of 4', sectionIndex: 3, pageNum: 5 };
    const p3 = { sec: 'Section 3 of 4', sectionIndex: 3, pageNum: 3 };
    const nextSec = { sec: 'Section 4 of 4', sectionIndex: 4, pageNum: 1 };
    const prevSec = { sec: 'Section 2 of 4', sectionIndex: 2, pageNum: 6 };

    expect(mod.didPaginatedPositionAdvance(p4, p5, 'forward')).toBe(true);
    expect(mod.didPaginatedPositionAdvance(p4, nextSec, 'forward')).toBe(true);
    expect(mod.didPaginatedPositionAdvance(p4, p4, 'forward')).toBe(false);
    expect(mod.didPaginatedPositionAdvance(p4, p3, 'forward')).toBe(false);

    expect(mod.didPaginatedPositionAdvance(p4, p3, 'backward')).toBe(true);
    expect(mod.didPaginatedPositionAdvance(p4, prevSec, 'backward')).toBe(true);
    expect(mod.didPaginatedPositionAdvance(p4, p4, 'backward')).toBe(false);
    expect(mod.didPaginatedPositionAdvance(p4, p5, 'backward')).toBe(false);

    // Page 2 in foliate-paginator: start=1400, end=2100, size=700 -> visible iframe x in [700, 1400].
    const page2 = { start: 1400, end: 2100, size: 700 };
    expect(
      mod.isHighlightInVisiblePageViewport(
        {
          viewportHeight: 500,
          rects: [{ left: 740, right: 1200, top: 40, bottom: 80, width: 460, height: 40 }],
        },
        page2,
      ),
    ).toBe(true);
    // Highlight still on previous page (page 1: x in [0, 700]) must fail.
    expect(
      mod.isHighlightInVisiblePageViewport(
        {
          viewportHeight: 500,
          rects: [{ left: 40, right: 640, top: 40, bottom: 80, width: 600, height: 40 }],
        },
        page2,
      ),
    ).toBe(false);
    // Highlight on next page (page 3: x in [1400, 2100]) must fail.
    expect(
      mod.isHighlightInVisiblePageViewport(
        {
          viewportHeight: 500,
          rects: [{ left: 1440, right: 1900, top: 40, bottom: 80, width: 460, height: 40 }],
        },
        page2,
      ),
    ).toBe(false);

    // MOA-NAV-100 must use initPage audio acceleration and never click #read-aloud-next or invoke overlay.next().
    const moa100 = mod.DAISY_CHECKS.find((c) => c.id === 'MOA-NAV-100');
    expect(moa100).toBeDefined();
    expect(typeof moa100?.initPage).toBe('function');
    const runSource = String(moa100?.run);
    expect(runSource).not.toContain('#read-aloud-next');
    expect(runSource).not.toContain('overlay.next');
  });

  it('matches every registered DAISY check ID and book against the pinned suite when fetched', async () => {
    if (!existsSync(PINNED_DAISY_CONTENT_DIR)) {
      return;
    }
    const runMod = (await import(RUN_SCRIPT)) as {
      discoverDaisyCriteria: (contentDir: string) => {
        books: string[];
        criteria: Array<{ bookId: string; id: string; href: string; label: string }>;
      };
    };
    const checksMod = (await import(CHECKS_MODULE)) as {
      DAISY_CHECKS: Array<{ id: string; book: string }>;
    };

    const { books, criteria } = runMod.discoverDaisyCriteria(PINNED_DAISY_CONTENT_DIR);
    expect(books.length).toBe(12);
    expect(criteria.length).toBe(120);

    const byId = new Map(criteria.map((c) => [c.id, c.bookId]));
    for (const check of checksMod.DAISY_CHECKS) {
      expect(byId.has(check.id), `Registered check "${check.id}" not found in pinned DAISY suite`).toBe(true);
      expect(byId.get(check.id), `Book mismatch for "${check.id}"`).toBe(check.book);
    }
  });
});
