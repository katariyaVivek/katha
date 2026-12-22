import dgram from 'node:dgram';
import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import { type Page } from '@playwright/test';
import { expect, installOfflineGuard, test } from './fixtures';

const HARNESS_URL = 'http://localhost:4173/__network-guard-harness__';

/**
 * Loads a minimal same-origin document without the app's CSP meta tag so
 * `fetch()` calls reach Playwright's route-level offline guard instead of
 * being short-circuited by Blink's `connect-src 'self'` enforcement.
 */
async function gotoGuardHarness(page: Page): Promise<void> {
  await page.route(HARNESS_URL, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><body></body></html>',
    }),
  );
  await page.goto(HARNESS_URL);
}

test('allows local preview assets, data:, blob:, and about: URLs', async ({ page }) => {
  await gotoGuardHarness(page);

  const results = await page.evaluate(async () => {
    const localRes = await fetch('/');
    const dataRes = await fetch('data:text/plain,hello');
    const blobUrl = URL.createObjectURL(new Blob(['katha'], { type: 'text/plain' }));
    try {
      const blobRes = await fetch(blobUrl);
      return {
        localOk: localRes.ok,
        dataText: await dataRes.text(),
        blobText: await blobRes.text(),
      };
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  });

  expect(results).toEqual({
    localOk: true,
    dataText: 'hello',
    blobText: 'katha',
  });

  await page.goto('about:blank');
  expect(page.url()).toBe('about:blank');
});

test('aborts external browser requests and reports the blocked URL', async ({ browser }) => {
  const isolatedContext = await browser.newContext();
  try {
    const guard = await installOfflineGuard(isolatedContext);
    const page = await isolatedContext.newPage();
    await gotoGuardHarness(page);

    const fetchRejected = await page.evaluate(async () => {
      try {
        await fetch('https://example.com/blocked.json');
        return false;
      } catch {
        return true;
      }
    });

    expect(fetchRejected).toBe(true);
    expect(guard.blockedUrls).toEqual(['https://example.com/blocked.json']);
    expect(() => guard.assertNoBlockedRequests()).toThrow(
      /Offline test guard blocked external network request\(s\):[\s\S]*https:\/\/example\.com\/blocked\.json/,
    );
  } finally {
    await isolatedContext.close();
  }
});

test('fails automatically in fixture teardown when a page requests an external origin', async ({
  page,
}) => {
  test.fail(true, 'External browser requests must fail the test during fixture teardown');

  await gotoGuardHarness(page);
  const fetchRejected = await page.evaluate(async () => {
    try {
      await fetch('https://example.com/forbidden-asset');
      return false;
    } catch {
      return true;
    }
  });
  expect(fetchRejected).toBe(true);
});

test('closes external browser WebSockets, records the blocked URL, and allows localhost WebSockets', async ({
  browser,
}) => {
  const isolatedContext = await browser.newContext();
  try {
    const guard = await installOfflineGuard(isolatedContext);
    const page = await isolatedContext.newPage();
    await gotoGuardHarness(page);

    const wsResult = await page.evaluate(async () => {
      const probe = (url: string) =>
        new Promise<{ opened: boolean; closed: boolean }>((resolve) => {
          let opened = false;
          const ws = new WebSocket(url);
          ws.addEventListener('open', () => {
            opened = true;
            ws.close();
          });
          ws.addEventListener('close', () => {
            resolve({ opened, closed: true });
          });
        });

      const external = await probe('wss://example.com/live');
      const local = await probe('ws://localhost:4173/local-ws');
      return { external, local };
    });

    expect(wsResult.external).toEqual({ opened: false, closed: true });
    expect(wsResult.local.closed).toBe(true);
    expect(guard.blockedUrls).toEqual(['wss://example.com/live']);
    expect(() => guard.assertNoBlockedRequests()).toThrow(
      /Offline test guard blocked external network request\(s\):[\s\S]*wss:\/\/example\.com\/live/,
    );
  } finally {
    await isolatedContext.close();
  }
});

test('fails automatically in fixture teardown when a page opens an external WebSocket', async ({
  page,
}) => {
  test.fail(true, 'External browser WebSockets must fail the test during fixture teardown');

  await gotoGuardHarness(page);
  const closed = await page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const ws = new WebSocket('wss://example.com/forbidden-ws');
        ws.addEventListener('close', () => resolve(true));
      }),
  );
  expect(closed).toBe(true);
});

