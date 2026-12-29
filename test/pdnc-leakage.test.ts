import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkPdncLeakage,
  classifySingleWordAlias,
  formatViolation,
  HELD_OUT_NOVEL_SLUGS,
  isDistinctiveMultiWordName,
  isDistinctiveSingleWordAlias,
  isStrictLexiconPath,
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

function writeFixtureFile(rootDir: string, relativePath: string, content: string | Buffer): void {
  const fullPath = join(rootDir, relativePath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content);
}

function writeSyntheticHeldOutCorpus(rootDir: string): void {
  for (let i = 0; i < HELD_OUT_NOVEL_SLUGS.length; i += 1) {
    const slug = HELD_OUT_NOVEL_SLUGS[i]!;
    writeFixtureFile(
      rootDir,
      `${PDNC_DATA_SUBPATH}/${slug}/character_info.csv`,
      [
        'Character ID,Main Name,Aliases,Gender,Category',
        `0,Captain Vesper${i},"{'Captain Vesper${i}', 'Vesperian${i}'}",M,major`,
      ].join('\n'),
    );
  }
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

    expect(classifySingleWordAlias('Valkyria')).toBe('long');
    expect(classifySingleWordAlias("O'Connor")).toBe('long');
    expect(classifySingleWordAlias('Jean-Luc')).toBe('long');
    expect(classifySingleWordAlias('Éléonore')).toBe('long');
    expect(classifySingleWordAlias('Orlov')).toBe('short');
    expect(classifySingleWordAlias('Vesper')).toBe('short');

    expect(isDistinctiveSingleWordAlias('Valkyria')).toBe(true);
    expect(isDistinctiveSingleWordAlias('Orlov')).toBe(true); // 5-char short tier
    expect(isDistinctiveSingleWordAlias('Bell')).toBe(false); // too short (< 5 chars)
    expect(isDistinctiveSingleWordAlias('Captain')).toBe(false); // honorific
    expect(isDistinctiveSingleWordAlias('Admiral')).toBe(false); // honorific
    expect(isDistinctiveSingleWordAlias('Narrator')).toBe(false); // generic role
    expect(isDistinctiveSingleWordAlias('Buttons')).toBe(false); // generic UI word
    expect(isDistinctiveSingleWordAlias('Elizabeth')).toBe(false); // common given name
    expect(isDistinctiveSingleWordAlias('Henry')).toBe(false); // common 5-char given name
    expect(isDistinctiveSingleWordAlias('Chloé')).toBe(false); // accented common given name
    expect(isDistinctiveSingleWordAlias('ORLOV')).toBe(false); // all uppercase
    expect(isDistinctiveSingleWordAlias('chapter')).toBe(false); // lowercase
  });

  it('identifies strict lexicon and data paths across src/analysis/, src/ai/, and structured data extensions', () => {
    expect(isStrictLexiconPath('src/analysis/resources.ts')).toBe(true);
    expect(isStrictLexiconPath('src/analysis/characters.ts')).toBe(true);
    expect(isStrictLexiconPath('src/analysis/nested/lexicon.ts')).toBe(true);
    expect(isStrictLexiconPath('src/ai/story-refinement.ts')).toBe(true);
    expect(isStrictLexiconPath('src/ai/nested/prompt.ts')).toBe(true);
    expect(isStrictLexiconPath('public/manifest.json')).toBe(true);
    expect(isStrictLexiconPath('src/data/names.csv')).toBe(true);
    expect(isStrictLexiconPath('src/data/names.tsv')).toBe(true);
    expect(isStrictLexiconPath('src/data/config.yaml')).toBe(true);
    expect(isStrictLexiconPath('src/data/config.yml')).toBe(true);
    expect(isStrictLexiconPath('public/notes.txt')).toBe(true);

    expect(isStrictLexiconPath('src/ui/library-view.ts')).toBe(false);
    expect(isStrictLexiconPath('src/styles/main.css')).toBe(false);
    expect(isStrictLexiconPath('index.html')).toBe(false);
    expect(isStrictLexiconPath('test/example.test.ts')).toBe(false);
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

  it('skips designated test/e2e score runner paths while scanning src/scores/, public/, and index.html', () => {
    const rootDir = createTempDir();
    const heldOutSlug = HELD_OUT_NOVEL_SLUGS[2]!;
    const heldOutTitle = slugToTitle(HELD_OUT_NOVEL_SLUGS[0]!);

    writeFixtureFile(
      rootDir,
      'test/scores/runner.ts',
      `export const suiteDir = "${PDNC_SUITES_SUBPATH}/data/${heldOutSlug}";\n`,
    );
    writeFixtureFile(rootDir, 'e2e/scores/check.ts', `export const ref = "${PDNC_SUITES_SUBPATH}";\n`);
    writeFixtureFile(rootDir, 'src/clean.ts', 'export const book = "The Lantern Harbor";\n');
    writeFixtureFile(rootDir, 'src/scores/adapter.ts', `export const ref = "${heldOutSlug}";\n`);
    writeFixtureFile(
      rootDir,
      'public/manifest.json',
      `{"name": "Katha", "sample": "${heldOutTitle}"}\n`,
    );
    writeFixtureFile(
      rootDir,
      'index.html',
      `<!doctype html>\n<html><head><title>${heldOutSlug}</title></head></html>\n`,
    );

    const result = checkPdncLeakage({ rootDir });
    expect(result.filesScanned).toBe(4);
    expect(result.violations).toEqual([
      expect.objectContaining({
        file: 'src/scores/adapter.ts',
        line: 1,
        rule: 'held-out-slug',
      }),
      expect.objectContaining({
        file: 'public/manifest.json',
        line: 1,
        rule: 'held-out-title',
      }),
      expect.objectContaining({
        file: 'index.html',
        line: 2,
        rule: 'held-out-slug',
      }),
    ]);
  });

  it('detects kebab-case and snake-case slug variants for held-out novels', () => {
    const rootDir = createTempDir();
    const kebabSlug = slugToTitle(HELD_OUT_NOVEL_SLUGS[0]!).toLowerCase().replace(/\s+/g, '-');
    const snakeSlug = slugToTitle(HELD_OUT_NOVEL_SLUGS[1]!).toLowerCase().replace(/\s+/g, '_');
    const screamingSnake = slugToTitle(HELD_OUT_NOVEL_SLUGS[2]!).toUpperCase().replace(/\s+/g, '_');

    writeFixtureFile(
      rootDir,
      'src/slugs.ts',
      [
        `export const a = "/books/${kebabSlug}.epub";`,
        `export const b = "fixture_${snakeSlug}_v1";`,
        `export const c = "${screamingSnake}";`,
      ].join('\n'),
    );

    const result = checkPdncLeakage({ rootDir });
    expect(result.violations).toEqual([
      expect.objectContaining({
        file: 'src/slugs.ts',
        line: 1,
        rule: 'held-out-slug',
        match: kebabSlug,
      }),
      expect.objectContaining({
        file: 'src/slugs.ts',
        line: 2,
        rule: 'held-out-slug',
        match: snakeSlug,
      }),
      expect.objectContaining({
        file: 'src/slugs.ts',
        line: 3,
        rule: 'held-out-slug',
        match: screamingSnake,
      }),
    ]);
  });

  it('detects multiline phrases split across LF and CRLF line breaks and reports the starting line', () => {
    const rootDir = createTempDir();
    const titleWords = slugToTitle(HELD_OUT_NOVEL_SLUGS[0]!).split(' ');
    const splitLf = `${titleWords.slice(0, 2).join(' ')}\n  ${titleWords.slice(2).join(' ')}`;
    const secondWords = slugToTitle(HELD_OUT_NOVEL_SLUGS[1]!).split(' ');
    const splitCrlf = `${secondWords[0]}\r\n${secondWords.slice(1).join(' ')}`;

    writeFixtureFile(
      rootDir,
      'src/multiline.ts',
      `const ok = "header";\nconst a = \`${splitLf}\`;\nconst spacer = true;\nconst b = \`${splitCrlf}\`;\n`,
    );

    const result = checkPdncLeakage({ rootDir });
    expect(result.violations).toHaveLength(2);
    expect(result.violations[0]).toMatchObject({
      file: 'src/multiline.ts',
      line: 2,
      rule: 'held-out-title',
    });
    expect(result.violations[1]).toMatchObject({
      file: 'src/multiline.ts',
      line: 5,
      rule: 'held-out-title',
    });
  });

  it('scans text files with embedded NUL bytes while skipping high-control-byte binary files', () => {
    const rootDir = createTempDir();
    const heldOutSlug = HELD_OUT_NOVEL_SLUGS[0]!;

    writeFixtureFile(
      rootDir,
      'src/nul-text.ts',
      Buffer.from(`const pad = "\0\0\0\0\0";\nexport const leak = "${heldOutSlug}";\n`, 'utf8'),
    );
    writeFixtureFile(
      rootDir,
      'public/notes.dat',
      Buffer.from(`line1\0ok\nline2 ${heldOutSlug}\n`, 'utf8'),
    );
    const binaryPayload = Buffer.concat([
      Buffer.alloc(64, 0x00),
      Buffer.from(heldOutSlug, 'utf8'),
      Buffer.alloc(64, 0x01),
    ]);
    writeFixtureFile(rootDir, 'public/opaque.bin', binaryPayload);

    const result = checkPdncLeakage({ rootDir });
    expect(result.filesScanned).toBe(3);
    expect(result.violations).toEqual([
      expect.objectContaining({
        file: 'src/nul-text.ts',
        line: 2,
        rule: 'held-out-slug',
      }),
      expect.objectContaining({
        file: 'public/notes.dat',
        line: 2,
        rule: 'held-out-slug',
      }),
    ]);
  });

  it('follows symlinks inside rootDir, prevents directory cycles, and fails closed on broken or escaping symlinks', () => {
    const rootDir = createTempDir();
    const heldOutSlug = HELD_OUT_NOVEL_SLUGS[1]!;

    // Symlink inside rootDir pointing to an excluded file must still be scanned under src/
    writeFixtureFile(rootDir, 'test/scores/secret.ts', `export const s = "${heldOutSlug}";\n`);
    mkdirSync(join(rootDir, 'src', 'nested'), { recursive: true });
    symlinkSync(join(rootDir, 'test', 'scores', 'secret.ts'), join(rootDir, 'src', 'linked.ts'));
    // Directory cycle inside rootDir must terminate cleanly
    symlinkSync(join(rootDir, 'src'), join(rootDir, 'src', 'nested', 'loop'));

    const insideResult = checkPdncLeakage({ rootDir });
    expect(insideResult.violations).toEqual([
      expect.objectContaining({
        file: 'src/linked.ts',
        line: 1,
        rule: 'held-out-slug',
      }),
    ]);

    // Broken symlink must fail closed
    const brokenRoot = createTempDir();
    mkdirSync(join(brokenRoot, 'src'), { recursive: true });
    symlinkSync(join(brokenRoot, 'src', 'missing-target.ts'), join(brokenRoot, 'src', 'broken.ts'));
    expect(() => checkPdncLeakage({ rootDir: brokenRoot })).toThrow(/Broken or unreadable symlink/);

    // Symlink resolving outside rootDir must fail closed
    const escapeRoot = createTempDir();
    const outsideDir = createTempDir();
    const outsideFile = join(outsideDir, 'outside.ts');
    writeFileSync(outsideFile, 'export const outside = true;\n', 'utf8');
    mkdirSync(join(escapeRoot, 'src'), { recursive: true });
    symlinkSync(outsideFile, join(escapeRoot, 'src', 'escape.ts'));
    expect(() => checkPdncLeakage({ rootDir: escapeRoot })).toThrow(/outside root directory/);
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
        'export const bell = "The harbor bell rang near mira";',
      ].join('\n'),
    );
    const cleanResult = checkPdncLeakage({
      rootDir,
      requireCorpus: true,
      requireHeldOutNovels: false,
    });
    expect(cleanResult.corpusScanned).toBe(true);
    expect(cleanResult.novelsLoaded).toBe(2);
    expect(cleanResult.violations).toEqual([]);

    // Leaked multi-word name, distinctive long alias (TitleCase and lowercase), and derived multi-word novel title must fail
    writeFixtureFile(
      rootDir,
      'test/leaked.test.ts',
      [
        'const title = "The Clockwork Harbor";',
        'const line = "Dr. Halvorsen met Mira Solis.";',
        'const aliasOnly = "Halvorsen arrived early.";',
        'const lowerAlias = "halvorsen arrived late.";',
      ].join('\n'),
    );

    const leakResult = checkPdncLeakage({
      rootDir,
      requireCorpus: true,
      requireHeldOutNovels: false,
    });
    expect(leakResult.violations.map((v) => v.rule)).toEqual([
      'pdnc-novel-title',
      'pdnc-character-name',
      'pdnc-character-alias',
      'pdnc-character-name',
      'pdnc-character-alias',
      'pdnc-character-alias',
    ]);
    expect(leakResult.violations[0]).toMatchObject({
      file: 'test/leaked.test.ts',
      line: 1,
      novel: 'TheClockworkHarbor',
    });
    expect(leakResult.violations[5]).toMatchObject({
      file: 'test/leaked.test.ts',
      line: 4,
      rule: 'pdnc-character-alias',
      match: 'halvorsen',
      novel: 'TheClockworkHarbor',
    });

    // Kebab-case, snake-case, and multiline character name leaks from dynamic corpus must fail
    writeFixtureFile(
      rootDir,
      'src/dynamic-bypasses.ts',
      [
        'export const kebab = "the-clockwork-harbor";',
        'export const snake = "the_clockwork_harbor";',
        'export const multi = `Dr.\nHalvorsen`;',
      ].join('\n'),
    );
    const dynamicBypassResult = checkPdncLeakage({
      rootDir,
      scanDirs: ['src'],
      requireCorpus: true,
      requireHeldOutNovels: false,
    });
    expect(dynamicBypassResult.violations).toEqual([
      expect.objectContaining({
        file: 'src/dynamic-bypasses.ts',
        line: 1,
        rule: 'pdnc-novel-slug',
        match: 'the-clockwork-harbor',
      }),
      expect.objectContaining({
        file: 'src/dynamic-bypasses.ts',
        line: 2,
        rule: 'pdnc-novel-slug',
        match: 'the_clockwork_harbor',
      }),
      expect.objectContaining({
        file: 'src/dynamic-bypasses.ts',
        line: 3,
        rule: 'pdnc-character-name',
      }),
      expect.objectContaining({
        file: 'src/dynamic-bypasses.ts',
        line: 4,
        rule: 'pdnc-character-alias',
        match: 'Halvorsen',
      }),
    ]);
  });

  it('enforces tiered sensitivity: global case-insensitive long aliases, scoped short aliases, and clean generic lexicons', () => {
    const rootDir = createTempDir();
    const corpusDir = join(rootDir, PDNC_DATA_SUBPATH);

    writeFixtureFile(
      rootDir,
      `${PDNC_DATA_SUBPATH}/TheSilverAstrolabe/character_info.csv`,
      [
        'Character ID,Main Name,Aliases,Gender,Category',
        `0,Lord Bramwell,"{'Bramwell', ""O'Connor"", 'Jean-Luc', 'Éléonore'}",M,major`,
        `1,Captain Orlov,"{'Orlov', 'Vesper', 'Corvus'}",M,major`,
        `2,Elizabeth Henry,"{'Elizabeth', 'Henry', 'Catherine', 'Admiral', 'Buttons'}",F,minor`,
      ].join('\n'),
    );

    const loaded = loadDynamicCorpusRules(corpusDir);
    expect(
      loaded.rules.find(
        (r) => r.rule === 'pdnc-character-alias' && r.identifier === 'Bramwell',
      ),
    ).toMatchObject({ flags: 'i', scope: 'all' });
    expect(
      loaded.rules.find(
        (r) =>
          r.rule === 'pdnc-character-alias' &&
          r.identifier === 'Orlov' &&
          r.scope === 'general',
      ),
    ).toMatchObject({ flags: '', scope: 'general' });
    expect(
      loaded.rules.find(
        (r) =>
          r.rule === 'pdnc-character-alias' &&
          r.identifier === 'Orlov' &&
          r.scope === 'strict',
      ),
    ).toMatchObject({ flags: 'i', scope: 'strict' });
    // Common given names, honorifics, and generic words are excluded from both tiers
    expect(
      loaded.rules.some(
        (r) =>
          r.rule === 'pdnc-character-alias' &&
          ['Elizabeth', 'Henry', 'Catherine', 'Admiral', 'Buttons'].includes(r.identifier),
      ),
    ).toBe(false);

    // 1. Clean general code with lowercase 5-6 char identifiers + generic lexicon in src/analysis/resources.ts must pass
    writeFixtureFile(
      rootDir,
      'src/ui/widget.ts',
      'export const orlov = "ok";\nexport const vesper = "ok";\nexport const buttons = [];\n',
    );
    writeFixtureFile(rootDir, 'src/styles/theme.css', '.orlov { color: inherit; }\n');
    writeFixtureFile(
      rootDir,
      'src/analysis/resources.ts',
      [
        'export const DIMINUTIVE_GROUPS = [["elizabeth", "liz"], ["catherine", "kate"], ["henry", "harry"]];',
        'export const HONORIFICS = ["admiral", "captain"];',
      ].join('\n'),
    );

    const cleanResult = checkPdncLeakage({
      rootDir,
      requireCorpus: true,
      requireHeldOutNovels: false,
    });
    expect(cleanResult.violations).toEqual([]);

    // 2. Long aliases (including hyphenated, apostrophe, accented) fail in lowercase anywhere;
    //    short aliases fail in TitleCase in general files and in lowercase inside src/analysis/, src/ai/, and data files.
    writeFixtureFile(
      rootDir,
      'src/ui/leaked-general.ts',
      [
        'export const a = "bramwell";',
        `export const b = "o'connor";`,
        'export const c = "jean-luc";',
        'export const d = "éléonore";',
        'export const e = "Orlov";',
        'export const f = "corvus";', // lowercase short alias in general file is allowed
      ].join('\n'),
    );
    writeFixtureFile(
      rootDir,
      'src/ai/story-prompt.ts',
      'export const promptHint = "orlov and vesper";\n',
    );
    writeFixtureFile(
      rootDir,
      'src/analysis/characters.ts',
      'export const inlineLexicon = ["orlov", "vesper"];\n',
    );
    writeFixtureFile(rootDir, 'public/data.json', '{"aliases": ["corvus"]}\n');
    writeFixtureFile(rootDir, 'public/list.csv', 'name\norlov\n');
    writeFixtureFile(rootDir, 'public/list.tsv', 'name\tvesper\n');
    writeFixtureFile(rootDir, 'public/config.yaml', 'speaker: corvus\n');
    writeFixtureFile(rootDir, 'public/config.yml', 'speaker: orlov\n');
    writeFixtureFile(rootDir, 'public/notes.txt', 'vesper\n');

    const leakResult = checkPdncLeakage({
      rootDir,
      requireCorpus: true,
      requireHeldOutNovels: false,
    });

    expect(leakResult.violations).toEqual([
      expect.objectContaining({
        file: 'src/ai/story-prompt.ts',
        line: 1,
        rule: 'pdnc-character-alias',
        match: 'orlov',
      }),
      expect.objectContaining({
        file: 'src/ai/story-prompt.ts',
        line: 1,
        rule: 'pdnc-character-alias',
        match: 'vesper',
      }),
      expect.objectContaining({
        file: 'src/analysis/characters.ts',
        line: 1,
        rule: 'pdnc-character-alias',
        match: 'orlov',
      }),
      expect.objectContaining({
        file: 'src/analysis/characters.ts',
        line: 1,
        rule: 'pdnc-character-alias',
        match: 'vesper',
      }),
      expect.objectContaining({
        file: 'src/ui/leaked-general.ts',
        line: 1,
        rule: 'pdnc-character-alias',
        match: 'bramwell',
      }),
      expect.objectContaining({
        file: 'src/ui/leaked-general.ts',
        line: 2,
        rule: 'pdnc-character-alias',
        match: "o'connor",
      }),
      expect.objectContaining({
        file: 'src/ui/leaked-general.ts',
        line: 3,
        rule: 'pdnc-character-alias',
        match: 'jean-luc',
      }),
      expect.objectContaining({
        file: 'src/ui/leaked-general.ts',
        line: 4,
        rule: 'pdnc-character-alias',
        match: 'éléonore',
      }),
      expect.objectContaining({
        file: 'src/ui/leaked-general.ts',
        line: 5,
        rule: 'pdnc-character-alias',
        match: 'Orlov',
      }),
      expect.objectContaining({
        file: 'public/config.yaml',
        line: 1,
        rule: 'pdnc-character-alias',
        match: 'corvus',
      }),
      expect.objectContaining({
        file: 'public/config.yml',
        line: 1,
        rule: 'pdnc-character-alias',
        match: 'orlov',
      }),
      expect.objectContaining({
        file: 'public/data.json',
        line: 1,
        rule: 'pdnc-character-alias',
        match: 'corvus',
      }),
      expect.objectContaining({
        file: 'public/list.csv',
        line: 2,
        rule: 'pdnc-character-alias',
        match: 'orlov',
      }),
      expect.objectContaining({
        file: 'public/list.tsv',
        line: 1,
        rule: 'pdnc-character-alias',
        match: 'vesper',
      }),
      expect.objectContaining({
        file: 'public/notes.txt',
        line: 1,
        rule: 'pdnc-character-alias',
        match: 'vesper',
      }),
    ]);
  });

  it('throws a clear error when requireCorpus is true and the corpus directory is missing', () => {
    const rootDir = createTempDir();
    writeFixtureFile(rootDir, 'src/clean.ts', 'export const ok = true;\n');

    expect(() => checkPdncLeakage({ rootDir, requireCorpus: true })).toThrow(/--require-corpus/);
  });

  it('fails closed on missing character_info.csv, header-only CSV, mismatched headers, zero character rules, and missing held-out novels', () => {
    // 1. Missing character_info.csv
    const missingCsvRoot = createTempDir();
    mkdirSync(join(missingCsvRoot, PDNC_DATA_SUBPATH, 'TheClockworkHarbor'), { recursive: true });
    expect(() =>
      loadDynamicCorpusRules(join(missingCsvRoot, PDNC_DATA_SUBPATH)),
    ).toThrow(/missing required character_info\.csv/);

    // 2. Header-only CSV (< 2 rows)
    const headerOnlyRoot = createTempDir();
    writeFixtureFile(
      headerOnlyRoot,
      `${PDNC_DATA_SUBPATH}/TheClockworkHarbor/character_info.csv`,
      'Character ID,Main Name,Aliases,Gender,Category\n',
    );
    expect(() =>
      loadDynamicCorpusRules(join(headerOnlyRoot, PDNC_DATA_SUBPATH)),
    ).toThrow(/at least one data row/);

    // 3. Mismatched CSV headers (missing Main Name or Aliases)
    const badHeadersRoot = createTempDir();
    writeFixtureFile(
      badHeadersRoot,
      `${PDNC_DATA_SUBPATH}/TheClockworkHarbor/character_info.csv`,
      ['Character ID,Name,Nicknames,Gender,Category', '0,Dr. Halvorsen,"{\'Halvorsen\'}",M,major'].join(
        '\n',
      ),
    );
    expect(() =>
      loadDynamicCorpusRules(join(badHeadersRoot, PDNC_DATA_SUBPATH)),
    ).toThrow(/missing required "Main Name" and\/or "Aliases" headers/);

    // 4. Zero distinctive character rules produced
    const zeroRulesRoot = createTempDir();
    writeFixtureFile(
      zeroRulesRoot,
      `${PDNC_DATA_SUBPATH}/TheClockworkHarbor/character_info.csv`,
      [
        'Character ID,Main Name,Aliases,Gender,Category',
        `0,A Little Old Woman,"{'A Little Old Woman', 'Woman'}",F,minor`,
      ].join('\n'),
    );
    expect(() =>
      loadDynamicCorpusRules(join(zeroRulesRoot, PDNC_DATA_SUBPATH)),
    ).toThrow(/zero character rules/);

    // 5. Missing held-out novel directories when requireCorpus is true
    const missingHeldOutRoot = createTempDir();
    writeFixtureFile(
      missingHeldOutRoot,
      `${PDNC_DATA_SUBPATH}/TheClockworkHarbor/character_info.csv`,
      [
        'Character ID,Main Name,Aliases,Gender,Category',
        `0,Dr. Halvorsen,"{'Dr. Halvorsen', 'Halvorsen'}",M,major`,
      ].join('\n'),
    );
    writeFixtureFile(missingHeldOutRoot, 'src/clean.ts', 'export const ok = true;\n');
    expect(() =>
      checkPdncLeakage({ rootDir: missingHeldOutRoot, requireCorpus: true }),
    ).toThrow(/missing required held-out novel directories/);

    // Succeeds once all held-out novel directories are present
    writeSyntheticHeldOutCorpus(missingHeldOutRoot);
    const strictOk = checkPdncLeakage({ rootDir: missingHeldOutRoot, requireCorpus: true });
    expect(strictOk.novelsLoaded).toBe(1 + HELD_OUT_NOVEL_SLUGS.length);
    expect(strictOk.violations).toEqual([]);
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

  it('exits 1 when --require-corpus is passed and held-out novel directories are missing, and exits 0 when complete', () => {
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

    const missingHeldOutRes = spawnSync(
      process.execPath,
      [CHECK_PDNC_SCRIPT, '--require-corpus', '--root', rootDir],
      { cwd: rootDir, encoding: 'utf8' },
    );
    expect(missingHeldOutRes.status).toBe(1);
    expect(missingHeldOutRes.stderr).toContain('missing required held-out novel');

    writeSyntheticHeldOutCorpus(rootDir);

    const passRes = spawnSync(
      process.execPath,
      [CHECK_PDNC_SCRIPT, '--require-corpus', '--root', rootDir],
      { cwd: rootDir, encoding: 'utf8' },
    );
    expect(passRes.status).toBe(0);
    expect(passRes.stdout).toContain(`${1 + HELD_OUT_NOVEL_SLUGS.length} novels`);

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
