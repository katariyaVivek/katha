import type {
  BookPosition,
  ReadingTheme,
  SearchMatch,
  SearchOptions,
  SearchResult,
  SearchSnippet,
  SectionInfo,
} from './contract';
import type { FoliateRendererElement } from './foliate-lifecycle';
import type { ResolvedNavigationTarget } from './foliate-position';
import type { EPUB } from './vendor/foliate-js/epub.js';
import { fromRange, joinIndir } from './vendor/foliate-js/epubcfi.js';
import { Overlayer } from './vendor/foliate-js/overlayer.js';

export const DEFAULT_MAX_SEARCH_RESULTS = 200;
export const DEFAULT_SNIPPET_CONTEXT_CHARS = 45;

const SVG_NS = 'http://www.w3.org/2000/svg';
const SEARCH_HIGHLIGHT_KEY = 'katha-search-match';
const FORCED_COLORS_QUERY = '(forced-colors: active)';

function getForcedColorsMediaQuery(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return null;
  }
  try {
    return window.matchMedia(FORCED_COLORS_QUERY);
  } catch {
    return null;
  }
}

export function isSearchForcedColorsActive(): boolean {
  return Boolean(getForcedColorsMediaQuery()?.matches);
}

export interface SearchHighlightPalette {
  readonly fill: string;
  readonly fillOpacity: string;
  readonly stroke: string;
}

/**
 * Returns theme-aware SVG fill/stroke values for active search match highlights.
 *
 * Opacities are tuned so body text and unvisited/visited links over the
 * translucent SVG rect remain >= 4.5:1 in light/sepia/dark and >= 7:1 in
 * high-contrast, while forced-colors mode uses CSS system colors.
 */
export function getSearchHighlightPalette(
  theme?: ReadingTheme,
  forcedColors: boolean = isSearchForcedColorsActive(),
): SearchHighlightPalette {
  if (forcedColors) {
    return {
      fill: 'Mark',
      fillOpacity: '0.20',
      stroke: 'Highlight',
    };
  }
  if (theme === 'high-contrast') {
    return {
      fill: '#fde047',
      fillOpacity: '0.20',
      stroke: '#ffffff',
    };
  }
  if (theme === 'dark') {
    return {
      fill: '#fbbf24',
      fillOpacity: '0.24',
      stroke: '#fcd34d',
    };
  }
  if (theme === 'sepia') {
    return {
      fill: '#f59e0b',
      fillOpacity: '0.22',
      stroke: '#78350f',
    };
  }
  return {
    fill: '#f59e0b',
    fillOpacity: '0.24',
    stroke: '#92400e',
  };
}

export interface DrawSearchMatchHighlightOptions {
  readonly theme?: ReadingTheme;
  readonly writingMode?: string;
  readonly forcedColors?: boolean;
}

function createSvgElement(tag: string): SVGElement {
  if (typeof document === 'undefined' || typeof document.createElementNS !== 'function') {
    throw new Error('SVG creation requires document.createElementNS');
  }
  return document.createElementNS(SVG_NS, tag);
}

