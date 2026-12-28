import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const SCORES_SCRIPT = join(REPO_ROOT, 'scripts', 'scores.mjs');
const CHECK_SCORES_SCRIPT = join(REPO_ROOT, 'scripts', 'check-scores.mjs');
const SCHEMA_MODULE = join(REPO_ROOT, 'scripts', 'score-schema.mjs');

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'katha-scores-test-'));
  tempDirs.push(dir);
  return dir;
}

function writeText(dir: string, relPath: string, content: string): void {
  const fullPath = join(dir, relPath);
  mkdirSync(resolve(fullPath, '..'), { recursive: true });
  writeFileSync(fullPath, content);
}

function writeJson(dir: string, relPath: string, value: unknown): void {
  writeText(dir, relPath, JSON.stringify(value, null, 2) + '\n');
}

function runNode(
  scriptPath: string,
  cwd: string,
  args: string[] = [],
  envOverrides: Record<string, string> = {},
) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...envOverrides },
  });
}

function initGitRepoWithBaseline(dir: string, baseline: unknown): void {
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, env: gitEnv, stdio: 'ignore' });
  writeJson(dir, 'scores/baseline.json', baseline);
  execFileSync('git', ['add', 'scores/baseline.json'], { cwd: dir, env: gitEnv, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'Initial baseline'], { cwd: dir, env: gitEnv, stdio: 'ignore' });
  execFileSync('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], {
    cwd: dir,
    env: gitEnv,
    stdio: 'ignore',
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('score-schema validation', () => {
  it('rejects non-finite numbers NaN, Infinity, and -Infinity', () => {
    const script = `
      import { validateScoreMap } from ${JSON.stringify(SCHEMA_MODULE)};
      for (const bad of [NaN, Infinity, -Infinity, null, '1', true]) {
        let threw = false;
        try {
          validateScoreMap({ m: { value: bad, better: 'higher' } }, 'test');
        } catch {
          threw = true;
        }
        if (!threw) process.exit(2);
      }
    `;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
    });
    expect(res.status).toBe(0);
  });

  it('evaluates isBetter with EPSILON tolerance for higher and lower directions', () => {
    const script = `
      import assert from 'node:assert/strict';
      import { isBetter, isWorse } from ${JSON.stringify(SCHEMA_MODULE)};

      assert.equal(isBetter(0.85, 0.8, 'higher'), true);
      assert.equal(isBetter(0.8, 0.8, 'higher'), false);
      assert.equal(isBetter(0.8 + 5e-10, 0.8, 'higher'), false);
      assert.equal(isBetter(0.8 + 1e-8, 0.8, 'higher'), true);
      assert.equal(isBetter(0.75, 0.8, 'higher'), false);

      assert.equal(isBetter(1, 2, 'lower'), true);
      assert.equal(isBetter(2, 2, 'lower'), false);
      assert.equal(isBetter(2 - 5e-10, 2, 'lower'), false);
      assert.equal(isBetter(2 - 1e-8, 2, 'lower'), true);
      assert.equal(isBetter(3, 2, 'lower'), false);

      assert.equal(isWorse(0.8 - 5e-10, 0.8, 'higher'), false);
      assert.equal(isWorse(2 + 5e-10, 2, 'lower'), false);
    `;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
    });
    expect(res.status).toBe(0);
  });
});

