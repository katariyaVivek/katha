import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fetchSuite, fetchSuites, validateSuitesManifest } from '../scripts/suites-fetch.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const SUITES_MANIFEST_PATH = join(REPO_ROOT, 'scripts', 'suites.json');
const GITIGNORE_PATH = join(REPO_ROOT, '.gitignore');

const GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

const tempDirs: string[] = [];

function createTempDir(prefix = 'katha-suites-fetch-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runGit(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    env: GIT_ENV,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
    .toString()
    .trim();
}

function createLocalBareRepo(): { repoPath: string; commit1: string; commit2: string } {
  const baseDir = createTempDir('katha-suites-repo-');
  const workDir = join(baseDir, 'work');
  const bareDir = join(baseDir, 'remote.git');

  mkdirSync(workDir, { recursive: true });
  runGit(workDir, ['init', '-q', '-b', 'main']);

  writeFileSync(join(workDir, 'suite.txt'), 'version 1\n');
  runGit(workDir, ['add', 'suite.txt']);
  runGit(workDir, ['commit', '-q', '-m', 'First commit']);
  const commit1 = runGit(workDir, ['rev-parse', 'HEAD']);

  writeFileSync(join(workDir, 'suite.txt'), 'version 2\n');
  runGit(workDir, ['add', 'suite.txt']);
  runGit(workDir, ['commit', '-q', '-m', 'Second commit']);
  const commit2 = runGit(workDir, ['rev-parse', 'HEAD']);

  runGit(baseDir, ['clone', '-q', '--bare', workDir, bareDir]);
  runGit(bareDir, ['config', 'uploadpack.allowAnySHA1InWant', 'true']);

  return { repoPath: bareDir, commit1, commit2 };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('scripts/suites.json manifest', () => {
  it('validates the repository manifest with all four pinned HTTPS GitHub suites', () => {
    const raw: unknown = JSON.parse(readFileSync(SUITES_MANIFEST_PATH, 'utf8'));
    const manifest = validateSuitesManifest(raw, { source: SUITES_MANIFEST_PATH });

    expect(Object.keys(manifest).sort()).toEqual([
      'daisy-accessibility',
      'litbank',
      'pdnc',
      'w3c-epub-tests',
    ]);

    for (const [name, entry] of Object.entries(manifest)) {
      expect(name).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
      expect(entry.repo).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+$/);
      expect(entry.commit).toMatch(/^[0-9a-f]{40}$/);
    }
  });
});

describe('validateSuitesManifest', () => {
  const validSha = 'a'.repeat(40);
  const validRepo = 'https://github.com/example/suite';

  it('rejects non-object and empty manifests', () => {
    for (const bad of [null, [], 'string', 42, true, {}]) {
      expect(() => validateSuitesManifest(bad)).toThrow();
    }
  });

  it.each([
    '',
    '.',
    '..',
    '../escape',
    'foo/../bar',
    'nested/suite',
    'nested\\suite',
    'bad\nsuite',
    'bad\0suite',
    '-leading-dash',
    'suite with spaces',
  ])('rejects unsafe suite name %j', (badName) => {
    expect(() =>
      validateSuitesManifest({ [badName]: { repo: validRepo, commit: validSha } }),
    ).toThrow(/invalid suite name/i);
  });

  it('rejects non-object suite entries', () => {
    for (const badEntry of [null, [], 'https://github.com/example/suite', 123]) {
      expect(() => validateSuitesManifest({ demo: badEntry })).toThrow(/plain object/i);
    }
  });

  it.each([
    'http://github.com/example/suite',
    'git://github.com/example/suite.git',
    'ssh://git@github.com/example/suite.git',
    'file:///tmp/local-suite',
    '/tmp/local-suite',
    './relative-suite',
    '--upload-pack=evil',
    '',
    '   ',
  ])('rejects non-HTTPS repo URL %j in default mode', (badRepo) => {
    expect(() =>
      validateSuitesManifest({ demo: { repo: badRepo, commit: validSha } }),
    ).toThrow();
  });

  it('allows local paths and file:// URLs only when allowLocalRepos is true', () => {
    const manifest = validateSuitesManifest(
      {
        localPath: { repo: '/tmp/local-suite', commit: validSha },
        fileUrl: { repo: 'file:///tmp/local-suite', commit: validSha },
        httpsUrl: { repo: validRepo, commit: validSha },
      },
      { allowLocalRepos: true },
    );

    expect(manifest.localPath?.repo).toBe('/tmp/local-suite');
    expect(manifest.fileUrl?.repo).toBe('file:///tmp/local-suite');
    expect(manifest.httpsUrl?.repo).toBe(validRepo);

    expect(() =>
      validateSuitesManifest(
        { bad: { repo: 'http://example.com/suite', commit: validSha } },
        { allowLocalRepos: true },
      ),
    ).toThrow();
  });

  it.each([
    '',
    'main',
    'a'.repeat(39),
    'a'.repeat(41),
    'A'.repeat(40),
    'g'.repeat(40),
    '1234567890abcdef1234567890abcdef1234567 ',
  ])('rejects invalid or short commit SHA %j', (badCommit) => {
    expect(() =>
      validateSuitesManifest({ demo: { repo: validRepo, commit: badCommit } }),
    ).toThrow(/40-character lowercase hex/i);
  });
});

