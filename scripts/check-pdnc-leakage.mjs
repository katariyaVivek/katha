// Guards against PDNC and held-out novel leakage in Katha's code and tests
// (docs/TEST_SUITES.md). Runs offline by default (checking held-out slugs,
// programmatically derived titles, and unauthorized .suites/pdnc references)
// and dynamically loads all PDNC novel directories and character metadata when
// .suites/pdnc/data/ is present or when --require-corpus is passed.
// Uses Node 22 built-in modules only.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const HELD_OUT_NOVEL_SLUGS = Object.freeze([
  'AnneOfGreenGables',
  'PrideAndPrejudice',
  'TheSignOfTheFour',
]);

export const DEFAULT_SCAN_DIRS = Object.freeze(['src', 'test', 'e2e']);

export const DEFAULT_EXCLUDED_PATHS = Object.freeze([
  'src/scores/',
  'test/scores/',
  'e2e/scores/',
]);

export const DEFAULT_CORPUS_DIR = '.suites/pdnc/data';

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.bmp',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.zip',
  '.epub',
  '.pdf',
  '.wasm',
  '.mp3',
  '.mp4',
  '.ogg',
  '.wav',
]);

const HONORIFICS = new Set([
  'mr',
  'mrs',
  'ms',
  'miss',
  'dr',
  'prof',
  'professor',
  'sir',
  'lady',
  'lord',
  'capt',
  'captain',
  'col',
  'colonel',
  'maj',
  'major',
  'gen',
  'general',
  'lt',
  'lieutenant',
  'sgt',
  'sergeant',
  'rev',
  'reverend',
  'fr',
  'father',
  'mother',
  'sister',
  'brother',
  'uncle',
  'aunt',
  'cousin',
  'king',
  'queen',
  'prince',
  'princess',
  'duke',
  'duchess',
  'count',
  'countess',
  'baron',
  'baroness',
  'judge',
  'inspector',
  'doctor',
  'master',
  'mistress',
  'madam',
  'madame',
  'monsieur',
  'mademoiselle',
  'signor',
  'signora',
  'herr',
  'frau',
  'st',
  'saint',
]);

const GENERIC_DETERMINERS = new Set([
  'a',
  'an',
  'the',
  'some',
  'another',
  'other',
  'my',
  'his',
  'her',
  'our',
  'their',
  'your',
  'one',
  'two',
  'three',
  'four',
  'five',
  'first',
  'second',
  'third',
  'both',
  'all',
  'several',
  'many',
  'various',
  'each',
  'every',
  'old',
  'young',
  'little',
  'big',
  'tall',
  'short',
  'poor',
  'rich',
  'good',
  'bad',
  'new',
  'unknown',
  'unnamed',
]);