test('allows local request and page.request calls while blocking external APIRequestContext calls', async ({
  browser,
  request,
}) => {
  const localFixtureRes = await request.get('/');
  expect(localFixtureRes.ok()).toBe(true);

  const isolatedContext = await browser.newContext({ baseURL: 'http://localhost:4173' });
  try {
    const guard = await installOfflineGuard(isolatedContext);
    const page = await isolatedContext.newPage();

    const localPageRes = await page.request.get('/');
    expect(localPageRes.ok()).toBe(true);

    await expect(page.request.get('https://example.com/api')).rejects.toThrow(
      /Offline test guard blocked outbound network request via APIRequestContext\.get to "https:\/\/example\.com\/api"/,
    );
    await expect(isolatedContext.request.post('https://example.com/submit')).rejects.toThrow(
      /Offline test guard blocked outbound network request via APIRequestContext\.post to "https:\/\/example\.com\/submit"/,
    );
    await expect(page.request.fetch('https://example.com/fetch')).rejects.toThrow(
      /Offline test guard blocked outbound network request via APIRequestContext\.fetch to "https:\/\/example\.com\/fetch"/,
    );

    expect(guard.blockedUrls).toEqual([
      'https://example.com/api',
      'https://example.com/submit',
      'https://example.com/fetch',
    ]);
    expect(() => guard.assertNoBlockedRequests()).toThrow(
      /Offline test guard blocked external network request\(s\):[\s\S]*https:\/\/example\.com\/api/,
    );
  } finally {
    await isolatedContext.close();
  }
});

test('fails automatically in fixture teardown when a test catches a blocked request fixture call', async ({
  request,
}) => {
  test.fail(true, 'External request fixture calls must fail the test during fixture teardown');

  let rejected = false;
  try {
    await request.get('https://example.com/forbidden-request-fixture');
  } catch {
    rejected = true;
  }
  expect(rejected).toBe(true);
});

test('fails automatically in fixture teardown when a test catches a blocked page.request call', async ({
  page,
}) => {
  test.fail(true, 'External page.request calls must fail the test during fixture teardown');

  let rejected = false;
  try {
    await page.request.get('https://example.com/forbidden-page-request');
  } catch {
    rejected = true;
  }
  expect(rejected).toBe(true);
});

test('blocks external Node-side network calls while allowing local preview traffic', async () => {
  const localRes = await fetch('http://localhost:4173/');
  expect(localRes.ok).toBe(true);

  const localhostLookup = await dnsPromises.lookup('localhost');
  expect(localhostLookup.address).toBeTruthy();

  await expect(fetch('https://example.com/node-blocked')).rejects.toThrow(
    /Offline test guard blocked outbound network request via fetch to "https:\/\/example\.com\/node-blocked"/,
  );
  expect(() => new WebSocket('wss://example.com/node-ws')).toThrow(
    /Offline test guard blocked outbound network request via WebSocket to "wss:\/\/example\.com\/node-ws"/,
  );
  expect(() => http.get('http://example.com/node-http')).toThrow(
    /Offline test guard blocked outbound network request via node:http\.get to "http:\/\/example\.com\/node-http"/,
  );
  expect(() => https.get('https://example.com/node-https')).toThrow(
    /Offline test guard blocked outbound network request via node:https\.get to "https:\/\/example\.com\/node-https"/,
  );
  expect(() => http2.connect('https://example.com')).toThrow(
    /Offline test guard blocked outbound network request via node:http2\.connect to "https:\/\/example\.com"/,
  );
  expect(() => dgram.createSocket('udp4')).toThrow(
    /Offline test guard blocked outbound network request via node:dgram\.createSocket to "udp4"/,
  );
  const SocketCtor = dgram.Socket as unknown as new (
    typeOrOptions: dgram.SocketType | dgram.SocketOptions,
  ) => dgram.Socket;
  expect(() => new SocketCtor('udp4')).toThrow(
    /Offline test guard blocked outbound network request via node:dgram\.Socket to "udp4"/,
  );
  expect(() => dns.lookup('example.com', () => {})).toThrow(
    /Offline test guard blocked outbound network request via node:dns\.lookup to "example\.com"/,
  );
  expect(() => new dns.Resolver().resolve4('example.com', () => {})).toThrow(
    /Offline test guard blocked outbound network request via node:dns\.Resolver\.prototype\.resolve4 to "example\.com"/,
  );
});
