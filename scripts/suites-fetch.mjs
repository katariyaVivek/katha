// Downloads each outside test suite at its pinned commit into .suites/<name>/.
// Suites are listed in scripts/suites.json; see docs/TEST_SUITES.md. Never commit .suites/.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_MANIFEST_PATH = fileURLToPath(new URL('./suites.json', import.meta.url));
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/;
const SAFE_SUITE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const URL_SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;

function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validateSuiteName(name, source) {
  if (
    typeof name !== 'string' ||
    name.length === 0 ||
    name === '.' ||
    name === '..' ||
    name.includes('..') ||
    name.includes('/') ||
    name.includes('\\') ||
    CONTROL_CHAR_RE.test(name) ||
    !SAFE_SUITE_NAME_RE.test(name)
  ) {
    throw new Error(
      `${source}: invalid suite name ${JSON.stringify(name)} (must match ${SAFE_SUITE_NAME_RE} without "..", slashes, or control characters)`,
    );
  }
}

function validateSuiteRepo(name, repo, source, allowLocalRepos) {
  if (
    typeof repo !== 'string' ||
    repo.length === 0 ||
    repo.trim() !== repo ||
    CONTROL_CHAR_RE.test(repo) ||
    repo.startsWith('-')
  ) {
    throw new Error(`${source}: suite "${name}" has an invalid "repo" value`);
  }

  const hasScheme = URL_SCHEME_RE.test(repo);
  if (!allowLocalRepos) {
    let parsed;
    try {
      parsed = new URL(repo);
    } catch {
      throw new Error(`${source}: suite "${name}" must use an https:// "repo" URL`);
    }
    if (parsed.protocol !== 'https:' || parsed.hostname.length === 0) {
      throw new Error(`${source}: suite "${name}" must use an https:// "repo" URL`);
    }
    return;
  }

  if (hasScheme) {
    let parsed;
    try {
      parsed = new URL(repo);
    } catch {
      throw new Error(`${source}: suite "${name}" has a malformed "repo" URL`);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'file:') {
      throw new Error(`${source}: suite "${name}" must use an https:// URL or local path`);
    }
    if (parsed.protocol === 'https:' && parsed.hostname.length === 0) {
      throw new Error(`${source}: suite "${name}" must use a valid https:// "repo" URL`);
    }
  }
}

function validateSuiteEntry(name, entry, source, allowLocalRepos) {
  validateSuiteName(name, source);
  if (!isPlainObject(entry)) {
    throw new Error(`${source}: suite "${name}" must be a plain object with "repo" and "commit"`);
  }
  validateSuiteRepo(name, entry.repo, source, allowLocalRepos);
  if (typeof entry.commit !== 'string' || !COMMIT_SHA_RE.test(entry.commit)) {
    throw new Error(
      `${source}: suite "${name}" must have a 40-character lowercase hex "commit" SHA`,
    );
  }
  return { repo: entry.repo, commit: entry.commit };
}

export function validateSuitesManifest(
  manifest,
  { source = 'scripts/suites.json', allowLocalRepos = false } = {},
) {
  if (!isPlainObject(manifest)) {
    throw new Error(`${source}: expected a plain JSON object`);
  }
  const entries = Object.entries(manifest);
  if (entries.length === 0) {
    throw new Error(`${source}: manifest must define at least one suite`);
  }
  const validated = {};
  for (const [name, entry] of entries) {
    validated[name] = validateSuiteEntry(name, entry, source, allowLocalRepos);
  }
  return validated;
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim();
}

function getHeadCommit(cwd) {
  try {
    return execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
      .toString()
      .trim();
  } catch {
    return null;
  }
}

function resolveSuiteDir(suitesDir, name) {
  const resolvedRoot = resolve(suitesDir);
  const resolvedDir = resolve(resolvedRoot, name);
  const rel = relative(resolvedRoot, resolvedDir);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || rel.includes('/') || rel.includes('\\')) {
    throw new Error(`Suite "${name}" resolves outside suites directory "${suitesDir}"`);
  }
  return resolvedDir;
}

export function fetchSuite(
  name,
  entry,
  { suitesDir = '.suites', logger = console.log, allowLocalRepos = false } = {},
) {
  const { repo, commit } = validateSuiteEntry(name, entry, `suite "${name}"`, allowLocalRepos);
  const dir = resolveSuiteDir(suitesDir, name);
  const gitDir = join(dir, '.git');

  if (existsSync(gitDir) && getHeadCommit(dir) === commit) {
    logger(`${name}: already at ${commit.slice(0, 12)}`);
    return { name, dir, commit, status: 'skipped' };
  }

  mkdirSync(dir, { recursive: true });
  if (!existsSync(gitDir)) {
    git(dir, 'init', '-q');
  }
  git(dir, 'fetch', '-q', '--depth', '1', repo, commit);
  git(dir, 'checkout', '-q', '--force', 'FETCH_HEAD');

  const actualCommit = getHeadCommit(dir);
  if (actualCommit !== commit) {
    throw new Error(
      `${name}: expected HEAD to be ${commit} after checkout, got ${actualCommit ?? 'none'}`,
    );
  }

  logger(`${name}: fetched ${commit.slice(0, 12)}`);
  return { name, dir, commit, status: 'fetched' };
}

export function fetchSuites({
  manifestPath = DEFAULT_MANIFEST_PATH,
  suitesDir = '.suites',
  logger = console.log,
  allowLocalRepos = false,
} = {}) {
  if (!existsSync(manifestPath)) {
    throw new Error(`${manifestPath}: file not found`);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    throw new Error(
      `${manifestPath}: invalid JSON (${err instanceof Error ? err.message : String(err)})`,
    );
  }

  const suites = validateSuitesManifest(parsed, { source: manifestPath, allowLocalRepos });
  mkdirSync(suitesDir, { recursive: true });

  const results = [];
  for (const [name, entry] of Object.entries(suites)) {
    results.push(fetchSuite(name, entry, { suitesDir, logger, allowLocalRepos }));
  }
  return results;
}

const isEntryPoint =
  typeof process.argv[1] === 'string' &&
  existsSync(process.argv[1]) &&
  pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;

if (isEntryPoint) {
  try {
    fetchSuites();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