const GENERIC_ROLE_WORDS = new Set([
  'man',
  'men',
  'woman',
  'women',
  'boy',
  'boys',
  'girl',
  'girls',
  'child',
  'children',
  'baby',
  'person',
  'people',
  'crowd',
  'voice',
  'voices',
  'stranger',
  'narrator',
  'author',
  'reader',
  'speaker',
  'listener',
  'servant',
  'servants',
  'maid',
  'butler',
  'footman',
  'coachman',
  'driver',
  'guard',
  'clerk',
  'waiter',
  'porter',
  'gardener',
  'housekeeper',
  'governess',
  'clergyman',
  'archdeacon',
  'constable',
  'policeman',
  'detective',
  'solicitor',
  'barrister',
  'physician',
  'apothecary',
  'innkeeper',
  'landlord',
  'landlady',
  'shopkeeper',
  'merchant',
  'sailor',
  'soldier',
  'officer',
  'student',
  'teacher',
  'scholar',
  'painter',
  'sculptor',
  'musician',
  'dancer',
  'actress',
  'actor',
  'director',
  'manager',
  'cashier',
  'printer',
  'builder',
  'friend',
  'friends',
  'neighbor',
  'neighbour',
  'partner',
  'companion',
  'assistant',
  'attendant',
  'messenger',
  'watchman',
  'workman',
  'workmen',
  'parent',
  'parents',
  'son',
  'daughter',
  'husband',
  'wife',
  'grandmother',
  'grandfather',
  'nephew',
  'niece',
  'gentleman',
  'gentlemen',
  'fellow',
  'creature',
  'figure',
  'someone',
  'somebody',
  'anyone',
  'anybody',
  'everyone',
  'everybody',
  'nobody',
  'nothing',
  'everything',
  'english',
  'american',
  'british',
  'french',
  'german',
  'italian',
  'spanish',
  'russian',
  'indian',
  'chinese',
  'japanese',
  'london',
  'england',
  'america',
  'france',
  'germany',
  'christian',
  'morning',
  'evening',
  'afternoon',
  'midnight',
  'yesterday',
  'tomorrow',
  'january',
  'february',
  'march',
  'april',
  'august',
  'september',
  'october',
  'november',
  'december',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
  'chapter',
  'section',
  'paragraph',
  'sentence',
  'character',
  'dialogue',
  'quotation',
  'library',
  'catalog',
  'archive',
  'document',
  'content',
  'default',
  'primary',
  'secondary',
  'special',
  'private',
  'public',
  'current',
  'previous',
  'forward',
  'reverse',
  'success',
  'failure',
  'warning',
  'message',
  'summary',
  'details',
  'context',
  'history',
  'session',
  'storage',
  'network',
  'request',
  'response',
  'headers',
  'cookies',
  'browser',
  'desktop',
  'windows',
  'android',
  'firefox',
  'chromium',
  'playwright',
  'package',
  'version',
  'license',
  'modules',
  'scripts',
  'testing',
  'fixtures',
  'helpers',
  'support',
  'utility',
  'handler',
  'factory',
  'adapter',
  'wrapper',
  'service',
  'provider',
  'consumer',
  'observer',
  'iterator',
  'generator',
  'promise',
  'boolean',
  'integer',
  'decimal',
  'strings',
  'numbers',
  'objects',
  'records',
  'entries',
  'columns',
  'footers',
  'margins',
  'padding',
  'borders',
  'outline',
  'display',
  'visible',
  'enabled',
  'checked',
  'selected',
  'focused',
  'pressed',
  'expanded',
  'loading',
  'pending',
  'running',
  'stopped',
  'closing',
  'opening',
  'reading',
  'writing',
  'missing',
  'invalid',
  'unknown',
  'blocked',
  'allowed',
  'skipped',
  'matched',
  'updated',
  'created',
  'deleted',
  'removed',
  'changed',
  'applied',
  'scanned',
  'cleared',
  'cleaned',
  'scrubbed',
  'persuasion',
  'fortune',
  'destiny',
  'justice',
  'liberty',
  'victory',
  'harmony',
  'mystery',
  'tragedy',
  'comedy',
  'romance',
  'passion',
  'courage',
  'patience',
  'prudence',
  'charity',
  'modesty',
]);

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeToken(token) {
  return token.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '').toLowerCase();
}

function toPosixPath(filePath) {
  return filePath.replace(/\\/g, '/');
}

function buildPhrasePattern(phrase) {
  const parts = phrase.trim().split(/\s+/).map(escapeRegExp);
  return `(?<![A-Za-z0-9_])${parts.join('\\s+')}(?![A-Za-z0-9_])`;
}

export function slugToTitle(slug) {
  return String(slug)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .trim();
}

export function parseCsv(content) {
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

export function parseAliasesField(raw) {
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];

  const isContainer =
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'));

  if (!isContainer) {
    return [trimmed];
  }

  const aliases = [];
  let i = 1;
  const end = trimmed.length - 1;

  while (i < end) {
    const ch = trimmed[i];
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      let value = '';
      while (i < end) {
        const cur = trimmed[i];
        if (cur === '\\' && i + 1 < end) {
          value += trimmed[i + 1];
          i += 2;
        } else if (cur === quote) {
          i += 1;
          break;
        } else {
          value += cur;
          i += 1;
        }
      }
      const cleaned = value.trim();
      if (cleaned) aliases.push(cleaned);
    } else {
      i += 1;
    }
  }

  return aliases;
}

