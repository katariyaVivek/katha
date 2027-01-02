import {
  DEFAULT_READING_TYPOGRAPHY,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  type ReadAloudHighlightStyle,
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
  readonly scrollbarThumb: string;
  readonly link: string;
  readonly visited: string;
  readonly highlightBg: string;
  readonly highlightColor: string;
  readonly highlightOutline: string;
  readonly highlightUnderline: string;
  readonly wordHighlightBg: string;
  readonly wordHighlightColor: string;
  readonly wordHighlightOutline: string;
  readonly characterNameUnderline: string;
  readonly characterNameHoverColor: string;
  readonly characterNameFocusOutline: string;
}

const CHARACTER_NAME_BUTTON_SELECTOR = '[data-katha-character-name="true"]';

const READ_ALOUD_TTS_HIGHLIGHT_SELECTOR =
  'span[data-katha-read-aloud="true"], a:any-link span[data-katha-read-aloud="true"], a:visited span[data-katha-read-aloud="true"]';

const MEDIA_OVERLAY_ACTIVE_SELECTOR = '.-epub-media-overlay-active';

const READ_ALOUD_HIGHLIGHT_SELECTOR = `${READ_ALOUD_TTS_HIGHLIGHT_SELECTOR}, a:any-link${MEDIA_OVERLAY_ACTIVE_SELECTOR}, a:visited${MEDIA_OVERLAY_ACTIVE_SELECTOR}, a:any-link ${MEDIA_OVERLAY_ACTIVE_SELECTOR}, a:visited ${MEDIA_OVERLAY_ACTIVE_SELECTOR}, ${MEDIA_OVERLAY_ACTIVE_SELECTOR}`;

const READ_ALOUD_WORD_HIGHLIGHT_SELECTOR =
  'span[data-katha-read-aloud-word="true"], a:any-link span[data-katha-read-aloud-word="true"], a:visited span[data-katha-read-aloud-word="true"]';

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

function buildReadAloudHighlightDescendantSelector(
  selector: string = READ_ALOUD_HIGHLIGHT_SELECTOR,
): string {
  return `:is(${selector}) :is(${THEME_CONTENT_SELECTOR}, a, a:any-link, a:visited):not([data-katha-read-aloud-word="true"])`;
}

const READ_ALOUD_HIGHLIGHT_DESCENDANT_SELECTOR = buildReadAloudHighlightDescendantSelector();

function indentCssBlock(css: string, indent: string): string {
  return css
    .split('\n')
    .map((line) => `${indent}${line}`)
    .join('\n');
}

const READER_THEME_PALETTES: Readonly<Record<ReadingTheme, ReaderThemePalette>> = {
  light: {
    colorScheme: 'light',
    background: '#f9f6f0',
    color: '#2c2824',
    scrollbarThumb: '#857c72',
    link: '#0b4f8c',
    visited: '#5b2c6f',
    highlightBg: '#fef08a',
    highlightColor: '#111827',
    highlightOutline: '#92400e',
    highlightUnderline: '#92400e',
    wordHighlightBg: '#f59e0b',
    wordHighlightColor: '#000000',
    wordHighlightOutline: '#78350f',
    characterNameUnderline: 'rgba(140, 75, 0, 0.65)',
    characterNameHoverColor: '#8c4b00',
    characterNameFocusOutline: '#8c4b00',
  },
  sepia: {
    colorScheme: 'light',
    background: '#f4ecd8',
    color: '#2c2115',
    scrollbarThumb: '#7e6b52',
    link: '#0b4f8c',
    visited: '#5b2c6f',
    highlightBg: '#fde68a',
    highlightColor: '#1c140a',
    highlightOutline: '#78350f',
    highlightUnderline: '#78350f',
    wordHighlightBg: '#f59e0b',
    wordHighlightColor: '#000000',
    wordHighlightOutline: '#451a03',
    characterNameUnderline: 'rgba(120, 53, 15, 0.65)',
    characterNameHoverColor: '#78350f',
    characterNameFocusOutline: '#78350f',
  },
  dark: {
    colorScheme: 'dark',
    background: '#1b1917',
    color: '#e6e0d6',
    scrollbarThumb: '#7f786e',
    link: '#9cc2ff',
    visited: '#d0b3ff',
    highlightBg: '#4a3700',
    highlightColor: '#ffffff',
    highlightOutline: '#fbbf24',
    highlightUnderline: '#fbbf24',
    wordHighlightBg: '#fbbf24',
    wordHighlightColor: '#000000',
    wordHighlightOutline: '#ffffff',
    characterNameUnderline: 'rgba(251, 191, 36, 0.72)',
    characterNameHoverColor: '#fbbf24',
    characterNameFocusOutline: '#fbbf24',
  },
  'high-contrast': {
    colorScheme: 'dark',
    background: '#000000',
    color: '#ffffff',
    scrollbarThumb: '#ffffff',
    link: '#9cc2ff',
    visited: '#d0b3ff',
    highlightBg: '#ffea00',
    highlightColor: '#000000',
    highlightOutline: '#ffffff',
    highlightUnderline: '#000000',
    wordHighlightBg: '#ffffff',
    wordHighlightColor: '#000000',
    wordHighlightOutline: '#000000',
    characterNameUnderline: '#ffea00',
    characterNameHoverColor: '#ffea00',
    characterNameFocusOutline: '#ffea00',
  },
};

