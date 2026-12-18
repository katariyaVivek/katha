// Fails when any metric in scores/baseline.json is missing from scores/latest.json, has a
// mismatched direction, or got worse. When --base-ref <git-ref> is passed, also verifies that
// scores/baseline.json did not delete metrics, flip directions, or regress relative to <git-ref>.
// A PR that raises a score updates scores/baseline.json in the same PR. Scores only go up.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { isWorse, parseScoreJson, readScoreFile } from './score-schema.mjs';

function parseArgs(argv) {
  let baseRef = null;
  let allowBaselineDrop = false;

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
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { baseRef, allowBaselineDrop };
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
    ...droppedMetrics.map(
      ({ metric, from, to, better }) =>
        `- \`${metric}\`: ${from} -> ${to} (${better} is better)`,
    ),
    '',
  ];
  appendFileSync(summaryPath, lines.join('\n'));
}

function main() {
  const { baseRef, allowBaselineDrop } = parseArgs(process.argv.slice(2));
  const baseline = readScoreFile('scores/baseline.json');
  const latest = readScoreFile('scores/latest.json');

  let failed = false;

  if (baseRef !== null) {
    const refBaseline = readBaselineFromGit(baseRef);
    const droppedMetrics = [];

    for (const [metric, refBase] of Object.entries(refBaseline)) {
      const currentBase = baseline[metric];
      if (!currentBase) {
        console.log(`FAIL ${metric}: removed from scores/baseline.json (${baseRef} baseline ${refBase.value})`);
        failed = true;
        continue;
      }
      if (currentBase.better !== refBase.better) {
        console.log(
          `FAIL ${metric}: baseline direction mismatch (current "${currentBase.better}", ${baseRef} "${refBase.better}")`,
        );
        failed = true;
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
          failed = true;
        }
      }
    }

    writeDroppedSummary(baseRef, droppedMetrics);
  }

  for (const [metric, base] of Object.entries(baseline)) {
    const now = latest[metric];
    if (!now) {
      console.log(`FAIL ${metric}: missing (baseline ${base.value})`);
      failed = true;
      continue;
    }
    if (now.better !== base.better) {
      console.log(`FAIL ${metric}: direction mismatch (latest "${now.better}", baseline "${base.better}")`);
      failed = true;
      continue;
    }
    const worse = isWorse(now.value, base.value, base.better);
    console.log(`${worse ? 'FAIL' : 'ok  '} ${metric}: ${now.value} (baseline ${base.value}, ${base.better} is better)`);
    if (worse) failed = true;
  }

  for (const metric of Object.keys(latest)) {
    if (!(metric in baseline)) console.log(`new  ${metric}: ${latest[metric].value} (add it to scores/baseline.json)`);
  }

  if (failed) {
    console.error('A score check failed. Fix the code; never lower scores/baseline.json.');
    process.exit(1);
  }
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
