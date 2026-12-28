// Fails when any metric in scores/baseline.json is missing from scores/latest.json, has a
// mismatched direction, or got worse. When --base-ref <git-ref> is passed, also verifies that
// scores/baseline.json did not delete metrics, flip directions, or regress relative to <git-ref>.
// In strict mode (--base-ref or --strict-baseline), also fails if any metric improved over
// scores/baseline.json or is missing from scores/baseline.json.
// A PR that raises a score updates scores/baseline.json in the same PR. Scores only go up.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isBetter, isWorse, parseScoreJson, readScoreFile } from './score-schema.mjs';

const DEFAULT_PDNC_AI_METRIC_RE =
  /^pdnc\.(?:speakerAccuracy|mapEdgeAgreement)\.ai(?:\.(?:dev|heldOut))?$/;
const PROVIDER_PDNC_AI_METRIC_RE =
  /^pdnc\.(?:speakerAccuracy|mapEdgeAgreement)\.ai\.([a-z0-9_-]+)(?:\.(?:dev|heldOut))?$/;

function getPdncAiFixtureDir(metric) {
  if (DEFAULT_PDNC_AI_METRIC_RE.test(metric)) {
    return 'scores/fixtures/pdnc';
  }
  const match = PROVIDER_PDNC_AI_METRIC_RE.exec(metric);
  if (match && match[1]) {
    return join('scores/fixtures/pdnc', match[1]);
  }
  return null;
}

function hasRecordedPdncFixtures(fixturesDir) {
  if (!existsSync(fixturesDir)) {
    return false;
  }
  const entries = readdirSync(fixturesDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith('.json') && entry.name !== 'manifest.json') {
      return true;
    }
  }
  const manifestPath = join(fixturesDir, 'manifest.json');
  if (existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (
        parsed &&
        typeof parsed === 'object' &&
        parsed.novels &&
        typeof parsed.novels === 'object' &&
        !Array.isArray(parsed.novels) &&
        Object.keys(parsed.novels).length > 0
      ) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

function isUnbackedPdncAiMetric(metric, latest) {
  if (metric in latest) {
    return false;
  }
  const fixtureDir = getPdncAiFixtureDir(metric);
  if (!fixtureDir) {
    return false;
  }
  return !hasRecordedPdncFixtures(fixtureDir);
}

function parseArgs(argv) {
  let baseRef = null;
  let allowBaselineDrop = false;
  let strictBaseline = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base-ref') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--base-ref requires a git reference argument');
      }
      baseRef = next;
      i += 1;
    } else if (arg.startsWith('--base-ref=')) {
      const value = arg.slice('--base-ref='.length);
      if (!value) {
        throw new Error('--base-ref requires a git reference argument');
      }
      baseRef = value;
    } else if (arg === '--allow-baseline-drop') {
      allowBaselineDrop = true;
    } else if (arg === '--strict-baseline') {
      strictBaseline = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { baseRef, allowBaselineDrop, strictBaseline };
}

function readBaselineFromGit(baseRef) {
  const spec = `${baseRef}:scores/baseline.json`;
  let raw;
  try {
    raw = execFileSync('git', ['show', spec], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    const stderr = err && typeof err === 'object' && 'stderr' in err && err.stderr
      ? String(err.stderr).trim()
      : err instanceof Error
        ? err.message
        : String(err);
    throw new Error(`Failed to read ${spec} via git show: ${stderr}`);
  }
  return parseScoreJson(raw, spec);
}

function writeDroppedSummary(baseRef, droppedMetrics) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath || droppedMetrics.length === 0) return;

  const lines = [
    '### Allowed baseline drops (`allow-baseline-drop`)',
    '',
    `Compared against \`${baseRef}:scores/baseline.json\`:`,
    '',
    ...droppedMetrics.map(({ metric, from, to, better, removed }) =>
      removed
        ? `- \`${metric}\`: ${from} -> removed unbacked AI metric (${better} is better)`
        : `- \`${metric}\`: ${from} -> ${to} (${better} is better)`,
    ),
    '',
  ];
  appendFileSync(summaryPath, lines.join('\n'));
}

