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