export function isDistinctiveMultiWordName(rawName) {
  const cleaned = String(rawName).trim().replace(/\s+/g, ' ');
  if (cleaned.length < 6) return false;
  if (/[()[\]/?]/.test(cleaned)) return false;

  const tokens = cleaned.split(' ');
  if (tokens.length < 2) return false;

  const firstNorm = normalizeToken(tokens[0]);
  if (!firstNorm || GENERIC_DETERMINERS.has(firstNorm)) return false;

  let index = 0;
  while (index < tokens.length && HONORIFICS.has(normalizeToken(tokens[index]))) {
    index += 1;
  }

  const remaining = tokens.slice(index);
  if (remaining.length === 0) return false;

  return remaining.some((token) => {
    const stripped = token.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
    if (stripped.length < 3 || !/^[A-Z]/.test(stripped)) return false;
    const norm = stripped.toLowerCase();
    return !HONORIFICS.has(norm) && !GENERIC_ROLE_WORDS.has(norm) && !GENERIC_DETERMINERS.has(norm);
  });
}

export function isDistinctiveSingleWordAlias(rawName) {
  const cleaned = String(rawName).trim();
  if (!/^[A-Z][a-z]{6,}$/.test(cleaned)) return false;
  const norm = cleaned.toLowerCase();
  return !HONORIFICS.has(norm) && !GENERIC_ROLE_WORDS.has(norm) && !GENERIC_DETERMINERS.has(norm);
}

export function buildOfflineRules() {
  const rules = [];

  for (const slug of HELD_OUT_NOVEL_SLUGS) {
    rules.push({
      rule: 'held-out-slug',
      identifier: slug,
      patternSource: escapeRegExp(slug),
      flags: 'i',
      regex: new RegExp(escapeRegExp(slug), 'i'),
    });

    const title = slugToTitle(slug);
    const titlePattern = buildPhrasePattern(title);
    rules.push({
      rule: 'held-out-title',
      identifier: title,
      patternSource: titlePattern,
      flags: 'i',
      regex: new RegExp(titlePattern, 'i'),
    });
  }

  const pdncPathPattern = '\\.suites[/\\\\]pdnc\\b';
  rules.push({
    rule: 'pdnc-path',
    identifier: '.suites/pdnc',
    patternSource: pdncPathPattern,
    flags: 'i',
    regex: new RegExp(pdncPathPattern, 'i'),
  });

  return rules;
}

