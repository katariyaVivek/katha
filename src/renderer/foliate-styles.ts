import {
  DEFAULT_READING_TYPOGRAPHY,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  type ReadingFontFamily,
  type ReadingLineHeight,
  type ReadingMargins,
  type ReadingTheme,
  type ReadingTypography,
} from './contract';

interface ReaderThemePalette {
  readonly colorScheme: 'light' | 'dark';
  readonly background: string;
  readonly color: string;
  readonly link: string;
  readonly visited: string;
}

const READER_THEME_PALETTES: Readonly<Record<ReadingTheme, ReaderThemePalette>> = {
  light: {
    colorScheme: 'light',
    background: '#fbf7f0',
    color: '#1f1b16',
    link: '#0b4f8c',
    visited: '#5b2c6f',
  },
  sepia: {
    colorScheme: 'light',
    background: '#f4ecd8',
    color: '#2c2115',
    link: '#0b4f8c',
    visited: '#5b2c6f',
  },
  dark: {
    colorScheme: 'dark',
    background: '#17140f',
    color: '#ece6dc',
    link: '#9cc2ff',
    visited: '#d0b3ff',
  },
  'high-contrast': {
    colorScheme: 'dark',
    background: '#000000',
    color: '#ffffff',
    link: '#9cc2ff',
    visited: '#d0b3ff',
  },
};

const THEME_CONTENT_ELEMENTS = [
  'p',
  'div',
  'span',
  'li',
  'ul',
  'ol',
  'dl',
  'dd',
  'dt',
  'blockquote',
  'pre',
  'code',
  'kbd',
  'samp',
  'var',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
  'figure',
  'figcaption',
  'aside',
  'section',
  'article',
  'header',
  'footer',
  'nav',
  'main',
  'address',
  'details',
  'summary',
  'mark',
  'small',
  'sub',
  'sup',
  'em',
  'strong',
  'b',
  'i',
  'u',
  's',
  'abbr',
  'cite',
  'q',
  'dfn',
  'time',
  'label',
] as const;

const THEME_CONTENT_SELECTOR = THEME_CONTENT_ELEMENTS.join(', ');

export function normalizeTheme(theme?: unknown): ReadingTheme | undefined {
  return theme === 'light' || theme === 'sepia' || theme === 'dark' || theme === 'high-contrast'
    ? theme
    : undefined;
}

const FONT_FAMILY_STACKS: Readonly<Record<ReadingFontFamily, string>> = {
  publisher: "Georgia, 'Iowan Old Style', serif",
  serif: "Georgia, 'Iowan Old Style', 'Times New Roman', serif",
  'sans-serif': "system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
  monospace: "ui-monospace, 'SFMono-Regular', Menlo, Consolas, 'Liberation Mono', monospace",
};

const LINE_HEIGHT_VALUES: Readonly<Record<ReadingLineHeight, string>> = {
  compact: '1.4',
  normal: '1.65',
  relaxed: '1.85',
  wide: '2.1',
};

const SCROLLED_BODY_PADDING: Readonly<Record<ReadingMargins, string>> = {
  narrow: '0.75rem 0.5rem 2rem',
  normal: '0.75rem 1rem 2rem',
  wide: '0.75rem clamp(1.5rem, 8vw, 3.5rem) 2rem',
};

export interface PaginatorMarginAttributes {
  readonly margin: string;
  readonly maxInlineSize: string;
}

const PAGINATOR_MARGIN_PRESETS: Readonly<Record<ReadingMargins, PaginatorMarginAttributes>> = {
  narrow: { margin: '24px', maxInlineSize: '840px' },
  normal: { margin: '48px', maxInlineSize: '720px' },
  wide: { margin: '72px', maxInlineSize: '560px' },
};

export function getPaginatorMarginAttributes(margins: ReadingMargins): PaginatorMarginAttributes {
  return PAGINATOR_MARGIN_PRESETS[margins] ?? PAGINATOR_MARGIN_PRESETS.normal;
}

