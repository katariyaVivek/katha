/**
 * Katha-owned EPUB renderer adapter contract.
 *
 * All third-party rendering engine calls (foliate-js in M1+) must stay behind
 * these types so UI, accessibility, read-aloud, and no-spoiler story analysis
 * never couple directly to engine internals.
 */

/** Local EPUB bytes supplied by the browser (file picker, drag-and-drop, or IndexedDB). */
export type BookSource = Blob | ArrayBuffer | Uint8Array;

/** Supported reading flow modes. */
export type ReadingLayout = 'paginated' | 'scrolled';

/** Normalized `rendition:orientation` metadata value for fixed-layout publications. */
export type RenditionOrientation = 'landscape' | 'portrait' | 'auto';

/** Supported fixed-layout zoom modes and numeric scale values (`0.5`–`3.0`). */
export type FixedLayoutZoom = 'fit-page' | 'fit-width' | number;

/** Minimum supported numeric zoom scale for fixed-layout publications. */
export const FIXED_LAYOUT_ZOOM_MIN = 0.5;

/** Maximum supported numeric zoom scale for fixed-layout publications. */
export const FIXED_LAYOUT_ZOOM_MAX = 3.0;

/** Increment/decrement step for numeric fixed-layout zoom controls. */
export const FIXED_LAYOUT_ZOOM_STEP = 0.25;

/** Default zoom mode applied when opening a fixed-layout publication. */
export const DEFAULT_FIXED_LAYOUT_ZOOM: FixedLayoutZoom = 'fit-page';

/** Supported user-selectable reading themes. */
export type ReadingTheme = 'light' | 'sepia' | 'dark' | 'high-contrast';

/** Supported reader font family presets. */
export type ReadingFontFamily = 'publisher' | 'serif' | 'sans-serif' | 'monospace';

/** Supported reader line-height presets. */
export type ReadingLineHeight = 'compact' | 'normal' | 'relaxed' | 'wide';

/** Supported reader margin presets. */
export type ReadingMargins = 'narrow' | 'normal' | 'wide';

/** Minimum supported font size percentage. */
export const FONT_SIZE_MIN = 80;

/** Maximum supported font size percentage. */
export const FONT_SIZE_MAX = 200;

/** Increment/decrement step for font size percentage controls. */
export const FONT_SIZE_STEP = 10;

/** Live typography settings applied to reflowable books. */
export interface ReadingTypography {
  readonly fontFamily: ReadingFontFamily;
  readonly fontSize: number;
  readonly lineHeight: ReadingLineHeight;
  readonly margins: ReadingMargins;
  /** When true, preserves publisher text-align: justify on narrow screens instead of left-aligning with hyphenation. */
  readonly keepJustified?: boolean;
}

/** Default typography settings matching Katha's baseline reader styles. */
export const DEFAULT_READING_TYPOGRAPHY: ReadingTypography = {
  fontFamily: 'publisher',
  fontSize: 100,
  lineHeight: 'normal',
  margins: 'normal',
};

/** Direction for relative page scrolling within a scrollable section. */
export type ScrollDirection = 'forward' | 'backward';

/** Target edge when jumping within a scrollable section. */
export type ScrollEdge = 'start' | 'end';

/** Options for engine-neutral scroll operations. */
export interface ScrollOptions {
  /** Override reduced-motion preference; defaults to respecting `prefers-reduced-motion`. */
  readonly instant?: boolean;
}

/** Callback invoked for unhandled keydown events originating inside rendered chapter content. */
export type ContentKeydownHandler = (event: KeyboardEvent) => void;

/** Semantic action triggered by a paginated tap zone or horizontal swipe inside chapter content. */
export type ContentTapZoneAction = 'previous' | 'next' | 'toggle-chrome';

/** Callback invoked when a reader taps a paginated zone or swipes horizontally inside rendered chapter content. */
export type ContentTapZoneHandler = (action: ContentTapZoneAction) => void;

/** Allowlisted inline HTML tags preserved inside footnote dialog content. */
export type FootnoteInlineTag = 'em' | 'strong' | 'sup' | 'sub' | 'code';

/** Safe, attribute-free inline AST node for rendering footnote content via DOM APIs. */
export type FootnoteInlineNode =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'br' }
  | {
      readonly type: 'element';
      readonly tag: FootnoteInlineTag;
      readonly children: readonly FootnoteInlineNode[];
    };