describe('scripts/scores.mjs', () => {
  it('merges valid .scores/*.json files into scores/latest.json', () => {
    const dir = createTempDir();
    writeJson(dir, '.scores/a.json', { 'w3c.passRate': { value: 0.75, better: 'higher' } });
    writeJson(dir, '.scores/b.json', { 'axe.violations': { value: 0, better: 'lower' } });

    const res = runNode(SCORES_SCRIPT, dir);
    expect(res.status).toBe(0);

    const latest = JSON.parse(readFileSync(join(dir, 'scores/latest.json'), 'utf8'));
    expect(latest).toEqual({
      'w3c.passRate': { value: 0.75, better: 'higher' },
      'axe.violations': { value: 0, better: 'lower' },
    });
  });

  it('writes empty object when .scores directory does not exist', () => {
    const dir = createTempDir();
    const res = runNode(SCORES_SCRIPT, dir);
    expect(res.status).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'scores/latest.json'), 'utf8'))).toEqual({});
  });

  it.each([
    ['array payload', '[]'],
    ['null payload', 'null'],
    ['primitive payload', '42'],
    ['raw NaN in JSON', '{"m": {"value": NaN, "better": "higher"}}'],
    ['raw Infinity in JSON', '{"m": {"value": Infinity, "better": "higher"}}'],
    ['null value', '{"m": {"value": null, "better": "lower"}}'],
    ['invalid better string', '{"m": {"value": 1, "better": "low"}}'],
    ['non-object metric entry', '{"m": 1}'],
  ])('exits non-zero on %s', (_label, payload) => {
    const dir = createTempDir();
    writeText(dir, '.scores/bad.json', payload);

    const res = runNode(SCORES_SCRIPT, dir);
    expect(res.status).not.toBe(0);
    expect(res.stderr).not.toBe('');
  });

  it('exits non-zero on duplicate metrics across files', () => {
    const dir = createTempDir();
    writeJson(dir, '.scores/a.json', { m: { value: 1, better: 'higher' } });
    writeJson(dir, '.scores/b.json', { m: { value: 2, better: 'higher' } });

    const res = runNode(SCORES_SCRIPT, dir);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('two score files');
  });

  it('--clean deletes .scores/*.json without touching non-JSON files or scores/latest.json', () => {
    const dir = createTempDir();
    writeJson(dir, '.scores/a.json', { 'w3c.passRate': { value: 0.75, better: 'higher' } });
    writeJson(dir, '.scores/b.json', { 'axe.violations': { value: 0, better: 'lower' } });
    writeText(dir, '.scores/notes.txt', 'keep me\n');
    writeText(dir, 'outside.json', '{"keep": true}\n');
    writeJson(dir, 'scores/latest.json', { 'axe.violations': { value: 0, better: 'lower' } });

    const res = runNode(SCORES_SCRIPT, dir, ['--clean']);
    expect(res.status).toBe(0);
    expect(existsSync(join(dir, '.scores/a.json'))).toBe(false);
    expect(existsSync(join(dir, '.scores/b.json'))).toBe(false);
    expect(readFileSync(join(dir, '.scores/notes.txt'), 'utf8')).toBe('keep me\n');
    expect(readFileSync(join(dir, 'outside.json'), 'utf8')).toBe('{"keep": true}\n');
    expect(JSON.parse(readFileSync(join(dir, 'scores/latest.json'), 'utf8'))).toEqual({
      'axe.violations': { value: 0, better: 'lower' },
    });
  });

  it('--clean exits zero when .scores directory does not exist and does not create scores/latest.json', () => {
    const dir = createTempDir();
    const res = runNode(SCORES_SCRIPT, dir, ['--clean']);
    expect(res.status).toBe(0);
    expect(existsSync(join(dir, 'scores/latest.json'))).toBe(false);
  });

  it('exits non-zero on unknown arguments', () => {
    const dir = createTempDir();
    const res = runNode(SCORES_SCRIPT, dir, ['--unknown']);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('Unknown argument');
  });
});

