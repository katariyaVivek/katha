import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_READING_TYPOGRAPHY, type BookPosition } from './contract';
import {
  applySentenceHighlightInDocument,
  clearSentenceHighlightSpans,
  createReadAloudHighlightController,
  READ_ALOUD_HIGHLIGHT_ATTR,
} from './foliate-read-aloud';
import { buildReaderContentStyles, FIXED_LAYOUT_CONTENT_STYLES } from './foliate-styles';
import {
  buildSentencePosition,
  extractSectionSentences,
  resolveSentenceRangeInDocument,
} from './sentence-anchor';

const XHTML_NS = 'http://www.w3.org/1999/xhtml';

interface FakeNode {
  nodeType: number;
  nodeName: string;
  localName?: string;
  namespaceURI?: string;
  nodeValue: string | null;
  parentNode: FakeElement | null;
  ownerDocument: Document | null;
  childNodes: FakeNode[];
  readonly textContent: string;
}

class FakeText implements FakeNode {
  readonly nodeType = 3;
  readonly nodeName = '#text';
  parentNode: FakeElement | null = null;
  ownerDocument: Document | null = null;
  readonly childNodes: FakeNode[] = [];
  nodeValue: string;

  constructor(value: string) {
    this.nodeValue = value;
  }

  get textContent(): string {
    return this.nodeValue;
  }

  splitText(offset: number): FakeText {
    const rest = this.nodeValue.slice(offset);
    this.nodeValue = this.nodeValue.slice(0, offset);
    const next = new FakeText(rest);
    next.ownerDocument = this.ownerDocument;
    if (this.parentNode) {
      const idx = this.parentNode.childNodes.indexOf(this);
      this.parentNode.insertChildAt(next, idx + 1);
    }
    return next;
  }
}

class FakeElement implements FakeNode {
  readonly nodeType = 1;
  readonly nodeName: string;
  readonly localName: string;
  readonly namespaceURI: string;
  readonly nodeValue = null;
  parentNode: FakeElement | null = null;
  ownerDocument: Document | null = null;
  childNodes: FakeNode[] = [];
  readonly attributes = new Map<string, string>();
  normalizeCalls = 0;

