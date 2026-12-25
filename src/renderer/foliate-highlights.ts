import type {
  BookMetadata,
  BookPosition,
  HighlightAnnotation,
  HighlightSelection,
  HighlightSentenceStep,
  ReadingTheme,
  SectionInfo,
  TextSelectionChangeHandler,
} from './contract';
import type { FoliateRendererElement } from './foliate-lifecycle';
import {
  buildRangeCfi,
  collectDocumentSentenceRanges,
  computeSectionCharacterOffset,
} from './sentence-anchor';
import type { EPUB } from './vendor/foliate-js/epub.js';
import type { Overlayer } from './vendor/foliate-js/overlayer.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const HIGHLIGHT_KEY_PREFIX = 'katha-highlight-';
const HIGHLIGHT_PREVIEW_KEY = 'katha-highlight-preview';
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

export function isForcedColorsActive(): boolean {
  return Boolean(getForcedColorsMediaQuery()?.matches);
}

export interface HighlightVisualPalette {
  readonly fill: string;
  readonly fillOpacity: string;
  readonly stroke: string;
  readonly previewFill: string;
  readonly previewStroke: string;
}

export function getHighlightPalette(
  theme?: ReadingTheme,
  forcedColors: boolean = isForcedColorsActive(),
): HighlightVisualPalette {
  if (forcedColors) {
    return {
      fill: 'Highlight',
      fillOpacity: '0.24',
      stroke: 'CanvasText',
      previewFill: 'Highlight',
      previewStroke: 'Highlight',
    };
  }
  if (theme === 'high-contrast') {
    return {
      fill: '#fde047',
      fillOpacity: '0.18',
      stroke: '#ffffff',
      previewFill: '#9cc2ff',
      previewStroke: '#ffffff',
    };
  }
  if (theme === 'dark') {
    return {
      fill: '#fbbf24',
      fillOpacity: '0.26',
      stroke: '#fcd34d',
      previewFill: '#9cc2ff',
      previewStroke: '#9cc2ff',
    };
  }
  if (theme === 'sepia') {
    return {
      fill: '#f59e0b',
      fillOpacity: '0.24',
      stroke: '#78350f',
      previewFill: '#0b4f8c',
      previewStroke: '#0b4f8c',
    };
  }
  return {
    fill: '#f59e0b',
    fillOpacity: '0.24',
    stroke: '#92400e',
    previewFill: '#0b4f8c',
    previewStroke: '#0b4f8c',
  };
}

export interface DrawAccessibleHighlightOptions {
  readonly id: string;
  readonly hasNote: boolean;
  readonly theme?: ReadingTheme;
  readonly writingMode?: string;
  readonly forcedColors?: boolean;
}

function createSvgElement(tag: string): SVGElement {
  return document.createElementNS(SVG_NS, tag);
}

function applyForcedColorAdjust(element: SVGElement, forcedColors: boolean): void {
  if (forcedColors && element.style && typeof element.style.setProperty === 'function') {
    element.style.setProperty('forced-color-adjust', 'auto');
  }
}

/**
 * Draws a reader highlight using more than colour alone:
 * - translucent background fill rects
 * - crisp bottom (or inline-end in vertical writing mode) underline bar
 * - dashed underline + compact note marker badge when the highlight has a note
 */
export function drawAccessibleHighlight(
  rects: Iterable<DOMRectReadOnly>,
  options: DrawAccessibleHighlightOptions,
): SVGElement {
  const forcedColors = options.forcedColors ?? isForcedColorsActive();
  const palette = getHighlightPalette(options.theme, forcedColors);
  const isVertical = options.writingMode === 'vertical-rl' || options.writingMode === 'vertical-lr';
  const g = createSvgElement('g');
  g.setAttribute('data-katha-highlight-id', options.id);
  g.setAttribute('data-has-note', options.hasNote ? 'true' : 'false');
  applyForcedColorAdjust(g, forcedColors);

  const validRects: DOMRectReadOnly[] = [];
  for (const rect of rects) {
    if (rect.width > 0 && rect.height > 0) {
      validRects.push(rect);
    }
  }

  for (const rect of validRects) {
    const fillRect = createSvgElement('rect');
    fillRect.setAttribute('data-katha-highlight-part', 'fill');
    fillRect.setAttribute('x', String(rect.left));
    fillRect.setAttribute('y', String(rect.top));
    fillRect.setAttribute('width', String(rect.width));
    fillRect.setAttribute('height', String(rect.height));
    fillRect.setAttribute('fill', palette.fill);
    fillRect.setAttribute('fill-opacity', palette.fillOpacity);
    g.append(fillRect);

    const underline = createSvgElement('line');
    underline.setAttribute('data-katha-highlight-part', 'underline');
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
    underline.setAttribute('stroke-width', options.hasNote ? '2.5' : '2');
    if (options.hasNote) {
      underline.setAttribute('stroke-dasharray', '5 2');
    }
    g.append(underline);
  }

  if (options.hasNote && validRects.length > 0) {
    const last = validRects[validRects.length - 1]!;
    const marker = createSvgElement('rect');
    marker.setAttribute('data-katha-highlight-part', 'note-marker');
    marker.setAttribute('x', String(Math.max(0, last.right - 6)));
    marker.setAttribute('y', String(Math.max(0, last.top)));
    marker.setAttribute('width', '6');
    marker.setAttribute('height', '6');
    marker.setAttribute('rx', '1');
    marker.setAttribute('fill', palette.stroke);
    g.append(marker);
  }

  return g;
}