function buildCharacterNameButtonBaseRule(): string {
  return `${CHARACTER_NAME_BUTTON_SELECTOR} {
  all: unset;
  display: inline;
  color: inherit;
  cursor: pointer;
  user-select: text;
  -webkit-user-select: text;
  border-radius: 2px;
  text-decoration-line: underline;
  text-decoration-style: dotted;
  text-decoration-thickness: 1px;
  text-underline-offset: 0.18em;
  text-decoration-skip-ink: auto;
  transition: color 150ms ease, text-decoration-color 150ms ease;
}`;
}

function buildCharacterNameButtonThemeRules(
  underlineColor: string,
  hoverColor: string,
  focusOutlineColor: string,
  important = false,
): string {
  const imp = important ? ' !important' : '';
  return `${CHARACTER_NAME_BUTTON_SELECTOR} {
  color: inherit${imp};
  background-color: transparent${imp};
  text-decoration-color: ${underlineColor}${imp};
}
${CHARACTER_NAME_BUTTON_SELECTOR}:hover {
  color: ${hoverColor}${imp};
  text-decoration-color: ${hoverColor}${imp};
}
${CHARACTER_NAME_BUTTON_SELECTOR}:focus-visible {
  color: inherit${imp};
  text-decoration-color: ${focusOutlineColor}${imp};
  outline: 2px solid ${focusOutlineColor}${imp};
  outline-offset: 2px;
}`;
}

const FORCED_COLORS_CHARACTER_NAME_RULE = `  ${CHARACTER_NAME_BUTTON_SELECTOR} {
    color: CanvasText !important;
    background-color: transparent !important;
    text-decoration-color: LinkText !important;
  }
  ${CHARACTER_NAME_BUTTON_SELECTOR}:hover {
    color: LinkText !important;
    text-decoration-color: LinkText !important;
  }
  ${CHARACTER_NAME_BUTTON_SELECTOR}:focus-visible {
    outline: 2px solid Highlight !important;
    outline-offset: 2px;
  }`;

function buildCharacterNameHighlightFocusSelector(
  highlightSelector: string = READ_ALOUD_HIGHLIGHT_SELECTOR,
): string {
  return `:is(${highlightSelector}) ${CHARACTER_NAME_BUTTON_SELECTOR}:focus-visible, ${CHARACTER_NAME_BUTTON_SELECTOR}:has(${highlightSelector}):focus-visible`;
}

function buildCharacterNameHighlightFocusRule(
  outlineColor: string,
  haloColor?: string,
  highlightSelector: string = READ_ALOUD_HIGHLIGHT_SELECTOR,
): string {
  const haloRule = haloColor ? `\n  box-shadow: 0 0 0 2px ${haloColor} !important;` : '';
  return `${buildCharacterNameHighlightFocusSelector(highlightSelector)} {
  outline: 2px solid ${outlineColor} !important;
  outline-offset: 2px;
  text-decoration-color: ${outlineColor} !important;${haloRule}
}`;
}

function buildReadAloudWordHighlightRule(
  bg: string,
  color: string,
  outlineColor: string,
): string {
  return `${READ_ALOUD_WORD_HIGHLIGHT_SELECTOR} {
  background-color: ${bg} !important;
  color: ${color} !important;
  outline: 2px solid ${outlineColor} !important;
  outline-offset: 0px;
  border-radius: 2px;
  text-decoration-line: underline !important;
  text-decoration-style: double !important;
  text-decoration-thickness: 2px !important;
  text-decoration-color: ${color} !important;
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
}`;
}

