import { describe, expect, it } from 'vitest';
import type { SectionInfo, TocItem } from './contract';
import {
  buildFallbackSpineToc,
  flattenTocLabels,
  normalizeTocLabel,
  normalizeTocTree,
  TOC_LIMITS,
} from './foliate-toc';
import { parseNav, type FoliateTocItem } from './vendor/foliate-js/epub.js';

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
    const parts: string[] = [];
    const stack: Array<TestElement | TestTextNode> = [this];
    while (stack.length > 0) {
      const current = stack.pop()!;
      if (current instanceof TestTextNode) {
        parts.push(current.nodeValue);
      } else {
        for (let i = current.childNodes.length - 1; i >= 0; i--) {
          stack.push(current.childNodes[i]!);
        }
      }
    }
    return parts.join('');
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
    const stack: TestElement[] = [];
    for (let i = this.children.length - 1; i >= 0; i--) {
      stack.push(this.children[i]!);
    }
    while (stack.length > 0) {
      const child = stack.pop()!;
      if ((ns === '*' || child.namespaceURI === ns) && (localName === '*' || child.localName === localName)) {
        out.push(child);
      }
      for (let i = child.children.length - 1; i >= 0; i--) {
        stack.push(child.children[i]!);
      }
    }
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

  it('handles 15,000 nested <span> elements inside a depth-1 NAV anchor without RangeError and respects bounded limits', () => {
    const buildDeepSpans = (depth: number, leaf: TestElement | string): TestElement => {
      const outer = el('span');
      let current = outer;
      for (let i = 1; i < depth; i++) {
        const next = el('span');
        current.append(next);
        current = next;
      }
      current.append(leaf);
      return outer;
    };

    const deepTextAnchor = el('a', { href: 'deep-text.xhtml' }, [buildDeepSpans(15_000, 'Deep Label')]);
    const deepImgAnchor = el('a', { href: 'deep-img.xhtml', title: 'Fallback Anchor Title' }, [
      buildDeepSpans(15_000, el('img', { src: 'icon.png', alt: 'Unreachable Deep Alt' })),
    ]);
    const mediaPlusDeepSiblingAnchor = el('a', { href: 'mixed-deep.xhtml' }, [
      el('img', { src: 'badge.png', alt: 'Shallow Badge' }),
      buildDeepSpans(15_000, 'Too Deep Text'),
    ]);

    const doc = createNavDocument([
      el('li', {}, [deepTextAnchor]),
      el('li', {}, [deepImgAnchor]),
      el('li', {}, [mediaPlusDeepSiblingAnchor]),
    ]);

    const { toc } = parseNav(doc, (href) => `EPUB/${href}`);
    expect(toc).toHaveLength(3);
    expect(toc?.[0]?.label).toBe('Deep Label');
    // Image at depth 15,000 is beyond NAV_LIMITS.maxDepth (16), so hasNavMediaDescendant returns false
    // and label falls back cleanly to anchor title
    expect(toc?.[1]?.label).toBe('Fallback Anchor Title');
    // Shallow <img> triggers collectNavNodeText, which extracts 'Shallow Badge' and stops descending
    // into the 15,000-deep sibling chain at maxDepth without throwing RangeError
    expect(toc?.[2]?.label).toBe('Shallow Badge');
  });
});

function countTocNodes(items: readonly TocItem[]): number {
  let total = 0;
  for (const item of items) {
    total += 1 + countTocNodes(item.subitems);
  }
  return total;
}

function measureTocDepth(items: readonly TocItem[]): number {
  let max = 0;
  for (const item of items) {
    max = Math.max(max, 1 + measureTocDepth(item.subitems));
  }
  return max;
}

