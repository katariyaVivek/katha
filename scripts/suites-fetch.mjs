// Downloads each outside test suite at its pinned commit into .suites/<name>/.
// Suites are listed in scripts/suites.json; see docs/TEST_SUITES.md. Never commit .suites/.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const suites = JSON.parse(readFileSync(new URL('./suites.json', import.meta.url), 'utf8'));
const root = '.suites';
mkdirSync(root, { recursive: true });

const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim();

for (const [name, { repo, commit }] of Object.entries(suites)) {
  const dir = join(root, name);
  if (existsSync(join(dir, '.git')) && git(dir, 'rev-parse', 'HEAD') === commit) {
    console.log(`${name}: already at ${commit.slice(0, 12)}`);
    continue;
  }
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, '.git'))) git(dir, 'init', '-q');
  git(dir, 'fetch', '-q', '--depth', '1', repo, commit);
  git(dir, 'checkout', '-q', '--force', 'FETCH_HEAD');
  console.log(`${name}: fetched ${commit.slice(0, 12)}`);
}