function buildReadAloudHighlightRule(
  bg: string,
  color: string,
  outlineColor: string,
  underlineColor: string,
  extra = '',
  selector = READ_ALOUD_HIGHLIGHT_SELECTOR,
): string {
  return `${selector} {${extra}
  background-color: ${bg} !important;
  color: ${color} !important;
  outline: 2px solid ${outlineColor} !important;
  outline-offset: 1px;
  border-radius: 2px;
  text-decoration-line: underline !important;
  text-decoration-style: solid !important;
  text-decoration-thickness: 2px !important;
  text-decoration-color: ${underlineColor} !important;
  text-underline-offset: 0.15em;
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
}
${buildReadAloudHighlightDescendantSelector(selector)} {
  color: ${color} !important;
  text-decoration-color: ${color} !important;
}`;
}

function buildDefaultMediaOverlayHighlightRule(
  bg: string,
  color: string,
  outlineColor: string,
  underlineColor: string,
): string {
  return `:where(${MEDIA_OVERLAY_ACTIVE_SELECTOR}) {
  background-color: ${bg};
  color: ${color};
  outline: 2px solid ${outlineColor};
  outline-offset: 1px;
  border-radius: 2px;
  text-decoration-line: underline;
  text-decoration-style: solid;
  text-decoration-thickness: 2px;
  text-decoration-color: ${underlineColor};
  text-underline-offset: 0.15em;
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
}
:where(${buildReadAloudHighlightDescendantSelector(MEDIA_OVERLAY_ACTIVE_SELECTOR)}) {
  color: ${color};
  text-decoration-color: ${color};
}`;
}

const FORCED_COLORS_READ_ALOUD_RULE = `  ${READ_ALOUD_HIGHLIGHT_SELECTOR} {
    forced-color-adjust: none;
    background-color: Highlight !important;
    color: HighlightText !important;
    outline: 2px solid Highlight !important;
    outline-offset: 1px;
    border-radius: 2px;
    text-decoration-line: underline !important;
    text-decoration-style: solid !important;
    text-decoration-thickness: 2px !important;
    text-decoration-color: HighlightText !important;
    text-underline-offset: 0.15em;
  }
  ${READ_ALOUD_HIGHLIGHT_DESCENDANT_SELECTOR} {
    forced-color-adjust: none;
    color: HighlightText !important;
    text-decoration-color: HighlightText !important;
  }
  ${READ_ALOUD_WORD_HIGHLIGHT_SELECTOR} {
    forced-color-adjust: none;
    background-color: Canvas !important;
    color: CanvasText !important;
    outline: 2px solid Highlight !important;
    outline-offset: 0px;
    border-radius: 2px;
    text-decoration-line: underline !important;
    text-decoration-style: double !important;
    text-decoration-thickness: 2px !important;
    text-decoration-color: CanvasText !important;
  }
  ${buildCharacterNameHighlightFocusSelector()} {
    forced-color-adjust: none;
    outline: 2px solid HighlightText !important;
    outline-offset: 2px;
    text-decoration-color: HighlightText !important;
  }
  ${buildCharacterNameHighlightFocusSelector(READ_ALOUD_WORD_HIGHLIGHT_SELECTOR)} {
    forced-color-adjust: none;
    outline: 2px solid Highlight !important;
    outline-offset: 2px;
    text-decoration-color: CanvasText !important;
  }`;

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

const NARROW_PAGINATOR_MARGIN_PRESETS: Readonly<Record<ReadingMargins, PaginatorMarginAttributes>> = {
  narrow: { margin: '8px', maxInlineSize: '840px' },
  normal: { margin: '12px', maxInlineSize: '720px' },
  wide: { margin: '24px', maxInlineSize: '560px' },
};

const NARROW_SCROLLED_BODY_PADDING: Readonly<Record<ReadingMargins, string>> = {
  narrow: '0.75rem 0.75rem 1.75rem',
  normal: '1rem 1.25rem 2rem',
  wide: '1rem 1.75rem 2rem',
};

export function isNarrowReaderViewport(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia('(max-width: 699.98px)').matches;
  }
  return typeof window.innerWidth === 'number' && window.innerWidth > 0 && window.innerWidth < 700;
}

export function getPaginatorMarginAttributes(
  margins: ReadingMargins,
  narrow: boolean = isNarrowReaderViewport(),
): PaginatorMarginAttributes {
  const presets = narrow ? NARROW_PAGINATOR_MARGIN_PRESETS : PAGINATOR_MARGIN_PRESETS;
  return presets[margins] ?? presets.normal;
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

  const keepJustified: boolean =
    typeof update?.keepJustified === 'boolean' ? update.keepJustified : (base.keepJustified ?? false);

  return {
    fontFamily,
    fontSize,
    lineHeight,
    margins,
    ...(keepJustified ? { keepJustified: true } : {}),
  };
}

