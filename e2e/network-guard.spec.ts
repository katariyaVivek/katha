import { expect, installOfflineGuard, test } from './fixtures';

test('allows local preview assets, data:, blob:, and about: URLs', async ({ page }) => {
  await page.goto('/');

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
    await page.goto('http://localhost:4173/');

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

  await page.goto('/');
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