function readWritingMode(doc: Document): string | undefined {
  try {
    const target = doc.body ?? doc.documentElement;
    if (!target) return undefined;
    const computed = doc.defaultView?.getComputedStyle?.(target);
    return computed?.writingMode || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Draws an active search match highlight using both translucent fill and a
 * solid 2px bottom (or inline-end in vertical writing mode) underline stroke.
 */
export function drawSearchMatchHighlight(
  rects: Iterable<DOMRectReadOnly>,
  options: DrawSearchMatchHighlightOptions = {},
): SVGElement {
  const forcedColors = options.forcedColors ?? isSearchForcedColorsActive();
  const palette = getSearchHighlightPalette(options.theme, forcedColors);
  const isVertical = options.writingMode === 'vertical-rl' || options.writingMode === 'vertical-lr';
  const g = createSvgElement('g');
  g.setAttribute('data-katha-search-highlight', 'true');
  if (forcedColors && g.style && typeof g.style.setProperty === 'function') {
    g.style.setProperty('forced-color-adjust', 'none');
  }

  for (const rect of rects) {
    if (rect.width <= 0 || rect.height <= 0) {
      continue;
    }

    const fillRect = createSvgElement('rect');
    fillRect.setAttribute('data-katha-search-part', 'fill');
    fillRect.setAttribute('x', String(rect.left));
    fillRect.setAttribute('y', String(rect.top));
    fillRect.setAttribute('width', String(rect.width));
    fillRect.setAttribute('height', String(rect.height));
    fillRect.setAttribute('fill', palette.fill);
    fillRect.setAttribute('fill-opacity', palette.fillOpacity);
    g.append(fillRect);

    const underline = createSvgElement('line');
    underline.setAttribute('data-katha-search-part', 'underline');
    if (isVertical) {
      const edgeX = rect.right - 1;
      underline.setAttribute('x1', String(edgeX));
      underline.setAttribute('y1', String(rect.top));
      underline.setAttribute('x2', String(edgeX));
      underline.setAttribute('y2', String(rect.bottom));
    } else {
      const edgeY = rect.bottom - 1;
      underline.setAttribute('x1', String(rect.left));
      underline.setAttribute('y1', String(edgeY));
      underline.setAttribute('x2', String(rect.right));
      underline.setAttribute('y2', String(edgeY));
    }
    underline.setAttribute('stroke', palette.stroke);
    underline.setAttribute('stroke-width', '2');
    g.append(underline);
  }

  return g;
}

const NODE_TYPE_ELEMENT = 1;
const NODE_TYPE_TEXT = 3;

/**
 * Non-content element names whose subtrees must be excluded from search text.
 *
 * `EPUB.loadDocument()` parses raw archive XHTML without passing through
 * `book.transformTarget`, so hostile `<script>`, `<style>`, `<template>`, etc.
 * must be rejected explicitly during text walking.
 */
export const EXCLUDED_SEARCH_TAGS: ReadonlySet<string> = new Set([
  'head',
  'script',
  'style',
  'noscript',
  'template',
  'iframe',
  'object',
  'embed',
  'applet',
  'title',
]);

/** Active tags stripped by the sanitizer from rendered chapter documents. */
const SANITIZER_STRIPPED_TAGS: ReadonlySet<string> = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'applet',
]);

const BLOCK_TAG_NAMES: ReadonlySet<string> = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'br',
  'caption',
  'dd',
  'div',
  'dl',
  'dt',
  'figcaption',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'td',
  'th',
  'tr',
  'ul',
]);

function getTagNameLower(node: Node): string {
  const el = node as { localName?: unknown; tagName?: unknown; nodeName?: unknown };
  if (typeof el.localName === 'string' && el.localName.length > 0) {
    return el.localName.toLowerCase();
  }
  if (typeof el.tagName === 'string' && el.tagName.length > 0) {
    return el.tagName.toLowerCase();
  }
  if (typeof el.nodeName === 'string' && el.nodeName.length > 0) {
    return el.nodeName.toLowerCase();
  }
  return '';
}

function hasExcludedAncestor(node: Node, root: Node): boolean {
  let current: Node | null = node.parentNode;
  while (current && current !== root) {
    if (current.nodeType === NODE_TYPE_ELEMENT && EXCLUDED_SEARCH_TAGS.has(getTagNameLower(current))) {
      return true;
    }
    current = current.parentNode;
  }
  return false;
}

function findBlockAncestor(node: Node, root: Node): Node | null {
  let current: Node | null = node.parentNode;
  while (current && current !== root) {
    if (current.nodeType === NODE_TYPE_ELEMENT && BLOCK_TAG_NAMES.has(getTagNameLower(current))) {
      return current;
    }
    current = current.parentNode;
  }
  return root;
}

interface TextSegment {
  readonly node: Text;
  readonly start: number;
  readonly end: number;
}

