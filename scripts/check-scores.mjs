// Fails when any metric in scores/baseline.json is missing from scores/latest.json or got worse.
// A PR that raises a score updates scores/baseline.json in the same PR. Scores only go up.
import { existsSync, readFileSync } from 'node:fs';

const read = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {});
const baseline = read('scores/baseline.json');
const latest = read('scores/latest.json');

let failed = false;
for (const [metric, base] of Object.entries(baseline)) {
  const now = latest[metric];
  if (!now) {
    console.log(`FAIL ${metric}: missing (baseline ${base.value})`);
    failed = true;
    continue;
  }
  const worse = base.better === 'lower' ? now.value > base.value + 1e-9 : now.value < base.value - 1e-9;
  console.log(`${worse ? 'FAIL' : 'ok  '} ${metric}: ${now.value} (baseline ${base.value}, ${base.better} is better)`);
  if (worse) failed = true;
}
for (const metric of Object.keys(latest)) {
  if (!(metric in baseline)) console.log(`new  ${metric}: ${latest[metric].value} (add it to scores/baseline.json)`);
}
if (failed) {
  console.error('A score went down or disappeared. Fix the code; never lower scores/baseline.json.');
  process.exit(1);
}
