import { describe, expect, it } from 'vitest';
import { normalizeTocTree } from './foliate-toc';
import { parseNav } from './vendor/foliate-js/epub.js';

const XHTML_NS = 'http://www.w3.org/1999/xhtml';
const EPUB_NS = 'http://www.idpf.org/2007/ops';
const SVG_NS = 'http://www.w3.org/2000/svg';

class TestTextNode {
  readonly nodeType = 3;
  readonly nodeValue: string;

  constructor(value: string) {
    this.nodeValue = value;
  }

  get textContent(): string {
    return this.nodeValue;
  }
}

class TestElement {
  readonly nodeType = 1;
  readonly localName: string;
  readonly tagName: string;
  readonly namespaceURI: string | null;
  readonly attrs = new Map<string, string>();
  readonly childNodes: Array<TestElement | TestTextNode> = [];

  constructor(tagName: string, attrs: Record<string, string> = {}, namespaceURI: string | null = XHTML_NS) {
    this.tagName = tagName;
    this.localName = tagName.includes(':') ? tagName.split(':')[1]! : tagName;
    this.namespaceURI = namespaceURI;
    for (const [k, v] of Object.entries(attrs)) {
      this.attrs.set(k, v);
    }
  }

  get children(): TestElement[] {
    return this.childNodes.filter((n): n is TestElement => n instanceof TestElement);
  }

  get firstElementChild(): TestElement | null {
    return this.children[0] ?? null;
  }

  get textContent(): string {
    return this.childNodes.map((n) => n.textContent).join('');
  }