function collectVisibleTextNodes(doc: Document): Text[] {
  const root: Node | null = doc.body ?? doc.documentElement ?? null;
  if (!root) {
    return [];
  }
  if (root.nodeType === NODE_TYPE_ELEMENT && EXCLUDED_SEARCH_TAGS.has(getTagNameLower(root))) {
    return [];
  }

  const nodes: Text[] = [];

  if (typeof doc.createTreeWalker === 'function' && typeof NodeFilter !== 'undefined') {
    const walker = doc.createTreeWalker(
      root,
      NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
      {
        acceptNode(candidate: Node): number {
          if (candidate.nodeType === NODE_TYPE_ELEMENT) {
            return EXCLUDED_SEARCH_TAGS.has(getTagNameLower(candidate))
              ? NodeFilter.FILTER_REJECT
              : NodeFilter.FILTER_SKIP;
          }
          if (candidate.nodeType === NODE_TYPE_TEXT) {
            return hasExcludedAncestor(candidate, root)
              ? NodeFilter.FILTER_REJECT
              : NodeFilter.FILTER_ACCEPT;
          }
          return NodeFilter.FILTER_SKIP;
        },
      },
    );

    let current = walker.nextNode();
    while (current) {
      if (current.nodeType === NODE_TYPE_TEXT) {
        nodes.push(current as Text);
      }
      current = walker.nextNode();
    }
    return nodes;
  }

  // Fallback recursive walker for minimal DOM environments without TreeWalker
  const visit = (node: Node): void => {
    if (node.nodeType === NODE_TYPE_ELEMENT) {
      if (EXCLUDED_SEARCH_TAGS.has(getTagNameLower(node))) {
        return;
      }
    } else if (node.nodeType === NODE_TYPE_TEXT) {
      nodes.push(node as Text);
      return;
    }
    const children = node.childNodes;
    if (!children) return;
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child) {
        visit(child);
      }
    }
  };
  visit(root);
  return nodes;
}

function buildTextIndex(doc: Document): { readonly fullText: string; readonly segments: readonly TextSegment[] } {
  const root: Node | null = doc.body ?? doc.documentElement ?? null;
  if (!root) {
    return { fullText: '', segments: [] };
  }

  const textNodes = collectVisibleTextNodes(doc);
  const segments: TextSegment[] = [];
  let fullText = '';
  let previousBlock: Node | null = null;

  for (const textNode of textNodes) {
    const raw = textNode.nodeValue ?? '';
    if (raw.length === 0) {
      continue;
    }
    const block = findBlockAncestor(textNode, root);
    if (previousBlock !== null && block !== previousBlock && fullText.length > 0 && !/\s$/.test(fullText)) {
      fullText += ' ';
    }
    const start = fullText.length;
    fullText += raw;
    const end = fullText.length;
    segments.push({ node: textNode, start, end });
    previousBlock = block;
  }

  return { fullText, segments };
}

function createCfiFilter(): ((node: Node) => number) | undefined {
  if (typeof NodeFilter === 'undefined') {
    return undefined;
  }
  return (node: Node): number => {
    if (node.nodeType === NODE_TYPE_ELEMENT && SANITIZER_STRIPPED_TAGS.has(getTagNameLower(node))) {
      return NodeFilter.FILTER_REJECT;
    }
    return NodeFilter.FILTER_ACCEPT;
  };
}

function locateSegmentPosition(
  segments: readonly TextSegment[],
  offset: number,
  isEnd: boolean,
): { readonly node: Text; readonly offset: number } | null {
  for (const segment of segments) {
    if (isEnd) {
      if (offset >= segment.start && offset <= segment.end) {
        const local = Math.min(Math.max(0, offset - segment.start), segment.node.nodeValue?.length ?? 0);
        return { node: segment.node, offset: local };
      }
    } else if (offset >= segment.start && offset < segment.end) {
      const local = Math.min(Math.max(0, offset - segment.start), segment.node.nodeValue?.length ?? 0);
      return { node: segment.node, offset: local };
    }
  }
  // If an offset landed on a synthetic block-boundary space, snap to the nearest adjacent segment
  for (const segment of segments) {
    if (!isEnd && segment.start >= offset) {
      return { node: segment.node, offset: 0 };
    }
  }
  if (isEnd) {
    for (let i = segments.length - 1; i >= 0; i -= 1) {
      const segment = segments[i];
      if (segment && segment.end <= offset) {
        return { node: segment.node, offset: segment.node.nodeValue?.length ?? 0 };
      }
    }
  }
  return null;
}

