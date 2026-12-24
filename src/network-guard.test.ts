import dgram, { createSocket as dgramCreateSocket, Socket as DgramSocket } from 'node:dgram';
import dns, {
  lookup as dnsLookup,
  lookupService as dnsLookupService,
  resolve as dnsResolve,
  resolve4 as dnsResolve4,
  Resolver as DnsResolver,
  resolveTxt as dnsResolveTxt,
} from 'node:dns';
import dnsPromises, {
  lookup as dnsPromisesLookup,
  lookupService as dnsPromisesLookupService,
  resolve as dnsPromisesResolve,
  resolve4 as dnsPromisesResolve4,
  Resolver as DnsPromisesResolver,
  resolveTxt as dnsPromisesResolveTxt,
} from 'node:dns/promises';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http, { get as httpGet, request as httpRequest } from 'node:http';
import http2, { connect as http2Connect } from 'node:http2';
import https, { get as httpsGet, request as httpsRequest } from 'node:https';
import net, { connect as netConnect, createConnection as netCreateConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join, posix, relative, resolve } from 'node:path';
import tls, { connect as tlsConnect } from 'node:tls';
import workerThreads, { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';

function stripCommentsPreservingStrings(source: string): string {
  return source.replace(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (match) => (match.startsWith('//') || match.startsWith('/*') ? ' ' : match),
  );
}

function stripStringsAndComments(source: string): string {
  return source.replace(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (match) => (match.startsWith('//') || match.startsWith('/*') ? ' ' : '""'),
  );
}

function collectE2eTypeScriptFiles(rootDir: string, currentDir = rootDir): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const fullPath = resolve(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectE2eTypeScriptFiles(rootDir, fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      const rel = relative(rootDir, fullPath).split('\\').join(posix.sep);
      results.push(rel);
    }
  }
  return results.sort();
}

