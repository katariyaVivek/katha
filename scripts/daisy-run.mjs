// Standalone Playwright DAISY accessibility conformance runner.
// Dynamically discovers all `<li class="test">` pass criteria from the 12 pinned unpacked EPUB 3
// books under `.suites/daisy-accessibility/content/`, packages each covered book in memory via
// `packageEpubDirectory`, runs explicit per-criterion checks from `scripts/daisy-checks.mjs` in
// isolated headless Chromium with loopback-only networking, and writes `.scores/daisy.json`.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { DAISY_CHECKS } from './daisy-checks.mjs';
import { validateScoreMap } from './score-schema.mjs';
import { packageEpubDirectory } from './w3c-zip.mjs';

const DEFAULT_SUITE_CONTENT_DIR = '.suites/daisy-accessibility/content';
const DEFAULT_SCORE_FILE = '.scores/daisy.json';
export const EXPECTED_DAISY_BOOKS = 12;
export const EXPECTED_DAISY_CRITERIA = 120;
const ALLOWED_PROTOCOLS = new Set(['data:', 'blob:', 'about:']);
const NAV_CANDIDATE_PATHS = [
  'EPUB/xhtml/nav.xhtml',
  'EPUB/Text/nav.xhtml',
  'EPUB/Text/index.xhtml',
];

function decodeBasicEntities(text) {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * Resolves the navigation document path inside an unpacked DAISY EPUB directory.
 * @param {string} bookDir
 * @returns {string}
 */
export function findDaisyNavDocument(bookDir) {
  for (const relPath of NAV_CANDIDATE_PATHS) {
    const fullPath = join(bookDir, relPath);
    if (existsSync(fullPath)) {
      return fullPath;
    }
  }
  throw new Error(
    `Missing navigation document in DAISY book "${bookDir}". Expected one of: ${NAV_CANDIDATE_PATHS.join(', ')}`,
  );
}

/**
 * Extracts `<li class="test">` pass criteria from a DAISY navigation XHTML string.
 * @param {string} navHtml
 * @param {string} bookId
 * @returns {Array<{ bookId: string, id: string, href: string, label: string }>}
 */
export function parseDaisyNavCriteria(navHtml, bookId) {
  const criteria = [];
  const liRegex = /<li\b[^>]*\bclass\s*=\s*["'][^"']*\btest\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi;

  for (const match of navHtml.matchAll(liRegex)) {
    const inner = match[1] ?? '';
    const linkMatch = inner.match(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) {
      throw new Error(`DAISY book "${bookId}" has <li class="test"> without an <a href="..."> link`);
    }
    const href = linkMatch[1].trim();
    const hashIndex = href.indexOf('#');
    const id = hashIndex >= 0 ? href.slice(hashIndex + 1).trim() : '';
    if (!id) {
      throw new Error(`DAISY book "${bookId}" criterion link "${href}" is missing a fragment ID`);
    }
    const label = decodeBasicEntities(linkMatch[2].replace(/<[^>]+>/g, ''))
      .replace(/\s+/g, ' ')
      .trim();
    criteria.push({ bookId, id, href, label });
  }

  return criteria;
}

/**
 * Dynamically discovers all unpacked DAISY books and their `<li class="test">` criteria
 * under `.suites/daisy-accessibility/content/`.
 * @param {string} [contentDir]
 * @returns {{ books: string[], criteria: Array<{ bookId: string, id: string, href: string, label: string }> }}
 */
export function discoverDaisyCriteria(contentDir = DEFAULT_SUITE_CONTENT_DIR) {
  if (!existsSync(contentDir)) {
    throw new Error(
      `Missing DAISY test suite at "${contentDir}". Run "npm run suites:fetch" first.`,
    );
  }

  const books = readdirSync(contentDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort();

  const criteria = [];
  const seenIds = new Map();

  for (const bookId of books) {
    const bookDir = join(contentDir, bookId);
    const navPath = findDaisyNavDocument(bookDir);
    const navHtml = readFileSync(navPath, 'utf8');
    const bookCriteria = parseDaisyNavCriteria(navHtml, bookId);
    for (const item of bookCriteria) {
      if (seenIds.has(item.id)) {
        throw new Error(
          `Duplicate DAISY criterion ID "${item.id}" in "${bookId}" (already seen in "${seenIds.get(item.id)}")`,
        );
      }
      seenIds.set(item.id, bookId);
      criteria.push(item);
    }
  }

  return { books, criteria };
}

/**
 * Asserts that the discovered DAISY corpus matches the pinned book and criterion counts.
 * @param {{ books: string[], criteria: Array<{ bookId: string, id: string, href: string, label: string }> }} discovered
 * @param {{ expectedBooks?: number, expectedCriteria?: number, contentDir?: string }} [options]
 */
export function validateDaisyCorpusCounts(discovered, options = {}) {
  const expectedBooks = options.expectedBooks ?? EXPECTED_DAISY_BOOKS;
  const expectedCriteria = options.expectedCriteria ?? EXPECTED_DAISY_CRITERIA;
  const bookCount = discovered.books.length;
  const criteriaCount = discovered.criteria.length;

  const mismatches = [];
  if (bookCount !== expectedBooks) {
    mismatches.push(`expected ${expectedBooks} books, found ${bookCount}`);
  }
  if (criteriaCount !== expectedCriteria) {
    mismatches.push(`expected ${expectedCriteria} criteria, found ${criteriaCount}`);
  }

  if (mismatches.length > 0) {
    const location = options.contentDir ? ` in "${options.contentDir}"` : '';
    throw new Error(
      `Unexpected DAISY corpus size${location}: ${mismatches.join('; ')}. Run "npm run suites:fetch" to restore the pinned suite.`,
    );
  }
}

export function roundScore(numerator, denominator) {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    throw new Error(`Invalid score ratio: ${numerator} / ${denominator}`);
  }
  return Math.round((numerator / denominator) * 1e6) / 1e6;
}

function removeStaleScoreFile(scoreFile) {
  if (existsSync(scoreFile)) {
    rmSync(scoreFile, { force: true });
  }
}

function findFreePort() {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer();
    server.unref();
    server.on('error', rejectPort);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => rejectPort(new Error('Could not determine ephemeral TCP port')));
        return;
      }
      const { port } = address;
      server.close((err) => {
        if (err) rejectPort(err);
        else resolvePort(port);
      });
    });
  });
}