function collapseSpaces(text: string): string {
  return text.replace(/\s+/g, ' ');
}

function buildSnippet(
  fullText: string,
  matchStart: number,
  matchEnd: number,
  contextChars: number,
): SearchSnippet {
  const beforeStart = Math.max(0, matchStart - contextChars);
  const afterEnd = Math.min(fullText.length, matchEnd + contextChars);

  let before = collapseSpaces(fullText.slice(beforeStart, matchStart)).replace(/^\s+/, '');
  const match = collapseSpaces(fullText.slice(matchStart, matchEnd));
  let after = collapseSpaces(fullText.slice(matchEnd, afterEnd)).replace(/\s+$/, '');

  if (beforeStart > 0 && before.length > 0) {
    before = `…${before}`;
  }
  if (afterEnd < fullText.length && after.length > 0) {
    after = `${after}…`;
  }

  return { before, match, after };
}

function buildMatchCfi(
  doc: Document,
  sectionCfi: string | undefined,
  segments: readonly TextSegment[],
  matchStart: number,
  matchEnd: number,
  cfiFilter: ((node: Node) => number) | undefined,
): string {
  const startPos = locateSegmentPosition(segments, matchStart, false);
  const endPos = locateSegmentPosition(segments, matchEnd, true);

  if (startPos && endPos && typeof doc.createRange === 'function') {
    try {
      const range = doc.createRange();
      range.setStart(startPos.node, startPos.offset);
      range.setEnd(endPos.node, endPos.offset);
      const rangeCfi = fromRange(range, cfiFilter);
      if (rangeCfi) {
        return sectionCfi ? joinIndir(sectionCfi, rangeCfi) : rangeCfi;
      }
    } catch {
      // Fall back to section-level CFI if range serialization fails
    }
  }

  return sectionCfi ?? '';
}

export interface SearchDocumentOptions {
  readonly sectionIndex: number;
  readonly sectionTitle: string;
  readonly sectionCfi?: string;
  readonly contextChars?: number;
  readonly remainingLimit?: number;
}

/**
 * Searches a single parsed EPUB chapter document for case-insensitive plain-text matches.
 */
export function searchDocument(
  doc: Document,
  query: string,
  options: SearchDocumentOptions,
): { readonly matches: SearchMatch[]; readonly truncated: boolean } {
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    return { matches: [], truncated: false };
  }

  const contextChars = Math.max(0, options.contextChars ?? DEFAULT_SNIPPET_CONTEXT_CHARS);
  const remainingLimit = Math.max(0, options.remainingLimit ?? DEFAULT_MAX_SEARCH_RESULTS);
  if (remainingLimit === 0) {
    return { matches: [], truncated: false };
  }

  const { fullText, segments } = buildTextIndex(doc);
  if (fullText.length === 0 || segments.length === 0) {
    return { matches: [], truncated: false };
  }

  const haystack = fullText.toLowerCase();
  const needle = trimmed.toLowerCase();
  const cfiFilter = createCfiFilter();

  const matches: SearchMatch[] = [];
  let truncated = false;
  let searchFrom = 0;

  while (searchFrom < haystack.length) {
    const foundIndex = haystack.indexOf(needle, searchFrom);
    if (foundIndex < 0) {
      break;
    }
    if (matches.length >= remainingLimit) {
      truncated = true;
      break;
    }

    const matchEnd = foundIndex + needle.length;
    const cfi = buildMatchCfi(doc, options.sectionCfi, segments, foundIndex, matchEnd, cfiFilter);
    const snippet = buildSnippet(fullText, foundIndex, matchEnd, contextChars);

    matches.push({
      cfi,
      sectionIndex: options.sectionIndex,
      sectionTitle: options.sectionTitle,
      snippet,
    });

    searchFrom = matchEnd;
  }

  return { matches, truncated };
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Search aborted', 'AbortError');
  }
  const err = new Error('Search aborted');
  err.name = 'AbortError';
  return err;
}

