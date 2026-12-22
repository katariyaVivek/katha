import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { AXE_VIOLATIONS_ATTACHMENT } from './axe-score-reporter';

export const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] as const;

export interface A11yMode {
  readonly name: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly colorScheme: 'light' | 'dark';
  readonly forcedColors: 'none' | 'active';
  readonly reducedMotion: 'no-preference' | 'reduce';
}

export const A11Y_MODES: readonly A11yMode[] = [
  {
    name: 'desktop light',
    viewport: { width: 1280, height: 720 },
    colorScheme: 'light',
    forcedColors: 'none',
    reducedMotion: 'no-preference',
  },
  {
    name: 'desktop dark',
    viewport: { width: 1280, height: 720 },
    colorScheme: 'dark',
    forcedColors: 'none',
    reducedMotion: 'no-preference',
  },
  {
    name: 'forced-colors high contrast',
    viewport: { width: 1280, height: 720 },
    colorScheme: 'light',
    forcedColors: 'active',
    reducedMotion: 'no-preference',
  },
  {
    name: 'reduced motion',
    viewport: { width: 1280, height: 720 },
    colorScheme: 'light',
    forcedColors: 'none',
    reducedMotion: 'reduce',
  },
  {
    name: '200% zoom',
    viewport: { width: 640, height: 360 },
    colorScheme: 'light',
    forcedColors: 'none',
    reducedMotion: 'no-preference',
  },
  {
    name: 'phone light',
    viewport: { width: 375, height: 667 },
    colorScheme: 'light',
    forcedColors: 'none',
    reducedMotion: 'no-preference',
  },
  {
    name: 'phone dark',
    viewport: { width: 375, height: 667 },
    colorScheme: 'dark',
    forcedColors: 'none',
    reducedMotion: 'no-preference',
  },
];

async function assertNoHorizontalOverflow(page: Page, modeName: string): Promise<void> {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    scrollWidth,
    `expected no horizontal overflow in ${modeName} (scrollWidth=${scrollWidth}, innerWidth=${innerWidth})`,
  ).toBeLessThanOrEqual(innerWidth);
}

async function assertLandmarksInAccessibilityTree(page: Page, modeName: string): Promise<void> {
  await expect(page.getByRole('main'), `expected main landmark in ${modeName}`).toBeVisible();
  const snapshot = await page.locator('body').ariaSnapshot();
  expect(snapshot, `expected accessibility tree in ${modeName} to include main landmark`).toMatch(/\bmain\b/);
}

export interface RunAxeScanOptions {
  readonly allowedIncompleteRules?: readonly string[];
}

export interface CheckAccessibilityOptions extends RunAxeScanOptions {
  readonly allowZeroTabbable?: boolean;
}

function countRuleNodes(rules: readonly { readonly nodes: readonly unknown[] }[]): number {
  return rules.reduce((sum, rule) => sum + Math.max(rule.nodes.length, 1), 0);
}

export async function runAxeScan(
  page: Page,
  testInfo: TestInfo,
  label: string,
  options: RunAxeScanOptions = {},
): Promise<Awaited<ReturnType<AxeBuilder['analyze']>>> {
  const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  const violationNodes = countRuleNodes(results.violations);
  const incompleteNodes = countRuleNodes(results.incomplete);
  const incompleteRuleIds = results.incomplete.map((rule) => rule.id);

  await testInfo.attach(AXE_VIOLATIONS_ATTACHMENT, {
    contentType: 'application/json',
    body: Buffer.from(
      JSON.stringify({
        mode: label,
        violations: violationNodes,
        violationRules: results.violations.length,
        incomplete: {
          nodes: incompleteNodes,
          ruleIds: incompleteRuleIds,
        },
      }),
    ),
  });

  const allowedIncomplete = new Set(options.allowedIncompleteRules ?? []);
  const unexpectedIncomplete = results.incomplete.filter((rule) => !allowedIncomplete.has(rule.id));
  if (unexpectedIncomplete.length > 0) {
    const summary = unexpectedIncomplete
      .map((rule) => `${rule.id} (${Math.max(rule.nodes.length, 1)} node(s))`)
      .join(', ');
    console.warn(`axe-core reported incomplete checks in ${label}: ${summary}`);
  }

  expect(results.violations, `expected zero WCAG 2.2 AA violations in ${label}`).toEqual([]);
  return results;
}

export async function assertKeyboardTabTraversal(
  page: Page,
  modeName: string,
  options: { readonly allowZeroTabbable?: boolean } = {},
): Promise<void> {
  const tabbableCount = await page.evaluate(() => {
    const selector = [
      'a[href]',
      'button:not([disabled])',
      'input:not([disabled]):not([type="hidden"])',
      'select:not([disabled])',
      'textarea:not([disabled])',
      '[tabindex]:not([tabindex="-1"])',
    ].join(', ');
    return Array.from(document.querySelectorAll<HTMLElement>(selector)).filter((el) => {
      if (el.hidden || el.closest('[hidden], [aria-hidden="true"]')) {
        return false;
      }
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden';
    }).length;
  });

  if (tabbableCount === 0 && options.allowZeroTabbable) {
    return;
  }

  expect(tabbableCount, `expected at least one visible tabbable control in ${modeName}`).toBeGreaterThan(0);

  const maxSteps = Math.min(tabbableCount, 20);
  let previousIndex = -1;
  let reachedControls = 0;

  for (let step = 0; step < maxSteps; step += 1) {
    await page.keyboard.press('Tab');
    const active = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) {
        return null;
      }
      const rect = el.getBoundingClientRect();
      const index = Array.from(document.querySelectorAll('*')).indexOf(el);
      return {
        index,
        width: rect.width,
        height: rect.height,
      };
    });

    expect(active, `expected Tab step ${step + 1} in ${modeName} to focus a control`).not.toBeNull();
    if (active) {
      expect(active.index, `expected Tab step ${step + 1} in ${modeName} not to trap focus`).not.toBe(previousIndex);
      expect(active.width, `expected focused control in ${modeName} to have visible width`).toBeGreaterThan(0);
      expect(active.height, `expected focused control in ${modeName} to have visible height`).toBeGreaterThan(0);
      previousIndex = active.index;
      reachedControls += 1;
    }

    await assertNoHorizontalOverflow(page, `${modeName} (after Tab ${step + 1})`);
  }

  expect(reachedControls, `expected at least one focusable control in ${modeName}`).toBeGreaterThan(0);
}

export async function checkAccessibility(
  page: Page,
  testInfo: TestInfo,
  mode: A11yMode,
  options: CheckAccessibilityOptions = {},
): Promise<void> {
  await assertLandmarksInAccessibilityTree(page, mode.name);
  await assertNoHorizontalOverflow(page, mode.name);
  await assertKeyboardTabTraversal(page, mode.name, options);
  await runAxeScan(page, testInfo, mode.name, options);
}
