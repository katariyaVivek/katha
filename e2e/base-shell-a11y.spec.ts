import { expect, test } from './fixtures';
import { runAxeScan } from './a11y';

test.describe('base shell accessibility and responsive layout', () => {
  test('skip link appears on Tab with visible focus outline and activates main landmark', async ({ page }) => {
    await page.goto('/');

    const skipLink = page.getByRole('link', { name: 'Skip to content' });
    await expect(skipLink).toHaveAttribute('href', '#app');

    // First Tab focuses the skip link and reveals it visually
    await page.keyboard.press('Tab');
    await expect(skipLink).toBeFocused();

    const skipBox = await skipLink.boundingBox();
    expect(skipBox).not.toBeNull();
    expect(skipBox!.width).toBeGreaterThan(40);
    expect(skipBox!.height).toBeGreaterThan(20);
    expect(skipBox!.x).toBeGreaterThanOrEqual(0);
    expect(skipBox!.y).toBeGreaterThanOrEqual(0);

    const skipStyles = await skipLink.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        outlineOffset: style.outlineOffset,
        borderTopStyle: style.borderTopStyle,
        borderTopWidth: style.borderTopWidth,
      };
    });
    expect(skipStyles.outlineStyle).toBe('solid');
    expect(skipStyles.outlineWidth).toBe('2px');
    expect(skipStyles.outlineOffset).toBe('3px');
    expect(skipStyles.borderTopStyle).toBe('solid');
    expect(skipStyles.borderTopWidth).toBe('2px');

    // Pressing Enter moves keyboard focus to <main id="app">
    await page.keyboard.press('Enter');
    const main = page.locator('main#app');
    await expect(main).toBeFocused();
    await expect(main).toHaveAttribute('tabindex', '-1');

    // Clicking main with a mouse focuses it without showing a :focus-visible outline
    await page.goto('/');
    await page.locator('h1').click();
    await expect(main).toBeFocused();
    const clickFocusState = await main.evaluate((el) => ({
      matchesFocusVisible: el.matches(':focus-visible'),
      outlineStyle: getComputedStyle(el).outlineStyle,
    }));
    expect(clickFocusState.matchesFocusVisible).toBe(false);
    expect(clickFocusState.outlineStyle).toBe('none');
  });

  test('respects prefers-reduced-motion: reduce across the document', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/');

    await page.evaluate(() => {
      document.documentElement.style.scrollBehavior = 'smooth';
      const probe = document.createElement('div');
      probe.setAttribute('data-testid', 'motion-probe');
      probe.style.transitionProperty = 'opacity';
      probe.style.transitionDuration = '0.5s';
      probe.style.animationName = 'katha-motion-probe';
      probe.style.animationDuration = '0.5s';
      probe.style.animationIterationCount = 'infinite';
      probe.style.scrollBehavior = 'smooth';
      document.querySelector('main')!.appendChild(probe);
    });

    const readMotionStyles = () =>
      page.evaluate(() => {
        const probe = document.querySelector<HTMLElement>('[data-testid="motion-probe"]')!;
        const htmlStyle = getComputedStyle(document.documentElement);
        const probeStyle = getComputedStyle(probe);
        return {
          htmlScrollBehavior: htmlStyle.scrollBehavior,
          probeScrollBehavior: probeStyle.scrollBehavior,
          animationDuration: parseFloat(probeStyle.animationDuration),
          animationIterationCount: probeStyle.animationIterationCount,
          transitionDuration: parseFloat(probeStyle.transitionDuration),
        };
      });

    const defaultMotion = await readMotionStyles();
    expect(defaultMotion.htmlScrollBehavior).toBe('smooth');
    expect(defaultMotion.probeScrollBehavior).toBe('smooth');
    expect(defaultMotion.animationDuration).toBeGreaterThan(0);
    expect(defaultMotion.animationIterationCount).toBe('infinite');
    expect(defaultMotion.transitionDuration).toBeGreaterThan(0);

    await page.emulateMedia({ reducedMotion: 'reduce' });

    const reducedMotion = await readMotionStyles();
    expect(reducedMotion.htmlScrollBehavior).toBe('auto');
    expect(reducedMotion.probeScrollBehavior).toBe('auto');
    expect(reducedMotion.animationDuration).toBeLessThanOrEqual(0.001);
    expect(reducedMotion.animationIterationCount).toBe('1');
    expect(reducedMotion.transitionDuration).toBeLessThanOrEqual(0.001);
  });

  test('supports prefers-contrast: more in light and dark themes', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light', contrast: 'more' });
    await page.goto('/');

    const lightColors = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return { color: style.color, backgroundColor: style.backgroundColor };
    });
    expect(lightColors.color).toBe('rgb(0, 0, 0)');
    expect(lightColors.backgroundColor).toBe('rgb(255, 255, 255)');

    await page.emulateMedia({ colorScheme: 'dark', contrast: 'more' });
    const darkColors = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return { color: style.color, backgroundColor: style.backgroundColor };
    });
    expect(darkColors.color).toBe('rgb(255, 255, 255)');
    expect(darkColors.backgroundColor).toBe('rgb(0, 0, 0)');
  });

  test('renders skip link visibly in forced-colors: active mode', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await page.goto('/');

    await page.keyboard.press('Tab');
    const skipLink = page.getByRole('link', { name: 'Skip to content' });
    await expect(skipLink).toBeFocused();

    const box = await skipLink.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(40);
    expect(box!.height).toBeGreaterThan(20);

    const styles = await skipLink.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        borderTopStyle: style.borderTopStyle,
        borderTopWidth: style.borderTopWidth,
      };
    });
    expect(styles.outlineStyle).toBe('solid');
    expect(styles.outlineWidth).toBe('2px');
    expect(styles.borderTopStyle).toBe('solid');
    expect(styles.borderTopWidth).toBe('2px');
  });

  test('styles disabled buttons distinctly with GrayText in forced-colors: active mode', async ({ page }) => {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, forcedColors: 'active' });
      await page.goto('/');

      await page.evaluate(() => {
        const container = document.createElement('div');
        container.setAttribute('data-testid', 'forced-colors-button-probe');

        const makeButton = (id: string, className: string, disabled: boolean): HTMLButtonElement => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.setAttribute('data-testid', id);
          btn.className = className;
          btn.disabled = disabled;
          btn.textContent = id;
          return btn;
        };

        container.append(
          makeButton('enabled-button', 'button', false),
          makeButton('disabled-button', 'button', true),
          makeButton('enabled-primary', 'button primary-button', false),
          makeButton('disabled-primary', 'button primary-button', true),
        );
        document.querySelector('main')!.appendChild(container);
      });

      const readButtonStyles = (testId: string) =>
        page.getByTestId(testId).evaluate((el) => {
          const style = getComputedStyle(el);
          return {
            color: style.color,
            backgroundColor: style.backgroundColor,
            borderTopColor: style.borderTopColor,
            borderTopStyle: style.borderTopStyle,
            borderTopWidth: style.borderTopWidth,
            opacity: style.opacity,
            cursor: style.cursor,
          };
        });

      const enabledButton = await readButtonStyles('enabled-button');
      const disabledButton = await readButtonStyles('disabled-button');
      const enabledPrimary = await readButtonStyles('enabled-primary');
      const disabledPrimary = await readButtonStyles('disabled-primary');

      for (const { enabled, disabled } of [
        { enabled: enabledButton, disabled: disabledButton },
        { enabled: enabledPrimary, disabled: disabledPrimary },
      ]) {
        expect(disabled.color).not.toBe(enabled.color);
        expect(disabled.borderTopColor).not.toBe(enabled.borderTopColor);
        expect(disabled.opacity).toBe('1');
        expect(disabled.backgroundColor).toBe(enabled.backgroundColor);
        expect(disabled.borderTopStyle).toBe('solid');
        expect(disabled.borderTopWidth).toBe('2px');
        expect(disabled.cursor).toBe('not-allowed');
      }
    }
  });

  test('passes axe-core WCAG 2.2 AA checks across themes and modes', async ({ page }, testInfo) => {
    const modes: Array<{ label: string; media: Parameters<typeof page.emulateMedia>[0] }> = [
      {
        label: 'base shell light',
        media: { colorScheme: 'light', contrast: 'no-preference', reducedMotion: 'no-preference', forcedColors: 'none' },
      },
      {
        label: 'base shell dark',
        media: { colorScheme: 'dark', contrast: 'no-preference', reducedMotion: 'no-preference', forcedColors: 'none' },
      },
      {
        label: 'base shell light prefers-contrast: more',
        media: { colorScheme: 'light', contrast: 'more', reducedMotion: 'reduce', forcedColors: 'none' },
      },
      {
        label: 'base shell dark prefers-contrast: more',
        media: { colorScheme: 'dark', contrast: 'more', reducedMotion: 'reduce', forcedColors: 'none' },
      },
      {
        label: 'base shell forced-colors',
        media: { colorScheme: 'light', contrast: 'no-preference', reducedMotion: 'no-preference', forcedColors: 'active' },
      },
    ];

    for (const mode of modes) {
      await page.emulateMedia(mode.media);
      await page.goto('/');

      await runAxeScan(page, testInfo, `${mode.label} (initial)`);

      await page.keyboard.press('Tab');
      await runAxeScan(page, testInfo, `${mode.label} (after Tab)`);
    }
  });

  for (const viewport of [
    { name: 'mobile 375x667', width: 375, height: 667 },
    { name: '200% zoom 640x360', width: 640, height: 360 },
  ]) {
    test(`has zero horizontal overflow, fluid margins, and unclipped skip link at ${viewport.name}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto('/');

      const layout = await page.evaluate(() => {
        const main = document.querySelector('main')!;
        const mainStyle = getComputedStyle(main);
        return {
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          marginTop: parseFloat(mainStyle.marginTop),
          marginBottom: parseFloat(mainStyle.marginBottom),
          boxSizing: mainStyle.boxSizing,
        };
      });

      expect(layout.scrollWidth).toBeLessThanOrEqual(layout.innerWidth);
      expect(layout.boxSizing).toBe('border-box');
      expect(layout.marginTop).toBeLessThan(64);
      expect(layout.marginBottom).toBeLessThan(64);

      await page.keyboard.press('Tab');
      const skipLink = page.getByRole('link', { name: 'Skip to content' });
      await expect(skipLink).toBeFocused();

      const skipBox = await skipLink.boundingBox();
      expect(skipBox).not.toBeNull();
      expect(skipBox!.x).toBeGreaterThanOrEqual(0);
      expect(skipBox!.y).toBeGreaterThanOrEqual(0);
      expect(skipBox!.x + skipBox!.width).toBeLessThanOrEqual(viewport.width);
      expect(skipBox!.y + skipBox!.height).toBeLessThanOrEqual(viewport.height);

      const overflowWithSkip = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      );
      expect(overflowWithSkip).toBe(true);
    });
  }
});