function resolveSectionTitle(sections: readonly SectionInfo[], sectionIndex: number): string {
  const rawTitle = sections[sectionIndex]?.title;
  if (typeof rawTitle === 'string') {
    const trimmed = rawTitle.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return `Section ${sectionIndex + 1}`;
}

export function resolveSearchMatchTarget(
  book: EPUB,
  sections: readonly SectionInfo[],
  match: SearchMatch,
): ResolvedNavigationTarget | null {
  const rawCfi = match.cfi.trim();
  if (rawCfi.length > 0 && typeof book.resolveCFI === 'function') {
    try {
      const resolved = book.resolveCFI(rawCfi);
      if (
        resolved &&
        Number.isInteger(resolved.index) &&
        resolved.index >= 0 &&
        resolved.index < sections.length
      ) {
        const safeAnchor = (doc: Document): Element | Range | number => {
          try {
            return resolved.anchor(doc) ?? 0;
          } catch {
            return 0;
          }
        };
        return { index: resolved.index, anchor: safeAnchor };
      }
    } catch {
      // Fall back to sectionIndex below
    }
  }

  if (Number.isInteger(match.sectionIndex) && match.sectionIndex >= 0 && match.sectionIndex < sections.length) {
    return { index: match.sectionIndex };
  }
  return null;
}

export interface CreateOverlayerDetail {
  readonly doc: Document;
  readonly index: number;
  readonly attach: (overlayer: Overlayer) => void;
}

export interface SearchControllerOptions {
  readonly book: EPUB;
  readonly sections: readonly SectionInfo[];
  readonly getRendererEl: () => FoliateRendererElement | null;
  readonly isFixedLayout: boolean | ((sectionIndex: number) => boolean);
  readonly navigateToTarget?: (target: ResolvedNavigationTarget) => Promise<void>;
  readonly getPosition: () => BookPosition;
  readonly setPosition: (next: BookPosition, notify?: boolean) => BookPosition;
  readonly getTheme?: () => ReadingTheme | undefined;
  readonly isClosed: () => boolean;
  readonly assertOpen: () => void;
}

export interface SearchController {
  search(query: string, options?: SearchOptions): Promise<SearchResult>;
  goToSearchMatch(match: SearchMatch): Promise<BookPosition | null>;
  clearSearchHighlights(): void;
  redraw(theme?: ReadingTheme): void;
  clearAttachedOverlayers(): void;
  attachOverlayer(index: number, doc: Document, overlayer: Overlayer): void;
  handleCreateOverlayer(detail: CreateOverlayerDetail): void;
  destroy(): void;
}

export function createSearchController(options: SearchControllerOptions): SearchController {
  const {
    book,
    sections,
    getRendererEl,
    isFixedLayout,
    navigateToTarget,
    getPosition,
    setPosition,
    getTheme,
    isClosed,
    assertOpen,
  } = options;

  const isSectionFixed = (sectionIndex: number): boolean =>
    typeof isFixedLayout === 'function' ? isFixedLayout(sectionIndex) : isFixedLayout;

  let searchToken = 0;
  let activeTheme: ReadingTheme | undefined = getTheme?.();
  let activeHighlight: { readonly cfi: string; readonly sectionIndex: number } | null = null;
  let pendingRedrawFrame: number | null = null;
  const attachedOverlayers = new Map<number, { readonly doc: Document; readonly overlayer: Overlayer }>();

  const removeHighlightFromOverlayer = (overlayer: unknown): void => {
    if (
      overlayer !== null &&
      typeof overlayer === 'object' &&
      'remove' in overlayer &&
      typeof (overlayer as { remove?: unknown }).remove === 'function'
    ) {
      try {
        (overlayer as Overlayer).remove(SEARCH_HIGHLIGHT_KEY);
      } catch {
        // Ignore stale overlayer cleanup errors
      }
    }
  };

  const drawHighlightOnOverlayer = (
    doc: Document,
    overlayer: Overlayer,
    cfi: string,
    sectionIndex: number,
  ): void => {
    if (isSectionFixed(sectionIndex) || typeof book.resolveCFI !== 'function' || cfi.trim().length === 0) {
      return;
    }
    try {
      const resolved = book.resolveCFI(cfi.trim());
      if (!resolved) {
        return;
      }
      const target = resolved.anchor(doc);
      if (!target) {
        return;
      }
      let range: Range | null = null;
      if (typeof (target as Range).getClientRects === 'function') {
        range = target as Range;
      } else if (typeof doc.createRange === 'function') {
        const elementRange = doc.createRange();
        elementRange.selectNodeContents(target as Node);
        range = elementRange;
      }
      if (!range) {
        return;
      }
      const writingMode = readWritingMode(doc);
      overlayer.add(SEARCH_HIGHLIGHT_KEY, range, (rects) =>
        drawSearchMatchHighlight(rects, {
          ...(activeTheme !== undefined ? { theme: activeTheme } : {}),
          ...(writingMode !== undefined ? { writingMode } : {}),
          forcedColors: isSearchForcedColorsActive(),
        }),
      );
    } catch {
      // Non-fatal: navigation still succeeds even if highlight geometry cannot be drawn
    }
  };

  const clearSearchHighlights = (): void => {
    activeHighlight = null;
    for (const entry of attachedOverlayers.values()) {
      removeHighlightFromOverlayer(entry.overlayer);
    }
    const rendererEl = getRendererEl();
    if (rendererEl && 'getContents' in rendererEl && typeof rendererEl.getContents === 'function') {
      try {
        for (const item of rendererEl.getContents()) {
          if (item?.overlayer) {
            removeHighlightFromOverlayer(item.overlayer);
          }
        }
      } catch {
        // Ignore cleanup errors on detached views
      }
    }
  };

  const applyActiveHighlight = (rendererEl: FoliateRendererElement | null): void => {
    if (!activeHighlight || isSectionFixed(activeHighlight.sectionIndex)) {
      return;
    }
    const { cfi, sectionIndex } = activeHighlight;
    let applied = false;

    if (rendererEl && 'getContents' in rendererEl && typeof rendererEl.getContents === 'function') {
      try {
        for (const item of rendererEl.getContents()) {
          if (item && item.index === sectionIndex && item.doc && item.overlayer) {
            drawHighlightOnOverlayer(item.doc, item.overlayer as Overlayer, cfi, sectionIndex);
            applied = true;
          }
        }
      } catch {
        // Fall through to tracked map
      }
    }

    if (!applied) {
      const tracked = attachedOverlayers.get(sectionIndex);
      if (tracked) {
        drawHighlightOnOverlayer(tracked.doc, tracked.overlayer, cfi, sectionIndex);
      }
    }
  };

  const attachOverlayer = (index: number, doc: Document, overlayer: Overlayer): void => {
    if (isSectionFixed(index) || isClosed()) {
      return;
    }
    attachedOverlayers.set(index, { doc, overlayer });
    if (activeHighlight && activeHighlight.sectionIndex === index) {
      drawHighlightOnOverlayer(doc, overlayer, activeHighlight.cfi, index);
    }
  };

  const handleCreateOverlayer = (detail: CreateOverlayerDetail): void => {
    if (isSectionFixed(detail.index) || isClosed()) {
      return;
    }
    const overlayer = new Overlayer();
    detail.attach(overlayer);
    attachOverlayer(detail.index, detail.doc, overlayer);
  };

  const search = async (query: string, searchOptions?: SearchOptions): Promise<SearchResult> => {
    assertOpen();
    const trimmed = query.trim();
    const token = ++searchToken;
    const signal = searchOptions?.signal;

    if (signal?.aborted) {
      throw createAbortError();
    }

    if (trimmed.length === 0) {
      return { query: trimmed, matches: [], truncated: false };
    }

    const maxResults = Math.max(1, searchOptions?.maxResults ?? DEFAULT_MAX_SEARCH_RESULTS);
    const contextChars = Math.max(0, searchOptions?.contextChars ?? DEFAULT_SNIPPET_CONTEXT_CHARS);
    const allMatches: SearchMatch[] = [];
    let truncated = false;

    for (let i = 0; i < book.sections.length; i += 1) {
      if (isClosed() || token !== searchToken || signal?.aborted) {
        if (signal?.aborted) {
          throw createAbortError();
        }
        return { query: trimmed, matches: [], truncated: false };
      }

      const section = book.sections[i];
      if (!section || typeof section.createDocument !== 'function') {
        continue;
      }

      let doc: Document;
      try {
        doc = await section.createDocument();
      } catch {
        continue;
      }

      if (isClosed() || token !== searchToken || signal?.aborted) {
        if (signal?.aborted) {
          throw createAbortError();
        }
        return { query: trimmed, matches: [], truncated: false };
      }

      const remaining = maxResults - allMatches.length;
      if (remaining <= 0) {
        truncated = true;
        break;
      }

      const result = searchDocument(doc, trimmed, {
        sectionIndex: i,
        sectionTitle: resolveSectionTitle(sections, i),
        ...(section.cfi !== undefined ? { sectionCfi: section.cfi } : {}),
        contextChars,
        remainingLimit: remaining,
      });

      allMatches.push(...result.matches);
      if (result.truncated) {
        truncated = true;
        break;
      }
    }

    return {
      query: trimmed,
      matches: allMatches,
      truncated,
    };
  };

  const goToSearchMatch = async (match: SearchMatch): Promise<BookPosition | null> => {
    assertOpen();
    const target = resolveSearchMatchTarget(book, sections, match);
    if (!target) {
      return null;
    }

    clearSearchHighlights();
    const targetIsFixed = isSectionFixed(target.index);
    if (!targetIsFixed && match.cfi.trim().length > 0) {
      activeHighlight = { cfi: match.cfi.trim(), sectionIndex: target.index };
    }

    const rendererEl = getRendererEl();
    if (rendererEl) {
      const prevPosition = getPosition();
      if (navigateToTarget) {
        await navigateToTarget(target);
      } else {
        await rendererEl.goTo(target);
      }
      if (!targetIsFixed) {
        applyActiveHighlight(getRendererEl());
      }
      const current = getPosition();
      if (current !== prevPosition && current.sectionIndex === target.index) {
        return current;
      }
    }

    const fallbackCfi = match.cfi.trim() || book.sections[target.index]?.cfi;
    return setPosition({
      sectionIndex: target.index,
      characterOffset: 0,
      ...(fallbackCfi !== undefined ? { cfi: fallbackCfi } : {}),
    });
  };

  const redraw = (theme?: ReadingTheme): void => {
    if (isClosed()) {
      return;
    }
    if (theme !== undefined) {
      activeTheme = theme;
    } else if (getTheme) {
      activeTheme = getTheme();
    }
    applyActiveHighlight(getRendererEl());
    if (typeof requestAnimationFrame === 'function') {
      if (pendingRedrawFrame !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(pendingRedrawFrame);
      }
      pendingRedrawFrame = requestAnimationFrame(() => {
        pendingRedrawFrame = null;
        if (isClosed()) return;
        applyActiveHighlight(getRendererEl());
      });
    }
  };

  const forcedColorsMql = getForcedColorsMediaQuery();
  const handleForcedColorsChange = (): void => {
    if (isClosed()) {
      return;
    }
    redraw();
  };
  if (forcedColorsMql) {
    if (typeof forcedColorsMql.addEventListener === 'function') {
      forcedColorsMql.addEventListener('change', handleForcedColorsChange);
    } else if (typeof forcedColorsMql.addListener === 'function') {
      forcedColorsMql.addListener(handleForcedColorsChange);
    }
  }

  const clearAttachedOverlayers = (): void => {
    attachedOverlayers.clear();
  };

  const destroy = (): void => {
    searchToken += 1;
    if (forcedColorsMql) {
      if (typeof forcedColorsMql.removeEventListener === 'function') {
        forcedColorsMql.removeEventListener('change', handleForcedColorsChange);
      } else if (typeof forcedColorsMql.removeListener === 'function') {
        forcedColorsMql.removeListener(handleForcedColorsChange);
      }
    }
    if (pendingRedrawFrame !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pendingRedrawFrame);
      pendingRedrawFrame = null;
    }
    clearSearchHighlights();
    attachedOverlayers.clear();
  };

  return {
    search,
    goToSearchMatch,
    clearSearchHighlights,
    redraw,
    clearAttachedOverlayers,
    attachOverlayer,
    handleCreateOverlayer,
    destroy,
  };
}