interface HighlightPaletteOverride {
  readonly highlightBg: string;
  readonly highlightColor: string;
  readonly highlightOutline: string;
  readonly highlightUnderline: string;
  readonly wordHighlightBg: string;
  readonly wordHighlightColor: string;
  readonly wordHighlightOutline: string;
}

const HIGHLIGHT_STYLE_OVERRIDES: Readonly<
  Record<Exclude<ReadAloudHighlightStyle, 'default' | 'none'>, { readonly light: HighlightPaletteOverride; readonly dark: HighlightPaletteOverride }>
> = {
  blue: {
    light: {
      highlightBg: '#bfdbfe',
      highlightColor: '#0f172a',
      highlightOutline: '#1d4ed8',
      highlightUnderline: '#1d4ed8',
      wordHighlightBg: '#60a5fa',
      wordHighlightColor: '#000000',
      wordHighlightOutline: '#1e3a8a',
    },
    dark: {
      highlightBg: '#1e3a8a',
      highlightColor: '#ffffff',
      highlightOutline: '#93c5fd',
      highlightUnderline: '#93c5fd',
      wordHighlightBg: '#60a5fa',
      wordHighlightColor: '#000000',
      wordHighlightOutline: '#ffffff',
    },
  },
  green: {
    light: {
      highlightBg: '#bbf7d0',
      highlightColor: '#052e16',
      highlightOutline: '#15803d',
      highlightUnderline: '#15803d',
      wordHighlightBg: '#4ade80',
      wordHighlightColor: '#000000',
      wordHighlightOutline: '#14532d',
    },
    dark: {
      highlightBg: '#14532d',
      highlightColor: '#ffffff',
      highlightOutline: '#86efac',
      highlightUnderline: '#86efac',
      wordHighlightBg: '#4ade80',
      wordHighlightColor: '#000000',
      wordHighlightOutline: '#ffffff',
    },
  },
};

const PREFERS_CONTRAST_LIGHT_HIGHLIGHT: HighlightPaletteOverride = {
  highlightBg: '#ffea00',
  highlightColor: '#000000',
  highlightOutline: '#000000',
  highlightUnderline: '#000000',
  wordHighlightBg: '#ffffff',
  wordHighlightColor: '#000000',
  wordHighlightOutline: '#000000',
};

const PREFERS_CONTRAST_DARK_HIGHLIGHT: HighlightPaletteOverride = {
  highlightBg: '#ffea00',
  highlightColor: '#000000',
  highlightOutline: '#ffffff',
  highlightUnderline: '#000000',
  wordHighlightBg: '#ffffff',
  wordHighlightColor: '#000000',
  wordHighlightOutline: '#000000',
};

function buildDisabledReadAloudHighlightRules(): string {
  return `${READ_ALOUD_HIGHLIGHT_SELECTOR},
${READ_ALOUD_WORD_HIGHLIGHT_SELECTOR} {
  background-color: transparent !important;
  outline: none !important;
  text-decoration-line: none !important;
}`;
}

