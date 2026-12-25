import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createHighlightsController,
  drawAccessibleHighlight,
  drawSelectionPreview,
  getHighlightPalette,
} from './foliate-highlights';
import { collectDocumentSentenceRanges } from './sentence-anchor';
import type { EPUB } from './vendor/foliate-js/epub.js';
import type { Overlayer } from './vendor/foliate-js/overlayer.js';

interface FakeSvgNode {
  tag: string;
  attrs: Map<string, string>;
  children: FakeSvgNode[];
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  append(...nodes: FakeSvgNode[]): void;
}

function createFakeSvgNode(tag: string): FakeSvgNode {
  const attrs = new Map<string, string>();
  const children: FakeSvgNode[] = [];
  return {
    tag,
    attrs,
    children,
    setAttribute(name: string, value: string) {
      attrs.set(name, value);
    },
    getAttribute(name: string) {
      return attrs.get(name) ?? null;
    },
    append(...nodes: FakeSvgNode[]) {
      children.push(...nodes);
    },
  };
}

interface FakeDomNode {
  nodeType: number;
  nodeName: string;
  localName?: string;
  nodeValue?: string;
  parentNode: FakeDomNode | null;
  childNodes: FakeDomNode[];
  ownerDocument: FakeDomDocument;
  readonly textContent: string;
}

interface FakeDomRange {
  startContainer: FakeDomNode;
  startOffset: number;
  endContainer: FakeDomNode;
  endOffset: number;
  collapsed: boolean;
  setStart(node: FakeDomNode, offset: number): void;
  setEnd(node: FakeDomNode, offset: number): void;
  toString(): string;
  getClientRects(): DOMRectReadOnly[];
}

interface FakeDomDocument {
  documentElement: FakeDomNode;
  body: FakeDomNode;
  createRange(): FakeDomRange;
  getSelection(): {
    rangeCount: number;
    isCollapsed: boolean;
    getRangeAt(index: number): FakeDomRange;
    removeAllRanges(): void;
    addRange(range: FakeDomRange): void;
  };
  addEventListener: ReturnType<typeof vi.fn>;
}

function createFakeChapterDoc(paragraphs: readonly string[]): FakeDomDocument {
  const doc = {} as FakeDomDocument;
  const makeEl = (tag: string, parent: FakeDomNode | null): FakeDomNode => {
    const node: FakeDomNode = {
      nodeType: 1,
      nodeName: tag.toUpperCase(),
      localName: tag,
      parentNode: parent,
      childNodes: [],
      ownerDocument: doc,
      get textContent(): string {
        return this.childNodes.map((c) => c.textContent).join('');
      },
    };
    parent?.childNodes.push(node);
    return node;
  };
  const makeText = (value: string, parent: FakeDomNode): FakeDomNode => {
    const node: FakeDomNode = {
      nodeType: 3,
      nodeName: '#text',
      nodeValue: value,
      parentNode: parent,
      childNodes: [],
      ownerDocument: doc,
      get textContent(): string {
        return this.nodeValue ?? '';
      },
    };
    parent.childNodes.push(node);
    return node;
  };

  const html = makeEl('html', null);
  const body = makeEl('body', html);
  for (const text of paragraphs) {
    const p = makeEl('p', body);
    makeText(text, p);
  }

  let activeRange: FakeDomRange | null = null;
  const collectTextOrder = (root: FakeDomNode): FakeDomNode[] => {
    const out: FakeDomNode[] = [];
    const walk = (n: FakeDomNode): void => {
      if (n.nodeType === 3) out.push(n);
      for (const c of n.childNodes) walk(c);
    };
    walk(root);
    return out;
  };

  doc.documentElement = html;
  doc.body = body;
  doc.addEventListener = vi.fn();
  doc.createRange = (): FakeDomRange => {
    const range: FakeDomRange = {
      startContainer: body,
      startOffset: 0,
      endContainer: body,
      endOffset: 0,
      get collapsed() {
        return this.startContainer === this.endContainer && this.startOffset === this.endOffset;
      },
      setStart(node, offset) {
        this.startContainer = node;
        this.startOffset = offset;
      },
      setEnd(node, offset) {
        this.endContainer = node;
        this.endOffset = offset;
      },
      toString() {
        if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3) {
          return (this.startContainer.nodeValue ?? '').slice(this.startOffset, this.endOffset);
        }
        const texts = collectTextOrder(body);
        const startIdx = texts.indexOf(this.startContainer);
        const endIdx = texts.indexOf(this.endContainer);
        if (startIdx === -1 || endIdx === -1 || startIdx > endIdx) {
          return '';
        }
        let acc = '';
        for (let i = startIdx; i <= endIdx; i += 1) {
          const val = texts[i]!.nodeValue ?? '';
          if (i === startIdx) {
            acc += val.slice(this.startOffset);
          } else if (i === endIdx) {
            acc += ` ${val.slice(0, this.endOffset)}`;
          } else {
            acc += ` ${val}`;
          }
        }
        return acc;
      },
      getClientRects() {
        return [
          { left: 10, top: 20, right: 160, bottom: 40, width: 150, height: 20 } as DOMRectReadOnly,
        ];
      },
    };
    return range;
  };
  doc.getSelection = () => ({
    get rangeCount() {
      return activeRange ? 1 : 0;
    },
    get isCollapsed() {
      return !activeRange || activeRange.collapsed;
    },
    getRangeAt() {
      return activeRange!;
    },
    removeAllRanges() {
      activeRange = null;
    },
    addRange(r: FakeDomRange) {
      activeRange = r;
    },
  });

  return doc;
}

