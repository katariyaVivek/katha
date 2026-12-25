import { describe, expect, it, vi } from 'vitest';
import type { BookPosition, SectionInfo } from './contract';
import { createSearchController, searchDocument } from './foliate-search';
import type { EPUB } from './vendor/foliate-js/epub.js';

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
