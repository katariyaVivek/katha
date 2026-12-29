import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEocdCountMismatchEpub, createNumericXmlEntityTraversalEpub } from '../../test/security/fixtures';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../../test/security/zip-builder';
import type { FoliateLoader, FoliateTocItem } from './vendor/foliate-js/epub.js';

let mockRenditionLayout: string | undefined;
let mockRenditionFlow: string | undefined;
let mockRenditionOrientation: string | undefined;
let mockMetadataTitle: string | undefined;
let lastCapturedLoader: FoliateLoader | undefined;
let epubConstructorCalls = 0;
let epubDestroyCalls = 0;
let mockToc: FoliateTocItem[] | undefined;
let mockSectionsOverride:
  | Array<{
      id: string;
      cfi: string;
      linear: string;
      rendition?: { layout?: string; flow?: string };
      createDocument: () => Promise<{ body: { textContent: string } }>;
    }>
  | undefined;
let mockResolveCfiImpl:
  | ((cfi: string) => { index: number; anchor: (doc: Document) => Element | Range | null } | null)
  | undefined;
let mockResolveHrefImpl:
  | ((href: string) => { index: number; anchor: (doc: Document) => Element | Range | number | null } | null)
  | undefined;

vi.mock('./vendor/foliate-js/epub.js', () => {
  class MockEPUB {
    readonly transformTarget = new EventTarget();
    get metadata() {
      return { title: mockMetadataTitle ?? 'The Lantern Harbor', author: 'Mira Solis', language: 'en' };
    }
    get toc() {
      return mockToc ?? [];
    }
    get sections() {
      return (
        mockSectionsOverride ?? [
          {
            id: 'ch1',
            cfi: 'epubcfi(/6/4[ch1])',
            linear: 'yes',
            createDocument: async () => ({ body: { textContent: 'Chapter 1' } }),
          },
          {
            id: 'ch2',
            cfi: 'epubcfi(/6/6[ch2])',
            linear: 'yes',
            createDocument: async () => ({ body: { textContent: 'Chapter 2' } }),
          },
        ]
      );
    }
    constructor(loader: FoliateLoader) {
      epubConstructorCalls += 1;
      lastCapturedLoader = loader;
    }
    get rendition() {
      if (!mockRenditionLayout && !mockRenditionFlow && !mockRenditionOrientation) {
        return undefined;
      }
      return {
        ...(mockRenditionLayout !== undefined ? { layout: mockRenditionLayout } : {}),
        ...(mockRenditionFlow !== undefined ? { flow: mockRenditionFlow } : {}),
        ...(mockRenditionOrientation !== undefined ? { orientation: mockRenditionOrientation } : {}),
      };
    }
    isExternal(uri: string) {
      return /^https?:\/\//i.test(uri);
    }
    resolveCFI(cfi: string) {
      if (mockResolveCfiImpl) {
        return mockResolveCfiImpl(cfi);
      }
      return null;
    }
    resolveHref(href: string) {
      if (mockResolveHrefImpl) {
        return mockResolveHrefImpl(href);
      }
      return null;
    }
    async init() {
      return this;
    }
    destroy() {
      epubDestroyCalls += 1;
    }
  }
  return { EPUB: MockEPUB };
});

vi.mock('./vendor/foliate-js/paginator.js', () => ({}));
vi.mock('./vendor/foliate-js/fixed-layout.js', () => ({}));

import {
  FoliateBookRenderer,
  normalizeFixedLayoutZoom,
  normalizeRenditionFlow,
  normalizeRenditionOrientation,
} from './foliate-adapter';
import { METADATA_LIMITS, normalizeMetadata } from './foliate-loader';
import {
  buildFixedLayoutContentStyles,
  buildReaderContentStyles,
  FIXED_LAYOUT_CONTENT_STYLES,
  READER_CONTENT_STYLES,
} from './foliate-styles';
import { EPUB_ARCHIVE_LIMITS, UnsafeEpubArchiveError } from './zip-validator';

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
  atStart?: boolean;
  atEnd?: boolean;
  openCalls: number;
  goToCalls: number;
  readonly goToTargets: Array<{ index: number; anchor?: unknown }>;
  nextCalls: number;
  prevCalls: number;
  destroyCalls: number;
  removeCalls: number;
  readonly scrollContentCalls: Array<{ delta?: number; page?: number; edge?: 'start' | 'end' | null; instant?: boolean }>;
  readonly frameTitles: string[];
  setAttribute(name: string, value: string): void;
  setStyles(styles: string): void;
  setFrameTitle(title: string): void;
  open(book: unknown): void;
  goTo(target: { index: number; anchor?: unknown }): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  scrollContent(options?: { delta?: number; page?: number; edge?: 'start' | 'end' | null; instant?: boolean }): boolean;
  destroy(): void;
  remove(): void;
}

function createFakeRendererElement(tagName: string): FakeRendererElement {
  const target = new EventTarget();
  const attributes = new Map<string, string>();
  const frameTitles: string[] = [];
  const scrollContentCalls: Array<{ delta?: number; page?: number; edge?: 'start' | 'end' | null; instant?: boolean }> = [];
  const el: FakeRendererElement = Object.assign(target, {
    tagName,
    attributes,
    frameTitles,
    scrollContentCalls,
    classList: { add: () => {} },
    ...(tagName === 'foliate-paginator' ? { atStart: false, atEnd: false } : {}),
    openCalls: 0,
    goToCalls: 0,
    goToTargets: [],
    nextCalls: 0,
    prevCalls: 0,
    destroyCalls: 0,
    removeCalls: 0,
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
    async goTo(target: { index: number; anchor?: unknown }) {
      el.goToCalls += 1;
      el.goToTargets.push(target);
    },
    async next() {
      el.nextCalls += 1;
      el.dispatchEvent(new CustomEvent('relocate', { detail: { index: 1 } }));
    },
    async prev() {
      el.prevCalls += 1;
      el.dispatchEvent(new CustomEvent('relocate', { detail: { index: 0 } }));
    },
    scrollContent(options?: { delta?: number; page?: number; edge?: 'start' | 'end' | null; instant?: boolean }) {
      scrollContentCalls.push(options ?? {});
      return attributes.get('flow') === 'scrolled';
    },
    destroy() {
      el.destroyCalls += 1;
    },
    remove() {
      el.removeCalls += 1;
    },
  });
  return el;
}

