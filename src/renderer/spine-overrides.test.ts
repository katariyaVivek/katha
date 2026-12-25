import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildZipBuffer, ZIP_METHOD_STORE } from '../../test/security/zip-builder';
import { analyzeBookLayouts, getEffectiveSectionLayout } from './foliate-lifecycle';
import { FIXED_LAYOUT_CONTENT_STYLES } from './foliate-styles';
import { EPUB } from './vendor/foliate-js/epub.js';

// Minimal XML DOMParser for testing EPUB.init() in Node Vitest without jsdom
interface XmlAttr {
  name: string;
  value: string;
}

class MiniElement {
  readonly nodeType = 1;
  readonly localName: string;
  readonly nodeName: string;
  readonly namespaceURI: string | null;
  readonly attributes: XmlAttr[] = [];
  readonly children: MiniElement[] = [];
  parentNode: MiniElement | MiniDocument | null = null;
  ownerDocument: MiniDocument | null = null;
  textContent = '';

  constructor(tagName: string, attrs: Record<string, string>, namespaceURI: string | null) {
    this.nodeName = tagName;
    this.localName = tagName.includes(':') ? tagName.split(':')[1]! : tagName;
    this.namespaceURI = namespaceURI;
    for (const [name, value] of Object.entries(attrs)) {
      this.attributes.push({ name, value });
    }
  }

  get id(): string {
    return this.getAttribute('id') ?? '';
  }

  get childNodes(): MiniElement[] {
    return this.children;
  }

  hasAttribute(name: string): boolean {
    return this.getAttribute(name) !== null;
  }

  getAttribute(name: string): string | null {
    return this.attributes.find((a) => a.name === name)?.value ?? null;
  }

  getAttributeNS(_ns: string, local: string): string | null {
    return this.attributes.find((a) => a.name.endsWith(`:${local}`) || a.name === local)?.value ?? null;
  }

  getElementsByTagNameNS(ns: string, localName: string): MiniElement[] {
    const found: MiniElement[] = [];
    const visit = (el: MiniElement): void => {
      if ((ns === '*' || el.namespaceURI === ns) && (localName === '*' || el.localName === localName)) {
        found.push(el);
      }
      for (const child of el.children) visit(child);
    };
    visit(this);
    return found;
  }

  getElementsByTagName(name: string): MiniElement[] {
    return this.getElementsByTagNameNS('*', name);
  }

  querySelector(selector: string): MiniElement | null {
    if (selector === 'parsererror') return null;
    if (selector === 'metadata') return this.getElementsByTagName('metadata')[0] ?? null;
    if (selector === 'manifest') return this.getElementsByTagName('manifest')[0] ?? null;
    if (selector === 'spine') return this.getElementsByTagName('spine')[0] ?? null;
    if (selector === 'guide') return this.getElementsByTagName('guide')[0] ?? null;
    if (selector === 'manifest item[properties~="cover-image"]') return null;
    if (selector === 'metadata meta[name="cover"]') return null;
    return null;
  }

  querySelectorAll(selector: string): MiniElement[] {
    if (selector === 'item') return this.getElementsByTagName('item');
    if (selector === 'itemref') return this.getElementsByTagName('itemref');
    return [];
  }
}

class MiniDocument {
  readonly nodeType = 9;
  documentElement: MiniElement;
  readonly firstChild: MiniElement;

  constructor(root: MiniElement) {
    this.documentElement = root;
    this.firstChild = root;
    root.parentNode = this;
    const setDoc = (el: MiniElement): void => {
      el.ownerDocument = this;
      for (const child of el.children) {
        child.parentNode = el;
        setDoc(child);
      }
    };
    setDoc(root);
  }

  lookupNamespaceURI(prefix: string | null): string | null {
    if (prefix === null) return this.documentElement.namespaceURI;
    return null;
  }

  lookupPrefix(_ns: string): string | null {
    return null;
  }

