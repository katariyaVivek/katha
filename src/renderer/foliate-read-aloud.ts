import type { BookSentence } from './contract';
import type { FoliateEngineKind, FoliateRendererElement } from './foliate-lifecycle';
import type { FoliateRoll } from './foliate-roll';
import { resolveSentenceRangeInDocument } from './sentence-anchor';
import type { FixedLayout } from './vendor/foliate-js/fixed-layout.js';
import type { Paginator } from './vendor/foliate-js/paginator.js';

export const READ_ALOUD_HIGHLIGHT_ATTR = 'data-katha-read-aloud';

const NODE_TYPE_ELEMENT = 1;
const NODE_TYPE_TEXT = 3;
const XHTML_NS = 'http://www.w3.org/1999/xhtml';
const SKIPPED_PARENTS = new Set(['script', 'style', 'noscript', 'title']);

interface TextSlice {
  readonly node: Text;
  readonly start: number;
  readonly end: number;
}

function isHighlightableTextNode(textNode: Text): boolean {
  const parent = textNode.parentNode;
  if (!parent || parent.nodeType !== NODE_TYPE_ELEMENT) {
    return false;
  }
  const el = parent as Element;
  const tag = (el.localName ?? el.nodeName ?? '').toLowerCase();
  if (SKIPPED_PARENTS.has(tag)) {
    return false;
  }
  // Avoid inserting HTML <span> inside SVG or MathML namespaces
  if (typeof el.namespaceURI === 'string' && el.namespaceURI !== XHTML_NS) {
    return false;
  }
  return true;
}