describe('scripts/check-scores.mjs', () => {
  it('passes on empty {} baseline and latest files', () => {
    const dir = createTempDir();
    writeJson(dir, 'scores/baseline.json', {});
    writeJson(dir, 'scores/latest.json', {});

    const res = runNode(CHECK_SCORES_SCRIPT, dir);
    expect(res.status).toBe(0);
  });

  it('warns and exits zero in default local mode when scores improve or metrics are untracked', () => {
    const dir = createTempDir();
    writeJson(dir, 'scores/baseline.json', {
      'w3c.passRate': { value: 0.8, better: 'higher' },
      'axe.violations': { value: 2, better: 'lower' },
    });
    writeJson(dir, 'scores/latest.json', {
      'w3c.passRate': { value: 0.85, better: 'higher' },
      'axe.violations': { value: 1, better: 'lower' },
      'daisy.passRate': { value: 0.5, better: 'higher' },
    });

    const res = runNode(CHECK_SCORES_SCRIPT, dir);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('WARN w3c.passRate: 0.85 improved over baseline 0.8');
    expect(res.stdout).toContain('WARN axe.violations: 1 improved over baseline 2');
    expect(res.stdout).toContain('WARN daisy.passRate: 0.5 missing from scores/baseline.json');
  });

  describe('--strict-baseline ratcheting and coverage', () => {
    it('fails on unratcheted higher-is-better and lower-is-better improvements', () => {
      const dir = createTempDir();
      writeJson(dir, 'scores/baseline.json', {
        'w3c.passRate': { value: 0.8, better: 'higher' },
        'axe.violations': { value: 2, better: 'lower' },
      });
      writeJson(dir, 'scores/latest.json', {
        'w3c.passRate': { value: 0.85, better: 'higher' },
        'axe.violations': { value: 1, better: 'lower' },
      });

      const res = runNode(CHECK_SCORES_SCRIPT, dir, ['--strict-baseline']);
      expect(res.status).not.toBe(0);
      expect(res.stdout).toContain('FAIL w3c.passRate: 0.85 improved over baseline 0.8');
      expect(res.stdout).toContain('FAIL axe.violations: 1 improved over baseline 2');
      expect(res.stderr).toContain('scores/baseline.json is out of date');
    });

    it('fails on untracked metrics missing from scores/baseline.json', () => {
      const dir = createTempDir();
      writeJson(dir, 'scores/baseline.json', {
        'w3c.passRate': { value: 0.8, better: 'higher' },
      });
      writeJson(dir, 'scores/latest.json', {
        'w3c.passRate': { value: 0.8, better: 'higher' },
        'daisy.passRate': { value: 0.5, better: 'higher' },
      });

      const res = runNode(CHECK_SCORES_SCRIPT, dir, ['--strict-baseline']);
      expect(res.status).not.toBe(0);
      expect(res.stdout).toContain('FAIL daisy.passRate: 0.5 missing from scores/baseline.json');
      expect(res.stderr).toContain('scores/baseline.json is out of date');
    });

    it('passes when floating-point differences are within EPSILON and fails beyond EPSILON', () => {
      const dir = createTempDir();
      writeJson(dir, 'scores/baseline.json', {
        'w3c.passRate': { value: 0.8, better: 'higher' },
        'axe.violations': { value: 1, better: 'lower' },
      });
      writeJson(dir, 'scores/latest.json', {
        'w3c.passRate': { value: 0.8 + 5e-10, better: 'higher' },
        'axe.violations': { value: 1 - 5e-10, better: 'lower' },
      });

      const withinRes = runNode(CHECK_SCORES_SCRIPT, dir, ['--strict-baseline']);
      expect(withinRes.status).toBe(0);
      expect(withinRes.stdout).toContain('ok   w3c.passRate');
      expect(withinRes.stdout).toContain('ok   axe.violations');

      writeJson(dir, 'scores/latest.json', {
        'w3c.passRate': { value: 0.8 + 1e-8, better: 'higher' },
        'axe.violations': { value: 1 - 1e-8, better: 'lower' },
      });

      const beyondRes = runNode(CHECK_SCORES_SCRIPT, dir, ['--strict-baseline']);
      expect(beyondRes.status).not.toBe(0);
      expect(beyondRes.stdout).toContain('FAIL w3c.passRate');
      expect(beyondRes.stdout).toContain('FAIL axe.violations');
    });

    it('reports both regressions and stale baseline updates when both occur', () => {
      const dir = createTempDir();
      writeJson(dir, 'scores/baseline.json', {
        'w3c.passRate': { value: 0.8, better: 'higher' },
        'axe.violations': { value: 2, better: 'lower' },
      });
      writeJson(dir, 'scores/latest.json', {
        'w3c.passRate': { value: 0.75, better: 'higher' },
        'axe.violations': { value: 1, better: 'lower' },
      });

      const res = runNode(CHECK_SCORES_SCRIPT, dir, ['--strict-baseline']);
      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain('fix regressions');
      expect(res.stderr).toContain('update scores/baseline.json');
    });
  });

  it('fails when a score regresses or is missing in latest.json', () => {
    const dir = createTempDir();
    writeJson(dir, 'scores/baseline.json', {
      'w3c.passRate': { value: 0.8, better: 'higher' },
      'axe.violations': { value: 0, better: 'lower' },
    });
    writeJson(dir, 'scores/latest.json', {
      'w3c.passRate': { value: 0.79, better: 'higher' },
    });

    const res = runNode(CHECK_SCORES_SCRIPT, dir);
    expect(res.status).not.toBe(0);
    expect(res.stdout).toContain('FAIL w3c.passRate');
    expect(res.stdout).toContain('FAIL axe.violations: missing');
  });

  // Bypass 1: null value on a lower-is-better metric
  it('fails on null value in lower-is-better metric', () => {
    const dir = createTempDir();
    writeJson(dir, 'scores/baseline.json', { 'axe.violations': { value: 0, better: 'lower' } });
    writeJson(dir, 'scores/latest.json', { 'axe.violations': { value: null, better: 'lower' } });

    const res = runNode(CHECK_SCORES_SCRIPT, dir);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('finite numeric "value"');
  });

  // Bypass 2: mismatched better direction between baseline and latest
  it('fails when latest.better does not match baseline.better', () => {
    const dir = createTempDir();
    writeJson(dir, 'scores/baseline.json', { 'w3c.passRate': { value: 0.8, better: 'higher' } });
    writeJson(dir, 'scores/latest.json', { 'w3c.passRate': { value: 0.9, better: 'lower' } });

    const res = runNode(CHECK_SCORES_SCRIPT, dir);
    expect(res.status).not.toBe(0);
    expect(res.stdout).toContain('direction mismatch');
  });

  // Bypass 3: missing scores/baseline.json or scores/latest.json (or invalid JSON)
  it('fails when scores/baseline.json is missing', () => {
    const dir = createTempDir();
    writeJson(dir, 'scores/latest.json', {});

    const res = runNode(CHECK_SCORES_SCRIPT, dir);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('scores/baseline.json');
  });

  it('fails when scores/latest.json is missing', () => {
    const dir = createTempDir();
    writeJson(dir, 'scores/baseline.json', {});

    const res = runNode(CHECK_SCORES_SCRIPT, dir);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('scores/latest.json');
  });

  it('fails when baseline.json or latest.json contains invalid JSON or non-object payload', () => {
    const dir = createTempDir();
    writeText(dir, 'scores/baseline.json', '{invalid');
    writeJson(dir, 'scores/latest.json', {});
    expect(runNode(CHECK_SCORES_SCRIPT, dir).status).not.toBe(0);

    writeJson(dir, 'scores/baseline.json', []);
    expect(runNode(CHECK_SCORES_SCRIPT, dir).status).not.toBe(0);
  });

  // Bypass 5: misspelled better values such as "low"
  it('fails on misspelled better string such as "low"', () => {
    const dir = createTempDir();
    writeJson(dir, 'scores/baseline.json', { 'axe.violations': { value: 1, better: 'low' } });
    writeJson(dir, 'scores/latest.json', { 'axe.violations': { value: 5, better: 'low' } });

    const res = runNode(CHECK_SCORES_SCRIPT, dir);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('"higher" or "lower"');
  });

  // Bypass 4: lowered/deleted/flipped baseline against --base-ref
  describe('git --base-ref baseline monotonicity gate', () => {
    it('passes when PR keeps baseline equal or raises it and matches latest.json', () => {
      const dir = createTempDir();
      initGitRepoWithBaseline(dir, {
        'w3c.passRate': { value: 0.7, better: 'higher' },
        'axe.violations': { value: 2, better: 'lower' },
      });
      writeJson(dir, 'scores/baseline.json', {
        'w3c.passRate': { value: 0.8, better: 'higher' },
        'axe.violations': { value: 1, better: 'lower' },
        'daisy.passRate': { value: 0.6, better: 'higher' },
      });
      writeJson(dir, 'scores/latest.json', {
        'w3c.passRate': { value: 0.8, better: 'higher' },
        'axe.violations': { value: 1, better: 'lower' },
        'daisy.passRate': { value: 0.6, better: 'higher' },
      });

      const res = runNode(CHECK_SCORES_SCRIPT, dir, ['--base-ref', 'origin/main']);
      expect(res.status).toBe(0);
    });

    it('fails when PR lowers a higher-is-better metric in baseline.json', () => {
      const dir = createTempDir();
      initGitRepoWithBaseline(dir, { 'w3c.passRate': { value: 0.8, better: 'higher' } });
      writeJson(dir, 'scores/baseline.json', { 'w3c.passRate': { value: 0.7, better: 'higher' } });
      writeJson(dir, 'scores/latest.json', { 'w3c.passRate': { value: 0.7, better: 'higher' } });

      const res = runNode(CHECK_SCORES_SCRIPT, dir, ['--base-ref', 'origin/main']);
      expect(res.status).not.toBe(0);
      expect(res.stdout).toContain('FAIL w3c.passRate: baseline regressed');
    });

    it('fails when PR raises a lower-is-better metric in baseline.json', () => {
      const dir = createTempDir();
      initGitRepoWithBaseline(dir, { 'axe.violations': { value: 0, better: 'lower' } });
      writeJson(dir, 'scores/baseline.json', { 'axe.violations': { value: 3, better: 'lower' } });
      writeJson(dir, 'scores/latest.json', { 'axe.violations': { value: 3, better: 'lower' } });

      const res = runNode(CHECK_SCORES_SCRIPT, dir, ['--base-ref=origin/main']);
      expect(res.status).not.toBe(0);
      expect(res.stdout).toContain('FAIL axe.violations: baseline regressed');
    });

    it('fails when PR deletes a metric from baseline.json (even with --allow-baseline-drop)', () => {
      const dir = createTempDir();
      initGitRepoWithBaseline(dir, { 'w3c.passRate': { value: 0.8, better: 'higher' } });
      writeJson(dir, 'scores/baseline.json', {});
      writeJson(dir, 'scores/latest.json', {});

      const resDefault = runNode(CHECK_SCORES_SCRIPT, dir, ['--base-ref', 'origin/main']);
      expect(resDefault.status).not.toBe(0);
      expect(resDefault.stdout).toContain('removed from scores/baseline.json');

      const resAllow = runNode(CHECK_SCORES_SCRIPT, dir, [
        '--base-ref',
        'origin/main',
        '--allow-baseline-drop',
      ]);
      expect(resAllow.status).not.toBe(0);
      expect(resAllow.stdout).toContain('removed from scores/baseline.json');
    });

    it('allows removing unbacked PDNC AI metrics only with --allow-baseline-drop when zero fixtures exist', () => {
      const dir = createTempDir();
      const summaryFile = join(dir, 'step-summary.md');
      initGitRepoWithBaseline(dir, {
        'pdnc.speakerAccuracy': { value: 0.6, better: 'higher' },
        'pdnc.speakerAccuracy.ai': { value: 0.6, better: 'higher' },
        'pdnc.mapEdgeAgreement.ai': { value: 0.4, better: 'higher' },
      });
      writeJson(dir, 'scores/fixtures/pdnc/manifest.json', {
        schemaVersion: 1,
        provider: 'anthropic',
        model: null,
        recordedAt: null,
        novels: {},
      });
      writeJson(dir, 'scores/baseline.json', {
        'pdnc.speakerAccuracy': { value: 0.6, better: 'higher' },
      });
      writeJson(dir, 'scores/latest.json', {
        'pdnc.speakerAccuracy': { value: 0.6, better: 'higher' },
      });

      // Without --allow-baseline-drop, removing even unbacked AI metrics still fails.
      const resNoFlag = runNode(CHECK_SCORES_SCRIPT, dir, ['--base-ref', 'origin/main']);
      expect(resNoFlag.status).not.toBe(0);
      expect(resNoFlag.stdout).toContain('FAIL pdnc.speakerAccuracy.ai: removed from scores/baseline.json');

      // With --allow-baseline-drop and zero recorded fixtures, removal is permitted and summarized.
      const resAllow = runNode(
        CHECK_SCORES_SCRIPT,
        dir,
        ['--base-ref', 'origin/main', '--allow-baseline-drop'],
        { GITHUB_STEP_SUMMARY: summaryFile },
      );
      expect(resAllow.status, resAllow.stderr).toBe(0);
      expect(resAllow.stdout).toContain('WARN pdnc.speakerAccuracy.ai: removed unbacked AI metric');
      expect(resAllow.stdout).toContain('WARN pdnc.mapEdgeAgreement.ai: removed unbacked AI metric');
      const summary = readFileSync(summaryFile, 'utf8');
      expect(summary).toContain('removed unbacked AI metric');

      // Once a recorded fixture exists, removing the AI metric fails even with --allow-baseline-drop.
      writeJson(dir, 'scores/fixtures/pdnc/Emma.json', {
        schemaVersion: 1,
        novel: 'Emma',
        chapters: [],
      });
      const resWithFixture = runNode(CHECK_SCORES_SCRIPT, dir, [
        '--base-ref',
        'origin/main',
        '--allow-baseline-drop',
      ]);
      expect(resWithFixture.status).not.toBe(0);
      expect(resWithFixture.stdout).toContain('FAIL pdnc.speakerAccuracy.ai: removed from scores/baseline.json');
    });

    it('fails when PR flips better direction in baseline.json (even with --allow-baseline-drop)', () => {
      const dir = createTempDir();
      initGitRepoWithBaseline(dir, { 'w3c.passRate': { value: 0.8, better: 'higher' } });
      writeJson(dir, 'scores/baseline.json', { 'w3c.passRate': { value: 0.8, better: 'lower' } });
      writeJson(dir, 'scores/latest.json', { 'w3c.passRate': { value: 0.8, better: 'lower' } });

      const res = runNode(CHECK_SCORES_SCRIPT, dir, [
        '--base-ref',
        'origin/main',
        '--allow-baseline-drop',
      ]);
      expect(res.status).not.toBe(0);
      expect(res.stdout).toContain('baseline direction mismatch');
    });

    it('allows baseline drop with --allow-baseline-drop and logs to GITHUB_STEP_SUMMARY', () => {
      const dir = createTempDir();
      const summaryFile = join(dir, 'step-summary.md');
      initGitRepoWithBaseline(dir, { 'w3c.passRate': { value: 0.8, better: 'higher' } });
      writeJson(dir, 'scores/baseline.json', { 'w3c.passRate': { value: 0.65, better: 'higher' } });
      writeJson(dir, 'scores/latest.json', { 'w3c.passRate': { value: 0.65, better: 'higher' } });

      const res = runNode(
        CHECK_SCORES_SCRIPT,
        dir,
        ['--base-ref', 'origin/main', '--allow-baseline-drop'],
        { GITHUB_STEP_SUMMARY: summaryFile },
      );
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('WARN w3c.passRate: baseline dropped');

      const summary = readFileSync(summaryFile, 'utf8');
      expect(summary).toContain('allow-baseline-drop');
      expect(summary).toContain('w3c.passRate');
      expect(summary).toContain('0.8 -> 0.65');
    });

    it('still fails with --allow-baseline-drop on schema errors, missing latest metrics, or latest below new baseline', () => {
      const dir = createTempDir();
      initGitRepoWithBaseline(dir, { 'w3c.passRate': { value: 0.8, better: 'higher' } });

      // latest below new baseline
      writeJson(dir, 'scores/baseline.json', { 'w3c.passRate': { value: 0.65, better: 'higher' } });
      writeJson(dir, 'scores/latest.json', { 'w3c.passRate': { value: 0.6, better: 'higher' } });
      expect(
        runNode(CHECK_SCORES_SCRIPT, dir, ['--base-ref', 'origin/main', '--allow-baseline-drop'])
          .status,
      ).not.toBe(0);

      // missing metric in latest
      writeJson(dir, 'scores/latest.json', {});
      expect(
        runNode(CHECK_SCORES_SCRIPT, dir, ['--base-ref', 'origin/main', '--allow-baseline-drop'])
          .status,
      ).not.toBe(0);

      // schema error in latest
      writeJson(dir, 'scores/latest.json', { 'w3c.passRate': { value: null, better: 'higher' } });
      expect(
        runNode(CHECK_SCORES_SCRIPT, dir, ['--base-ref', 'origin/main', '--allow-baseline-drop'])
          .status,
      ).not.toBe(0);
    });

    it('fails with --base-ref on unratcheted improvements (higher and lower) and untracked metrics', () => {
      const dir = createTempDir();
      initGitRepoWithBaseline(dir, {
        'w3c.passRate': { value: 0.8, better: 'higher' },
        'axe.violations': { value: 2, better: 'lower' },
      });
      writeJson(dir, 'scores/latest.json', {
        'w3c.passRate': { value: 0.85, better: 'higher' },
        'axe.violations': { value: 1, better: 'lower' },
        'daisy.passRate': { value: 0.5, better: 'higher' },
      });

      const res = runNode(CHECK_SCORES_SCRIPT, dir, ['--base-ref', 'origin/main']);
      expect(res.status).not.toBe(0);
      expect(res.stdout).toContain('FAIL w3c.passRate: 0.85 improved over baseline 0.8');
      expect(res.stdout).toContain('FAIL axe.violations: 1 improved over baseline 2');
      expect(res.stdout).toContain('FAIL daisy.passRate: 0.5 missing from scores/baseline.json');
      expect(res.stderr).toContain('scores/baseline.json is out of date');
    });

    it('still fails with --base-ref and --allow-baseline-drop when baseline is lowered below latest or omits a metric', () => {
      const dir = createTempDir();
      initGitRepoWithBaseline(dir, { 'w3c.passRate': { value: 0.8, better: 'higher' } });

      // baseline lowered below latest (unratcheted gain)
      writeJson(dir, 'scores/baseline.json', { 'w3c.passRate': { value: 0.6, better: 'higher' } });
      writeJson(dir, 'scores/latest.json', { 'w3c.passRate': { value: 0.7, better: 'higher' } });
      const resLowered = runNode(CHECK_SCORES_SCRIPT, dir, [
        '--base-ref',
        'origin/main',
        '--allow-baseline-drop',
      ]);
      expect(resLowered.status).not.toBe(0);
      expect(resLowered.stdout).toContain('FAIL w3c.passRate: 0.7 improved over baseline 0.6');

      // untracked metric in latest
      writeJson(dir, 'scores/baseline.json', { 'w3c.passRate': { value: 0.65, better: 'higher' } });
      writeJson(dir, 'scores/latest.json', {
        'w3c.passRate': { value: 0.65, better: 'higher' },
        'daisy.passRate': { value: 0.5, better: 'higher' },
      });
      const resUntracked = runNode(CHECK_SCORES_SCRIPT, dir, [
        '--base-ref',
        'origin/main',
        '--allow-baseline-drop',
      ]);
      expect(resUntracked.status).not.toBe(0);
      expect(resUntracked.stdout).toContain('FAIL daisy.passRate: 0.5 missing from scores/baseline.json');
    });

    it('fails when --base-ref points to a non-existent git ref or omits its argument', () => {
      const dir = createTempDir();
      initGitRepoWithBaseline(dir, {});
      writeJson(dir, 'scores/latest.json', {});

      expect(runNode(CHECK_SCORES_SCRIPT, dir, ['--base-ref', 'origin/does-not-exist']).status).not.toBe(0);
      expect(runNode(CHECK_SCORES_SCRIPT, dir, ['--base-ref']).status).not.toBe(0);
    });
  });
});
