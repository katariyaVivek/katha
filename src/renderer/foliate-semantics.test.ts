import { describe, expect, it } from 'vitest';
import { enhanceDocumentSemantics, extractDocumentHeadings } from './foliate-semantics';
import { normalizePageList } from './foliate-toc';
import { extractSectionSentencesWithLanguageRuns } from './sentence-anchor';

class StubElement {
  readonly localName: string;
  readonly tagName: string;
  textContent = '';
  readonly attrs = new Map<string, string>();
  readonly nsAttrs = new Map<string, string>();
  readonly children: StubElement[] = [];
  parentElement: StubElement | null = null;

  constructor(tag: string, text = '') {
    this.localName = tag.toLowerCase();
    this.tagName = tag.toUpperCase();
    this.textContent = text;
  }

  get id(): string {
    return this.attrs.get('id') ?? '';
  }

  append(...nodes: StubElement[]): void {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
  }

  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? (this.attrs.get(name) ?? null) : null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  getAttributeNS(ns: string, name: string): string | null {
    const key = `${ns}|${name}`;
    return this.nsAttrs.has(key) ? (this.nsAttrs.get(key) ?? null) : null;
  }

  setAttributeNS(ns: string, name: string, value: string): void {
    this.nsAttrs.set(`${ns}|${name}`, value);
  }

