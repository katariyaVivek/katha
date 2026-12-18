import { A11Y_MODES, checkAccessibility } from './a11y';
import { expect, installOfflineGuard, test } from './fixtures';

for (const mode of A11Y_MODES) {
  test(`the start screen is accessible in ${mode.name}`, async ({ browser }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: mode.viewport,
      colorScheme: mode.colorScheme,
      forcedColors: mode.forcedColors,
      reducedMotion: mode.reducedMotion,
    });
    const guard = await installOfflineGuard(context);

    try {
      const page = await context.newPage();
      await page.goto('/');
      await expect(page).toHaveTitle('Katha');
      await expect(page.getByRole('main')).toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: 'Katha' })).toBeVisible();
      await checkAccessibility(page, testInfo, mode);
      guard.assertNoBlockedRequests();
    } finally {
      await context.close();
    }
  });
}
