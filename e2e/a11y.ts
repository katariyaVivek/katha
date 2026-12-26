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
  const allowedIncomplete = new Set(options.allowedIncompleteRules ?? []);
  const unexpectedIncomplete = results.incomplete.filter((rule) => !allowedIncomplete.has(rule.id));
  const unexpectedIncompleteNodes = countRuleNodes(unexpectedIncomplete);
  const unexpectedIncompleteRuleIds = unexpectedIncomplete.map((rule) => rule.id);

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
        unexpectedIncomplete: {
          nodes: unexpectedIncompleteNodes,
          ruleIds: unexpectedIncompleteRuleIds,
        },
      }),
    ),
  });

  expect(results.violations, `expected zero WCAG 2.2 AA violations in ${label}`).toEqual([]);

  const unexpectedSummary = unexpectedIncomplete
    .map((rule) => `${rule.id} (${Math.max(rule.nodes.length, 1)} node(s))`)
    .join(', ');
  expect(
    unexpectedIncomplete,
    `expected zero unexpected axe-core incomplete checks in ${label}${unexpectedSummary ? `: ${unexpectedSummary}` : ''}`,
  ).toEqual([]);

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
      if (el.tabIndex < 0) {
        return false;
      }
      if (el.hidden || el.closest('[hidden], [aria-hidden="true"], [inert]')) {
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
  const visitedIndices = new Set<number>();
  let reachedControls = 0;

  for (let step = 0; step < maxSteps; step += 1) {
    await page.keyboard.press('Tab');
    const active = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) {
        return null;
      }

      const isClipPathCollapsed = (clipPath: string): boolean => {
        const normalized = clipPath.trim().toLowerCase();
        if (!normalized || normalized === 'none') {
          return false;
        }
        const insetMatch = /^inset\(([^)]+)\)$/.exec(normalized);
        if (insetMatch?.[1]) {
          const parts = insetMatch[1].split(/\s+round\s+/)[0]?.trim().split(/\s+/) ?? [];
          const percents = parts.map((part) => (part.endsWith('%') ? Number.parseFloat(part) : Number.NaN));
          if (percents.every((n) => !Number.isNaN(n))) {
            if (percents.length === 1) {
              return (percents[0] ?? 0) >= 50;
            }
            if (percents.length === 2) {
              return (percents[0] ?? 0) >= 50 || (percents[1] ?? 0) >= 50;
            }
            if (percents.length === 3) {
              return (percents[0] ?? 0) + (percents[2] ?? 0) >= 100 || (percents[1] ?? 0) >= 50;
            }
            if (percents.length === 4) {
              return (percents[0] ?? 0) + (percents[2] ?? 0) >= 100 || (percents[1] ?? 0) + (percents[3] ?? 0) >= 100;
            }
          }
        }
        return normalized === 'circle(0px)' || normalized === 'circle(0%)' || normalized === 'polygon(0px 0px)';
      };

      const isLegacyClipCollapsed = (clip: string): boolean => {
        const normalized = clip.trim().toLowerCase();
        const rectMatch = /^rect\(([^)]+)\)$/.exec(normalized);
        if (!rectMatch?.[1]) {
          return false;
        }
        const values = rectMatch[1]
          .split(/[,\s]+/)
          .filter(Boolean)
          .map((value) => Number.parseFloat(value));
        if (values.length !== 4 || values.some((n) => Number.isNaN(n))) {
          return false;
        }
        const top = values[0] ?? 0;
        const right = values[1] ?? 0;
        const bottom = values[2] ?? 0;
        const left = values[3] ?? 0;
        return right - left <= 1 || bottom - top <= 1;
      };

      const isElementClipped = (target: Element): boolean => {
        const style = getComputedStyle(target);
        if (isClipPathCollapsed(style.clipPath) || isLegacyClipCollapsed(style.clip)) {
          return true;
        }
        const overflowHidden =
          style.overflow === 'hidden' ||
          style.overflow === 'clip' ||
          style.overflowX === 'hidden' ||
          style.overflowX === 'clip' ||
          style.overflowY === 'hidden' ||
          style.overflowY === 'clip';
        if (overflowHidden) {
          const targetRect = target.getBoundingClientRect();
          if (targetRect.width <= 1 || targetRect.height <= 1) {
            return true;
          }
        }
        return false;
      };

      let visuallyClipped = false;
      for (let node: Element | null = el; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
        if (isElementClipped(node)) {
          visuallyClipped = true;
          break;
        }
      }

      const rect = el.getBoundingClientRect();
      const index = Array.from(document.querySelectorAll('*')).indexOf(el);
      return {
        index,
        width: rect.width,
        height: rect.height,
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        visuallyClipped,
      };
    });

    expect(active, `expected Tab step ${step + 1} in ${modeName} to focus a control`).not.toBeNull();
    if (active) {
      expect(
        visitedIndices.has(active.index),
        `expected Tab step ${step + 1} in ${modeName} not to trap focus by revisiting element index ${active.index}`,
      ).toBe(false);
      expect(active.width, `expected focused control in ${modeName} to have visible width`).toBeGreaterThan(0);
      expect(active.height, `expected focused control in ${modeName} to have visible height`).toBeGreaterThan(0);
      expect(
        active.visuallyClipped,
        `expected focused control in ${modeName} not to be visually clipped`,
      ).toBe(false);
      expect(
        active.left,
        `expected focused control in ${modeName} to be within left viewport bound`,
      ).toBeGreaterThanOrEqual(0);
      expect(
        active.top,
        `expected focused control in ${modeName} to be within top viewport bound`,
      ).toBeGreaterThanOrEqual(0);
      expect(
        active.right,
        `expected focused control in ${modeName} to be within right viewport bound`,
      ).toBeLessThanOrEqual(active.viewportWidth);
      expect(
        active.bottom,
        `expected focused control in ${modeName} to be within bottom viewport bound`,
      ).toBeLessThanOrEqual(active.viewportHeight);
      visitedIndices.add(active.index);
      reachedControls += 1;
    }

    await assertNoHorizontalOverflow(page, `${modeName} (after Tab ${step + 1})`);
  }

  expect(reachedControls, `expected at least one focusable control in ${modeName}`).toBeGreaterThan(0);
}

