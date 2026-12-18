import { test as base, expect, type BrowserContext } from '@playwright/test';

const ALLOWED_ORIGINS = new Set(['http://localhost:4173', 'http://127.0.0.1:4173']);
const ALLOWED_PROTOCOLS = new Set(['data:', 'blob:', 'about:']);

export function isAllowedNetworkUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    return true;
  }

  return ALLOWED_ORIGINS.has(parsed.origin);
}

export interface OfflineGuard {
  readonly blockedUrls: readonly string[];
  assertNoBlockedRequests(): void;
}

export async function installOfflineGuard(context: BrowserContext): Promise<OfflineGuard> {
  const blockedUrls: string[] = [];

  await context.route('**/*', async (route) => {
    const url = route.request().url();
    if (isAllowedNetworkUrl(url)) {
      await route.continue();
      return;
    }
    blockedUrls.push(url);
    await route.abort('blockedbyclient');
  });

  return {
    blockedUrls,
    assertNoBlockedRequests() {
      if (blockedUrls.length > 0) {
        const list = blockedUrls.map((url) => `  - ${url}`).join('\n');
        throw new Error(`Offline test guard blocked external network request(s):\n${list}`);
      }
    },
  };
}

export const test = base.extend<{ offlineGuard: void }>({
  offlineGuard: [
    async ({ context }, use) => {
      const guard = await installOfflineGuard(context);
      await use();
      guard.assertNoBlockedRequests();
    },
    { auto: true },
  ],
});

export { expect };
