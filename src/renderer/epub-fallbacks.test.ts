import { afterEach, describe, expect, it, vi } from 'vitest';
import { EPUB } from './vendor/foliate-js/epub.js';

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

  getAttribute(name: string): string | null {
    return this.attributes.find((a) => a.name === name)?.value ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.getAttribute(name) !== null;
  }

  setAttribute(name: string, value: string): void {
    const existing = this.attributes.find((a) => a.name === name);
    if (existing) existing.value = value;
    else this.attributes.push({ name, value });
  }

  getAttributeNS(_ns: string, local: string): string | null {
    return this.attributes.find((a) => a.name.endsWith(`:${local}`) || a.name === local)?.value ?? null;
  }

  setAttributeNS(_ns: string, name: string, value: string): void {
    this.setAttribute(name, value);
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

  querySelectorAll(selector: string): MiniElement[] {
    const found: MiniElement[] = [];
    const visit = (el: MiniElement): void => {
      if (
        (selector === '[src]' && el.getAttribute('src') !== null) ||
        (selector === '[srcset]' && el.getAttribute('srcset') !== null) ||
        (selector === 'link[href]' && el.localName === 'link' && el.getAttribute('href') !== null) ||
        (selector === 'style' && el.localName === 'style') ||
        (selector === '[style]' && el.getAttribute('style') !== null)
      ) {
        found.push(el);
      }
      for (const child of el.children) visit(child);
    };
    visit(this);
    return found;
  }

  serialize(): string {
    const attrs = this.attributes.map((a) => ` ${a.name}="${a.value}"`).join('');
    const inner = this.children.length > 0 ? this.children.map((c) => c.serialize()).join('') : this.textContent;
    return `<${this.nodeName}${attrs}>${inner}</${this.nodeName}>`;
  }
}

class MiniProcessingInstruction {
  readonly nodeType = 7;
  readonly target: string;
  readonly data: string;
  ownerDocument: MiniDocument | null = null;
  nextSibling: MiniProcessingInstruction | MiniElement | null = null;

  constructor(target: string, data: string) {
    this.target = target;
    this.data = data;
  }

  replaceWith(replacement: MiniProcessingInstruction): void {
    const doc = this.ownerDocument;
    if (!doc) return;
    doc.replacePrologNode(this, replacement);
    this.ownerDocument = null;
    this.nextSibling = null;
  }

  serialize(): string {
    return this.data.length > 0 ? `<?${this.target} ${this.data}?>` : `<?${this.target}?>`;
  }
}

class MiniDocument {
  readonly documentElement: MiniElement;
  firstChild: MiniProcessingInstruction | MiniElement;
  private readonly prologNodes: MiniProcessingInstruction[];
  private readonly parserErrorText: string | null;

  constructor(
    root: MiniElement,
    parserErrorText: string | null = null,
    prologNodes: MiniProcessingInstruction[] = [],
  ) {
    this.documentElement = root;
    this.prologNodes = [...prologNodes];
    this.firstChild = root;
    this.parserErrorText = parserErrorText;
    root.parentNode = this;
    const setDoc = (el: MiniElement): void => {
      el.ownerDocument = this;
      for (const child of el.children) {
        child.parentNode = el;
        setDoc(child);
      }
    };
    setDoc(root);
    this.relinkProlog();
  }

  private relinkProlog(): void {
    for (let i = 0; i < this.prologNodes.length; i++) {
      const node = this.prologNodes[i]!;
      node.ownerDocument = this;
      node.nextSibling = i + 1 < this.prologNodes.length ? this.prologNodes[i + 1]! : this.documentElement;
    }
    this.firstChild = this.prologNodes[0] ?? this.documentElement;
  }

  createProcessingInstruction(target: string, data: string): MiniProcessingInstruction {
    const node = new MiniProcessingInstruction(target, data);
    node.ownerDocument = this;
    return node;
  }

  replacePrologNode(oldNode: MiniProcessingInstruction, newNode: MiniProcessingInstruction): void {
    const idx = this.prologNodes.indexOf(oldNode);
    if (idx === -1) return;
    this.prologNodes[idx] = newNode;
    this.relinkProlog();
  }

  serialize(): string {
    const prolog = this.prologNodes.map((n) => n.serialize()).join('');
    return `${prolog}${this.documentElement.serialize()}`;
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

  getElementsByTagName(name: string): MiniElement[] {
    return this.documentElement.getElementsByTagName(name);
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

  querySelector(selector: string): { innerText: string; textContent: string } | null {
    if (selector === 'parsererror' && this.parserErrorText !== null) {
      return { innerText: this.parserErrorText, textContent: this.parserErrorText };
    }
    return null;
  }

  querySelectorAll(selector: string): MiniElement[] {
    return this.documentElement.querySelectorAll(selector);
  }
}

/**
 * Minimal XML parser sufficient for container.xml, content.opf, and test XHTML documents in Node.
 */
function parseMiniXml(xml: string): MiniDocument {
  const prologNodes: MiniProcessingInstruction[] = [];
  const cleaned = xml
    .replace(/<\?([a-zA-Z0-9_:-]+)([\s\S]*?)\?>/g, (_match, target: string, rawData: string) => {
      if (target.toLowerCase() !== 'xml') {
        // XML PIs trim a single leading separator whitespace after the target name in DOM
        const data = rawData.replace(/^[ \t\r\n]/, '');
        prologNodes.push(new MiniProcessingInstruction(target, data));
      }
      return '';
    })
    .trim();
  if (cleaned.includes('<!--MALFORMED-->')) {
    return new MiniDocument(new MiniElement('parsererror', {}, null), 'Opening and ending tag mismatch');
  }

  const tagRegex = /<\/?([a-zA-Z0-9_:-]+)([^>]*?)(\/?)>/g;
  const stack: Array<{ el: MiniElement; prefixes: Map<string, string> }> = [];
  let root: MiniElement | null = null;
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = tagRegex.exec(cleaned)) !== null) {
    const full = match[0]!;
    const tagName = match[1]!;
    const rawAttrs = match[2] ?? '';
    const selfClosing = match[3] === '/';
    const isClosing = full.startsWith('</');

    if (stack.length > 0 && match.index > lastIdx) {
      const text = cleaned.slice(lastIdx, match.index).trim();
      if (text.length > 0) {
        stack[stack.length - 1]!.el.textContent += text;
      }
    }
    lastIdx = tagRegex.lastIndex;

    if (isClosing) {
      stack.pop();
      continue;
    }

    const attrs: Record<string, string> = {};
    const attrRegex = /([a-zA-Z0-9_:-]+)\s*=\s*"([^"]*)"/g;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrRegex.exec(rawAttrs)) !== null) {
      attrs[attrMatch[1]!] = attrMatch[2]!;
    }

    const parentEntry = stack.length > 0 ? stack[stack.length - 1]! : null;
    const prefixes = new Map(parentEntry?.prefixes ?? []);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'xmlns') prefixes.set('', v);
      else if (k.startsWith('xmlns:')) prefixes.set(k.slice(6), v);
    }

    const colonIdx = tagName.indexOf(':');
    const prefix = colonIdx >= 0 ? tagName.slice(0, colonIdx) : '';
    const ns = prefixes.get(prefix) ?? parentEntry?.el.namespaceURI ?? null;
    const el = new MiniElement(tagName, attrs, ns);

    if (parentEntry) {
      parentEntry.el.children.push(el);
    } else {
      root = el;
    }

    if (!selfClosing) {
      stack.push({ el, prefixes });
    }
  }

  if (!root) {
    return new MiniDocument(new MiniElement('parsererror', {}, null), 'Empty document');
  }
  return new MiniDocument(root, null, prologNodes);
}

