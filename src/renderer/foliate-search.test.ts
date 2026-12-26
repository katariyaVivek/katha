import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BookPosition, ReadingTheme, SectionInfo } from './contract';
import {
  createSearchController,
  drawSearchMatchHighlight,
  getSearchHighlightPalette,
  isSearchForcedColorsActive,
  searchDocument,
} from './foliate-search';
import type { EPUB } from './vendor/foliate-js/epub.js';
import type { Overlayer } from './vendor/foliate-js/overlayer.js';

interface MiniNode {
  readonly nodeType: 1 | 3;
  readonly nodeName: string;
  readonly localName?: string;
  readonly tagName?: string;
  readonly nodeValue: string | null;
  parentNode: MiniNode | null;
  readonly childNodes: MiniNode[];
  readonly ownerDocument: MiniDocument;
}

interface MiniDocument {
  readonly documentElement: MiniNode;
  readonly body: MiniNode;
  createRange(): {
    startContainer: MiniNode | null;
    startOffset: number;
    endContainer: MiniNode | null;
    endOffset: number;
    collapsed: boolean;
    setStart(node: MiniNode, offset: number): void;
    setEnd(node: MiniNode, offset: number): void;
    getClientRects(): DOMRect[];
  };
}

function buildMiniDoc(
  spec: Array<{ tag: string; children: Array<string | { tag: string; text: string }> }>,
  headChildren: Array<{ tag: string; text: string }> = [],
): Document {
  const doc = {} as MiniDocument;

  const makeEl = (tag: string, parent: MiniNode | null): MiniNode => ({
    nodeType: 1,
    nodeName: tag.toUpperCase(),
    localName: tag.toLowerCase(),
    tagName: tag.toUpperCase(),
    nodeValue: null,
    parentNode: parent,
    childNodes: [],
    ownerDocument: doc,
  });

  const makeText = (text: string, parent: MiniNode): MiniNode => ({
    nodeType: 3,
    nodeName: '#text',
    nodeValue: text,
    parentNode: parent,
    childNodes: [],
    ownerDocument: doc,
  });

  const html = makeEl('html', null);
  const head = makeEl('head', html);
  for (const h of headChildren) {
    const el = makeEl(h.tag, head);
    el.childNodes.push(makeText(h.text, el));
    head.childNodes.push(el);
  }
  html.childNodes.push(head);

  const body = makeEl('body', html);
  for (const block of spec) {
    const el = makeEl(block.tag, body);
    for (const child of block.children) {
      if (typeof child === 'string') {
        el.childNodes.push(makeText(child, el));
      } else {
        const sub = makeEl(child.tag, el);
        sub.childNodes.push(makeText(child.text, sub));
        el.childNodes.push(sub);
      }
    }
    body.childNodes.push(el);
  }
  html.childNodes.push(body);

  Object.assign(doc, {
    documentElement: html,
    body,
    createRange() {
      const range = {
        startContainer: null as MiniNode | null,
        startOffset: 0,
        endContainer: null as MiniNode | null,
        endOffset: 0,
        get collapsed(): boolean {
          return this.startContainer === this.endContainer && this.startOffset === this.endOffset;
        },
        setStart(node: MiniNode, offset: number) {
          this.startContainer = node;
          this.startOffset = offset;
        },
        setEnd(node: MiniNode, offset: number) {
          this.endContainer = node;
          this.endOffset = offset;
        },
        getClientRects(): DOMRect[] {
          return [{ left: 10, top: 20, width: 40, height: 16, right: 50, bottom: 36 } as DOMRect];
        },
      };
      return range;
    },
  });

  return doc as unknown as Document;
}