export function parseDaisyRunArgs(argv = process.argv.slice(2)) {
  let skipBuild = false;

  for (const arg of argv) {
    if (arg === '--skip-build') {
      skipBuild = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { skipBuild };
}

export function ensureDistBuilt(cwd, options = {}) {
  const { skipBuild = false, runBuild } = options;
  const distIndexPath = join(cwd, 'dist', 'index.html');
  if (skipBuild) {
    if (!existsSync(distIndexPath)) {
      throw new Error(
        `Missing "${distIndexPath}" with --skip-build. Run "npm run build" or omit --skip-build.`,
      );
    }
    return false;
  }
  if (runBuild) {
    runBuild(cwd);
    return true;
  }
  console.log('Running vite build before DAISY checks...');
  const res = spawnSync(
    process.execPath,
    [join(cwd, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'],
    {
      cwd,
      stdio: 'inherit',
    },
  );
  if (res.status !== 0) {
    throw new Error(`vite build failed with exit code ${res.status ?? 'unknown'}`);
  }
  return true;
}

async function waitForServerReady(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Server not listening yet.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for vite preview at ${url}`);
}

async function startPreviewServer(cwd, port) {
  const viteBin = join(cwd, 'node_modules', 'vite', 'bin', 'vite.js');
  const child = spawn(
    process.execPath,
    [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  let stderrBuf = '';
  child.stderr.on('data', (chunk) => {
    stderrBuf += String(chunk);
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForServerReady(baseUrl);
  } catch (err) {
    child.kill('SIGTERM');
    throw new Error(
      `${err instanceof Error ? err.message : String(err)}${stderrBuf ? `\n${stderrBuf.trim()}` : ''}`,
    );
  }

  return {
    baseUrl,
    async stop() {
      if (child.exitCode !== null || child.killed) return;
      child.kill('SIGTERM');
      await new Promise((resolveStop) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolveStop();
        }, 5000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolveStop();
        });
      });
    },
  };
}

export function isAllowedRequestUrl(rawUrl, allowedOrigin) {
  try {
    const parsed = new URL(rawUrl);
    if (ALLOWED_PROTOCOLS.has(parsed.protocol)) return true;
    return parsed.origin === allowedOrigin;
  } catch {
    return false;
  }
}

export function isAllowedWebSocketUrl(rawUrl, allowedOrigin) {
  try {
    const parsed = new URL(rawUrl);
    const allowed = new URL(allowedOrigin);
    return parsed.protocol === 'ws:' && parsed.host === allowed.host;
  } catch {
    return false;
  }
}

export function finalizeCheckOutcome(outcome, blockedUrls) {
  if (outcome.pass && blockedUrls.length > 0) {
    return {
      pass: false,
      detail: `Blocked outbound network request(s): ${blockedUrls.join(', ')}`,
    };
  }
  return outcome;
}

export async function runDaisySuite(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const contentDir = resolve(cwd, options.contentDir ?? DEFAULT_SUITE_CONTENT_DIR);
  const scoreFile = resolve(cwd, options.scoreFile ?? DEFAULT_SCORE_FILE);
  const skipBuild = options.skipBuild ?? false;
  const checks = options.checks ?? DAISY_CHECKS;
  const expectedBooks = options.expectedBooks ?? EXPECTED_DAISY_BOOKS;
  const expectedCriteria = options.expectedCriteria ?? EXPECTED_DAISY_CRITERIA;

  // Always withhold/delete score output until a full run completes cleanly.
  removeStaleScoreFile(scoreFile);

  const { books, criteria } = discoverDaisyCriteria(contentDir);
  validateDaisyCorpusCounts({ books, criteria }, { expectedBooks, expectedCriteria, contentDir });
  const criteriaById = new Map(criteria.map((c) => [c.id, c]));

  const seenCheckIds = new Set();
  for (const check of checks) {
    if (seenCheckIds.has(check.id)) {
      throw new Error(`Duplicate registered DAISY check "${check.id}"`);
    }
    seenCheckIds.add(check.id);

    const discovered = criteriaById.get(check.id);
    if (!discovered) {
      throw new Error(`Registered DAISY check "${check.id}" not found in ${contentDir}`);
    }
    if (discovered.bookId !== check.book) {
      throw new Error(
        `Registered DAISY check "${check.id}" specifies book "${check.book}", but suite defines it in "${discovered.bookId}"`,
      );
    }
  }

  const checkById = new Map(checks.map((check) => [check.id, check]));

  ensureDistBuilt(cwd, { skipBuild });
  const port = await findFreePort();
  const preview = await startPreviewServer(cwd, port);

  const epubBufferCache = new Map();
  const getEpubBuffer = (bookId) => {
    if (!epubBufferCache.has(bookId)) {
      epubBufferCache.set(bookId, packageEpubDirectory(join(contentDir, bookId)));
    }
    return epubBufferCache.get(bookId);
  };

  const results = [];
  let passed = 0;
  let failed = 0;
  let browser = null;

  try {
    const executablePath = process.env.PW_CHROMIUM_PATH;
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
    });

    for (const criterion of criteria) {
      const check = checkById.get(criterion.id);
      if (!check) {
        results.push({
          id: criterion.id,
          book: criterion.bookId,
          status: 'not_covered',
          detail: 'No automated check registered',
        });
        continue;
      }

      const epubBuffer = getEpubBuffer(check.book);
      const blockedUrls = [];

      const context = await browser.newContext({
        baseURL: preview.baseUrl,
        viewport: { width: 1280, height: 800 },
        serviceWorkers: 'block',
      });

      await context.route('**/*', async (route) => {
        const reqUrl = route.request().url();
        if (isAllowedRequestUrl(reqUrl, preview.baseUrl)) {
          await route.continue();
          return;
        }
        blockedUrls.push(reqUrl);
        await route.abort('blockedbyclient');
      });

      await context.routeWebSocket('**/*', (ws) => {
        const wsUrl = ws.url();
        if (isAllowedWebSocketUrl(wsUrl, preview.baseUrl)) {
          ws.connectToServer();
          return;
        }
        blockedUrls.push(wsUrl);
        void ws.close({ code: 1008, reason: 'Blocked by DAISY runner isolation' });
      });

      let outcome;
      try {
        const page = await context.newPage();
        if (typeof check.initPage === 'function') {
          await check.initPage(page);
        }
        await page.goto(preview.baseUrl, { waitUntil: 'domcontentloaded' });
        const loadEpub = async (bookId = check.book) => {
          const targetBuffer = getEpubBuffer(bookId);
          await page.locator('#epub-file-input').setInputFiles({
            name: `${bookId}.epub`,
            mimeType: 'application/epub+zip',
            buffer: targetBuffer,
          });
        };
        if (check.autoLoad !== false) {
          await loadEpub(check.book);
        }
        outcome = await check.run({
          page,
          context,
          baseUrl: preview.baseUrl,
          blockedUrls,
          testId: check.id,
          bookId: check.book,
          criterion,
          loadEpub,
        });
      } catch (err) {
        outcome = {
          pass: false,
          detail: `Check threw error: ${err instanceof Error ? err.message : String(err)}`,
        };
      } finally {
        await context.close();
      }

      outcome = finalizeCheckOutcome(outcome, blockedUrls);

      const status = outcome.pass ? 'pass' : 'fail';
      if (outcome.pass) passed += 1;
      else failed += 1;

      results.push({ id: check.id, book: check.book, status, detail: outcome.detail });
      console.log(`${outcome.pass ? 'PASS' : 'FAIL'} ${check.book}/${check.id}: ${outcome.detail}`);
    }
  } finally {
    if (browser) {
      await browser.close();
    }
    await preview.stop();
  }

  const covered = checks.length;
  const total = criteria.length;
  const notCovered = total - covered;

  const scoreData = validateScoreMap(
    {
      'daisy.passRate': { value: roundScore(passed, covered), better: 'higher' },
      'daisy.covered': { value: roundScore(covered, total), better: 'higher' },
    },
    scoreFile,
  );

  mkdirSync(resolve(scoreFile, '..'), { recursive: true });
  writeFileSync(scoreFile, JSON.stringify(scoreData, null, 2) + '\n');

  console.log('');
  console.log(
    `DAISY accessibility summary (${books.length} books): ${passed}/${covered} passed (${(scoreData['daisy.passRate'].value * 100).toFixed(1)}%), ` +
      `${failed} failed, ${notCovered} not_covered (${covered}/${total} covered = ${(scoreData['daisy.covered'].value * 100).toFixed(1)}%)`,
  );
  console.log(`Wrote ${scoreFile}`);

  return {
    books,
    passed,
    failed,
    covered,
    notCovered,
    total,
    scoreData,
    results,
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  Promise.resolve()
    .then(() => {
      const { skipBuild } = parseDaisyRunArgs(process.argv.slice(2));
      return runDaisySuite({ skipBuild });
    })
    .catch((err) => {
      removeStaleScoreFile(resolve(process.cwd(), DEFAULT_SCORE_FILE));
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