function stubXmlGlobals(): void {
  vi.stubGlobal(
    'DOMParser',
    class {
      parseFromString(str: string, _type: string): MiniDocument {
        return parseMiniXml(str);
      }
    },
  );
  vi.stubGlobal(
    'XMLSerializer',
    class {
      serializeToString(doc: MiniDocument): string {
        return doc.serialize();
      }
    },
  );
  vi.stubGlobal('ProcessingInstruction', MiniProcessingInstruction);
}

function createMemoryEpubLoader(files: Record<string, string | Uint8Array>) {
  return {
    loadText: async (name: string): Promise<string | null> => {
      const entry = files[name];
      if (entry === undefined) return null;
      return typeof entry === 'string' ? entry : new TextDecoder().decode(entry);
    },
    loadBlob: async (name: string, type?: string): Promise<Blob | null> => {
      const entry = files[name];
      if (entry === undefined) return null;
      if (typeof entry === 'string') {
        return new Blob([entry], type ? { type } : undefined);
      }
      const copy = new Uint8Array(entry.byteLength);
      copy.set(entry);
      return new Blob([copy], type ? { type } : undefined);
    },
    getSize: (name: string): number => {
      const entry = files[name];
      if (entry === undefined) return 0;
      return typeof entry === 'string' ? entry.length : entry.byteLength;
    },
  };
}

