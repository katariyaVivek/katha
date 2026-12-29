// Standalone Playwright W3C EPUB 3 conformance runner.
// Packages each covered test directory under `.suites/w3c-epub-tests/tests/<id>`, opens it in
// Katha via `vite preview` + headless Chromium with loopback-only networking, runs the explicit
// per-test check from `scripts/w3c-checks.mjs`, and writes `.scores/w3c.json`.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { validateScoreMap } from './score-schema.mjs';
import { W3C_CHECKS } from './w3c-checks.mjs';
import { packageEpubDirectory } from './w3c-zip.mjs';

const DEFAULT_SUITE_TESTS_DIR = '.suites/w3c-epub-tests/tests';
const DEFAULT_SCORE_FILE = '.scores/w3c.json';
const TEMPLATE_PREFIX = 'xx-';
const ALLOWED_PROTOCOLS = new Set(['data:', 'blob:', 'about:']);
export const SYNTHETIC_DOCUMENT_HTML =
  '<!doctype html><html><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>External link stub</title></head><body>External link stub</body></html>';

export function listNonTemplateW3cTests(testsDir = DEFAULT_SUITE_TESTS_DIR) {
  if (!existsSync(testsDir)) {
    throw new Error(
      `Missing W3C test suite at "${testsDir}". Run "npm run suites:fetch" first.`,
    );
  }
  return readdirSync(testsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith(TEMPLATE_PREFIX))
    .map((entry) => entry.name)
    .sort();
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

export function parseW3cRunArgs(argv = process.argv.slice(2)) {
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
  console.log('Running vite build before W3C checks...');
  const res = spawnSync(process.execPath, [join(cwd, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], {
    cwd,
    stdio: 'inherit',
  });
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

export function matchSyntheticDocumentRoute(request, allowedUrls) {
  if (!Array.isArray(allowedUrls) || allowedUrls.length === 0) return false;
  if (typeof request.resourceType !== 'function' || request.resourceType() !== 'document') {
    return false;
  }
  if (typeof request.isNavigationRequest === 'function' && !request.isNavigationRequest()) {
    return false;
  }
  if (typeof request.frame === 'function') {
    try {
      const frame = request.frame();
      if (frame && typeof frame.parentFrame === 'function' && frame.parentFrame() !== null) {
        return false;
      }
    } catch {
      // Detached or not-yet-attached frame; fall through to exact URL check.
    }
  }
  let reqNormalized;
  try {
    const parsed = new URL(request.url());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    parsed.hash = '';
    reqNormalized = parsed.href;
  } catch {
    return false;
  }
  for (const rawAllowed of allowedUrls) {
    try {
      const parsedAllowed = new URL(rawAllowed);
      if (parsedAllowed.protocol !== 'https:' && parsedAllowed.protocol !== 'http:') continue;
      parsedAllowed.hash = '';
      if (parsedAllowed.href === reqNormalized) {
        return true;
      }
    } catch {
      // Ignore malformed allowlist entries.
    }
  }
  return false;
}

export function createContextRouteHandler(allowedOrigin, blockedUrls, syntheticDocumentUrls = []) {
  return async (route) => {
    const request = route.request();
    const reqUrl = request.url();
    if (isAllowedRequestUrl(reqUrl, allowedOrigin)) {
      await route.continue();
      return;
    }
    if (matchSyntheticDocumentRoute(request, syntheticDocumentUrls)) {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: SYNTHETIC_DOCUMENT_HTML,
      });
      return;
    }
    blockedUrls.push(reqUrl);
    await route.abort('blockedbyclient');
  };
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

export async function runW3cSuite(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const testsDir = resolve(cwd, options.testsDir ?? DEFAULT_SUITE_TESTS_DIR);
  const scoreFile = resolve(cwd, options.scoreFile ?? DEFAULT_SCORE_FILE);
  const skipBuild = options.skipBuild ?? false;

  // Always withhold/delete score output until a full run completes cleanly.
  removeStaleScoreFile(scoreFile);

  const allTests = listNonTemplateW3cTests(testsDir);
  const allTestSet = new Set(allTests);

  for (const check of W3C_CHECKS) {
    if (!allTestSet.has(check.id)) {
      throw new Error(`Registered W3C check "${check.id}" not found in ${testsDir}`);
    }
  }

  ensureDistBuilt(cwd, { skipBuild });
  const port = await findFreePort();
  const preview = await startPreviewServer(cwd, port);

  const executablePath = process.env.PW_CHROMIUM_PATH;
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });

  const results = [];
  let passed = 0;
  let failed = 0;

  const checkById = new Map(W3C_CHECKS.map((check) => [check.id, check]));

  try {
    for (const check of W3C_CHECKS) {
      const testDir = join(testsDir, check.id);
      const epubBuffer = packageEpubDirectory(testDir, check.packageOptions);
      const blockedUrls = [];

      const context = await browser.newContext({
        baseURL: preview.baseUrl,
        viewport: { width: 1280, height: 800 },
        serviceWorkers: 'block',
      });

      await context.route(
        '**/*',
        createContextRouteHandler(preview.baseUrl, blockedUrls, check.syntheticDocumentUrls),
      );

      await context.routeWebSocket('**/*', (ws) => {
        const wsUrl = ws.url();
        if (isAllowedWebSocketUrl(wsUrl, preview.baseUrl)) {
          ws.connectToServer();
          return;
        }
        blockedUrls.push(wsUrl);
        void ws.close({ code: 1008, reason: 'Blocked by W3C runner isolation' });
      });

      let outcome;
      try {
        const page = await context.newPage();
        await page.goto(preview.baseUrl, { waitUntil: 'domcontentloaded' });
        const loadEpub = async (targetTestId) => {
          if (!allTestSet.has(targetTestId)) {
            throw new Error(`W3C test "${targetTestId}" not found in ${testsDir}`);
          }
          const targetCheck = checkById.get(targetTestId);
          const targetBuffer = packageEpubDirectory(join(testsDir, targetTestId), targetCheck?.packageOptions);
          await page.locator('#epub-file-input').setInputFiles({
            name: `${targetTestId}.epub`,
            mimeType: 'application/epub+zip',
            buffer: targetBuffer,
          });
        };
        await page.locator('#epub-file-input').setInputFiles({
          name: `${check.id}.epub`,
          mimeType: 'application/epub+zip',
          buffer: epubBuffer,
        });
        outcome = await check.run({
          page,
          context,
          baseUrl: preview.baseUrl,
          blockedUrls,
          testId: check.id,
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

      results.push({ id: check.id, group: check.group, status, detail: outcome.detail });
      console.log(`${outcome.pass ? 'PASS' : 'FAIL'} ${check.id}: ${outcome.detail}`);
    }
  } finally {
    await browser.close();
    await preview.stop();
  }

  const covered = W3C_CHECKS.length;
  const total = allTests.length;
  const notCovered = total - covered;

  const scoreData = validateScoreMap(
    {
      'w3c.passRate': { value: roundScore(passed, covered), better: 'higher' },
      'w3c.covered': { value: roundScore(covered, total), better: 'higher' },
    },
    scoreFile,
  );

  mkdirSync(resolve(scoreFile, '..'), { recursive: true });
  writeFileSync(scoreFile, JSON.stringify(scoreData, null, 2) + '\n');

  console.log('');
  console.log(
    `W3C EPUB 3 summary: ${passed}/${covered} passed (${(scoreData['w3c.passRate'].value * 100).toFixed(1)}%), ` +
      `${failed} failed, ${notCovered} not_covered (${covered}/${total} covered = ${(scoreData['w3c.covered'].value * 100).toFixed(1)}%)`,
  );
  console.log(`Wrote ${scoreFile}`);

  return {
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
      const { skipBuild } = parseW3cRunArgs(process.argv.slice(2));
      return runW3cSuite({ skipBuild });
    })
    .catch((err) => {
      removeStaleScoreFile(resolve(process.cwd(), DEFAULT_SCORE_FILE));
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
