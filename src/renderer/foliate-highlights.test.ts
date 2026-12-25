import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createHighlightsController,
  drawAccessibleHighlight,
  drawSelectionPreview,
  getHighlightPalette,
  isForcedColorsActive,
} from './foliate-highlights';
import { collectDocumentSentenceRanges } from './sentence-anchor';
import type { EPUB } from './vendor/foliate-js/epub.js';
import type { Overlayer } from './vendor/foliate-js/overlayer.js';

interface FakeSvgNode {
  tag: string;
  attrs: Map<string, string>;
  styleProps: Map<string, string>;
  style: {
    setProperty(name: string, value: string): void;
    getPropertyValue(name: string): string;
  };
  children: FakeSvgNode[];
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  append(...nodes: FakeSvgNode[]): void;
}

function createFakeSvgNode(tag: string): FakeSvgNode {
  const attrs = new Map<string, string>();
  const styleProps = new Map<string, string>();
  const children: FakeSvgNode[] = [];
  return {
    tag,
    attrs,
    styleProps,
    style: {
      setProperty(name: string, value: string) {
        styleProps.set(name, value);
      },
      getPropertyValue(name: string) {
        return styleProps.get(name) ?? '';
      },
    },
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

  it('uses CSS system colors and forced-color-adjust: auto when forced-colors is active, and defaults safely without window.matchMedia', () => {
    vi.stubGlobal('document', {
      createElementNS: (_ns: string, tag: string) => createFakeSvgNode(tag),
    });

    // Without window / matchMedia defined, forced-colors defaults to false
    expect(isForcedColorsActive()).toBe(false);
    expect(getHighlightPalette('light')).toEqual({
      fill: '#f59e0b',
      fillOpacity: '0.24',
      stroke: '#92400e',
      previewFill: '#0b4f8c',
      previewStroke: '#0b4f8c',
    });

    const rects = [
      { left: 10, top: 20, right: 110, bottom: 40, width: 100, height: 20 } as DOMRectReadOnly,
    ];

    // Explicit forcedColors: true overrides theme hex values with system colors
    for (const theme of ['light', 'sepia', 'dark', 'high-contrast'] as const) {
      const palette = getHighlightPalette(theme, true);
      expect(palette.fill).toBe('Highlight');
      expect(palette.stroke).toBe('CanvasText');
      expect(palette.previewFill).toBe('Highlight');
      expect(palette.previewStroke).toBe('Highlight');
    }

    const forcedHighlight = drawAccessibleHighlight(rects, {
      id: 'hl-fc',
      hasNote: true,
      theme: 'high-contrast',
      forcedColors: true,
    }) as unknown as FakeSvgNode;
    expect(forcedHighlight.style.getPropertyValue('forced-color-adjust')).toBe('auto');
    const forcedFill = forcedHighlight.children.find((c) => c.getAttribute('data-katha-highlight-part') === 'fill');
    const forcedUnderline = forcedHighlight.children.find(
      (c) => c.getAttribute('data-katha-highlight-part') === 'underline',
    );
    const forcedMarker = forcedHighlight.children.find(
      (c) => c.getAttribute('data-katha-highlight-part') === 'note-marker',
    );
    expect(forcedFill!.getAttribute('fill')).toBe('Highlight');
    expect(forcedUnderline!.getAttribute('stroke')).toBe('CanvasText');
    expect(forcedMarker!.getAttribute('fill')).toBe('CanvasText');

    const forcedPreview = drawSelectionPreview(rects, {
      theme: 'dark',
      forcedColors: true,
    }) as unknown as FakeSvgNode;
    expect(forcedPreview.style.getPropertyValue('forced-color-adjust')).toBe('auto');
    expect(forcedPreview.children[0]!.getAttribute('fill')).toBe('Highlight');
    expect(forcedPreview.children[0]!.getAttribute('stroke')).toBe('Highlight');

    // When forcedColors is false, forced-color-adjust is not set and hex colors are preserved
    const normalHighlight = drawAccessibleHighlight(rects, {
      id: 'hl-normal',
      hasNote: false,
      theme: 'dark',
      forcedColors: false,
    }) as unknown as FakeSvgNode;
    expect(normalHighlight.style.getPropertyValue('forced-color-adjust')).toBe('');
    const normalUnderline = normalHighlight.children.find(
      (c) => c.getAttribute('data-katha-highlight-part') === 'underline',
    );
    expect(normalUnderline!.getAttribute('stroke')).toBe('#fcd34d');

    const normalPreview = drawSelectionPreview(rects, {
      theme: 'sepia',
      forcedColors: false,
    }) as unknown as FakeSvgNode;
    expect(normalPreview.style.getPropertyValue('forced-color-adjust')).toBe('');
    expect(normalPreview.children[0]!.getAttribute('stroke')).toBe('#0b4f8c');
  });

  it('keeps high-contrast blended link contrast at or above 7:1 for unvisited and visited links', () => {
    const palette = getHighlightPalette('high-contrast', false);
    expect(palette.fill).toBe('#fde047');
    expect(palette.fillOpacity).toBe('0.18');
    expect(palette.stroke).toBe('#ffffff');

    const parseHex = (hex: string): [number, number, number] => [
      Number.parseInt(hex.slice(1, 3), 16),
      Number.parseInt(hex.slice(3, 5), 16),
      Number.parseInt(hex.slice(5, 7), 16),
    ];
    const blend = (
      top: [number, number, number],
      bottom: [number, number, number],
      alpha: number,
    ): [number, number, number] => [
      top[0] * alpha + bottom[0] * (1 - alpha),
      top[1] * alpha + bottom[1] * (1 - alpha),
      top[2] * alpha + bottom[2] * (1 - alpha),
    ];
    const luminance = ([r, g, b]: [number, number, number]): number => {
      const linearize = (channel: number): number => {
        const s = channel / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
    };
    const contrastRatio = (c1: [number, number, number], c2: [number, number, number]): number => {
      const l1 = luminance(c1);
      const l2 = luminance(c2);
      const lighter = Math.max(l1, l2);
      const darker = Math.min(l1, l2);
      return (lighter + 0.05) / (darker + 0.05);
    };

    const alpha = Number.parseFloat(palette.fillOpacity);
    const fillRgb = parseHex(palette.fill);
    const bgRgb = parseHex('#000000');
    const blendedBg = blend(fillRgb, bgRgb, alpha);

    for (const linkHex of ['#9cc2ff', '#d0b3ff'] as const) {
      const linkRgb = parseHex(linkHex);
      // Contrast with highlight behind link text
      expect(contrastRatio(linkRgb, blendedBg)).toBeGreaterThanOrEqual(7);
      // Contrast with translucent SVG overlay drawn on top of link text
      const overlaidLink = blend(fillRgb, linkRgb, alpha);
      expect(contrastRatio(overlaidLink, blendedBg)).toBeGreaterThanOrEqual(7);
    }
    // Crisp white underline remains 21:1 against black background
    expect(contrastRatio(parseHex(palette.stroke), bgRgb)).toBeCloseTo(21, 1);
  });

  it('redraws highlights on forced-colors media query change and removes listener on destroy even with pending rAF', () => {
    vi.stubGlobal('document', {
      createElementNS: (_ns: string, tag: string) => createFakeSvgNode(tag),
    });

    let forcedColorsMatches = false;
    const listeners = new Set<() => void>();
    const addEventListener = vi.fn((event: string, cb: () => void) => {
      if (event === 'change') listeners.add(cb);
    });
    const removeEventListener = vi.fn((event: string, cb: () => void) => {
      if (event === 'change') listeners.delete(cb);
    });
    const mql = {
      media: '(forced-colors: active)',
      get matches() {
        return forcedColorsMatches;
      },
      addEventListener,
      removeEventListener,
    };
    vi.stubGlobal('window', {
      matchMedia: vi.fn((query: string) => {
        if (query === '(forced-colors: active)') {
          return mql;
        }
        return { matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() };
      }),
    });

    let nextFrameId = 1;
    const pendingFrames = new Map<number, FrameRequestCallback>();
    const cancelAnimationFrame = vi.fn((id: number) => {
      pendingFrames.delete(id);
    });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextFrameId++;
      pendingFrames.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', cancelAnimationFrame);

    const doc = createFakeChapterDoc(['Call me Ishmael. Some years ago I went to sea.']);
    const sentences = collectDocumentSentenceRanges(doc as unknown as Document, 'en');

    const drawn = new Map<string, { draw: (rects: DOMRectReadOnly[]) => FakeSvgNode; element: FakeSvgNode }>();
    const fakeRects = [{ left: 0, top: 0, right: 80, bottom: 18, width: 80, height: 18 } as DOMRectReadOnly];
    const fakeOverlayer = {
      add: vi.fn((key: string, _range: Range, draw: (rects: DOMRectReadOnly[]) => FakeSvgNode) => {
        drawn.set(key, { draw, element: draw(fakeRects) });
      }),
      remove: vi.fn((key: string) => {
        drawn.delete(key);
      }),
      redraw: vi.fn(() => {
        for (const [key, entry] of drawn.entries()) {
          drawn.set(key, { draw: entry.draw, element: entry.draw(fakeRects) });
        }
      }),
    } as unknown as Overlayer;

    const book = {
      sections: [{ cfi: 'epubcfi(/6/2[ch1])' }],
      resolveCFI: vi.fn(() => ({
        index: 0,
        anchor: () => sentences[0]!.range,
      })),
    } as unknown as EPUB;

    let closed = false;
    const controller = createHighlightsController({
      book,
      sections: [{ index: 0, id: 'ch1', href: 'ch1.xhtml', title: 'Chapter 1', linear: true }],
      metadata: { title: 'Test', authors: ['Author'], language: 'en' },
      getRendererEl: () => null,
      isFixedLayout: false,
      getPosition: () => ({ sectionIndex: 0, characterOffset: 0 }),
      getTheme: () => 'high-contrast',
      isClosed: () => closed,
      assertOpen: () => {},
    });

    expect(addEventListener).toHaveBeenCalledWith('change', expect.any(Function));

    controller.attachOverlayer(0, doc as unknown as Document, fakeOverlayer);
    const selected = controller.selectSentenceForHighlight('current');
    expect(selected).not.toBeNull();
    controller.setHighlights([{ id: 'h-fc', cfi: selected!.cfi, sectionIndex: 0, hasNote: false }]);

    // Initially forced-colors is inactive -> high-contrast hex stroke
    const initialHighlight = drawn.get('katha-highlight-h-fc')!.element;
    const initialUnderline = initialHighlight.children.find(
      (c) => c.getAttribute('data-katha-highlight-part') === 'underline',
    );
    expect(initialUnderline!.getAttribute('stroke')).toBe('#ffffff');
    expect(initialHighlight.style.getPropertyValue('forced-color-adjust')).toBe('');

    // Toggle forced-colors on and fire change event -> controller redraws with system colors
    forcedColorsMatches = true;
    for (const cb of listeners) cb();

    const activeHighlight = drawn.get('katha-highlight-h-fc')!.element;
    const activeUnderline = activeHighlight.children.find(
      (c) => c.getAttribute('data-katha-highlight-part') === 'underline',
    );
    expect(activeUnderline!.getAttribute('stroke')).toBe('CanvasText');
    expect(activeHighlight.style.getPropertyValue('forced-color-adjust')).toBe('auto');

    const activePreview = drawn.get('katha-highlight-preview')!.element;
    expect(activePreview.style.getPropertyValue('forced-color-adjust')).toBe('auto');
    expect(activePreview.children[0]!.getAttribute('stroke')).toBe('Highlight');

    // Direct Overlayer.redraw() re-invokes stored draw callbacks with fresh forced-colors state
    forcedColorsMatches = false;
    fakeOverlayer.redraw();
    const redrawnHighlight = drawn.get('katha-highlight-h-fc')!.element;
    const redrawnUnderline = redrawnHighlight.children.find(
      (c) => c.getAttribute('data-katha-highlight-part') === 'underline',
    );
    expect(redrawnUnderline!.getAttribute('stroke')).toBe('#ffffff');

    // A redraw animation frame is still pending; destroy() must cancel it and detach the MQL listener
    expect(pendingFrames.size).toBeGreaterThan(0);
    closed = true;
    controller.destroy();
    expect(removeEventListener).toHaveBeenCalledWith('change', expect.any(Function));
    expect(listeners.size).toBe(0);
    expect(cancelAnimationFrame).toHaveBeenCalled();
  });
});