const CONTAINER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('EPUB OPF manifest fallbacks and malformed XHTML reporting', () => {
  it('resolves foreign spine items and multi-hop fallback chains to core XHTML items', async () => {
    stubXmlGlobals();

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:fallback-test-1</dc:identifier>
    <dc:title>Fallback Book</dc:title>
  </metadata>
  <manifest>
    <item id="foreign-1" href="ch1.foreign" media-type="application/x-custom+xml" fallback="ch1-xhtml"/>
    <item id="ch1-xhtml" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="hop-1" href="ch2.v1" media-type="application/x-hop1" fallback="hop-2"/>
    <item id="hop-2" href="ch2.v2" media-type="application/x-hop2" fallback="ch2-xhtml"/>
    <item id="ch2-xhtml" href="ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="foreign-1"/>
    <itemref idref="hop-1"/>
  </spine>
</package>`;

    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
        'OEBPS/ch1.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Fallback 1</p></body></html>',
        'OEBPS/ch2.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Multi-hop 2</p></body></html>',
      }),
    ).init();

    expect(book.sections).toHaveLength(2);
    expect(book.sections[0]!.id).toBe('OEBPS/ch1.xhtml');
    expect(book.sections[1]!.id).toBe('OEBPS/ch2.xhtml');
    book.destroy();
  });

  it('resolves unsupported foreign image subresources to their supported manifest fallback', async () => {
    stubXmlGlobals();

    const createdBlobs: Array<{ url: string; blob: Blob }> = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      const url = `blob:fallback-test-${createdBlobs.length}`;
      createdBlobs.push({ url, blob: obj as Blob });
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:fallback-img-1</dc:identifier>
    <dc:title>Foreign Image Book</dc:title>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="img-tiff" href="photo.tif" media-type="image/tiff" fallback="img-png"/>
    <item id="img-png" href="photo.png" media-type="image/png"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
        'OEBPS/ch1.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><img src="photo.tif"/></body></html>',
        'OEBPS/photo.tif': new Uint8Array([0x49, 0x49, 0x2a, 0x00]),
        'OEBPS/photo.png': pngBytes,
      }),
    ).init();

    const chapterUrl = await book.sections[0]!.load();
    expect(chapterUrl).toBe('blob:fallback-test-1');

    // First blob created is the resolved PNG fallback image, not image/tiff
    expect(createdBlobs[0]!.blob.type).toBe('image/png');
    const resolvedBytes = new Uint8Array(await createdBlobs[0]!.blob.arrayBuffer());
    expect(Array.from(resolvedBytes)).toEqual([0x89, 0x50, 0x4e, 0x47]);

    // Chapter HTML references the resolved PNG blob URL
    const chapterText = await createdBlobs[1]!.blob.text();
    expect(chapterText).toContain('src="blob:fallback-test-0"');
    book.destroy();
  });

  it('terminates cleanly on circular and dangling fallback chains without infinite recursion', async () => {
    stubXmlGlobals();

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:fallback-cycle-1</dc:identifier>
    <dc:title>Cycle Book</dc:title>
  </metadata>
  <manifest>
    <item id="cycle-a" href="a.foreign" media-type="application/x-a" fallback="cycle-b"/>
    <item id="cycle-b" href="b.foreign" media-type="application/x-b" fallback="cycle-a"/>
    <item id="dangling" href="d.foreign" media-type="application/x-d" fallback="does-not-exist"/>
  </manifest>
  <spine>
    <itemref idref="cycle-a"/>
    <itemref idref="dangling"/>
  </spine>
</package>`;

    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
      }),
    ).init();

    expect(book.sections).toHaveLength(2);
    expect(book.sections[0]!.id).toBe('OEBPS/a.foreign');
    expect(book.sections[1]!.id).toBe('OEBPS/d.foreign');
    book.destroy();
  });

  it('throws an error on malformed XHTML in Loader.loadReplaced instead of downgrading to text/html', async () => {
    stubXmlGlobals();

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:malformed-xhtml-1</dc:identifier>
    <dc:title>Malformed XHTML Book</dc:title>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
        'OEBPS/ch1.xhtml': '<!--MALFORMED--><html xmlns="http://www.w3.org/1999/xhtml"><body><p>unclosed</body></html>',
      }),
    ).init();

    await expect(book.sections[0]!.load()).rejects.toThrow(/Malformed XHTML in OEBPS\/ch1\.xhtml: Opening and ending tag mismatch/);
    book.destroy();
  });

  it('resolves scripted spine items to non-scripted core fallbacks and falls back to rawItem when none exist', async () => {
    stubXmlGlobals();

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:scripted-fallback-1</dc:identifier>
    <dc:title>Scripted Fallback Book</dc:title>
  </metadata>
  <manifest>
    <item id="scr-1" href="scr1.xhtml" media-type="application/xhtml+xml" properties="scripted" fallback="fb-1"/>
    <item id="fb-1" href="fb1.xhtml" media-type="application/xhtml+xml"/>
    <item id="scr-hop-1" href="hop1.xhtml" media-type="application/xhtml+xml" properties="scripted svg" fallback="scr-hop-2"/>
    <item id="scr-hop-2" href="hop2.xhtml" media-type="application/xhtml+xml" properties="scripted" fallback="fb-2"/>
    <item id="fb-2" href="fb2.xhtml" media-type="application/xhtml+xml"/>
    <item id="scr-only" href="only.xhtml" media-type="application/xhtml+xml" properties="scripted"/>
    <item id="scr-cycle-a" href="cycle-a.xhtml" media-type="application/xhtml+xml" properties="scripted" fallback="scr-cycle-b"/>
    <item id="scr-cycle-b" href="cycle-b.xhtml" media-type="application/xhtml+xml" properties="scripted" fallback="scr-cycle-a"/>
    <item id="plain" href="plain.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="scr-1"/>
    <itemref idref="scr-hop-1"/>
    <itemref idref="scr-only"/>
    <itemref idref="scr-cycle-a"/>
    <itemref idref="plain"/>
  </spine>
</package>`;

    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
      }),
    ).init();

    expect(book.sections).toHaveLength(5);
    expect(book.sections[0]!.id).toBe('OEBPS/fb1.xhtml');
    expect(book.sections[1]!.id).toBe('OEBPS/fb2.xhtml');
    expect(book.sections[2]!.id).toBe('OEBPS/only.xhtml');
    expect(book.sections[3]!.id).toBe('OEBPS/cycle-a.xhtml');
    expect(book.sections[4]!.id).toBe('OEBPS/plain.xhtml');
    book.destroy();
  });

  it('treats image/jxl subresources as supported without falling back', async () => {
    stubXmlGlobals();

    const createdBlobs: Array<{ url: string; blob: Blob }> = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      const url = `blob:jxl-test-${createdBlobs.length}`;
      createdBlobs.push({ url, blob: obj as Blob });
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:jxl-support-1</dc:identifier>
    <dc:title>JXL Book</dc:title>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="img-jxl" href="photo.jxl" media-type="image/jxl" fallback="img-png"/>
    <item id="img-png" href="photo.png" media-type="image/png"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

    const jxlBytes = new Uint8Array([0xff, 0x0a, 0x00, 0x01]);
    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
        'OEBPS/ch1.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><img src="photo.jxl"/></body></html>',
        'OEBPS/photo.jxl': jxlBytes,
        'OEBPS/photo.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      }),
    ).init();

    await book.sections[0]!.load();
    expect(createdBlobs[0]!.blob.type).toBe('image/jxl');
    const resolvedBytes = new Uint8Array(await createdBlobs[0]!.blob.arrayBuffer());
    expect(Array.from(resolvedBytes)).toEqual([0xff, 0x0a, 0x00, 0x01]);
    book.destroy();
  });

  it('resolves unsupported spine MIME to a scripted SVG fallback in pass 2, marks top-level data events, and still prefers non-scripted fallbacks in pass 1', async () => {
    stubXmlGlobals();

    const createdBlobs: Array<{ url: string; blob: Blob }> = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      const url = `blob:scripted-svg-fb-${createdBlobs.length}`;
      createdBlobs.push({ url, blob: obj as Blob });
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:scripted-svg-fallback-1</dc:identifier>
    <dc:title>Scripted SVG Fallback Book</dc:title>
  </metadata>
  <manifest>
    <item id="pdf-to-scripted-svg" href="ch1.pdf" media-type="application/pdf" fallback="scripted-svg"/>
    <item id="scripted-svg" href="fallback.svg" media-type="image/svg+xml" properties="scripted"/>
    <item id="pdf-to-chain" href="ch2.pdf" media-type="application/pdf" fallback="scripted-svg-hop"/>
    <item id="scripted-svg-hop" href="hop.svg" media-type="image/svg+xml" properties="scripted" fallback="clean-xhtml"/>
    <item id="clean-xhtml" href="clean.xhtml" media-type="application/xhtml+xml"/>
    <item id="pdf-to-audio" href="ch3.pdf" media-type="application/pdf" fallback="audio-mp3"/>
    <item id="audio-mp3" href="track.mp3" media-type="audio/mpeg"/>
    <item id="diagram-svg" href="diagram.svg" media-type="image/svg+xml"/>
  </manifest>
  <spine>
    <itemref idref="pdf-to-scripted-svg"/>
    <itemref idref="pdf-to-chain"/>
    <itemref idref="pdf-to-audio"/>
  </spine>
</package>`;

    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
        'OEBPS/ch1.pdf': '%PDF-1.4',
        'OEBPS/fallback.svg':
          '<svg xmlns="http://www.w3.org/2000/svg"><script>window.__pwned = true;</script><rect width="10" height="10"/></svg>',
        'OEBPS/ch2.pdf': '%PDF-1.4',
        'OEBPS/hop.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
        'OEBPS/clean.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><img src="diagram.svg"/></body></html>',
        'OEBPS/ch3.pdf': '%PDF-1.4',
        'OEBPS/track.mp3': new Uint8Array([0x49, 0x44, 0x33, 0x03]),
        'OEBPS/diagram.svg': '<svg xmlns="http://www.w3.org/2000/svg"><rect width="5" height="5"/></svg>',
      }),
    ).init();

    // Pass 2 resolves unsupported application/pdf -> scripted image/svg+xml so section.id matches loaded doc
    expect(book.sections).toHaveLength(3);
    expect(book.sections[0]!.id).toBe('OEBPS/fallback.svg');
    // Pass 1 still prefers non-scripted XHTML when available later in the fallback chain
    expect(book.sections[1]!.id).toBe('OEBPS/clean.xhtml');
    // Unsupported spine item whose fallback is only a resource MIME (audio/mpeg) stays on rawItem
    expect(book.sections[2]!.id).toBe('OEBPS/ch3.pdf');

    const dataEvents: Array<{ name: string; type: unknown; isTopLevel: unknown; writable: boolean | undefined }> = [];
    book.transformTarget.addEventListener('data', (event) => {
      const detail = (event as CustomEvent<Record<string, unknown>>).detail;
      const descriptor = Object.getOwnPropertyDescriptor(detail, 'isTopLevel');
      dataEvents.push({
        name: String(detail.name),
        type: detail.type,
        isTopLevel: detail.isTopLevel,
        writable: descriptor?.writable,
      });
    });

    // Loading section 0 emits top-level data event for the resolved SVG fallback
    await book.sections[0]!.load();
    expect(dataEvents).toEqual([
      {
        name: 'OEBPS/fallback.svg',
        type: 'image/svg+xml',
        isTopLevel: true,
        writable: false,
      },
    ]);

    // Loading section 1 emits isTopLevel: false for embedded diagram.svg subresource and true for clean.xhtml
    dataEvents.length = 0;
    await book.sections[1]!.load();
    expect(dataEvents).toEqual([
      {
        name: 'OEBPS/diagram.svg',
        type: 'image/svg+xml',
        isTopLevel: false,
        writable: false,
      },
      {
        name: 'OEBPS/clean.xhtml',
        type: 'application/xhtml+xml',
        isTopLevel: true,
        writable: false,
      },
    ]);

    // Loading section 2 does NOT fall back to audio/mpeg inside Loader.loadItem for top-level spine load
    dataEvents.length = 0;
    await book.sections[2]!.load();
    expect(dataEvents).toEqual([
      {
        name: 'OEBPS/ch3.pdf',
        type: 'application/pdf',
        isTopLevel: true,
        writable: false,
      },
    ]);

    book.destroy();
  });

  it('retains supported raster image spine items instead of resolving text fallbacks and guards loadDocument', async () => {
    stubXmlGlobals();

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:raster-spine-1</dc:identifier>
    <dc:title>Raster Spine Book</dc:title>
  </metadata>
  <manifest>
    <item id="fb-xhtml" href="fallback.xhtml" media-type="application/xhtml+xml"/>
    <item id="img-png" href="p1.png" media-type="image/png" fallback="fb-xhtml"/>
    <item id="img-jpeg" href="p2.jpeg" media-type="image/jpeg" fallback="fb-xhtml"/>
    <item id="img-jpg" href="p3.jpg" media-type="image/jpg" fallback="fb-xhtml"/>
    <item id="img-gif" href="p4.gif" media-type="image/gif" fallback="fb-xhtml"/>
    <item id="img-webp" href="p5.webp" media-type="image/webp" fallback="fb-xhtml"/>
    <item id="img-avif" href="p6.avif" media-type="image/avif" fallback="fb-xhtml"/>
    <item id="img-jxl" href="p7.jxl" media-type="image/jxl" fallback="fb-xhtml"/>
    <item id="foreign-psd" href="p8.psd" media-type="image/vnd.adobe.photoshop" fallback="fb-xhtml"/>
  </manifest>
  <spine>
    <itemref idref="img-png"/>
    <itemref idref="img-jpeg"/>
    <itemref idref="img-jpg"/>
    <itemref idref="img-gif"/>
    <itemref idref="img-webp"/>
    <itemref idref="img-avif"/>
    <itemref idref="img-jxl"/>
    <itemref idref="foreign-psd"/>
  </spine>
</package>`;

    const loadTextCalls: string[] = [];
    const baseLoader = createMemoryEpubLoader({
      'META-INF/container.xml': CONTAINER_XML,
      'OEBPS/content.opf': opf,
      'OEBPS/fallback.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Fallback text</p></body></html>',
      'OEBPS/p1.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      'OEBPS/p2.jpeg': new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
      'OEBPS/p3.jpg': new Uint8Array([0xff, 0xd8, 0xff, 0xe1]),
      'OEBPS/p4.gif': new Uint8Array([0x47, 0x49, 0x46, 0x38]),
      'OEBPS/p5.webp': new Uint8Array([0x52, 0x49, 0x46, 0x46]),
      'OEBPS/p6.avif': new Uint8Array([0x00, 0x00, 0x00, 0x20]),
      'OEBPS/p7.jxl': new Uint8Array([0xff, 0x0a, 0x00, 0x01]),
    });

    const book = await new EPUB({
      ...baseLoader,
      loadText: async (name: string) => {
        loadTextCalls.push(name);
        return baseLoader.loadText(name);
      },
    }).init();

    // All 7 raster spine MIME types are retained; unsupported PSD still resolves to fallback.xhtml
    expect(book.sections.map((s) => s.id)).toEqual([
      'OEBPS/p1.png',
      'OEBPS/p2.jpeg',
      'OEBPS/p3.jpg',
      'OEBPS/p4.gif',
      'OEBPS/p5.webp',
      'OEBPS/p6.avif',
      'OEBPS/p7.jxl',
      'OEBPS/fallback.xhtml',
    ]);

    // Calling createDocument() / loadDocument() on a raster spine item returns an empty XHTML doc
    // without reading binary bytes via loadText()
    loadTextCalls.length = 0;
    const doc = await book.sections[0]!.createDocument();
    expect(loadTextCalls).toEqual([]);
    expect(doc.documentElement.localName).toBe('html');
    expect(doc.documentElement.namespaceURI).toBe('http://www.w3.org/1999/xhtml');
    expect(doc.querySelector('parsererror')).toBeNull();

    book.destroy();
  });
});

describe('EPUB OPF metadata refines recursion and prefix parsing bounds', () => {
  it('handles self-refining and mutually cyclic <meta refines> without overflowing the stack', async () => {
    stubXmlGlobals();

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:cyclic-refines-1</dc:identifier>
    <dc:title id="self-ref">Cyclic Title</dc:title>
    <dc:language>en</dc:language>
    <meta id="self-ref" refines="#self-ref" property="title-type">main</meta>
    <meta id="cycle-a" property="belongs-to-collection">Cyclic Collection</meta>
    <meta id="cycle-b" refines="#cycle-a" property="collection-type">set</meta>
    <meta id="cycle-a" refines="#cycle-b" property="group-position">2</meta>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
        'OEBPS/ch1.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Hello</p></body></html>',
      }),
    ).init();

    const meta = book.metadata as Record<string, unknown>;
    expect(meta.title).toBe('Cyclic Title');
    expect(meta.language).toBe('en');
    expect((meta.belongsTo as Record<string, unknown> | undefined)?.collection).toBe('Cyclic Collection');
    book.destroy();
  });

  it('bounds duplicate-ID <meta refines> DAGs without exponential blowup', async () => {
    stubXmlGlobals();

    const levels = 20;
    const dagMetas: string[] = [];
    for (let level = 1; level <= levels; level++) {
      dagMetas.push(`<meta id="dag-${level}" refines="#dag-${level - 1}" property="custom:a">a-${level}</meta>`);
      dagMetas.push(`<meta id="dag-${level}" refines="#dag-${level - 1}" property="custom:b">b-${level}</meta>`);
    }

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:dag-refines-1</dc:identifier>
    <dc:title id="dag-0">DAG Title</dc:title>
    <dc:language>en</dc:language>
    ${dagMetas.join('\n    ')}
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

    const start = performance.now();
    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
        'OEBPS/ch1.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Hello</p></body></html>',
      }),
    ).init();
    const elapsedMs = performance.now() - start;

    expect(book.metadata?.title).toBe('DAG Title');
    expect(elapsedMs).toBeLessThan(250);
    book.destroy();
  });

  it('parses long malformed OPF prefix attributes in bounded linear time and caps prefix count', async () => {
    stubXmlGlobals();

    const longMalformedPrefix = 'a: '.repeat(8_000);
    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" prefix="${longMalformedPrefix}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:malformed-prefix-1</dc:identifier>
    <dc:title>Prefix Bound Book</dc:title>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

    const start = performance.now();
    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
        'OEBPS/ch1.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Hello</p></body></html>',
      }),
    ).init();
    const elapsedMs = performance.now() - start;

    expect(book.metadata?.title).toBe('Prefix Bound Book');
    expect(elapsedMs).toBeLessThan(250);
    book.destroy();

    // Verify prefix entry cap (entries beyond 256 are ignored)
    const manyPrefixes = Array.from({ length: 270 }, (_, i) => `p${i}: https://example.org/p${i}/`).join(' ');
    const cappedOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" prefix="${manyPrefixes} rcap: http://www.idpf.org/vocab/rendition/#">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:capped-prefix-1</dc:identifier>
    <dc:title>Capped Prefix Book</dc:title>
    <meta property="rcap:layout">pre-paginated</meta>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

    const cappedBook = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': cappedOpf,
        'OEBPS/ch1.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Hello</p></body></html>',
      }),
    ).init();

    expect(cappedBook.rendition?.layout).toBeUndefined();
    cappedBook.destroy();
  });

  it('does not attach #null or # refinements to elements with missing or empty id attributes', async () => {
    stubXmlGlobals();

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:null-id-refines-1</dc:identifier>
    <dc:title>No Id Title</dc:title>
    <dc:creator id="">Empty Id Author</dc:creator>
    <meta refines="#null" property="file-as">Injected Null Sort</meta>
    <meta refines="#" property="file-as">Injected Empty Sort</meta>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
        'OEBPS/ch1.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Hello</p></body></html>',
      }),
    ).init();

    const meta = book.metadata as Record<string, unknown>;
    expect(meta.title).toBe('No Id Title');
    expect(meta.sortAs).toBeUndefined();
    expect(meta.author).toBe('Empty Id Author');
    book.destroy();
  });

  it('preserves valid EPUB 3 multi-line prefixes, URLs with colons, refinements, and shared acyclic nodes', async () => {
    stubXmlGlobals();

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"
  prefix="
    customr:
      http://www.idpf.org/vocab/rendition/#
    customm:   https://example.org:8443/vocab/
  ">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xml:lang="en">
    <dc:identifier id="uid">urn:uuid:valid-epub3-meta-1</dc:identifier>
    <dc:title id="t-main">The Main Title</dc:title>
    <meta refines="#t-main" property="title-type">main</meta>
    <meta refines="#t-main" property="file-as">Main Title, The</meta>
    <meta refines="#t-main" property="alternate-script" xml:lang="fr">Le Titre Principal</meta>
    <dc:title id="t-sub">A Subtitle</dc:title>
    <meta refines="#t-sub" property="title-type">subtitle</meta>
    <dc:creator id="shared-c">Jane Doe</dc:creator>
    <dc:creator id="shared-c">Author Two</dc:creator>
    <meta refines="#shared-c" property="role" scheme="marc:relators">edt</meta>
    <meta refines="#shared-c" property="file-as">Shared Sort</meta>
    <meta property="customr:layout">pre-paginated</meta>
    <meta property="dcterms:modified">2026-05-01T12:00:00Z</meta>
    <meta id="col1" property="belongs-to-collection">Great Works</meta>
    <meta refines="#col1" property="collection-type">set</meta>
    <meta refines="#col1" property="group-position">3</meta>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
        'OEBPS/ch1.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Hello</p></body></html>',
      }),
    ).init();

    const meta = book.metadata as Record<string, unknown>;
    expect(meta.title).toEqual({ en: 'The Main Title', fr: 'Le Titre Principal' });
    expect(meta.sortAs).toBe('Main Title, The');
    expect(meta.subtitle).toBe('A Subtitle');
    expect(meta.modified).toBe('2026-05-01T12:00:00Z');
    expect(meta.editor).toEqual([
      { name: 'Jane Doe', sortAs: 'Shared Sort', role: 'edt' },
      { name: 'Author Two', sortAs: 'Shared Sort', role: 'edt' },
    ]);
    expect((meta.belongsTo as Record<string, unknown> | undefined)?.collection).toEqual({
      name: 'Great Works',
      position: '3',
    });
    expect(book.rendition?.layout).toBe('pre-paginated');
    book.destroy();
  });
});

