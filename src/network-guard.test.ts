import dgram, { createSocket as dgramCreateSocket } from 'node:dgram';
import dns, {
  lookup as dnsLookup,
  lookupService as dnsLookupService,
  resolve as dnsResolve,
  resolve4 as dnsResolve4,
  resolveTxt as dnsResolveTxt,
} from 'node:dns';
import dnsPromises, {
  lookup as dnsPromisesLookup,
  lookupService as dnsPromisesLookupService,
  resolve as dnsPromisesResolve,
  resolve4 as dnsPromisesResolve4,
  resolveTxt as dnsPromisesResolveTxt,
} from 'node:dns/promises';
import { readdirSync, readFileSync } from 'node:fs';
import http, { get as httpGet, request as httpRequest } from 'node:http';
import http2, { connect as http2Connect } from 'node:http2';
import https, { get as httpsGet, request as httpsRequest } from 'node:https';
import net, { connect as netConnect, createConnection as netCreateConnection } from 'node:net';
import { resolve } from 'node:path';
import tls, { connect as tlsConnect } from 'node:tls';
import { describe, expect, it } from 'vitest';

function stripCommentsPreservingStrings(source: string): string {
  return source.replace(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (match) => (match.startsWith('//') || match.startsWith('/*') ? ' ' : match),
  );
}

function findPlaywrightOfflineGuardViolations(source: string, filePath: string): string[] {
  const code = stripCommentsPreservingStrings(source);
  const violations: string[] = [];

  const playwrightImportRegex =
    /\bimport\s+(type\s+)?([\s\S]*?)\s+from\s+['"]@playwright\/test['"]/g;
  for (const match of code.matchAll(playwrightImportRegex)) {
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

  if (/\bbrowser\.newContext\s*\(/.test(code) && !/\binstallOfflineGuard\s*\(/.test(code)) {
    violations.push(
      `${filePath}: calls browser.newContext() without calling installOfflineGuard() in the same file`,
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

  it('blocks node:dgram createSocket calls (default and named imports)', () => {
    expect(() => dgram.createSocket('udp4')).toThrow(
      /Offline test guard blocked outbound network request via node:dgram\.createSocket to "udp4"/,
    );
    expect(() => dgramCreateSocket({ type: 'udp6' })).toThrow(
      /Offline test guard blocked outbound network request via node:dgram\.createSocket to "udp6"/,
    );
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
});

describe('Playwright E2E offline guard static checks (e2e/*.spec.ts)', () => {
  it('ensures every e2e/*.spec.ts uses ./fixtures test and guards custom browser.newContext() calls', () => {
    const e2eDir = resolve(process.cwd(), 'e2e');
    const specFiles = readdirSync(e2eDir)
      .filter((name) => name.endsWith('.spec.ts'))
      .sort();

    expect(specFiles.length, 'expected Playwright spec files under e2e/').toBeGreaterThanOrEqual(4);

    const violations: string[] = [];
    for (const fileName of specFiles) {
      const fullPath = resolve(e2eDir, fileName);
      const source = readFileSync(fullPath, 'utf8');
      violations.push(...findPlaywrightOfflineGuardViolations(source, `e2e/${fileName}`));
    }

    expect(violations, violations.join('\n')).toEqual([]);
  });

  it('flags specs importing test from @playwright/test or calling unguarded browser.newContext()', () => {
    expect(
      findPlaywrightOfflineGuardViolations(
        "import { expect, test } from '@playwright/test';",
        'e2e/bad-import.spec.ts',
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
    ).toHaveLength(1);

    expect(
      findPlaywrightOfflineGuardViolations(
        "import { expect, test } from './fixtures';\n// installOfflineGuard(ctx)\nconst ctx = await browser.newContext();",
        'e2e/commented-guard.spec.ts',
      ),
    ).toHaveLength(1);
  });

  it('allows type-only @playwright/test imports and browser.newContext() paired with installOfflineGuard()', () => {
    expect(
      findPlaywrightOfflineGuardViolations(
        [
          "import { type Page } from '@playwright/test';",
          "import type { BrowserContext, test } from '@playwright/test';",
          "import { expect, installOfflineGuard, test } from './fixtures';",
          'const ctx = await browser.newContext();',
          'await installOfflineGuard(ctx);',
        ].join('\n'),
        'e2e/valid.spec.ts',
      ),
    ).toEqual([]);
  });
});