afterEach(() => {
  mockRenditionLayout = undefined;
  mockRenditionFlow = undefined;
  mockRenditionOrientation = undefined;
  mockMetadataTitle = undefined;
  lastCapturedLoader = undefined;
  epubConstructorCalls = 0;
  epubDestroyCalls = 0;
  mockToc = undefined;
  mockSectionsOverride = undefined;
  mockResolveCfiImpl = undefined;
  mockResolveHrefImpl = undefined;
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
    expect(await session.nextPage()).toEqual({
      sectionIndex: 1,
      characterOffset: 0,
      cfi: 'epubcfi(/6/6[ch2])',
      atStart: false,
      atEnd: false,
    });
    expect(paginator.nextCalls).toBe(1);

    expect(await session.previousPage()).toEqual({
      sectionIndex: 0,
      characterOffset: 0,
      cfi: 'epubcfi(/6/4[ch1])',
      atStart: false,
      atEnd: false,
    });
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
    expect(fxl.attributes.get('zoom')).toBe('fit-page');
    expect(fxl.frameTitles).toEqual(['The Lantern Harbor']);
    expect(session.supportsLayoutSwitching).toBe(false);
    expect(session.renditionOrientation).toBe('auto');
    expect(session.getZoom()).toBe('fit-page');
    expect(session.currentLayout()).toBe('paginated');

    const makeFakeDoc = (title: string): Document =>
      ({
        title,
        addEventListener: () => {},
      }) as unknown as Document;

    // Load events update the fixed-layout frame title and fall back to book metadata
    fxl.dispatchEvent(new CustomEvent('load', { detail: { index: 0, doc: makeFakeDoc('  Plate 1  ') } }));
    expect(fxl.frameTitles.at(-1)).toBe('Plate 1');

    fxl.dispatchEvent(new CustomEvent('load', { detail: { index: 1, doc: makeFakeDoc('   ') } }));
    expect(fxl.frameTitles.at(-1)).toBe('The Lantern Harbor');

    // setLayout is a safe no-op for fixed-layout
    session.setLayout('scrolled');
    expect(session.currentLayout()).toBe('paginated');
    expect(fxl.attributes.has('flow')).toBe(false);

    expect(await session.nextPage()).toEqual({
      sectionIndex: 1,
      characterOffset: 0,
      cfi: 'epubcfi(/6/6[ch2])',
      atStart: false,
      atEnd: true,
    });
    expect(fxl.nextCalls).toBe(1);

    expect(await session.previousPage()).toEqual({
      sectionIndex: 0,
      characterOffset: 0,
      cfi: 'epubcfi(/6/4[ch1])',
      atStart: true,
      atEnd: false,
    });
    expect(fxl.prevCalls).toBe(1);

    await session.close();

    // Empty/whitespace titles fall back to 'Book content' on foliate-fxl
    mockMetadataTitle = '   ';
    const untitledSession = await renderer.open(createValidEpubBytes(), { layout: 'scrolled' });
    const untitledFxl = createdElements[1]!;
    expect(untitledFxl.tagName).toBe('foliate-fxl');
    expect(untitledFxl.frameTitles).toEqual(['Untitled Book']);

    // When both section/doc titles and metadata.title are blank, resolveFrameTitle falls back to 'Book content'
    (untitledSession.metadata as { title: string }).title = '   ';
    untitledFxl.dispatchEvent(new CustomEvent('load', { detail: { index: 0, doc: makeFakeDoc('   ') } }));
    expect(untitledFxl.frameTitles.at(-1)).toBe('Book content');

    await untitledSession.close();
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

  it('injects reader content styles via a blob: <link> on chapter load instead of paginator.setStyles and revokes all blob URLs on close', async () => {
    const createdElements: FakeRendererElement[] = [];
    const setStylesSpy = vi.fn();
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        el.setStyles = setStylesSpy;
        createdElements.push(el);
        return el;
      },
    });

    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:reader-test-${createdUrls.length}`;
      createdUrls.push(url);
      return url;
    });
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revokedUrls.push(url);
    });

    try {
      const container = { replaceChildren: vi.fn() } as unknown as HTMLElement;
      const renderer = new FoliateBookRenderer({ container });
      const session = await renderer.open(createValidEpubBytes(), { layout: 'scrolled' });

      expect(setStylesSpy).not.toHaveBeenCalled();
      expect(createdUrls).toEqual(['blob:reader-test-0']);

      const paginator = createdElements[0]!;
      const headChildren: Array<{
        nodeType: number;
        localName: string;
        attrs: Map<string, string>;
        nextSibling: unknown;
        getAttribute(name: string): string | null;
        setAttribute(name: string, value: string): void;
      }> = [];

      const cspMeta = {
        nodeType: 1,
        localName: 'meta',
        attrs: new Map([['http-equiv', 'Content-Security-Policy']]),
        nextSibling: null as unknown,
        getAttribute(name: string) {
          return this.attrs.get(name.toLowerCase()) ?? null;
        },
        setAttribute(name: string, value: string) {
          this.attrs.set(name.toLowerCase(), value);
        },
      };
      const authorLink = {
        nodeType: 1,
        localName: 'link',
        attrs: new Map([['rel', 'stylesheet'], ['href', 'blob:author-css']]),
        nextSibling: null as unknown,
        getAttribute(name: string) {
          return this.attrs.get(name.toLowerCase()) ?? null;
        },
        setAttribute(name: string, value: string) {
          this.attrs.set(name.toLowerCase(), value);
        },
      };
      cspMeta.nextSibling = authorLink;
      headChildren.push(cspMeta, authorLink);

      const fakeDoc = {
        title: 'Chapter 1',
        head: {
          get firstChild() {
            return headChildren[0] ?? null;
          },
          querySelector(sel: string) {
            if (sel === 'link[data-katha-reader-styles]') {
              return headChildren.find((c) => c.attrs.has('data-katha-reader-styles')) ?? null;
            }
            return null;
          },
          insertBefore(node: (typeof headChildren)[number], ref: (typeof headChildren)[number] | null) {
            const idx = ref ? headChildren.indexOf(ref) : -1;
            if (idx === -1) headChildren.push(node);
            else headChildren.splice(idx, 0, node);
            return node;
          },
        },
        createElementNS(_ns: string, tagName: string) {
          const attrs = new Map<string, string>();
          return {
            nodeType: 1,
            localName: tagName,
            attrs,
            nextSibling: null,
            getAttribute(name: string) {
              return attrs.get(name.toLowerCase()) ?? null;
            },
            setAttribute(name: string, value: string) {
              attrs.set(name.toLowerCase(), value);
            },
          };
        },
        addEventListener: () => {},
      } as unknown as Document;

      paginator.dispatchEvent(new CustomEvent('load', { detail: { index: 0, doc: fakeDoc } }));

      // Reader stylesheet link inserted right after CSP meta and before author stylesheet
      expect(headChildren).toHaveLength(3);
      expect(headChildren[0]).toBe(cspMeta);
      expect(headChildren[1]!.localName).toBe('link');
      expect(headChildren[1]!.getAttribute('rel')).toBe('stylesheet');
      expect(headChildren[1]!.getAttribute('href')).toBe('blob:reader-test-0');
      expect(headChildren[1]!.getAttribute('data-katha-reader-styles')).toBe('true');
      expect(headChildren[2]).toBe(authorLink);

      // Closing the session revokes the reader stylesheet blob URL
      await session.close();
      expect(revokedUrls).toEqual(['blob:reader-test-0']);
    } finally {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }
  });

  it('serves validated archive entries directly to EPUB via FoliateLoader and releases references on close', async () => {
    const renderer = new FoliateBookRenderer();
    const session = await renderer.open(createValidEpubBytes());

    expect(epubConstructorCalls).toBe(1);
    expect(lastCapturedLoader).toBeDefined();
    const loader = lastCapturedLoader!;

    const containerXml = await loader.loadText('META-INF/container.xml');
    expect(containerXml).toContain('OEBPS/content.opf');
    expect(await loader.loadText('./OEBPS/content.opf')).toContain('The Lantern Harbor');
    expect(await loader.loadText('OEBPS/missing.xhtml')).toBeNull();

    const chapterBlob = await loader.loadBlob('OEBPS/ch1.xhtml', 'application/xhtml+xml');
    expect(chapterBlob).not.toBeNull();
    expect(chapterBlob!.type).toBe('application/xhtml+xml');
    expect(await chapterBlob!.text()).toContain('http://www.w3.org/1999/xhtml');
    expect(await loader.loadBlob('OEBPS/missing.xhtml')).toBeNull();

    expect(loader.getSize('OEBPS/ch1.xhtml')).toBeGreaterThan(0);
    expect(loader.getSize('OEBPS/missing.xhtml')).toBe(0);

    await session.close();

    // After session.close(), the in-memory archive map reference is released
    expect(await loader.loadText('META-INF/container.xml')).toBeNull();
    expect(await loader.loadBlob('OEBPS/ch1.xhtml')).toBeNull();
    expect(loader.getSize('OEBPS/ch1.xhtml')).toBe(0);
  });

  it('rejects hostile parser-differential EPUBs with UnsafeEpubArchiveError before EPUB initializes', async () => {
    const renderer = new FoliateBookRenderer();
    await expect(renderer.open(createEocdCountMismatchEpub())).rejects.toBeInstanceOf(UnsafeEpubArchiveError);
    await expect(renderer.open(createNumericXmlEntityTraversalEpub())).rejects.toBeInstanceOf(UnsafeEpubArchiveError);
    expect(epubConstructorCalls).toBe(0);
  });

  it('rejects oversized Blob and typed-array sources before reading arrayBuffer or parsing ZIP', async () => {
    const renderer = new FoliateBookRenderer();

    const oversizedBlob = new Blob(['tiny']);
    Object.defineProperty(oversizedBlob, 'size', {
      value: EPUB_ARCHIVE_LIMITS.maxCompressedBytes + 1,
    });
    const arrayBufferSpy = vi.spyOn(oversizedBlob, 'arrayBuffer');

    await expect(renderer.open(oversizedBlob)).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof UnsafeEpubArchiveError && err.violations[0]?.code === 'MAX_COMPRESSED_BYTES_EXCEEDED',
    );
    expect(arrayBufferSpy).not.toHaveBeenCalled();
    expect(epubConstructorCalls).toBe(0);

    const oversizedBytes = new Uint8Array(4);
    Object.defineProperty(oversizedBytes, 'byteLength', {
      value: EPUB_ARCHIVE_LIMITS.maxCompressedBytes + 1,
    });
    await expect(renderer.open(oversizedBytes)).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof UnsafeEpubArchiveError && err.violations[0]?.code === 'MAX_COMPRESSED_BYTES_EXCEEDED',
    );
    expect(epubConstructorCalls).toBe(0);
  });

  it('clamps oversized title, author names, author count, and language in normalizeMetadata', () => {
    const hugeTitle = `  ${'T'.repeat(5_000)}  `;
    const hugeAuthors = [
      '   ',
      ...Array.from({ length: 50 }, (_, i) => `Author ${i} ${'A'.repeat(300)}`),
    ];
    const hugeLanguage = `en-${'x'.repeat(100)}`;

    const normalized = normalizeMetadata({
      title: hugeTitle,
      author: hugeAuthors,
      language: hugeLanguage,
    });

    expect(normalized.title.length).toBe(METADATA_LIMITS.maxTitleLength);
    expect(normalized.authors).toHaveLength(METADATA_LIMITS.maxAuthors);
    for (const author of normalized.authors) {
      expect(author.length).toBe(METADATA_LIMITS.maxAuthorLength);
    }
    expect(normalized.language?.length).toBe(METADATA_LIMITS.maxLanguageLength);

    // Surrogate pair at the clamping boundary is not split into a lone high surrogate
    const emojiTitle = `${'a'.repeat(METADATA_LIMITS.maxTitleLength - 1)}😀tail`;
    const clampedEmoji = normalizeMetadata({ title: emojiTitle });
    expect(clampedEmoji.title.length).toBe(METADATA_LIMITS.maxTitleLength - 1);
    expect(clampedEmoji.title).toBe('a'.repeat(METADATA_LIMITS.maxTitleLength - 1));
  });

  it('restores options.initialPosition.cfi via book.resolveCFI and wraps anchor errors safely', async () => {
    const createdElements: FakeRendererElement[] = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    const sentinelAnchor = { nodeType: 1 } as unknown as Element;
    let resolvedInput: string | null = null;
    mockResolveCfiImpl = (cfi) => {
      resolvedInput = cfi;
      return {
        index: 1,
        anchor: (doc) => {
          if (!doc) throw new Error('broken doc');
          return sentinelAnchor;
        },
      };
    };

    const container = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    const renderer = new FoliateBookRenderer({ container });
    const session = await renderer.open(createValidEpubBytes(), {
      initialPosition: {
        sectionIndex: 0,
        characterOffset: 42,
        cfi: 'epubcfi(/6/6[ch2]!/4/2/2/1:18)',
      },
    });

    expect(resolvedInput).toBe('epubcfi(/6/6[ch2]!/4/2/2/1:18)');
    const paginator = createdElements[0]!;
    expect(paginator.goToTargets).toHaveLength(1);
    expect(paginator.goToTargets[0]!.index).toBe(1);
    expect(typeof paginator.goToTargets[0]!.anchor).toBe('function');

    const anchorFn = paginator.goToTargets[0]!.anchor as (doc: Document) => unknown;
    expect(anchorFn({} as Document)).toBe(sentinelAnchor);
    expect(anchorFn(null as unknown as Document)).toBe(0);

    await session.close();
  });

  it('falls back gracefully to initialIndex when initialPosition.cfi is malformed, out of bounds, or throws', async () => {
    const createdElements: FakeRendererElement[] = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    // Case 1: resolveCFI throws
    mockResolveCfiImpl = () => {
      throw new Error('Invalid CFI syntax');
    };
    const container = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    const renderer = new FoliateBookRenderer({ container });
    const s1 = await renderer.open(createValidEpubBytes(), {
      initialPosition: { sectionIndex: 1, characterOffset: 10, cfi: 'not-a-valid-cfi' },
    });
    expect(createdElements[0]!.goToTargets).toEqual([{ index: 1 }]);
    await s1.close();

    // Case 2: resolveCFI returns out-of-bounds index (-1)
    mockResolveCfiImpl = () => ({ index: -1, anchor: () => null });
    const s2 = await renderer.open(createValidEpubBytes(), {
      initialPosition: { sectionIndex: 1, characterOffset: 5, cfi: 'epubcfi(/6/999!/4/2)' },
    });
    expect(createdElements[1]!.goToTargets).toEqual([{ index: 1 }]);
    await s2.close();
  });

  it('normalizes nested TOC trees preserving subitems, fragments, and non-link headings', async () => {
    mockToc = [
      {
        label: '  Part I:\n   The Harbor  ',
        href: null,
        subitems: [
          {
            label: 'Chapter 1',
            href: 'ch1',
            subitems: [
              { label: '  1.1 Fog  ', href: 'ch1#fog', subitems: null },
              { label: '   ', href: null, subitems: [] },
            ],
          },
        ],
      },
      {
        label: 'Chapter 2',
        href: 'ch2#start',
        subitems: [],
      },
    ];

    const renderer = new FoliateBookRenderer();
    const session = await renderer.open(createValidEpubBytes());

    expect(session.toc).toEqual([
      {
        label: 'Part I: The Harbor',
        href: null,
        subitems: [
          {
            label: 'Chapter 1',
            href: 'ch1',
            subitems: [{ label: '1.1 Fog', href: 'ch1#fog', subitems: [] }],
          },
        ],
      },
      {
        label: 'Chapter 2',
        href: 'ch2#start',
        subitems: [],
      },
    ]);
    // Section titles are still populated from the normalized TOC tree
    expect(session.sections[0]?.title).toBe('Chapter 1');
    expect(session.sections[1]?.title).toBe('Chapter 2');

    await session.close();
  });

  it('falls back to linear spine sections with readable labels when the EPUB has no TOC', async () => {
    mockToc = [];
    mockSectionsOverride = [
      {
        id: 'OEBPS/cover.xhtml',
        cfi: 'epubcfi(/6/2)',
        linear: 'no',
        createDocument: async () => ({ body: { textContent: 'Cover' } }),
      },
      {
        id: 'OEBPS/ch1.xhtml',
        cfi: 'epubcfi(/6/4)',
        linear: 'yes',
        createDocument: async () => ({ body: { textContent: 'Ch 1' } }),
      },
      {
        id: 'OEBPS/ch2.xhtml',
        cfi: 'epubcfi(/6/6)',
        linear: 'yes',
        createDocument: async () => ({ body: { textContent: 'Ch 2' } }),
      },
    ];

    const renderer = new FoliateBookRenderer();
    const session = await renderer.open(createValidEpubBytes());

    expect(session.toc).toEqual([
      { label: 'Section 1', href: 'OEBPS/ch1.xhtml', subitems: [] },
      { label: 'Section 2', href: 'OEBPS/ch2.xhtml', subitems: [] },
    ]);

    await session.close();
  });

  it('navigates via goToHref with #fragment anchors, wraps anchor errors safely, and rejects external or missing hrefs', async () => {
    const createdElements: FakeRendererElement[] = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    const sentinelHeading = { id: 'bell-tower' } as unknown as Element;
    mockResolveHrefImpl = (href) => {
      if (href === 'ch2#bell-tower') {
        return {
          index: 1,
          anchor: (doc) => {
            if (!doc) throw new Error('broken doc');
            return sentinelHeading;
          },
        };
      }
      return null;
    };

    const container = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    const renderer = new FoliateBookRenderer({ container });
    const session = await renderer.open(createValidEpubBytes());
    const paginator = createdElements[0]!;

    const pos = await session.goToHref('ch2#bell-tower');
    expect(pos).toEqual({
      sectionIndex: 1,
      characterOffset: 0,
      cfi: 'epubcfi(/6/6[ch2])',
    });

    const lastTarget = paginator.goToTargets.at(-1)!;
    expect(lastTarget.index).toBe(1);
    expect(typeof lastTarget.anchor).toBe('function');
    const anchorFn = lastTarget.anchor as (doc: Document) => unknown;
    expect(anchorFn({} as Document)).toBe(sentinelHeading);
    expect(anchorFn(null as unknown as Document)).toBe(0);

    // Rejects external URLs, blank hrefs, and missing targets
    expect(await session.goToHref('https://example.com/ch1')).toBeNull();
    expect(await session.goToHref('   ')).toBeNull();
    expect(await session.goToHref('nonexistent.xhtml')).toBeNull();

    // Throws when session is closed
    await session.close();
    await expect(session.goToHref('ch1')).rejects.toThrow('BookSession is closed');
  });

  it('navigates via goToCfi with safe anchor wrapping, section fallback, and rejects invalid CFIs without fallback', async () => {
    const createdElements: FakeRendererElement[] = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    const sentinelRange = { collapsed: true } as unknown as Range;
    mockResolveCfiImpl = (cfi) => {
      if (cfi === 'epubcfi(/6/6[ch2]!/4/2/1:0)') {
        return {
          index: 1,
          anchor: (doc) => {
            if (!doc) throw new Error('broken doc');
            return sentinelRange;
          },
        };
      }
      throw new Error('Malformed CFI');
    };

    const container = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    const renderer = new FoliateBookRenderer({ container });
    const session = await renderer.open(createValidEpubBytes());
    const paginator = createdElements[0]!;

    const pos = await session.goToCfi('  epubcfi(/6/6[ch2]!/4/2/1:0)  ');
    expect(pos?.sectionIndex).toBe(1);
    const lastTarget = paginator.goToTargets.at(-1)!;
    expect(lastTarget.index).toBe(1);
    expect(typeof lastTarget.anchor).toBe('function');
    const anchorFn = lastTarget.anchor as (doc: Document) => unknown;
    expect(anchorFn({} as Document)).toBe(sentinelRange);
    expect(anchorFn(null as unknown as Document)).toBe(0);

    // Malformed CFI falls back to fallbackSectionIndex when valid
    const fallbackPos = await session.goToCfi('epubcfi(/invalid)', 0);
    expect(fallbackPos?.sectionIndex).toBe(0);

    // Malformed or blank CFI without valid fallback returns null
    expect(await session.goToCfi('epubcfi(/invalid)')).toBeNull();
    expect(await session.goToCfi('   ')).toBeNull();

    // readSnippetAt extracts plain text from the section
    const snippet = await session.readSnippetAt?.({ sectionIndex: 0, characterOffset: 0 });
    expect(typeof snippet).toBe('string');

    await session.close();
    await expect(session.goToCfi('epubcfi(/6/6[ch2]!/4/2/1:0)')).rejects.toThrow('BookSession is closed');
  });

  it('delegates BookSession scroll controls and routes keyboard scroll keys on container and chapter documents', async () => {
    const createdElements: FakeRendererElement[] = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    const containerTarget = new EventTarget();
    const container = Object.assign(containerTarget, {
      replaceChildren: vi.fn(),
    }) as unknown as HTMLElement;

    const renderer = new FoliateBookRenderer({ container });
    const session = await renderer.open(createValidEpubBytes(), { layout: 'scrolled' });
    const paginator = createdElements[0]!;

    // Direct BookSession scroll methods
    expect(session.scrollBy(60)).toBe(true);
    expect(session.scrollBy(0)).toBe(false);
    expect(session.scrollPage('forward', { instant: true })).toBe(true);
    expect(session.scrollPage('backward')).toBe(true);
    expect(session.scrollToEdge('start')).toBe(true);
    expect(session.scrollToEdge('end', { instant: true })).toBe(true);

    expect(paginator.scrollContentCalls).toEqual([
      { delta: 60 },
      { page: 1, instant: true },
      { page: -1 },
      { edge: 'start' },
      { edge: 'end', instant: true },
    ]);

    paginator.scrollContentCalls.length = 0;

    // Helper to dispatch synthetic KeyboardEvent-like events
    const dispatchKey = (
      target: EventTarget,
      init: {
        key: string;
        shiftKey?: boolean;
        ctrlKey?: boolean;
        altKey?: boolean;
        metaKey?: boolean;
        eventTarget?: unknown;
      },
    ): { defaultPrevented: boolean } => {
      let defaultPrevented = false;
      const evt = new Event('keydown', { cancelable: true }) as KeyboardEvent & {
        key: string;
        shiftKey: boolean;
        ctrlKey: boolean;
        altKey: boolean;
        metaKey: boolean;
      };
      Object.defineProperties(evt, {
        key: { value: init.key },
        shiftKey: { value: init.shiftKey ?? false },
        ctrlKey: { value: init.ctrlKey ?? false },
        altKey: { value: init.altKey ?? false },
        metaKey: { value: init.metaKey ?? false },
        ...(init.eventTarget !== undefined ? { target: { value: init.eventTarget } } : {}),
        preventDefault: {
          value: () => {
            defaultPrevented = true;
          },
        },
      });
      target.dispatchEvent(evt);
      return { defaultPrevented };
    };

    // Container keydown routing
    expect(dispatchKey(containerTarget, { key: 'PageDown' }).defaultPrevented).toBe(true);
    expect(dispatchKey(containerTarget, { key: 'PageUp' }).defaultPrevented).toBe(true);
    expect(dispatchKey(containerTarget, { key: 'ArrowDown' }).defaultPrevented).toBe(true);
    expect(dispatchKey(containerTarget, { key: 'ArrowUp' }).defaultPrevented).toBe(true);
    expect(dispatchKey(containerTarget, { key: ' ' }).defaultPrevented).toBe(true);
    expect(dispatchKey(containerTarget, { key: ' ', shiftKey: true }).defaultPrevented).toBe(true);
    expect(dispatchKey(containerTarget, { key: 'Home' }).defaultPrevented).toBe(true);
    expect(dispatchKey(containerTarget, { key: 'End' }).defaultPrevented).toBe(true);

    // Modified shortcuts and Enter are ignored
    expect(dispatchKey(containerTarget, { key: 'PageDown', ctrlKey: true }).defaultPrevented).toBe(false);
    expect(dispatchKey(containerTarget, { key: 'ArrowDown', altKey: true }).defaultPrevented).toBe(false);
    expect(dispatchKey(containerTarget, { key: 'Home', metaKey: true }).defaultPrevented).toBe(false);
    expect(dispatchKey(containerTarget, { key: 'ArrowDown', shiftKey: true }).defaultPrevented).toBe(false);
    expect(dispatchKey(containerTarget, { key: 'Enter' }).defaultPrevented).toBe(false);

    expect(paginator.scrollContentCalls).toEqual([
      { page: 1 },
      { page: -1 },
      { delta: 60 },
      { delta: -60 },
      { page: 1 },
      { page: -1 },
      { edge: 'start' },
      { edge: 'end' },
    ]);

    // Chapter document keydown routing: scrolls on links, ignores inputs/buttons, leaves Enter alone
    paginator.scrollContentCalls.length = 0;
    const fakeDocTarget = new EventTarget();
    const fakeDoc = Object.assign(fakeDocTarget, { title: 'Chapter 1' }) as unknown as Document;
    paginator.dispatchEvent(new CustomEvent('load', { detail: { index: 0, doc: fakeDoc } }));

    const fakeLink = { nodeType: 1, tagName: 'A', closest: () => null };
    const fakeInput = { nodeType: 1, tagName: 'INPUT', closest: () => null };
    const fakeButton = { nodeType: 1, tagName: 'BUTTON', closest: () => null };

    expect(dispatchKey(fakeDocTarget, { key: ' ', eventTarget: fakeLink }).defaultPrevented).toBe(true);
    expect(dispatchKey(fakeDocTarget, { key: 'Enter', eventTarget: fakeLink }).defaultPrevented).toBe(false);
    expect(dispatchKey(fakeDocTarget, { key: ' ', eventTarget: fakeInput }).defaultPrevented).toBe(false);
    expect(dispatchKey(fakeDocTarget, { key: ' ', eventTarget: fakeButton }).defaultPrevented).toBe(false);
    expect(paginator.scrollContentCalls).toEqual([{ page: 1 }]);

    // Paginated layout disables scroll helpers
    session.setLayout('paginated');
    expect(session.scrollBy(60)).toBe(false);
    expect(session.scrollPage('forward')).toBe(false);
    expect(session.scrollToEdge('end')).toBe(false);
    expect(dispatchKey(containerTarget, { key: 'PageDown' }).defaultPrevented).toBe(false);

    // Cleanup on close removes container listener and throws on closed session
    await session.close();
    expect(() => session.scrollBy(60)).toThrow('BookSession is closed');
    expect(() => session.scrollPage('forward')).toThrow('BookSession is closed');
    expect(() => session.scrollToEdge('start')).toThrow('BookSession is closed');
  });

  it('defines dark, high-contrast, forced-colors link rules and reduced-motion rules in READER_CONTENT_STYLES', () => {
    expect(READER_CONTENT_STYLES).toContain('@media (prefers-color-scheme: dark)');
    expect(READER_CONTENT_STYLES).toContain('#9cc2ff');
    expect(READER_CONTENT_STYLES).toContain('#d0b3ff');
    expect(READER_CONTENT_STYLES).toContain('@media (prefers-contrast: more) and (prefers-color-scheme: dark)');
    expect(READER_CONTENT_STYLES).toContain('color: LinkText;');
    expect(READER_CONTENT_STYLES).toContain('color: VisitedText;');
    expect(READER_CONTENT_STYLES).toContain('@media (prefers-reduced-motion: reduce)');
    expect(READER_CONTENT_STYLES).toContain('animation-duration: 0.01ms !important;');
    expect(READER_CONTENT_STYLES).toContain('scroll-behavior: auto !important;');
  });

  it('defines zero-specificity paper defaults without layout overrides in FIXED_LAYOUT_CONTENT_STYLES and injects them into fixed-layout documents', async () => {
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain(':where(html)');
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain('color-scheme: light;');
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain('background-color: #ffffff;');
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain('color: #2c2824;');
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain(':focus-visible');
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain('outline: 2px solid currentColor;');
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain('@media (forced-colors: active)');
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain('color-scheme: light dark;');
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain('Canvas');
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain('CanvasText');
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain('color: LinkText;');
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain('color: VisitedText;');
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain('outline: 2px solid Highlight;');
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain('@media (prefers-reduced-motion: reduce)');
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain('animation-duration: 0.01ms !important;');
    expect(FIXED_LAYOUT_CONTENT_STYLES).toContain('scroll-behavior: auto !important;');

    // Must not alter fixed-layout typography, spacing, or media sizing
    expect(FIXED_LAYOUT_CONTENT_STYLES).not.toContain('font-family');
    expect(FIXED_LAYOUT_CONTENT_STYLES).not.toContain('line-height');
    expect(FIXED_LAYOUT_CONTENT_STYLES).not.toContain('margin:');
    expect(FIXED_LAYOUT_CONTENT_STYLES).not.toContain('padding:');
    expect(FIXED_LAYOUT_CONTENT_STYLES).not.toContain('max-width:');
    expect(FIXED_LAYOUT_CONTENT_STYLES).not.toContain('height:');

    mockRenditionLayout = 'pre-paginated';
    const createdElements: FakeRendererElement[] = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    const createdBlobs: Blob[] = [];
    const revokedUrls: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      if (obj instanceof Blob) {
        createdBlobs.push(obj);
      }
      return `blob:fxl-style-${createdBlobs.length - 1}`;
    });
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revokedUrls.push(url);
    });

    try {
      const container = { replaceChildren: vi.fn() } as unknown as HTMLElement;
      const renderer = new FoliateBookRenderer({ container });
      const session = await renderer.open(createValidEpubBytes(), { layout: 'scrolled' });
      const fxl = createdElements[0]!;
      expect(fxl.tagName).toBe('foliate-fxl');

      expect(createdBlobs).toHaveLength(1);
      expect(createdBlobs[0]!.type).toBe('text/css');
      expect(await createdBlobs[0]!.text()).toBe(FIXED_LAYOUT_CONTENT_STYLES);

      type FakeNode = {
        nodeType: number;
        localName: string;
        attrs: Map<string, string>;
        nextSibling: FakeNode | null;
        getAttribute(name: string): string | null;
        setAttribute(name: string, value: string): void;
      };
      const headChildren: FakeNode[] = [];
      const cspMeta: FakeNode = {
        nodeType: 1,
        localName: 'meta',
        attrs: new Map([['http-equiv', 'Content-Security-Policy']]),
        nextSibling: null,
        getAttribute(name: string) {
          return this.attrs.get(name.toLowerCase()) ?? null;
        },
        setAttribute(name: string, value: string) {
          this.attrs.set(name.toLowerCase(), value);
        },
      };
      const authorLink: FakeNode = {
        nodeType: 1,
        localName: 'link',
        attrs: new Map([
          ['rel', 'stylesheet'],
          ['href', 'blob:author-fxl-css'],
        ]),
        nextSibling: null,
        getAttribute(name: string) {
          return this.attrs.get(name.toLowerCase()) ?? null;
        },
        setAttribute(name: string, value: string) {
          this.attrs.set(name.toLowerCase(), value);
        },
      };
      cspMeta.nextSibling = authorLink;
      headChildren.push(cspMeta, authorLink);

      const fakeDoc = {
        title: 'Plate 1',
        head: {
          get firstChild() {
            return headChildren[0] ?? null;
          },
          querySelector(sel: string) {
            if (sel === 'link[data-katha-reader-styles]') {
              return headChildren.find((c) => c.attrs.has('data-katha-reader-styles')) ?? null;
            }
            return null;
          },
          insertBefore(node: FakeNode, ref: FakeNode | null) {
            const idx = ref ? headChildren.indexOf(ref) : -1;
            if (idx === -1) headChildren.push(node);
            else headChildren.splice(idx, 0, node);
            return node;
          },
        },
        createElementNS(_ns: string, tagName: string): FakeNode {
          const attrs = new Map<string, string>();
          return {
            nodeType: 1,
            localName: tagName,
            attrs,
            nextSibling: null,
            getAttribute(name: string) {
              return attrs.get(name.toLowerCase()) ?? null;
            },
            setAttribute(name: string, value: string) {
              attrs.set(name.toLowerCase(), value);
            },
          };
        },
        addEventListener: () => {},
      } as unknown as Document;

      fxl.dispatchEvent(new CustomEvent('load', { detail: { index: 0, doc: fakeDoc } }));

      expect(headChildren).toHaveLength(3);
      expect(headChildren[0]).toBe(cspMeta);
      expect(headChildren[1]!.localName).toBe('link');
      expect(headChildren[1]!.getAttribute('rel')).toBe('stylesheet');
      expect(headChildren[1]!.getAttribute('href')).toBe('blob:fxl-style-0');
      expect(headChildren[1]!.getAttribute('data-katha-reader-styles')).toBe('true');
      expect(headChildren[2]).toBe(authorLink);

      await session.close();
      expect(revokedUrls).toEqual(['blob:fxl-style-0']);
    } finally {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }
  });

  it('intercepts cross-realm element and text-node clicks on chapter links, blocking external links and routing internal links', async () => {
    const createdElements: FakeRendererElement[] = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    const navTarget = { index: 1, anchor: () => null };
    mockResolveHrefImpl = (href) => (href === 'chapter2.xhtml' ? navTarget : null);

    const container = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    const renderer = new FoliateBookRenderer({ container });
    const session = await renderer.open(createValidEpubBytes(), { layout: 'scrolled' });
    const paginator = createdElements[0]!;
    paginator.goToTargets.length = 0;

    // Simulate a separate iframe realm with its own Element constructor
    class IframeElement {
      readonly nodeType = 1;
      private readonly anchor: { getAttribute: (name: string) => string | null } | null;
      constructor(href: string | null) {
        this.anchor = href === null ? null : { getAttribute: (name: string) => (name === 'href' ? href : null) };
      }
      closest(selector: string) {
        return selector.split(',').some((part) => part.trim() === 'a[href]') ? this.anchor : null;
      }
    }

    const fakeDocTarget = new EventTarget();
    const fakeDoc = Object.assign(fakeDocTarget, {
      title: 'Chapter 1',
      defaultView: { Element: IframeElement },
    }) as unknown as Document;
    paginator.dispatchEvent(new CustomEvent('load', { detail: { index: 0, doc: fakeDoc } }));

    const dispatchClick = (target: unknown): boolean => {
      let prevented = false;
      const evt = new Event('click', { cancelable: true });
      Object.defineProperties(evt, {
        target: { value: target },
        preventDefault: {
          value: () => {
            prevented = true;
          },
        },
      });
      fakeDocTarget.dispatchEvent(evt);
      return prevented;
    };

    // 1. Cross-realm external link click: prevented and NOT routed to goTo
    const externalSpan = new IframeElement('https://evil.example/phish');
    expect(dispatchClick(externalSpan)).toBe(true);
    expect(paginator.goToTargets).toEqual([]);

    // 2. Text node inside an internal link: falls back to parentElement, prevented, and routed to goTo
    const internalSpan = new IframeElement('chapter2.xhtml');
    const textNode = { nodeType: 3, parentElement: internalSpan };
    expect(dispatchClick(textNode)).toBe(true);
    expect(paginator.goToTargets).toEqual([navTarget]);

    // 3. Non-link text click: not prevented and does not navigate
    const plainParagraph = new IframeElement(null);
    const plainText = { nodeType: 3, parentElement: plainParagraph };
    expect(dispatchClick(plainText)).toBe(false);
    expect(paginator.goToTargets).toEqual([navTarget]);

    await session.close();
  });

  it('destroys rendererEl, revokes style blob URL, destroys book, and releases ZIP loader when goTo fails during open', async () => {
    const createdElements: FakeRendererElement[] = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        el.goTo = async () => {
          throw new Error('Failed to load initial chapter');
        };
        createdElements.push(el);
        return el;
      },
    });

    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:partial-fail-${createdUrls.length}`;
      createdUrls.push(url);
      return url;
    });
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revokedUrls.push(url);
    });

    try {
      const addListenerSpy = vi.fn();
      const removeListenerSpy = vi.fn();
      const container = {
        replaceChildren: vi.fn(),
        addEventListener: addListenerSpy,
        removeEventListener: removeListenerSpy,
      } as unknown as HTMLElement;

      const renderer = new FoliateBookRenderer({ container });
      await expect(renderer.open(createValidEpubBytes(), { layout: 'scrolled' })).rejects.toThrow(
        'Failed to load initial chapter',
      );

      const paginator = createdElements[0]!;
      expect(paginator.destroyCalls).toBe(1);
      expect(paginator.removeCalls).toBe(1);
      expect(epubDestroyCalls).toBe(1);
      expect(revokedUrls).toEqual(['blob:partial-fail-0']);
      expect(removeListenerSpy).toHaveBeenCalledTimes(1);
      expect(await lastCapturedLoader!.loadText('META-INF/container.xml')).toBeNull();
    } finally {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }
  });

  it('propagates atStart, atEnd, and clamped sectionFraction on relocate and refreshes boundaries on setLayout', async () => {
    const createdElements: FakeRendererElement[] = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    const reportedPositions: Array<Record<string, unknown>> = [];
    const container = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    const renderer = new FoliateBookRenderer({
      container,
      onPositionChange: (pos) => {
        reportedPositions.push({ ...pos });
      },
    });
    const session = await renderer.open(createValidEpubBytes(), { layout: 'scrolled' });
    const paginator = createdElements[0]!;

    // Switch to paginated mode refreshes atStart / atEnd immediately on currentPosition()
    paginator.atStart = true;
    paginator.atEnd = false;
    session.setLayout('paginated');
    expect(session.currentPosition()).toMatchObject({
      sectionIndex: 0,
      atStart: true,
      atEnd: false,
    });

    // Normal intra-section relocate propagates atStart, atEnd, and sectionFraction
    paginator.atStart = false;
    paginator.atEnd = false;
    paginator.dispatchEvent(new CustomEvent('relocate', { detail: { index: 0, fraction: 0.25 } }));
    expect(session.currentPosition()).toMatchObject({
      sectionIndex: 0,
      atStart: false,
      atEnd: false,
      sectionFraction: 0.25,
    });
    expect(reportedPositions.at(-1)).toMatchObject({
      sectionIndex: 0,
      atStart: false,
      atEnd: false,
      sectionFraction: 0.25,
    });

    // Out-of-range fractions are clamped to [0, 1]
    paginator.atEnd = true;
    paginator.dispatchEvent(new CustomEvent('relocate', { detail: { index: 1, fraction: 1.4 } }));
    expect(session.currentPosition()).toMatchObject({
      sectionIndex: 1,
      atStart: false,
      atEnd: true,
      sectionFraction: 1,
    });

    paginator.atStart = true;
    paginator.atEnd = false;
    paginator.dispatchEvent(new CustomEvent('relocate', { detail: { index: 0, fraction: -0.2 } }));
    expect(session.currentPosition()).toMatchObject({
      sectionIndex: 0,
      atStart: true,
      atEnd: false,
      sectionFraction: 0,
    });

    // Non-finite fractions (NaN / Infinity when pages <= 2) are ignored
    paginator.dispatchEvent(new CustomEvent('relocate', { detail: { index: 0, fraction: Number.NaN } }));
    expect(session.currentPosition().sectionFraction).toBeUndefined();

    paginator.dispatchEvent(
      new CustomEvent('relocate', { detail: { index: 0, fraction: Number.POSITIVE_INFINITY } }),
    );
    expect(session.currentPosition().sectionFraction).toBeUndefined();

    await session.close();
  });

  it('forwards unhandled chapter doc keydown events to onContentKeydown for reflowable renderers and skips events prevented by scroll handling', async () => {
    const createdElements: FakeRendererElement[] = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    const forwardedKeys: string[] = [];
    const onContentKeydown = vi.fn((event: KeyboardEvent) => {
      forwardedKeys.push(event.key);
    });

    const containerTarget = new EventTarget();
    const container = Object.assign(containerTarget, {
      replaceChildren: vi.fn(),
    }) as unknown as HTMLElement;

    const renderer = new FoliateBookRenderer({ container, onContentKeydown });
    const session = await renderer.open(createValidEpubBytes(), { layout: 'scrolled' });
    const paginator = createdElements[0]!;

    const fakeDocTarget = new EventTarget();
    const fakeDoc = Object.assign(fakeDocTarget, { title: 'Chapter 1' }) as unknown as Document;
    paginator.dispatchEvent(new CustomEvent('load', { detail: { index: 0, doc: fakeDoc } }));

    const dispatchKey = (key: string): KeyboardEvent => {
      let prevented = false;
      const evt = new Event('keydown', { cancelable: true }) as KeyboardEvent;
      Object.defineProperties(evt, {
        key: { value: key },
        shiftKey: { value: false },
        ctrlKey: { value: false },
        altKey: { value: false },
        metaKey: { value: false },
        defaultPrevented: { get: () => prevented },
        preventDefault: {
          value: () => {
            prevented = true;
          },
        },
      });
      fakeDocTarget.dispatchEvent(evt);
      return evt;
    };

    // In scrolled mode, PageDown is handled by scroll.handleScrollKeydown (calls preventDefault)
    // so onContentKeydown must NOT be invoked, while Escape is unhandled and IS forwarded.
    const pageDownEvt = dispatchKey('PageDown');
    expect(pageDownEvt.defaultPrevented).toBe(true);
    expect(paginator.scrollContentCalls).toEqual([{ page: 1 }]);
    expect(forwardedKeys).toEqual([]);

    dispatchKey('Escape');
    expect(forwardedKeys).toEqual(['Escape']);

    // In paginated mode, scroll.handleScrollKeydown exits early so ArrowRight/PageDown/PageUp/ArrowLeft/Escape all forward
    session.setLayout('paginated');
    paginator.scrollContentCalls.length = 0;
    forwardedKeys.length = 0;

    dispatchKey('ArrowRight');
    dispatchKey('ArrowLeft');
    dispatchKey('PageDown');
    dispatchKey('PageUp');
    dispatchKey('Escape');

    expect(paginator.scrollContentCalls).toEqual([]);
    expect(forwardedKeys).toEqual(['ArrowRight', 'ArrowLeft', 'PageDown', 'PageUp', 'Escape']);

    // After close, stale chapter doc keydown events are not forwarded
    await session.close();
    forwardedKeys.length = 0;
    dispatchKey('ArrowRight');
    expect(forwardedKeys).toEqual([]);
  });

  it('forwards chapter doc keydown events to onContentKeydown for fixed-layout (foliate-fxl) renderers', async () => {
    mockRenditionLayout = 'pre-paginated';
    const createdElements: FakeRendererElement[] = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    const forwardedKeys: string[] = [];
    const onContentKeydown = vi.fn((event: KeyboardEvent) => {
      forwardedKeys.push(event.key);
    });

    const container = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    const renderer = new FoliateBookRenderer({ container, onContentKeydown });
    const session = await renderer.open(createValidEpubBytes(), { layout: 'scrolled' });
    const fxl = createdElements[0]!;
    expect(fxl.tagName).toBe('foliate-fxl');

    const fakeDocTarget = new EventTarget();
    const fakeDoc = Object.assign(fakeDocTarget, { title: 'Plate 1' }) as unknown as Document;
    fxl.dispatchEvent(new CustomEvent('load', { detail: { index: 0, doc: fakeDoc } }));

    for (const key of ['ArrowRight', 'ArrowLeft', 'Escape']) {
      const evt = new Event('keydown', { cancelable: true }) as KeyboardEvent;
      Object.defineProperties(evt, {
        key: { value: key },
        shiftKey: { value: false },
        ctrlKey: { value: false },
        altKey: { value: false },
        metaKey: { value: false },
        defaultPrevented: { value: false },
        preventDefault: { value: () => {} },
      });
      fakeDocTarget.dispatchEvent(evt);
    }

    expect(forwardedKeys).toEqual(['ArrowRight', 'ArrowLeft', 'Escape']);
    await session.close();
  });

  it('intercepts click and auxclick on a[href], SVG a[*|href], and area[href], blocking unsafe schemes and auxclick navigation', async () => {
    const createdElements: FakeRendererElement[] = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    mockResolveHrefImpl = (href: string) => ({ index: 1, anchor: () => href.length });

    const container = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    const renderer = new FoliateBookRenderer({ container });
    const session = await renderer.open(createValidEpubBytes(), { layout: 'paginated' });
    const paginator = createdElements[0]!;
    paginator.goToTargets.length = 0;

    const fakeDocTarget = new EventTarget();
    const fakeDoc = Object.assign(fakeDocTarget, { title: 'Chapter 1' }) as unknown as Document;
    paginator.dispatchEvent(new CustomEvent('load', { detail: { index: 0, doc: fakeDoc } }));

    const makeLinkTarget = (opts: {
      href?: string | null;
      xlinkHref?: string | null;
      selectorMatches?: boolean;
    }): Element => {
      const linkEl = {
        nodeType: 1,
        getAttribute(name: string) {
          if (name === 'href') return opts.href ?? null;
          if (name === 'xlink:href') return opts.xlinkHref ?? null;
          return null;
        },
        getAttributeNS(ns: string, localName: string) {
          if (ns === 'http://www.w3.org/1999/xlink' && localName === 'href') {
            return opts.xlinkHref ?? null;
          }
          return null;
        },
        closest(selector: string) {
          if (opts.selectorMatches === false) return null;
          expect(selector).toBe('a[href], a[*|href], area[href]');
          return linkEl;
        },
      };
      return linkEl as unknown as Element;
    };

    const dispatchLinkEvent = (type: 'click' | 'auxclick', target: Element): { defaultPrevented: boolean } => {
      let prevented = false;
      const evt = new Event(type, { cancelable: true });
      Object.defineProperties(evt, {
        target: { value: target },
        defaultPrevented: { get: () => prevented },
        preventDefault: {
          value: () => {
            prevented = true;
          },
        },
      });
      fakeDocTarget.dispatchEvent(evt);
      return { defaultPrevented: prevented };
    };

    // Unsafe schemes on a[href], SVG a[*|href], and area[href] are prevented and never navigate
    for (const target of [
      makeLinkTarget({ href: 'mailto:reader@evil.example' }),
      makeLinkTarget({ xlinkHref: 'ms-msdt:/id%20PCWDiagnostic' }),
      makeLinkTarget({ href: 'ftp://evil.example/file.zip' }),
      makeLinkTarget({ href: 'custom-app://launch' }),
      makeLinkTarget({ href: '//evil.example/proto-relative' }),
    ]) {
      const clickRes = dispatchLinkEvent('click', target);
      expect(clickRes.defaultPrevented).toBe(true);
      const auxRes = dispatchLinkEvent('auxclick', target);
      expect(auxRes.defaultPrevented).toBe(true);
    }
    expect(paginator.goToTargets).toEqual([]);

    // auxclick on a valid internal link prevents default and skips navigation
    const validInternalTarget = makeLinkTarget({ href: 'chapter2.xhtml#sec1' });
    const auxInternal = dispatchLinkEvent('auxclick', validInternalTarget);
    expect(auxInternal.defaultPrevented).toBe(true);
    expect(paginator.goToTargets).toEqual([]);

    // Primary click on a valid internal link navigates via rendererEl.goTo
    const clickInternal = dispatchLinkEvent('click', validInternalTarget);
    expect(clickInternal.defaultPrevented).toBe(true);
    expect(paginator.goToTargets).toHaveLength(1);
    expect(paginator.goToTargets[0]?.index).toBe(1);

    // Primary click on an internal SVG xlink:href link also navigates safely
    const validSvgTarget = makeLinkTarget({ xlinkHref: 'chapter2.xhtml#diagram' });
    const clickSvg = dispatchLinkEvent('click', validSvgTarget);
    expect(clickSvg.defaultPrevented).toBe(true);
    expect(paginator.goToTargets).toHaveLength(2);

    await session.close();
  });

  it('applies initial typography, updates loaded chapter stylesheet href and paginator margins live, and revokes replaced blob URLs', async () => {
    const createdElements: FakeRendererElement[] = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:typo-test-${createdUrls.length}`;
      createdUrls.push(url);
      return url;
    });
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revokedUrls.push(url);
    });

    try {
      const container = { replaceChildren: vi.fn() } as unknown as HTMLElement;
      const renderer = new FoliateBookRenderer({ container });
      const session = await renderer.open(createValidEpubBytes(), {
        layout: 'paginated',
        typography: { fontFamily: 'serif', fontSize: 120, lineHeight: 'relaxed', margins: 'wide' },
      });

      const paginator = createdElements[0]! as FakeRendererElement & {
        getContents?: () => Array<{ index: number; doc: Document }>;
      };

      expect(session.supportsTypography).toBe(true);
      expect(session.currentTypography()).toEqual({
        fontFamily: 'serif',
        fontSize: 120,
        lineHeight: 'relaxed',
        margins: 'wide',
      });
      expect(paginator.attributes.get('margin')).toBe('72px');
      expect(paginator.attributes.get('max-inline-size')).toBe('560px');
      expect(createdUrls).toEqual(['blob:typo-test-0']);

      const linkAttrs = new Map<string, string>([
        ['rel', 'stylesheet'],
        ['href', 'blob:typo-test-0'],
        ['data-katha-reader-styles', 'true'],
      ]);
      const fakeLink = {
        getAttribute: (name: string) => linkAttrs.get(name.toLowerCase()) ?? null,
        setAttribute: (name: string, value: string) => {
          linkAttrs.set(name.toLowerCase(), value);
        },
      };
      const fakeDoc = {
        head: {
          querySelector: (sel: string) => (sel === 'link[data-katha-reader-styles]' ? fakeLink : null),
        },
      } as unknown as Document;

      paginator.getContents = () => [{ index: 0, doc: fakeDoc }];

      const openCallsBefore = paginator.openCalls;
      const goToCallsBefore = paginator.goToCalls;

      // Live update changes font family and margins without reloading book
      session.setTypography({ fontFamily: 'sans-serif', margins: 'narrow' });
      expect(session.currentTypography()).toEqual({
        fontFamily: 'sans-serif',
        fontSize: 120,
        lineHeight: 'relaxed',
        margins: 'narrow',
      });
      expect(paginator.attributes.get('margin')).toBe('24px');
      expect(paginator.attributes.get('max-inline-size')).toBe('840px');
      expect(linkAttrs.get('href')).toBe('blob:typo-test-1');
      expect(createdUrls).toEqual(['blob:typo-test-0', 'blob:typo-test-1']);
      expect(revokedUrls).toEqual(['blob:typo-test-0']);
      expect(paginator.openCalls).toBe(openCallsBefore);
      expect(paginator.goToCalls).toBe(goToCallsBefore);

      // No-op update with identical values does not create another blob URL
      session.setTypography({ fontFamily: 'sans-serif', margins: 'narrow' });
      expect(createdUrls).toEqual(['blob:typo-test-0', 'blob:typo-test-1']);

      await session.close();
      expect(revokedUrls).toEqual(['blob:typo-test-0', 'blob:typo-test-1']);
      expect(() => session.currentTypography()).toThrow('BookSession is closed');
      expect(() => session.setTypography({ fontSize: 130 })).toThrow('BookSession is closed');
    } finally {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }
  });

  it('disables typography updates on fixed-layout books (supportsTypography=false)', async () => {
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
    const session = await renderer.open(createValidEpubBytes());

    const fxl = createdElements[0]!;
    expect(session.supportsTypography).toBe(false);
    expect(fxl.attributes.has('margin')).toBe(false);
    expect(fxl.attributes.has('max-inline-size')).toBe(false);

    const before = session.currentTypography();
    session.setTypography({ fontFamily: 'monospace', fontSize: 180, margins: 'wide' });
    expect(session.currentTypography()).toEqual(before);
    expect(fxl.attributes.has('margin')).toBe(false);

    await session.close();
  });

  it('exposes ordered section sentences starting at currentPosition().characterOffset with section language fallback', async () => {
    mockSectionsOverride = [
      {
        id: 'ch1',
        cfi: 'epubcfi(/6/4[ch1])',
        linear: 'yes',
        createDocument: async () => ({
          body: { textContent: '  First sentence. Second sentence! Third sentence?  ' },
        }),
      },
      {
        id: 'ch2',
        cfi: 'epubcfi(/6/6[ch2])',
        linear: 'yes',
        createDocument: async () =>
          ({
            documentElement: {
              getAttribute: (name: string) => (name === 'lang' ? 'fr' : null),
            },
            body: { textContent: 'Bonjour le monde. Au revoir.' },
          }) as unknown as { body: { textContent: string } },
      },
    ];

    const renderer = new FoliateBookRenderer();
    const session = await renderer.open(createValidEpubBytes(), {
      initialPosition: { sectionIndex: 0, characterOffset: 18 },
    });

    const fromCurrent = await session.readSectionSentences();
    expect(fromCurrent.map((s) => s.text)).toEqual(['Second sentence!', 'Third sentence?']);
    expect(fromCurrent[0]?.sectionIndex).toBe(0);
    expect(fromCurrent[0]?.language).toBe('en');

    const secondSection = await session.readSectionSentences({ sectionIndex: 1, characterOffset: 0 });
    expect(secondSection.map((s) => s.text)).toEqual(['Bonjour le monde.', 'Au revoir.']);
    expect(secondSection[0]?.sectionIndex).toBe(1);
    expect(secondSection[0]?.language).toBe('fr');

    await expect(session.readSectionSentences({ sectionIndex: 5, characterOffset: 0 })).rejects.toThrow(RangeError);
    await expect(session.readSectionSentences({ sectionIndex: 0, characterOffset: -1 })).rejects.toThrow(RangeError);

    await session.close();
    await expect(session.readSectionSentences()).rejects.toThrow('BookSession is closed');
  });

  it('normalizes rendition:orientation and clamps fixed-layout zoom onto <foliate-fxl>', async () => {
    expect(normalizeRenditionOrientation('landscape')).toBe('landscape');
    expect(normalizeRenditionOrientation('  PORTRAIT  ')).toBe('portrait');
    expect(normalizeRenditionOrientation('auto')).toBe('auto');
    expect(normalizeRenditionOrientation(undefined)).toBe('auto');
    expect(normalizeRenditionOrientation('unknown')).toBe('auto');

    expect(normalizeFixedLayoutZoom('fit-page')).toBe('fit-page');
    expect(normalizeFixedLayoutZoom('fit-width')).toBe('fit-width');
    expect(normalizeFixedLayoutZoom(0.1)).toBe(0.5);
    expect(normalizeFixedLayoutZoom(5.0)).toBe(3.0);
    expect(normalizeFixedLayoutZoom(1.2500001)).toBe(1.25);
    expect(normalizeFixedLayoutZoom(Number.NaN)).toBe('fit-page');

    mockRenditionLayout = 'pre-paginated';
    mockRenditionOrientation = 'landscape';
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
    const session = await renderer.open(createValidEpubBytes());

    const fxl = createdElements[0]!;
    expect(session.renditionOrientation).toBe('landscape');
    expect(session.getZoom()).toBe('fit-page');
    expect(fxl.attributes.get('zoom')).toBe('fit-page');

    session.setZoom(1.5);
    expect(session.getZoom()).toBe(1.5);
    expect(fxl.attributes.get('zoom')).toBe('1.5');

    // Clamps below 0.5 and above 3.0
    session.setZoom(0.2);
    expect(session.getZoom()).toBe(0.5);
    expect(fxl.attributes.get('zoom')).toBe('0.5');

    session.setZoom(4.5);
    expect(session.getZoom()).toBe(3);
    expect(fxl.attributes.get('zoom')).toBe('3');

    session.setZoom('fit-width');
    expect(session.getZoom()).toBe('fit-width');
    expect(fxl.attributes.get('zoom')).toBe('fit-width');

    session.setZoom('fit-page');
    expect(session.getZoom()).toBe('fit-page');
    expect(fxl.attributes.get('zoom')).toBe('fit-page');

    await session.close();
    expect(() => session.getZoom()).toThrow('BookSession is closed');
    expect(() => session.setZoom(1.5)).toThrow('BookSession is closed');
  });

  it('ignores setZoom on reflowable sessions', async () => {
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
    const session = await renderer.open(createValidEpubBytes());

    const paginator = createdElements[0]!;
    expect(session.renditionOrientation).toBe('auto');
    expect(session.getZoom()).toBe('fit-page');
    session.setZoom(2.0);
    expect(session.getZoom()).toBe('fit-page');
    expect(paginator.attributes.has('zoom')).toBe(false);

    await session.close();
  });
});

describe('FoliateBookRenderer rendition:flow and rendition:layout=roll', () => {
  it('normalizes package rendition:flow values and honors paginated/scrolled-doc/scrolled-continuous when no explicit layout override is provided', async () => {
    expect(normalizeRenditionFlow('paginated')).toBe('paginated');
    expect(normalizeRenditionFlow(' SCROLLED-DOC ')).toBe('scrolled-doc');
    expect(normalizeRenditionFlow('scrolled-continuous')).toBe('scrolled-continuous');
    expect(normalizeRenditionFlow('auto')).toBe('auto');
    expect(normalizeRenditionFlow('invalid')).toBe('auto');
    expect(normalizeRenditionFlow(undefined)).toBe('auto');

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

    // rendition:flow = paginated without explicit layout -> paginator in paginated mode
    mockRenditionFlow = 'paginated';
    const paginatedSession = await renderer.open(createValidEpubBytes());
    expect(createdElements[0]!.tagName).toBe('foliate-paginator');
    expect(createdElements[0]!.attributes.get('flow')).toBe('paginated');
    expect(paginatedSession.currentLayout()).toBe('paginated');
    expect(paginatedSession.supportsLayoutSwitching).toBe(true);
    await paginatedSession.close();

    // Explicit user layout override wins over package rendition:flow
    const overriddenSession = await renderer.open(createValidEpubBytes(), { layout: 'scrolled' });
    expect(createdElements[1]!.tagName).toBe('foliate-paginator');
    expect(createdElements[1]!.attributes.get('flow')).toBe('scrolled');
    expect(overriddenSession.currentLayout()).toBe('scrolled');
    await overriddenSession.close();

    // rendition:flow = scrolled-continuous without explicit layout -> foliate-roll in continuous mode
    mockRenditionFlow = 'scrolled-continuous';
    const continuousSession = await renderer.open(createValidEpubBytes());
    const rollEl = createdElements[2]!;
    expect(rollEl.tagName).toBe('foliate-roll');
    expect(rollEl.attributes.get('mode')).toBe('continuous');
    expect(continuousSession.currentLayout()).toBe('scrolled');
    expect(continuousSession.supportsLayoutSwitching).toBe(true);

    // Switching from scrolled-continuous to paginated remounts foliate-paginator
    continuousSession.setLayout('paginated');
    expect(continuousSession.currentLayout()).toBe('paginated');
    await vi.waitFor(() => {
      expect(rollEl.destroyCalls).toBe(1);
      expect(createdElements).toHaveLength(4);
    });
    const remountedPaginator = createdElements[3]!;
    expect(remountedPaginator.tagName).toBe('foliate-paginator');
    expect(remountedPaginator.attributes.get('flow')).toBe('paginated');
    await continuousSession.close();
  });

  it('mounts foliate-roll in roll mode for EPUB 3.4 rendition:layout=roll and locks layout/typography controls', async () => {
    mockRenditionLayout = 'roll';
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
    const session = await renderer.open(createValidEpubBytes(), { layout: 'paginated' });

    const rollEl = createdElements[0]!;
    expect(rollEl.tagName).toBe('foliate-roll');
    expect(rollEl.attributes.get('mode')).toBe('roll');
    expect(session.currentLayout()).toBe('scrolled');
    expect(session.supportsLayoutSwitching).toBe(false);
    expect(session.supportsTypography).toBe(false);

    // Layout switching and zoom are no-ops for roll sessions
    session.setLayout('paginated');
    expect(session.currentLayout()).toBe('scrolled');
    expect(createdElements).toHaveLength(1);

    await session.close();
    expect(rollEl.destroyCalls).toBe(1);
  });
});

describe('FoliateBookRenderer read-aloud relocate preservation', () => {
  function makeHighlightableDoc(text: string): Document {
    const makeText = (val: string) => {
      const node: {
        nodeType: number;
        nodeName: string;
        nodeValue: string;
        parentNode: unknown;
        ownerDocument: unknown;
        childNodes: unknown[];
        splitText(offset: number): unknown;
      } = {
        nodeType: 3,
        nodeName: '#text',
        nodeValue: val,
        parentNode: null,
        ownerDocument: null,
        childNodes: [],
        splitText(offset: number) {
          const tail = makeText(this.nodeValue.slice(offset));
          tail.ownerDocument = this.ownerDocument;
          this.nodeValue = this.nodeValue.slice(0, offset);
          const parent = this.parentNode as { childNodes: unknown[] } | null;
          if (parent) {
            const idx = parent.childNodes.indexOf(this);
            parent.childNodes.splice(idx + 1, 0, tail);
            tail.parentNode = parent;
          }
          return tail;
        },
      };
      return node;
    };
    const textNode = makeText(text);
    const p: {
      nodeType: number;
      nodeName: string;
      localName: string;
      childNodes: unknown[];
      parentNode: unknown;
      ownerDocument: unknown;
      insertBefore(node: unknown, ref: unknown): unknown;
      appendChild(node: unknown): unknown;
      removeChild(node: unknown): unknown;
      readonly firstChild: unknown;
      normalize(): void;
      getAttribute(): string | null;
    } = {
      nodeType: 1,
      nodeName: 'P',
      localName: 'p',
      childNodes: [textNode],
      parentNode: null,
      ownerDocument: null,
      insertBefore(node, ref) {
        const child = node as { parentNode: { removeChild(n: unknown): unknown } | null };
        if (child.parentNode) child.parentNode.removeChild(node);
        const idx = ref ? this.childNodes.indexOf(ref) : -1;
        if (idx === -1) this.childNodes.push(node);
        else this.childNodes.splice(idx, 0, node);
        child.parentNode = this;
        return node;
      },
      appendChild(node) {
        const child = node as { parentNode: { removeChild(n: unknown): unknown } | null };
        if (child.parentNode) child.parentNode.removeChild(node);
        this.childNodes.push(node);
        child.parentNode = this;
        return node;
      },
      removeChild(node) {
        const idx = this.childNodes.indexOf(node);
        if (idx >= 0) this.childNodes.splice(idx, 1);
        (node as { parentNode: unknown }).parentNode = null;
        return node;
      },
      get firstChild() {
        return this.childNodes[0] ?? null;
      },
      normalize() {},
      getAttribute: () => null,
    };
    const body = {
      nodeType: 1,
      nodeName: 'BODY',
      localName: 'body',
      childNodes: [p],
      parentNode: null as unknown,
      ownerDocument: null as unknown,
      getAttribute: () => null,
      get textContent() {
        const collect = (node: { nodeType: number; nodeValue?: string; childNodes?: unknown[] }): string =>
          node.nodeType === 3
            ? (node.nodeValue ?? '')
            : (node.childNodes ?? []).map((c) => collect(c as typeof node)).join('');
        return collect(this);
      },
    };
    p.parentNode = body;
    textNode.parentNode = p;

    const createEl = (tag: string) => {
      const attrs = new Map<string, string>();
      return {
        nodeType: 1,
        nodeName: tag.toUpperCase(),
        localName: tag.toLowerCase(),
        childNodes: [] as unknown[],
        parentNode: null as unknown,
        ownerDocument: doc as unknown,
        get firstChild() {
          return this.childNodes[0] ?? null;
        },
        setAttribute(name: string, value: string) {
          attrs.set(name, value);
        },
        getAttribute(name: string) {
          return attrs.get(name) ?? null;
        },
        appendChild(node: unknown) {
          const child = node as { parentNode: { removeChild(n: unknown): unknown } | null };
          if (child.parentNode) child.parentNode.removeChild(node);
          this.childNodes.push(node);
          child.parentNode = this;
          return node;
        },
        removeChild(node: unknown) {
          const idx = this.childNodes.indexOf(node);
          if (idx >= 0) this.childNodes.splice(idx, 1);
          (node as { parentNode: unknown }).parentNode = null;
          return node;
        },
      };
    };

    const doc = {
      documentElement: { nodeType: 1, nodeName: 'HTML', localName: 'html', childNodes: [body], getAttribute: () => null },
      body,
      createElement: (tag: string) => createEl(tag),
      createElementNS: (_ns: string, tag: string) => createEl(tag),
      createRange() {
        return {
          startContainer: body as unknown,
          startOffset: 0,
          endContainer: body as unknown,
          endOffset: 0,
          get collapsed() {
            return this.startContainer === this.endContainer && this.startOffset === this.endOffset;
          },
          get commonAncestorContainer() {
            return this.startContainer === this.endContainer ? this.startContainer : body;
          },
          setStart(node: unknown, offset: number) {
            this.startContainer = node;
            this.startOffset = offset;
          },
          setEnd(node: unknown, offset: number) {
            this.endContainer = node;
            this.endOffset = offset;
          },
          setStartBefore() {},
          setEndAfter() {},
          collapse(toStart = false) {
            if (toStart) {
              this.endContainer = this.startContainer;
              this.endOffset = this.startOffset;
            } else {
              this.startContainer = this.endContainer;
              this.startOffset = this.endOffset;
            }
          },
        };
      },
    };
    body.ownerDocument = doc;
    p.ownerDocument = doc;
    textNode.ownerDocument = doc;
    return doc as unknown as Document;
  }

  it('preserves activeReadAloudPosition on reason="read-aloud" while refreshing boundaries and sectionFraction, and clears it on reason="scroll"', async () => {
    const createdElements: Array<
      FakeRendererElement & {
        getContents?: () => Array<{ index: number; doc: Document }>;
        scrollRangeIntoView?: (range: Range) => Promise<boolean>;
      }
    > = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    const onPositionChange = vi.fn();
    const container = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    const renderer = new FoliateBookRenderer({ container, onPositionChange });
    const session = await renderer.open(createValidEpubBytes(), { layout: 'scrolled' });

    const paginator = createdElements[0]!;
    const doc = makeHighlightableDoc('First sentence on the pier. Second sentence by the lighthouse.');
    paginator.getContents = () => [{ index: 0, doc }];
    paginator.scrollRangeIntoView = vi.fn(async () => true);

    // Highlight second sentence (offset 28)
    await session.highlightReadAloudSentence?.({
      sectionIndex: 0,
      startOffset: 28,
      endOffset: 62,
      text: 'Second sentence by the lighthouse.',
    });

    const spokenPos = session.currentPosition();
    expect(spokenPos.sectionIndex).toBe(0);
    expect(spokenPos.characterOffset).toBe(28);
    expect(spokenPos.cfi).toBeTruthy();

    const changeCallsAfterHighlight = onPositionChange.mock.calls.length;

    // Delayed programmatic 'read-aloud' relocate with updated boundaries and finite fraction
    // preserves sectionIndex, characterOffset, and cfi while refreshing atStart/atEnd and sectionFraction
    paginator.atStart = false;
    paginator.atEnd = true;
    paginator.dispatchEvent(
      new CustomEvent('relocate', {
        detail: { index: 0, fraction: 0.62, reason: 'read-aloud', range: null },
      }),
    );

    const afterReadAloudRelocate = session.currentPosition();
    expect(afterReadAloudRelocate.sectionIndex).toBe(0);
    expect(afterReadAloudRelocate.characterOffset).toBe(28);
    expect(afterReadAloudRelocate.cfi).toBe(spokenPos.cfi);
    expect(afterReadAloudRelocate.atStart).toBe(false);
    expect(afterReadAloudRelocate.atEnd).toBe(true);
    expect(afterReadAloudRelocate.sectionFraction).toBe(0.62);
    expect(onPositionChange).toHaveBeenCalledTimes(changeCallsAfterHighlight);

    // Manual 'scroll' relocate clears activeReadAloudPosition and updates position to viewport top (offset 0)
    paginator.atStart = true;
    paginator.atEnd = false;
    paginator.dispatchEvent(
      new CustomEvent('relocate', {
        detail: { index: 0, fraction: 0.1, reason: 'scroll', range: null },
      }),
    );

    const afterManualScroll = session.currentPosition();
    expect(afterManualScroll.characterOffset).toBe(0);
    expect(afterManualScroll.sectionFraction).toBe(0.1);
    expect(afterManualScroll.atStart).toBe(true);
    expect(onPositionChange).toHaveBeenCalledTimes(changeCallsAfterHighlight + 1);

    await session.close();
  });

  it('updates sectionFraction and boundaries when paginated read-aloud emits relocate before onSentencePosition runs', async () => {
    const createdElements: Array<
      FakeRendererElement & {
        getContents?: () => Array<{ index: number; doc: Document }>;
        scrollRangeIntoView?: (range: Range) => Promise<boolean>;
      }
    > = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    const container = { replaceChildren: vi.fn() } as unknown as HTMLElement;
    const renderer = new FoliateBookRenderer({ container });
    const session = await renderer.open(createValidEpubBytes(), { layout: 'paginated' });

    const paginator = createdElements[0]!;
    const doc = makeHighlightableDoc('Page one sentence. Page two sentence.');
    paginator.getContents = () => [{ index: 0, doc }];
    paginator.atStart = true;
    paginator.atEnd = false;
    paginator.scrollRangeIntoView = vi.fn(async () => false);

    // Highlight first sentence on page 1
    await session.highlightReadAloudSentence?.({
      sectionIndex: 0,
      startOffset: 0,
      endOffset: 18,
      text: 'Page one sentence.',
    });

    // Next sentence turns to page 2: scrollRangeIntoView emits 'read-aloud' BEFORE onSentencePosition runs
    paginator.scrollRangeIntoView = vi.fn(async () => {
      paginator.atStart = false;
      paginator.atEnd = true;
      paginator.dispatchEvent(
        new CustomEvent('relocate', {
          detail: { index: 0, fraction: 0.5, reason: 'read-aloud', range: null },
        }),
      );
      return true;
    });

    await session.highlightReadAloudSentence?.({
      sectionIndex: 0,
      startOffset: 19,
      endOffset: 37,
      text: 'Page two sentence.',
    });

    const pos = session.currentPosition();
    expect(pos.sectionIndex).toBe(0);
    expect(pos.characterOffset).toBe(19);
    expect(pos.sectionFraction).toBe(0.5);
    expect(pos.atStart).toBe(false);
    expect(pos.atEnd).toBe(true);

    await session.close();
  });
});

describe('FoliateBookRenderer fixed-layout, roll, and mixed-layout read-aloud highlight styles', () => {
  function createFakeStyleDoc() {
    type FakeNode = {
      nodeType: number;
      localName: string;
      attrs: Map<string, string>;
      nextSibling: FakeNode | null;
      getAttribute(name: string): string | null;
      setAttribute(name: string, value: string): void;
    };
    const headChildren: FakeNode[] = [];
    const doc = {
      title: 'Section',
      head: {
        get firstChild() {
          return headChildren[0] ?? null;
        },
        querySelector(sel: string) {
          if (sel === 'link[data-katha-reader-styles]') {
            return headChildren.find((c) => c.attrs.has('data-katha-reader-styles')) ?? null;
          }
          return null;
        },
        insertBefore(node: FakeNode, ref: FakeNode | null) {
          const idx = ref ? headChildren.indexOf(ref) : -1;
          if (idx === -1) headChildren.push(node);
          else headChildren.splice(idx, 0, node);
          return node;
        },
      },
      createElementNS(_ns: string, tagName: string): FakeNode {
        const attrs = new Map<string, string>();
        return {
          nodeType: 1,
          localName: tagName,
          attrs,
          nextSibling: null,
          getAttribute(name: string) {
            return attrs.get(name.toLowerCase()) ?? null;
          },
          setAttribute(name: string, value: string) {
            attrs.set(name.toLowerCase(), value);
          },
        };
      },
      addEventListener: () => {},
    } as unknown as Document;

    return { doc, headChildren };
  }

  it('applies initial readAloudHighlightStyle and updates loaded documents live in fixed-layout sessions', async () => {
    mockRenditionLayout = 'pre-paginated';
    const createdElements: Array<FakeRendererElement & { getContents?: () => Array<{ index: number; doc: Document }> }> = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    const createdBlobs: Blob[] = [];
    const revokedUrls: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      if (obj instanceof Blob) {
        createdBlobs.push(obj);
      }
      return `blob:fxl-hl-${createdBlobs.length - 1}`;
    });
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revokedUrls.push(url);
    });

    try {
      const container = { replaceChildren: vi.fn() } as unknown as HTMLElement;
      const renderer = new FoliateBookRenderer({ container });
      const session = await renderer.open(createValidEpubBytes(), { readAloudHighlightStyle: 'blue' });
      const fxl = createdElements[0]!;
      expect(fxl.tagName).toBe('foliate-fxl');
      expect(createdBlobs).toHaveLength(1);
      expect(await createdBlobs[0]!.text()).toBe(buildFixedLayoutContentStyles('blue'));

      const { doc: fakeDoc, headChildren } = createFakeStyleDoc();
      fxl.getContents = () => [{ index: 0, doc: fakeDoc }];
      fxl.dispatchEvent(new CustomEvent('load', { detail: { index: 0, doc: fakeDoc } }));
      expect(headChildren[0]!.getAttribute('href')).toBe('blob:fxl-hl-0');

      session.setReadAloudHighlightStyle!('green');
      expect(createdBlobs).toHaveLength(2);
      expect(await createdBlobs[1]!.text()).toBe(buildFixedLayoutContentStyles('green'));
      expect(headChildren[0]!.getAttribute('href')).toBe('blob:fxl-hl-1');
      expect(revokedUrls).toEqual(['blob:fxl-hl-0']);

      session.setReadAloudHighlightStyle!('none');
      expect(createdBlobs).toHaveLength(3);
      expect(await createdBlobs[2]!.text()).toBe(buildFixedLayoutContentStyles('none'));
      expect(headChildren[0]!.getAttribute('href')).toBe('blob:fxl-hl-2');
      expect(revokedUrls).toEqual(['blob:fxl-hl-0', 'blob:fxl-hl-1']);

      // Setting the same style again is a no-op, and setTheme remains a no-op for fixed-layout
      session.setReadAloudHighlightStyle!('none');
      session.setTheme('dark');
      expect(createdBlobs).toHaveLength(3);

      await session.close();
      expect(revokedUrls).toEqual(['blob:fxl-hl-0', 'blob:fxl-hl-1', 'blob:fxl-hl-2']);
    } finally {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }
  });

  it('applies initial readAloudHighlightStyle and updates loaded documents live in vertical-roll sessions', async () => {
    mockRenditionLayout = 'roll';
    const createdElements: Array<FakeRendererElement & { getContents?: () => Array<{ index: number; doc: Document }> }> = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    const createdBlobs: Blob[] = [];
    const revokedUrls: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      if (obj instanceof Blob) {
        createdBlobs.push(obj);
      }
      return `blob:roll-hl-${createdBlobs.length - 1}`;
    });
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revokedUrls.push(url);
    });

    try {
      const container = { replaceChildren: vi.fn() } as unknown as HTMLElement;
      const renderer = new FoliateBookRenderer({ container });
      const session = await renderer.open(createValidEpubBytes(), { readAloudHighlightStyle: 'green' });
      const rollEl = createdElements[0]!;
      expect(rollEl.tagName).toBe('foliate-roll');
      expect(rollEl.attributes.get('mode')).toBe('roll');
      expect(createdBlobs).toHaveLength(1);
      expect(await createdBlobs[0]!.text()).toBe(buildFixedLayoutContentStyles('green'));

      const { doc: fakeDoc, headChildren } = createFakeStyleDoc();
      rollEl.getContents = () => [{ index: 0, doc: fakeDoc }];
      rollEl.dispatchEvent(new CustomEvent('load', { detail: { index: 0, doc: fakeDoc } }));
      expect(headChildren[0]!.getAttribute('href')).toBe('blob:roll-hl-0');

      session.setReadAloudHighlightStyle!('none');
      expect(createdBlobs).toHaveLength(2);
      expect(await createdBlobs[1]!.text()).toBe(buildFixedLayoutContentStyles('none'));
      expect(headChildren[0]!.getAttribute('href')).toBe('blob:roll-hl-1');
      expect(revokedUrls).toEqual(['blob:roll-hl-0']);

      session.setReadAloudHighlightStyle!('default');
      expect(createdBlobs).toHaveLength(3);
      expect(await createdBlobs[2]!.text()).toBe(buildFixedLayoutContentStyles('default'));
      expect(headChildren[0]!.getAttribute('href')).toBe('blob:roll-hl-2');

      await session.close();
      expect(revokedUrls).toEqual(['blob:roll-hl-0', 'blob:roll-hl-1', 'blob:roll-hl-2']);
    } finally {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }
  });

  it('retains activeReadAloudHighlightStyle across mixed-layout switches without leaking reflow rules into fixed sections', async () => {
    mockRenditionLayout = 'reflowable';
    mockSectionsOverride = [
      {
        id: 'reflow-ch1',
        cfi: 'epubcfi(/6/4[reflow-ch1])',
        linear: 'yes',
        rendition: { layout: 'reflowable' },
        createDocument: async () => ({ body: { textContent: 'Reflowable chapter' } }),
      },
      {
        id: 'fixed-plate',
        cfi: 'epubcfi(/6/6[fixed-plate])',
        linear: 'yes',
        rendition: { layout: 'pre-paginated' },
        createDocument: async () => ({ body: { textContent: 'Fixed plate' } }),
      },
    ];

    const createdElements: Array<FakeRendererElement & { getContents?: () => Array<{ index: number; doc: Document }> }> = [];
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el = createFakeRendererElement(tag);
        createdElements.push(el);
        return el;
      },
    });

    const createdBlobs: Blob[] = [];
    const createdUrls: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      if (obj instanceof Blob) {
        createdBlobs.push(obj);
      }
      const url = `blob:mixed-hl-${createdBlobs.length - 1}`;
      createdUrls.push(url);
      return url;
    });
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    try {
      const container = { replaceChildren: vi.fn() } as unknown as HTMLElement;
      const renderer = new FoliateBookRenderer({ container });
      const session = await renderer.open(createValidEpubBytes(), {
        readAloudHighlightStyle: 'blue',
        theme: 'dark',
      });

      // Starts in reflowable section 0 with dark theme + blue highlight
      expect(createdElements[0]!.tagName).toBe('foliate-paginator');
      expect(createdBlobs).toHaveLength(1);
      expect(await createdBlobs[0]!.text()).toBe(
        buildReaderContentStyles(undefined, 'dark', 'blue'),
      );

      // Navigate to fixed-layout section 1: switches to foliate-fxl and retains 'blue' without reflow rules
      await session.goToSection(1);
      expect(createdElements).toHaveLength(2);
      const fxl = createdElements[1]!;
      expect(fxl.tagName).toBe('foliate-fxl');
      const fixedBlueCss = await createdBlobs.at(-1)!.text();
      expect(fixedBlueCss).toBe(buildFixedLayoutContentStyles('blue'));
      expect(fixedBlueCss).not.toContain('font-family');
      expect(fixedBlueCss).not.toContain('line-height');

      // Update highlight style live while on the fixed-layout section
      const { doc: fixedDoc, headChildren: fixedHead } = createFakeStyleDoc();
      fxl.getContents = () => [{ index: 1, doc: fixedDoc }];
      fxl.dispatchEvent(new CustomEvent('load', { detail: { index: 1, doc: fixedDoc } }));
      expect(fixedHead[0]!.getAttribute('href')).toBe(createdUrls.at(-1));

      const blobsBeforeLiveUpdate = createdBlobs.length;
      session.setReadAloudHighlightStyle!('none');
      expect(createdBlobs).toHaveLength(blobsBeforeLiveUpdate + 1);
      expect(await createdBlobs.at(-1)!.text()).toBe(buildFixedLayoutContentStyles('none'));
      expect(fixedHead[0]!.getAttribute('href')).toBe(createdUrls.at(-1));

      // Navigate back to reflowable section 0: switches to foliate-paginator and retains 'none'
      await session.goToSection(0);
      expect(createdElements).toHaveLength(3);
      expect(createdElements[2]!.tagName).toBe('foliate-paginator');
      expect(await createdBlobs.at(-1)!.text()).toBe(
        buildReaderContentStyles(undefined, 'dark', 'none'),
      );

      await session.close();
    } finally {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }
  });
});
