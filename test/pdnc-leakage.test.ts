import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkPdncLeakage,
  formatViolation,
  HELD_OUT_NOVEL_SLUGS,
  isDistinctiveMultiWordName,
  isDistinctiveSingleWordAlias,
  loadDynamicCorpusRules,
  parseAliasesField,
  parseCsv,
  slugToTitle,
} from '../scripts/check-pdnc-leakage.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const CHECK_PDNC_SCRIPT = join(REPO_ROOT, 'scripts', 'check-pdnc-leakage.mjs');
const PDNC_SUITES_SUBPATH = ['.suites', 'pdnc'].join('/');
const PDNC_DATA_SUBPATH = ['.suites', 'pdnc', 'data'].join('/');

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'katha-pdnc-leakage-test-'));
  tempDirs.push(dir);
  return dir;
}

function writeFixtureFile(rootDir: string, relativePath: string, content: string): void {
  const fullPath = join(rootDir, relativePath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content, 'utf8');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('slugToTitle and CSV/alias helpers', () => {
  it('converts PascalCase novel slugs into spaced titles', () => {
    expect(slugToTitle('ASongOfGlass')).toBe('A Song Of Glass');
    expect(slugToTitle('TheClockworkHarbor')).toBe('The Clockwork Harbor');
    expect(slugToTitle('Chronicle')).toBe('Chronicle');
    for (const slug of HELD_OUT_NOVEL_SLUGS) {
      expect(slugToTitle(slug)).toContain(' ');
    }
  });

  it('parses RFC-4180 CSV rows with quoted fields and embedded commas', () => {
    const csv = [
      'Character ID,Main Name,Aliases,Gender,Category',
      `0,Captain Orlov,"{'Captain Orlov', 'Orlov', ""Orlov's""}",M,major`,
      `1,Clara Vane,"['Clara Vane', 'Miss Vane']",F,major`,
    ].join('\r\n');

    const rows = parseCsv(csv);
    expect(rows).toHaveLength(3);
    expect(rows[1]?.[1]).toBe('Captain Orlov');
    expect(parseAliasesField(rows[1]?.[2])).toEqual(['Captain Orlov', 'Orlov', "Orlov's"]);
    expect(parseAliasesField(rows[2]?.[2])).toEqual(['Clara Vane', 'Miss Vane']);
  });

  it('filters out short words, honorifics, and generic descriptions while keeping distinctive names', () => {
    expect(isDistinctiveMultiWordName('Captain Orlov')).toBe(true);
    expect(isDistinctiveMultiWordName('Dr. Corvus')).toBe(true);
    expect(isDistinctiveMultiWordName('A Little Old Woman')).toBe(false);
    expect(isDistinctiveMultiWordName('The Narrator')).toBe(false);
    expect(isDistinctiveMultiWordName('Mr. Man')).toBe(false);
    expect(isDistinctiveMultiWordName('Mr. Dr.')).toBe(false);

    expect(isDistinctiveSingleWordAlias('Valkyria')).toBe(true);
    expect(isDistinctiveSingleWordAlias('Orlov')).toBe(false); // too short (< 7 chars)
    expect(isDistinctiveSingleWordAlias('Captain')).toBe(false); // honorific
    expect(isDistinctiveSingleWordAlias('Narrator')).toBe(false); // generic role
    expect(isDistinctiveSingleWordAlias('chapter')).toBe(false); // lowercase
  });
});

describe('offline PDNC leakage detection', () => {
  it('detects held-out slugs, derived titles, and unauthorized suite paths with exact file and line', () => {
    const rootDir = createTempDir();
    const heldOutSlug = HELD_OUT_NOVEL_SLUGS[0]!;
    const derivedTitle = slugToTitle(HELD_OUT_NOVEL_SLUGS[1]!).toLowerCase();

    writeFixtureFile(
      rootDir,
      'src/example.ts',
      [
        'export const safe = "synthetic fixture";',
        `export const leakedSlug = "${heldOutSlug}";`,
        `export const leakedTitle = "Reading ${derivedTitle} tonight";`,
        `export const leakedPath = "${PDNC_SUITES_SUBPATH}/data/book.txt";`,
      ].join('\n'),
    );

    const result = checkPdncLeakage({ rootDir });
    expect(result.corpusScanned).toBe(false);
    expect(result.filesScanned).toBe(1);
    expect(result.violations).toHaveLength(3);

    expect(result.violations[0]).toMatchObject({
      file: 'src/example.ts',
      line: 2,
      rule: 'held-out-slug',
      match: heldOutSlug,
    });
    expect(result.violations[1]).toMatchObject({
      file: 'src/example.ts',
      line: 3,
      rule: 'held-out-title',
    });
    expect(result.violations[2]).toMatchObject({
      file: 'src/example.ts',
      line: 4,
      rule: 'pdnc-path',
    });

    const formatted = formatViolation(result.violations[0]!);
    expect(formatted).toContain('src/example.ts:2');
    expect(formatted).toContain('[held-out-slug]');
  });

  it('skips designated score runner paths while scanning other paths in src, test, and e2e', () => {
    const rootDir = createTempDir();
    const heldOutSlug = HELD_OUT_NOVEL_SLUGS[2]!;

    writeFixtureFile(
      rootDir,
      'test/scores/runner.ts',
      `export const suiteDir = "${PDNC_SUITES_SUBPATH}/data/${heldOutSlug}";\n`,
    );
    writeFixtureFile(rootDir, 'src/scores/adapter.ts', `export const ref = "${heldOutSlug}";\n`);
    writeFixtureFile(rootDir, 'e2e/scores/check.ts', `export const ref = "${PDNC_SUITES_SUBPATH}";\n`);
    writeFixtureFile(rootDir, 'src/clean.ts', 'export const book = "The Lantern Harbor";\n');

    const result = checkPdncLeakage({ rootDir });
    expect(result.filesScanned).toBe(1);
    expect(result.violations).toEqual([]);
  });
});

describe('dynamic PDNC corpus mode', () => {
  it('loads synthetic novel directories and character CSVs and detects novel titles, names, and distinctive aliases', () => {
    const rootDir = createTempDir();
    const corpusDir = join(rootDir, PDNC_DATA_SUBPATH);

    writeFixtureFile(
      rootDir,
      `${PDNC_DATA_SUBPATH}/TheClockworkHarbor/character_info.csv`,
      [
        'Character ID,Main Name,Aliases,Gender,Category',
        `0,Dr. Halvorsen,"{'Dr. Halvorsen', 'Halvorsen', 'Doctor'}",M,major`,
        `1,A Little Old Woman,['A Little Old Woman', 'Woman'],F,minor`,
        `2,Mira Solis,"{'Mira Solis', 'Mira'}",F,major`,
      ].join('\n'),
    );
    writeFixtureFile(
      rootDir,
      `${PDNC_DATA_SUBPATH}/Chronicle/character_info.csv`,
      [
        'Character ID,Main Name,Aliases,Gender,Category',
        `0,Inspector Bell,"{'Inspector Bell', 'Bell'}",M,major`,
      ].join('\n'),
    );

    const loaded = loadDynamicCorpusRules(corpusDir);
    expect(loaded.novelsLoaded).toBe(2);
    // Single-word novel title "Chronicle" is filtered out; multi-word "The Clockwork Harbor" is included
    expect(loaded.rules.some((r) => r.rule === 'pdnc-novel-title' && r.identifier === 'Chronicle')).toBe(
      false,
    );
    expect(
      loaded.rules.some((r) => r.rule === 'pdnc-novel-title' && r.identifier === 'The Clockwork Harbor'),
    ).toBe(true);

    // Clean prose containing filtered common words / single-word title / honorifics must pass
    writeFixtureFile(
      rootDir,
      'src/clean.ts',
      [
        'export const note = "A Chronicle of a little old woman and a doctor";',
        'export const bell = "The harbor bell rang while halvorsen was lowercase";',
      ].join('\n'),
    );
    const cleanResult = checkPdncLeakage({ rootDir, requireCorpus: true });
    expect(cleanResult.corpusScanned).toBe(true);
    expect(cleanResult.novelsLoaded).toBe(2);
    expect(cleanResult.violations).toEqual([]);

    // Leaked multi-word name, distinctive Title-Case alias, and derived multi-word novel title must fail
    writeFixtureFile(
      rootDir,
      'test/leaked.test.ts',
      [
        'const title = "The Clockwork Harbor";',
        'const line = "Dr. Halvorsen met Mira Solis.";',
        'const aliasOnly = "Halvorsen arrived early.";',
      ].join('\n'),
    );

    const leakResult = checkPdncLeakage({ rootDir, requireCorpus: true });
    expect(leakResult.violations.map((v) => v.rule)).toEqual([
      'pdnc-novel-title',
      'pdnc-character-name',
      'pdnc-character-name',
      'pdnc-character-alias',
      'pdnc-character-alias',
    ]);
    expect(leakResult.violations[0]).toMatchObject({
      file: 'test/leaked.test.ts',
      line: 1,
      novel: 'TheClockworkHarbor',
    });
  });

  it('throws a clear error when requireCorpus is true and the corpus directory is missing', () => {
    const rootDir = createTempDir();
    writeFixtureFile(rootDir, 'src/clean.ts', 'export const ok = true;\n');

    expect(() => checkPdncLeakage({ rootDir, requireCorpus: true })).toThrow(/--require-corpus/);
  });
});

describe('scripts/check-pdnc-leakage.mjs CLI', () => {
  it('exits 0 on the clean repository in offline mode', () => {
    const res = spawnSync(process.execPath, [CHECK_PDNC_SCRIPT], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });

    expect(res.status).toBe(0);
    expect(res.stdout).toContain('0 violations');
  });

  it('exits 1 with a clear error when --require-corpus is passed and corpus is missing', () => {
    const rootDir = createTempDir();
    writeFixtureFile(rootDir, 'src/clean.ts', 'export const ok = true;\n');

    const res = spawnSync(
      process.execPath,
      [CHECK_PDNC_SCRIPT, '--require-corpus', '--root', rootDir],
      { cwd: rootDir, encoding: 'utf8' },
    );

    expect(res.status).toBe(1);
    expect(res.stderr).toContain('--require-corpus');
  });

  it('exits 1 on synthetic violations and exits 0 on a clean synthetic corpus', () => {
    const rootDir = createTempDir();
    writeFixtureFile(
      rootDir,
      `${PDNC_DATA_SUBPATH}/TheSilverAstrolabe/character_info.csv`,
      [
        'Character ID,Main Name,Aliases,Gender,Category',
        `0,Lady Rosamund,"{'Lady Rosamund', 'Rosamund'}",F,major`,
      ].join('\n'),
    );
    writeFixtureFile(rootDir, 'src/clean.ts', 'export const ok = "synthetic";\n');

    const passRes = spawnSync(
      process.execPath,
      [CHECK_PDNC_SCRIPT, '--require-corpus', '--root', rootDir],
      { cwd: rootDir, encoding: 'utf8' },
    );
    expect(passRes.status).toBe(0);
    expect(passRes.stdout).toContain('1 novels');

    writeFixtureFile(rootDir, 'src/bad.ts', 'export const speaker = "Lady Rosamund";\n');
    const failRes = spawnSync(
      process.execPath,
      [CHECK_PDNC_SCRIPT, '--require-corpus', '--root', rootDir],
      { cwd: rootDir, encoding: 'utf8' },
    );
    expect(failRes.status).toBe(1);
    expect(failRes.stderr).toContain('src/bad.ts:1');
    expect(failRes.stderr).toContain('Lady Rosamund');
  });
});