  closest(selector: string): StubElement | null {
    const tokens = selector.split(',').map((s) => s.trim());
    let cur: StubElement | null = this;
    while (cur) {
      for (const token of tokens) {
        if (token === '[hidden]' && cur.hasAttribute('hidden')) return cur;
        if (token === '[aria-hidden="true"]' && cur.getAttribute('aria-hidden') === 'true') return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): StubElement[] {
    const out: StubElement[] = [];
    const tokens = selector.split(',').map((s) => s.trim().toLowerCase());
    const matches = (el: StubElement): boolean =>
      tokens.some((token) => {
        if (token === '*') return true;
        if (token === '[role="heading"]') return (el.getAttribute('role') ?? '').toLowerCase() === 'heading';
        return el.localName === token;
      });
    const walk = (node: StubElement): void => {
      for (const child of node.children) {
        if (matches(child)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): StubElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function createStubDoc(root: StubElement): Document {
  return {
    documentElement: root,
    querySelectorAll: (selector: string) => root.querySelectorAll(selector),
    querySelector: (selector: string) => root.querySelector(selector),
    getElementById: (id: string) => {
      if (root.id === id) return root;
      return root.querySelectorAll('*').find((el) => el.id === id) ?? null;
    },
  } as unknown as Document;
}

describe('enhanceDocumentSemantics', () => {
  it('mirrors xml:lang onto lang on root and child elements without inventing root lang', () => {
    const htmlWithXmlLang = new StubElement('html');
    htmlWithXmlLang.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'lang', 'en');
    const body = new StubElement('body');
    const frSpan = new StubElement('span', 'Bonjour');
    frSpan.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'lang', 'fr');
    const deSpan = new StubElement('span', 'Hallo');
    deSpan.setAttribute('xml:lang', 'de');
    const existingSpan = new StubElement('span', 'Hola');
    existingSpan.setAttribute('lang', 'es');
    existingSpan.setAttribute('xml:lang', 'es-MX');

    body.append(frSpan, deSpan, existingSpan);
    htmlWithXmlLang.append(body);

    enhanceDocumentSemantics(createStubDoc(htmlWithXmlLang));

    expect(htmlWithXmlLang.getAttribute('lang')).toBe('en');
    expect(frSpan.getAttribute('lang')).toBe('fr');
    expect(deSpan.getAttribute('lang')).toBe('de');
    expect(existingSpan.getAttribute('lang')).toBe('es');

    // Content document without lang or xml:lang must not receive an implicit lang attribute
    const bareHtml = new StubElement('html');
    bareHtml.append(new StubElement('body'));
    enhanceDocumentSemantics(createStubDoc(bareHtml));
    expect(bareHtml.getAttribute('lang')).toBeNull();
  });

  it('links <figure> <figcaption> to non-decorative <img> via aria-describedby and skips decorative images', () => {
    const html = new StubElement('html');
    const figure = new StubElement('figure');
    const img = new StubElement('img');
    img.setAttribute('alt', 'Harbor map');
    img.setAttribute('aria-describedby', 'long-desc');
    const decorative = new StubElement('img');
    decorative.setAttribute('alt', '');
    const caption = new StubElement('figcaption', 'Figure 1: Outer harbor');
    figure.append(img, decorative, caption);
    html.append(figure);

    enhanceDocumentSemantics(createStubDoc(html));

    expect(caption.getAttribute('id')).toBe('katha-figcaption-0');
    expect(img.getAttribute('aria-describedby')).toBe('long-desc katha-figcaption-0');
    expect(decorative.getAttribute('aria-describedby')).toBeNull();
  });

  it('exposes role="img" on titled inline <svg> and role="doc-pagebreak" on epub:type="pagebreak"', () => {
    const html = new StubElement('html');
    const svg = new StubElement('svg');
    svg.append(new StubElement('title', 'Compass rose'));
    const hiddenSvg = new StubElement('svg');
    hiddenSvg.setAttribute('aria-hidden', 'true');
    hiddenSvg.append(new StubElement('title', 'Decorative'));

    const pagebreak = new StubElement('span');
    pagebreak.setAttributeNS('http://www.idpf.org/2007/ops', 'type', 'pagebreak');
    pagebreak.setAttribute('title', '42');

    html.append(svg, hiddenSvg, pagebreak);

    enhanceDocumentSemantics(createStubDoc(html));

    expect(svg.getAttribute('role')).toBe('img');
    expect(hiddenSvg.getAttribute('role')).toBeNull();
    expect(pagebreak.getAttribute('role')).toBe('doc-pagebreak');
    expect(pagebreak.getAttribute('aria-label')).toBe('Page 42');
  });
});

describe('extractDocumentHeadings', () => {
  it('extracts visible h1-h6 and role="heading" elements in order and skips hidden/empty headings', () => {
    const html = new StubElement('html');
    const body = new StubElement('body');
    const h1 = new StubElement('h1', '  Chapter One  ');
    h1.setAttribute('id', 'ch1');
    const hiddenH2 = new StubElement('h2', 'Hidden section');
    hiddenH2.setAttribute('hidden', '');
    const ariaHiddenH2 = new StubElement('h2', 'Aria hidden');
    ariaHiddenH2.setAttribute('aria-hidden', 'true');
    const emptyH2 = new StubElement('h2', '   ');
    const roleH3 = new StubElement('div', 'Subtopic');
    roleH3.setAttribute('role', 'heading');
    roleH3.setAttribute('aria-level', '3');

    body.append(h1, hiddenH2, ariaHiddenH2, emptyH2, roleH3);
    html.append(body);

    const headings = extractDocumentHeadings(createStubDoc(html), 2);
    expect(headings).toEqual([
      { id: 'ch1', sectionIndex: 2, level: 1, text: 'Chapter One', indexInSection: 0 },
      { id: 's2-h1', sectionIndex: 2, level: 3, text: 'Subtopic', indexInSection: 1 },
    ]);
  });
});

describe('normalizePageList', () => {
  it('normalizes flat and nested page-list entries and skips invalid items', () => {
    const pages = normalizePageList([
      { label: '  iv ', href: 'OEBPS/preface.xhtml#p-iv' },
      { label: '', href: 'OEBPS/ch1.xhtml#empty' },
      { label: '1', href: null },
      {
        label: '1',
        href: 'OEBPS/ch1.xhtml#p1',
        subitems: [{ label: '2', href: 'OEBPS/ch1.xhtml#p2' }],
      },
    ]);

    expect(pages).toEqual([
      { label: 'iv', href: 'OEBPS/preface.xhtml#p-iv' },
      { label: '1', href: 'OEBPS/ch1.xhtml#p1' },
      { label: '2', href: 'OEBPS/ch1.xhtml#p2' },
    ]);
  });
});

describe('extractSectionSentencesWithLanguageRuns', () => {
  it('splits mixed-language passages so speech switches language with exact offsets', () => {
    const text = 'She greeted him. Bonjour, mon ami! Then she whispered Guten Morgen.';
    const frStart = text.indexOf('Bonjour');
    const frEnd = text.indexOf('!') + 1;
    const deStart = text.indexOf('Guten');
    const deEnd = text.length;

    const sentences = extractSectionSentencesWithLanguageRuns(0, text, 0, 'en', [
      { startOffset: 0, endOffset: frStart, language: 'en' },
      { startOffset: frStart, endOffset: frEnd, language: 'fr' },
      { startOffset: frEnd, endOffset: deStart, language: 'en' },
      { startOffset: deStart, endOffset: deEnd, language: 'de' },
    ]);

    expect(sentences.map((s) => ({ text: s.text, language: s.language }))).toEqual([
      { text: 'She greeted him.', language: 'en' },
      { text: 'Bonjour, mon ami!', language: 'fr' },
      { text: 'Then she whispered', language: 'en' },
      { text: 'Guten Morgen.', language: 'de' },
    ]);
    for (const s of sentences) {
      expect(text.slice(s.startOffset, s.endOffset)).toBe(s.text);
    }
  });
});