  constructor(tagName: string, namespaceURI = XHTML_NS) {
    this.localName = tagName.toLowerCase();
    this.nodeName = tagName.toUpperCase();
    this.namespaceURI = namespaceURI;
  }

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }

  get textContent(): string {
    return this.childNodes.map((child) => child.textContent).join('');
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  appendChild<T extends FakeNode>(child: T): T {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertChildAt<T extends FakeNode>(child: T, index: number): T {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.childNodes.splice(index, 0, child);
    return child;
  }

  insertBefore<T extends FakeNode>(newNode: T, refNode: FakeNode | null): T {
    if (!refNode) {
      return this.appendChild(newNode);
    }
    if (newNode.parentNode) {
      newNode.parentNode.removeChild(newNode);
    }
    const idx = this.childNodes.indexOf(refNode);
    newNode.parentNode = this;
    if (idx === -1) {
      this.childNodes.push(newNode);
    } else {
      this.childNodes.splice(idx, 0, newNode);
    }
    return newNode;
  }

  removeChild<T extends FakeNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  normalize(): void {
    this.normalizeCalls += 1;
    const merged: FakeNode[] = [];
    for (const child of this.childNodes) {
      const prev = merged[merged.length - 1];
      if (child.nodeType === 3 && prev && prev.nodeType === 3) {
        (prev as FakeText).nodeValue += (child as FakeText).nodeValue;
        child.parentNode = null;
      } else {
        merged.push(child);
      }
    }
    this.childNodes = merged;
  }
}

class FakeRange {
  startContainer: FakeNode | null = null;
  startOffset = 0;
  endContainer: FakeNode | null = null;
  endOffset = 0;
  collapsed = true;

  setStart(node: FakeNode, offset: number): void {
    this.startContainer = node;
    this.startOffset = offset;
    this.collapsed = this.startContainer === this.endContainer && this.startOffset === this.endOffset;
  }

  setEnd(node: FakeNode, offset: number): void {
    this.endContainer = node;
    this.endOffset = offset;
    this.collapsed = this.startContainer === this.endContainer && this.startOffset === this.endOffset;
  }

  collapse(toStart = false): void {
    if (toStart) {
      this.endContainer = this.startContainer;
      this.endOffset = this.startOffset;
    } else {
      this.startContainer = this.endContainer;
      this.startOffset = this.endOffset;
    }
    this.collapsed = true;
  }

  setStartBefore(node: FakeNode): void {
    const parent = node.parentNode;
    if (!parent) return;
    this.startContainer = parent;
    this.startOffset = parent.childNodes.indexOf(node);
  }

  setEndAfter(node: FakeNode): void {
    const parent = node.parentNode;
    if (!parent) return;
    this.endContainer = parent;
    this.endOffset = parent.childNodes.indexOf(node) + 1;
  }

  get commonAncestorContainer(): FakeNode | null {
    if (!this.startContainer || !this.endContainer) return null;
    if (this.startContainer === this.endContainer) return this.startContainer;
    const ancestors = new Set<FakeNode>();
    let cur: FakeNode | null = this.startContainer;
    while (cur) {
      ancestors.add(cur);
      cur = cur.parentNode;
    }
    cur = this.endContainer;
    while (cur) {
      if (ancestors.has(cur)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
}

function createFakeDocument(bodyChildren: FakeNode[]): {
  readonly doc: Document;
  readonly body: FakeElement;
} {
  const html = new FakeElement('html');
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  for (const child of bodyChildren) {
    body.appendChild(child);
  }
  html.appendChild(head);
  html.appendChild(body);
  const doc = {
    documentElement: html,
    body,
    createRange: () => new FakeRange(),
    createElementNS: (ns: string, tag: string) => {
      const el = new FakeElement(tag, ns);
      el.ownerDocument = doc;
      return el;
    },
    createElement: (tag: string) => {
      const el = new FakeElement(tag, XHTML_NS);
      el.ownerDocument = doc;
      return el;
    },
  } as unknown as Document;

  const assignOwnerDocument = (node: FakeNode): void => {
    node.ownerDocument = doc;
    for (const child of node.childNodes) {
      assignOwnerDocument(child);
    }
  };
  assignOwnerDocument(html);

  return { doc, body };
}

function collectHighlightedSpans(root: FakeElement): FakeElement[] {
  const result: FakeElement[] = [];
  const visit = (node: FakeNode): void => {
    if (node.nodeType === 1) {
      const el = node as FakeElement;
      if (el.getAttribute(READ_ALOUD_HIGHLIGHT_ATTR) === 'true') {
        result.push(el);
      }
      for (const child of el.childNodes) {
        visit(child);
      }
    }
  };
  visit(root);
  return result;
}

describe('resolveSentenceRangeInDocument and highlight DOM wrapping', () => {
  it('resolves and highlights a sentence across inline elements, then restores original text nodes on clear', () => {
    const p = new FakeElement('p');
    p.appendChild(new FakeText('First sentence on the pier. '));
    const em = new FakeElement('em');
    em.appendChild(new FakeText('Second'));
    p.appendChild(em);
    p.appendChild(new FakeText(' sentence by the lighthouse! Third sentence.'));

    const { doc, body } = createFakeDocument([new FakeText('   \n  '), p, new FakeText('  \n')]);
    const sectionText = body.textContent.trim();
    const sentences = extractSectionSentences(0, sectionText, 0, 'en');
    expect(sentences.map((s) => s.text)).toEqual([
      'First sentence on the pier.',
      'Second sentence by the lighthouse!',
      'Third sentence.',
    ]);

    const range = resolveSentenceRangeInDocument(doc, sentences[1]!);
    expect(range).not.toBeNull();

    const spans = applySentenceHighlightInDocument(doc, range!);
    expect(spans).toHaveLength(2);
    expect(spans.map((s) => s.textContent).join('')).toBe('Second sentence by the lighthouse!');

    // Highlight spans must not add ARIA roles, live regions, or focusable tabindex
    for (const span of spans as unknown as FakeElement[]) {
      expect(span.getAttribute(READ_ALOUD_HIGHLIGHT_ATTR)).toBe('true');
      expect(span.getAttribute('role')).toBeNull();
      expect(span.getAttribute('aria-live')).toBeNull();
      expect(span.getAttribute('tabindex')).toBeNull();
    }

    // Clearing unwraps spans and normalizes parents back to original text
    clearSentenceHighlightSpans(spans);
    expect(collectHighlightedSpans(body)).toHaveLength(0);
    expect(body.textContent.trim()).toBe(sectionText);
    expect(p.normalizeCalls).toBeGreaterThan(0);
    expect(em.normalizeCalls).toBeGreaterThan(0);
  });

  it('falls back to nearest text match if rendered DOM offsets shifted slightly', () => {
    const p = new FakeElement('p');
    p.appendChild(new FakeText('Alpha line. Beta target sentence. Gamma line.'));
    const { doc } = createFakeDocument([p]);

    // Deliberately shifted offsets (e.g. as if a sanitized node preceded the text)
    const range = resolveSentenceRangeInDocument(doc, {
      startOffset: 0,
      endOffset: 5,
      text: 'Beta target sentence.',
    });
    expect(range).not.toBeNull();

    const spans = applySentenceHighlightInDocument(doc, range!);
    expect(spans.map((s) => s.textContent).join('')).toBe('Beta target sentence.');
  });

  it('skips non-HTML namespace (SVG) text nodes gracefully', () => {
    const svgText = new FakeElement('text', 'http://www.w3.org/2000/svg');
    svgText.appendChild(new FakeText('Vector label.'));
    const { doc } = createFakeDocument([svgText]);

    const range = resolveSentenceRangeInDocument(doc, {
      startOffset: 0,
      endOffset: 13,
      text: 'Vector label.',
    });
    expect(range).not.toBeNull();
    const spans = applySentenceHighlightInDocument(doc, range!);
    expect(spans).toHaveLength(0);
  });

  it('returns null for image and empty math items even when their speech text appears in earlier prose', () => {
    const p = new FakeElement('p');
    p.appendChild(new FakeText('See Figure 1 and x plus y in the introduction. '));
    const img = new FakeElement('img');
    img.setAttribute('alt', 'Figure 1');
    const emptyMath = new FakeElement('math', 'http://www.w3.org/1998/Math/MathML');
    emptyMath.setAttribute('alttext', 'x plus y');
    const { doc, body } = createFakeDocument([p, img, emptyMath]);
    const proseLen = body.textContent.trim().length;

    expect(
      resolveSentenceRangeInDocument(doc, {
        startOffset: proseLen,
        endOffset: proseLen,
        text: 'Figure 1',
        kind: 'image',
      }),
    ).toBeNull();

    expect(
      resolveSentenceRangeInDocument(doc, {
        startOffset: proseLen,
        endOffset: proseLen,
        text: 'x plus y',
        kind: 'math',
      }),
    ).toBeNull();
  });
});

describe('createReadAloudHighlightController', () => {
  it('highlights the active sentence, calls engine scrollRangeIntoView, and clears on pause/stop', async () => {
    const p = new FakeElement('p');
    p.appendChild(new FakeText('One sentence. Two sentence.'));
    const { doc, body } = createFakeDocument([p]);
    const sentences = extractSectionSentences(0, body.textContent.trim(), 0, 'en');

    const scrollRangeIntoView = vi.fn(async () => true);
    const paginatorMock = {
      getContents: () => [{ index: 0, doc }],
      scrollRangeIntoView,
    };

    const controller = createReadAloudHighlightController({
      getRendererEl: () => paginatorMock as never,
      getCurrentEngine: () => 'paginator',
      isClosed: () => false,
    });

    expect(await controller.highlightSentence(sentences[0]!)).toBe(true);
    expect(collectHighlightedSpans(body).map((s) => s.textContent).join('')).toBe('One sentence.');
    expect(scrollRangeIntoView).toHaveBeenCalledTimes(1);

    // Advancing replaces the previous highlight
    expect(await controller.highlightSentence(sentences[1]!)).toBe(true);
    expect(collectHighlightedSpans(body).map((s) => s.textContent).join('')).toBe('Two sentence.');
    expect(scrollRangeIntoView).toHaveBeenCalledTimes(2);

    // Pause / stop clears all highlights
    controller.clearHighlight();
    expect(collectHighlightedSpans(body)).toHaveLength(0);
  });

  it('dispatches scrollRangeIntoView for roll and fixed-layout engines and cancels stale async highlights', async () => {
    const p = new FakeElement('p');
    p.appendChild(new FakeText('Roll sentence.'));
    const { doc, body } = createFakeDocument([p]);
    const sentence = extractSectionSentences(2, body.textContent.trim(), 0, 'en')[0]!;

    const rollScroll = vi.fn(() => true);
    const rollController = createReadAloudHighlightController({
      getRendererEl: () => ({ getContents: () => [{ index: 2, doc }], scrollRangeIntoView: rollScroll }) as never,
      getCurrentEngine: () => 'roll',
      isClosed: () => false,
    });
    expect(await rollController.highlightSentence(sentence)).toBe(true);
    expect(rollScroll).toHaveBeenCalledWith(2, expect.anything());
    rollController.destroy();
    expect(collectHighlightedSpans(body)).toHaveLength(0);

    // Fixed-layout dispatch
    const fxlScroll = vi.fn(() => true);
    const fxlController = createReadAloudHighlightController({
      getRendererEl: () => ({ getContents: () => [{ index: 2, doc }], scrollRangeIntoView: fxlScroll }) as never,
      getCurrentEngine: () => 'fxl',
      isClosed: () => false,
    });
    expect(await fxlController.highlightSentence(sentence)).toBe(true);
    expect(fxlScroll).toHaveBeenCalledWith(2, expect.anything());
    fxlController.destroy();

    // Stale async highlight cleared if clearHighlight() runs while scrollRangeIntoView is pending
    let resolveScroll!: (value: boolean) => void;
    const pendingPaginator = {
      getContents: () => [{ index: 2, doc }],
      scrollRangeIntoView: () =>
        new Promise<boolean>((resolve) => {
          resolveScroll = resolve;
        }),
    };
    const asyncController = createReadAloudHighlightController({
      getRendererEl: () => pendingPaginator as never,
      getCurrentEngine: () => 'paginator',
      isClosed: () => false,
    });
    const promise = asyncController.highlightSentence(sentence);
    asyncController.clearHighlight();
    resolveScroll(true);
    expect(await promise).toBe(false);
    expect(collectHighlightedSpans(body)).toHaveLength(0);
  });

  it('emits mid-chapter sentence position with canonical pre-wrap CFI even when scrollRangeIntoView returns false', async () => {
    const p = new FakeElement('p');
    p.appendChild(new FakeText('First sentence on the pier. Second sentence by the lighthouse! Third sentence.'));
    const { doc, body } = createFakeDocument([p]);
    const sentences = extractSectionSentences(1, body.textContent.trim(), 0, 'en');
    const secondSentence = sentences[1]!;
    const sectionCfi = 'epubcfi(/6/6[ch2])';

    // Capture canonical position on the clean DOM before any highlight spans exist
    const cleanRange = resolveSentenceRangeInDocument(doc, secondSentence);
    expect(cleanRange).not.toBeNull();
    const expectedPosition = buildSentencePosition(1, sectionCfi, cleanRange, 'en');
    expect(expectedPosition.characterOffset).toBeGreaterThan(0);
    expect(expectedPosition.cfi).toMatch(/^epubcfi\(\/6\/6\[ch2\]!/);

    const emittedPositions: BookPosition[] = [];
    const scrollRangeIntoView = vi.fn(async () => false);
    const controller = createReadAloudHighlightController({
      getRendererEl: () => ({ getContents: () => [{ index: 1, doc }], scrollRangeIntoView }) as never,
      getCurrentEngine: () => 'paginator',
      isClosed: () => false,
      getSectionCfi: (idx) => (idx === 1 ? sectionCfi : undefined),
      getLanguage: () => 'en',
      onSentencePosition: (pos) => {
        emittedPositions.push(pos);
      },
    });

    expect(await controller.highlightSentence(secondSentence)).toBe(true);
    expect(scrollRangeIntoView).toHaveBeenCalledTimes(1);
    expect(collectHighlightedSpans(body).map((s) => s.textContent).join('')).toBe(
      'Second sentence by the lighthouse!',
    );
    expect(emittedPositions).toEqual([expectedPosition]);
  });

  it('does not emit onSentencePosition when an async highlight is cancelled or session closes', async () => {
    const p = new FakeElement('p');
    p.appendChild(new FakeText('Alpha sentence. Beta sentence.'));
    const { doc, body } = createFakeDocument([p]);
    const sentences = extractSectionSentences(0, body.textContent.trim(), 0, 'en');

    // 1. Cancelled by clearHighlight() while scrollRangeIntoView is pending
    let resolveScroll!: (value: boolean) => void;
    const onSentencePosition = vi.fn();
    let closed = false;
    const controller = createReadAloudHighlightController({
      getRendererEl: () =>
        ({
          getContents: () => [{ index: 0, doc }],
          scrollRangeIntoView: () =>
            new Promise<boolean>((resolve) => {
              resolveScroll = resolve;
            }),
        }) as never,
      getCurrentEngine: () => 'paginator',
      isClosed: () => closed,
      getSectionCfi: () => 'epubcfi(/6/4[ch1])',
      getLanguage: () => 'en',
      onSentencePosition,
    });

    const cancelledPromise = controller.highlightSentence(sentences[1]!);
    controller.clearHighlight();
    resolveScroll(false);
    expect(await cancelledPromise).toBe(false);
    expect(onSentencePosition).not.toHaveBeenCalled();

    // 2. Cancelled by session close while scrollRangeIntoView is pending
    const closedPromise = controller.highlightSentence(sentences[1]!);
    closed = true;
    resolveScroll(false);
    expect(await closedPromise).toBe(false);
    expect(onSentencePosition).not.toHaveBeenCalled();
    expect(collectHighlightedSpans(body)).toHaveLength(0);
  });

  it('keeps the newer sentence highlight, word highlight, and position intact when an older scroll resolves late', async () => {
    const p = new FakeElement('p');
    p.appendChild(new FakeText('First sentence on the pier. Second sentence by the lighthouse!'));
    const { doc, body } = createFakeDocument([p]);
    const sentences = extractSectionSentences(0, body.textContent.trim(), 0, 'en');
    const firstSentence = sentences[0]!;
    const secondSentence = sentences[1]!;

    const scrollResolvers: Array<(value: boolean) => void> = [];
    const emittedPositions: BookPosition[] = [];
    const controller = createReadAloudHighlightController({
      getRendererEl: () =>
        ({
          getContents: () => [{ index: 0, doc }],
          scrollRangeIntoView: () =>
            new Promise<boolean>((resolve) => {
              scrollResolvers.push(resolve);
            }),
        }) as never,
      getCurrentEngine: () => 'paginator',
      isClosed: () => false,
      getSectionCfi: () => 'epubcfi(/6/4[ch1])',
      getLanguage: () => 'en',
      onSentencePosition: (pos) => {
        emittedPositions.push(pos);
      },
    });

    // Start first highlight, then start second highlight before first scroll resolves
    const firstPromise = controller.highlightSentence(firstSentence);
    const secondPromise = controller.highlightSentence(secondSentence);
    expect(scrollResolvers).toHaveLength(2);

    // Resolve older scroll first while second is still pending
    scrollResolvers[0]!(true);
    expect(await firstPromise).toBe(false);
    expect(emittedPositions).toHaveLength(0);
    expect(collectHighlightedSpans(body).map((s) => s.textContent).join('')).toBe(
      'Second sentence by the lighthouse!',
    );

    // Word highlighting on the newer sentence still works
    expect(controller.highlightWord(secondSentence, { charIndex: 7, charLength: 8 })).toBe(true);

    // Resolve newer scroll
    scrollResolvers[1]!(true);
    expect(await secondPromise).toBe(true);
    expect(collectHighlightedSpans(body).map((s) => s.textContent).join('')).toBe(
      'Second sentence by the lighthouse!',
    );
    expect(emittedPositions).toHaveLength(1);
    expect(emittedPositions[0]!.characterOffset).toBeGreaterThan(0);

    // Also verify the reverse resolution order: newer scroll finishes before older scroll resolves
    scrollResolvers.length = 0;
    emittedPositions.length = 0;
    const thirdPromise = controller.highlightSentence(firstSentence);
    const fourthPromise = controller.highlightSentence(secondSentence);
    expect(scrollResolvers).toHaveLength(2);

    scrollResolvers[1]!(true);
    expect(await fourthPromise).toBe(true);
    expect(emittedPositions).toHaveLength(1);

    scrollResolvers[0]!(true);
    expect(await thirdPromise).toBe(false);
    expect(emittedPositions).toHaveLength(1);
    expect(collectHighlightedSpans(body).map((s) => s.textContent).join('')).toBe(
      'Second sentence by the lighthouse!',
    );
    expect(controller.highlightWord(secondSentence, { charIndex: 0, charLength: 6 })).toBe(true);
  });

  it('clears highlight spans cleanly on clearHighlight(), destroy(), and isClosed() during pending scroll', async () => {
    const p = new FakeElement('p');
    p.appendChild(new FakeText('Alpha sentence. Beta sentence.'));
    const { doc, body } = createFakeDocument([p]);
    const sentences = extractSectionSentences(0, body.textContent.trim(), 0, 'en');

    let resolveScroll!: (value: boolean) => void;
    let closed = false;
    const onSentencePosition = vi.fn();
    const controller = createReadAloudHighlightController({
      getRendererEl: () =>
        ({
          getContents: () => [{ index: 0, doc }],
          scrollRangeIntoView: () =>
            new Promise<boolean>((resolve) => {
              resolveScroll = resolve;
            }),
        }) as never,
      getCurrentEngine: () => 'paginator',
      isClosed: () => closed,
      getSectionCfi: () => 'epubcfi(/6/4[ch1])',
      getLanguage: () => 'en',
      onSentencePosition,
    });

    // 1. clearHighlight() during pending scroll
    const clearPromise = controller.highlightSentence(sentences[0]!);
    expect(collectHighlightedSpans(body)).toHaveLength(1);
    controller.clearHighlight();
    expect(collectHighlightedSpans(body)).toHaveLength(0);
    resolveScroll(true);
    expect(await clearPromise).toBe(false);
    expect(collectHighlightedSpans(body)).toHaveLength(0);
    expect(onSentencePosition).not.toHaveBeenCalled();

    // 2. destroy() during pending scroll
    const destroyPromise = controller.highlightSentence(sentences[0]!);
    expect(collectHighlightedSpans(body)).toHaveLength(1);
    controller.destroy();
    expect(collectHighlightedSpans(body)).toHaveLength(0);
    resolveScroll(true);
    expect(await destroyPromise).toBe(false);
    expect(collectHighlightedSpans(body)).toHaveLength(0);
    expect(onSentencePosition).not.toHaveBeenCalled();

    // 3. isClosed() turns true during pending scroll without clearHighlight()/destroy()
    const closedPromise = controller.highlightSentence(sentences[1]!);
    expect(collectHighlightedSpans(body)).toHaveLength(1);
    closed = true;
    resolveScroll(true);
    expect(await closedPromise).toBe(false);
    expect(collectHighlightedSpans(body)).toHaveLength(0);
    expect(onSentencePosition).not.toHaveBeenCalled();
  });

  it('clears prior highlight and skips scrolling and position updates for image items whose alt matches earlier prose', async () => {
    const p = new FakeElement('p');
    p.appendChild(new FakeText('See Figure 1 for details. Next prose sentence.'));
    const img = new FakeElement('img');
    img.setAttribute('alt', 'Figure 1');
    const { doc, body } = createFakeDocument([p, img]);
    const sentences = extractSectionSentences(0, body.textContent.trim(), 0, 'en');

    const scrollRangeIntoView = vi.fn(async () => true);
    const onSentencePosition = vi.fn();
    const controller = createReadAloudHighlightController({
      getRendererEl: () => ({ getContents: () => [{ index: 0, doc }], scrollRangeIntoView }) as never,
      getCurrentEngine: () => 'paginator',
      isClosed: () => false,
      getSectionCfi: () => 'epubcfi(/6/4[ch1])',
      getLanguage: () => 'en',
      onSentencePosition,
    });

    // Highlight an earlier prose sentence first
    expect(await controller.highlightSentence(sentences[1]!)).toBe(true);
    expect(collectHighlightedSpans(body).map((s) => s.textContent).join('')).toBe('Next prose sentence.');
    scrollRangeIntoView.mockClear();
    onSentencePosition.mockClear();

    // Speaking an image whose alt ("Figure 1") appears in earlier prose clears the prior highlight
    // without highlighting, scrolling, or reporting position
    const proseEnd = body.textContent.trim().length;
    const result = await controller.highlightSentence({
      sectionIndex: 0,
      startOffset: proseEnd,
      endOffset: proseEnd,
      text: 'Figure 1',
      kind: 'image',
    });
    expect(result).toBe(false);
    expect(collectHighlightedSpans(body)).toHaveLength(0);
    expect(scrollRangeIntoView).not.toHaveBeenCalled();
    expect(onSentencePosition).not.toHaveBeenCalled();
  });

  it('never matches earlier prose or wraps math text nodes for empty and non-empty math items', async () => {
    const p = new FakeElement('p');
    p.appendChild(new FakeText('Recall x plus y from earlier. '));
    const emptyMath = new FakeElement('math');
    emptyMath.setAttribute('alttext', 'x plus y');
    // Deliberately use default XHTML namespace on <math> to prove spans are skipped even in non-namespaced DOMs
    const nonEmptyMath = new FakeElement('math');
    const miX = new FakeElement('mi');
    const xNode = new FakeText('x');
    miX.appendChild(xNode);
    const moPlus = new FakeElement('mo');
    moPlus.appendChild(new FakeText('+'));
    const miY = new FakeElement('mi');
    const yNode = new FakeText('y');
    miY.appendChild(yNode);
    nonEmptyMath.appendChild(miX);
    nonEmptyMath.appendChild(moPlus);
    nonEmptyMath.appendChild(miY);

    const { doc, body } = createFakeDocument([p, emptyMath, nonEmptyMath]);
    const proseSentence = extractSectionSentences(0, p.textContent.trim(), 0, 'en')[0]!;
    const mathStart = p.textContent.length;
    const mathEnd = mathStart + nonEmptyMath.textContent.length;

    const scrolledRanges: Range[] = [];
    const scrollRangeIntoView = vi.fn(async (range: Range) => {
      scrolledRanges.push(range);
      return true;
    });
    const emittedPositions: BookPosition[] = [];
    const controller = createReadAloudHighlightController({
      getRendererEl: () => ({ getContents: () => [{ index: 0, doc }], scrollRangeIntoView }) as never,
      getCurrentEngine: () => 'paginator',
      isClosed: () => false,
      getSectionCfi: () => 'epubcfi(/6/4[ch1])',
      getLanguage: () => 'en',
      onSentencePosition: (pos) => {
        emittedPositions.push(pos);
      },
    });

    // Highlight earlier prose first
    expect(await controller.highlightSentence(proseSentence)).toBe(true);
    expect(collectHighlightedSpans(body)).toHaveLength(1);
    scrollRangeIntoView.mockClear();
    scrolledRanges.length = 0;
    emittedPositions.length = 0;

    // 1. Empty <math alttext="x plus y"> clears prior highlight and does not scroll or overwrite position
    expect(
      await controller.highlightSentence({
        sectionIndex: 0,
        startOffset: mathStart,
        endOffset: mathStart,
        text: 'x plus y',
        kind: 'math',
      }),
    ).toBe(false);
    expect(collectHighlightedSpans(body)).toHaveLength(0);
    expect(scrollRangeIntoView).not.toHaveBeenCalled();
    expect(emittedPositions).toHaveLength(0);

    // 2. Non-empty <math> scrolls and reports position strictly for the <math> range, with zero highlight spans
    const mathSentence = {
      sectionIndex: 0,
      startOffset: mathStart,
      endOffset: mathEnd,
      text: 'x plus y',
      kind: 'math' as const,
    };
    expect(await controller.highlightSentence(mathSentence)).toBe(false);
    expect(collectHighlightedSpans(body)).toHaveLength(0);
    expect(scrollRangeIntoView).toHaveBeenCalledTimes(1);
    expect(scrolledRanges[0]?.startContainer).toBe(xNode);
    expect(scrolledRanges[0]?.startOffset).toBe(0);
    expect(scrolledRanges[0]?.endContainer).toBe(yNode);
    expect(scrolledRanges[0]?.endOffset).toBe(1);
    expect(emittedPositions).toHaveLength(1);
    expect(emittedPositions[0]?.characterOffset).toBe(mathStart);
    expect(controller.highlightWord(mathSentence, { charIndex: 0, charLength: 1 })).toBe(false);
  });
});

describe('read-aloud highlight styles across themes, high-contrast, forced-colors, and fixed-layout', () => {
  it('emits background, outline, and underline highlight rules for every theme and forced-colors', () => {
    const themes = [undefined, 'light', 'sepia', 'dark', 'high-contrast'] as const;
    for (const theme of themes) {
      const css = buildReaderContentStyles(DEFAULT_READING_TYPOGRAPHY, theme);
      expect(css).toContain('span[data-katha-read-aloud="true"]');
      expect(css).toContain('outline: 2px solid');
      expect(css).toContain('text-decoration-line: underline !important;');

      const forcedIdx = css.indexOf('@media (forced-colors: active)');
      expect(forcedIdx).toBeGreaterThan(-1);
      const forcedSection = css.slice(forcedIdx);
      expect(forcedSection).toContain('span[data-katha-read-aloud="true"]');
      expect(forcedSection).toContain('background-color: Highlight !important;');
      expect(forcedSection).toContain('color: HighlightText !important;');
      expect(forcedSection).toContain('outline: 2px solid Highlight !important;');
      expect(forcedSection).toContain('text-decoration-line: underline !important;');
    }

    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain('span[data-katha-read-aloud="true"]');
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain('span[data-katha-read-aloud-word="true"]');
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain('outline: 2px solid');
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain('background-color: Highlight !important;');
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain('color: HighlightText !important;');
  });

  it('highlights and updates words inside an active sentence highlight and falls back cleanly on clear', async () => {
    const p = new FakeElement('p');
    p.appendChild(new FakeText('First sentence on the pier.'));
    const { doc, body } = createFakeDocument([p]);
    const sentence = extractSectionSentences(0, body.textContent.trim(), 0, 'en')[0]!;

    const controller = createReadAloudHighlightController({
      getRendererEl: () => ({ getContents: () => [{ index: 0, doc }], scrollRangeIntoView: vi.fn() }) as never,
      getCurrentEngine: () => 'paginator',
      isClosed: () => false,
    });

    expect(await controller.highlightSentence(sentence)).toBe(true);
    expect(collectHighlightedSpans(body)).toHaveLength(1);

    // Highlight word "sentence" (charIndex 6, charLength 8)
    expect(controller.highlightWord(sentence, { charIndex: 6, charLength: 8 })).toBe(true);
    const collectWordSpans = (root: FakeElement): FakeElement[] => {
      const found: FakeElement[] = [];
      const walk = (node: FakeNode): void => {
        if (node.nodeType === 1) {
          const el = node as FakeElement;
          if (el.getAttribute('data-katha-read-aloud-word') === 'true') {
            found.push(el);
          }
          for (const child of el.childNodes) {
            walk(child);
          }
        }
      };
      walk(root);
      return found;
    };

    const firstWordSpans = collectWordSpans(body);
    expect(firstWordSpans).toHaveLength(1);
    expect(firstWordSpans[0]?.textContent).toBe('sentence');
    // Sentence highlight remains intact around the word highlight
    expect(collectHighlightedSpans(body)).toHaveLength(1);

    // Move to next word "pier" -> previous word span is unwrapped cleanly
    expect(controller.highlightWord(sentence, { charIndex: 22, charLength: 4 })).toBe(true);
    const secondWordSpans = collectWordSpans(body);
    expect(secondWordSpans).toHaveLength(1);
    expect(secondWordSpans[0]?.textContent).toBe('pier');

    // Clearing word highlight with null leaves sentence highlight intact
    expect(controller.highlightWord(sentence, null)).toBe(false);
    expect(collectWordSpans(body)).toHaveLength(0);
    expect(collectHighlightedSpans(body)).toHaveLength(1);

    // Clearing full highlight restores original DOM cleanly
    controller.clearHighlight();
    expect(collectWordSpans(body)).toHaveLength(0);
    expect(collectHighlightedSpans(body)).toHaveLength(0);
    expect(p.textContent).toBe('First sentence on the pier.');
  });
});