describe('searchDocument', () => {
  it('finds case-insensitive matches across inline elements with bounded snippets and valid CFIs', () => {
    const doc = buildMiniDoc([
      {
        tag: 'p',
        children: ['Chief among these motives was the overwhelming idea of the great ', { tag: 'em', text: 'Whale' }, ' himself.'],
      },
      {
        tag: 'p',
        children: ['Another mention of the whale at sea.'],
      },
    ]);

    const { matches, truncated } = searchDocument(doc, 'whale', {
      sectionIndex: 0,
      sectionTitle: 'Chapter 1: Loomings',
      sectionCfi: '/6/4',
      contextChars: 20,
    });

    expect(truncated).toBe(false);
    expect(matches).toHaveLength(2);
    expect(matches[0]?.sectionTitle).toBe('Chapter 1: Loomings');
    expect(matches[0]?.snippet.match).toBe('Whale');
    expect(matches[0]?.snippet.before).toContain('great ');
    expect(matches[0]?.snippet.after).toContain(' himself.');
    expect(matches[0]?.cfi).toMatch(/^epubcfi\(\/6\/4!/);

    expect(matches[1]?.snippet.match).toBe('whale');
    expect(matches[1]?.cfi).toMatch(/^epubcfi\(\/6\/4!/);
    expect(matches[1]?.cfi).not.toBe(matches[0]?.cfi);
  });

  it('rejects text inside script, style, noscript, template, iframe, object, embed, applet, title, and head', () => {
    const doc = buildMiniDoc(
      [
        { tag: 'script', children: ['const secret = "whale"; alert("whale");'] },
        { tag: 'style', children: ['.whale { color: red; }'] },
        { tag: 'noscript', children: ['noscript whale fallback'] },
        { tag: 'template', children: ['template whale content'] },
        { tag: 'iframe', children: ['iframe whale fallback'] },
        { tag: 'object', children: ['object whale fallback'] },
        { tag: 'embed', children: ['embed whale fallback'] },
        { tag: 'applet', children: ['applet whale fallback'] },
        { tag: 'title', children: ['inline title whale'] },
        { tag: 'p', children: ['Only this visible whale should match.'] },
      ],
      [{ tag: 'title', text: 'Head whale title' }],
    );

    const { matches } = searchDocument(doc, 'whale', {
      sectionIndex: 0,
      sectionTitle: 'Chapter 1',
      sectionCfi: '/6/4',
    });

    expect(matches).toHaveLength(1);
    expect(matches[0]?.snippet.before).toContain('Only this visible ');
    expect(matches[0]?.snippet.after).toContain(' should match.');
  });

  it('does not join text across block boundaries into false matches', () => {
    const doc = buildMiniDoc([
      { tag: 'p', children: ['foo'] },
      { tag: 'p', children: ['bar'] },
    ]);

    const { matches } = searchDocument(doc, 'foobar', {
      sectionIndex: 0,
      sectionTitle: 'Chapter 1',
      sectionCfi: '/6/4',
    });

    expect(matches).toHaveLength(0);
  });

  it('truncates results cleanly when remainingLimit is reached', () => {
    const doc = buildMiniDoc([
      { tag: 'p', children: ['whale one, whale two, whale three'] },
    ]);

    const { matches, truncated } = searchDocument(doc, 'whale', {
      sectionIndex: 0,
      sectionTitle: 'Chapter 1',
      sectionCfi: '/6/4',
      remainingLimit: 2,
    });

    expect(matches).toHaveLength(2);
    expect(truncated).toBe(true);
  });
});

describe('createSearchController', () => {
  it('searches across multiple spine sections and supports AbortSignal cancellation', async () => {
    const doc1 = buildMiniDoc([{ tag: 'p', children: ['First whale sighting.'] }]);
    const doc2 = buildMiniDoc([{ tag: 'p', children: ['Second whale sighting.'] }]);

    const sections: SectionInfo[] = [
      { index: 0, id: 'ch1', href: 'ch1.xhtml', title: 'Chapter 1', linear: true },
      { index: 1, id: 'ch2', href: 'ch2.xhtml', title: 'Chapter 2', linear: true },
    ];

    const book = {
      sections: [
        { id: 'ch1', cfi: '/6/2', createDocument: vi.fn(async () => doc1) },
        { id: 'ch2', cfi: '/6/4', createDocument: vi.fn(async () => doc2) },
      ],
      resolveCFI: vi.fn(),
    } as unknown as EPUB;

    let pos: BookPosition = { sectionIndex: 0, characterOffset: 0 };
    const controller = createSearchController({
      book,
      sections,
      getRendererEl: () => null,
      isFixedLayout: false,
      getPosition: () => pos,
      setPosition: (next) => {
        pos = next;
        return pos;
      },
      isClosed: () => false,
      assertOpen: () => {},
    });

    const result = await controller.search('whale');
    expect(result.query).toBe('whale');
    expect(result.truncated).toBe(false);
    expect(result.matches).toHaveLength(2);
    expect(result.matches[0]?.sectionIndex).toBe(0);
    expect(result.matches[1]?.sectionIndex).toBe(1);

    const abortController = new AbortController();
    abortController.abort();
    await expect(controller.search('whale', { signal: abortController.signal })).rejects.toThrow(/aborted/i);
  });

  it('navigates via book.resolveCFI and skips overlayer on fixed-layout books', async () => {
    const doc = buildMiniDoc([{ tag: 'p', children: ['Fixed-layout whale spread.'] }]);
    const sections: SectionInfo[] = [
      { index: 0, id: 'p1', href: 'p1.xhtml', title: 'Page 1', linear: true },
      { index: 1, id: 'p2', href: 'p2.xhtml', title: 'Page 2', linear: true },
    ];

    const goToSpy = vi.fn(async () => {});
    const fakeRenderer = { goTo: goToSpy };
    const fakeRange = doc.createRange();
    const book = {
      sections: [
        { id: 'p1', cfi: '/6/2', createDocument: vi.fn(async () => doc) },
        { id: 'p2', cfi: '/6/4', createDocument: vi.fn(async () => doc) },
      ],
      resolveCFI: vi.fn(() => ({ index: 1, anchor: () => fakeRange })),
    } as unknown as EPUB;

    let pos: BookPosition = { sectionIndex: 0, characterOffset: 0 };
    const controller = createSearchController({
      book,
      sections,
      getRendererEl: () => fakeRenderer as never,
      isFixedLayout: true,
      getPosition: () => pos,
      setPosition: (next) => {
        pos = next;
        return pos;
      },
      isClosed: () => false,
      assertOpen: () => {},
    });

    const attachSpy = vi.fn();
    controller.handleCreateOverlayer({ doc, index: 1, attach: attachSpy });
    expect(attachSpy).not.toHaveBeenCalled();

    const nextPos = await controller.goToSearchMatch({
      cfi: 'epubcfi(/6/4!/4/2/1:0,/4/2/1:5)',
      sectionIndex: 1,
      sectionTitle: 'Page 2',
      snippet: { before: '', match: 'whale', after: '' },
    });

    expect(goToSpy).toHaveBeenCalledTimes(1);
    expect(nextPos?.sectionIndex).toBe(1);
  });
});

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

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function compositeOver(fgHex: string, alpha: number, bgHex: string): [number, number, number] {
  const [fr, fg, fb] = parseHexRgb(fgHex);
  const [br, bg, bb] = parseHexRgb(bgHex);
  return [
    fr * alpha + br * (1 - alpha),
    fg * alpha + bg * (1 - alpha),
    fb * alpha + bb * (1 - alpha),
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const linearize = (channel: number): number => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function contrastRatio(rgbA: [number, number, number], rgbB: [number, number, number]): number {
  const l1 = relativeLuminance(rgbA);
  const l2 = relativeLuminance(rgbB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('search highlight overlay palette and rendering', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns theme-aware palettes that preserve WCAG contrast over iframe backgrounds for text and links', () => {
    const themeColors: Record<
      ReadingTheme,
      { bg: string; text: string; link: string; visited: string; minContrast: number }
    > = {
      light: { bg: '#fbf7f0', text: '#1f1b16', link: '#0b4f8c', visited: '#5b2c6f', minContrast: 4.5 },
      sepia: { bg: '#f4ecd8', text: '#2c2115', link: '#0b4f8c', visited: '#5b2c6f', minContrast: 4.5 },
      dark: { bg: '#17140f', text: '#ece6dc', link: '#9cc2ff', visited: '#d0b3ff', minContrast: 4.5 },
      'high-contrast': { bg: '#000000', text: '#ffffff', link: '#9cc2ff', visited: '#d0b3ff', minContrast: 7.0 },
    };

    expect(isSearchForcedColorsActive()).toBe(false);
    expect(getSearchHighlightPalette(undefined, false)).toEqual(getSearchHighlightPalette('light', false));

    for (const [theme, colors] of Object.entries(themeColors) as Array<
      [ReadingTheme, (typeof themeColors)[ReadingTheme]]
    >) {
      const palette = getSearchHighlightPalette(theme, false);
      const alpha = Number.parseFloat(palette.fillOpacity);
      const compositedBg = compositeOver(palette.fill, alpha, colors.bg);

      expect(contrastRatio(parseHexRgb(colors.text), compositedBg)).toBeGreaterThanOrEqual(colors.minContrast);
      expect(contrastRatio(parseHexRgb(colors.link), compositedBg)).toBeGreaterThanOrEqual(colors.minContrast);
      expect(contrastRatio(parseHexRgb(colors.visited), compositedBg)).toBeGreaterThanOrEqual(colors.minContrast);
    }

    expect(getSearchHighlightPalette('light', true)).toEqual({
      fill: 'Mark',
      fillOpacity: '0.20',
      stroke: 'Highlight',
    });
  });

  it('draws translucent fill and 2px solid underline in horizontal and vertical writing modes and skips empty rects', () => {
    vi.stubGlobal('document', {
      createElementNS: (_ns: string, tag: string) => createFakeSvgNode(tag),
    });

    const rects = [
      { left: 0, top: 0, right: 0, bottom: 16, width: 0, height: 16 } as DOMRectReadOnly,
      { left: 10, top: 20, right: 90, bottom: 40, width: 80, height: 20 } as DOMRectReadOnly,
      { left: 10, top: 44, right: 50, bottom: 44, width: 40, height: 0 } as DOMRectReadOnly,
    ];

    const horizontal = drawSearchMatchHighlight(rects, {
      theme: 'sepia',
      writingMode: 'horizontal-tb',
      forcedColors: false,
    }) as unknown as FakeSvgNode;

    expect(horizontal.getAttribute('data-katha-search-highlight')).toBe('true');
    expect(horizontal.style.getPropertyValue('forced-color-adjust')).toBe('');
    expect(horizontal.children).toHaveLength(2);

    const fill = horizontal.children[0]!;
    expect(fill.tag).toBe('rect');
    expect(fill.getAttribute('data-katha-search-part')).toBe('fill');
    expect(fill.getAttribute('fill')).toBe('#f59e0b');
    expect(fill.getAttribute('fill-opacity')).toBe('0.22');

    const underline = horizontal.children[1]!;
    expect(underline.tag).toBe('line');
    expect(underline.getAttribute('data-katha-search-part')).toBe('underline');
    expect(underline.getAttribute('x1')).toBe('10');
    expect(underline.getAttribute('y1')).toBe('39');
    expect(underline.getAttribute('x2')).toBe('90');
    expect(underline.getAttribute('y2')).toBe('39');
    expect(underline.getAttribute('stroke')).toBe('#78350f');
    expect(underline.getAttribute('stroke-width')).toBe('2');

    const vertical = drawSearchMatchHighlight([rects[1]!], {
      theme: 'dark',
      writingMode: 'vertical-rl',
      forcedColors: false,
    }) as unknown as FakeSvgNode;

    const verticalUnderline = vertical.children[1]!;
    expect(verticalUnderline.getAttribute('x1')).toBe('89');
    expect(verticalUnderline.getAttribute('y1')).toBe('20');
    expect(verticalUnderline.getAttribute('x2')).toBe('89');
    expect(verticalUnderline.getAttribute('y2')).toBe('40');
    expect(verticalUnderline.getAttribute('stroke')).toBe('#fcd34d');
  });

  it('uses CSS system colors and forced-color-adjust: none when forced-colors is active', () => {
    vi.stubGlobal('document', {
      createElementNS: (_ns: string, tag: string) => createFakeSvgNode(tag),
    });

    const rect = { left: 12, top: 24, right: 112, bottom: 44, width: 100, height: 20 } as DOMRectReadOnly;
    const group = drawSearchMatchHighlight([rect], {
      theme: 'light',
      forcedColors: true,
    }) as unknown as FakeSvgNode;

    expect(group.getAttribute('data-katha-search-highlight')).toBe('true');
    expect(group.style.getPropertyValue('forced-color-adjust')).toBe('none');
    expect(group.children[0]!.getAttribute('fill')).toBe('Mark');
    expect(group.children[0]!.getAttribute('fill-opacity')).toBe('0.20');
    expect(group.children[1]!.getAttribute('stroke')).toBe('Highlight');
    expect(group.children[1]!.getAttribute('stroke-width')).toBe('2');
  });

  it('redraws active search highlight on theme switch and forced-colors media changes, and cleans up on destroy', async () => {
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
    vi.stubGlobal('window', {
      matchMedia: vi.fn(() => ({
        get matches() {
          return forcedColorsMatches;
        },
        addEventListener,
        removeEventListener,
      })),
    });

    const doc = buildMiniDoc([{ tag: 'p', children: ['Theme-aware whale match.'] }]);
    const fakeRange = doc.createRange();
    const renderedGroups: FakeSvgNode[] = [];
    const fakeOverlayer = {
      add: vi.fn((_key: string, range: Range, draw: (rects: DOMRectList | DOMRect[]) => SVGElement) => {
        renderedGroups.push(draw(range.getClientRects()) as unknown as FakeSvgNode);
      }),
      remove: vi.fn(),
      redraw: vi.fn(),
    } as unknown as Overlayer;

    const sections: SectionInfo[] = [
      { index: 0, id: 'ch1', href: 'ch1.xhtml', title: 'Chapter 1', linear: true },
    ];
    const book = {
      sections: [{ id: 'ch1', cfi: '/6/2', createDocument: vi.fn(async () => doc) }],
      resolveCFI: vi.fn(() => ({ index: 0, anchor: () => fakeRange })),
    } as unknown as EPUB;

    let currentTheme: ReadingTheme | undefined = 'light';
    let pos: BookPosition = { sectionIndex: 0, characterOffset: 0 };
    const fakeRenderer = {
      goTo: vi.fn(async () => {}),
      getContents: () => [{ index: 0, doc, overlayer: fakeOverlayer }],
    };

    const controller = createSearchController({
      book,
      sections,
      getRendererEl: () => fakeRenderer as never,
      isFixedLayout: false,
      getPosition: () => pos,
      setPosition: (next) => {
        pos = next;
        return pos;
      },
      getTheme: () => currentTheme,
      isClosed: () => false,
      assertOpen: () => {},
    });

    controller.attachOverlayer(0, doc, fakeOverlayer);
    await controller.goToSearchMatch({
      cfi: 'epubcfi(/6/2!/4/2/1:0,/4/2/1:5)',
      sectionIndex: 0,
      sectionTitle: 'Chapter 1',
      snippet: { before: '', match: 'whale', after: '' },
    });

    expect(renderedGroups).toHaveLength(1);
    expect(renderedGroups[0]!.children[0]!.getAttribute('fill')).toBe('#f59e0b');
    expect(renderedGroups[0]!.children[1]!.getAttribute('stroke')).toBe('#92400e');

    // Theme switch via redraw(theme)
    currentTheme = 'high-contrast';
    controller.redraw('high-contrast');
    const hcGroup = renderedGroups[renderedGroups.length - 1]!;
    expect(hcGroup.children[0]!.getAttribute('fill')).toBe('#fde047');
    expect(hcGroup.children[0]!.getAttribute('fill-opacity')).toBe('0.20');
    expect(hcGroup.children[1]!.getAttribute('stroke')).toBe('#ffffff');

    // Forced-colors media query change triggers redraw with system colors
    forcedColorsMatches = true;
    for (const cb of listeners) cb();
    const fcGroup = renderedGroups[renderedGroups.length - 1]!;
    expect(fcGroup.style.getPropertyValue('forced-color-adjust')).toBe('none');
    expect(fcGroup.children[0]!.getAttribute('fill')).toBe('Mark');
    expect(fcGroup.children[1]!.getAttribute('stroke')).toBe('Highlight');

    // Destroy removes media query listener
    controller.destroy();
    expect(removeEventListener).toHaveBeenCalledWith('change', expect.any(Function));
    expect(listeners.size).toBe(0);
  });
});