  getElementById(id: string | null): MiniElement | null {
    if (!id) return null;
    const find = (el: MiniElement): MiniElement | null => {
      if (el.id === id) return el;
      for (const child of el.children) {
        const match = find(child);
        if (match) return match;
      }
      return null;
    };
    return find(this.documentElement);
  }

  getElementsByTagNameNS(ns: string, localName: string): MiniElement[] {
    return this.documentElement.getElementsByTagNameNS(ns, localName);
  }

  getElementsByTagName(name: string): MiniElement[] {
    return this.documentElement.getElementsByTagName(name);
  }

  querySelector(selector: string): MiniElement | null {
    return this.documentElement.querySelector(selector);
  }

  querySelectorAll(selector: string): MiniElement[] {
    return this.documentElement.querySelectorAll(selector);
  }
}

function parseMiniXml(xml: string): MiniDocument {
  const cleaned = xml.replace(/<\?[\s\S]*?\?>/g, '').trim();
  const tokenRe = /<(\/?)([\w:.-]+)([^>]*?)(\/?)>|([^<]+)/g;
  const stack: Array<{ el: MiniElement; nsMap: Record<string, string> }> = [];
  let root: MiniElement | null = null;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(cleaned)) !== null) {
    const [, closing, rawTag, rawAttrs, selfClose, text] = match;
    if (text !== undefined) {
      if (stack.length > 0) {
        stack[stack.length - 1]!.el.textContent += text;
      }
      continue;
    }
    if (closing) {
      stack.pop();
      continue;
    }
    const attrs: Record<string, string> = {};
    const parentNs = stack.length > 0 ? { ...stack[stack.length - 1]!.nsMap } : {};
    const attrRe = /([\w:.-]+)\s*=\s*"([^"]*)"/g;
    let am: RegExpExecArray | null;
    while ((am = attrRe.exec(rawAttrs ?? '')) !== null) {
      const [, k, v] = am;
      attrs[k!] = v!;
      if (k === 'xmlns') parentNs[''] = v!;
      else if (k!.startsWith('xmlns:')) parentNs[k!.slice(6)] = v!;
    }
    const prefix = rawTag!.includes(':') ? rawTag!.split(':')[0]! : '';
    const ns = parentNs[prefix] ?? null;
    const el = new MiniElement(rawTag!, attrs, ns);
    if (stack.length > 0) {
      const parent = stack[stack.length - 1]!.el;
      el.parentNode = parent;
      parent.children.push(el);
    } else {
      root = el;
    }
    if (!selfClose) {
      stack.push({ el, nsMap: parentNs });
    }
  }
  return new MiniDocument(root ?? new MiniElement('empty', {}, null));
}

function makeTestEpub(opfXml: string): Promise<EPUB> {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;
  const files: Record<string, string> = {
    'META-INF/container.xml': containerXml,
    'EPUB/package.opf': opfXml,
    'EPUB/p1.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Page 1</p></body></html>',
    'EPUB/p2.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Page 2</p></body></html>',
    'EPUB/p3.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Page 3</p></body></html>',
  };
  const epub = new EPUB({
    loadText: async (uri: string) => files[uri] ?? null,
    loadBlob: async (uri: string) => (files[uri] ? new Blob([files[uri]!]) : null),
    getSize: (uri: string) => files[uri]?.length ?? 0,
  });
  return epub.init();
}

