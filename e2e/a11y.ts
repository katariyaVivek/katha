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

const OPTIONAL_LANDMARK_ROLES = [
  'navigation',
  'complementary',
  'search',
  'region',
  'dialog',
] as const;

async function assertLandmarksInAccessibilityTree(page: Page, modeName: string): Promise<void> {
  await expect(page.getByRole('main'), `expected main landmark in ${modeName}`).toBeVisible();
  const snapshot = await page.locator('body').ariaSnapshot();
  expect(snapshot, `expected accessibility tree in ${modeName} to include main landmark`).toMatch(/\bmain\b/);

  for (const role of OPTIONAL_LANDMARK_ROLES) {
    const locator = page.getByRole(role);
    const count = await locator.count();
    let hasVisible = false;
    for (let i = 0; i < count; i += 1) {
      if (await locator.nth(i).isVisible()) {
        hasVisible = true;
        break;
      }
    }
    if (hasVisible) {
      expect(
        snapshot,
        `expected accessibility tree in ${modeName} to include active ${role} landmark`,
      ).toMatch(new RegExp(`\\b${role}\\b`));
    }
  }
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

interface ActiveFocusSnapshot {
  readonly key: string;
  readonly topLevelIndex: number;
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly visuallyClipped: boolean;
}

async function readActiveFocusSnapshot(page: Page): Promise<ActiveFocusSnapshot | null> {
  return page.evaluate(() => {
    const topEl = document.activeElement;
    if (!topEl || topEl === document.body || topEl === document.documentElement) {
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
      const view = target.ownerDocument.defaultView;
      if (!view) {
        return false;
      }
      const style = view.getComputedStyle(target);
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

    const checkClippedAncestors = (leaf: Element): boolean => {
      const doc = leaf.ownerDocument;
      for (
        let node: Element | null = leaf;
        node && node !== doc.body && node !== doc.documentElement;
        node = node.parentElement
      ) {
        if (isElementClipped(node)) {
          return true;
        }
      }
      return false;
    };

    const topLevelIndex = Array.from(document.querySelectorAll('*')).indexOf(topEl);
    const keyParts: string[] = [String(topLevelIndex)];
    let currentEl: Element = topEl;
    let offsetLeft = 0;
    let offsetTop = 0;
    let visuallyClipped = checkClippedAncestors(topEl);

    // Descend through open shadow roots and accessible same-origin/blob iframes
    // so multiple focusable elements inside a chapter iframe have distinct focus keys.
    for (let depth = 0; depth < 8; depth += 1) {
      if (currentEl.shadowRoot?.activeElement) {
        const inner = currentEl.shadowRoot.activeElement;
        const innerIdx = Array.from(currentEl.shadowRoot.querySelectorAll('*')).indexOf(inner);
        keyParts.push(`s:${innerIdx}`);
        currentEl = inner;
        if (!visuallyClipped && checkClippedAncestors(currentEl)) {
          visuallyClipped = true;
        }
        continue;
      }
      if (typeof (currentEl as unknown as { getContents?: unknown }).getContents === 'function') {
        try {
          const contents = (
            currentEl as unknown as { getContents: () => Array<{ index?: number; doc?: Document }> }
          ).getContents();
          let descended = false;
          for (let ci = 0; ci < contents.length; ci += 1) {
            const entry = contents[ci];
            const frameDoc = entry?.doc;
            if (!frameDoc || !frameDoc.hasFocus()) {
              continue;
            }
            const frameActive = frameDoc.activeElement;
            const entryKey = entry.index ?? ci;
            if (frameActive && frameActive !== frameDoc.body && frameActive !== frameDoc.documentElement) {
              const frameEl = frameDoc.defaultView?.frameElement;
              if (frameEl) {
                const iframeRect = frameEl.getBoundingClientRect();
                offsetLeft += iframeRect.left;
                offsetTop += iframeRect.top;
              }
              const frameIdx = Array.from(frameDoc.querySelectorAll('*')).indexOf(frameActive);
              keyParts.push(`c:${entryKey}:${frameIdx}`);
              currentEl = frameActive;
              if (!visuallyClipped && checkClippedAncestors(currentEl)) {
                visuallyClipped = true;
              }
              descended = true;
              break;
            }
            keyParts.push(`c:${entryKey}:body`);
            break;
          }
          if (descended) {
            continue;
          }
        } catch {
          // Ignore inaccessible renderer contents.
        }
      }
      if (currentEl.tagName === 'IFRAME') {
        const iframe = currentEl as HTMLIFrameElement;
        try {
          const frameDoc = iframe.contentDocument;
          const frameActive = frameDoc?.activeElement;
          if (frameDoc && frameActive && frameActive !== frameDoc.body && frameActive !== frameDoc.documentElement) {
            const iframeRect = iframe.getBoundingClientRect();
            offsetLeft += iframeRect.left;
            offsetTop += iframeRect.top;
            const frameIdx = Array.from(frameDoc.querySelectorAll('*')).indexOf(frameActive);
            keyParts.push(`f:${frameIdx}`);
            currentEl = frameActive;
            if (!visuallyClipped && checkClippedAncestors(currentEl)) {
              visuallyClipped = true;
            }
            continue;
          }
        } catch {
          // Cross-origin iframe; stop descending.
        }
      }
      break;
    }

    const rect = currentEl.getBoundingClientRect();
    return {
      key: keyParts.join('/'),
      topLevelIndex,
      width: rect.width,
      height: rect.height,
      left: rect.left + offsetLeft,
      right: rect.right + offsetLeft,
      top: rect.top + offsetTop,
      bottom: rect.bottom + offsetTop,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      visuallyClipped,
    };
  });
}

function assertFocusVisibleInViewport(active: ActiveFocusSnapshot, label: string): void {
  expect(active.width, `expected focused control in ${label} to have visible width`).toBeGreaterThan(0);
  expect(active.height, `expected focused control in ${label} to have visible height`).toBeGreaterThan(0);
  expect(active.visuallyClipped, `expected focused control in ${label} not to be visually clipped`).toBe(false);
  expect(active.left, `expected focused control in ${label} to be within left viewport bound`).toBeGreaterThanOrEqual(0);
  expect(active.top, `expected focused control in ${label} to be within top viewport bound`).toBeGreaterThanOrEqual(0);
  expect(active.right, `expected focused control in ${label} to be within right viewport bound`).toBeLessThanOrEqual(
    active.viewportWidth,
  );
  expect(active.bottom, `expected focused control in ${label} to be within bottom viewport bound`).toBeLessThanOrEqual(
    active.viewportHeight,
  );
}

async function waitForPaginatorFocusSettle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        if (document.activeElement?.tagName !== 'FOLIATE-PAGINATOR') {
          resolve();
          return;
        }
        // foliate-paginator handles focusin inside chapter iframes via
        // requestAnimationFrame(() => this.#scrollToAnchor(e.target)), which can
        // turn pages and asynchronously toggle #prev-section / #next-section.
        requestAnimationFrame(() => {
          requestAnimationFrame(() => resolve());
        });
      }),
  );
}