function collectTextNodesInSubtree(root: Node): Text[] {
  const result: Text[] = [];
  const visit = (node: Node): void => {
    if (node.nodeType === NODE_TYPE_TEXT) {
      result.push(node as Text);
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
  return result;
}

function collectRangeTextSlices(range: Range): TextSlice[] {
  const { startContainer, startOffset, endContainer, endOffset } = range;

  if (startContainer === endContainer && startContainer.nodeType === NODE_TYPE_TEXT) {
    const textNode = startContainer as Text;
    const len = (textNode.nodeValue ?? '').length;
    const clampedStart = Math.max(0, Math.min(startOffset, len));
    const clampedEnd = Math.max(clampedStart, Math.min(endOffset, len));
    if (clampedEnd > clampedStart && isHighlightableTextNode(textNode)) {
      return [{ node: textNode, start: clampedStart, end: clampedEnd }];
    }
    return [];
  }

  const root = range.commonAncestorContainer;
  if (!root) {
    return [];
  }
  const allText = collectTextNodesInSubtree(root);
  const slices: TextSlice[] = [];
  let started = false;

  for (const node of allText) {
    const len = (node.nodeValue ?? '').length;
    if (node === startContainer) {
      started = true;
      const clampedStart = Math.max(0, Math.min(startOffset, len));
      if (len > clampedStart && isHighlightableTextNode(node)) {
        slices.push({ node, start: clampedStart, end: len });
      }
      continue;
    }
    if (node === endContainer) {
      const clampedEnd = Math.max(0, Math.min(endOffset, len));
      if (clampedEnd > 0 && isHighlightableTextNode(node)) {
        slices.push({ node, start: 0, end: clampedEnd });
      }
      break;
    }
    if (started && len > 0 && isHighlightableTextNode(node)) {
      slices.push({ node, start: 0, end: len });
    }
  }

  return slices;
}

function createHighlightSpan(doc: Document): HTMLElement {
  const span =
    typeof doc.createElementNS === 'function'
      ? (doc.createElementNS(XHTML_NS, 'span') as HTMLElement)
      : doc.createElement('span');
  span.setAttribute(READ_ALOUD_HIGHLIGHT_ATTR, 'true');
  return span;
}

/**
 * Wraps the text slices covered by `range` in attribute-marked `<span>` elements
 * without adding ARIA roles, live regions, or focusable attributes.
 */
export function applySentenceHighlightInDocument(doc: Document, range: Range): HTMLElement[] {
  const slices = collectRangeTextSlices(range);
  if (slices.length === 0) {
    return [];
  }

  const created: HTMLElement[] = [];
  for (const slice of slices) {
    const parent = slice.node.parentNode;
    if (!parent) continue;

    let targetNode = slice.node;
    let sliceEnd = slice.end;
    if (slice.start > 0 && typeof targetNode.splitText === 'function') {
      targetNode = targetNode.splitText(slice.start);
      sliceEnd -= slice.start;
    }
    if (sliceEnd < (targetNode.nodeValue ?? '').length && typeof targetNode.splitText === 'function') {
      targetNode.splitText(sliceEnd);
    }

    const span = createHighlightSpan(doc);
    parent.insertBefore(span, targetNode);
    span.appendChild(targetNode);
    created.push(span);
  }

  return created;
}

/**
 * Unwraps previously created read-aloud highlight spans and normalizes their
 * parent nodes so original text nodes are restored cleanly.
 */
export function clearSentenceHighlightSpans(spans: readonly Element[]): void {
  const touchedParents = new Set<Node>();
  for (const span of spans) {
    const parent = span.parentNode;
    if (!parent) continue;
    touchedParents.add(parent);
    while (span.firstChild) {
      parent.insertBefore(span.firstChild, span);
    }
    parent.removeChild(span);
  }
  for (const parent of touchedParents) {
    if (typeof (parent as { normalize?: () => void }).normalize === 'function') {
      try {
        (parent as { normalize: () => void }).normalize();
      } catch {
        // Ignore normalize errors on detached documents
      }
    }
  }
}

export interface ReadAloudHighlightControllerOptions {
  readonly getRendererEl: () => FoliateRendererElement | null;
  readonly getCurrentEngine: () => FoliateEngineKind | null;
  readonly isClosed: () => boolean;
}

export interface ReadAloudHighlightController {
  highlightSentence(sentence: BookSentence): Promise<boolean>;
  clearHighlight(): void;
  destroy(): void;
}

export function createReadAloudHighlightController(
  options: ReadAloudHighlightControllerOptions,
): ReadAloudHighlightController {
  const { getRendererEl, getCurrentEngine, isClosed } = options;

  let activeSpans: HTMLElement[] = [];
  let highlightToken = 0;

  const clearHighlightInternal = (): void => {
    if (activeSpans.length > 0) {
      const spansToClear = activeSpans;
      activeSpans = [];
      clearSentenceHighlightSpans(spansToClear);
    }
  };

  const findLoadedSectionDocument = (
    rendererEl: FoliateRendererElement,
    sectionIndex: number,
  ): Document | null => {
    if (!('getContents' in rendererEl) || typeof rendererEl.getContents !== 'function') {
      return null;
    }
    const contents = rendererEl.getContents();
    for (const item of contents) {
      if (item?.doc && item.index === sectionIndex) {
        return item.doc;
      }
    }
    if (contents.length === 1 && contents[0]?.doc && contents[0].index === undefined) {
      return contents[0].doc;
    }
    return null;
  };

  const highlightSentence = async (sentence: BookSentence): Promise<boolean> => {
    const token = ++highlightToken;
    clearHighlightInternal();

    if (isClosed()) {
      return false;
    }

    const rendererEl = getRendererEl();
    if (!rendererEl) {
      return false;
    }

    const doc = findLoadedSectionDocument(rendererEl, sentence.sectionIndex);
    if (!doc) {
      return false;
    }

    const range = resolveSentenceRangeInDocument(doc, sentence);
    if (!range) {
      return false;
    }

    const spans = applySentenceHighlightInDocument(doc, range);
    activeSpans = spans;

    let followRange: Range = range;
    if (spans.length > 0 && typeof doc.createRange === 'function') {
      try {
        const spanRange = doc.createRange();
        spanRange.setStartBefore(spans[0]!);
        spanRange.setEndAfter(spans[spans.length - 1]!);
        followRange = spanRange;
      } catch {
        // Fall back to original resolved range
      }
    }

    const engine = getCurrentEngine();
    try {
      if (engine === 'paginator') {
        const paginator = rendererEl as Paginator;
        await paginator.scrollRangeIntoView?.(followRange);
      } else if (engine === 'roll') {
        const roll = rendererEl as FoliateRoll;
        roll.scrollRangeIntoView?.(sentence.sectionIndex, followRange);
      } else if (engine === 'fxl') {
        const fxl = rendererEl as FixedLayout;
        fxl.scrollRangeIntoView?.(sentence.sectionIndex, followRange);
      }
    } catch {
      // Non-fatal: keep highlight visible even if scroll-into-view fails in minimal DOM environments
    }

    if (token !== highlightToken || isClosed()) {
      clearHighlightInternal();
      return false;
    }

    return spans.length > 0;
  };

  const clearHighlight = (): void => {
    highlightToken += 1;
    clearHighlightInternal();
  };

  const destroy = (): void => {
    clearHighlight();
  };

  return {
    highlightSentence,
    clearHighlight,
    destroy,
  };
}
