// Merges the score files that suite runs write into .scores/*.json into scores/latest.json.
// Each file maps a metric name to { "value": number, "better": "higher" | "lower" }.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readScoreFile } from './score-schema.mjs';

function main() {
  const dir = '.scores';
  const latest = {};
  if (existsSync(dir)) {
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
      const part = readScoreFile(join(dir, file));
      for (const [metric, score] of Object.entries(part)) {
        if (metric in latest) throw new Error(`${metric} is written by two score files`);
        latest[metric] = score;
      }
    }
  }
  mkdirSync('scores', { recursive: true });
  writeFileSync('scores/latest.json', JSON.stringify(latest, null, 2) + '\n');
  console.log(`scores/latest.json: ${Object.keys(latest).length} metrics`);
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