export function drawSelectionPreview(
  rects: Iterable<DOMRectReadOnly>,
  options?: { readonly theme?: ReadingTheme; readonly forcedColors?: boolean },
): SVGElement {
  const forcedColors = options?.forcedColors ?? isForcedColorsActive();
  const palette = getHighlightPalette(options?.theme, forcedColors);
  const g = createSvgElement('g');
  g.setAttribute('data-katha-highlight-preview', 'true');
  applyForcedColorAdjust(g, forcedColors);

  for (const rect of rects) {
    if (rect.width <= 0 || rect.height <= 0) {
      continue;
    }
    const el = createSvgElement('rect');
    el.setAttribute('x', String(rect.left));
    el.setAttribute('y', String(rect.top));
    el.setAttribute('width', String(rect.width));
    el.setAttribute('height', String(rect.height));
    el.setAttribute('rx', '2');
    el.setAttribute('fill', palette.previewFill);
    el.setAttribute('fill-opacity', '0.14');
    el.setAttribute('stroke', palette.previewStroke);
    el.setAttribute('stroke-width', '2');
    el.setAttribute('stroke-dasharray', '4 2');
    g.append(el);
  }

  return g;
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

function readDocLanguage(doc: Document, fallback?: string): string | undefined {
  const candidates = [
    doc.documentElement?.getAttribute?.('lang'),
    doc.documentElement?.getAttribute?.('xml:lang'),
    doc.body?.getAttribute?.('lang'),
    doc.body?.getAttribute?.('xml:lang'),
    fallback,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return undefined;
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

export interface HighlightsControllerOptions {
  readonly book: EPUB;
  readonly sections: readonly SectionInfo[];
  readonly metadata: BookMetadata;
  readonly getRendererEl: () => FoliateRendererElement | null;
  readonly isFixedLayout: boolean | ((sectionIndex: number) => boolean);
  readonly getPosition: () => BookPosition;
  readonly getTheme: () => ReadingTheme | undefined;
  readonly onTextSelectionChange?: TextSelectionChangeHandler;
  readonly isClosed: () => boolean;
  readonly assertOpen: () => void;
}

export interface HighlightsController {
  attachOverlayer(index: number, doc: Document, overlayer: Overlayer): void;
  handleDocumentLoaded(doc: Document, sectionIndex: number | undefined): void;
  getSelectedTextRange(): HighlightSelection | null;
  selectSentenceForHighlight(step?: HighlightSentenceStep, extend?: boolean): HighlightSelection | null;
  clearHighlightSelection(): void;
  setHighlights(highlights: readonly HighlightAnnotation[]): void;
  redraw(theme?: ReadingTheme): void;
  clearAttachedOverlayers(): void;
  destroy(): void;
}

interface KeyboardRangeState {
  readonly sectionIndex: number;
  readonly startSentenceIndex: number;
  readonly endSentenceIndex: number;
}

export function createHighlightsController(options: HighlightsControllerOptions): HighlightsController {
  const {
    book,
    sections,
    metadata,
    getRendererEl,
    isFixedLayout,
    getPosition,
    getTheme,
    onTextSelectionChange,
    isClosed,
    assertOpen,
  } = options;

  const isSectionFixed = (sectionIndex: number): boolean =>
    typeof isFixedLayout === 'function' ? isFixedLayout(sectionIndex) : isFixedLayout;

  let annotations: HighlightAnnotation[] = [];
  let activeTheme: ReadingTheme | undefined = getTheme();
  const attachedOverlayers = new Map<number, { readonly doc: Document; readonly overlayer: Overlayer }>();
  const drawnKeysBySection = new Map<number, Set<string>>();
  const loadedDocs = new Map<number, Document>();
  let keyboardRangeState: KeyboardRangeState | null = null;
  let activePreview: { readonly sectionIndex: number; readonly range: Range } | null = null;
  let suppressSelectionEvents = false;
  let lastNotifiedSelectionCfi: string | null = null;
  let pendingRedrawFrame: number | null = null;

  const getLoadedSectionDocument = (sectionIndex: number): Document | null => {
    const rendererEl = getRendererEl();
    if (rendererEl && 'getContents' in rendererEl && typeof rendererEl.getContents === 'function') {
      try {
        for (const item of rendererEl.getContents()) {
          if (item && item.index === sectionIndex && item.doc) {
            return item.doc;
          }
        }
      } catch {
        // Fall back to tracked maps
      }
    }
    return attachedOverlayers.get(sectionIndex)?.doc ?? loadedDocs.get(sectionIndex) ?? null;
  };

  const buildSelectionFromRange = (
    doc: Document,
    sectionIndex: number,
    range: Range,
    extra?: { readonly sentenceIndex?: number; readonly sentenceCount?: number },
  ): HighlightSelection | null => {
    const rawText = typeof range.toString === 'function' ? range.toString() : '';
    const text = rawText.replace(/\s+/g, ' ').trim();
    if (text.length === 0) {
      return null;
    }
    const sectionCfi = book.sections[sectionIndex]?.cfi;
    const cfi = buildRangeCfi(sectionCfi, range);
    if (!cfi) {
      return null;
    }
    const characterOffset = computeSectionCharacterOffset(doc, range.startContainer, range.startOffset);
    return {
      cfi,
      sectionIndex,
      characterOffset,
      sectionTitle: resolveSectionTitle(sections, sectionIndex),
      text,
      ...(extra?.sentenceIndex !== undefined ? { sentenceIndex: extra.sentenceIndex } : {}),
      ...(extra?.sentenceCount !== undefined ? { sentenceCount: extra.sentenceCount } : {}),
    };
  };

  const removeOverlayKey = (overlayer: Overlayer, key: string): void => {
    try {
      overlayer.remove(key);
    } catch {
      // Ignore stale overlayer cleanup errors
    }
  };

  const drawSingleAnnotation = (
    doc: Document,
    overlayer: Overlayer,
    annotation: HighlightAnnotation,
  ): boolean => {
    if (isSectionFixed(annotation.sectionIndex) || typeof book.resolveCFI !== 'function') {
      return false;
    }
    try {
      const resolved = book.resolveCFI(annotation.cfi.trim());
      if (!resolved) {
        return false;
      }
      const target = resolved.anchor(doc);
      if (!target) {
        return false;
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
        return false;
      }
      const key = `${HIGHLIGHT_KEY_PREFIX}${annotation.id}`;
      const writingMode = readWritingMode(doc);
      const drawOptions: DrawAccessibleHighlightOptions = {
        id: annotation.id,
        hasNote: annotation.hasNote,
        ...(activeTheme !== undefined ? { theme: activeTheme } : {}),
        ...(writingMode !== undefined ? { writingMode } : {}),
      };
      overlayer.add(key, range, (rects) =>
        drawAccessibleHighlight(rects, {
          ...drawOptions,
          forcedColors: isForcedColorsActive(),
        }),
      );
      return true;
    } catch {
      return false;
    }
  };

  const syncSectionOverlayer = (sectionIndex: number, doc: Document, overlayer: Overlayer): void => {
    if (isSectionFixed(sectionIndex) || isClosed()) {
      return;
    }
    const previousKeys = drawnKeysBySection.get(sectionIndex) ?? new Set<string>();
    for (const key of previousKeys) {
      removeOverlayKey(overlayer, key);
    }
    const nextKeys = new Set<string>();
    for (const annotation of annotations) {
      if (annotation.sectionIndex !== sectionIndex) {
        continue;
      }
      if (drawSingleAnnotation(doc, overlayer, annotation)) {
        nextKeys.add(`${HIGHLIGHT_KEY_PREFIX}${annotation.id}`);
      }
    }
    drawnKeysBySection.set(sectionIndex, nextKeys);

    removeOverlayKey(overlayer, HIGHLIGHT_PREVIEW_KEY);
    if (activePreview && activePreview.sectionIndex === sectionIndex) {
      try {
        overlayer.add(HIGHLIGHT_PREVIEW_KEY, activePreview.range, (rects) =>
          drawSelectionPreview(rects, {
            ...(activeTheme !== undefined ? { theme: activeTheme } : {}),
            forcedColors: isForcedColorsActive(),
          }),
        );
      } catch {
        // Ignore detached preview range
      }
    }
  };

  const syncAllAttachedOverlayers = (): void => {
    const visited = new Set<number>();
    const rendererEl = getRendererEl();
    if (rendererEl && 'getContents' in rendererEl && typeof rendererEl.getContents === 'function') {
      try {
        for (const item of rendererEl.getContents()) {
          if (item && typeof item.index === 'number' && item.doc && item.overlayer) {
            syncSectionOverlayer(item.index, item.doc, item.overlayer as Overlayer);
            visited.add(item.index);
          }
        }
      } catch {
        // Fall through to tracked overlayers
      }
    }
    for (const [sectionIndex, entry] of attachedOverlayers.entries()) {
      if (!visited.has(sectionIndex)) {
        syncSectionOverlayer(sectionIndex, entry.doc, entry.overlayer);
      }
    }
  };

  const readDocSelection = (doc: Document, sectionIndex: number): HighlightSelection | null => {
    const selection = doc.getSelection?.() ?? doc.defaultView?.getSelection?.() ?? null;
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      return null;
    }
    try {
      const range = selection.getRangeAt(0);
      if (range.collapsed) {
        return null;
      }
      return buildSelectionFromRange(doc, sectionIndex, range);
    } catch {
      return null;
    }
  };

  const notifySelectionFromDoc = (doc: Document, sectionIndex: number): void => {
    if (suppressSelectionEvents || isClosed() || !onTextSelectionChange) {
      return;
    }
    const selection = readDocSelection(doc, sectionIndex);
    const nextCfi = selection?.cfi ?? null;
    if (nextCfi === lastNotifiedSelectionCfi) {
      return;
    }
    lastNotifiedSelectionCfi = nextCfi;
    if (selection) {
      // Clear any stale keyboard range state when the user selects with pointer/native selection
      keyboardRangeState = null;
      activePreview = null;
      syncAllAttachedOverlayers();
    }
    onTextSelectionChange(selection);
  };

  const handleDocumentLoaded = (doc: Document, sectionIndex: number | undefined): void => {
    if (isClosed() || sectionIndex === undefined || !Number.isInteger(sectionIndex)) {
      return;
    }
    loadedDocs.set(sectionIndex, doc);
    if (typeof doc.addEventListener === 'function') {
      const handleSelectionUpdate = (): void => {
        notifySelectionFromDoc(doc, sectionIndex);
      };
      doc.addEventListener('selectionchange', handleSelectionUpdate);
      doc.addEventListener('mouseup', handleSelectionUpdate);
      doc.addEventListener('keyup', handleSelectionUpdate);
    }
  };

  const attachOverlayer = (index: number, doc: Document, overlayer: Overlayer): void => {
    if (isSectionFixed(index) || isClosed()) {
      return;
    }
    attachedOverlayers.set(index, { doc, overlayer });
    loadedDocs.set(index, doc);
    syncSectionOverlayer(index, doc, overlayer);
  };

  const getSelectedTextRange = (): HighlightSelection | null => {
    assertOpen();
    const currentIndex = getPosition().sectionIndex;
    const currentDoc = getLoadedSectionDocument(currentIndex);
    if (currentDoc) {
      const direct = readDocSelection(currentDoc, currentIndex);
      if (direct) {
        return direct;
      }
    }
    for (const [sectionIndex, doc] of loadedDocs.entries()) {
      if (sectionIndex === currentIndex) continue;
      const found = readDocSelection(doc, sectionIndex);
      if (found) {
        return found;
      }
    }
    if (activePreview) {
      const previewDoc = getLoadedSectionDocument(activePreview.sectionIndex);
      if (previewDoc) {
        return buildSelectionFromRange(previewDoc, activePreview.sectionIndex, activePreview.range);
      }
    }
    return null;
  };

  const selectSentenceForHighlight = (
    step: HighlightSentenceStep = 'current',
    extend = false,
  ): HighlightSelection | null => {
    assertOpen();
    const position = getPosition();
    const sectionIndex = position.sectionIndex;
    const doc = getLoadedSectionDocument(sectionIndex);
    if (!doc) {
      return null;
    }

    const language = readDocLanguage(doc, metadata.language);
    const sentences = collectDocumentSentenceRanges(doc, language);
    if (sentences.length === 0) {
      return null;
    }

    let startIdx: number;
    let endIdx: number;

    if (!keyboardRangeState || keyboardRangeState.sectionIndex !== sectionIndex) {
      const targetOffset = Math.max(0, position.characterOffset);
      let initialIdx = sentences.findIndex((s) => s.characterOffset >= targetOffset);
      if (initialIdx === -1) {
        initialIdx = sentences.length - 1;
      } else if (initialIdx > 0 && sentences[initialIdx]!.characterOffset > targetOffset) {
        const prev = sentences[initialIdx - 1]!;
        if (targetOffset < prev.characterOffset + prev.text.length) {
          initialIdx = initialIdx - 1;
        }
      }
      if (step === 'next') {
        initialIdx = Math.min(sentences.length - 1, initialIdx + 1);
      } else if (step === 'previous') {
        initialIdx = Math.max(0, initialIdx - 1);
      }
      startIdx = initialIdx;
      endIdx = initialIdx;
    } else {
      startIdx = Math.min(keyboardRangeState.startSentenceIndex, sentences.length - 1);
      endIdx = Math.min(keyboardRangeState.endSentenceIndex, sentences.length - 1);
      if (step === 'next') {
        if (extend) {
          endIdx = Math.min(sentences.length - 1, endIdx + 1);
        } else {
          const next = Math.min(sentences.length - 1, endIdx + 1);
          startIdx = next;
          endIdx = next;
        }
      } else if (step === 'previous') {
        if (extend) {
          if (endIdx > startIdx) {
            endIdx -= 1;
          } else {
            startIdx = Math.max(0, startIdx - 1);
          }
        } else {
          const prev = Math.max(0, startIdx - 1);
          startIdx = prev;
          endIdx = prev;
        }
      }
    }

    keyboardRangeState = {
      sectionIndex,
      startSentenceIndex: startIdx,
      endSentenceIndex: endIdx,
    };

    const startSentence = sentences[startIdx]!;
    const endSentence = sentences[endIdx]!;
    const combinedRange = doc.createRange();
    combinedRange.setStart(startSentence.range.startContainer, startSentence.range.startOffset);
    combinedRange.setEnd(endSentence.range.endContainer, endSentence.range.endOffset);

    activePreview = { sectionIndex, range: combinedRange };

    // Also mirror into document Selection for assistive tech & visual familiarity
    suppressSelectionEvents = true;
    try {
      const sel = doc.getSelection?.() ?? doc.defaultView?.getSelection?.() ?? null;
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(combinedRange);
      }
    } catch {
      // Non-fatal in minimal DOM environments
    } finally {
      suppressSelectionEvents = false;
    }

    const selectionPayload = buildSelectionFromRange(doc, sectionIndex, combinedRange, {
      sentenceIndex: startIdx + 1,
      sentenceCount: sentences.length,
    });
    lastNotifiedSelectionCfi = selectionPayload?.cfi ?? null;
    syncAllAttachedOverlayers();
    return selectionPayload;
  };

  const clearHighlightSelection = (): void => {
    keyboardRangeState = null;
    activePreview = null;
    lastNotifiedSelectionCfi = null;
    suppressSelectionEvents = true;
    try {
      for (const doc of loadedDocs.values()) {
        try {
          const sel = doc.getSelection?.() ?? doc.defaultView?.getSelection?.() ?? null;
          sel?.removeAllRanges();
        } catch {
          // Ignore detached document selection errors
        }
      }
    } finally {
      suppressSelectionEvents = false;
    }
    for (const entry of attachedOverlayers.values()) {
      removeOverlayKey(entry.overlayer, HIGHLIGHT_PREVIEW_KEY);
    }
  };

  const setHighlights = (next: readonly HighlightAnnotation[]): void => {
    if (isClosed()) {
      return;
    }
    annotations = [...next];
    syncAllAttachedOverlayers();
  };

  const redraw = (theme?: ReadingTheme): void => {
    if (isClosed()) {
      return;
    }
    if (theme !== undefined) {
      activeTheme = theme;
    } else {
      activeTheme = getTheme();
    }
    syncAllAttachedOverlayers();
    if (typeof requestAnimationFrame === 'function') {
      if (pendingRedrawFrame !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(pendingRedrawFrame);
      }
      pendingRedrawFrame = requestAnimationFrame(() => {
        pendingRedrawFrame = null;
        if (isClosed()) return;
        syncAllAttachedOverlayers();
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
    drawnKeysBySection.clear();
    loadedDocs.clear();
  };

  const destroy = (): void => {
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
    annotations = [];
    keyboardRangeState = null;
    activePreview = null;
    lastNotifiedSelectionCfi = null;
    attachedOverlayers.clear();
    drawnKeysBySection.clear();
    loadedDocs.clear();
  };

  return {
    attachOverlayer,
    handleDocumentLoaded,
    getSelectedTextRange,
    selectSentenceForHighlight,
    clearHighlightSelection,
    setHighlights,
    redraw,
    clearAttachedOverlayers,
    destroy,
  };
}
