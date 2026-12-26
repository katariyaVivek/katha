// Polls the GitHub Check Runs API until the "CI passed" check for a commit succeeds.
// Used by .github/workflows/pages.yml so GitHub Pages only deploys commits that passed CI.
import { pathToFileURL } from 'node:url';

export const DEFAULT_CHECK_NAME = 'CI passed';
export const DEFAULT_INTERVAL_MS = 15_000;
export const DEFAULT_TIMEOUT_MS = 35 * 60 * 1000;

export function evaluateCheckRuns(checkRuns, checkName = DEFAULT_CHECK_NAME) {
  const matching = (Array.isArray(checkRuns) ? checkRuns : [])
    .filter((run) => run && run.name === checkName)
    .sort((a, b) => (Number(b.id) || 0) - (Number(a.id) || 0));

  if (matching.length === 0) {
    return { state: 'pending', detail: `No "${checkName}" check run found yet` };
  }

  const latest = matching[0];
  if (latest.status !== 'completed') {
    return {
      state: 'pending',
      detail: `Check "${checkName}" (#${latest.id}) is currently ${latest.status}`,
    };
  }

  if (latest.conclusion === 'success') {
    return {
      state: 'passed',
      detail: `Check "${checkName}" (#${latest.id}) succeeded`,
    };
  }

  return {
    state: 'failed',
    detail: `Check "${checkName}" (#${latest.id}) completed with conclusion "${latest.conclusion}"`,
  };
}

export async function waitForCiCheck({
  repository,
  sha,
  token,
  checkName = DEFAULT_CHECK_NAME,
  intervalMs = DEFAULT_INTERVAL_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchFn = globalThis.fetch,
  sleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  nowFn = () => Date.now(),
  logFn = (msg) => console.log(msg),
}) {
  if (!repository || !repository.includes('/')) {
    throw new Error(`Invalid repository "${repository}"; expected "owner/repo"`);
  }
  if (!sha) {
    throw new Error('Missing commit SHA');
  }

  const encodedCheckName = encodeURIComponent(checkName);
  const url = `https://api.github.com/repos/${repository}/commits/${sha}/check-runs?check_name=${encodedCheckName}&per_page=100`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const deadline = nowFn() + timeoutMs;

  while (true) {
    const response = await fetchFn(url, { headers });

    if (response.status >= 500 && response.status < 600) {
      if (nowFn() >= deadline) {
        throw new Error(`Timed out after transient GitHub API HTTP ${response.status} errors`);
      }
      logFn(`GitHub API returned HTTP ${response.status}; retrying in ${intervalMs}ms...`);
      await sleepFn(intervalMs);
      continue;
    }

    if (!response.ok) {
      throw new Error(`GitHub Check Runs API returned HTTP ${response.status} for ${repository}@${sha}`);
    }

    const payload = await response.json();
    const evaluation = evaluateCheckRuns(payload?.check_runs, checkName);
    logFn(evaluation.detail);

    if (evaluation.state === 'passed') {
      return evaluation;
    }
    if (evaluation.state === 'failed') {
      throw new Error(evaluation.detail);
    }

    if (nowFn() >= deadline) {
      throw new Error(`Timed out waiting for "${checkName}" check on ${repository}@${sha}`);
    }

    await sleepFn(intervalMs);
  }
}

async function main() {
  const repository = process.env.GITHUB_REPOSITORY ?? '';
  const sha = process.env.GITHUB_SHA ?? '';
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
  const checkName = process.env.CI_CHECK_NAME || DEFAULT_CHECK_NAME;
  const intervalMs = Number(process.env.CI_POLL_INTERVAL_MS || DEFAULT_INTERVAL_MS);
  const timeoutMs = Number(process.env.CI_WAIT_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);

  await waitForCiCheck({ repository, sha, token, checkName, intervalMs, timeoutMs });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