export function normalizeTypography(
  update?: Partial<ReadingTypography>,
  base: ReadingTypography = DEFAULT_READING_TYPOGRAPHY,
): ReadingTypography {
  const fontFamily: ReadingFontFamily =
    update?.fontFamily === 'publisher' ||
    update?.fontFamily === 'serif' ||
    update?.fontFamily === 'sans-serif' ||
    update?.fontFamily === 'monospace'
      ? update.fontFamily
      : base.fontFamily;

  const fontSize: number =
    typeof update?.fontSize === 'number' &&
    Number.isInteger(update.fontSize) &&
    update.fontSize >= FONT_SIZE_MIN &&
    update.fontSize <= FONT_SIZE_MAX
      ? update.fontSize
      : base.fontSize;

  const lineHeight: ReadingLineHeight =
    update?.lineHeight === 'compact' ||
    update?.lineHeight === 'normal' ||
    update?.lineHeight === 'relaxed' ||
    update?.lineHeight === 'wide'
      ? update.lineHeight
      : base.lineHeight;

  const margins: ReadingMargins =
    update?.margins === 'narrow' || update?.margins === 'normal' || update?.margins === 'wide'
      ? update.margins
      : base.margins;

  return {
    fontFamily,
    fontSize,
    lineHeight,
    margins,
  };
}

export function buildReaderContentStyles(
  typography: ReadingTypography = DEFAULT_READING_TYPOGRAPHY,
  theme?: ReadingTheme,
): string {
  const normalized = normalizeTypography(typography);
  const normalizedTheme = normalizeTheme(theme);
  const fontStack = FONT_FAMILY_STACKS[normalized.fontFamily];
  const lineHeightValue = LINE_HEIGHT_VALUES[normalized.lineHeight];
  const bodyPadding = SCROLLED_BODY_PADDING[normalized.margins];

  const htmlFontSizeRule =
    normalized.fontSize !== DEFAULT_READING_TYPOGRAPHY.fontSize
      ? `\nhtml {\n  font-size: ${normalized.fontSize}% !important;\n}`
      : '';

  const fontOverrideRule =
    normalized.fontFamily !== 'publisher'
      ? `\nbody, p, div, span, li, blockquote, dd, dt, h1, h2, h3, h4, h5, h6 {\n  font-family: ${fontStack} !important;\n}`
      : '';

  const lineHeightOverrideRule =
    normalized.lineHeight !== 'normal'
      ? `\nbody, p, div, li, blockquote, dd, dt {\n  line-height: ${lineHeightValue} !important;\n}`
      : '';

  const palette = normalizedTheme ? READER_THEME_PALETTES[normalizedTheme] : null;
  const colorSchemeValue = palette ? palette.colorScheme : 'light dark';

  const themeRules = palette
    ? `html, body {
  color: ${palette.color} !important;
  background-color: ${palette.background} !important;
}
${THEME_CONTENT_SELECTOR} {
  color: ${palette.color} !important;
  background-color: transparent !important;
}
a:any-link,
a:any-link :is(${THEME_CONTENT_SELECTOR}) {
  color: ${palette.link} !important;
  background-color: transparent !important;
}
a:visited,
a:visited :is(${THEME_CONTENT_SELECTOR}) {
  color: ${palette.visited} !important;
}`
    : `@media (prefers-color-scheme: dark) {
  body {
    color: #ece6dc;
  }
  a:any-link {
    color: #9cc2ff;
  }
  a:visited {
    color: #d0b3ff;
  }
}
@media (prefers-contrast: more) {
  body {
    color: #000000;
    background: #ffffff;
  }
  a:any-link {
    color: #0000ee;
  }
  a:visited {
    color: #551a8b;
  }
}
@media (prefers-contrast: more) and (prefers-color-scheme: dark) {
  body {
    color: #ffffff;
    background: #000000;
  }
  a:any-link {
    color: #9cc2ff;
  }
  a:visited {
    color: #d0b3ff;
  }
}`;

  const forcedColorsRules = palette
    ? `@media (forced-colors: active) {
  html, body {
    color-scheme: light dark;
    color: CanvasText !important;
    background-color: Canvas !important;
  }
  ${THEME_CONTENT_SELECTOR} {
    color: CanvasText !important;
    background-color: transparent !important;
  }
  a:any-link,
  a:any-link :is(${THEME_CONTENT_SELECTOR}) {
    color: LinkText !important;
    background-color: transparent !important;
  }
  a:visited,
  a:visited :is(${THEME_CONTENT_SELECTOR}) {
    color: VisitedText !important;
  }
  :focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}`
    : `@media (forced-colors: active) {
  body {
    color: CanvasText;
    background: Canvas;
  }
  a:any-link {
    color: LinkText;
  }
  a:visited {
    color: VisitedText;
  }
  :focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}`;

  return `
:root {
  color-scheme: ${colorSchemeValue};
}
html, body {
  margin: 0;
  padding: 0;
}${htmlFontSizeRule}
body {
  font-family: ${fontStack};
  line-height: ${lineHeightValue};
  color: #1f1b16;
  background: transparent;
  padding: ${bodyPadding};
  overflow-wrap: anywhere;
}${fontOverrideRule}${lineHeightOverrideRule}
img, svg, video {
  max-width: 100%;
  height: auto;
}
:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}
${themeRules}
${forcedColorsRules}
@media (prefers-reduced-motion: reduce) {
  html {
    scroll-behavior: auto;
  }
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
`;
}

