// Merges the score files that suite runs write into .scores/*.json into scores/latest.json.
// Each file maps a metric name to { "value": number, "better": "higher" | "lower" }.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = '.scores';
const latest = {};
if (existsSync(dir)) {
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    const part = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    for (const [metric, score] of Object.entries(part)) {
      if (metric in latest) throw new Error(`${metric} is written by two score files`);
      if (typeof score?.value !== 'number' || !['higher', 'lower'].includes(score?.better)) {
        throw new Error(`${file}: ${metric} needs a numeric "value" and "better": "higher" or "lower"`);
      }
      latest[metric] = score;
    }
  }
}
mkdirSync('scores', { recursive: true });
writeFileSync('scores/latest.json', JSON.stringify(latest, null, 2) + '\n');
console.log(`scores/latest.json: ${Object.keys(latest).length} metrics`);