export function loadDynamicCorpusRules(corpusDataDir) {
  if (!existsSync(corpusDataDir) || !statSync(corpusDataDir).isDirectory()) {
    throw new Error(`PDNC corpus directory not found: ${corpusDataDir}`);
  }

  const entries = readdirSync(corpusDataDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort();

  if (entries.length === 0) {
    throw new Error(`PDNC corpus directory contains no novel directories: ${corpusDataDir}`);
  }

  const heldOutLower = new Set(HELD_OUT_NOVEL_SLUGS.map((s) => s.toLowerCase()));
  const seenKeys = new Set();
  const rules = [];

  function addRule(rule, identifier, patternSource, flags, novel) {
    const key = `${rule}:${flags}:${identifier.toLowerCase()}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    rules.push({
      rule,
      identifier,
      patternSource,
      flags,
      regex: new RegExp(patternSource, flags),
      novel,
    });
  }

  for (const slug of entries) {
    const derivedTitle = slugToTitle(slug);
    const titleWords = derivedTitle.split(/\s+/).filter(Boolean);

    // Multi-word PascalCase slugs and titles (skip single-word titles to avoid false positives)
    if (titleWords.length >= 2 && !heldOutLower.has(slug.toLowerCase())) {
      const slugPattern = `(?<![A-Za-z0-9_])${escapeRegExp(slug)}(?![A-Za-z0-9_])`;
      addRule('pdnc-novel-slug', slug, slugPattern, 'i', slug);

      const titlePattern = buildPhrasePattern(derivedTitle);
      addRule('pdnc-novel-title', derivedTitle, titlePattern, 'i', slug);
    }

    const csvPath = join(corpusDataDir, slug, 'character_info.csv');
    if (!existsSync(csvPath)) continue;

    const rows = parseCsv(readFileSync(csvPath, 'utf8'));
    if (rows.length < 2) continue;

    const headers = rows[0].map((h) => h.trim().toLowerCase());
    const mainNameIdx = headers.indexOf('main name');
    const aliasesIdx = headers.indexOf('aliases');

    for (let r = 1; r < rows.length; r += 1) {
      const row = rows[r];
      const candidates = [];
      if (mainNameIdx >= 0 && row[mainNameIdx]) {
        candidates.push(row[mainNameIdx]);
      }
      if (aliasesIdx >= 0 && row[aliasesIdx]) {
        candidates.push(...parseAliasesField(row[aliasesIdx]));
      }

      for (const rawCandidate of candidates) {
        const cleaned = rawCandidate.trim().replace(/\s+/g, ' ');
        if (!cleaned) continue;

        if (cleaned.includes(' ')) {
          if (isDistinctiveMultiWordName(cleaned)) {
            addRule('pdnc-character-name', cleaned, buildPhrasePattern(cleaned), 'i', slug);
          }
        } else if (isDistinctiveSingleWordAlias(cleaned)) {
          addRule('pdnc-character-alias', cleaned, buildPhrasePattern(cleaned), '', slug);
        }
      }
    }
  }

  return { novelsLoaded: entries.length, rules };
}

function buildPrefilterChunks(rules, chunkSize = 80) {
  const byFlags = new Map();
  for (const rule of rules) {
    const list = byFlags.get(rule.flags) ?? [];
    list.push(rule);
    byFlags.set(rule.flags, list);
  }

  const chunks = [];
  for (const [flags, group] of byFlags.entries()) {
    for (let i = 0; i < group.length; i += chunkSize) {
      const slice = group.slice(i, i + chunkSize);
      const combined = slice.map((r) => `(?:${r.patternSource})`).join('|');
      chunks.push({
        regex: new RegExp(combined, flags),
        rules: slice,
      });
    }
  }
  return chunks;
}

function isExcluded(relativePosixPath, excludedPrefixes) {
  for (const prefix of excludedPrefixes) {
    const normalized = toPosixPath(prefix);
    if (normalized.endsWith('/')) {
      if (relativePosixPath.startsWith(normalized)) return true;
    } else if (
      relativePosixPath === normalized ||
      relativePosixPath.startsWith(`${normalized}/`)
    ) {
      return true;
    }
  }
  return false;
}

function collectFiles(rootDir, scanDirs, excludedPaths) {
  const files = [];

  function walk(absDir) {
    const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const absPath = join(absDir, entry.name);
      const relPosix = toPosixPath(relative(rootDir, absPath));
      if (isExcluded(relPosix, excludedPaths)) continue;

      if (entry.isDirectory()) {
        walk(absPath);
      } else if (entry.isFile()) {
        if (BINARY_EXTENSIONS.has(extname(entry.name).toLowerCase())) continue;
        files.push({ absPath, relPosix });
      }
    }
  }

  for (const dir of scanDirs) {
    const absDir = resolve(rootDir, dir);
    if (!existsSync(absDir) || !statSync(absDir).isDirectory()) continue;
    walk(absDir);
  }

  return files;
}

export function checkPdncLeakage(options = {}) {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  const scanDirs = options.scanDirs ?? DEFAULT_SCAN_DIRS;
  const excludedPaths = options.excludedPaths ?? DEFAULT_EXCLUDED_PATHS;
  const corpusDir = resolve(rootDir, options.corpusDir ?? DEFAULT_CORPUS_DIR);
  const requireCorpus = options.requireCorpus === true;

  const rules = [...buildOfflineRules()];
  let novelsLoaded = 0;
  let corpusScanned = false;

  const hasCorpus = existsSync(corpusDir) && statSync(corpusDir).isDirectory();
  if (requireCorpus && !hasCorpus) {
    throw new Error(
      `PDNC corpus required (--require-corpus) but not found at ${corpusDir}. Run "npm run suites:fetch" first.`,
    );
  }

  if (hasCorpus) {
    const loaded = loadDynamicCorpusRules(corpusDir);
    novelsLoaded = loaded.novelsLoaded;
    corpusScanned = true;
    rules.push(...loaded.rules);
  }

  const files = collectFiles(rootDir, scanDirs, excludedPaths);
  const prefilterChunks = buildPrefilterChunks(rules);
  const violations = [];

  for (const { absPath, relPosix } of files) {
    const buffer = readFileSync(absPath);
    if (buffer.includes(0)) continue; // skip binary files
    const content = buffer.toString('utf8');

    const matchedRules = [];
    for (const chunk of prefilterChunks) {
      if (chunk.regex.test(content)) {
        matchedRules.push(...chunk.rules);
      }
    }
    if (matchedRules.length === 0) continue;

    const lines = content.split(/\r?\n/);
    const seenLineHits = new Set();

    for (let idx = 0; idx < lines.length; idx += 1) {
      const lineText = lines[idx];
      for (const rule of matchedRules) {
        const match = rule.regex.exec(lineText);
        if (!match) continue;
        const hitKey = `${idx + 1}:${rule.rule}:${match[0].toLowerCase()}`;
        if (seenLineHits.has(hitKey)) continue;
        seenLineHits.add(hitKey);

        const violation = {
          file: relPosix,
          line: idx + 1,
          rule: rule.rule,
          identifier: rule.identifier,
          match: match[0],
        };
        if (rule.novel !== undefined) {
          violation.novel = rule.novel;
        }
        violations.push(violation);
      }
    }
  }

  return {
    filesScanned: files.length,
    novelsLoaded,
    corpusScanned,
    rulesApplied: rules.length,
    violations,
  };
}

export function formatViolation(violation) {
  const novelSuffix = violation.novel ? ` (novel=${violation.novel})` : '';
  return `FAIL ${violation.file}:${violation.line} [${violation.rule}] matched "${violation.match}"${novelSuffix}`;
}

function parseCliArgs(argv) {
  const parsed = { requireCorpus: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--require-corpus') {
      parsed.requireCorpus = true;
    } else if (arg === '--root') {
      const value = argv[i + 1];
      if (!value) throw new Error('--root requires a directory argument');
      parsed.rootDir = value;
      i += 1;
    } else if (arg === '--corpus') {
      const value = argv[i + 1];
      if (!value) throw new Error('--corpus requires a directory argument');
      parsed.corpusDir = value;
      i += 1;
    } else {
      throw new Error(
        `Unknown argument "${arg}". Usage: node scripts/check-pdnc-leakage.mjs [--require-corpus] [--root <dir>] [--corpus <dir>]`,
      );
    }
  }
  return parsed;
}

function main() {
  const options = parseCliArgs(process.argv.slice(2));
  const result = checkPdncLeakage(options);

  if (result.violations.length > 0) {
    for (const violation of result.violations) {
      console.error(formatViolation(violation));
    }
    console.error(
      `PDNC leakage check failed: ${result.violations.length} violation(s) across ${result.filesScanned} scanned file(s).`,
    );
    process.exit(1);
  }

  const modeSummary = result.corpusScanned
    ? `offline + dynamic corpus (${result.novelsLoaded} novels, ${result.rulesApplied} rules)`
    : `offline (${result.rulesApplied} rules)`;
  console.log(`ok: scanned ${result.filesScanned} files in ${modeSummary}, 0 violations`);
}

const isEntryPoint =
  typeof process.argv[1] === 'string' &&
  existsSync(process.argv[1]) &&
  pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;

if (isEntryPoint) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