export function buildReaderContentStyles(
  typography: ReadingTypography = DEFAULT_READING_TYPOGRAPHY,
  theme?: ReadingTheme,
  readAloudHighlightStyle: ReadAloudHighlightStyle = 'default',
): string {
  const normalized = normalizeTypography(typography);
  const normalizedTheme = normalizeTheme(theme);
  const fontStack = FONT_FAMILY_STACKS[normalized.fontFamily];
  const lineHeightValue = LINE_HEIGHT_VALUES[normalized.lineHeight];
  const bodyPadding = SCROLLED_BODY_PADDING[normalized.margins];
  const narrowBodyPadding = NARROW_SCROLLED_BODY_PADDING[normalized.margins];

  const narrowTypographyRules = normalized.keepJustified
    ? `@media (max-width: 699.98px) {
  body[data-katha-horizontal-tb="true"] {
    padding: ${narrowBodyPadding};
  }
}`
    : `@media (max-width: 699.98px) {
  body[data-katha-horizontal-tb="true"] {
    padding: ${narrowBodyPadding};
  }
  body[data-katha-horizontal-tb="true"]:not(:has([data-katha-non-horizontal="true"])),
  body[data-katha-horizontal-tb="true"] :is(p, li, blockquote, dd, dt):not([data-katha-non-horizontal="true"]) {
    -webkit-hyphens: auto;
    hyphens: auto;
  }
  body[data-katha-horizontal-tb="true"] [data-katha-was-justified="true"]:not([data-katha-non-horizontal="true"]),
  body[data-katha-horizontal-tb="true"][data-katha-was-justified="true"]:not(:has([data-katha-non-horizontal="true"])) {
    text-align: left !important;
    text-align: start !important;
    -webkit-hyphens: auto;
    hyphens: auto;
  }
}`;

  const htmlFontSizeRule =
    normalized.fontSize !== DEFAULT_READING_TYPOGRAPHY.fontSize
      ? `\nhtml {\n  font-size: ${normalized.fontSize}% !important;\n}\nimg:not([role="presentation"]):not([alt=""]) {\n  zoom: ${normalized.fontSize / 100};\n}`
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
  const scrollbarColorValue = palette
    ? `${palette.scrollbarThumb} ${palette.background}`
    : '#857c72 #f9f6f0';

  const resolveHighlightRules = (
    isDark: boolean,
    base: HighlightPaletteOverride,
    forceMediaOverlayOverride = true,
  ): string => {
    if (readAloudHighlightStyle === 'none') {
      return buildDisabledReadAloudHighlightRules();
    }
    const chosen =
      readAloudHighlightStyle === 'default'
        ? base
        : isDark
          ? HIGHLIGHT_STYLE_OVERRIDES[readAloudHighlightStyle].dark
          : HIGHLIGHT_STYLE_OVERRIDES[readAloudHighlightStyle].light;
    const useLowSpecificityMediaOverlay =
      !forceMediaOverlayOverride && readAloudHighlightStyle === 'default';
    const highlightRules = useLowSpecificityMediaOverlay
      ? `${buildReadAloudHighlightRule(
          chosen.highlightBg,
          chosen.highlightColor,
          chosen.highlightOutline,
          chosen.highlightUnderline,
          '',
          READ_ALOUD_TTS_HIGHLIGHT_SELECTOR,
        )}
${buildDefaultMediaOverlayHighlightRule(
  chosen.highlightBg,
  chosen.highlightColor,
  chosen.highlightOutline,
  chosen.highlightUnderline,
)}`
      : buildReadAloudHighlightRule(
          chosen.highlightBg,
          chosen.highlightColor,
          chosen.highlightOutline,
          chosen.highlightUnderline,
        );
    const characterNameHighlightFocusRule =
      chosen.highlightBg === '#ffea00'
        ? `\n${buildCharacterNameHighlightFocusRule('#000000', '#ffffff')}`
        : '';
    return `${highlightRules}${characterNameHighlightFocusRule}
${buildReadAloudWordHighlightRule(
  chosen.wordHighlightBg,
  chosen.wordHighlightColor,
  chosen.wordHighlightOutline,
)}
${buildCharacterNameHighlightFocusRule(
  chosen.wordHighlightColor,
  isDark ? '#ffffff' : undefined,
  READ_ALOUD_WORD_HIGHLIGHT_SELECTOR,
)}`;
  };

  const defaultLightHighlight: HighlightPaletteOverride = {
    highlightBg: '#fef08a',
    highlightColor: '#111827',
    highlightOutline: '#92400e',
    highlightUnderline: '#92400e',
    wordHighlightBg: '#f59e0b',
    wordHighlightColor: '#000000',
    wordHighlightOutline: '#78350f',
  };
  const defaultDarkHighlight: HighlightPaletteOverride = {
    highlightBg: '#4a3700',
    highlightColor: '#ffffff',
    highlightOutline: '#fbbf24',
    highlightUnderline: '#fbbf24',
    wordHighlightBg: '#fbbf24',
    wordHighlightColor: '#000000',
    wordHighlightOutline: '#ffffff',
  };
  const prefersContrastLightHighlightRules = indentCssBlock(
    resolveHighlightRules(false, PREFERS_CONTRAST_LIGHT_HIGHLIGHT, true),
    '  ',
  );

  const prefersContrastDarkHighlightRules = indentCssBlock(
    resolveHighlightRules(true, PREFERS_CONTRAST_DARK_HIGHLIGHT, true),
    '  ',
  );

  const forcedColorsHighlightRules =
    readAloudHighlightStyle === 'none'
      ? indentCssBlock(buildDisabledReadAloudHighlightRules(), '  ')
      : FORCED_COLORS_READ_ALOUD_RULE;

  const buildPrefersContrastBlock = (mode: 'light' | 'dark', mediaQuery: string): string => {
    const isDark = mode === 'dark';
    const fg = isDark ? '#ffffff' : '#000000';
    const bg = isDark ? '#000000' : '#ffffff';
    const scrollbar = isDark ? '#ffffff #000000' : '#000000 #ffffff';
    const link = isDark ? '#9cc2ff' : '#0000ee';
    const visited = isDark ? '#d0b3ff' : '#551a8b';
    const characterNameRules = isDark
      ? buildCharacterNameButtonThemeRules('#ffea00', '#ffea00', '#ffea00', true)
      : buildCharacterNameButtonThemeRules('#000000', '#0000ee', '#000000', true);
    const highlightBlock = isDark
      ? prefersContrastDarkHighlightRules
      : prefersContrastLightHighlightRules;

    return `@media ${mediaQuery} {
  :root {
    color-scheme: ${mode};
    scrollbar-color: ${scrollbar};
  }
  html, body {
    color: ${fg} !important;
    background-color: ${bg} !important;
  }
  ${THEME_CONTENT_SELECTOR} {
    color: ${fg} !important;
    background-color: transparent !important;
  }
  a:any-link,
  a:any-link :is(${THEME_CONTENT_SELECTOR}) {
    color: ${link} !important;
    background-color: transparent !important;
  }
  a:visited,
  a:visited :is(${THEME_CONTENT_SELECTOR}) {
    color: ${visited} !important;
  }
${indentCssBlock(characterNameRules, '  ')}
${highlightBlock}
}`;
  };

  const explicitPrefersContrastRule =
    normalizedTheme === 'light' || normalizedTheme === 'sepia'
      ? `\n${buildPrefersContrastBlock('light', '(prefers-contrast: more)')}`
      : normalizedTheme === 'dark'
        ? `\n${buildPrefersContrastBlock('dark', '(prefers-contrast: more)')}`
        : '';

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
}
${buildCharacterNameButtonThemeRules(
  palette.characterNameUnderline,
  palette.characterNameHoverColor,
  palette.characterNameFocusOutline,
  true,
)}
${resolveHighlightRules(palette.colorScheme === 'dark', palette, true)}${explicitPrefersContrastRule}`
    : `${buildCharacterNameButtonThemeRules('rgba(140, 75, 0, 0.65)', '#8c4b00', '#8c4b00', false)}