function findPlaywrightOfflineGuardViolations(source: string, filePath: string): string[] {
  const codeWithStrings = stripCommentsPreservingStrings(source);
  const codeWithoutStrings = stripStringsAndComments(source);
  const normalizedPath = filePath.replaceAll('\\', '/');
  const isFixturesFile = normalizedPath === 'e2e/fixtures.ts';
  const violations: string[] = [];

  if (!isFixturesFile) {
    const playwrightImportRegex =
      /\bimport\s+(type\s+)?([\s\S]*?)\s+from\s+['"]@playwright\/test['"]/g;
    for (const match of codeWithStrings.matchAll(playwrightImportRegex)) {
      const isTypeOnlyImport = Boolean(match[1]);
      if (isTypeOnlyImport) {
        continue;
      }

      const importClause = (match[2] ?? '').trim();
      if (/^\*\s+as\s+/.test(importClause)) {
        violations.push(
          `${filePath}: namespace import from "@playwright/test" can bypass ./fixtures offlineGuard; import { test } from "./fixtures" instead`,
        );
        continue;
      }

      const namedBlockMatch = /\{([\s\S]*?)\}/.exec(importClause);
      if (!namedBlockMatch?.[1]) {
        continue;
      }

      const specifiers = namedBlockMatch[1]
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item.length > 0);

      for (const specifier of specifiers) {
        if (/^type\s+/.test(specifier)) {
          continue;
        }
        if (/^test(?:\s+as\s+[\w$]+)?$/.test(specifier)) {
          violations.push(
            `${filePath}: imports "test" from "@playwright/test" instead of "./fixtures" (bypasses offlineGuard)`,
          );
        }
      }
    }
  }

  const forbiddenBrowserCalls: ReadonlyArray<{ readonly pattern: RegExp; readonly label: string }> =
    [
      { pattern: /\bbrowser\.newPage\s*\(/, label: 'browser.newPage()' },
      { pattern: /\bchromium\.launch\s*\(/, label: 'chromium.launch()' },
      { pattern: /\bfirefox\.launch\s*\(/, label: 'firefox.launch()' },
      { pattern: /\bwebkit\.launch\s*\(/, label: 'webkit.launch()' },
      { pattern: /\blaunchPersistentContext\s*\(/, label: 'launchPersistentContext()' },
      { pattern: /\brequest\.newContext\s*\(/, label: 'request.newContext()' },
    ];

  for (const { pattern, label } of forbiddenBrowserCalls) {
    if (pattern.test(codeWithoutStrings)) {
      violations.push(
        `${filePath}: calls ${label}, which creates an unguarded browser, page, or API context bypassing offlineGuard`,
      );
    }
  }

  const newContextCount = Array.from(codeWithoutStrings.matchAll(/\bbrowser\.newContext\s*\(/g)).length;
  const installGuardCount = Array.from(
    codeWithoutStrings.matchAll(/(?<!function\s+)\binstallOfflineGuard\s*\(/g),
  ).length;
  const assertNoBlockedCount = Array.from(
    codeWithoutStrings.matchAll(/(?<!function\s+)\bassertNoBlockedRequests\s*\(/g),
  ).length;

  if (newContextCount > 0 && installGuardCount < newContextCount) {
    violations.push(
      `${filePath}: calls browser.newContext() ${String(newContextCount)} time(s) but calls installOfflineGuard() only ${String(installGuardCount)} time(s)`,
    );
  }

  if (newContextCount > 0 && assertNoBlockedCount < newContextCount) {
    violations.push(
      `${filePath}: calls browser.newContext() ${String(newContextCount)} time(s) but calls assertNoBlockedRequests() only ${String(assertNoBlockedCount)} time(s)`,
    );
  }

  return violations;
}

describe('offline network guard', () => {
  it('blocks globalThis.fetch with string, URL, and Request inputs', async () => {
    await expect(fetch('https://example.com')).rejects.toThrow(
      /Offline test guard blocked outbound network request via fetch to "https:\/\/example\.com"/,
    );
    await expect(fetch(new URL('https://example.com/books'))).rejects.toThrow(
      /https:\/\/example\.com\/books/,
    );
    await expect(fetch(new Request('https://example.com/api'))).rejects.toThrow(
      /https:\/\/example\.com\/api/,
    );
  });

  it('blocks globalThis.WebSocket with string and URL inputs', () => {
    expect(() => new WebSocket('wss://example.com/socket')).toThrow(
      /Offline test guard blocked outbound network request via WebSocket to "wss:\/\/example\.com\/socket"/,
    );
    expect(() => new WebSocket(new URL('ws://example.com/live'))).toThrow(
      /Offline test guard blocked outbound network request via WebSocket to "ws:\/\/example\.com\/live"/,
    );
  });

  it('blocks node:http get and request calls', () => {
    expect(() => http.get('http://example.com')).toThrow(
      /Offline test guard blocked outbound network request via node:http\.get to "http:\/\/example\.com"/,
    );
    expect(() => http.request({ hostname: 'example.com', port: 8080, path: '/book' })).toThrow(
      /http:\/\/example\.com:8080\/book/,
    );
    expect(() => httpGet('http://example.com/named')).toThrow(/http:\/\/example\.com\/named/);
    expect(() => httpRequest(new URL('http://example.com/url'))).toThrow(/http:\/\/example\.com\/url/);
  });

  it('blocks node:https get and request calls', () => {
    expect(() => https.get('https://example.com')).toThrow(
      /Offline test guard blocked outbound network request via node:https\.get to "https:\/\/example\.com"/,
    );
    expect(() => https.request({ hostname: 'api.example.com', path: '/v1/chat' })).toThrow(
      /https:\/\/api\.example\.com\/v1\/chat/,
    );
    expect(() => httpsGet('https://example.com/named')).toThrow(/https:\/\/example\.com\/named/);
    expect(() => httpsRequest(new URL('https://example.com/url'))).toThrow(
      /https:\/\/example\.com\/url/,
    );
  });

  it('blocks node:http2 connect calls (default and named imports)', () => {
    expect(() => http2.connect('https://example.com')).toThrow(
      /Offline test guard blocked outbound network request via node:http2\.connect to "https:\/\/example\.com"/,
    );
    expect(() => http2Connect(new URL('https://api.example.com/h2'))).toThrow(
      /Offline test guard blocked outbound network request via node:http2\.connect to "https:\/\/api\.example\.com\/h2"/,
    );
  });

  it('blocks node:net TCP connect, createConnection, and Socket.prototype.connect calls', () => {
    expect(() => net.connect(443, 'example.com')).toThrow(
      /Offline test guard blocked outbound network request via node:net\.connect to "example\.com:443"/,
    );
    expect(() => netConnect({ host: 'example.com', port: 80 })).toThrow(
      /Offline test guard blocked outbound network request via node:net\.connect to "example\.com:80"/,
    );
    expect(() => net.createConnection({ host: 'api.example.com', port: 8443 })).toThrow(
      /Offline test guard blocked outbound network request via node:net\.createConnection to "api\.example\.com:8443"/,
    );
    expect(() => netCreateConnection(8080, 'example.com')).toThrow(
      /Offline test guard blocked outbound network request via node:net\.createConnection to "example\.com:8080"/,
    );
    expect(() => new net.Socket().connect({ host: 'example.com', port: 9000 })).toThrow(
      /Offline test guard blocked outbound network request via node:net\.Socket\.prototype\.connect to "example\.com:9000"/,
    );
    expect(() => new net.Socket().connect(9001, 'example.com')).toThrow(
      /Offline test guard blocked outbound network request via node:net\.Socket\.prototype\.connect to "example\.com:9001"/,
    );
  });

  it('blocks node:tls connect calls (default and named imports)', () => {
    expect(() => tls.connect({ host: 'example.com', port: 443 })).toThrow(
      /Offline test guard blocked outbound network request via node:tls\.connect to "example\.com:443"/,
    );
    expect(() => tlsConnect(443, 'api.example.com')).toThrow(
      /Offline test guard blocked outbound network request via node:tls\.connect to "api\.example\.com:443"/,
    );
  });

  it('blocks node:dgram createSocket, Socket constructor, and Socket.prototype methods', () => {
    expect(() => dgram.createSocket('udp4')).toThrow(
      /Offline test guard blocked outbound network request via node:dgram\.createSocket to "udp4"/,
    );
    expect(() => dgramCreateSocket({ type: 'udp6' })).toThrow(
      /Offline test guard blocked outbound network request via node:dgram\.createSocket to "udp6"/,
    );
    const SocketCtor = dgram.Socket as unknown as new (
      typeOrOptions: dgram.SocketType | dgram.SocketOptions,
    ) => dgram.Socket;
    const NamedSocketCtor = DgramSocket as unknown as new (
      typeOrOptions: dgram.SocketType | dgram.SocketOptions,
    ) => dgram.Socket;
    expect(() => new SocketCtor('udp4')).toThrow(
      /Offline test guard blocked outbound network request via node:dgram\.Socket to "udp4"/,
    );
    expect(() => new NamedSocketCtor({ type: 'udp6' })).toThrow(
      /Offline test guard blocked outbound network request via node:dgram\.Socket to "udp6"/,
    );
    const fakeSocket = Object.create(dgram.Socket.prototype) as dgram.Socket;
    expect(() => fakeSocket.bind(5353, '0.0.0.0')).toThrow(
      /Offline test guard blocked outbound network request via node:dgram\.Socket\.prototype\.bind to "0\.0\.0\.0:5353"/,
    );
    expect(() => fakeSocket.send('hello', 53, '1.1.1.1')).toThrow(
      /Offline test guard blocked outbound network request via node:dgram\.Socket\.prototype\.send to "1\.1\.1\.1:53"/,
    );
    expect(() => fakeSocket.connect(53, '8.8.8.8')).toThrow(
      /Offline test guard blocked outbound network request via node:dgram\.Socket\.prototype\.connect to "8\.8\.8\.8:53"/,
    );
  });

  it('blocks node:worker_threads Worker constructor (default and named imports)', () => {
    expect(() => new workerThreads.Worker('./external-worker.mjs')).toThrow(
      /Offline test guard blocked outbound network request via node:worker_threads\.Worker to "\.\/external-worker\.mjs"/,
    );
    expect(() => new Worker(new URL('file:///tmp/worker.mjs'))).toThrow(
      /Offline test guard blocked outbound network request via node:worker_threads\.Worker to "file:\/\/\/tmp\/worker\.mjs"/,
    );
    expect(
      () => new Worker('globalThis.fetch("https://example.com")', { eval: true }),
    ).toThrow(/Offline test guard blocked outbound network request via node:worker_threads\.Worker/);
  });

  it('blocks node:dns lookup, lookupService, resolve, and record-specific resolve* calls', () => {
    const noop = () => {};

    expect(() => dns.lookup('example.com', noop)).toThrow(
      /Offline test guard blocked outbound network request via node:dns\.lookup to "example\.com"/,
    );
    expect(() => dnsLookup('named.example.com', noop)).toThrow(
      /Offline test guard blocked outbound network request via node:dns\.lookup to "named\.example\.com"/,
    );
    expect(() => dns.lookupService('1.1.1.1', 443, noop)).toThrow(
      /Offline test guard blocked outbound network request via node:dns\.lookupService to "1\.1\.1\.1:443"/,
    );
    expect(() => dnsLookupService('8.8.8.8', 53, noop)).toThrow(
      /Offline test guard blocked outbound network request via node:dns\.lookupService to "8\.8\.8\.8:53"/,
    );
    expect(() => dns.resolve('example.com', noop)).toThrow(
      /Offline test guard blocked outbound network request via node:dns\.resolve to "example\.com"/,
    );
    expect(() => dnsResolve('named.example.com', noop)).toThrow(
      /Offline test guard blocked outbound network request via node:dns\.resolve to "named\.example\.com"/,
    );
    expect(() => dns.resolve4('example.com', noop)).toThrow(
      /Offline test guard blocked outbound network request via node:dns\.resolve4 to "example\.com"/,
    );
    expect(() => dnsResolve4('example.com', noop)).toThrow(
      /Offline test guard blocked outbound network request via node:dns\.resolve4 to "example\.com"/,
    );
    expect(() => dns.resolve6('example.com', noop)).toThrow(
      /Offline test guard blocked outbound network request via node:dns\.resolve6 to "example\.com"/,
    );
    expect(() => dns.resolveAny('example.com', noop)).toThrow(/node:dns\.resolveAny/);
    expect(() => dns.resolveCaa('example.com', noop)).toThrow(/node:dns\.resolveCaa/);
    expect(() => dns.resolveCname('example.com', noop)).toThrow(/node:dns\.resolveCname/);
    expect(() => dns.resolveMx('example.com', noop)).toThrow(/node:dns\.resolveMx/);
    expect(() => dns.resolveNaptr('example.com', noop)).toThrow(/node:dns\.resolveNaptr/);
    expect(() => dns.resolveNs('example.com', noop)).toThrow(/node:dns\.resolveNs/);
    expect(() => dns.resolvePtr('example.com', noop)).toThrow(/node:dns\.resolvePtr/);
    expect(() => dns.resolveSoa('example.com', noop)).toThrow(/node:dns\.resolveSoa/);
    expect(() => dns.resolveSrv('example.com', noop)).toThrow(/node:dns\.resolveSrv/);
    expect(() => dns.resolveTlsa('example.com', noop)).toThrow(/node:dns\.resolveTlsa/);
    expect(() => dns.resolveTxt('example.com', noop)).toThrow(/node:dns\.resolveTxt/);
    expect(() => dnsResolveTxt('example.com', noop)).toThrow(/node:dns\.resolveTxt/);
    expect(() => dns.reverse('1.1.1.1', noop)).toThrow(/node:dns\.reverse/);
  });

  it('blocks node:dns/promises lookup, lookupService, resolve, and record-specific resolve* calls', async () => {
    await expect(dnsPromises.lookup('example.com')).rejects.toThrow(
      /Offline test guard blocked outbound network request via node:dns\/promises\.lookup to "example\.com"/,
    );
    await expect(dnsPromisesLookup('named.example.com')).rejects.toThrow(
      /Offline test guard blocked outbound network request via node:dns\/promises\.lookup to "named\.example\.com"/,
    );
    await expect(dnsPromises.lookupService('1.1.1.1', 443)).rejects.toThrow(
      /Offline test guard blocked outbound network request via node:dns\/promises\.lookupService to "1\.1\.1\.1:443"/,
    );
    await expect(dnsPromisesLookupService('8.8.8.8', 53)).rejects.toThrow(
      /Offline test guard blocked outbound network request via node:dns\/promises\.lookupService to "8\.8\.8\.8:53"/,
    );
    await expect(dnsPromises.resolve('example.com')).rejects.toThrow(
      /Offline test guard blocked outbound network request via node:dns\/promises\.resolve to "example\.com"/,
    );
    await expect(dnsPromisesResolve('named.example.com')).rejects.toThrow(
      /Offline test guard blocked outbound network request via node:dns\/promises\.resolve to "named\.example\.com"/,
    );
    await expect(dnsPromises.resolve4('example.com')).rejects.toThrow(/node:dns\/promises\.resolve4/);
    await expect(dnsPromisesResolve4('example.com')).rejects.toThrow(/node:dns\/promises\.resolve4/);
    await expect(dnsPromises.resolve6('example.com')).rejects.toThrow(/node:dns\/promises\.resolve6/);
    await expect(dnsPromises.resolveAny('example.com')).rejects.toThrow(/node:dns\/promises\.resolveAny/);
    await expect(dnsPromises.resolveCaa('example.com')).rejects.toThrow(/node:dns\/promises\.resolveCaa/);
    await expect(dnsPromises.resolveCname('example.com')).rejects.toThrow(/node:dns\/promises\.resolveCname/);
    await expect(dnsPromises.resolveMx('example.com')).rejects.toThrow(/node:dns\/promises\.resolveMx/);
    await expect(dnsPromises.resolveNaptr('example.com')).rejects.toThrow(/node:dns\/promises\.resolveNaptr/);
    await expect(dnsPromises.resolveNs('example.com')).rejects.toThrow(/node:dns\/promises\.resolveNs/);
    await expect(dnsPromises.resolvePtr('example.com')).rejects.toThrow(/node:dns\/promises\.resolvePtr/);
    await expect(dnsPromises.resolveSoa('example.com')).rejects.toThrow(/node:dns\/promises\.resolveSoa/);
    await expect(dnsPromises.resolveSrv('example.com')).rejects.toThrow(/node:dns\/promises\.resolveSrv/);
    await expect(dnsPromises.resolveTlsa('example.com')).rejects.toThrow(/node:dns\/promises\.resolveTlsa/);
    await expect(dnsPromises.resolveTxt('example.com')).rejects.toThrow(/node:dns\/promises\.resolveTxt/);
    await expect(dnsPromisesResolveTxt('example.com')).rejects.toThrow(/node:dns\/promises\.resolveTxt/);
    await expect(dnsPromises.reverse('1.1.1.1')).rejects.toThrow(/node:dns\/promises\.reverse/);
  });

  it('blocks node:dns Resolver.prototype resolve* and reverse calls', () => {
    const noop = () => {};
    const resolver = new dns.Resolver();
    const namedResolver = new DnsResolver();

    expect(() => resolver.resolve('example.com', noop)).toThrow(
      /Offline test guard blocked outbound network request via node:dns\.Resolver\.prototype\.resolve to "example\.com"/,
    );
    expect(() => namedResolver.resolve4('named.example.com', noop)).toThrow(
      /Offline test guard blocked outbound network request via node:dns\.Resolver\.prototype\.resolve4 to "named\.example\.com"/,
    );
    expect(() => resolver.resolve6('example.com', noop)).toThrow(/node:dns\.Resolver\.prototype\.resolve6/);
    expect(() => resolver.resolveAny('example.com', noop)).toThrow(/node:dns\.Resolver\.prototype\.resolveAny/);
    expect(() => resolver.resolveCaa('example.com', noop)).toThrow(/node:dns\.Resolver\.prototype\.resolveCaa/);
    expect(() => resolver.resolveCname('example.com', noop)).toThrow(/node:dns\.Resolver\.prototype\.resolveCname/);
    expect(() => resolver.resolveMx('example.com', noop)).toThrow(/node:dns\.Resolver\.prototype\.resolveMx/);
    expect(() => resolver.resolveNaptr('example.com', noop)).toThrow(/node:dns\.Resolver\.prototype\.resolveNaptr/);
    expect(() => resolver.resolveNs('example.com', noop)).toThrow(/node:dns\.Resolver\.prototype\.resolveNs/);
    expect(() => resolver.resolvePtr('example.com', noop)).toThrow(/node:dns\.Resolver\.prototype\.resolvePtr/);
    expect(() => resolver.resolveSoa('example.com', noop)).toThrow(/node:dns\.Resolver\.prototype\.resolveSoa/);
    expect(() => resolver.resolveSrv('example.com', noop)).toThrow(/node:dns\.Resolver\.prototype\.resolveSrv/);
    expect(() => resolver.resolveTlsa('example.com', noop)).toThrow(/node:dns\.Resolver\.prototype\.resolveTlsa/);
    expect(() => resolver.resolveTxt('example.com', noop)).toThrow(/node:dns\.Resolver\.prototype\.resolveTxt/);
    expect(() => resolver.reverse('1.1.1.1', noop)).toThrow(/node:dns\.Resolver\.prototype\.reverse/);
  });

  it('blocks node:dns/promises Resolver.prototype resolve* and reverse calls', async () => {
    const resolver = new dnsPromises.Resolver();
    const namedResolver = new DnsPromisesResolver();

    await expect(resolver.resolve('example.com')).rejects.toThrow(
      /Offline test guard blocked outbound network request via node:dns\/promises\.Resolver\.prototype\.resolve to "example\.com"/,
    );
    await expect(namedResolver.resolve4('named.example.com')).rejects.toThrow(
      /Offline test guard blocked outbound network request via node:dns\/promises\.Resolver\.prototype\.resolve4 to "named\.example\.com"/,
    );
    await expect(resolver.resolve6('example.com')).rejects.toThrow(
      /node:dns\/promises\.Resolver\.prototype\.resolve6/,
    );
    await expect(resolver.resolveAny('example.com')).rejects.toThrow(
      /node:dns\/promises\.Resolver\.prototype\.resolveAny/,
    );
    await expect(resolver.resolveCaa('example.com')).rejects.toThrow(
      /node:dns\/promises\.Resolver\.prototype\.resolveCaa/,
    );
    await expect(resolver.resolveCname('example.com')).rejects.toThrow(
      /node:dns\/promises\.Resolver\.prototype\.resolveCname/,
    );
    await expect(resolver.resolveMx('example.com')).rejects.toThrow(
      /node:dns\/promises\.Resolver\.prototype\.resolveMx/,
    );
    await expect(resolver.resolveNaptr('example.com')).rejects.toThrow(
      /node:dns\/promises\.Resolver\.prototype\.resolveNaptr/,
    );
    await expect(resolver.resolveNs('example.com')).rejects.toThrow(
      /node:dns\/promises\.Resolver\.prototype\.resolveNs/,
    );
    await expect(resolver.resolvePtr('example.com')).rejects.toThrow(
      /node:dns\/promises\.Resolver\.prototype\.resolvePtr/,
    );
    await expect(resolver.resolveSoa('example.com')).rejects.toThrow(
      /node:dns\/promises\.Resolver\.prototype\.resolveSoa/,
    );
    await expect(resolver.resolveSrv('example.com')).rejects.toThrow(
      /node:dns\/promises\.Resolver\.prototype\.resolveSrv/,
    );
    await expect(resolver.resolveTlsa('example.com')).rejects.toThrow(
      /node:dns\/promises\.Resolver\.prototype\.resolveTlsa/,
    );
    await expect(resolver.resolveTxt('example.com')).rejects.toThrow(
      /node:dns\/promises\.Resolver\.prototype\.resolveTxt/,
    );
    await expect(resolver.reverse('1.1.1.1')).rejects.toThrow(
      /node:dns\/promises\.Resolver\.prototype\.reverse/,
    );
  });
});

describe('Playwright E2E offline guard static checks (recursive e2e/**/*.ts)', () => {
  it('ensures every e2e/**/*.ts file uses ./fixtures test and guards browser/context creation', () => {
    const e2eDir = resolve(process.cwd(), 'e2e');
    const tsFiles = collectE2eTypeScriptFiles(e2eDir);

    expect(tsFiles.length, 'expected Playwright TypeScript files under e2e/').toBeGreaterThanOrEqual(7);
    expect(tsFiles).toContain('fixtures.ts');

    const violations: string[] = [];
    for (const relPath of tsFiles) {
      const fullPath = resolve(e2eDir, relPath);
      const source = readFileSync(fullPath, 'utf8');
      violations.push(...findPlaywrightOfflineGuardViolations(source, `e2e/${relPath}`));
    }

    expect(violations, violations.join('\n')).toEqual([]);
  });

  it('walks nested e2e/ directories recursively for *.spec.ts, *.test.ts, and helper *.ts files', () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'katha-e2e-scan-'));
    try {
      mkdirSync(join(tempRoot, 'nested', 'deep'), { recursive: true });
      writeFileSync(join(tempRoot, 'top.spec.ts'), '');
      writeFileSync(join(tempRoot, 'nested', 'helper.ts'), '');
      writeFileSync(join(tempRoot, 'nested', 'deep', 'feature.test.ts'), '');
      writeFileSync(join(tempRoot, 'nested', 'README.md'), '');

      expect(collectE2eTypeScriptFiles(tempRoot)).toEqual([
        'nested/deep/feature.test.ts',
        'nested/helper.ts',
        'top.spec.ts',
      ]);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('flags specs importing test from @playwright/test, unguarded browser launches/pages, and mismatched context counts', () => {
    expect(
      findPlaywrightOfflineGuardViolations(
        "import { expect, test } from '@playwright/test';",
        'e2e/bad-import.spec.ts',
      ),
    ).toHaveLength(1);

    expect(
      findPlaywrightOfflineGuardViolations(
        "import { test } from '@playwright/test';",
        'e2e/nested/bad-import.test.ts',
      ),
    ).toHaveLength(1);

    expect(
      findPlaywrightOfflineGuardViolations(
        'import {\n  expect,\n  test as pwTest,\n} from "@playwright/test";',
        'e2e/bad-alias.spec.ts',
      ),
    ).toHaveLength(1);

    expect(
      findPlaywrightOfflineGuardViolations(
        "import { expect, test } from './fixtures';\nconst ctx = await browser.newContext();",
        'e2e/bad-context.spec.ts',
      ),
    ).toHaveLength(2);

    expect(
      findPlaywrightOfflineGuardViolations(
        "import { expect, test } from './fixtures';\n// installOfflineGuard(ctx)\nconst ctx = await browser.newContext();",
        'e2e/commented-guard.spec.ts',
      ),
    ).toHaveLength(2);

    expect(
      findPlaywrightOfflineGuardViolations(
        [
          "import { expect, installOfflineGuard, test } from './fixtures';",
          'const ctx1 = await browser.newContext();',
          'const guard1 = await installOfflineGuard(ctx1);',
          'guard1.assertNoBlockedRequests();',
          'const ctx2 = await browser.newContext();',
        ].join('\n'),
        'e2e/mismatched-context-count.spec.ts',
      ),
    ).toHaveLength(2);

    expect(
      findPlaywrightOfflineGuardViolations(
        "import { request } from '@playwright/test';\nconst api = await request.newContext();",
        'e2e/bad-request-context.spec.ts',
      ),
    ).toEqual([
      expect.stringContaining('e2e/bad-request-context.spec.ts: calls request.newContext()'),
    ]);

    expect(
      findPlaywrightOfflineGuardViolations(
        "import { test } from './fixtures';\nconst api = await playwright.request.newContext();",
        'e2e/bad-playwright-request-context.spec.ts',
      ),
    ).toEqual([
      expect.stringContaining(
        'e2e/bad-playwright-request-context.spec.ts: calls request.newContext()',
      ),
    ]);

    expect(
      findPlaywrightOfflineGuardViolations(
        [
          "import { expect, installOfflineGuard, test } from './fixtures';",
          'const ctx = await browser.newContext();',
          'await installOfflineGuard(ctx);',
        ].join('\n'),
        'e2e/missing-assert-no-blocked.spec.ts',
      ),
    ).toEqual([
      expect.stringContaining(
        'e2e/missing-assert-no-blocked.spec.ts: calls browser.newContext() 1 time(s) but calls assertNoBlockedRequests() only 0 time(s)',
      ),
    ]);

    expect(
      findPlaywrightOfflineGuardViolations(
        [
          "import { expect, installOfflineGuard, test } from './fixtures';",
          'const ctx1 = await browser.newContext();',
          'const guard1 = await installOfflineGuard(ctx1);',
          'guard1.assertNoBlockedRequests();',
          'const ctx2 = await browser.newContext();',
          'const guard2 = await installOfflineGuard(ctx2);',
          '// guard2.assertNoBlockedRequests();',
        ].join('\n'),
        'e2e/mismatched-assert-count.spec.ts',
      ),
    ).toEqual([
      expect.stringContaining(
        'e2e/mismatched-assert-count.spec.ts: calls browser.newContext() 2 time(s) but calls assertNoBlockedRequests() only 1 time(s)',
      ),
    ]);

    expect(
      findPlaywrightOfflineGuardViolations(
        "import { test } from './fixtures';\nconst page = await browser.newPage();",
        'e2e/bad-new-page.spec.ts',
      ),
    ).toHaveLength(1);

    expect(
      findPlaywrightOfflineGuardViolations(
        "import { chromium } from '@playwright/test';\nconst b = await chromium.launch();",
        'e2e/nested/bad-chromium-launch.ts',
      ),
    ).toHaveLength(1);

    expect(
      findPlaywrightOfflineGuardViolations(
        "import { firefox } from '@playwright/test';\nconst b = await firefox.launch();",
        'e2e/bad-firefox-launch.spec.ts',
      ),
    ).toHaveLength(1);

    expect(
      findPlaywrightOfflineGuardViolations(
        "import { webkit } from '@playwright/test';\nconst b = await webkit.launch();",
        'e2e/bad-webkit-launch.spec.ts',
      ),
    ).toHaveLength(1);

    expect(
      findPlaywrightOfflineGuardViolations(
        "import { chromium } from '@playwright/test';\nconst ctx = await chromium.launchPersistentContext('/tmp/profile');",
        'e2e/bad-persistent-context.spec.ts',
      ),
    ).toHaveLength(1);
  });

  it('allows e2e/fixtures.ts test import, type-only imports, and matched browser.newContext() / installOfflineGuard() pairs', () => {
    expect(
      findPlaywrightOfflineGuardViolations(
        "import { test as base, expect } from '@playwright/test';",
        'e2e/fixtures.ts',
      ),
    ).toEqual([]);

    expect(
      findPlaywrightOfflineGuardViolations(
        [
          "import { type Page } from '@playwright/test';",
          "import type { BrowserContext, test } from '@playwright/test';",
          "import { expect, installOfflineGuard, test } from './fixtures';",
          'const ctx1 = await browser.newContext();',
          'const guard1 = await installOfflineGuard(ctx1);',
          'guard1.assertNoBlockedRequests();',
          'const ctx2 = await browser.newContext();',
          'const guard2 = await installOfflineGuard(ctx2);',
          'guard2.assertNoBlockedRequests();',
        ].join('\n'),
        'e2e/nested/valid.spec.ts',
      ),
    ).toEqual([]);
  });
});