export type ExplicitReadingTheme = 'light' | 'sepia' | 'dark' | 'high-contrast';

export interface ThemeMatrixMode {
  readonly name: string;
  readonly theme?: ExplicitReadingTheme;
  readonly colorScheme: 'light' | 'dark';
  readonly forcedColors: 'none' | 'active';
}

export const THEME_MATRIX_MODES: readonly ThemeMatrixMode[] = [
  {
    name: 'light theme',
    theme: 'light',
    colorScheme: 'light',
    forcedColors: 'none',
  },
  {
    name: 'sepia theme',
    theme: 'sepia',
    colorScheme: 'light',
    forcedColors: 'none',
  },
  {
    name: 'dark theme',
    theme: 'dark',
    colorScheme: 'dark',
    forcedColors: 'none',
  },
  {
    name: 'high-contrast theme',
    theme: 'high-contrast',
    colorScheme: 'dark',
    forcedColors: 'none',
  },
  {
    name: 'forced-colors active',
    colorScheme: 'light',
    forcedColors: 'active',
  },
];

export interface RunThemeMatrixSweepOptions extends RunAxeScanOptions {
  readonly beforeScan?: (page: Page, mode: ThemeMatrixMode) => Promise<void>;
}

export async function applyThemeMatrixMode(page: Page, mode: ThemeMatrixMode): Promise<void> {
  await page.emulateMedia({
    colorScheme: mode.colorScheme,
    forcedColors: mode.forcedColors,
  });

  if (mode.theme === undefined) {
    await page.evaluate(() => {
      document.documentElement.removeAttribute('data-theme');
    });
    await expect(page.locator('html')).not.toHaveAttribute('data-theme');
    return;
  }

  await page.evaluate((theme) => {
    const readerView = document.getElementById('reader-view');
    const themeSelect = document.getElementById('typography-theme') as HTMLSelectElement | null;
    if (readerView && !readerView.hidden && themeSelect && !themeSelect.disabled) {
      themeSelect.value = theme;
      themeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    document.documentElement.setAttribute('data-theme', theme);
  }, mode.theme);

  await expect(page.locator('html')).toHaveAttribute('data-theme', mode.theme);
}

export async function runThemeMatrixAxeSweep(
  page: Page,
  testInfo: TestInfo,
  screenLabel: string,
  options: RunThemeMatrixSweepOptions = {},
): Promise<void> {
  const { beforeScan, ...axeOptions } = options;
  for (const mode of THEME_MATRIX_MODES) {
    await applyThemeMatrixMode(page, mode);
    if (beforeScan) {
      await beforeScan(page, mode);
    }
    await runAxeScan(page, testInfo, `${screenLabel} (${mode.name})`, axeOptions);
  }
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
