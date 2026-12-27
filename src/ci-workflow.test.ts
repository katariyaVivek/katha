import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const WORKFLOW_PATH = resolve(process.cwd(), '.github/workflows/ci.yml');
const WORKFLOW_SOURCE = readFileSync(WORKFLOW_PATH, 'utf8');

interface JobBlock {
  name: string;
  body: string;
}

function extractJobs(yaml: string): Map<string, JobBlock> {
  const lines = yaml.split(/\r?\n/);
  const jobsStart = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  expect(jobsStart, 'workflow must define a top-level jobs: section').toBeGreaterThanOrEqual(0);

  const jobs = new Map<string, JobBlock>();
  let currentName: string | null = null;
  let currentLines: string[] = [];

  for (let i = jobsStart + 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    // Stop if another top-level key starts after jobs:
    if (/^\S/.test(line) && !line.startsWith('#')) {
      break;
    }

    const jobMatch = /^  ([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (jobMatch?.[1]) {
      if (currentName !== null) {
        jobs.set(currentName, { name: currentName, body: currentLines.join('\n') });
      }
      currentName = jobMatch[1];
      currentLines = [];
      continue;
    }

    if (currentName !== null) {
      currentLines.push(line);
    }
  }

  if (currentName !== null) {
    jobs.set(currentName, { name: currentName, body: currentLines.join('\n') });
  }

  return jobs;
}

function extractStepBlocks(jobBody: string): string[] {
  const lines = jobBody.split(/\r?\n/);
  const stepsStart = lines.findIndex((line) => /^    steps:\s*$/.test(line));
  if (stepsStart < 0) return [];

  const blocks: string[] = [];
  let current: string[] | null = null;

  for (let i = stepsStart + 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (/^    \S/.test(line) && !line.trimStart().startsWith('#')) {
      break;
    }
    if (/^      -\s+/.test(line)) {
      if (current !== null) {
        blocks.push(current.join('\n'));
      }
      current = [line];
    } else if (current !== null) {
      current.push(line);
    }
  }

  if (current !== null) {
    blocks.push(current.join('\n'));
  }

  return blocks;
}

describe('CI workflow security hardening (.github/workflows/ci.yml)', () => {
  const jobs = extractJobs(WORKFLOW_SOURCE);

  it('pins every external action reference to a 40-character commit SHA', () => {
    const usesMatches = [...WORKFLOW_SOURCE.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)(?:\s+#.*)?$/gm)];
    expect(usesMatches.length).toBeGreaterThanOrEqual(6);

    for (const match of usesMatches) {
      const ref = match[1] ?? '';
      // Skip local composite actions (./...) if ever added
      if (ref.startsWith('./')) continue;
      expect(
        ref,
        `action reference "${ref}" must be pinned to a 40-character lowercase commit SHA`,
      ).toMatch(/^[^@\s]+@[0-9a-f]{40}$/);
    }
  });

  it('disables credential persistence on every actions/checkout step', () => {
    let checkoutStepCount = 0;

    for (const job of jobs.values()) {
      for (const step of extractStepBlocks(job.body)) {
        if (/uses:\s*actions\/checkout@/.test(step)) {
          checkoutStepCount += 1;
          expect(
            step,
            `actions/checkout step in job "${job.name}" must set persist-credentials: false`,
          ).toMatch(/^\s+with:\s*[\r\n]+(?:[\s\S]*?)^\s+persist-credentials:\s*false\s*$/m);
        }
      }
    }

    expect(checkoutStepCount).toBe(3);
  });

  it('defaults top-level permissions to empty and scopes contents: read only to jobs that need it', () => {
    // Top-level permissions must be empty so jobs default to zero access
    expect(WORKFLOW_SOURCE).toMatch(/^permissions:\s*\{\s*\}\s*$/m);
    expect(WORKFLOW_SOURCE).not.toMatch(/^permissions:\s*\r?\n\s+contents:/m);

    for (const jobName of ['check', 'e2e', 'scores']) {
      const job = jobs.get(jobName);
      expect(job, `expected job "${jobName}" to exist`).toBeDefined();
      const body = job?.body ?? '';
      expect(
        body,
        `job "${jobName}" must explicitly request contents: read`,
      ).toMatch(/^    permissions:\s*\r?\n      contents:\s*read\s*$/m);
      expect(body, `job "${jobName}" must not request write permissions`).not.toMatch(/:\s*write\b/);
    }

    // ci-ok only evaluates needs.*.result and must keep empty permissions
    const ciOk = jobs.get('ci-ok');
    expect(ciOk, 'expected job "ci-ok" to exist').toBeDefined();
    const ciOkBody = ciOk?.body ?? '';
    expect(ciOkBody).not.toMatch(/contents:\s*(?:read|write)/);
    const ciOkPermissions = /^    permissions:(.*)$/m.exec(ciOkBody);
    if (ciOkPermissions) {
      expect(ciOkPermissions[1]?.trim()).toBe('{}');
    }
  });
});

describe('CI workflow score enforcement and summary gate (.github/workflows/ci.yml)', () => {
  const jobs = extractJobs(WORKFLOW_SOURCE);

  it('cleans stale score files before running e2e and verifies the PDNC corpus in the scores job', () => {
    const scoresJob = jobs.get('scores');
    expect(scoresJob, 'expected job "scores" to exist').toBeDefined();
    const steps = extractStepBlocks(scoresJob?.body ?? '');

    const cleanIndex = steps.findIndex((step) => /^\s*-\s+run:\s*npm run scores:clean\s*$/m.test(step));
    const e2eIndex = steps.findIndex((step) => /^\s*-\s+run:\s*npm run e2e\s*$/m.test(step));
    const w3cIndex = steps.findIndex((step) =>
      /^\s*-\s+run:\s*npm run scores:w3c -- --skip-build\s*$/m.test(step),
    );
    const daisyIndex = steps.findIndex((step) =>
      /^\s*-\s+run:\s*npm run scores:daisy -- --skip-build\s*$/m.test(step),
    );
    const pdncScoreIndex = steps.findIndex((step) =>
      /^\s*-\s+run:\s*npm run scores:pdnc\s*$/m.test(step),
    );
    const buildPagesIndex = steps.findIndex((step) =>
      /^\s*-\s+run:\s*npm run build:pages\s*$/m.test(step),
    );
    const lighthouseIndex = steps.findIndex((step) =>
      /^\s*-\s+run:\s*npm run lighthouse -- --skip-build --assert-min=95(?:\s+--runs=\d+)?\s*$/m.test(
        step,
      ),
    );
    const benchOpenIndex = steps.findIndex((step) =>
      /^\s*-\s+run:\s*npm run bench:open -- --skip-build --skip-lighthouse --assert-max-ms=1000\s*$/m.test(
        step,
      ),
    );
    const mergeScoresIndex = steps.findIndex((step) => /^\s*-\s+run:\s*npm run scores\s*$/m.test(step));
    const pdncIndex = steps.findIndex((step) =>
      /^\s*-\s+run:\s*npm run check:pdnc -- --require-corpus\s*$/m.test(step),
    );

    expect(cleanIndex, 'scores job must run npm run scores:clean').toBeGreaterThanOrEqual(0);
    expect(e2eIndex, 'scores job must run npm run e2e').toBeGreaterThanOrEqual(0);
    expect(w3cIndex, 'scores job must run npm run scores:w3c -- --skip-build').toBeGreaterThanOrEqual(0);
    expect(
      daisyIndex,
      'scores job must run npm run scores:daisy -- --skip-build',
    ).toBeGreaterThanOrEqual(0);
    expect(pdncScoreIndex, 'scores job must run npm run scores:pdnc').toBeGreaterThanOrEqual(0);
    expect(buildPagesIndex, 'scores job must run npm run build:pages').toBeGreaterThanOrEqual(0);
    expect(
      lighthouseIndex,
      'scores job must run npm run lighthouse -- --skip-build --assert-min=95',
    ).toBeGreaterThanOrEqual(0);
    expect(
      benchOpenIndex,
      'scores job must run npm run bench:open -- --skip-build --skip-lighthouse --assert-max-ms=1000',
    ).toBeGreaterThanOrEqual(0);
    expect(mergeScoresIndex, 'scores job must run npm run scores').toBeGreaterThanOrEqual(0);
    expect(
      cleanIndex,
      'scores job must run npm run scores:clean before npm run e2e',
    ).toBeLessThan(e2eIndex);
    expect(
      w3cIndex,
      'scores job must run npm run scores:w3c -- --skip-build before npm run scores:pdnc',
    ).toBeLessThan(pdncScoreIndex);
    expect(
      daisyIndex,
      'scores job must run npm run scores:daisy -- --skip-build before npm run build:pages',
    ).toBeLessThan(buildPagesIndex);
    expect(
      pdncScoreIndex,
      'scores job must run npm run scores:pdnc before npm run build:pages',
    ).toBeLessThan(buildPagesIndex);
    expect(
      buildPagesIndex,
      'scores job must run npm run build:pages before npm run lighthouse',
    ).toBeLessThan(lighthouseIndex);
    expect(
      buildPagesIndex,
      'scores job must run npm run build:pages before npm run bench:open',
    ).toBeLessThan(benchOpenIndex);
    expect(
      lighthouseIndex,
      'scores job must run npm run lighthouse before npm run scores',
    ).toBeLessThan(mergeScoresIndex);
    expect(
      benchOpenIndex,
      'scores job must run npm run bench:open before npm run scores',
    ).toBeLessThan(mergeScoresIndex);
    expect(
      pdncIndex,
      'scores job must run npm run check:pdnc -- --require-corpus',
    ).toBeGreaterThanOrEqual(0);
  });

  it('enforces --base-ref on PRs and --strict-baseline on non-PR events in Check scores', () => {
    const scoresJob = jobs.get('scores');
    expect(scoresJob, 'expected job "scores" to exist').toBeDefined();
    const steps = extractStepBlocks(scoresJob?.body ?? '');

    const checkScoresStep = steps.find((step) => /^\s*-\s+name:\s*Check scores\s*$/m.test(step));
    expect(checkScoresStep, 'scores job must define a "Check scores" step').toBeDefined();

    const stepBody = checkScoresStep ?? '';
    const branchMatch =
      /if\s+\[\s*"\$EVENT_NAME"\s*=\s*"pull_request"\s*\];\s*then([\s\S]*?)^\s*else\s*$([\s\S]*?)^\s*fi\s*$/m.exec(
        stepBody,
      );
    expect(
      branchMatch,
      'Check scores step must branch on EVENT_NAME = pull_request with an else branch',
    ).not.toBeNull();

    const prBranch = branchMatch?.[1] ?? '';
    const nonPrBranch = branchMatch?.[2] ?? '';

    expect(prBranch, 'PR branch must pass --base-ref to scores:check').toMatch(/--base-ref\b/);
    expect(prBranch, 'PR branch must run npm run scores:check').toMatch(/npm run scores:check\b/);
    expect(
      nonPrBranch,
      'non-PR branch must run npm run scores:check -- --strict-baseline',
    ).toMatch(/^\s*npm run scores:check -- --strict-baseline\s*$/m);
  });

  it('gates ci-ok on check, e2e, and scores', () => {
    const ciOk = jobs.get('ci-ok');
    expect(ciOk, 'expected job "ci-ok" to exist').toBeDefined();
    const body = ciOk?.body ?? '';

    expect(body, 'ci-ok must run with if: always()').toMatch(/^    if:\s*always\(\)\s*$/m);
    expect(body, 'ci-ok must declare needs: [check, e2e, scores]').toMatch(
      /^    needs:\s*\[\s*check\s*,\s*e2e\s*,\s*scores\s*\]\s*$/m,
    );
    for (const requiredJob of ['check', 'e2e', 'scores']) {
      expect(
        body,
        `ci-ok must verify needs.${requiredJob}.result is success`,
      ).toContain(`needs.${requiredJob}.result`);
    }
  });
});
