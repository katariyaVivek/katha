import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../../test/security/zip-builder';

let mockRenditionLayout: string | undefined;

vi.mock('./vendor/foliate-js/epub.js', () => {
  class MockEPUB {
    readonly transformTarget = new EventTarget();
    readonly metadata = { title: 'The Lantern Harbor', author: 'Mira Solis', language: 'en' };
    readonly toc = [];
    readonly sections = [
      { id: 'ch1', linear: 'yes', createDocument: async () => ({ body: { textContent: 'Chapter 1' } }) },
      { id: 'ch2', linear: 'yes', createDocument: async () => ({ body: { textContent: 'Chapter 2' } }) },
    ];
    get rendition() {
      return mockRenditionLayout ? { layout: mockRenditionLayout } : undefined;
    }
    async init() {
      return this;
    }
    destroy() {}
  }
  return { EPUB: MockEPUB };
});

vi.mock('./vendor/foliate-js/paginator.js', () => ({}));
vi.mock('./vendor/foliate-js/fixed-layout.js', () => ({}));

import { FoliateBookRenderer } from './foliate-adapter';

function createValidEpubBytes(): Uint8Array {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee</dc:identifier>
    <dc:title>The Lantern Harbor</dc:title>
  </metadata>
  <manifest><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="ch1"/></spine>
</package>`;

  const buf = buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/ch1.xhtml', data: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>', method: ZIP_METHOD_DEFLATE },
  ]);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

interface FakeRendererElement extends EventTarget {
  readonly tagName: string;
  readonly attributes: Map<string, string>;
  readonly classList: { add: (cls: string) => void };
  atStart: boolean;
  atEnd: boolean;
  openCalls: number;
  goToCalls: number;
  nextCalls: number;
  prevCalls: number;
  readonly frameTitles: string[];
  setAttribute(name: string, value: string): void;
  setStyles(styles: string): void;
  setFrameTitle(title: string): void;
  open(book: unknown): void;
  goTo(target: { index: number }): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  destroy(): void;
  remove(): void;
}

function createFakeRendererElement(tagName: string): FakeRendererElement {
  const target = new EventTarget();
  const attributes = new Map<string, string>();
  const frameTitles: string[] = [];
  const el: FakeRendererElement = Object.assign(target, {
    tagName,
    attributes,
    frameTitles,
    classList: { add: () => {} },
    atStart: false,
    atEnd: false,
    openCalls: 0,
    goToCalls: 0,
    nextCalls: 0,
    prevCalls: 0,
    setAttribute(name: string, value: string) {
      attributes.set(name, value);
    },
    setStyles() {},
    setFrameTitle(title: string) {
      frameTitles.push(title);
    },
    open() {
      el.openCalls += 1;
    },
    async goTo() {
      el.goToCalls += 1;
    },
    async next() {
      el.nextCalls += 1;
      el.dispatchEvent(new CustomEvent('relocate', { detail: { index: 1 } }));
    },
    async prev() {
      el.prevCalls += 1;
      el.dispatchEvent(new CustomEvent('relocate', { detail: { index: 0 } }));
    },
    destroy() {},
    remove() {},
  });
  return el;
}

afterEach(() => {
  mockRenditionLayout = undefined;
  vi.unstubAllGlobals();
});

describe('FoliateBookRenderer layout switching and page navigation', () => {
  it('sets flow on foliate-paginator without animated, updates flow live in setLayout, and delegates nextPage/previousPage', async () => {
    const createdElements: FakeRendererElement[] = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    const container = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    const renderer = new FoliateBookRenderer({ container });
    const session = await renderer.open(createValidEpubBytes(), { layout: 'scrolled' });

    const paginator = createdElements[0]!;
    expect(paginator.tagName).toBe('foliate-paginator');
    expect(paginator.attributes.get('flow')).toBe('scrolled');
    expect(paginator.attributes.has('animated')).toBe(false);
    expect(session.supportsLayoutSwitching).toBe(true);
    expect(session.currentLayout()).toBe('scrolled');

    const openCallsBefore = paginator.openCalls;
    const goToCallsBefore = paginator.goToCalls;

    // Live switch updates flow attribute without reloading book
    session.setLayout('paginated');
    expect(session.currentLayout()).toBe('paginated');
    expect(paginator.attributes.get('flow')).toBe('paginated');
    expect(paginator.openCalls).toBe(openCallsBefore);
    expect(paginator.goToCalls).toBe(goToCallsBefore);

    // nextPage / previousPage delegate to paginator.next() / paginator.prev()
    expect(await session.nextPage()).toEqual({ sectionIndex: 1, characterOffset: 0 });
    expect(paginator.nextCalls).toBe(1);

    expect(await session.previousPage()).toEqual({ sectionIndex: 0, characterOffset: 0 });
    expect(paginator.prevCalls).toBe(1);

    // Bounds check via atStart / atEnd
    paginator.atStart = true;
    expect(await session.previousPage()).toBeNull();
    expect(paginator.prevCalls).toBe(1);

    paginator.atEnd = true;
    expect(await session.nextPage()).toBeNull();
    expect(paginator.nextCalls).toBe(1);

    await session.close();
    expect(() => session.currentLayout()).toThrow('BookSession is closed');
    expect(() => session.setLayout('scrolled')).toThrow('BookSession is closed');
    await expect(session.nextPage()).rejects.toThrow('BookSession is closed');
    await expect(session.previousPage()).rejects.toThrow('BookSession is closed');
  });

  it('keeps fixed-layout EPUBs on foliate-fxl with supportsLayoutSwitching=false and delegates spread navigation', async () => {
    mockRenditionLayout = 'pre-paginated';
    const createdElements: FakeRendererElement[] = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    const container = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    const renderer = new FoliateBookRenderer({ container });
    const session = await renderer.open(createValidEpubBytes(), { layout: 'scrolled' });

    const fxl = createdElements[0]!;
    expect(fxl.tagName).toBe('foliate-fxl');
    expect(session.supportsLayoutSwitching).toBe(false);
    expect(session.currentLayout()).toBe('paginated');

    // setLayout is a safe no-op for fixed-layout
    session.setLayout('scrolled');
    expect(session.currentLayout()).toBe('paginated');
    expect(fxl.attributes.has('flow')).toBe(false);

    expect(await session.nextPage()).toEqual({ sectionIndex: 1, characterOffset: 0 });
    expect(fxl.nextCalls).toBe(1);

    expect(await session.previousPage()).toEqual({ sectionIndex: 0, characterOffset: 0 });
    expect(fxl.prevCalls).toBe(1);

    await session.close();
  });

  it('sets initial frame title from book metadata and updates it on load with fallbacks', async () => {
    const createdElements: FakeRendererElement[] = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    const container = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    const renderer = new FoliateBookRenderer({ container });
    const session = await renderer.open(createValidEpubBytes(), { layout: 'scrolled' });

    const paginator = createdElements[0]!;
    expect(paginator.frameTitles).toEqual(['The Lantern Harbor']);

    const makeFakeDoc = (title: string): Document =>
      ({
        title,
        addEventListener: () => {},
      }) as unknown as Document;

    // Document title is used when TOC title is absent
    paginator.dispatchEvent(new CustomEvent('load', { detail: { index: 0, doc: makeFakeDoc('  Prologue  ') } }));
    expect(paginator.frameTitles.at(-1)).toBe('Prologue');

    // Blank document title falls back to book metadata title
    paginator.dispatchEvent(new CustomEvent('load', { detail: { index: 1, doc: makeFakeDoc('   ') } }));
    expect(paginator.frameTitles.at(-1)).toBe('The Lantern Harbor');

    await session.close();
  });
});