describe('foliate-highlights rendering and sentence-range selection', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('draws highlights with both translucent fill and non-color underline, plus dashed underline and note marker when hasNote is true', () => {
    vi.stubGlobal('document', {
      createElementNS: (_ns: string, tag: string) => createFakeSvgNode(tag),
    });

    const rects = [
      { left: 12, top: 24, right: 212, bottom: 44, width: 200, height: 20 } as DOMRectReadOnly,
    ];

    const plain = drawAccessibleHighlight(rects, {
      id: 'hl-1',
      hasNote: false,
      theme: 'light',
    }) as unknown as FakeSvgNode;
    expect(plain.getAttribute('data-katha-highlight-id')).toBe('hl-1');
    expect(plain.getAttribute('data-has-note')).toBe('false');
    expect(plain.children.some((c) => c.getAttribute('data-katha-highlight-part') === 'fill')).toBe(true);
    const plainUnderline = plain.children.find((c) => c.getAttribute('data-katha-highlight-part') === 'underline');
    expect(plainUnderline).toBeDefined();
    expect(plainUnderline!.getAttribute('stroke-dasharray')).toBeNull();
    expect(plain.children.some((c) => c.getAttribute('data-katha-highlight-part') === 'note-marker')).toBe(false);

    const noted = drawAccessibleHighlight(rects, {
      id: 'hl-2',
      hasNote: true,
      theme: 'high-contrast',
    }) as unknown as FakeSvgNode;
    expect(noted.getAttribute('data-has-note')).toBe('true');
    const notedUnderline = noted.children.find((c) => c.getAttribute('data-katha-highlight-part') === 'underline');
    expect(notedUnderline!.getAttribute('stroke')).toBe(getHighlightPalette('high-contrast').stroke);
    expect(notedUnderline!.getAttribute('stroke-dasharray')).toBe('5 2');
    expect(noted.children.some((c) => c.getAttribute('data-katha-highlight-part') === 'note-marker')).toBe(true);

    const preview = drawSelectionPreview(rects, { theme: 'dark' }) as unknown as FakeSvgNode;
    expect(preview.getAttribute('data-katha-highlight-preview')).toBe('true');
    expect(preview.children).toHaveLength(1);
    expect(preview.children[0]!.getAttribute('stroke-dasharray')).toBe('4 2');
  });

  it('collects sentence ranges and supports keyboard sentence stepping, range expansion, and highlight overlay syncing', () => {
    vi.stubGlobal('document', {
      createElementNS: (_ns: string, tag: string) => createFakeSvgNode(tag),
    });

    const doc = createFakeChapterDoc([
      'Call me Ishmael. Some years ago I went to sea.',
      'There is magic in it.',
    ]);
    const sentences = collectDocumentSentenceRanges(doc as unknown as Document, 'en');
    expect(sentences.map((s) => s.text)).toEqual([
      'Call me Ishmael.',
      'Some years ago I went to sea.',
      'There is magic in it.',
    ]);

    const addedKeys = new Map<string, { range: Range; options: unknown }>();
    const fakeOverlayer = {
      add: vi.fn((key: string, range: Range, _draw: unknown, opts: unknown) => {
        addedKeys.set(key, { range, options: opts });
      }),
      remove: vi.fn((key: string) => {
        addedKeys.delete(key);
      }),
      redraw: vi.fn(),
    } as unknown as Overlayer;

    const book = {
      sections: [{ cfi: 'epubcfi(/6/2[ch1])' }],
      resolveCFI: vi.fn(() => ({
        index: 0,
        anchor: () => sentences[0]!.range,
      })),
    } as unknown as EPUB;

    const controller = createHighlightsController({
      book,
      sections: [{ index: 0, id: 'ch1', href: 'ch1.xhtml', title: 'Chapter 1', linear: true }],
      metadata: { title: 'Test', authors: ['Author'], language: 'en' },
      getRendererEl: () => null,
      isFixedLayout: false,
      getPosition: () => ({ sectionIndex: 0, characterOffset: 0 }),
      getTheme: () => 'light',
      isClosed: () => false,
      assertOpen: () => {},
    });

    controller.attachOverlayer(0, doc as unknown as Document, fakeOverlayer);

    // Select current sentence from keyboard
    const first = controller.selectSentenceForHighlight('current');
    expect(first).not.toBeNull();
    expect(first!.text).toBe('Call me Ishmael.');
    expect(first!.cfi).toMatch(/^epubcfi\(/);
    expect(first!.sentenceIndex).toBe(1);
    expect(first!.sentenceCount).toBe(3);
    expect(addedKeys.has('katha-highlight-preview')).toBe(true);

    // Expand selection to include second sentence
    const expanded = controller.selectSentenceForHighlight('next', true);
    expect(expanded).not.toBeNull();
    expect(expanded!.text).toBe('Call me Ishmael. Some years ago I went to sea.');

    // Step to next sentence (collapses to single sentence 3)
    const third = controller.selectSentenceForHighlight('next', false);
    expect(third).not.toBeNull();
    expect(third!.text).toBe('There is magic in it.');

    // Sync saved highlights onto overlayer
    controller.setHighlights([
      { id: 'h-1', cfi: first!.cfi, sectionIndex: 0, hasNote: true },
    ]);
    expect(addedKeys.has('katha-highlight-h-1')).toBe(true);

    // Clear preview selection without disturbing saved highlight
    controller.clearHighlightSelection();
    expect(addedKeys.has('katha-highlight-preview')).toBe(false);
    expect(addedKeys.has('katha-highlight-h-1')).toBe(true);
  });
});
