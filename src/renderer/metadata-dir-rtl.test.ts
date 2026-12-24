import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLibraryView } from '../ui/library-view';
import { createStatusRegion } from '../ui/status-region';
import { normalizeMetadata } from './foliate-loader';
import { EPUB } from './vendor/foliate-js/epub.js';

interface XmlAttr {
  name: string;
  localName: string;
  namespaceURI: string | null;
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
      const localName = name.includes(':') ? name.split(':')[1]! : name;
      this.attributes.push({ name, localName, namespaceURI: null, value });
    }
  }

  get id(): string {
    return this.getAttribute('id') ?? '';
  }

  get childNodes(): MiniElement[] {
    return this.children;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.some((a) => a.name === name);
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
}

class MiniDocument {
  readonly documentElement: MiniElement;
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

  getElementsByTagNameNS(ns: string, localName: string): MiniElement[] {
    return this.documentElement.getElementsByTagNameNS(ns, localName);
  }

  getElementById(id: string | null): MiniElement | null {
    if (!id) return null;
    const find = (el: MiniElement): MiniElement | null => {
      if (el.getAttribute('id') === id) return el;
      for (const child of el.children) {
        const hit = find(child);
        if (hit) return hit;
      }
      return null;
    };
    return find(this.documentElement);
  }

  querySelector(_selector: string): null {
    return null;
  }
}

function parseMiniXml(xml: string): MiniDocument {
  const tokenRe = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<\/([A-Za-z_][\w:.-]*)\s*>|<([A-Za-z_][\w:.-]*)((?:\s+[^\s=/>]+="[^"]*")*)\s*(\/?)>|([^<]+)/g;
  const nsStack: Array<Record<string, string>> = [{ '': '' }];
  const stack: MiniElement[] = [];
  let root: MiniElement | null = null;

  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(xml)) !== null) {
    const [, closeTag, openTag, rawAttrs, selfClosing, text] = match;
    if (text !== undefined) {
      const parent = stack[stack.length - 1];
      if (parent) {
        parent.textContent += text;
      }
      continue;
    }
    if (closeTag) {
      stack.pop();
      nsStack.pop();
      continue;
    }
    if (!openTag) continue;

    const currentNs = { ...nsStack[nsStack.length - 1]! };
    const attrs: Record<string, string> = {};
    const attrRe = /([^\s=/>]+)="([^"]*)"/g;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrRe.exec(rawAttrs ?? '')) !== null) {
      const [, name, value] = attrMatch;
      if (name === 'xmlns') {
        currentNs[''] = value!;
      } else if (name!.startsWith('xmlns:')) {
        currentNs[name!.slice(6)] = value!;
      } else {
        attrs[name!] = value!;
      }
    }

    const prefix = openTag.includes(':') ? openTag.split(':')[0]! : '';
    const nsUri = currentNs[prefix] ?? null;
    const el = new MiniElement(openTag, attrs, nsUri || null);
    if (stack.length > 0) {
      stack[stack.length - 1]!.children.push(el);
    } else {
      root = el;
    }
    if (!selfClosing) {
      stack.push(el);
      nsStack.push(currentNs);
    }
  }

  if (!root) {
    throw new Error('Failed to parse test XML');
  }
  return new MiniDocument(root);
}