export const READER_CONTENT_STYLES = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY);

export const FIXED_LAYOUT_CONTENT_STYLES = `
:where(html) {
  color-scheme: light;
  background-color: #ffffff;
  color: #1f1b16;
}
:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}
@media (forced-colors: active) {
  :where(html) {
    color-scheme: light dark;
    background-color: Canvas;
    color: CanvasText;
  }
  body {
    color: CanvasText;
    background: Canvas;
  }
  a:any-link {
    color: LinkText;
  }
  a:visited {
    color: VisitedText;
  }
  :focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
@media (prefers-reduced-motion: reduce) {
  html {
    scroll-behavior: auto;
  }
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
`;

export interface ReaderStylesManager {
  createBlobUrl(): void;
  injectIntoDocument(doc: Document): void;
  updateStyles(nextCss: string, docs?: readonly Document[]): void;
  revoke(): void;
}

export function createReaderStylesManager(css: string = READER_CONTENT_STYLES): ReaderStylesManager {
  let currentCss = css;
  let readerStylesBlobUrl: string | null = null;

  const revokeUrl = (url: string | null): void => {
    if (!url) {
      return;
    }
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore already-revoked blob URL
    }
  };

  const createBlobUrl = (): void => {
    const previousUrl = readerStylesBlobUrl;
    readerStylesBlobUrl = URL.createObjectURL(new Blob([currentCss], { type: 'text/css' }));
    revokeUrl(previousUrl);
  };

  const injectIntoDocument = (doc: Document): void => {
    if (!readerStylesBlobUrl || !doc.head || typeof doc.createElementNS !== 'function') {
      return;
    }
    if (typeof doc.head.querySelector === 'function' && doc.head.querySelector('link[data-katha-reader-styles]')) {
      return;
    }
    const link = doc.createElementNS('http://www.w3.org/1999/xhtml', 'link');
    link.setAttribute('rel', 'stylesheet');
    link.setAttribute('href', readerStylesBlobUrl);
    link.setAttribute('data-katha-reader-styles', 'true');

    // Insert after any leading CSP <meta> tag so author stylesheets can override base defaults
    const firstChild = doc.head.firstChild;
    const isLeadingCspMeta =
      firstChild !== null &&
      firstChild.nodeType === 1 &&
      (firstChild as Element).localName?.toLowerCase() === 'meta' &&
      ((firstChild as Element).getAttribute('http-equiv') ?? '').trim().toLowerCase() === 'content-security-policy';

    if (isLeadingCspMeta) {
      doc.head.insertBefore(link, firstChild.nextSibling);
    } else {
      doc.head.insertBefore(link, firstChild);
    }
  };

  const updateStyles = (nextCss: string, docs: readonly Document[] = []): void => {
    currentCss = nextCss;
    const previousUrl = readerStylesBlobUrl;
    const nextUrl = URL.createObjectURL(new Blob([currentCss], { type: 'text/css' }));
    readerStylesBlobUrl = nextUrl;

    for (const doc of docs) {
      if (!doc || !doc.head) {
        continue;
      }
      const existing =
        typeof doc.head.querySelector === 'function'
          ? doc.head.querySelector('link[data-katha-reader-styles]')
          : null;
      if (existing) {
        existing.setAttribute('href', nextUrl);
      } else {
        injectIntoDocument(doc);
      }
    }

    revokeUrl(previousUrl);
  };

  const revoke = (): void => {
    const url = readerStylesBlobUrl;
    readerStylesBlobUrl = null;
    revokeUrl(url);
  };

  return {
    createBlobUrl,
    injectIntoDocument,
    updateStyles,
    revoke,
  };
}
