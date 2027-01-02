import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_READING_TYPOGRAPHY } from './contract';
import { markJustifiedElements } from './foliate-lifecycle';
import {
  buildFixedLayoutContentStyles,
  buildReaderContentStyles,
  createReaderStylesManager,
  FIXED_LAYOUT_CONTENT_STYLES,
  getPaginatorMarginAttributes,
  normalizeTypography,
} from './foliate-styles';

function createFakeDocWithHead(): {
  readonly doc: Document;
  readonly headChildren: Array<{
    nodeType: number;
    localName: string;
    attrs: Map<string, string>;
    nextSibling: unknown;
    getAttribute(name: string): string | null;
    setAttribute(name: string, value: string): void;
  }>;
} {
  const headChildren: Array<{
    nodeType: number;
    localName: string;
    attrs: Map<string, string>;
    nextSibling: unknown;
    getAttribute(name: string): string | null;
    setAttribute(name: string, value: string): void;
  }> = [];

  const doc = {
    head: {
      get firstChild() {
        return headChildren[0] ?? null;
      },
      querySelector(sel: string) {
        if (sel === 'link[data-katha-reader-styles]') {
          return headChildren.find((c) => c.attrs.has('data-katha-reader-styles')) ?? null;
        }
        return null;
      },
      insertBefore(node: (typeof headChildren)[number], ref: (typeof headChildren)[number] | null) {
        const idx = ref ? headChildren.indexOf(ref) : -1;
        if (idx === -1) headChildren.push(node);
        else headChildren.splice(idx, 0, node);
        return node;
      },
    },
    createElementNS(_ns: string, tagName: string) {
      const attrs = new Map<string, string>();
      return {
        nodeType: 1,
        localName: tagName,
        attrs,
        nextSibling: null,
        getAttribute(name: string) {
          return attrs.get(name.toLowerCase()) ?? null;
        },
        setAttribute(name: string, value: string) {
          attrs.set(name.toLowerCase(), value);
        },
      };
    },
  } as unknown as Document;

  return { doc, headChildren };
}

