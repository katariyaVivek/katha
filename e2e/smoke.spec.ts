import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('the start screen loads with a heading and no accessibility violations', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('Katha');
  await expect(page.getByRole('heading', { level: 1, name: 'Katha' })).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations).toEqual([]);
});