describe('EPUB duplicate spine CFI resolution', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('resolves duplicate spine itemref CFIs to their exact spine indices', async () => {
    stubXmlGlobals();

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="pub-id">pkg-spine-duplicate-item-ui</dc:identifier>
    <dc:title>pkg-spine-duplicate-item-ui</dc:title>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="content_001" href="content_001.xhtml" media-type="application/xhtml+xml"/>
    <item id="content_002" href="content_002.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="content_001"/>
    <itemref idref="content_002"/>
    <itemref idref="content_002"/>
    <itemref idref="content_002"/>
  </spine>
</package>`;

    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
        'OEBPS/content_001.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>First</p></body></html>',
        'OEBPS/content_002.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Duplicate</p></body></html>',
      }),
    ).init();

    expect(book.sections).toHaveLength(4);
    expect(book.resolveCFI?.('epubcfi(/6/2!/4/2)')?.index).toBe(0);
    expect(book.resolveCFI?.('epubcfi(/6/4!/4/2)')?.index).toBe(1);
    expect(book.resolveCFI?.('epubcfi(/6/6!/4/2)')?.index).toBe(2);
    expect(book.resolveCFI?.('epubcfi(/6/8!/4/2)')?.index).toBe(3);

    // Round-trip each section's generated base CFI.
    for (let i = 0; i < book.sections.length; i += 1) {
      const sectionCfi = book.sections[i]!.cfi;
      expect(typeof sectionCfi).toBe('string');
      expect(book.resolveCFI?.(sectionCfi!)?.index).toBe(i);
    }

    // Out-of-range and non-spine CFIs return -1.
    expect(book.resolveCFI?.('epubcfi(/6/99!/4/2)')?.index).toBe(-1);
    expect(book.resolveCFI?.('epubcfi(/2/2!/4/2)')?.index).toBe(-1);
    book.destroy();
  });

  it('preserves valid itemref ID assertions and strips bogus non-itemref ID assertions', async () => {
    stubXmlGlobals();

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="pub-id">dup-id-assertions</dc:identifier>
    <dc:title>Duplicate ID Assertions</dc:title>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="content_001" href="content_001.xhtml" media-type="application/xhtml+xml"/>
    <item id="content_002" href="content_002.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="content_001"/>
    <itemref id="dup-1" idref="content_002"/>
    <itemref id="dup-2" idref="content_002"/>
    <itemref id="dup-3" idref="content_002"/>
  </spine>
</package>`;

    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
        'OEBPS/content_001.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>First</p></body></html>',
        'OEBPS/content_002.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Duplicate</p></body></html>',
      }),
    ).init();

    // Valid ID assertion pointing to an <itemref> is kept (not stripped to step /6/4).
    expect(book.resolveCFI?.('epubcfi(/6/4[dup-3]!/4/2)')?.index).toBe(3);

    // Bogus ID assertion pointing to a <manifest> <item> is stripped and retried by step index.
    expect(book.resolveCFI?.('epubcfi(/6/6[content_001]!/4/2)')?.index).toBe(2);
    expect(book.resolveCFI?.('epubcfi(/6/8[content_002]!/4/2)')?.index).toBe(3);
    book.destroy();
  });

  it('resolves duplicate XML-namespaced opf:itemref elements by index', async () => {
    stubXmlGlobals();

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<opf:package xmlns:opf="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id">
  <opf:metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="pub-id">dup-namespaced-opf</dc:identifier>
    <dc:title>Namespaced Duplicate Spine</dc:title>
    <dc:language>en</dc:language>
  </opf:metadata>
  <opf:manifest>
    <opf:item id="content_001" href="content_001.xhtml" media-type="application/xhtml+xml"/>
    <opf:item id="content_002" href="content_002.xhtml" media-type="application/xhtml+xml"/>
  </opf:manifest>
  <opf:spine>
    <opf:itemref idref="content_001"/>
    <opf:itemref id="ns-dup-1" idref="content_002"/>
    <opf:itemref id="ns-dup-2" idref="content_002"/>
    <opf:itemref id="ns-dup-3" idref="content_002"/>
  </opf:spine>
</opf:package>`;

    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
        'OEBPS/content_001.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>First</p></body></html>',
        'OEBPS/content_002.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Duplicate</p></body></html>',
      }),
    ).init();

    expect(book.resolveCFI?.('epubcfi(/6/4!/4/2)')?.index).toBe(1);
    expect(book.resolveCFI?.('epubcfi(/6/6!/4/2)')?.index).toBe(2);
    expect(book.resolveCFI?.('epubcfi(/6/8!/4/2)')?.index).toBe(3);
    expect(book.resolveCFI?.('epubcfi(/6/4[ns-dup-3]!/4/2)')?.index).toBe(3);
    book.destroy();
  });
});

describe('EPUB Loader.replaceCSS linear scanning and single-pass replaceSeries', () => {
  it('completes in under 50 ms on large unclosed space-padded url( payloads, repeated url( tokens, and unclosed comments', async () => {
    stubXmlGlobals();

    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:css-redos-test');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const paddedUnclosed = `url(${' '.repeat(2_000)}`;
    const repeatedUnclosed = ' url(  '.repeat(2_000);
    const unclosedComment = `/* ${'url( '.repeat(500)}`;

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:css-url-redos-1</dc:identifier>
    <dc:title>CSS URL ReDoS Book</dc:title>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="css1" href="hostile.css" media-type="text/css"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

    const hostileCss = [
      `.a { background: ${paddedUnclosed} }`,
      `.b { background: ${repeatedUnclosed} }`,
      `.c { background: ${paddedUnclosed}`,
      unclosedComment,
    ].join('\n');

    const chapterXhtml = `<html xmlns="http://www.w3.org/1999/xhtml">
  <head>
    <link rel="stylesheet" href="hostile.css"/>
    <style>.s1 { background: ${paddedUnclosed} } .s2 { background: ${repeatedUnclosed} }</style>
  </head>
  <body>
    <p style="background: ${paddedUnclosed}">Hostile CSS</p>
  </body>
</html>`;

    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
        'OEBPS/hostile.css': hostileCss,
        'OEBPS/ch1.xhtml': chapterXhtml,
      }),
    ).init();

    const start = performance.now();
    const sectionUrl = await book.sections[0]!.load();
    const elapsedMs = performance.now() - start;

    expect(sectionUrl).toBe('blob:css-redos-test');
    expect(elapsedMs).toBeLessThan(50);
    book.destroy();
  });

  it('rewrites quoted, unquoted, case-insensitive, and escaped local url() assets and @import rules while ignoring comments, strings, and prefixed identifiers', async () => {
    stubXmlGlobals();

    const createdBlobs: Array<{ url: string; blob: Blob }> = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      const url = `blob:css-asset-${createdBlobs.length}`;
      createdBlobs.push({ url, blob: obj as Blob });
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:css-url-rewrite-1</dc:identifier>
    <dc:title>CSS URL Rewrite Book</dc:title>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="css-main" href="styles/main.css" media-type="text/css"/>
    <item id="css-sub" href="styles/sub.css" media-type="text/css"/>
    <item id="css-sub2" href="styles/sub2.css" media-type="text/css"/>
    <item id="img-sq" href="images/single.png" media-type="image/png"/>
    <item id="img-dq" href="images/double.png" media-type="image/png"/>
    <item id="img-uq" href="images/unquoted.png" media-type="image/png"/>
    <item id="img-uc" href="images/upper.png" media-type="image/png"/>
    <item id="img-esc-dq" href="images/it's %22pic%22.png" media-type="image/png"/>
    <item id="img-esc-sq" href="images/it's.png" media-type="image/png"/>
    <item id="img-esc-sp" href="images/my pic.png" media-type="image/png"/>
    <item id="img-after-bad" href="images/after-bad.png" media-type="image/png"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

    const mainCss = [
      `@import "sub.css";`,
      `@import url("sub2.css");`,
      `/* comment should stay untouched: url("../images/single.png") */`,
      `.str1::before { content: "url(../images/double.png)"; }`,
      `.str2::before { content: 'url("../images/unquoted.png")'; }`,
      `.prefixed { background: my-url("../images/single.png"); }`,
      `.sq { background: url('../images/single.png'); }`,
      `.dq { background: url("../images/double.png"); }`,
      `.uq { background: url(  ../images/unquoted.png  ); }`,
      `.uc { background: URL("../images/upper.png"); }`,
      `.esc-dq { background: url("../images/it's \\"pic\\".png"); }`,
      `.esc-sq { background: url('../images/it\\'s.png'); }`,
      `.esc-sp { background: url(../images/my\\ pic.png); }`,
      `.bad-then-good { background: url(a'); background-image: url(../images/after-bad.png); }`,
    ].join('\n');

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
        'OEBPS/ch1.xhtml':
          '<html xmlns="http://www.w3.org/1999/xhtml"><head><link rel="stylesheet" href="styles/main.css"/></head><body><p>Styled</p></body></html>',
        'OEBPS/styles/main.css': mainCss,
        'OEBPS/styles/sub.css': '.sub { color: black; }',
        'OEBPS/styles/sub2.css': '.sub2 { color: gray; }',
        'OEBPS/images/single.png': pngBytes,
        'OEBPS/images/double.png': pngBytes,
        'OEBPS/images/unquoted.png': pngBytes,
        'OEBPS/images/upper.png': pngBytes,
        'OEBPS/images/it\'s "pic".png': pngBytes,
        "OEBPS/images/it's.png": pngBytes,
        'OEBPS/images/my pic.png': pngBytes,
        'OEBPS/images/after-bad.png': pngBytes,
      }),
    ).init();

    await book.sections[0]!.load();

    // Find the rewritten main.css blob (the text/css blob containing .sq)
    let rewrittenMainCss = '';
    for (const entry of createdBlobs) {
      if (entry.blob.type === 'text/css') {
        const text = await entry.blob.text();
        if (text.includes('.sq')) {
          rewrittenMainCss = text;
          break;
        }
      }
    }

    expect(rewrittenMainCss).not.toBe('');

    // Comments, string literals, and identifier-prefixed functions stay untouched
    expect(rewrittenMainCss).toContain('/* comment should stay untouched: url("../images/single.png") */');
    expect(rewrittenMainCss).toContain('content: "url(../images/double.png)";');
    expect(rewrittenMainCss).toContain('content: \'url("../images/unquoted.png")\';');
    expect(rewrittenMainCss).toContain('background: my-url("../images/single.png");');

    // Valid local url() and @import assets rewrite to blob: URLs
    expect(rewrittenMainCss).toMatch(/@import "blob:css-asset-\d+";/);
    expect(rewrittenMainCss).toMatch(/@import url\("blob:css-asset-\d+"\);/);
    expect(rewrittenMainCss).toMatch(/\.sq \{ background: url\("blob:css-asset-\d+"\); \}/);
    expect(rewrittenMainCss).toMatch(/\.dq \{ background: url\("blob:css-asset-\d+"\); \}/);
    expect(rewrittenMainCss).toMatch(/\.uq \{ background: url\("blob:css-asset-\d+"\); \}/);
    expect(rewrittenMainCss).toMatch(/\.uc \{ background: url\("blob:css-asset-\d+"\); \}/);
    expect(rewrittenMainCss).toMatch(/\.esc-dq \{ background: url\("blob:css-asset-\d+"\); \}/);
    expect(rewrittenMainCss).toMatch(/\.esc-sq \{ background: url\("blob:css-asset-\d+"\); \}/);
    expect(rewrittenMainCss).toMatch(/\.esc-sp \{ background: url\("blob:css-asset-\d+"\); \}/);
    expect(rewrittenMainCss).toMatch(/\.bad-then-good \{ background: url\(a'\); background-image: url\("blob:css-asset-\d+"\); \}/);

    book.destroy();
  });
});