describe('EPUB.init per-spine rendition override parsing', () => {
  const originalDomParser = globalThis.DOMParser;

  afterEach(() => {
    globalThis.DOMParser = originalDomParser;
  });

  it('parses layout, spread, and flow overrides with first-wins deduplication and book-level fallback', async () => {
    globalThis.DOMParser = class {
      parseFromString(str: string): Document {
        return parseMiniXml(str) as unknown as Document;
      }
    } as unknown as typeof DOMParser;

    const opf = `
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Mixed Overrides</dc:title>
    <dc:identifier id="uid">mixed-1</dc:identifier>
    <meta property="rendition:layout">pre-paginated</meta>
    <meta property="rendition:spread">landscape</meta>
    <meta property="rendition:flow">scrolled-continuous</meta>
  </metadata>
  <manifest>
    <item id="p1" href="p1.xhtml" media-type="application/xhtml+xml"/>
    <item id="p2" href="p2.xhtml" media-type="application/xhtml+xml"/>
    <item id="p3" href="p3.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="p1" properties="rendition:spread-none rendition:spread-both"/>
    <itemref idref="p2" properties="rendition:layout-reflowable rendition:layout-pre-paginated rendition:flow-paginated rendition:flow-scrolled-doc page-spread-left"/>
    <itemref idref="p3"/>
  </spine>
</package>`;

    const epub = await makeTestEpub(opf);
    expect(epub.sections).toHaveLength(3);

    // Section 0: inherits pre-paginated, first-wins spread-none, ignores rendition:flow on pre-paginated
    expect(epub.sections[0]?.renditionOverrides).toEqual({ spread: 'none' });
    expect(epub.sections[0]?.rendition?.layout).toBe('pre-paginated');
    expect(epub.sections[0]?.rendition?.spread).toBe('none');
    expect(epub.sections[0]?.rendition?.flow).toBeUndefined();

    // Section 1: first-wins layout-reflowable, first-wins flow-paginated, falls back to book spread=landscape
    expect(epub.sections[1]?.renditionOverrides).toEqual({ layout: 'reflowable', flow: 'paginated' });
    expect(epub.sections[1]?.pageSpread).toBe('left');
    expect(epub.sections[1]?.rendition?.layout).toBe('reflowable');
    expect(epub.sections[1]?.rendition?.spread).toBe('landscape');
    expect(epub.sections[1]?.rendition?.flow).toBe('paginated');

    // Section 2: inherits book-level pre-paginated and spread=landscape, ignores flow
    expect(epub.sections[2]?.renditionOverrides).toEqual({});
    expect(epub.sections[2]?.rendition?.layout).toBe('pre-paginated');
    expect(epub.sections[2]?.rendition?.spread).toBe('landscape');
    expect(epub.sections[2]?.rendition?.flow).toBeUndefined();

    expect(getEffectiveSectionLayout(epub, 0)).toBe('pre-paginated');
    expect(getEffectiveSectionLayout(epub, 1)).toBe('reflowable');
    expect(getEffectiveSectionLayout(epub, 2)).toBe('pre-paginated');
    expect(analyzeBookLayouts(epub)).toEqual({
      hasFixedSections: true,
      hasReflowSections: true,
      isRollLayout: false,
      isMixedLayout: true,
    });
  });

  it('ignores rendition:flow on pre-paginated overrides inside a scrolled-continuous reflowable book', async () => {
    globalThis.DOMParser = class {
      parseFromString(str: string): Document {
        return parseMiniXml(str) as unknown as Document;
      }
    } as unknown as typeof DOMParser;

    const opf = `
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Flow Override</dc:title>
    <dc:identifier id="uid">flow-1</dc:identifier>
    <meta property="rendition:flow">scrolled-continuous</meta>
  </metadata>
  <manifest>
    <item id="p1" href="p1.xhtml" media-type="application/xhtml+xml"/>
    <item id="p2" href="p2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="p1"/>
    <itemref idref="p2" properties="rendition:layout-pre-paginated rendition:flow-scrolled-continuous"/>
  </spine>
</package>`;

    const epub = await makeTestEpub(opf);
    expect(epub.sections[0]?.rendition?.flow).toBe('scrolled-continuous');
    expect(epub.sections[1]?.rendition?.layout).toBe('pre-paginated');
    expect(epub.sections[1]?.rendition?.flow).toBeUndefined();
  });
});

