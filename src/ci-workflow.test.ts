import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const WORKFLOWS_DIR = resolve(process.cwd(), '.github/workflows');
const WORKFLOW_FILES = readdirSync(WORKFLOWS_DIR)
  .filter((name) => /\.ya?ml$/i.test(name))
  .sort();

const WORKFLOW_SOURCES = new Map<string, string>(
  WORKFLOW_FILES.map((file) => [file, readFileSync(resolve(WORKFLOWS_DIR, file), 'utf8')]),
);

const CI_WORKFLOW_SOURCE = WORKFLOW_SOURCES.get('ci.yml') ?? '';

const REQUIRED_WORKFLOW_FILES = ['ci.yml', 'pages.yml', 'pdnc-ai-eval.yml'] as const;

const ALLOWED_JOB_WRITE_PERMISSIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  'pages.yml:deploy': new Set(['pages', 'id-token']),
  'pdnc-ai-eval.yml:publish-fixtures': new Set(['contents']),
};

const SAFE_RUN_EXPRESSION_RE = /^needs\.[A-Za-z0-9_-]+\.result$/;
const PINNED_ACTION_REF_RE = /^[^@\s]+@[0-9a-f]{40}$/;

interface JobBlock {
  name: string;
  body: string;
}

interface JobPermissions {
  inline: string | null;
  entries: Map<string, string>;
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

function extractJobPermissions(jobBody: string): JobPermissions {
  const lines = jobBody.split(/\r?\n/);
  const permStart = lines.findIndex((line) => /^    permissions:/.test(line));
  if (permStart < 0) {
    return { inline: null, entries: new Map() };
  }

  const header = lines[permStart] ?? '';
  const inlineRaw = header.slice('    permissions:'.length).replace(/#.*$/, '').trim();
  if (inlineRaw.length > 0) {
    return { inline: inlineRaw, entries: new Map() };
  }

  const entries = new Map<string, string>();
  for (let i = permStart + 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line.trim() === '' || line.trimStart().startsWith('#')) {
      continue;
    }
    if (!/^      /.test(line)) {
      break;
    }
    const entryMatch = /^      ([A-Za-z0-9_-]+):\s*([^\s#]+)/.exec(line);
    if (entryMatch?.[1] && entryMatch[2]) {
      entries.set(entryMatch[1], entryMatch[2]);
    }
  }

  return { inline: null, entries };
}

function getStepKeyIndent(stepBlock: string): number {
  const firstLine = stepBlock.split(/\r?\n/, 1)[0] ?? '';
  const prefixMatch = /^(\s*-\s+)/.exec(firstLine);
  return prefixMatch?.[1]?.length ?? 0;
}

function extractStepWithBlock(stepBlock: string): string | null {
  const lines = stepBlock.split(/\r?\n/);
  const keyIndent = getStepKeyIndent(stepBlock);
  const withStart = lines.findIndex((line, idx) => {
    if (idx === 0) return false;
    const indent = /^ */.exec(line)?.[0].length ?? 0;
    return indent === keyIndent && /^with:\s*(?:#.*)?$/.test(line.slice(keyIndent));
  });
  if (withStart < 0) return null;

  const collected: string[] = [];
  for (let i = withStart + 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line.trim() === '') {
      collected.push(line);
      continue;
    }
    const indent = /^ */.exec(line)?.[0].length ?? 0;
    if (indent <= keyIndent) {
      break;
    }
    collected.push(line);
  }

  return collected.join('\n');
}

function extractStepRunScript(stepBlock: string): string | null {
  const lines = stepBlock.split(/\r?\n/);
  const keyIndent = getStepKeyIndent(stepBlock);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    let isRunKey = false;
    if (i === 0) {
      isRunKey = line.slice(keyIndent).startsWith('run:');
    } else {
      const indent = /^ */.exec(line)?.[0].length ?? 0;
      isRunKey = indent === keyIndent && line.slice(keyIndent).startsWith('run:');
    }
    if (!isRunKey) continue;

    const rest = line.slice(keyIndent + 'run:'.length).trim();
    const isBlockScalar = /^[|>](?:[+-]?\d*|\d*[+-]?)(?:\s+#.*)?$/.test(rest);
    if (!isBlockScalar) {
      return rest;
    }

    const bodyLines: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const bodyLine = lines[j] ?? '';
      if (bodyLine.trim() === '') {
        bodyLines.push(bodyLine);
        continue;
      }
      const indent = /^ */.exec(bodyLine)?.[0].length ?? 0;
      if (indent <= keyIndent) {
        break;
      }
      bodyLines.push(bodyLine);
    }
    return bodyLines.join('\n');
  }

  return null;
}

function findUnpinnedActions(yaml: string): string[] {
  const usesMatches = [...yaml.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)(?:\s+#.*)?$/gm)];
  const violations: string[] = [];
  for (const match of usesMatches) {
    const ref = match[1] ?? '';
    if (ref.startsWith('./')) continue;
    if (!PINNED_ACTION_REF_RE.test(ref)) {
      violations.push(ref);
    }
  }
  return violations;
}

function hasEmptyTopLevelPermissions(yaml: string): boolean {
  const hasEmpty = /^permissions:\s*\{\s*\}\s*(?:#.*)?$/m.test(yaml);
  const hasNestedGrant = /^permissions:\s*(?:#.*)?\r?\n\s+[^#\s]/m.test(yaml);
  const hasNonEmptyInline = /^permissions:\s*(?!\{\s*\}\s*(?:#.*)?$)\S/m.test(yaml);
  return hasEmpty && !hasNestedGrant && !hasNonEmptyInline;
}

function findUnallowlistedWritePermissions(
  workflowFile: string,
  yaml: string,
  allowlist: Readonly<Record<string, ReadonlySet<string>>> = ALLOWED_JOB_WRITE_PERMISSIONS,
): string[] {
  const jobs = extractJobs(yaml);
  const violations: string[] = [];

  for (const job of jobs.values()) {
    const perms = extractJobPermissions(job.body);
    if (perms.inline !== null && /\bwrite(?:-all)?\b/.test(perms.inline)) {
      violations.push(`${workflowFile}:${job.name} inline permissions "${perms.inline}"`);
    }
    const allowedScopes = allowlist[`${workflowFile}:${job.name}`];
    for (const [scope, level] of perms.entries.entries()) {
      if (level === 'write' && !allowedScopes?.has(scope)) {
        violations.push(`${workflowFile}:${job.name} grants unallowlisted "${scope}: write"`);
      }
    }
  }

  return violations;
}

function findCheckoutCredentialViolations(workflowFile: string, yaml: string): {
  checkoutStepCount: number;
  violations: string[];
} {
  const jobs = extractJobs(yaml);
  let checkoutStepCount = 0;
  const violations: string[] = [];

  for (const job of jobs.values()) {
    for (const step of extractStepBlocks(job.body)) {
      if (/^\s*-?\s*uses:\s*actions\/checkout@/m.test(step)) {
        checkoutStepCount += 1;
        const withBlock = extractStepWithBlock(step);
        if (
          withBlock === null ||
          !/^\s+persist-credentials:\s*false\s*(?:#.*)?$/m.test(withBlock)
        ) {
          violations.push(
            `${workflowFile}:${job.name} actions/checkout step must set with.persist-credentials: false`,
          );
        }
      }
    }
  }

  return { checkoutStepCount, violations };
}

function findUnsafeRunExpressions(workflowFile: string, yaml: string): string[] {
  const jobs = extractJobs(yaml);
  const violations: string[] = [];

  for (const job of jobs.values()) {
    for (const step of extractStepBlocks(job.body)) {
      const script = extractStepRunScript(step);
      if (script === null) continue;
      for (const match of script.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
        const expr = (match[1] ?? '').trim();
        if (!SAFE_RUN_EXPRESSION_RE.test(expr)) {
          violations.push(`${workflowFile}:${job.name} unsafe run expression "\${{ ${expr} }}"`);
        }
      }
    }
  }

  return violations;
}

describe('All GitHub Actions workflows security hardening (.github/workflows/*)', () => {
  it('discovers all expected workflow files in .github/workflows/', () => {
    for (const requiredFile of REQUIRED_WORKFLOW_FILES) {
      expect(
        WORKFLOW_FILES,
        `expected .github/workflows/ to include "${requiredFile}"`,
      ).toContain(requiredFile);
    }
  });

  for (const workflowFile of WORKFLOW_FILES) {
    const workflowSource = WORKFLOW_SOURCES.get(workflowFile) ?? '';

    describe(workflowFile, () => {
      it('pins every external action reference to a 40-character lowercase commit SHA', () => {
        const usesMatches = [
          ...workflowSource.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)(?:\s+#.*)?$/gm),
        ];
        expect(
          usesMatches.length,
          `${workflowFile} must reference at least one action`,
        ).toBeGreaterThanOrEqual(1);
        expect(findUnpinnedActions(workflowSource)).toEqual([]);
      });

      it('declares empty top-level permissions: {} without top-level grants', () => {
        expect(
          hasEmptyTopLevelPermissions(workflowSource),
          `${workflowFile} must declare top-level permissions: {} and no top-level grants`,
        ).toBe(true);
      });

      it('enforces least-privilege job permissions with explicit write allowlist', () => {
        expect(findUnallowlistedWritePermissions(workflowFile, workflowSource)).toEqual([]);
      });

      it('disables credential persistence on every actions/checkout step', () => {
        const { violations } = findCheckoutCredentialViolations(workflowFile, workflowSource);
        expect(violations).toEqual([]);
      });

      it('does not interpolate untrusted ${{ ... }} expressions inside run: blocks', () => {
        expect(findUnsafeRunExpressions(workflowFile, workflowSource)).toEqual([]);
      });
    });
  }
});

describe('Workflow security validator unit checks', () => {
  it('flags unpinned external actions while allowing 40-char SHAs and local ./ actions', () => {
    const yaml = [
      'jobs:',
      '  test:',
      '    steps:',
      '      - uses: ./local-action',
      '      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262',
      '      - uses: actions/setup-node@v4',
    ].join('\n');
    expect(findUnpinnedActions(yaml)).toEqual(['actions/setup-node@v4']);
  });

  it('flags top-level permission grants and missing permissions: {}', () => {
    expect(hasEmptyTopLevelPermissions('name: Test\npermissions: {}\njobs:\n')).toBe(true);
    expect(hasEmptyTopLevelPermissions('name: Test\njobs:\n')).toBe(false);
    expect(hasEmptyTopLevelPermissions('name: Test\npermissions: read-all\njobs:\n')).toBe(false);
    expect(
      hasEmptyTopLevelPermissions('name: Test\npermissions:\n  contents: read\njobs:\n'),
    ).toBe(false);
  });

  it('flags write-all and unallowlisted job write permissions', () => {
    const yaml = [
      'jobs:',
      '  bad-inline:',
      '    permissions: write-all',
      '    steps:',
      '      - run: echo hi',
      '  bad-scope:',
      '    permissions:',
      '      contents: write',
      '    steps:',
      '      - run: echo hi',
    ].join('\n');
    expect(findUnallowlistedWritePermissions('other.yml', yaml)).toEqual([
      'other.yml:bad-inline inline permissions "write-all"',
      'other.yml:bad-scope grants unallowlisted "contents: write"',
    ]);
  });

  it('handles if: before with: on actions/checkout and rejects missing or true persist-credentials', () => {
    const yaml = [
      'jobs:',
      '  ok:',
      '    steps:',
      '      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262',
      "        if: steps.check.outputs.run == 'true'",
      '        with:',
      '          persist-credentials: false',
      '  bad-true:',
      '    steps:',
      '      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262',
      '        with:',
      '          persist-credentials: true',
      '  bad-missing:',
      '    steps:',
      '      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262',
    ].join('\n');
    const result = findCheckoutCredentialViolations('sample.yml', yaml);
    expect(result.checkoutStepCount).toBe(3);
    expect(result.violations).toHaveLength(2);
    expect(result.violations[0]).toContain('sample.yml:bad-true');
    expect(result.violations[1]).toContain('sample.yml:bad-missing');
  });

  it('rejects untrusted ${{ ... }} expressions in single-line and multi-line run: blocks while allowing needs.<job>.result and env:', () => {
    const yaml = [
      'jobs:',
      '  gate:',
      '    steps:',
      '      - name: Safe env and needs result',
      '        env:',
      '          TITLE: ${{ github.event.pull_request.title }}',
      '          SECRET_VAL: ${{ secrets.API_KEY }}',
      '        run: |',
      '          [ "${{ needs.check.result }}" = success ]',
      '          echo "$TITLE"',
      '      - name: Unsafe inline run',
      '        run: echo ${{ github.head_ref }}',
      '      - name: Unsafe multiline run',
      '        run: |',
      '          echo "${{ inputs.model }}"',
      '          echo "${{ secrets.ANTHROPIC_API_KEY }}"',
    ].join('\n');
    expect(findUnsafeRunExpressions('sample.yml', yaml)).toEqual([
      'sample.yml:gate unsafe run expression "${{ github.head_ref }}"',
      'sample.yml:gate unsafe run expression "${{ inputs.model }}"',
      'sample.yml:gate unsafe run expression "${{ secrets.ANTHROPIC_API_KEY }}"',
    ]);
  });
});

describe('CI workflow job-specific hardening (.github/workflows/ci.yml)', () => {
  const jobs = extractJobs(CI_WORKFLOW_SOURCE);

  it('pins all 6+ external actions and disables credential persistence on all 3 checkouts', () => {
    const usesMatches = [
      ...CI_WORKFLOW_SOURCE.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)(?:\s+#.*)?$/gm),
    ];
    expect(usesMatches.length).toBeGreaterThanOrEqual(6);

    const { checkoutStepCount, violations } = findCheckoutCredentialViolations(
      'ci.yml',
      CI_WORKFLOW_SOURCE,
    );
    expect(checkoutStepCount).toBe(3);
    expect(violations).toEqual([]);
  });

  it('scopes contents: read only to check, e2e, and scores while keeping ci-ok empty', () => {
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
  const jobs = extractJobs(CI_WORKFLOW_SOURCE);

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
      /^\s*-\s+run:\s*npm run lighthouse -- --skip-build --assert-min=95(?:\s+--assert-categories=[a-zA-Z,]+)?(?:\s+--runs=\d+)?\s*$/m.test(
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