describe('EPUB Loader.loadReplaced linear XML PI and srcset scanning', () => {
  it('completes in under 50 ms on 30 KB space-padded XML PI and 30 KB srcset token payloads', async () => {
    stubXmlGlobals();

    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:loader-redos-test');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const paddedPiData = `${' '.repeat(30_000)}data-href="styles/main.css"`;
    const srcsetPayload = 'a  '.repeat(10_000).trimEnd();

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:loader-redos-1</dc:identifier>
    <dc:title>Loader ReDoS Book</dc:title>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="css1" href="styles/main.css" media-type="text/css"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

    const chapterXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<?xml-stylesheet ${paddedPiData}?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <body>
    <img srcset="${srcsetPayload}"/>
  </body>
</html>`;

    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
        'OEBPS/styles/main.css': 'body { color: black; }',
        'OEBPS/ch1.xhtml': chapterXhtml,
      }),
    ).init();

    const start = performance.now();
    const sectionUrl = await book.sections[0]!.load();
    const elapsedMs = performance.now() - start;

    expect(sectionUrl).toBe('blob:loader-redos-test');
    expect(elapsedMs).toBeLessThan(50);
    book.destroy();
  });

  it('rewrites only standalone lowercase XML PI href attributes while leaving data-href, uppercase HREF, nested/unclosed/mismatched quotes, and quoted pseudo-attributes untouched', async () => {
    stubXmlGlobals();

    const createdBlobs: Array<{ url: string; blob: Blob }> = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      const url = `blob:pi-asset-${createdBlobs.length}`;
      createdBlobs.push({ url, blob: obj as Blob });
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:loader-pi-edge-1</dc:identifier>
    <dc:title>Loader XML PI Edge Cases</dc:title>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="css-main" href="styles/main.css" media-type="text/css"/>
    <item id="css-sq" href="styles/single.css" media-type="text/css"/>
    <item id="css-nested" href="styles/it's.css" media-type="text/css"/>
    <item id="css-decoy" href="styles/decoy.css" media-type="text/css"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

    const chapterXhtml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<?xml-stylesheet type="text/css" href="styles/main.css"?>',
      "<?xml-stylesheet type='text/css' href = 'styles/single.css'?>",
      '<?xml-stylesheet type="text/css" href="styles/it\'s.css"?>',
      '<?xml-stylesheet type="text/css" data-href="styles/decoy.css"?>',
      '<?xml-stylesheet type="text/css" HREF="styles/decoy.css"?>',
      '<?xml-stylesheet type="text/css" title="href=\'styles/decoy.css\'" href="styles/main.css"?>',
      '<?xml-stylesheet type="text/css" href="styles/decoy.css?>',
      '<?xml-stylesheet type="text/css" href="styles/decoy.css\'?>',
      '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>XML PI test</p></body></html>',
    ].join('\n');

    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
        'OEBPS/ch1.xhtml': chapterXhtml,
        'OEBPS/styles/main.css': '.main { color: black; }',
        'OEBPS/styles/single.css': '.sq { color: gray; }',
        "OEBPS/styles/it's.css": '.nested { color: navy; }',
        'OEBPS/styles/decoy.css': '.decoy { color: red; }',
      }),
    ).init();

    await book.sections[0]!.load();

    const chapterBlob = createdBlobs.find((entry) => entry.blob.type === 'application/xhtml+xml');
    expect(chapterBlob).toBeDefined();
    const rewrittenChapter = await chapterBlob!.blob.text();

    // Valid standalone lowercase hrefs resolve to blob: URLs
    expect(rewrittenChapter).toMatch(/<\?xml-stylesheet type="text\/css" href="blob:pi-asset-\d+"\?>/);
    expect(rewrittenChapter).toMatch(/<\?xml-stylesheet type='text\/css' href = 'blob:pi-asset-\d+'\?>/);
    expect(rewrittenChapter).toMatch(
      /<\?xml-stylesheet type="text\/css" title="href='styles\/decoy\.css'" href="blob:pi-asset-\d+"\?>/,
    );

    // data-href, uppercase HREF, unclosed quotes, and mismatched quotes stay untouched
    expect(rewrittenChapter).toContain('<?xml-stylesheet type="text/css" data-href="styles/decoy.css"?>');
    expect(rewrittenChapter).toContain('<?xml-stylesheet type="text/css" HREF="styles/decoy.css"?>');
    expect(rewrittenChapter).toContain('<?xml-stylesheet type="text/css" href="styles/decoy.css?>');
    expect(rewrittenChapter).toContain('<?xml-stylesheet type="text/css" href="styles/decoy.css\'?>');

    // Decoy stylesheet was never loaded into a blob; nested-quote stylesheet was loaded
    const cssBlobs = await Promise.all(
      createdBlobs.filter((e) => e.blob.type === 'text/css').map((e) => e.blob.text()),
    );
    expect(cssBlobs.some((css) => css.includes('.decoy'))).toBe(false);
    expect(cssBlobs.some((css) => css.includes('.nested'))).toBe(true);

    book.destroy();
  });

  it('rewrites srcset candidate URLs in one pass while handling data: URIs with commas, trailing commas, and parenthesized descriptors', async () => {
    stubXmlGlobals();

    const createdBlobs: Array<{ url: string; blob: Blob }> = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      const url = `blob:srcset-asset-${createdBlobs.length}`;
      createdBlobs.push({ url, blob: obj as Blob });
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:loader-srcset-edge-1</dc:identifier>
    <dc:title>Loader Srcset Edge Cases</dc:title>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="img-1x" href="images/small.png" media-type="image/png"/>
    <item id="img-2x" href="images/large.png" media-type="image/png"/>
    <item id="img-w" href="images/wide.png" media-type="image/png"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const chapterXhtml = `<html xmlns="http://www.w3.org/1999/xhtml">
  <body>
    <img id="std" srcset="  images/small.png 1x, images/large.png 2x, images/wide.png 640w "/>
    <img id="data" srcset="data:image/png;base64,iVBORw0KGgo= 1x, images/large.png 2x"/>
    <img id="trailing" srcset="images/small.png,,, images/large.png,"/>
    <img id="parens" srcset="images/small.png (foo, bar) 2x, images/wide.png 1x"/>
  </body>
</html>`;

    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
        'OEBPS/ch1.xhtml': chapterXhtml,
        'OEBPS/images/small.png': pngBytes,
        'OEBPS/images/large.png': pngBytes,
        'OEBPS/images/wide.png': pngBytes,
      }),
    ).init();

    await book.sections[0]!.load();

    const chapterBlob = createdBlobs.find((entry) => entry.blob.type === 'application/xhtml+xml');
    expect(chapterBlob).toBeDefined();
    const rewrittenChapter = await chapterBlob!.blob.text();

    // Standard responsive candidates keep surrounding whitespace, commas, and descriptors
    expect(rewrittenChapter).toMatch(
      /id="std" srcset="  blob:srcset-asset-\d+ 1x, blob:srcset-asset-\d+ 2x, blob:srcset-asset-\d+ 640w "/,
    );
    // data: URI with embedded comma stays intact while local sibling candidate resolves
    expect(rewrittenChapter).toMatch(
      /id="data" srcset="data:image\/png;base64,iVBORw0KGgo= 1x, blob:srcset-asset-\d+ 2x"/,
    );
    // Trailing commas without descriptors stay intact
    expect(rewrittenChapter).toMatch(
      /id="trailing" srcset="blob:srcset-asset-\d+,,, blob:srcset-asset-\d+,"/,
    );
    // Parenthesized descriptor containing a comma does not split the candidate
    expect(rewrittenChapter).toMatch(
      /id="parens" srcset="blob:srcset-asset-\d+ \(foo, bar\) 2x, blob:srcset-asset-\d+ 1x"/,
    );

    book.destroy();
  });
});

describe('EPUB manifest href Map indexing (Resources.getItemByHref and Loader.loadHref)', () => {
  it('preserves first-match semantics for duplicate manifest href entries and handles unresolved hrefs', async () => {
    stubXmlGlobals();

    const createdBlobs: Array<{ url: string; blob: Blob }> = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      const url = `blob:href-index-${createdBlobs.length}`;
      createdBlobs.push({ url, blob: obj as Blob });
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:href-dup-1</dc:identifier>
    <dc:title>Duplicate Href Book</dc:title>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="dup-first" href="images/dup.png" media-type="image/png"/>
    <item id="dup-second" href="images/dup.png" media-type="image/jpeg"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const book = await new EPUB(
      createMemoryEpubLoader({
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': opf,
        'OEBPS/ch1.xhtml':
          '<html xmlns="http://www.w3.org/1999/xhtml"><body><img src="images/dup.png"/><img src="images/missing.png"/></body></html>',
        'OEBPS/images/dup.png': pngBytes,
      }),
    ).init();

    const resources = (
      book as unknown as {
        resources: {
          manifest: Array<{ id: string; href: string; mediaType: string }>;
          getItemByHref: (href: string) => { id: string; href: string; mediaType: string } | undefined;
        };
      }
    ).resources;

    // Duplicate href resolves to the first item in document order
    const firstMatch = resources.getItemByHref('OEBPS/images/dup.png');
    expect(firstMatch?.id).toBe('dup-first');
    expect(firstMatch?.mediaType).toBe('image/png');
    expect(resources.getItemByHref('OEBPS/images/missing.png')).toBeUndefined();

    // Chapter loading uses indexed lookup without scanning manifest.find, even for unresolved hrefs
    const findSpy = vi.spyOn(resources.manifest, 'find');
    await book.sections[0]!.load();
    expect(findSpy).not.toHaveBeenCalled();

    // First blob is dup.png using the first manifest item's mediaType (image/png)
    expect(createdBlobs).toHaveLength(2);
    expect(createdBlobs[0]!.blob.type).toBe('image/png');
    const chapterText = await createdBlobs[1]!.blob.text();
    expect(chapterText).toContain('src="blob:href-index-0"');
    expect(chapterText).toContain('src="images/missing.png"');

    book.destroy();
  });

  it('falls back to manifest.find in Loader.loadHref when stub resources lacks getItemByHref', async () => {
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:stub-loader-0');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const epubModule = (await import('./vendor/foliate-js/epub.js')) as unknown as {
      Loader: new (opts: {
        loadText: (name: string) => Promise<string | null>;
        loadBlob: (name: string) => Promise<Blob | null>;
        resources: {
          manifest: Array<{ id: string; href: string; mediaType: string }>;
          resolveFallback: <T>(item: T) => T;
        };
      }) => {
        loadHref: (href: string, base: string) => Promise<string | null>;
      };
    };

    const loader = new epubModule.Loader({
      loadText: async () => null,
      loadBlob: async () => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }),
      resources: {
        manifest: [{ id: 'img-1', href: 'OEBPS/images/pic.png', mediaType: 'image/png' }],
        resolveFallback: (item) => item,
      },
    });

    expect(await loader.loadHref('images/pic.png', 'OEBPS/ch1.xhtml')).toBe('blob:stub-loader-0');
    expect(await loader.loadHref('images/missing.png', 'OEBPS/ch1.xhtml')).toBe('images/missing.png');
  });

  it('loads chapters with thousands of manifest items and relative references in linear time', async () => {
    stubXmlGlobals();

    let blobCounter = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:perf-asset-${blobCounter++}`);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const manifestCount = 3_000;
    const refCount = 3_000;
    const manifestItems: string[] = [];
    for (let i = 0; i < manifestCount; i++) {
      manifestItems.push(`<item id="a${i}" href="assets/item-${i}.png" media-type="image/png"/>`);
    }

    const lastIndex = manifestCount - 1;
    const imgTags: string[] = [];
    for (let i = 0; i < refCount; i++) {
      const target = i % 10 === 0 ? `assets/missing-${i}.png` : `assets/item-${lastIndex - (i % 8)}.png`;
      imgTags.push(`<img src="${target}"/>`);
    }

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:href-perf-1</dc:identifier>
    <dc:title>Large Manifest Book</dc:title>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    ${manifestItems.join('\n    ')}
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

    const files: Record<string, string | Uint8Array> = {
      'META-INF/container.xml': CONTAINER_XML,
      'OEBPS/content.opf': opf,
      'OEBPS/ch1.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml"><body>${imgTags.join('')}</body></html>`,
    };
    const tinyPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    for (let i = 0; i < 8; i++) {
      files[`OEBPS/assets/item-${lastIndex - i}.png`] = tinyPng;
    }

    const book = await new EPUB(createMemoryEpubLoader(files)).init();
    const resources = (
      book as unknown as {
        resources: {
          manifest: Array<{ id: string; href: string }>;
          getItemByHref: (href: string) => { id: string; href: string } | undefined;
        };
      }
    ).resources;

    const findSpy = vi.spyOn(resources.manifest, 'find');
    const start = performance.now();
    const sectionUrl = await book.sections[0]!.load();
    const elapsedMs = performance.now() - start;

    expect(sectionUrl).toMatch(/^blob:perf-asset-\d+$/);
    expect(findSpy).not.toHaveBeenCalled();
    expect(elapsedMs).toBeLessThan(500);
    // Only the 8 distinct resolved assets plus the chapter itself create blobs
    expect(blobCounter).toBe(9);

    book.destroy();
  });
});