async function initTestEpub(opfXml: string): Promise<EPUB> {
  const containerXml = `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const files: Record<string, string> = {
    'META-INF/container.xml': containerXml,
    'EPUB/package.opf': opfXml,
    'EPUB/content.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Hello</p></body></html>',
  };

  vi.stubGlobal(
    'DOMParser',
    class {
      parseFromString(str: string): MiniDocument {
        return parseMiniXml(str);
      }
    },
  );

  const epub = new EPUB({
    loadText: async (name) => files[name] ?? null,
    loadBlob: async () => null,
    getSize: (name) => files[name]?.length ?? 0,
  });
  return epub.init();
}

function buildOpf(opts: {
  packageAttrs?: string;
  metadataAttrs?: string;
  titleAttrs?: string;
  titleText?: string;
  creators?: Array<{ attrs?: string; name: string }>;
  languages?: string[];
  spineAttrs?: string;
}): string {
  const creatorsXml = (opts.creators ?? [{ name: 'Ivan Herman' }])
    .map((c) => `<dc:creator${c.attrs ? ' ' + c.attrs : ''}>${c.name}</dc:creator>`)
    .join('\n    ');
  const langsXml = (opts.languages ?? ['en']).map((l) => `<dc:language>${l}</dc:language>`).join('\n    ');
  return `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id"${opts.packageAttrs ? ' ' + opts.packageAttrs : ''}>
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"${opts.metadataAttrs ? ' ' + opts.metadataAttrs : ''}>
    <dc:identifier id="pub-id">test-id</dc:identifier>
    <dc:title${opts.titleAttrs ? ' ' + opts.titleAttrs : ''}>${opts.titleText ?? 'Test Title'}</dc:title>
    ${creatorsXml}
    ${langsXml}
  </metadata>
  <manifest>
    <item id="c1" href="content.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine${opts.spineAttrs ? ' ' + opts.spineAttrs : ''}>
    <itemref idref="c1"/>
  </spine>
</package>`;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OPF metadata dir extraction and inheritance', () => {
  it('inherits dir="rtl" from <package> when <dc:title> and <dc:creator> omit dir', async () => {
    const book = await initTestEpub(
      buildOpf({
        packageAttrs: 'dir="rtl"',
        titleText: 'CSS: مغامرة جديدة!',
        creators: [{ name: 'Ivan Herman' }],
      }),
    );
    const meta = normalizeMetadata(book.metadata);
    expect(meta.titleDir).toBe('rtl');
    expect(meta.authorDirs).toEqual(['rtl']);
  });

  it('lets <metadata dir> override <package dir> and element dir override both (including dir="auto")', async () => {
    const book = await initTestEpub(
      buildOpf({
        packageAttrs: 'dir="rtl"',
        metadataAttrs: 'dir="ltr"',
        titleAttrs: 'dir="auto"',
        titleText: 'CSS: مغامرة جديدة!',
        creators: [
          { name: 'Author One' },
          { attrs: 'dir="rtl"', name: 'Author Two' },
        ],
      }),
    );
    const meta = normalizeMetadata(book.metadata);
    expect(meta.titleDir).toBe('auto');
    expect(meta.authors).toEqual(['Author One', 'Author Two']);
    expect(meta.authorDirs).toEqual(['ltr', 'rtl']);
  });

  it('lets <dc:title dir="rtl"> override <package dir="ltr"> and <dc:title dir="auto"> override <package dir="rtl">', async () => {
    const rtlOverLtr = await initTestEpub(
      buildOpf({
        packageAttrs: 'dir="ltr"',
        titleAttrs: 'dir="rtl"',
        titleText: 'CSS: הרפתקה חדשה!',
      }),
    );
    expect(normalizeMetadata(rtlOverLtr.metadata).titleDir).toBe('rtl');

    const autoOverRtl = await initTestEpub(
      buildOpf({
        packageAttrs: 'dir="rtl"',
        titleAttrs: 'dir="auto"',
        titleText: 'CSS: مغامرة جديدة!',
      }),
    );
    expect(normalizeMetadata(autoOverRtl.metadata).titleDir).toBe('auto');
  });

  it('omits titleDir and authorDirs when no dir attribute is set anywhere', async () => {
    const book = await initTestEpub(buildOpf({ titleText: 'Plain Title', creators: [{ name: 'Dave Cramer' }] }));
    const meta = normalizeMetadata(book.metadata);
    expect(meta.titleDir).toBeUndefined();
    expect(meta.authorDirs).toBeUndefined();
  });

  it('preserves sparse per-author authorDirs aligned with authors array', async () => {
    const book = await initTestEpub(
      buildOpf({
        creators: [
          { name: 'Alice' },
          { attrs: 'dir="rtl"', name: 'Dave Cramer' },
        ],
      }),
    );
    const meta = normalizeMetadata(book.metadata);
    expect(meta.authors).toEqual(['Alice', 'Dave Cramer']);
    expect(meta.authorDirs).toEqual([undefined, 'rtl']);
  });
});

describe('spine page-progression-direction and dc:language RTL fallback', () => {
  it('infers rtl when page-progression-direction is omitted or default and primary dc:language is RTL', async () => {
    for (const lang of ['ar', 'ar-EG', 'he', 'fa', 'ur', 'yi', 'ps', 'sd', 'ug', 'dv']) {
      const omitted = await initTestEpub(buildOpf({ languages: [lang] }));
      expect(omitted.dir, `omitted ppd for ${lang}`).toBe('rtl');

      const explicitDefault = await initTestEpub(
        buildOpf({ languages: [lang], spineAttrs: 'page-progression-direction="default"' }),
      );
      expect(explicitDefault.dir, `default ppd for ${lang}`).toBe('rtl');
    }
  });

  it('defaults to ltr for LTR languages when page-progression-direction is omitted or default', async () => {
    const enBook = await initTestEpub(buildOpf({ languages: ['en'] }));
    expect(enBook.dir).toBe('ltr');
  });

  it('respects explicit page-progression-direction="ltr" even with RTL dc:language and "rtl" even with LTR dc:language', async () => {
    const ltrOverride = await initTestEpub(
      buildOpf({ languages: ['ar'], spineAttrs: 'page-progression-direction="ltr"' }),
    );
    expect(ltrOverride.dir).toBe('ltr');

    const rtlOverride = await initTestEpub(
      buildOpf({ languages: ['en'], spineAttrs: 'page-progression-direction="rtl"' }),
    );
    expect(rtlOverride.dir).toBe('rtl');
  });
});

interface StubDomNode {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  hidden: boolean;
  dataset: Record<string, string>;
  attributes: Record<string, string>;
  children: Array<StubDomNode | string>;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  append(...items: Array<StubDomNode | string>): void;
  replaceChildren(...items: Array<StubDomNode | string>): void;
  addEventListener(): void;
}

function installUiStubDocument(): void {
  const makeNode = (tagName: string): StubDomNode => ({
    tagName: tagName.toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    hidden: false,
    dataset: {},
    attributes: {},
    children: [],
    setAttribute(name: string, value: string) {
      this.attributes[name] = value;
    },
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name]! : null;
    },
    removeAttribute(name: string) {
      delete this.attributes[name];
    },
    append(...items: Array<StubDomNode | string>) {
      this.children.push(...items);
    },
    replaceChildren(...items: Array<StubDomNode | string>) {
      this.children = [...items];
    },
    addEventListener() {},
  });

  vi.stubGlobal('document', {
    createElement: (tag: string) => makeNode(tag),
  });
}

describe('UI metadata dir rendering', () => {
  it('sets and clears dir attribute on #page-heading via status-region setHeading', () => {
    installUiStubDocument();
    const status = createStatusRegion();
    const heading = status.pageHeading as unknown as StubDomNode;

    status.setHeading('CSS: הרפתקה חדשה!', 'rtl');
    expect(heading.textContent).toBe('CSS: הרפתקה חדשה!');
    expect(heading.getAttribute('dir')).toBe('rtl');

    status.setHeading('CSS: مغامرة جديدة!', 'auto');
    expect(heading.getAttribute('dir')).toBe('auto');

    status.setHeading('Katha');
    expect(heading.getAttribute('dir')).toBeNull();
  });

  it('applies titleDir to .book-title and per-author dir attributes to .book-author spans in library-view', () => {
    installUiStubDocument();
    const library = createLibraryView({
      onFileSelected: vi.fn(),
      onReadBook: vi.fn(),
      onRemoveBook: vi.fn(),
    });

    library.renderBooks([
      {
        id: 'book-1',
        title: 'CSS: הרפתקה חדשה!',
        titleDir: 'rtl',
        authors: ['Alice', 'Dave Cramer'],
        authorDirs: [undefined, 'rtl'],
        byteSize: 2048,
        fileName: 'rtl.epub',
        addedAt: 1,
        lastOpenedAt: 1,
      },
    ]);

    const root = library.root as unknown as StubDomNode;
    const findAllByClass = (node: StubDomNode, cls: string): StubDomNode[] => {
      const found: StubDomNode[] = [];
      if (node.className.split(/\s+/).includes(cls)) found.push(node);
      for (const child of node.children) {
        if (typeof child !== 'string') found.push(...findAllByClass(child, cls));
      }
      return found;
    };

    const titles = findAllByClass(root, 'book-title');
    expect(titles).toHaveLength(1);
    expect(titles[0]!.getAttribute('dir')).toBe('rtl');

    const authors = findAllByClass(root, 'book-author');
    expect(authors).toHaveLength(2);
    expect(authors[0]!.textContent).toBe('Alice');
    expect(authors[0]!.getAttribute('dir')).toBeNull();
    expect(authors[1]!.textContent).toBe('Dave Cramer');
    expect(authors[1]!.getAttribute('dir')).toBe('rtl');
  });
});

describe('paginator.js RTL bookDir progression', () => {
  it('uses bookDir === "rtl" in #beforeRender for paginated mode without leaking into scrolled mode', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const paginatorSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, 'vendor/foliate-js/paginator.js'),
      'utf8',
    );
    expect(paginatorSrc).toContain("const effectiveRtl = rtl || (!vertical && this.bookDir === 'rtl')");
    expect(paginatorSrc).toContain("this.setAttribute('dir', effectiveRtl ? 'rtl' : 'ltr')");
  });
});