describe('foliate-styles typography generation and blob lifecycle', () => {
  it('generates default CSS without !important overrides so publisher fonts remain intact', () => {
    const css = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY);
    expect(css).toContain("font-family: Georgia, 'Iowan Old Style', serif;");
    expect(css).toContain('line-height: 1.65;');
    expect(css).toContain('padding: 0.75rem 1rem 2rem;');
    expect(css).not.toContain('font-family: Georgia, \'Iowan Old Style\', serif !important');
    expect(css).not.toContain('html {\n  font-size:');
  });

  it('generates explicit CSS overrides for non-default font family, size, line spacing, and margins', () => {
    const css = buildReaderContentStyles({
      fontFamily: 'sans-serif',
      fontSize: 140,
      lineHeight: 'wide',
      margins: 'wide',
    });
    expect(css).toContain('font-size: 140% !important;');
    expect(css).toContain("font-family: system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif !important;");
    expect(css).toContain('line-height: 2.1 !important;');
    expect(css).toContain('padding: 0.75rem clamp(1.5rem, 8vw, 3.5rem) 2rem;');

    const monoCss = buildReaderContentStyles({
      fontFamily: 'monospace',
      fontSize: 80,
      lineHeight: 'compact',
      margins: 'narrow',
    });
    expect(monoCss).toContain('font-size: 80% !important;');
    expect(monoCss).toContain("ui-monospace, 'SFMono-Regular'");
    expect(monoCss).toContain('line-height: 1.4 !important;');
    expect(monoCss).toContain('padding: 0.75rem 0.5rem 2rem;');
  });

  it('normalizes invalid typography fields individually against the base settings', () => {
    const base = {
      fontFamily: 'serif' as const,
      fontSize: 120,
      lineHeight: 'relaxed' as const,
      margins: 'wide' as const,
    };
    const result = normalizeTypography(
      {
        fontFamily: 'invalid' as never,
        fontSize: 500,
        lineHeight: 'compact',
        margins: 'narrow',
      },
      base,
    );
    expect(result).toEqual({
      fontFamily: 'serif',
      fontSize: 120,
      lineHeight: 'compact',
      margins: 'narrow',
    });
  });

  it('maps margin presets to foliate-paginator margin and max-inline-size attributes', () => {
    expect(getPaginatorMarginAttributes('narrow')).toEqual({ margin: '24px', maxInlineSize: '840px' });
    expect(getPaginatorMarginAttributes('normal')).toEqual({ margin: '48px', maxInlineSize: '720px' });
    expect(getPaginatorMarginAttributes('wide')).toEqual({ margin: '72px', maxInlineSize: '560px' });
  });

  it('swaps link[data-katha-reader-styles] href in loaded documents and revokes replaced blob URLs', () => {
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:styles-test-${createdUrls.length}`;
      createdUrls.push(url);
      return url;
    });
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revokedUrls.push(url);
    });

    try {
      const manager = createReaderStylesManager(buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY));
      manager.createBlobUrl();

      const { doc: doc1, headChildren: head1 } = createFakeDocWithHead();
      const { doc: doc2, headChildren: head2 } = createFakeDocWithHead();
      manager.injectIntoDocument(doc1);

      expect(head1).toHaveLength(1);
      expect(head1[0]!.getAttribute('href')).toBe('blob:styles-test-0');

      // Live update swaps href on doc1, injects into doc2, and revokes blob:styles-test-0
      manager.updateStyles(
        buildReaderContentStyles({ ...DEFAULT_READING_TYPOGRAPHY, fontSize: 130 }),
        [doc1, doc2],
      );

      expect(createdUrls).toEqual(['blob:styles-test-0', 'blob:styles-test-1']);
      expect(revokedUrls).toEqual(['blob:styles-test-0']);
      expect(head1).toHaveLength(1);
      expect(head1[0]!.getAttribute('href')).toBe('blob:styles-test-1');
      expect(head2).toHaveLength(1);
      expect(head2[0]!.getAttribute('href')).toBe('blob:styles-test-1');

      // Final revoke cleans up the active blob URL
      manager.revoke();
      expect(revokedUrls).toEqual(['blob:styles-test-0', 'blob:styles-test-1']);
    } finally {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }
  });

  it('generates explicit theme CSS for light, sepia, dark, and high-contrast while keeping forced-colors: active after theme rules', () => {
    const defaultCss = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY);
    expect(defaultCss).toContain('@media (prefers-color-scheme: dark)');
    expect(defaultCss).toContain('@media (prefers-contrast: more)');

    const expectedThemes = [
      { theme: 'light' as const, bg: '#f9f6f0', fg: '#2c2824', scheme: 'color-scheme: light;' },
      { theme: 'sepia' as const, bg: '#f4ecd8', fg: '#2c2115', scheme: 'color-scheme: light;' },
      { theme: 'dark' as const, bg: '#1b1917', fg: '#e6e0d6', scheme: 'color-scheme: dark;' },
      { theme: 'high-contrast' as const, bg: '#000000', fg: '#ffffff', scheme: 'color-scheme: dark;' },
    ];

    for (const { theme, bg, fg, scheme } of expectedThemes) {
      const css = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY, theme);
      expect(css).toContain(scheme);
      expect(css).toContain(`background-color: ${bg} !important;`);
      expect(css).toContain(`color: ${fg} !important;`);
      expect(css).not.toContain('@media (prefers-color-scheme: dark)');
      const themeIndex = css.indexOf(`background-color: ${bg} !important;`);
      const forcedColorsIndex = css.indexOf('@media (forced-colors: active)');
      if (theme === 'high-contrast') {
        expect(css).not.toContain('@media (prefers-contrast: more)');
      } else {
        const prefersContrastIndex = css.indexOf('@media (prefers-contrast: more) {');
        expect(prefersContrastIndex).toBeGreaterThan(themeIndex);
        expect(forcedColorsIndex).toBeGreaterThan(prefersContrastIndex);
      }
      expect(forcedColorsIndex).toBeGreaterThan(themeIndex);
      expect(css).toContain('color: CanvasText !important;');
      expect(css).toContain('background-color: Canvas !important;');
    }
  });

  it('enforces default-theme prefers-contrast: more rules with !important and content selectors in light and dark modes', () => {
    const defaultCss = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY);
    const lightStart = defaultCss.indexOf('@media (prefers-contrast: more) {');
    const darkStart = defaultCss.indexOf('@media (prefers-contrast: more) and (prefers-color-scheme: dark) {');
    const forcedColorsStart = defaultCss.indexOf('@media (forced-colors: active)');

    expect(lightStart).toBeGreaterThan(-1);
    expect(darkStart).toBeGreaterThan(lightStart);
    expect(forcedColorsStart).toBeGreaterThan(darkStart);

    const lightBlock = defaultCss.slice(lightStart, darkStart);
    const darkBlock = defaultCss.slice(darkStart, forcedColorsStart);

    const expectedBlocks = [
      {
        name: 'light',
        block: lightBlock,
        fg: '#000000',
        bg: '#ffffff',
        link: '#0000ee',
        visited: '#551a8b',
        characterUnderline: '#000000',
        characterHover: '#0000ee',
      },
      {
        name: 'dark',
        block: darkBlock,
        fg: '#ffffff',
        bg: '#000000',
        link: '#9cc2ff',
        visited: '#d0b3ff',
        characterUnderline: '#ffea00',
        characterHover: '#ffea00',
      },
    ];

    for (const { name, block, fg, bg, link, visited, characterUnderline, characterHover } of expectedBlocks) {
      expect(block, `missing html, body rule in ${name} prefers-contrast: more`).toMatch(
        new RegExp(`html,\\s*body\\s*\\{\\s*color:\\s*${fg}\\s*!important;\\s*background-color:\\s*${bg}\\s*!important;\\s*\\}`),
      );

      const contentMatch = block.match(
        /([^{}]+)\{\s*color:\s*([^;]+);\s*background-color:\s*transparent\s*!important;\s*\}/,
      );
      expect(contentMatch, `missing THEME_CONTENT_SELECTOR block in ${name} prefers-contrast: more`).not.toBeNull();
      const selectors = contentMatch![1]!.split(',').map((s) => s.trim());
      expect(contentMatch![2]!.trim()).toBe(`${fg} !important`);
      for (const tag of ['p', 'td', 'code', 'blockquote']) {
        expect(selectors, `expected ${tag} in ${name} prefers-contrast: more content selector`).toContain(tag);
      }
      for (const excluded of ['img', 'svg', 'canvas']) {
        expect(selectors, `expected ${excluded} excluded from ${name} prefers-contrast: more content selector`).not.toContain(
          excluded,
        );
      }

      expect(block, `missing !important a:any-link rule in ${name} prefers-contrast: more`).toMatch(
        new RegExp(
          `a:any-link,\\s*a:any-link :is\\([^)]+\\)\\s*\\{\\s*color:\\s*${link}\\s*!important;\\s*background-color:\\s*transparent\\s*!important;\\s*\\}`,
        ),
      );
      expect(block, `missing !important a:visited rule in ${name} prefers-contrast: more`).toMatch(
        new RegExp(`a:visited,\\s*a:visited :is\\([^)]+\\)\\s*\\{\\s*color:\\s*${visited}\\s*!important;\\s*\\}`),
      );
      expect(block, `missing !important character-name underline in ${name} prefers-contrast: more`).toContain(
        `text-decoration-color: ${characterUnderline} !important;`,
      );
      expect(block, `missing !important character-name hover in ${name} prefers-contrast: more`).toContain(
        `color: ${characterHover} !important;`,
      );
    }
  });

  it('overrides nested backgrounds and text on tables, code, figures, and callouts without targeting media elements', () => {
    const requiredSelectors = [
      'td',
      'th',
      'caption',
      'figcaption',
      'code',
      'pre',
      'blockquote',
      'mark',
      'summary',
      'details',
    ];
    const excludedElements = ['img', 'svg', 'canvas'];

    const expectedThemes = [
      { theme: 'light' as const, fg: '#2c2824', link: '#0b4f8c' },
      { theme: 'sepia' as const, fg: '#2c2115', link: '#0b4f8c' },
      { theme: 'dark' as const, fg: '#e6e0d6', link: '#9cc2ff' },
      { theme: 'high-contrast' as const, fg: '#ffffff', link: '#9cc2ff' },
    ];

    for (const { theme, fg, link } of expectedThemes) {
      const css = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY, theme);
      const forcedColorsIdx = css.indexOf('@media (forced-colors: active)');
      expect(forcedColorsIdx).toBeGreaterThan(-1);

      const explicitSection = css.slice(0, forcedColorsIdx);
      const forcedColorsSection = css.slice(forcedColorsIdx);

      // Extract the shared element rule block in explicit theme section (rule with background-color: transparent !important and palette color)
      const explicitBlockMatch = explicitSection.match(
        /([^{}]+)\{\s*color:\s*([^;]+);\s*background-color:\s*transparent\s*!important;\s*\}/,
      );
      expect(explicitBlockMatch, `missing shared theme override block for ${theme}`).not.toBeNull();
      const explicitSelectors = explicitBlockMatch![1]!.split(',').map((s) => s.trim());
      expect(explicitBlockMatch![2]!.trim()).toBe(`${fg} !important`);

      for (const tag of requiredSelectors) {
        expect(explicitSelectors, `expected ${tag} in explicit ${theme} selector list`).toContain(tag);
      }
      for (const excluded of excludedElements) {
        expect(explicitSelectors, `expected ${excluded} excluded from explicit ${theme} selector list`).not.toContain(
          excluded,
        );
      }

      // Link rule must appear after the shared element rule and cover inline descendants
      const sharedRuleIdx = explicitSection.indexOf(explicitBlockMatch![0]!);
      const linkRuleIdx = explicitSection.indexOf(`color: ${link} !important;`);
      expect(linkRuleIdx).toBeGreaterThan(sharedRuleIdx);
      expect(explicitSection).toMatch(/a:any-link[\s\S]*background-color:\s*transparent\s*!important;/);

      // Forced-colors block must apply CanvasText and transparent background to the same elements
      const forcedBlockMatch = forcedColorsSection.match(
        /([^{}]+)\{\s*color:\s*CanvasText\s*!important;\s*background-color:\s*transparent\s*!important;\s*\}/,
      );
      expect(forcedBlockMatch, `missing forced-colors shared override block for ${theme}`).not.toBeNull();
      const forcedSelectors = forcedBlockMatch![1]!.split(',').map((s) => s.trim());
      for (const tag of requiredSelectors) {
        expect(forcedSelectors, `expected ${tag} in forced-colors selector list for ${theme}`).toContain(tag);
      }
      for (const excluded of excludedElements) {
        expect(forcedSelectors, `expected ${excluded} excluded from forced-colors selector list`).not.toContain(
          excluded,
        );
      }
    }
  });

  it('styles inline descendants inside active read-aloud highlights for high-contrast, prefers-contrast: more, and forced-colors while excluding word highlight spans', () => {
    const highContrastCss = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY, 'high-contrast');
    const forcedColorsIdx = highContrastCss.indexOf('@media (forced-colors: active)');
    expect(forcedColorsIdx).toBeGreaterThan(-1);

    const highContrastExplicit = highContrastCss.slice(0, forcedColorsIdx);
    const highContrastForced = highContrastCss.slice(forcedColorsIdx);

    // Explicit high-contrast theme styles inline descendants and links with highlight foreground (#000000)
    // and excludes word highlight spans so word highlights retain their own palette.
    expect(highContrastExplicit).toMatch(
      /:is\([^)]*\.-epub-media-overlay-active\)\s*:is\([^)]*em[^)]*strong[^)]*a:any-link,\s*a:visited\):not\(\[data-katha-read-aloud-word="true"\]\)\s*\{\s*color:\s*#000000\s*!important;\s*text-decoration-color:\s*#000000\s*!important;\s*\}/,
    );
    const hcDescendantIdx = highContrastExplicit.indexOf(':not([data-katha-read-aloud-word="true"])');
    const hcWordIdx = highContrastExplicit.indexOf('span[data-katha-read-aloud-word="true"]');
    expect(hcDescendantIdx).toBeGreaterThan(-1);
    expect(hcWordIdx).toBeGreaterThan(hcDescendantIdx);

    // Forced-colors mode styles inline descendants with forced-color-adjust: none and HighlightText
    expect(highContrastForced).toMatch(
      /:is\([^)]*\.-epub-media-overlay-active\)\s*:is\([^)]*em[^)]*strong[^)]*a:any-link,\s*a:visited\):not\(\[data-katha-read-aloud-word="true"\]\)\s*\{\s*forced-color-adjust:\s*none;\s*color:\s*HighlightText\s*!important;\s*text-decoration-color:\s*HighlightText\s*!important;\s*\}/,
    );
    const fcDescendantIdx = highContrastForced.indexOf(':not([data-katha-read-aloud-word="true"])');
    const fcWordIdx = highContrastForced.indexOf('span[data-katha-read-aloud-word="true"]');
    expect(fcDescendantIdx).toBeGreaterThan(-1);
    expect(fcWordIdx).toBeGreaterThan(fcDescendantIdx);

    // Unthemed prefers-contrast: more blocks also style inline descendants with #000000
    const unthemedCss = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY);
    const prefersContrastIdx = unthemedCss.indexOf('@media (prefers-contrast: more)');
    const unthemedForcedIdx = unthemedCss.indexOf('@media (forced-colors: active)');
    expect(prefersContrastIdx).toBeGreaterThan(-1);
    expect(unthemedForcedIdx).toBeGreaterThan(prefersContrastIdx);

    const prefersContrastSection = unthemedCss.slice(prefersContrastIdx, unthemedForcedIdx);
    const prefersContrastDescendantMatches = prefersContrastSection.match(
      /:is\([^)]*\.-epub-media-overlay-active\)\s*:is\([^)]*a:any-link,\s*a:visited\):not\(\[data-katha-read-aloud-word="true"\]\)\s*\{\s*color:\s*#000000\s*!important;\s*text-decoration-color:\s*#000000\s*!important;\s*\}/g,
    );
    expect(prefersContrastDescendantMatches).toHaveLength(2);
  });

  it('suppresses active read-aloud highlight rules in forced-colors and prefers-contrast: more when readAloudHighlightStyle is none', () => {
    for (const theme of [undefined, 'light', 'dark', 'high-contrast'] as const) {
      const css = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY, theme, 'none');
      const forcedColorsIdx = css.indexOf('@media (forced-colors: active)');
      expect(forcedColorsIdx).toBeGreaterThan(-1);

      const forcedColorsSection = css.slice(forcedColorsIdx);
      expect(forcedColorsSection).not.toContain('background-color: Highlight !important;');
      expect(forcedColorsSection).not.toContain('color: HighlightText !important;');
      expect(forcedColorsSection).not.toContain('forced-color-adjust: none;');
      expect(forcedColorsSection).toContain('background-color: transparent !important;');
      expect(forcedColorsSection).toContain('outline: none !important;');
      expect(forcedColorsSection).toContain('text-decoration-line: none !important;');

      if (theme === undefined) {
        const prefersContrastIdx = css.indexOf('@media (prefers-contrast: more)');
        expect(prefersContrastIdx).toBeGreaterThan(-1);
        const prefersContrastSection = css.slice(prefersContrastIdx, forcedColorsIdx);
        expect(prefersContrastSection).not.toContain('background-color: #ffea00 !important;');
        expect(prefersContrastSection).toContain('background-color: transparent !important;');
        expect(prefersContrastSection).toContain('outline: none !important;');
        expect(prefersContrastSection).toContain('text-decoration-line: none !important;');
      }
    }
  });

  it('honors blue and green read-aloud highlight styles in unthemed prefers-contrast: more light and dark blocks while preserving default and forced-colors', () => {
    const cases = [
      {
        style: 'blue' as const,
        light: {
          highlightBg: '#bfdbfe',
          highlightColor: '#0f172a',
          highlightOutline: '#1d4ed8',
          wordHighlightBg: '#60a5fa',
          wordHighlightColor: '#000000',
          wordHighlightOutline: '#1e3a8a',
        },
        dark: {
          highlightBg: '#1e3a8a',
          highlightColor: '#ffffff',
          highlightOutline: '#93c5fd',
          wordHighlightBg: '#60a5fa',
          wordHighlightColor: '#000000',
          wordHighlightOutline: '#ffffff',
        },
      },
      {
        style: 'green' as const,
        light: {
          highlightBg: '#bbf7d0',
          highlightColor: '#052e16',
          highlightOutline: '#15803d',
          wordHighlightBg: '#4ade80',
          wordHighlightColor: '#000000',
          wordHighlightOutline: '#14532d',
        },
        dark: {
          highlightBg: '#14532d',
          highlightColor: '#ffffff',
          highlightOutline: '#86efac',
          wordHighlightBg: '#4ade80',
          wordHighlightColor: '#000000',
          wordHighlightOutline: '#ffffff',
        },
      },
    ];

    for (const { style, light, dark } of cases) {
      const css = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY, undefined, style);
      const lightContrastIdx = css.indexOf('@media (prefers-contrast: more) {');
      const darkContrastIdx = css.indexOf('@media (prefers-contrast: more) and (prefers-color-scheme: dark)');
      const forcedColorsIdx = css.indexOf('@media (forced-colors: active)');

      expect(lightContrastIdx).toBeGreaterThan(-1);
      expect(darkContrastIdx).toBeGreaterThan(lightContrastIdx);
      expect(forcedColorsIdx).toBeGreaterThan(darkContrastIdx);

      const lightContrastSection = css.slice(lightContrastIdx, darkContrastIdx);
      const darkContrastSection = css.slice(darkContrastIdx, forcedColorsIdx);
      const forcedColorsSection = css.slice(forcedColorsIdx);

      // Light prefers-contrast: more emits light override colors and never #ffea00
      expect(lightContrastSection).toContain(`background-color: ${light.highlightBg} !important;`);
      expect(lightContrastSection).toContain(`color: ${light.highlightColor} !important;`);
      expect(lightContrastSection).toContain(`outline: 2px solid ${light.highlightOutline} !important;`);
      expect(lightContrastSection).toContain(`background-color: ${light.wordHighlightBg} !important;`);
      expect(lightContrastSection).toContain(`color: ${light.wordHighlightColor} !important;`);
      expect(lightContrastSection).toContain(`outline: 2px solid ${light.wordHighlightOutline} !important;`);
      expect(lightContrastSection).not.toContain('#ffea00');

      // Dark prefers-contrast: more emits dark override colors and never #ffea00 for highlights
      expect(darkContrastSection).toContain(`background-color: ${dark.highlightBg} !important;`);
      expect(darkContrastSection).toContain(`color: ${dark.highlightColor} !important;`);
      expect(darkContrastSection).toContain(`outline: 2px solid ${dark.highlightOutline} !important;`);
      expect(darkContrastSection).toContain(`background-color: ${dark.wordHighlightBg} !important;`);
      expect(darkContrastSection).toContain(`color: ${dark.wordHighlightColor} !important;`);
      expect(darkContrastSection).toContain(`outline: 2px solid ${dark.wordHighlightOutline} !important;`);
      expect(darkContrastSection).not.toContain('background-color: #ffea00 !important;');

      // Forced-colors continues to apply system Highlight and HighlightText colors
      expect(forcedColorsSection).toContain('background-color: Highlight !important;');
      expect(forcedColorsSection).toContain('color: HighlightText !important;');
    }

    // Default style still preserves #ffea00 highlights and light/dark outlines in prefers-contrast: more
    const defaultCss = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY, undefined, 'default');
    const defaultLightIdx = defaultCss.indexOf('@media (prefers-contrast: more) {');
    const defaultDarkIdx = defaultCss.indexOf('@media (prefers-contrast: more) and (prefers-color-scheme: dark)');
    const defaultForcedIdx = defaultCss.indexOf('@media (forced-colors: active)');
    const defaultLightSection = defaultCss.slice(defaultLightIdx, defaultDarkIdx);
    const defaultDarkSection = defaultCss.slice(defaultDarkIdx, defaultForcedIdx);
    const defaultForcedSection = defaultCss.slice(defaultForcedIdx);

    expect(defaultLightSection).toContain('background-color: #ffea00 !important;');
    expect(defaultLightSection).toContain('outline: 2px solid #000000 !important;');
    expect(defaultLightSection).toContain('background-color: #ffffff !important;');

    expect(defaultDarkSection).toContain('background-color: #ffea00 !important;');
    expect(defaultDarkSection).toContain('outline: 2px solid #ffffff !important;');
    expect(defaultDarkSection).toContain('background-color: #ffffff !important;');

    expect(defaultForcedSection).toContain('background-color: Highlight !important;');
    expect(defaultForcedSection).toContain('color: HighlightText !important;');
  });

  it('overrides character name focus outlines inside active read-aloud highlights for high-contrast, prefers-contrast: more dark, and word highlights', () => {
    const hcCss = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY, 'high-contrast');
    const hcForcedIdx = hcCss.indexOf('@media (forced-colors: active)');
    expect(hcForcedIdx).toBeGreaterThan(-1);
    const hcExplicit = hcCss.slice(0, hcForcedIdx);

    // High Contrast overrides character-name :focus-visible inside/containing active read-aloud highlights
    // with #000000 outline + #ffffff halo so it contrasts against both #ffea00 highlight and #000000 page bg.
    expect(hcExplicit).toMatch(
      /:is\([^)]*\.-epub-media-overlay-active\)\s*\[data-katha-character-name="true"\]:focus-visible,\s*\[data-katha-character-name="true"\]:has\([^)]*\.-epub-media-overlay-active\):focus-visible\s*\{\s*outline:\s*2px solid #000000\s*!important;\s*outline-offset:\s*2px;\s*text-decoration-color:\s*#000000\s*!important;\s*box-shadow:\s*0 0 0 2px #ffffff\s*!important;\s*\}/,
    );

    // High Contrast with readAloudHighlightStyle='none' does not emit the active-highlight focus override
    const hcNoneCss = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY, 'high-contrast', 'none');
    expect(hcNoneCss).not.toContain('outline: 2px solid #000000 !important;');

    // Unthemed prefers-contrast: more dark mode also emits the #000000 + #ffffff focus override
    const unthemedCss = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY);
    const darkContrastIdx = unthemedCss.indexOf('@media (prefers-contrast: more) and (prefers-color-scheme: dark)');
    const unthemedForcedIdx = unthemedCss.indexOf('@media (forced-colors: active)');
    expect(darkContrastIdx).toBeGreaterThan(-1);
    expect(unthemedForcedIdx).toBeGreaterThan(darkContrastIdx);
    const darkContrastSection = unthemedCss.slice(darkContrastIdx, unthemedForcedIdx);
    expect(darkContrastSection).toMatch(
      /:is\([^)]*\.-epub-media-overlay-active\)\s*\[data-katha-character-name="true"\]:focus-visible,\s*\[data-katha-character-name="true"\]:has\([^)]*\.-epub-media-overlay-active\):focus-visible\s*\{\s*outline:\s*2px solid #000000\s*!important;\s*outline-offset:\s*2px;\s*text-decoration-color:\s*#000000\s*!important;\s*box-shadow:\s*0 0 0 2px #ffffff\s*!important;\s*\}/,
    );

    // Light, sepia, dark, and high-contrast themes emit a high-contrast #000000 focus override for word highlights
    for (const theme of ['light', 'sepia', 'dark', 'high-contrast'] as const) {
      const css = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY, theme);
      const forcedIdx = css.indexOf('@media (forced-colors: active)');
      const explicitSection = css.slice(0, forcedIdx);
      expect(explicitSection).toMatch(
        /:is\([^)]*span\[data-katha-read-aloud-word="true"\][^)]*\)\s*\[data-katha-character-name="true"\]:focus-visible,\s*\[data-katha-character-name="true"\]:has\([^)]*span\[data-katha-read-aloud-word="true"\][^)]*\):focus-visible\s*\{\s*outline:\s*2px solid #000000\s*!important;/,
      );
    }
  });

  it('includes forced-colors character name rules in FIXED_LAYOUT_CONTENT_STYLES', () => {
    const forcedIdx = FIXED_LAYOUT_CONTENT_STYLES.indexOf('@media (forced-colors: active)');
    expect(forcedIdx).toBeGreaterThan(-1);
    const forcedSection = FIXED_LAYOUT_CONTENT_STYLES.slice(forcedIdx);
    expect(forcedSection).toContain('[data-katha-character-name="true"] {');
    expect(forcedSection).toContain('text-decoration-color: LinkText !important;');
    expect(forcedSection).toContain('[data-katha-character-name="true"]:focus-visible {');
    expect(forcedSection).toContain('outline: 2px solid Highlight !important;');
  });

  it('uses compact paginator margins on narrow screens and switches justified text to left-aligned + hyphens unless keepJustified is enabled', () => {
    expect(getPaginatorMarginAttributes('narrow', true)).toEqual({ margin: '8px', maxInlineSize: '840px' });
    expect(getPaginatorMarginAttributes('normal', true)).toEqual({ margin: '12px', maxInlineSize: '720px' });
    expect(getPaginatorMarginAttributes('wide', true)).toEqual({ margin: '24px', maxInlineSize: '560px' });

    const defaultCss = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY);
    expect(defaultCss).toContain('@media (max-width: 699.98px)');
    expect(defaultCss).toContain('body[data-katha-horizontal-tb="true"]');
    expect(defaultCss).toContain('hyphens: auto');
    expect(defaultCss).toContain('[data-katha-was-justified="true"]');
    expect(defaultCss).toContain('text-align: start !important');
    expect(defaultCss).toContain(':not([data-katha-non-horizontal="true"])');

    const keepJustifiedCss = buildReaderContentStyles({
      ...DEFAULT_READING_TYPOGRAPHY,
      keepJustified: true,
    });
    expect(keepJustifiedCss).toContain('@media (max-width: 699.98px)');
    expect(keepJustifiedCss).toContain('body[data-katha-horizontal-tb="true"]');
    expect(keepJustifiedCss).not.toContain('[data-katha-was-justified="true"]');
  });

  it('marks horizontal-tb justified blocks without touching vertical writing-mode documents or subtrees', () => {
    const createMockEl = (styles: { writingMode?: string; textAlign?: string }) => {
      const attrs = new Map<string, string>();
      return {
        styles,
        attrs,
        getAttribute(name: string) {
          return attrs.get(name) ?? null;
        },
        setAttribute(name: string, value: string) {
          attrs.set(name, value);
        },
        removeAttribute(name: string) {
          attrs.delete(name);
        },
      };
    };

    const runOnDoc = (
      htmlEl: ReturnType<typeof createMockEl>,
      bodyEl: ReturnType<typeof createMockEl>,
      descendants: Array<ReturnType<typeof createMockEl>>,
    ) => {
      const all = [bodyEl, ...descendants];
      const doc = {
        documentElement: htmlEl,
        body: bodyEl,
        defaultView: {
          getComputedStyle(el: ReturnType<typeof createMockEl>) {
            return {
              writingMode: el.styles.writingMode ?? 'horizontal-tb',
              textAlign: el.styles.textAlign ?? 'start',
            };
          },
        },
        querySelectorAll() {
          return all;
        },
      } as unknown as Document;
      markJustifiedElements(doc);
    };

    // 1. Vertical-rl body: never gets horizontal-tb or justified marker
    const vHtml = createMockEl({ writingMode: 'horizontal-tb' });
    const vBody = createMockEl({ writingMode: 'vertical-rl', textAlign: 'justify' });
    const vP = createMockEl({ writingMode: 'vertical-rl', textAlign: 'justify' });
    runOnDoc(vHtml, vBody, [vP]);
    expect(vBody.getAttribute('data-katha-horizontal-tb')).toBeNull();
    expect(vBody.getAttribute('data-katha-non-horizontal')).toBe('true');
    expect(vBody.getAttribute('data-katha-was-justified')).toBeNull();
    expect(vP.getAttribute('data-katha-non-horizontal')).toBe('true');
    expect(vP.getAttribute('data-katha-was-justified')).toBeNull();

    // 2. Mixed horizontal-tb body with a vertical-lr child: only horizontal justified child is marked
    const mHtml = createMockEl({ writingMode: 'horizontal-tb' });
    const mBody = createMockEl({ writingMode: 'horizontal-tb', textAlign: 'start' });
    const mHorizontalP = createMockEl({ writingMode: 'horizontal-tb', textAlign: 'justify' });
    const mVerticalP = createMockEl({ writingMode: 'vertical-lr', textAlign: 'justify' });
    runOnDoc(mHtml, mBody, [mHorizontalP, mVerticalP]);
    expect(mBody.getAttribute('data-katha-horizontal-tb')).toBe('true');
    expect(mBody.getAttribute('data-katha-non-horizontal')).toBeNull();
    expect(mHorizontalP.getAttribute('data-katha-was-justified')).toBe('true');
    expect(mHorizontalP.getAttribute('data-katha-non-horizontal')).toBeNull();
    expect(mVerticalP.getAttribute('data-katha-was-justified')).toBeNull();
    expect(mVerticalP.getAttribute('data-katha-non-horizontal')).toBe('true');
  });

  it('constrains figcaption, border-box sizing, wide tables, and pre blocks in horizontal-tb columns without altering fixed-layout styles', () => {
    const css = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY);

    expect(css).toMatch(
      /body\[data-katha-horizontal-tb="true"\]\s*:is\([^)]*figure[^)]*figcaption[^)]*table[^)]*pre[^)]*\):not\(\[data-katha-non-horizontal="true"\]\)\s*\{\s*max-width:\s*100%;\s*box-sizing:\s*border-box;\s*\}/,
    );

    expect(css).toMatch(
      /body\[data-katha-horizontal-tb="true"\]\s*table:not\(\[data-katha-non-horizontal="true"\]\)\s*\{\s*max-width:\s*100%;\s*box-sizing:\s*border-box;\s*white-space:\s*normal !important;\s*overflow-wrap:\s*anywhere;\s*\}/,
    );

    expect(css).toMatch(
      /body\[data-katha-horizontal-tb="true"\]\s*table:not\(\[data-katha-non-horizontal="true"\]\)\s*:is\(th,\s*td,\s*caption\):not\(\[data-katha-non-horizontal="true"\]\)\s*\{\s*white-space:\s*normal !important;\s*overflow-wrap:\s*anywhere;\s*box-sizing:\s*border-box;\s*\}/,
    );

    expect(css).toMatch(
      /body\[data-katha-horizontal-tb="true"\]\s*pre:not\(\[data-katha-non-horizontal="true"\]\)\s*\{\s*white-space:\s*pre-wrap !important;\s*overflow-wrap:\s*anywhere;\s*\}/,
    );

    expect(css).toMatch(
      /body\[data-katha-horizontal-tb="true"\]\s*pre:not\(\[data-katha-non-horizontal="true"\]\)\s*:is\(code,\s*samp,\s*kbd\):not\(\[data-katha-non-horizontal="true"\]\)\s*\{\s*white-space:\s*pre-wrap !important;\s*overflow-wrap:\s*anywhere;\s*\}/,
    );

    expect(css).toMatch(
      /body\[data-katha-horizontal-tb="true"\]\s*math\[display="block"\]:not\(\[data-katha-non-horizontal="true"\]\)\s*\{\s*max-width:\s*100%;\s*box-sizing:\s*border-box;\s*overflow-x:\s*auto;\s*\}/,
    );

    expect(css).toMatch(
      /body\[data-katha-horizontal-tb="true"\]\s*math:not\(\[display="block"\]\):not\(\[data-katha-non-horizontal="true"\]\)\s*\{\s*max-width:\s*100%;\s*box-sizing:\s*border-box;\s*overflow-x:\s*auto;\s*\}/,
    );

    // Do not clip tall MathML fractions, radicals, or superscripts vertically
    expect(css).not.toMatch(/math[^{]*\{[^}]*overflow-y:\s*hidden/);

    // Keep table display semantics intact (no display: block override on tables)
    expect(css).not.toMatch(/table[^{]*\{[^}]*display:\s*block/);

    // Fixed-layout content styles remain untouched
    expect(FIXED_LAYOUT_CONTENT_STYLES).not.toContain('data-katha-horizontal-tb');
    expect(FIXED_LAYOUT_CONTENT_STYLES).not.toContain('pre-wrap');
    expect(FIXED_LAYOUT_CONTENT_STYLES).not.toContain('math[display="block"]');
    expect(FIXED_LAYOUT_CONTENT_STYLES).not.toContain('overflow-x: auto');
  });

  it('parameterizes buildFixedLayoutContentStyles for default, blue, green, and none across normal and forced-colors modes', () => {
    const defaultCss = buildFixedLayoutContentStyles();
    expect(defaultCss).toBe(FIXED_LAYOUT_CONTENT_STYLES);
    expect(buildFixedLayoutContentStyles('default')).toBe(FIXED_LAYOUT_CONTENT_STYLES);

    const defaultForcedIdx = defaultCss.indexOf('@media (forced-colors: active)');
    expect(defaultForcedIdx).toBeGreaterThan(-1);
    const defaultBase = defaultCss.slice(0, defaultForcedIdx);
    const defaultForced = defaultCss.slice(defaultForcedIdx);

    // Default preserves yellow TTS/word highlights, zero-specificity media-overlay fallback, and forced-colors highlight rules
    expect(defaultBase).toContain('background-color: #fef08a !important;');
    expect(defaultBase).toContain(':where(.-epub-media-overlay-active)');
    expect(defaultBase).toContain('background-color: #f59e0b !important;');
    expect(defaultForced).toContain('background-color: Highlight !important;');
    expect(defaultForced).toContain('color: HighlightText !important;');

    // Blue and green reuse light overrides with !important for TTS, media overlay, and word highlights, and keep forced-colors rules
    const colorCases = [
      { style: 'blue' as const, highlightBg: '#bfdbfe', highlightColor: '#0f172a', wordBg: '#60a5fa' },
      { style: 'green' as const, highlightBg: '#bbf7d0', highlightColor: '#052e16', wordBg: '#4ade80' },
    ];
    for (const { style, highlightBg, highlightColor, wordBg } of colorCases) {
      const css = buildFixedLayoutContentStyles(style);
      const forcedIdx = css.indexOf('@media (forced-colors: active)');
      expect(forcedIdx).toBeGreaterThan(-1);
      const base = css.slice(0, forcedIdx);
      const forced = css.slice(forcedIdx);

      expect(base).toContain(`background-color: ${highlightBg} !important;`);
      expect(base).toContain(`color: ${highlightColor} !important;`);
      expect(base).toContain(`background-color: ${wordBg} !important;`);
      expect(base).toContain('.-epub-media-overlay-active');
      expect(base).not.toContain(':where(.-epub-media-overlay-active)');
      expect(base).not.toContain('#fef08a');
      expect(forced).toContain('background-color: Highlight !important;');
      expect(forced).toContain('color: HighlightText !important;');

      // Does not leak reflowable typography rules
      expect(css).not.toContain('font-family');
      expect(css).not.toContain('line-height');
      expect(css).not.toContain('data-katha-horizontal-tb');
    }

    // None suppresses all read-aloud highlights in both base rules and forced-colors mode
    const noneCss = buildFixedLayoutContentStyles('none');
    const noneForcedIdx = noneCss.indexOf('@media (forced-colors: active)');
    expect(noneForcedIdx).toBeGreaterThan(-1);
    const noneBase = noneCss.slice(0, noneForcedIdx);
    const noneForced = noneCss.slice(noneForcedIdx);

    expect(noneBase).toContain('background-color: transparent !important;');
    expect(noneBase).toContain('outline: none !important;');
    expect(noneBase).toContain('text-decoration-line: none !important;');
    expect(noneBase).not.toContain('#fef08a');
    expect(noneBase).not.toContain('#f59e0b');
    expect(noneBase).not.toContain(':where(.-epub-media-overlay-active)');

    expect(noneForced).toContain('background-color: transparent !important;');
    expect(noneForced).toContain('outline: none !important;');
    expect(noneForced).toContain('text-decoration-line: none !important;');
    expect(noneForced).not.toContain('background-color: Highlight !important;');
    expect(noneForced).not.toContain('color: HighlightText !important;');
    expect(noneForced).not.toContain('forced-color-adjust: none;');
    // Character name forced-colors rules remain intact
    expect(noneForced).toContain('[data-katha-character-name="true"] {');
  });

  it('emits theme-matched scrollbar-color and color-scheme rules while leaving forced-colors to system defaults', () => {
    const expectedThemes = [
      { theme: 'light' as const, scheme: 'light', scrollbarColor: '#857c72 #f9f6f0' },
      { theme: 'sepia' as const, scheme: 'light', scrollbarColor: '#7e6b52 #f4ecd8' },
      { theme: 'dark' as const, scheme: 'dark', scrollbarColor: '#7f786e #1b1917' },
      { theme: 'high-contrast' as const, scheme: 'dark', scrollbarColor: '#ffffff #000000' },
    ];

    for (const { theme, scheme, scrollbarColor } of expectedThemes) {
      const css = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY, theme);
      const forcedIdx = css.indexOf('@media (forced-colors: active)');
      expect(forcedIdx).toBeGreaterThan(-1);
      const base = css.slice(0, forcedIdx);
      const forced = css.slice(forcedIdx);

      expect(base).toContain(`color-scheme: ${scheme};`);
      expect(base).toContain(`scrollbar-color: ${scrollbarColor};`);
      expect(css).not.toContain('scrollbar-width');
      expect(forced).toContain('color-scheme: light dark;');
      expect(forced).toContain('scrollbar-color: auto;');
    }

    const defaultCss = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY);
    const darkIdx = defaultCss.indexOf('@media (prefers-color-scheme: dark)');
    const contrastLightIdx = defaultCss.indexOf('@media (prefers-contrast: more) {');
    const contrastDarkIdx = defaultCss.indexOf('@media (prefers-contrast: more) and (prefers-color-scheme: dark) {');
    const forcedIdx = defaultCss.indexOf('@media (forced-colors: active)');

    expect(defaultCss.slice(0, darkIdx)).toContain('scrollbar-color: #857c72 #f9f6f0;');
    expect(defaultCss.slice(darkIdx, contrastLightIdx)).toContain('scrollbar-color: #7f786e #1b1917;');
    expect(defaultCss.slice(contrastLightIdx, contrastDarkIdx)).toContain('scrollbar-color: #000000 #ffffff;');
    expect(defaultCss.slice(contrastDarkIdx, forcedIdx)).toContain('scrollbar-color: #ffffff #000000;');
    expect(defaultCss.slice(forcedIdx)).toContain('scrollbar-color: auto;');
    expect(defaultCss.slice(forcedIdx)).toContain('color-scheme: light dark;');
  });

  it('emits prefers-contrast: more overrides for explicit light, sepia, and dark themes before forced-colors while keeping high-contrast unchanged', () => {
    const cases = [
      {
        theme: 'light' as const,
        fg: '#000000',
        bg: '#ffffff',
        scrollbar: '#000000 #ffffff',
        link: '#0000ee',
        visited: '#551a8b',
        characterUnderline: '#000000',
        characterHover: '#0000ee',
        highlightOutline: '#000000',
      },
      {
        theme: 'sepia' as const,
        fg: '#000000',
        bg: '#ffffff',
        scrollbar: '#000000 #ffffff',
        link: '#0000ee',
        visited: '#551a8b',
        characterUnderline: '#000000',
        characterHover: '#0000ee',
        highlightOutline: '#000000',
      },
      {
        theme: 'dark' as const,
        fg: '#ffffff',
        bg: '#000000',
        scrollbar: '#ffffff #000000',
        link: '#9cc2ff',
        visited: '#d0b3ff',
        characterUnderline: '#ffea00',
        characterHover: '#ffea00',
        highlightOutline: '#ffffff',
      },
    ];

    for (const c of cases) {
      const css = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY, c.theme);
      const contrastIdx = css.indexOf('@media (prefers-contrast: more) {');
      const forcedIdx = css.indexOf('@media (forced-colors: active)');
      expect(contrastIdx).toBeGreaterThan(-1);
      expect(forcedIdx).toBeGreaterThan(contrastIdx);

      const contrastSection = css.slice(contrastIdx, forcedIdx);
      expect(contrastSection).toContain(`scrollbar-color: ${c.scrollbar};`);
      expect(contrastSection).toContain(`color: ${c.fg} !important;`);
      expect(contrastSection).toContain(`background-color: ${c.bg} !important;`);
      expect(contrastSection).toContain(`color: ${c.link} !important;`);
      expect(contrastSection).toContain(`color: ${c.visited} !important;`);
      expect(contrastSection).toContain(`text-decoration-color: ${c.characterUnderline} !important;`);
      expect(contrastSection).toContain(`color: ${c.characterHover} !important;`);
      expect(contrastSection).toContain(`background-color: #ffea00 !important;`);
      expect(contrastSection).toContain(`outline: 2px solid ${c.highlightOutline} !important;`);

      // Suppresses highlights in explicit prefers-contrast: more when readAloudHighlightStyle is none
      const noneCss = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY, c.theme, 'none');
      const noneContrastIdx = noneCss.indexOf('@media (prefers-contrast: more) {');
      const noneForcedIdx = noneCss.indexOf('@media (forced-colors: active)');
      const noneContrastSection = noneCss.slice(noneContrastIdx, noneForcedIdx);
      expect(noneContrastSection).not.toContain('background-color: #ffea00 !important;');
      expect(noneContrastSection).toContain('background-color: transparent !important;');
    }

    const hcCss = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY, 'high-contrast');
    expect(hcCss).not.toContain('@media (prefers-contrast: more)');
  });

  it('emits prefers-contrast: more focus, link, character-name, and highlight rules in buildFixedLayoutContentStyles before forced-colors', () => {
    const css = buildFixedLayoutContentStyles('default');
    const contrastIdx = css.indexOf('@media (prefers-contrast: more) {');
    const forcedIdx = css.indexOf('@media (forced-colors: active)');
    expect(contrastIdx).toBeGreaterThan(-1);
    expect(forcedIdx).toBeGreaterThan(contrastIdx);

    const contrastSection = css.slice(contrastIdx, forcedIdx);
    const forcedSection = css.slice(forcedIdx);

    expect(contrastSection).toContain('color: #000000;');
    expect(contrastSection).toContain('background-color: #ffffff;');
    expect(contrastSection).toContain(':where(a:any-link) {\n    color: #0000ee;');
    expect(contrastSection).toContain(':where(a:visited) {\n    color: #551a8b;');
    expect(contrastSection).not.toMatch(/^\s*a:any-link\s*\{/m);
    expect(contrastSection).not.toMatch(/^\s*a:visited\s*\{/m);
    expect(contrastSection).toContain('outline: 2px solid #000000;');
    expect(contrastSection).toContain('box-shadow: 0 0 0 2px #ffffff;');
    expect(contrastSection).toContain('background-color: #ffea00 !important;');

    // forced-colors takes precedence over prefers-contrast: more
    expect(forcedSection).toContain('color: LinkText;');
    expect(forcedSection).toContain('color: VisitedText;');
    expect(forcedSection).toContain('outline: 2px solid Highlight;');
    expect(forcedSection).toContain('box-shadow: none;');

    // none suppresses highlights in fixed-layout prefers-contrast: more
    const noneCss = buildFixedLayoutContentStyles('none');
    const noneContrastSection = noneCss.slice(
      noneCss.indexOf('@media (prefers-contrast: more) {'),
      noneCss.indexOf('@media (forced-colors: active)'),
    );
    expect(noneContrastSection).not.toContain('#ffea00');
    expect(noneContrastSection).toContain('background-color: transparent !important;');
  });

  it('injects synchronous @layer adoptedStyleSheets and updates them via replaceSync without blob URLs', () => {
    const createSpy = vi.spyOn(URL, 'createObjectURL');

    class FakeCSSStyleSheet {
      text = '';
      replaceSync(cssText: string) {
        this.text = cssText;
      }
    }

    const createAdoptableDoc = () => {
      const { doc, headChildren } = createFakeDocWithHead();
      const adoptableDoc = Object.assign(doc, {
        adoptedStyleSheets: [] as FakeCSSStyleSheet[],
        defaultView: {
          CSSStyleSheet: FakeCSSStyleSheet,
        },
      }) as unknown as Document & { adoptedStyleSheets: FakeCSSStyleSheet[] };
      return { doc: adoptableDoc, headChildren };
    };

    try {
      const initialCss = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY);
      const manager = createReaderStylesManager(initialCss);
      const { doc: doc1, headChildren: head1 } = createAdoptableDoc();
      const { doc: doc2, headChildren: head2 } = createAdoptableDoc();

      manager.injectIntoDocument(doc1);
      // Calling injectIntoDocument again on the same document is idempotent
      manager.injectIntoDocument(doc1);

      expect(head1).toHaveLength(0);
      expect(doc1.adoptedStyleSheets).toHaveLength(1);
      expect(doc1.adoptedStyleSheets[0]!.text).toContain('@layer katha-reader {');
      expect(doc1.adoptedStyleSheets[0]!.text).toContain(initialCss);
      expect(createSpy).not.toHaveBeenCalled();

      const updatedCss = buildReaderContentStyles({ ...DEFAULT_READING_TYPOGRAPHY, fontSize: 130 }, 'dark');
      manager.updateStyles(updatedCss, [doc1, doc2]);

      expect(head1).toHaveLength(0);
      expect(head2).toHaveLength(0);
      expect(doc1.adoptedStyleSheets).toHaveLength(1);
      expect(doc2.adoptedStyleSheets).toHaveLength(1);
      expect(doc1.adoptedStyleSheets[0]!.text).toContain('font-size: 130% !important;');
      expect(doc2.adoptedStyleSheets[0]!.text).toContain('background-color: #1b1917 !important;');
      expect(createSpy).not.toHaveBeenCalled();
    } finally {
      createSpy.mockRestore();
    }
  });

  it('batches all getComputedStyle reads before any attribute writes in markJustifiedElements', () => {
    const events: string[] = [];

    const makeEl = (label: string, writingMode: string, textAlign: string) => {
      const attrs = new Map<string, string>();
      return {
        label,
        writingMode,
        textAlign,
        attrs,
        setAttribute(name: string, value: string) {
          events.push(`write:${label}:set:${name}`);
          attrs.set(name, value);
        },
        removeAttribute(name: string) {
          events.push(`write:${label}:remove:${name}`);
          attrs.delete(name);
        },
        getAttribute(name: string) {
          return attrs.get(name) ?? null;
        },
      };
    };

    const htmlEl = makeEl('html', 'horizontal-tb', 'start');
    const bodyEl = makeEl('body', 'horizontal-tb', 'start');
    const p1 = makeEl('p1', 'horizontal-tb', 'justify');
    const p2 = makeEl('p2', 'vertical-rl', 'justify');

    const fakeDoc = {
      documentElement: htmlEl,
      body: bodyEl,
      querySelectorAll: () => [p1, p2],
      defaultView: {
        getComputedStyle(el: ReturnType<typeof makeEl>) {
          events.push(`read:${el.label}`);
          return { writingMode: el.writingMode, textAlign: el.textAlign };
        },
      },
    } as unknown as Document;

    markJustifiedElements(fakeDoc);

    const firstWriteIndex = events.findIndex((e) => e.startsWith('write:'));
    const lastReadIndex = events.reduce((acc, e, idx) => (e.startsWith('read:') ? idx : acc), -1);
    expect(lastReadIndex).toBeGreaterThan(-1);
    expect(firstWriteIndex).toBeGreaterThan(lastReadIndex);
    expect(bodyEl.getAttribute('data-katha-horizontal-tb')).toBe('true');
    expect(p1.getAttribute('data-katha-was-justified')).toBe('true');
    expect(p2.getAttribute('data-katha-non-horizontal')).toBe('true');
    expect(p2.getAttribute('data-katha-was-justified')).toBeNull();
  });
});
