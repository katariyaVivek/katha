import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluateCheckRuns, waitForCiCheck } from '../scripts/wait-for-ci.mjs';

const WORKFLOW_PATH = resolve(process.cwd(), '.github/workflows/pages.yml');
const WORKFLOW_SOURCE = readFileSync(WORKFLOW_PATH, 'utf8');

describe('GitHub Pages workflow (.github/workflows/pages.yml)', () => {
  it('runs on push to main and workflow_dispatch with concurrency so only the latest main deploys', () => {
    expect(WORKFLOW_SOURCE).toMatch(/^  push:\s*\r?\n    branches:\s*\[main\]\s*$/m);
    expect(WORKFLOW_SOURCE).toMatch(/^  workflow_dispatch:\s*$/m);
    expect(WORKFLOW_SOURCE).toMatch(/^concurrency:\s*\r?\n  group:\s*pages\s*\r?\n  cancel-in-progress:\s*true\s*$/m);
  });

  it('pins every external action to a 40-character commit SHA and disables checkout credential persistence', () => {
    const usesMatches = [...WORKFLOW_SOURCE.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)(?:\s+#.*)?$/gm)];
    expect(usesMatches.length).toBe(4);

    for (const match of usesMatches) {
      const ref = match[1] ?? '';
      expect(
        ref,
        `action reference "${ref}" must be pinned to a 40-character lowercase commit SHA`,
      ).toMatch(/^[^@\s]+@[0-9a-f]{40}$/);
    }

    expect(WORKFLOW_SOURCE).toMatch(
      /uses:\s*actions\/checkout@[0-9a-f]{40}[^\n]*\r?\n\s+with:\s*\r?\n\s+persist-credentials:\s*false\s*$/m,
    );
    expect(WORKFLOW_SOURCE).toMatch(/uses:\s*actions\/upload-pages-artifact@[0-9a-f]{40}/);
    expect(WORKFLOW_SOURCE).toMatch(/uses:\s*actions\/deploy-pages@[0-9a-f]{40}/);
  });

  it('uses minimal permissions and deploys to the github-pages environment after waiting for CI passed', () => {
    expect(WORKFLOW_SOURCE).toMatch(/^permissions:\s*\{\s*\}\s*$/m);
    expect(WORKFLOW_SOURCE).toMatch(/contents:\s*read/);
    expect(WORKFLOW_SOURCE).toMatch(/pages:\s*write/);
    expect(WORKFLOW_SOURCE).toMatch(/id-token:\s*write/);
    expect(WORKFLOW_SOURCE).not.toMatch(/contents:\s*write/);
    expect(WORKFLOW_SOURCE).toMatch(/name:\s*github-pages/);
    expect(WORKFLOW_SOURCE).toMatch(/node scripts\/wait-for-ci\.mjs/);
    expect(WORKFLOW_SOURCE).toMatch(/npm run build:pages/);
  });
});

describe('scripts/wait-for-ci.mjs', () => {
  it('evaluates pending, passed, and failed CI passed check runs', () => {
    expect(evaluateCheckRuns([])).toEqual({
      state: 'pending',
      detail: 'No "CI passed" check run found yet',
    });

    expect(
      evaluateCheckRuns([{ id: 10, name: 'CI passed', status: 'in_progress', conclusion: null }]),
    ).toEqual({
      state: 'pending',
      detail: 'Check "CI passed" (#10) is currently in_progress',
    });

    expect(
      evaluateCheckRuns([
        { id: 10, name: 'CI passed', status: 'completed', conclusion: 'failure' },
        { id: 12, name: 'CI passed', status: 'completed', conclusion: 'success' },
      ]),
    ).toEqual({
      state: 'passed',
      detail: 'Check "CI passed" (#12) succeeded',
    });

    expect(
      evaluateCheckRuns([{ id: 15, name: 'CI passed', status: 'completed', conclusion: 'failure' }]),
    ).toEqual({
      state: 'failed',
      detail: 'Check "CI passed" (#15) completed with conclusion "failure"',
    });
  });

  it('polls until the CI passed check succeeds and fails fast on failure', async () => {
    let pollCount = 0;
    const responses = [
      { ok: true, status: 200, json: async () => ({ check_runs: [] }) },
      {
        ok: true,
        status: 200,
        json: async () => ({
          check_runs: [{ id: 1, name: 'CI passed', status: 'queued', conclusion: null }],
        }),
      },
      {
        ok: true,
        status: 200,
        json: async () => ({
          check_runs: [{ id: 1, name: 'CI passed', status: 'completed', conclusion: 'success' }],
        }),
      },
    ];

    const result = await waitForCiCheck({
      repository: 'katariyaVivek/katha',
      sha: 'abc123',
      token: 'test-token',
      intervalMs: 1,
      timeoutMs: 1000,
      fetchFn: async () => responses[pollCount++]!,
      sleepFn: async () => undefined,
      logFn: () => undefined,
    });

    expect(result.state).toBe('passed');
    expect(pollCount).toBe(3);

    await expect(
      waitForCiCheck({
        repository: 'katariyaVivek/katha',
        sha: 'abc123',
        token: 'test-token',
        intervalMs: 1,
        timeoutMs: 1000,
        fetchFn: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            check_runs: [{ id: 2, name: 'CI passed', status: 'completed', conclusion: 'failure' }],
          }),
        }),
        sleepFn: async () => undefined,
        logFn: () => undefined,
      }),
    ).rejects.toThrow(/completed with conclusion "failure"/);
  });
});