  append(...nodes: Array<TestElement | TestTextNode | string>): this {
    for (const node of nodes) {
      if (typeof node === 'string') {
        this.childNodes.push(new TestTextNode(node));
      } else {
        this.childNodes.push(node);
      }
    }
    return this;
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  getAttributeNS(_ns: string, local: string): string | null {
    for (const [k, v] of this.attrs.entries()) {
      if (k === local || k.endsWith(`:${local}`)) {
        return v;
      }
    }
    return null;
  }

  getElementsByTagNameNS(ns: string, localName: string): TestElement[] {
    const out: TestElement[] = [];
    const visit = (el: TestElement): void => {
      for (const child of el.children) {
        if ((ns === '*' || child.namespaceURI === ns) && (localName === '*' || child.localName === localName)) {
          out.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  getElementsByTagName(name: string): TestElement[] {
    return this.getElementsByTagNameNS('*', name);
  }
}

function el(
  tagName: string,
  attrs: Record<string, string> = {},
  children: Array<TestElement | string> = [],
  namespaceURI: string | null = XHTML_NS,
): TestElement {
  return new TestElement(tagName, attrs, namespaceURI).append(...children);
}

function createNavDocument(items: TestElement[]): Document {
  const ol = el('ol', {}, items);
  const nav = el('nav', { 'epub:type': 'toc' }, [ol]);
  const body = el('body', {}, [nav]);
  const html = el('html', {}, [body]);

  return {
    documentElement: html,
    lookupNamespaceURI: (prefix: string | null) => {
      if (prefix === null) return XHTML_NS;
      if (prefix === 'epub') return EPUB_NS;
      return null;
    },
    lookupPrefix: (ns: string) => {
      if (ns === XHTML_NS) return null;
      if (ns === EPUB_NS) return 'epub';
      return null;
    },
    getElementsByTagNameNS: (ns: string, localName: string) => html.getElementsByTagNameNS(ns, localName),
    getElementsByTagName: (name: string) => html.getElementsByTagName(name),
  } as unknown as Document;
}

describe('parseNav accessible label extraction and normalizeTocTree fallbacks', () => {
  it('extracts img alt text for image-only nav links (nav-non-text_img)', () => {
    const doc = createNavDocument([
      el('li', {}, [el('a', { href: 'content_001.xhtml' }, ['Start page'])]),
      el('li', {}, [
        el('a', { href: 'senanque.xhtml' }, [
          '\n  ',
          el('img', { src: 'imgs/senanque.jpg', alt: 'Description of the Abbey of Sénanque' }),
          '\n',
        ]),
      ]),
    ]);

    const { toc } = parseNav(doc, (href) => `EPUB/${href}`);
    expect(toc).toEqual([
      { label: 'Start page', href: 'EPUB/content_001.xhtml', subitems: null },
      { label: 'Description of the Abbey of Sénanque', href: 'EPUB/senanque.xhtml', subitems: null },
    ]);

    expect(normalizeTocTree(toc ?? undefined)).toEqual([
      { label: 'Start page', href: 'EPUB/content_001.xhtml', subitems: [] },
      { label: 'Description of the Abbey of Sénanque', href: 'EPUB/senanque.xhtml', subitems: [] },
    ]);
  });

  it('prefers img alt over img title and anchor title (nav-non-text_img_title)', () => {
    const doc = createNavDocument([
      el('li', {}, [
        el('a', { href: 'senanque.xhtml', title: 'Anchor Title' }, [
          el('img', {
            src: 'imgs/senanque.jpg',
            alt: 'Description of the Abbey of Sénanque',
            title: 'Image of the Abbey',
          }),
        ]),
      ]),
    ]);

    const { toc } = parseNav(doc, (href) => `EPUB/${href}`);
    expect(toc?.[0]?.label).toBe('Description of the Abbey of Sénanque');
  });

  it('falls back from empty or whitespace-only img alt to img title, then anchor title, then href', () => {
    const doc = createNavDocument([
      el('li', {}, [
        el('a', { href: 'ch1.xhtml', title: 'Anchor Title 1' }, [
          el('img', { src: '1.jpg', alt: '   \t\n  ', title: '  Image   Title  ' }),
        ]),
      ]),
      el('li', {}, [
        el('a', { href: 'ch2.xhtml', title: '  Anchor   Title 2  ' }, [
          el('img', { src: '2.jpg', alt: '' }),
        ]),
      ]),
      el('li', {}, [
        el('a', { href: 'ch3.xhtml' }, [
          el('img', { src: '3.jpg', alt: '   ' }),
        ]),
      ]),
    ]);

    const { toc } = parseNav(doc, (href) => `EPUB/${href}`);
    expect(toc?.map((item) => item.label)).toEqual(['Image Title', 'Anchor Title 2', '']);

    const normalized = normalizeTocTree(toc ?? undefined);
    expect(normalized.map((item) => item.label)).toEqual([
      'Image Title',
      'Anchor Title 2',
      'EPUB/ch3.xhtml',
    ]);
  });

  it('extracts SVG title text and ignores SVG desc content', () => {
    const doc = createNavDocument([
      el('li', {}, [
        el('a', { href: 'map.xhtml' }, [
          el(
            'svg',
            {},
            [
              el('title', {}, ['  Abbey\n   Map  '], SVG_NS),
              el('desc', {}, ['Detailed map description'], SVG_NS),
            ],
            SVG_NS,
          ),
        ]),
      ]),
    ]);

    const { toc } = parseNav(doc, (href) => `EPUB/${href}`);
    expect(toc?.[0]?.label).toBe('Abbey Map');
  });

  it('handles mixed text and img children as well as multiple img elements with normalized whitespace', () => {
    const doc = createNavDocument([
      el('li', {}, [
        el('a', { href: 'mixed.xhtml' }, [
          '  Chapter ',
          el('img', { src: 'num.png', alt: '  One\t' }),
          ' — ',
          el('span', {}, ['Introduction']),
        ]),
      ]),
      el('li', {}, [
        el('a', { href: 'multi.xhtml' }, [
          el('img', { src: 'a.png', alt: 'Part 1' }),
          el('img', { src: 'b.png', alt: 'Part 2' }),
        ]),
      ]),
    ]);

    const { toc } = parseNav(doc, (href) => `EPUB/${href}`);
    expect(toc?.map((item) => item.label)).toEqual(['Chapter One — Introduction', 'Part 1 Part 2']);
  });
});