export async function assertKeyboardTabTraversal(
  page: Page,
  modeName: string,
  options: { readonly allowZeroTabbable?: boolean } = {},
): Promise<void> {
  const { expectedTopLevelIndices, hasVisibleModalDialog } = await page.evaluate(() => {
    const selector = [
      'a[href]',
      'button:not([disabled])',
      'input:not([disabled]):not([type="hidden"])',
      'select:not([disabled])',
      'textarea:not([disabled])',
      '[tabindex]:not([tabindex="-1"])',
    ].join(', ');
    const allElements = Array.from(document.querySelectorAll('*'));
    const isNodeVisible = (el: HTMLElement): boolean => {
      if (el.hidden || el.closest('[hidden], [aria-hidden="true"], [inert]')) {
        return false;
      }
      for (let node: Element | null = el; node && node !== document.documentElement; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden') {
          return false;
        }
      }
      return true;
    };
    const isElementVisible = (el: HTMLElement): boolean => el.tabIndex >= 0 && isNodeVisible(el);
    const openModalDialog =
      Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')).find(isNodeVisible) ??
      null;
    const scopeRoot: ParentNode = openModalDialog ?? document;
    return {
      hasVisibleModalDialog: openModalDialog !== null,
      expectedTopLevelIndices: Array.from(scopeRoot.querySelectorAll<HTMLElement>(selector))
        .filter(isElementVisible)
        .map((el) => allElements.indexOf(el)),
    };
  });

  const tabbableCount = expectedTopLevelIndices.length;

  if (tabbableCount === 0 && options.allowZeroTabbable) {
    return;
  }

  expect(tabbableCount, `expected at least one visible tabbable control in ${modeName}`).toBeGreaterThan(0);

  // Reset sequential focus navigation to the start of the active modal dialog (if open) or the document.
  await page.evaluate((useModal) => {
    if (useModal) {
      const isNodeVisible = (el: HTMLElement): boolean => {
        if (el.hidden || el.closest('[hidden], [aria-hidden="true"], [inert]')) {
          return false;
        }
        for (let node: Element | null = el; node && node !== document.documentElement; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (style.display === 'none' || style.visibility === 'hidden') {
            return false;
          }
        }
        return true;
      };
      const openModalDialog = Array.from(
        document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]'),
      ).find(isNodeVisible);
      if (openModalDialog) {
        openModalDialog.focus({ preventScroll: true });
        return;
      }
    }
    const sentinel = document.createElement('span');
    sentinel.tabIndex = -1;
    document.body.prepend(sentinel);
    sentinel.focus({ preventScroll: true });
    sentinel.remove();
  }, hasVisibleModalDialog);

  const expectedSet = new Set<number>(expectedTopLevelIndices);
  const visitedExpected = new Set<number>();
  const visitedForwardKeys = new Set<string>();
  const forwardSequence: string[] = [];
  const safetyLimit = Math.max(tabbableCount * 4, 200);

  for (let step = 0; step < safetyLimit; step += 1) {
    await page.keyboard.press('Tab');
    await waitForPaginatorFocusSettle(page);
    const active = await readActiveFocusSnapshot(page);

    expect(active, `expected Tab step ${step + 1} in ${modeName} to focus a control`).not.toBeNull();
    if (!active) {
      break;
    }

    if (forwardSequence.length > 0 && active.key === forwardSequence[0] && visitedExpected.size === expectedSet.size) {
      break;
    }

    expect(
      visitedForwardKeys.has(active.key),
      `expected Tab step ${step + 1} in ${modeName} not to trap focus by revisiting element key ${active.key}`,
    ).toBe(false);

    assertFocusVisibleInViewport(active, `${modeName} (Tab step ${step + 1})`);
    visitedForwardKeys.add(active.key);
    forwardSequence.push(active.key);
    if (expectedSet.has(active.topLevelIndex)) {
      visitedExpected.add(active.topLevelIndex);
    }

    await assertNoHorizontalOverflow(page, `${modeName} (after Tab ${step + 1})`);

    if (visitedExpected.size === expectedSet.size) {
      break;
    }
  }

  expect(
    visitedExpected.size,
    `expected forward Tab traversal in ${modeName} to visit all ${expectedSet.size} visible tabbable controls (visited ${visitedExpected.size})`,
  ).toBe(expectedSet.size);

  // Reverse traversal with Shift+Tab: confirm focus returns through controls in exact reverse order.
  for (let i = forwardSequence.length - 2; i >= 0; i -= 1) {
    const reverseStep = forwardSequence.length - 1 - i;
    await page.keyboard.press('Shift+Tab');
    await waitForPaginatorFocusSettle(page);
    const active = await readActiveFocusSnapshot(page);

    expect(active, `expected Shift+Tab step ${reverseStep} in ${modeName} to focus a control`).not.toBeNull();
    if (!active) {
      break;
    }

    expect(
      active.key,
      `expected Shift+Tab step ${reverseStep} in ${modeName} to return focus in reverse order`,
    ).toBe(forwardSequence[i]);

    assertFocusVisibleInViewport(active, `${modeName} (Shift+Tab step ${reverseStep})`);
    await assertNoHorizontalOverflow(page, `${modeName} (after Shift+Tab ${reverseStep})`);
  }

  // Clear focus so skip-link does not remain visually overlaid over top-left toolbar controls after traversal.
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) {
      active.blur();
    }
  });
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