${resolveHighlightRules(false, defaultLightHighlight, false)}
@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    scrollbar-color: #7f786e #1b1917;
  }
  body {
    color: #e6e0d6;
  }
  a:any-link {
    color: #9cc2ff;
  }
  a:visited {
    color: #d0b3ff;
  }
${indentCssBlock(buildCharacterNameButtonThemeRules('rgba(251, 191, 36, 0.72)', '#fbbf24', '#fbbf24', false), '  ')}
  ${resolveHighlightRules(true, defaultDarkHighlight, true)}
}
${buildPrefersContrastBlock('light', '(prefers-contrast: more)')}
${buildPrefersContrastBlock('dark', '(prefers-contrast: more) and (prefers-color-scheme: dark)')}`;

  const forcedColorsRules = palette
    ? `@media (forced-colors: active) {
  :root {
    color-scheme: light dark;
    scrollbar-color: auto;
  }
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
${FORCED_COLORS_CHARACTER_NAME_RULE}
${forcedColorsHighlightRules}
}`
    : `@media (forced-colors: active) {
  :root {
    color-scheme: light dark;
    scrollbar-color: auto;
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
${FORCED_COLORS_CHARACTER_NAME_RULE}
${forcedColorsHighlightRules}
}`;

  const defaultHtmlColorRule = palette ? '' : '\n:where(html) {\n  color: #2c2824;\n}';

  return `
:root {
  color-scheme: ${colorSchemeValue};
  scrollbar-color: ${scrollbarColorValue};
}
html, body {
  margin: 0;
  padding: 0;
}${defaultHtmlColorRule}${htmlFontSizeRule}
body {
  font-family: ${fontStack};
  line-height: ${lineHeightValue};
  background: transparent;
  padding: ${bodyPadding};
  overflow-wrap: anywhere;
}${fontOverrideRule}${lineHeightOverrideRule}
${narrowTypographyRules}
img, svg, video {
  max-width: 100%;
  height: auto;
}
body[data-katha-horizontal-tb="true"] :is(div, figure, figcaption, table, blockquote, section, aside, p, pre):not([data-katha-non-horizontal="true"]) {
  max-width: 100%;
  box-sizing: border-box;
}
body[data-katha-horizontal-tb="true"] table:not([data-katha-non-horizontal="true"]) {
  max-width: 100%;
  box-sizing: border-box;
  white-space: normal !important;
  overflow-wrap: anywhere;
}
body[data-katha-horizontal-tb="true"] table:not([data-katha-non-horizontal="true"]) :is(th, td, caption):not([data-katha-non-horizontal="true"]) {
  white-space: normal !important;
  overflow-wrap: anywhere;
  box-sizing: border-box;
}
body[data-katha-horizontal-tb="true"] pre:not([data-katha-non-horizontal="true"]) {
  white-space: pre-wrap !important;
  overflow-wrap: anywhere;
}
body[data-katha-horizontal-tb="true"] pre:not([data-katha-non-horizontal="true"]) :is(code, samp, kbd):not([data-katha-non-horizontal="true"]) {
  white-space: pre-wrap !important;
  overflow-wrap: anywhere;
}
body[data-katha-horizontal-tb="true"] math[display="block"]:not([data-katha-non-horizontal="true"]) {
  max-width: 100%;
  box-sizing: border-box;
  overflow-x: auto;
}
body[data-katha-horizontal-tb="true"] math:not([display="block"]):not([data-katha-non-horizontal="true"]) {
  max-width: 100%;
  box-sizing: border-box;
  overflow-x: auto;
}
:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}
${buildCharacterNameButtonBaseRule()}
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