describe('TOC_LIMITS bounds in normalizeTocTree, buildFallbackSpineToc, and flattenTocLabels', () => {
  it('enforces TOC_LIMITS.maxNodes across flat and nested trees in normalizeTocTree', () => {
    const rawItems: FoliateTocItem[] = Array.from({ length: TOC_LIMITS.maxNodes + 250 }, (_, i) => ({
      label: `Chapter ${i + 1}`,
      href: `ch${i + 1}.xhtml`,
      subitems: i < 5 ? [{ label: `Sub ${i + 1}`, href: `ch${i + 1}.xhtml#sub`, subitems: null }] : null,
    }));

    const normalized = normalizeTocTree(rawItems);
    expect(countTocNodes(normalized)).toBe(TOC_LIMITS.maxNodes);
  });

  it('enforces TOC_LIMITS.maxDepth without stack overflow on deeply nested TOC inputs', () => {
    let deepNode: FoliateTocItem = { label: 'Leaf', href: 'leaf.xhtml', subitems: null };
    for (let i = 0; i < 500; i++) {
      deepNode = { label: `Level ${i}`, href: `l${i}.xhtml`, subitems: [deepNode] };
    }

    const normalized = normalizeTocTree([deepNode]);
    expect(measureTocDepth(normalized)).toBe(TOC_LIMITS.maxDepth);

    // Deeply nested empty-label/null-href wrappers must also terminate safely at maxDepth
    let emptyWrapper: FoliateTocItem = { label: 'Hidden Leaf', href: 'hidden.xhtml', subitems: null };
    for (let i = 0; i < 500; i++) {
      emptyWrapper = { label: '   ', href: null, subitems: [emptyWrapper] };
    }
    expect(normalizeTocTree([emptyWrapper])).toEqual([]);
  });

  it('clamps oversized TOC labels safely without splitting UTF-16 surrogate pairs', () => {
    const longAscii = 'A'.repeat(TOC_LIMITS.maxLabelLength + 100);
    expect(normalizeTocLabel(longAscii)).toHaveLength(TOC_LIMITS.maxLabelLength);

    // Place a 2-code-unit emoji right at the maxLabelLength boundary (index 255..256)
    const surrogateBoundary = `${'x'.repeat(TOC_LIMITS.maxLabelLength - 1)}😀tail`;
    const clamped = normalizeTocLabel(surrogateBoundary);
    expect(clamped).toBe('x'.repeat(TOC_LIMITS.maxLabelLength - 1));
    expect(clamped.length).toBe(TOC_LIMITS.maxLabelLength - 1);

    // Fallback href label is also clamped
    const longHref = `chapter/${'a'.repeat(TOC_LIMITS.maxLabelLength + 50)}.xhtml`;
    const normalized = normalizeTocTree([{ label: '', href: longHref, subitems: null }]);
    expect(normalized[0]?.label.length).toBeLessThanOrEqual(TOC_LIMITS.maxLabelLength);
    expect(normalized[0]?.href).toBe(longHref);
  });

  it('bounds buildFallbackSpineToc to TOC_LIMITS.maxNodes and clamps section titles', () => {
    const sections: SectionInfo[] = Array.from({ length: TOC_LIMITS.maxNodes + 100 }, (_, index) => ({
      index,
      id: `ch${index}.xhtml`,
      href: `ch${index}.xhtml`,
      title: index === 0 ? `${'T'.repeat(TOC_LIMITS.maxLabelLength - 1)}😀extra` : `Chapter ${index + 1}`,
      linear: true,
    }));

    const fallback = buildFallbackSpineToc(sections);
    expect(fallback).toHaveLength(TOC_LIMITS.maxNodes);
    expect(fallback[0]?.label).toBe('T'.repeat(TOC_LIMITS.maxLabelLength - 1));
  });

  it('bounds flattenTocLabels against deeply nested and oversized TocItem trees', () => {
    let deep: TocItem = { label: 'Leaf', href: 'leaf.xhtml', subitems: [] };
    for (let i = 0; i < 500; i++) {
      deep = { label: `Level ${i}`, href: `level-${i}.xhtml`, subitems: [deep] };
    }
    const deepMap = flattenTocLabels([deep]);
    expect(deepMap.size).toBe(TOC_LIMITS.maxDepth);
    expect(deepMap.has('leaf.xhtml')).toBe(false);

    const wide: TocItem[] = Array.from({ length: TOC_LIMITS.maxNodes + 200 }, (_, i) => ({
      label: i === 0 ? 'B'.repeat(TOC_LIMITS.maxLabelLength + 50) : `Item ${i}`,
      href: `item-${i}.xhtml`,
      subitems: [],
    }));
    const wideMap = flattenTocLabels(wide);
    expect(wideMap.size).toBe(TOC_LIMITS.maxNodes);
    expect(wideMap.get('item-0.xhtml')?.length).toBe(TOC_LIMITS.maxLabelLength);
  });
});