describe('FoliateBookRenderer dual-engine mixed-layout host', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('switches cleanly between foliate-fxl and foliate-paginator, isolates styles/scroll/search, and cleans up listeners and blob URLs', async () => {
    const createdElements: Array<{
      readonly tagName: string;
      readonly attrs: Map<string, string>;
      readonly destroy: ReturnType<typeof vi.fn>;
      readonly remove: ReturnType<typeof vi.fn>;
      readonly goTo: ReturnType<typeof vi.fn>;
      readonly scrollContent: ReturnType<typeof vi.fn>;
      readonly dispatch: (type: string, detail?: unknown) => void;
    }> = [];
    const createdBlobCss: Array<{ readonly url: string; readonly css: string }> = [];
    const revokedUrls: string[] = [];
    let blobCounter = 0;

    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
      const url = `blob:test-${++blobCounter}`;
      if (blob instanceof Blob) {
        void blob.text().then((css) => {
          createdBlobCss.push({ url, css });
        });
      }
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revokedUrls.push(url);
    });

    vi.doMock('./vendor/foliate-js/epub.js', () => {
      class MockMixedEPUB {
        readonly transformTarget = new EventTarget();
        readonly metadata = { title: 'Hybrid Edition', author: 'Test Author', language: 'en' };
        readonly toc = [];
        readonly dir = 'ltr';
        readonly rendition = { layout: 'pre-paginated' };
        readonly sections = [
          {
            id: 'p1.xhtml',
            cfi: 'epubcfi(/6/2[p1])',
            linear: 'yes',
            renditionOverrides: {},
            rendition: { layout: 'pre-paginated' },
            createDocument: async () => ({ body: { textContent: 'Fixed Cover Plate' } }),
          },
          {
            id: 'p2.xhtml',
            cfi: 'epubcfi(/6/4[p2])',
            linear: 'yes',
            pageSpread: 'left',
            renditionOverrides: { layout: 'reflowable', flow: 'scrolled-doc' },
            rendition: { layout: 'reflowable', flow: 'scrolled-doc' },
            createDocument: async () => ({ body: { textContent: 'Reflowable prose chapter with needle' } }),
          },
          {
            id: 'p3.xhtml',
            cfi: 'epubcfi(/6/6[p3])',
            linear: 'yes',
            renditionOverrides: { spread: 'none' },
            rendition: { layout: 'pre-paginated', spread: 'none' },
            createDocument: async () => ({ body: { textContent: 'Fixed Map Plate' } }),
          },
        ];
        async init() {
          return this;
        }
        destroy() {}
        isExternal() {
          return false;
        }
        resolveCFI(cfi: string) {
          if (cfi.includes('p2')) return { index: 1, anchor: () => null };
          return null;
        }
      }
      return { EPUB: MockMixedEPUB };
    });
    vi.doMock('./vendor/foliate-js/paginator.js', () => ({}));
    vi.doMock('./vendor/foliate-js/fixed-layout.js', () => ({}));

    const originalDocument = globalThis.document;
    const createMockEl = (tagName: string) => {
      const attrs = new Map<string, string>();
      const listeners = new Map<string, Array<(e: Event) => void>>();
      const destroy = vi.fn();
      const remove = vi.fn();
      const scrollContent = vi.fn(() => true);
      const dispatch = (type: string, detail?: unknown) => {
        for (const fn of listeners.get(type) ?? []) {
          fn({ detail } as unknown as Event);
        }
      };
      const goTo = vi.fn(async (target: { index: number }) => {
        dispatch('relocate', { index: target.index, range: null, fraction: 0 });
      });
      const el = {
        tagName,
        classList: { add: vi.fn() },
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        addEventListener: (type: string, fn: (e: Event) => void) => {
          const list = listeners.get(type) ?? [];
          list.push(fn);
          listeners.set(type, list);
        },
        open: vi.fn(),
        goTo,
        next: vi.fn(async () => {}),
        prev: vi.fn(async () => {}),
        setFrameTitle: vi.fn(),
        getContents: vi.fn(() => []),
        canStepWithinSpread: vi.fn(() => false),
        getCurrentSpreadSectionRange: vi.fn(() => ({ firstIndex: 0, lastIndex: 0 })),
        scrolled: true,
        viewSize: 1000,
        end: 1000,
        start: 0,
        scrollContent,
        destroy,
        remove,
      };
      createdElements.push({ tagName, attrs, destroy, remove, goTo, scrollContent, dispatch });
      return el;
    };

    vi.stubGlobal('document', {
      createElement: (tag: string) => createMockEl(tag),
    });

    const containerListeners = new Map<string, Set<EventListener>>();
    const container = {
      replaceChildren: vi.fn(),
      addEventListener: vi.fn((type: string, fn: EventListener) => {
        const set = containerListeners.get(type) ?? new Set();
        set.add(fn);
        containerListeners.set(type, set);
      }),
      removeEventListener: vi.fn((type: string, fn: EventListener) => {
        containerListeners.get(type)?.delete(fn);
      }),
    } as unknown as HTMLElement;

    const epubZip = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: '<container/>', method: ZIP_METHOD_STORE },
    ]);

    try {
      const { FoliateBookRenderer } = await import('./foliate-adapter');
      const renderer = new FoliateBookRenderer({ container });
      const session = await renderer.open(epubZip);

      // Contract: supportsLayoutSwitching and supportsTypography are true when >=1 reflowable section exists
      expect(session.supportsLayoutSwitching).toBe(true);
      expect(session.supportsTypography).toBe(true);

      // Initial section 0 (pre-paginated) mounts foliate-fxl
      expect(createdElements).toHaveLength(1);
      expect(createdElements[0]!.tagName).toBe('foliate-fxl');
      expect(containerListeners.get('keydown')?.size).toBe(1);

      // Scroll is disabled on fixed-layout section 0
      expect(session.scrollBy(60)).toBe(false);

      // Navigate via nextPage() across fixed -> reflowable boundary
      const pos1 = await session.nextPage();
      expect(pos1?.sectionIndex).toBe(1);
      expect(createdElements).toHaveLength(2);
      expect(createdElements[0]!.destroy).toHaveBeenCalledTimes(1);
      expect(createdElements[0]!.remove).toHaveBeenCalledTimes(1);
      expect(createdElements[1]!.tagName).toBe('foliate-paginator');
      expect(createdElements[1]!.attrs.get('flow')).toBe('scrolled');
      // No leaked keydown listeners on container
      expect(containerListeners.get('keydown')?.size).toBe(1);

      // Scroll works on reflowable scrolled section 1
      expect(session.scrollBy(60)).toBe(true);
      expect(createdElements[1]!.scrollContent).toHaveBeenCalledTimes(1);

      // Navigate via nextPage() across reflowable -> fixed boundary to section 2
      const pos2 = await session.nextPage();
      expect(pos2?.sectionIndex).toBe(2);
      expect(createdElements).toHaveLength(3);
      expect(createdElements[1]!.destroy).toHaveBeenCalledTimes(1);
      expect(createdElements[2]!.tagName).toBe('foliate-fxl');
      expect(containerListeners.get('keydown')?.size).toBe(1);

      // goToSearchMatch into reflowable section 1 switches back to paginator
      await session.goToSearchMatch({
        sectionIndex: 1,
        sectionTitle: 'Chapter 2',
        cfi: 'epubcfi(/6/4[p2])',
        snippet: { before: 'Reflowable prose chapter with ', match: 'needle', after: '' },
      });
      expect(createdElements).toHaveLength(4);
      expect(createdElements[2]!.destroy).toHaveBeenCalledTimes(1);
      expect(createdElements[3]!.tagName).toBe('foliate-paginator');

      // Wait for async blob.text() reads
      await new Promise((r) => setTimeout(r, 10));
      expect(createdBlobCss[0]?.css).toBe(FIXED_LAYOUT_CONTENT_STYLES);

      await session.close();
      expect(createdElements[3]!.destroy).toHaveBeenCalledTimes(1);
      expect(containerListeners.get('keydown')?.size).toBe(0);
      expect(revokedUrls.length).toBeGreaterThanOrEqual(3);
    } finally {
      globalThis.document = originalDocument;
      vi.unstubAllGlobals();
    }
  });
});