/** Safe structured footnote payload delivered from rendered chapter content to the reader UI. */
export interface FootnoteContent {
  readonly label: string;
  readonly paragraphs: readonly (readonly FootnoteInlineNode[])[];
  readonly isCrossChapter: boolean;
  readonly targetHref?: string;
  /** Attempts to return focus to the originating footnote link; returns false if unavailable/detached. */
  readonly restoreFocus: () => boolean;
}

/** Callback invoked when a reader activates a footnote or endnote reference in chapter content. */
export type FootnoteActivateHandler = (footnote: FootnoteContent) => void;

/** Classification of a consent-gated external link activated inside chapter content. */
export type ExternalLinkKind = 'web' | 'email';

/** Validated external link activation payload delivered from rendered chapter content to the reader UI. */
export interface ExternalLinkActivation {
  readonly url: string;
  readonly kind: ExternalLinkKind;
  /** Attempts to return focus to the originating chapter link; returns false if unavailable/detached. */
  readonly restoreFocus: () => boolean;
}

/** Callback invoked when a reader activates an allowed external link (`http:`, `https:`, or `mailto:`) in chapter content. */
export type ExternalLinkActivateHandler = (link: ExternalLinkActivation) => void;

/**
 * A reader's position within a book.
 *
 * `sectionIndex` and `characterOffset` provide a deterministic, engine-neutral
 * bound for no-spoiler prefix extraction. `cfi` is optional and used by engines
 * such as foliate-js for exact visual restoration.
 */
export interface BookPosition {
  readonly sectionIndex: number;
  readonly characterOffset: number;
  readonly visibleEndOffset?: number;
  readonly cfi?: string;
  readonly atStart?: boolean;
  readonly atEnd?: boolean;
  readonly sectionFraction?: number;
}

/** Metadata describing a single linear or non-linear section in the book spine. */
export interface SectionInfo {
  readonly index: number;
  readonly id: string;
  readonly href: string;
  readonly title?: string;
  readonly linear: boolean;
}

/** A single node in the publication's hierarchical table of contents. */
export interface TocItem {
  readonly label: string;
  readonly href: string | null;
  readonly subitems: readonly TocItem[];
}

/** A single print-page entry from an EPUB 3 `page-list` or EPUB 2 NCX `pageList`. */
export interface PageListItem {
  readonly label: string;
  readonly href: string;
}

/** A heading discovered in the currently rendered book content. */
export interface BookHeading {
  readonly id: string;
  readonly sectionIndex: number;
  readonly level: 1 | 2 | 3 | 4 | 5 | 6;
  readonly text: string;
  /** 0-based order of this heading within its section document. */
  readonly indexInSection: number;
}

/** Text base direction extracted from EPUB package metadata. */
export type TextDirection = 'ltr' | 'rtl' | 'auto';

/** Spine page progression direction for a publication. */
export type PageProgressionDirection = 'ltr' | 'rtl';

/** Core publication metadata exposed by the renderer adapter. */
export interface BookMetadata {
  readonly title: string;
  readonly titleDir?: TextDirection;
  readonly authors: readonly string[];
  readonly authorDirs?: readonly (TextDirection | undefined)[];
  readonly language?: string;
}

/** Character range excluded from story analysis (e.g. explicit `epub:type` front/back matter). */
export interface PrefixExcludedRange {
  readonly start: number;
  readonly end: number;
}

/** Plain text strictly up to the reader's position, used for no-spoiler analysis. */
export interface PrefixText {
  readonly position: BookPosition;
  readonly sections: readonly string[];
  readonly text: string;
  readonly excludedRanges?: readonly PrefixExcludedRange[];
}

/** Supported user-selectable read-aloud highlight color presets (`none` disables visual highlighting). */
export type ReadAloudHighlightStyle = 'default' | 'blue' | 'green' | 'none';

/** Options controlling how section sentences are extracted for read-aloud. */
export interface ReadAloudExtractOptions {
  readonly announceImages?: boolean;
}

/** Playback state for EPUB Media Overlays (SMIL synchronized audio/text). */
export type MediaOverlayState = 'idle' | 'playing' | 'paused';

/** Snapshot emitted by an EPUB Media Overlay session. */
export interface MediaOverlaySnapshot {
  readonly state: MediaOverlayState;
  readonly sectionIndex: number;
  readonly activeHref: string | null;
  readonly rate: number;
}