export function buildFixedLayoutContentStyles(
  readAloudHighlightStyle: ReadAloudHighlightStyle = 'default',
): string {
  const highlightRules =
    readAloudHighlightStyle === 'none'
      ? buildDisabledReadAloudHighlightRules()
      : readAloudHighlightStyle === 'blue' || readAloudHighlightStyle === 'green'
        ? (() => {
            const chosen = HIGHLIGHT_STYLE_OVERRIDES[readAloudHighlightStyle].light;
            return `${buildReadAloudHighlightRule(
              chosen.highlightBg,
              chosen.highlightColor,
              chosen.highlightOutline,
              chosen.highlightUnderline,
            )}
${buildReadAloudWordHighlightRule(
  chosen.wordHighlightBg,
  chosen.wordHighlightColor,
  chosen.wordHighlightOutline,
)}`;
          })()
        : `${buildReadAloudHighlightRule('#fef08a', '#111827', '#92400e', '#92400e', '', READ_ALOUD_TTS_HIGHLIGHT_SELECTOR)}
${buildDefaultMediaOverlayHighlightRule('#fef08a', '#111827', '#92400e', '#92400e')}
${buildReadAloudWordHighlightRule('#f59e0b', '#000000', '#78350f')}`;

  const prefersContrastHighlightRules = indentCssBlock(
    readAloudHighlightStyle === 'none'
      ? buildDisabledReadAloudHighlightRules()
      : (() => {
          const chosen =
            readAloudHighlightStyle === 'default'
              ? PREFERS_CONTRAST_LIGHT_HIGHLIGHT
              : HIGHLIGHT_STYLE_OVERRIDES[readAloudHighlightStyle].light;
          const characterNameHighlightFocusRule =
            chosen.highlightBg === '#ffea00'
              ? `\n${buildCharacterNameHighlightFocusRule('#000000', '#ffffff')}`
              : '';
          return `${buildReadAloudHighlightRule(
            chosen.highlightBg,
            chosen.highlightColor,
            chosen.highlightOutline,
            chosen.highlightUnderline,
          )}${characterNameHighlightFocusRule}
${buildReadAloudWordHighlightRule(
  chosen.wordHighlightBg,
  chosen.wordHighlightColor,
  chosen.wordHighlightOutline,
)}
${buildCharacterNameHighlightFocusRule(
  chosen.wordHighlightColor,
  undefined,
  READ_ALOUD_WORD_HIGHLIGHT_SELECTOR,
)}`;
        })(),
    '  ',
  );

  const forcedColorsHighlightRules =
    readAloudHighlightStyle === 'none'
      ? indentCssBlock(buildDisabledReadAloudHighlightRules(), '  ')
      : FORCED_COLORS_READ_ALOUD_RULE;

  return `
:where(html) {
  color-scheme: light;
  background-color: #ffffff;
  color: #2c2824;
}
:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}
${buildCharacterNameButtonBaseRule()}
${buildCharacterNameButtonThemeRules('rgba(140, 75, 0, 0.65)', '#8c4b00', '#8c4b00', false)}
${highlightRules}
@media (prefers-contrast: more) {
  :where(html) {
    color-scheme: light;
    background-color: #ffffff;
    color: #000000;
  }
  :where(a:any-link) {
    color: #0000ee;
  }
  :where(a:visited) {
    color: #551a8b;
  }
  :focus-visible {
    outline: 2px solid #000000;
    outline-offset: 2px;
    box-shadow: 0 0 0 2px #ffffff;
  }
${indentCssBlock(buildCharacterNameButtonThemeRules('#000000', '#0000ee', '#000000', true), '  ')}
${prefersContrastHighlightRules}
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
    box-shadow: none;
  }
${FORCED_COLORS_CHARACTER_NAME_RULE}
${forcedColorsHighlightRules}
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
}

export const FIXED_LAYOUT_CONTENT_STYLES = buildFixedLayoutContentStyles();

export interface ReaderStylesManager {
  createBlobUrl(): void;
  injectIntoDocument(doc: Document): void;
  updateStyles(nextCss: string, docs?: readonly Document[]): void;
  revoke(): void;
}

const BASE_READER_STYLE_LAYER = 'katha-reader';

function wrapInBaseLayer(css: string): string {
  return `@layer ${BASE_READER_STYLE_LAYER} {\n${css}\n}`;
}

function getConstructableStyleSheetCtor(doc: Document): (new () => CSSStyleSheet) | null {
  const view = doc.defaultView as (Window & { CSSStyleSheet?: new () => CSSStyleSheet }) | null | undefined;
  if (!view || typeof view.CSSStyleSheet !== 'function') {
    return null;
  }
  return Array.isArray((doc as Document & { adoptedStyleSheets?: unknown }).adoptedStyleSheets)
    ? view.CSSStyleSheet
    : null;
}

export function createReaderStylesManager(css: string = READER_CONTENT_STYLES): ReaderStylesManager {
  let currentCss = css;
  let readerStylesBlobUrl: string | null = null;
  const adoptedSheetsByDoc = new WeakMap<Document, CSSStyleSheet>();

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

  const tryAdoptIntoDocument = (doc: Document): boolean => {
    const StyleSheetCtor = getConstructableStyleSheetCtor(doc);
    if (!StyleSheetCtor) {
      return false;
    }
    try {
      const existingSheet = adoptedSheetsByDoc.get(doc);
      if (existingSheet && doc.adoptedStyleSheets.includes(existingSheet)) {
        return true;
      }
      const sheet = new StyleSheetCtor();
      if (typeof sheet.replaceSync !== 'function') {
        return false;
      }
      sheet.replaceSync(wrapInBaseLayer(currentCss));
      doc.adoptedStyleSheets = [sheet, ...doc.adoptedStyleSheets];
      adoptedSheetsByDoc.set(doc, sheet);
      return true;
    } catch {
      return false;
    }
  };

  const injectFallbackLink = (doc: Document): void => {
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

  const injectIntoDocument = (doc: Document): void => {
    if (tryAdoptIntoDocument(doc)) {
      return;
    }
    injectFallbackLink(doc);
  };

  const updateStyles = (nextCss: string, docs: readonly Document[] = []): void => {
    currentCss = nextCss;
    const layeredCss = wrapInBaseLayer(currentCss);
    const fallbackDocs: Document[] = [];

    for (const doc of docs) {
      if (!doc) {
        continue;
      }
      const existingSheet = adoptedSheetsByDoc.get(doc);
      if (
        existingSheet &&
        Array.isArray((doc as Document & { adoptedStyleSheets?: unknown }).adoptedStyleSheets) &&
        doc.adoptedStyleSheets.includes(existingSheet) &&
        typeof existingSheet.replaceSync === 'function'
      ) {
        try {
          existingSheet.replaceSync(layeredCss);
          continue;
        } catch {
          // Fall through to re-adoption or blob link fallback
        }
      }
      if (tryAdoptIntoDocument(doc)) {
        continue;
      }
      fallbackDocs.push(doc);
    }

    if (fallbackDocs.length === 0 && docs.length > 0) {
      return;
    }

    const previousUrl = readerStylesBlobUrl;
    const nextUrl = URL.createObjectURL(new Blob([currentCss], { type: 'text/css' }));
    readerStylesBlobUrl = nextUrl;

    for (const doc of fallbackDocs) {
      if (!doc.head) {
        continue;
      }
      const existing =
        typeof doc.head.querySelector === 'function'
          ? doc.head.querySelector('link[data-katha-reader-styles]')
          : null;
      if (existing) {
        existing.setAttribute('href', nextUrl);
      } else {
        injectFallbackLink(doc);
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