describe('fetchSuites and fetchSuite (offline local bare repo)', () => {
  it('fetches initial commit, skips idempotently, and updates when pinned commit changes', () => {
    const { repoPath, commit1, commit2 } = createLocalBareRepo();
    const workspace = createTempDir();
    const manifestPath = join(workspace, 'suites.json');
    const suitesDir = join(workspace, '.suites');
    const logs: string[] = [];

    writeFileSync(
      manifestPath,
      JSON.stringify({ demo: { repo: repoPath, commit: commit1 } }, null, 2) + '\n',
    );

    const firstRun = fetchSuites({
      manifestPath,
      suitesDir,
      logger: (msg) => logs.push(msg),
      allowLocalRepos: true,
    });

    expect(firstRun).toEqual([
      { name: 'demo', dir: resolve(suitesDir, 'demo'), commit: commit1, status: 'fetched' },
    ]);
    expect(readFileSync(join(suitesDir, 'demo', 'suite.txt'), 'utf8')).toBe('version 1\n');
    expect(runGit(join(suitesDir, 'demo'), ['rev-parse', 'HEAD'])).toBe(commit1);
    expect(logs.at(-1)).toBe(`demo: fetched ${commit1.slice(0, 12)}`);

    const secondRun = fetchSuites({
      manifestPath,
      suitesDir,
      logger: (msg) => logs.push(msg),
      allowLocalRepos: true,
    });

    expect(secondRun).toEqual([
      { name: 'demo', dir: resolve(suitesDir, 'demo'), commit: commit1, status: 'skipped' },
    ]);
    expect(logs.at(-1)).toBe(`demo: already at ${commit1.slice(0, 12)}`);

    writeFileSync(
      manifestPath,
      JSON.stringify({ demo: { repo: repoPath, commit: commit2 } }, null, 2) + '\n',
    );

    const thirdRun = fetchSuites({
      manifestPath,
      suitesDir,
      logger: (msg) => logs.push(msg),
      allowLocalRepos: true,
    });

    expect(thirdRun).toEqual([
      { name: 'demo', dir: resolve(suitesDir, 'demo'), commit: commit2, status: 'fetched' },
    ]);
    expect(readFileSync(join(suitesDir, 'demo', 'suite.txt'), 'utf8')).toBe('version 2\n');
    expect(runGit(join(suitesDir, 'demo'), ['rev-parse', 'HEAD'])).toBe(commit2);
    expect(logs.at(-1)).toBe(`demo: fetched ${commit2.slice(0, 12)}`);
  });

  it('recovers cleanly from an empty .git directory left by an interrupted fetch', () => {
    const { repoPath, commit1 } = createLocalBareRepo();
    const workspace = createTempDir();
    const suitesDir = join(workspace, '.suites');
    const brokenSuiteDir = join(suitesDir, 'demo');
    const logs: string[] = [];

    mkdirSync(brokenSuiteDir, { recursive: true });
    runGit(brokenSuiteDir, ['init', '-q']);

    const result = fetchSuite(
      'demo',
      { repo: repoPath, commit: commit1 },
      { suitesDir, logger: (msg) => logs.push(msg), allowLocalRepos: true },
    );

    expect(result).toEqual({
      name: 'demo',
      dir: resolve(suitesDir, 'demo'),
      commit: commit1,
      status: 'fetched',
    });
    expect(readFileSync(join(brokenSuiteDir, 'suite.txt'), 'utf8')).toBe('version 1\n');
    expect(runGit(brokenSuiteDir, ['rev-parse', 'HEAD'])).toBe(commit1);
    expect(logs).toEqual([`demo: fetched ${commit1.slice(0, 12)}`]);
  });

  it('fails fast when manifest file is missing or contains invalid JSON', () => {
    const workspace = createTempDir();
    const suitesDir = join(workspace, '.suites');

    expect(() =>
      fetchSuites({
        manifestPath: join(workspace, 'missing.json'),
        suitesDir,
        allowLocalRepos: true,
      }),
    ).toThrow(/file not found/i);

    const badJsonPath = join(workspace, 'bad.json');
    writeFileSync(badJsonPath, '{ not valid json');
    expect(() =>
      fetchSuites({ manifestPath: badJsonPath, suitesDir, allowLocalRepos: true }),
    ).toThrow(/invalid JSON/i);
  });
});

describe('.gitignore harness exclusions', () => {
  it('ignores .suites/, .scores/, and scores/latest.json', () => {
    const lines = readFileSync(GITIGNORE_PATH, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));

    expect(lines).toContain('.suites/');
    expect(lines).toContain('.scores/');
    expect(lines).toContain('scores/latest.json');
  });
});