/** Controller interface for EPUB 3 Media Overlays on a `BookSession`. */
export interface MediaOverlaySession {
  getState(): MediaOverlayState;
  getSnapshot(): MediaOverlaySnapshot;
  start(sectionIndex?: number, targetFragment?: string): Promise<boolean>;
  pause(): boolean;
  resume(): boolean;
  stop(): void;
  nextPhrase(): Promise<boolean>;
  previousPhrase(): Promise<boolean>;
  setRate(rate: number): number;
  setVoiceURI?(voiceURI: string | undefined): void;
  subscribe(listener: (snapshot: MediaOverlaySnapshot) => void): () => void;
  destroy(): void;
}

/** A single ordered sentence extracted from a book section for on-device read-aloud. */
export interface BookSentence {
  readonly sectionIndex: number;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly text: string;
  readonly language?: string;
  readonly kind?: 'text' | 'image' | 'math';
}

/** Word boundary range relative to a spoken `BookSentence.text`, emitted by speech synthesis. */
export interface ReadAloudWordBoundary {
  readonly charIndex: number;
  readonly charLength: number;
}

/** Bounded plain-text context around an in-book search match. */
export interface SearchSnippet {
  readonly before: string;
  readonly match: string;
  readonly after: string;
}

/** A single plain-text match located within an open EPUB book. */
export interface SearchMatch {
  readonly cfi: string;
  readonly sectionIndex: number;
  readonly sectionTitle: string;
  readonly snippet: SearchSnippet;
}

/** Options controlling an in-book search query. */
export interface SearchOptions {
  readonly maxResults?: number;
  readonly contextChars?: number;
  readonly signal?: AbortSignal;
}

/** Result set returned by `BookSession.search()`. */
export interface SearchResult {
  readonly query: string;
  readonly matches: readonly SearchMatch[];
  readonly truncated: boolean;
}

/** A selected passage in an open chapter ready to be saved as a highlight. */
export interface HighlightSelection {
  readonly cfi: string;
  readonly sectionIndex: number;
  readonly characterOffset: number;
  readonly sectionTitle: string;
  readonly text: string;
  readonly sentenceIndex?: number;
  readonly sentenceCount?: number;
}

/** Lightweight highlight descriptor rendered onto chapter overlays by the renderer adapter. */
export interface HighlightAnnotation {
  readonly id: string;
  readonly cfi: string;
  readonly sectionIndex: number;
  readonly hasNote: boolean;
}

/** Direction for keyboard-driven sentence range selection. */
export type HighlightSentenceStep = 'current' | 'next' | 'previous';

/** Callback invoked when the reader's active text selection inside chapter content changes. */
export type TextSelectionChangeHandler = (selection: HighlightSelection | null) => void;

/** A discovered character whose surface names should be annotated as interactive controls in chapter text. */
export interface CharacterNameTarget {
  readonly id: string;
  readonly mainName: string;
  readonly aliases: readonly string[];
}

/** Activation payload delivered when a reader activates an annotated character name in chapter text. */
export interface CharacterNameActivation {
  readonly characterId: string;
  readonly surfaceText: string;
  /** Attempts to return focus to the originating character name element; returns false if unavailable/detached. */
  readonly restoreFocus: () => boolean;
}

/** Callback invoked when a reader clicks, taps, or presses Enter/Space on an annotated character name in chapter content. */
export type CharacterNameActivateHandler = (activation: CharacterNameActivation) => void;

/** Options for opening a book through a renderer adapter. */
export interface OpenBookOptions {
  readonly layout?: ReadingLayout;
  readonly initialPosition?: BookPosition;
  readonly typography?: Partial<ReadingTypography>;
  readonly theme?: ReadingTheme;
  readonly readAloudHighlightStyle?: ReadAloudHighlightStyle;
}