function main() {
  const { baseRef, allowBaselineDrop, strictBaseline } = parseArgs(process.argv.slice(2));
  const strict = strictBaseline || baseRef !== null;
  const baseline = readScoreFile('scores/baseline.json');
  const latest = readScoreFile('scores/latest.json');

  let hasRegression = false;
  let hasBaselineDrift = false;

  if (baseRef !== null) {
    const refBaseline = readBaselineFromGit(baseRef);
    const droppedMetrics = [];

    for (const [metric, refBase] of Object.entries(refBaseline)) {
      const currentBase = baseline[metric];
      if (!currentBase) {
        if (allowBaselineDrop && isUnbackedPdncAiMetric(metric, latest)) {
          console.log(
            `WARN ${metric}: removed unbacked AI metric from scores/baseline.json (${baseRef} baseline ${refBase.value}; allowed by --allow-baseline-drop)`,
          );
          droppedMetrics.push({
            metric,
            from: refBase.value,
            to: null,
            better: refBase.better,
            removed: true,
          });
          continue;
        }
        console.log(`FAIL ${metric}: removed from scores/baseline.json (${baseRef} baseline ${refBase.value})`);
        hasRegression = true;
        continue;
      }
      if (currentBase.better !== refBase.better) {
        console.log(
          `FAIL ${metric}: baseline direction mismatch (current "${currentBase.better}", ${baseRef} "${refBase.better}")`,
        );
        hasRegression = true;
        continue;
      }
      if (isWorse(currentBase.value, refBase.value, refBase.better)) {
        if (allowBaselineDrop) {
          console.log(
            `WARN ${metric}: baseline dropped ${refBase.value} -> ${currentBase.value} (${refBase.better} is better; allowed by --allow-baseline-drop)`,
          );
          droppedMetrics.push({
            metric,
            from: refBase.value,
            to: currentBase.value,
            better: refBase.better,
          });
        } else {
          console.log(
            `FAIL ${metric}: baseline regressed ${refBase.value} -> ${currentBase.value} (${refBase.better} is better, ${baseRef})`,
          );
          hasRegression = true;
        }
      }
    }

    writeDroppedSummary(baseRef, droppedMetrics);
  }

  for (const [metric, base] of Object.entries(baseline)) {
    const now = latest[metric];
    if (!now) {
      console.log(`FAIL ${metric}: missing (baseline ${base.value})`);
      hasRegression = true;
      continue;
    }
    if (now.better !== base.better) {
      console.log(`FAIL ${metric}: direction mismatch (latest "${now.better}", baseline "${base.better}")`);
      hasRegression = true;
      continue;
    }
    if (isWorse(now.value, base.value, base.better)) {
      console.log(`FAIL ${metric}: ${now.value} (baseline ${base.value}, ${base.better} is better)`);
      hasRegression = true;
    } else if (isBetter(now.value, base.value, base.better)) {
      if (strict) {
        console.log(
          `FAIL ${metric}: ${now.value} improved over baseline ${base.value} (${base.better} is better; update scores/baseline.json)`,
        );
        hasBaselineDrift = true;
      } else {
        console.log(
          `WARN ${metric}: ${now.value} improved over baseline ${base.value} (${base.better} is better; update scores/baseline.json before opening a PR)`,
        );
      }
    } else {
      console.log(`ok   ${metric}: ${now.value} (baseline ${base.value}, ${base.better} is better)`);
    }
  }

  for (const metric of Object.keys(latest)) {
    if (!(metric in baseline)) {
      if (strict) {
        console.log(
          `FAIL ${metric}: ${latest[metric].value} missing from scores/baseline.json (add it to scores/baseline.json)`,
        );
        hasBaselineDrift = true;
      } else {
        console.log(
          `WARN ${metric}: ${latest[metric].value} missing from scores/baseline.json (add it to scores/baseline.json)`,
        );
      }
    }
  }

  if (hasRegression || hasBaselineDrift) {
    if (hasRegression && hasBaselineDrift) {
      console.error(
        'Score checks failed: fix regressions (never lower scores/baseline.json) and update scores/baseline.json for improved or new metrics.',
      );
    } else if (hasRegression) {
      console.error('A score check failed. Fix the code; never lower scores/baseline.json.');
    } else {
      console.error(
        'scores/baseline.json is out of date. Update scores/baseline.json to record improved or new metrics.',
      );
    }
    process.exit(1);
  }
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