/** Active reading session returned when a book is opened. */
export interface BookSession {
  readonly metadata: BookMetadata;
  readonly sections: readonly SectionInfo[];
  readonly toc: readonly TocItem[];
  readonly pageList?: readonly PageListItem[];
  readonly pageProgressionDirection: PageProgressionDirection;
  readonly renditionOrientation: RenditionOrientation;
  readonly supportsLayoutSwitching: boolean;
  readonly supportsTypography: boolean;
  readonly hasMediaOverlays?: boolean;
  readonly mediaOverlay?: MediaOverlaySession;
  getZoom(): FixedLayoutZoom;
  setZoom(zoom: FixedLayoutZoom): void;
  currentLayout(): ReadingLayout;
  setLayout(layout: ReadingLayout): void;
  currentTypography(): ReadingTypography;
  setTypography(typography: Partial<ReadingTypography>): void;
  currentTheme(): ReadingTheme | undefined;
  setTheme(theme: ReadingTheme | undefined): void;
  currentPosition(): BookPosition;
  goToSection(sectionIndex: number): Promise<BookPosition>;
  goToHref(href: string): Promise<BookPosition | null>;
  goToCfi(cfi: string, fallbackSectionIndex?: number): Promise<BookPosition | null>;
  goToPageListItem?(item: PageListItem): Promise<BookPosition | null>;
  getHeadings?(): readonly BookHeading[];
  goToHeading?(heading: Pick<BookHeading, 'sectionIndex' | 'indexInSection'>): Promise<BookHeading | null>;
  navigateHeading?(direction: 'next' | 'previous'): Promise<BookHeading | null>;
  goToCharacterOffset?(sectionIndex: number, characterOffset: number): Promise<BookPosition | null>;
  nextSection(): Promise<BookPosition | null>;
  previousSection(): Promise<BookPosition | null>;
  nextPage(): Promise<BookPosition | null>;
  previousPage(): Promise<BookPosition | null>;
  scrollBy(delta: number, options?: ScrollOptions): boolean;
  scrollPage(direction: ScrollDirection, options?: ScrollOptions): boolean;
  scrollToEdge(edge: ScrollEdge, options?: ScrollOptions): boolean;
  readPrefixText(upTo?: BookPosition): Promise<PrefixText>;
  readSnippetAt?(position?: BookPosition, maxChars?: number): Promise<string>;
  readSectionSentences(from?: BookPosition, options?: ReadAloudExtractOptions): Promise<readonly BookSentence[]>;
  setReadAloudHighlightStyle?(style: ReadAloudHighlightStyle): void;
  highlightReadAloudSentence?(sentence: BookSentence): Promise<boolean>;
  highlightReadAloudWord?(sentence: BookSentence, boundary: ReadAloudWordBoundary | null): boolean;
  clearReadAloudHighlight?(): void;
  search(query: string, options?: SearchOptions): Promise<SearchResult>;
  goToSearchMatch(match: SearchMatch): Promise<BookPosition | null>;
  clearSearchHighlights(): void;
  getSelectedTextRange?(): HighlightSelection | null;
  selectSentenceForHighlight?(step?: HighlightSentenceStep, extend?: boolean): HighlightSelection | null;
  clearHighlightSelection?(): void;
  setHighlights?(highlights: readonly HighlightAnnotation[]): void;
  setCharacterNames?(characters: readonly CharacterNameTarget[]): void;
  setActiveCharacterName?(characterId: string | null): void;
  close(): Promise<void>;
}

/** Thin adapter interface hiding the underlying EPUB engine (foliate-js). */
export interface BookRenderer {
  readonly engineName: string;
  open(source: BookSource, options?: OpenBookOptions): Promise<BookSession>;
}

/**
 * Extracts only the text up to `position` from ordered section texts.
 *
 * Enforces Katha's no-spoiler invariant: text after `position.characterOffset`
 * in the active section and any text in subsequent sections is never included.
 */
export function extractPrefixText(
  sectionTexts: readonly string[],
  position: BookPosition,
): PrefixText {
  const { sectionIndex, characterOffset, cfi } = position;

  if (!Number.isInteger(sectionIndex) || sectionIndex < 0 || sectionIndex >= sectionTexts.length) {
    throw new RangeError(`sectionIndex ${sectionIndex} is out of bounds for ${sectionTexts.length} sections`);
  }
  if (!Number.isInteger(characterOffset) || characterOffset < 0) {
    throw new RangeError(`characterOffset must be a non-negative integer, received ${characterOffset}`);
  }

  const currentSection = sectionTexts[sectionIndex];
  if (currentSection === undefined) {
    throw new RangeError(`sectionIndex ${sectionIndex} is out of bounds for ${sectionTexts.length} sections`);
  }

  const clampedOffset = Math.min(characterOffset, currentSection.length);
  const priorSections = sectionTexts.slice(0, sectionIndex);
  const currentPrefix = currentSection.slice(0, clampedOffset);
  const sections = [...priorSections, currentPrefix];

  const normalizedPosition: BookPosition = {
    sectionIndex,
    characterOffset: clampedOffset,
    ...(cfi !== undefined ? { cfi } : {}),
  };

  return {
    position: normalizedPosition,
    sections,
    text: sections.join('\n'),
  };
}

export const TOC_LIMITS = {
  maxNodes: 2_000,
  maxDepth: 16,
  maxLabelLength: 256,
} as const;

export const METADATA_LIMITS = {
  maxTitleLength: 256,
  maxAuthorLength: 128,
  maxAuthors: 10,
  maxLanguageLength: 32,
  maxFileNameLength: 255,
} as const;
