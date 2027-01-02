import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertStrictEpubCsp, scanEpubContentForThreats } from '../../test/security/contract';
import {
  attachSecurityTransforms,
  isUnsafeUri,
  MalformedXhtmlError,
  MAX_SANITIZE_DOM_DEPTH,
  parseAllowedExternalAnchorUri,
  sanitizeCss,
  sanitizeMarkupDocument,
  sanitizeSrcset,
  STRICT_EPUB_CSP,
} from './sanitizer';

interface FakeAttr {
  name: string;
  localName: string;
  value: string;
}

interface FakeNode {
  readonly nodeType: number;
  readonly nodeName: string;
  nodeValue: string | null;
  parentNode: FakeNode | FakeElement | FakeDocument | null;
  nextSibling: FakeNode | FakeElement | null;
}

class FakeProcessingInstruction implements FakeNode {
  readonly nodeType = 7;
  readonly nodeName: string;
  nodeValue: string | null;
  parentNode: FakeNode | FakeElement | FakeDocument | null = null;
  nextSibling: FakeNode | FakeElement | null = null;

  constructor(target: string, data: string) {
    this.nodeName = target;
    this.nodeValue = data;
  }

  serialize(): string {
    return `<?${this.nodeName} ${this.nodeValue ?? ''}?>`;
  }
}

class FakeComment implements FakeNode {
  readonly nodeType = 8;
  readonly nodeName = '#comment';
  nodeValue: string | null;
  parentNode: FakeNode | FakeElement | FakeDocument | null = null;
  nextSibling: FakeNode | FakeElement | null = null;

  constructor(data: string) {
    this.nodeValue = data;
  }

  serialize(): string {
    return `<!--${this.nodeValue ?? ''}-->`;
  }
}

class FakeElement {
  readonly nodeType = 1;
  readonly nodeName: string;
  readonly localName: string;
  readonly tagName: string;
  readonly namespaceURI: string | null;
  readonly attributes: FakeAttr[] = [];
  readonly children: FakeElement[] = [];
  readonly childNodes: Array<FakeElement | FakeProcessingInstruction | FakeComment> = [];
  parentNode: FakeElement | FakeDocument | null = null;
  nextSibling: FakeNode | FakeElement | null = null;
  textContent: string | null;

  constructor(
    tagName: string,
    attrs: Record<string, string> = {},
    options: { textContent?: string | null; namespaceURI?: string | null } = {},
  ) {
    this.nodeName = tagName;
    this.localName = tagName;
    this.tagName = tagName;
    this.namespaceURI = options.namespaceURI === undefined ? 'http://www.w3.org/1999/xhtml' : options.namespaceURI;
    this.textContent = options.textContent ?? null;
    for (const [name, value] of Object.entries(attrs)) {
      const localName = name.includes(':') ? name.split(':')[1]! : name;
      this.attributes.push({ name, localName, value });
    }
  }

  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  appendChild<T extends FakeElement | FakeProcessingInstruction | FakeComment>(child: T): T {
    child.parentNode = this;
    this.childNodes.push(child);
    if (child instanceof FakeElement) {
      this.children.push(child);
    }
    return child;
  }

  insertBefore(newChild: FakeElement, refChild: FakeElement | null): FakeElement {
    newChild.parentNode = this;
    if (!refChild) {
      this.children.push(newChild);
      this.childNodes.push(newChild);
      return newChild;
    }
    const idx = this.children.indexOf(refChild);
    if (idx === -1) {
      this.children.push(newChild);
    } else {
      this.children.splice(idx, 0, newChild);
    }
    const nodeIdx = this.childNodes.indexOf(refChild);
    if (nodeIdx === -1) {
      this.childNodes.push(newChild);
    } else {
      this.childNodes.splice(nodeIdx, 0, newChild);
    }
    return newChild;
  }

  removeChild<T extends FakeElement | FakeProcessingInstruction | FakeComment>(child: T): T {
    const nodeIdx = this.childNodes.indexOf(child);
    if (nodeIdx !== -1) {
      this.childNodes.splice(nodeIdx, 1);
      child.parentNode = null;
    }
    if (child instanceof FakeElement) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
    }
    return child;
  }

  getAttribute(name: string): string | null {
    const lower = name.toLowerCase();
    return this.attributes.find((a) => a.name.toLowerCase() === lower)?.value ?? null;
  }

  getAttributeNS(_ns: string, localName: string): string | null {
    const lower = localName.toLowerCase();
    return this.attributes.find((a) => a.localName.toLowerCase() === lower)?.value ?? null;
  }

  setAttribute(name: string, value: string): void {
    const existing = this.attributes.find((a) => a.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      existing.value = value;
    } else {
      const localName = name.includes(':') ? name.split(':')[1]! : name;
      this.attributes.push({ name, localName, value });
    }
  }

  removeAttributeNode(attr: FakeAttr): void {
    const idx = this.attributes.indexOf(attr);
    if (idx !== -1) {
      this.attributes.splice(idx, 1);
    }
  }

  get outerHTML(): string {
    const attrsStr = this.attributes.map((a) => ` ${a.name}="${a.value}"`).join('');
    const inner =
      this.childNodes.length > 0
        ? this.childNodes
            .map((c) => (c instanceof FakeElement ? c.outerHTML : c.serialize()))
            .join('')
        : (this.textContent ?? '');
    return `<${this.localName}${attrsStr}>${inner}</${this.localName}>`;
  }
}

class FakeDocument {
  documentElement: FakeElement;
  head: FakeElement | null;
  readonly topNodes: Array<FakeProcessingInstruction | FakeComment | FakeElement> = [];
  private readonly hasParserError: boolean;

  constructor(
    root: FakeElement,
    head: FakeElement | null = null,
    options: {
      processingInstructions?: FakeProcessingInstruction[];
      topComments?: FakeComment[];
      trailingComments?: FakeComment[];
      hasParserError?: boolean;
    } = {},
  ) {
    this.documentElement = root;
    this.head = head;
    this.hasParserError = options.hasParserError ?? false;
    for (const pi of options.processingInstructions ?? []) {
      pi.parentNode = this;
      this.topNodes.push(pi);
    }
    for (const comment of options.topComments ?? []) {
      comment.parentNode = this;
      this.topNodes.push(comment);
    }
    root.parentNode = this;
    this.topNodes.push(root);
    for (const comment of options.trailingComments ?? []) {
      comment.parentNode = this;
      this.topNodes.push(comment);
    }
    this.syncSiblings();
  }

  private syncSiblings(): void {
    for (let i = 0; i < this.topNodes.length; i++) {
      this.topNodes[i]!.nextSibling = this.topNodes[i + 1] ?? null;
    }
  }

  get firstChild(): FakeProcessingInstruction | FakeComment | FakeElement | null {
    return this.topNodes[0] ?? null;
  }

  removeChild(
    node: FakeProcessingInstruction | FakeComment | FakeElement,
  ): FakeProcessingInstruction | FakeComment | FakeElement {
    const idx = this.topNodes.indexOf(node);
    if (idx !== -1) {
      this.topNodes.splice(idx, 1);
      node.parentNode = null;
      node.nextSibling = null;
      this.syncSiblings();
    }
    return node;
  }

  replaceChild(newChild: FakeElement, oldChild: FakeElement): FakeElement {
    const idx = this.topNodes.indexOf(oldChild);
    if (idx !== -1) {
      this.topNodes.splice(idx, 1, newChild);
    } else {
      this.topNodes.push(newChild);
    }
    oldChild.parentNode = null;
    newChild.parentNode = this;
    if (this.documentElement === oldChild) {
      this.documentElement = newChild;
    }
    this.syncSiblings();
    return oldChild;
  }

  serialize(): string {
    return this.topNodes
      .map((node) => (node instanceof FakeElement ? node.outerHTML : node.serialize()))
      .join('');
  }

  createElementNS(ns: string, tagName: string): FakeElement {
    return new FakeElement(tagName, {}, { namespaceURI: ns });
  }

  getElementsByTagNameNS(_ns: string, tagName: string): FakeElement[] {
    const found: FakeElement[] = [];
    const visit = (el: FakeElement): void => {
      if (el.localName.toLowerCase() === tagName.toLowerCase()) {
        found.push(el);
      }
      for (const child of el.children) visit(child);
    };
    visit(this.documentElement);
    return found;
  }

  querySelector(selector: string): FakeElement | null {
    if (selector === 'parsererror') {
      return this.hasParserError
        ? new FakeElement('parsererror', {}, { textContent: this.documentElement.textContent ?? 'XML parse error' })
        : null;
    }
    if (selector === 'head') return this.head;
    return null;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('EPUB sanitizer, per-document CSP, and adapter isolation', () => {
  it('defines a STRICT_EPUB_CSP that passes assertStrictEpubCsp', () => {
    expect(() => assertStrictEpubCsp(STRICT_EPUB_CSP)).not.toThrow();
    expect(STRICT_EPUB_CSP).toContain("script-src 'none'");
    expect(STRICT_EPUB_CSP).toContain("connect-src 'none'");
    expect(STRICT_EPUB_CSP).toContain('img-src blob: data:');
    expect(STRICT_EPUB_CSP).toContain('style-src blob:');
    expect(STRICT_EPUB_CSP).not.toContain("'unsafe-inline'");
    expect(STRICT_EPUB_CSP).toContain('font-src blob: data:');
    expect(STRICT_EPUB_CSP).toContain('media-src blob:');
  });

  it('flags dangerous and remote URIs while permitting local paths, blob:, and safe raster data: URIs', () => {
    expect(isUnsafeUri('javascript:alert(1)')).toBe(true);
    expect(isUnsafeUri('  JaVaScRiPt:void(0)')).toBe(true);
    expect(isUnsafeUri('vbscript:msgbox(1)')).toBe(true);
    expect(isUnsafeUri('https://evil.example/tracker.png')).toBe(true);
    expect(isUnsafeUri('http://evil.example/style.css')).toBe(true);
    expect(isUnsafeUri('//evil.example/font.woff2')).toBe(true);
    expect(isUnsafeUri('\\\\evil.example/font.woff2')).toBe(true);
    expect(isUnsafeUri('/\\evil.example/font.woff2')).toBe(true);
    expect(isUnsafeUri('\\/evil.example/font.woff2')).toBe(true);
    expect(isUnsafeUri('  /\\evil.example/tracker.png')).toBe(true);
    expect(isUnsafeUri('ws://evil.example/socket')).toBe(true);
    expect(isUnsafeUri('wss://evil.example/socket')).toBe(true);
    expect(isUnsafeUri('data:text/html,<script>alert(1)</script>')).toBe(true);
    expect(isUnsafeUri('data:image/svg+xml;base64,PHN2Zz4=')).toBe(true);
    expect(isUnsafeUri('mailto:reader@evil.example')).toBe(true);
    expect(isUnsafeUri('m\tailto:reader@evil.example')).toBe(true);
    expect(isUnsafeUri('tel:+15551234567')).toBe(true);
    expect(isUnsafeUri('ftp://evil.example/pub/file.txt')).toBe(true);
    expect(isUnsafeUri('file:///etc/passwd')).toBe(true);
    expect(isUnsafeUri('filesystem:https://evil.example/temporary/file.txt')).toBe(true);
    expect(isUnsafeUri('ms-msdt:/id%20PCWDiagnostic')).toBe(true);
    expect(isUnsafeUri('view-source:https://evil.example/')).toBe(true);
    expect(isUnsafeUri('custom-app://launch?token=1')).toBe(true);
    expect(isUnsafeUri('app.v2+custom://open')).toBe(true);

    expect(isUnsafeUri('chapter2.xhtml#sec1')).toBe(false);
    expect(isUnsafeUri('/chapter2.xhtml#sec1')).toBe(false);
    expect(isUnsafeUri('../images/cover.png')).toBe(false);
    expect(isUnsafeUri('./notes:appendix.xhtml')).toBe(false);
    expect(isUnsafeUri('chapters/part:1.xhtml')).toBe(false);
    expect(isUnsafeUri('#footnote-1')).toBe(false);
    expect(isUnsafeUri('#note:1')).toBe(false);
    expect(isUnsafeUri('blob:http://localhost:4173/1234-5678')).toBe(false);
    expect(isUnsafeUri('data:image/png;base64,iVBORw0KGgo=')).toBe(false);
    expect(isUnsafeUri('data:image/jpeg;base64,/9j/4AAQ=')).toBe(false);
    expect(isUnsafeUri('data:image/gif;base64,R0lGODlhAQABAAAAACw=')).toBe(false);
    expect(isUnsafeUri('data:image/webp;base64,UklGRh4=')).toBe(false);
  });

  it('validates allowed external anchor URIs strictly for http:, https:, and mailto:', () => {
    expect(parseAllowedExternalAnchorUri('https://www.w3.org/TR/epub-rs-33/#sec-epub-rs-external-links')).toEqual({
      url: 'https://www.w3.org/TR/epub-rs-33/#sec-epub-rs-external-links',
      kind: 'web',
    });
    expect(parseAllowedExternalAnchorUri('  http://example.org/docs  ')).toEqual({
      url: 'http://example.org/docs',
      kind: 'web',
    });
    expect(parseAllowedExternalAnchorUri('mailto:public-epub-wg@w3.org')).toEqual({
      url: 'mailto:public-epub-wg@w3.org',
      kind: 'email',
    });
    expect(parseAllowedExternalAnchorUri('MAILTO:author@example.org?subject=Hello')).toEqual({
      url: 'MAILTO:author@example.org?subject=Hello',
      kind: 'email',
    });

    // Rejects obfuscated schemes, empty mailto, malformed URLs, protocol-relative URLs, relative paths, and disallowed schemes
    expect(parseAllowedExternalAnchorUri('')).toBeNull();
    expect(parseAllowedExternalAnchorUri('mailto:')).toBeNull();
    expect(parseAllowedExternalAnchorUri('mailto:   ')).toBeNull();
    expect(parseAllowedExternalAnchorUri('m\tailto:obf@evil.example')).toBeNull();
    expect(parseAllowedExternalAnchorUri('ht\ttps://evil.example')).toBeNull();
    expect(parseAllowedExternalAnchorUri('https://')).toBeNull();
    expect(parseAllowedExternalAnchorUri('https:example.org')).toBeNull();
    expect(parseAllowedExternalAnchorUri('//evil.example/page')).toBeNull();
    expect(parseAllowedExternalAnchorUri('javascript:alert(1)')).toBeNull();
    expect(parseAllowedExternalAnchorUri('vbscript:msgbox(1)')).toBeNull();
    expect(parseAllowedExternalAnchorUri('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(parseAllowedExternalAnchorUri('ftp://evil.example/file.zip')).toBeNull();
    expect(parseAllowedExternalAnchorUri('file:///etc/passwd')).toBeNull();
    expect(parseAllowedExternalAnchorUri('tel:+15551234567')).toBeNull();
    expect(parseAllowedExternalAnchorUri('ms-msdt:/id%20PCWDiagnostic')).toBeNull();
    expect(parseAllowedExternalAnchorUri('custom-app://open?id=1')).toBeNull();
    expect(parseAllowedExternalAnchorUri('chapter2.xhtml#sec1')).toBeNull();
    expect(parseAllowedExternalAnchorUri('#footnote-1')).toBeNull();
  });

  it('sanitizes srcset candidate lists by stripping remote, non-allowlisted scheme, and executable data: candidates', () => {
    expect(sanitizeSrcset('cover-1x.webp 1x, https://evil.example/cover-2x.webp 2x')).toBe('cover-1x.webp 1x');
    expect(sanitizeSrcset('https://evil.example/a.png 1x, //evil.example/b.png 2x')).toBe('');
    expect(
      sanitizeSrcset('cover-1x.png 1x, \\\\evil.example/a.png 2x, /\\evil.example/b.png 3x, \\/evil.example/c.png 4x'),
    ).toBe('cover-1x.png 1x');
    expect(
      sanitizeSrcset(
        'data:image/png;base64,iVBORw0KGgo= 1x, data:image/svg+xml;base64,PHN2Zz4= 2x',
      ),
    ).toBe('data:image/png;base64,iVBORw0KGgo= 1x');
    expect(
      sanitizeSrcset(
        'mailto:a@evil.example 1x, tel:+15551234 1.5x, ftp://evil.example/a.png 2x, file:///etc/passwd 3x, filesystem:https://evil.example/x 4x, ms-msdt:/id 5x, view-source:https://evil.example/ 6x, custom-app://img 7x, local-2x.png 2x',
      ),
    ).toBe('local-2x.png 2x');
  });

  it('blocks trailing-comma data: URI smuggling in srcset per WHATWG HTML 4.8.4.2.1', () => {
    expect(
      sanitizeSrcset('data:image/png;base64,AAAA, https://evil.example/smuggled.png 2x'),
    ).toBe('data:image/png;base64,AAAA');
    expect(
      sanitizeSrcset('data:image/png;base64,AAAA, http://evil.example/smuggled.png 2x'),
    ).toBe('data:image/png;base64,AAAA');
    expect(
      sanitizeSrcset('data:image/png;base64,AAAA, //evil.example/smuggled.png 2x'),
    ).toBe('data:image/png;base64,AAAA');
    expect(
      sanitizeSrcset('data:image/png;base64,AAAA, data:image/svg+xml;base64,PHN2Zz4= 2x'),
    ).toBe('data:image/png;base64,AAAA');
    // Multiple consecutive trailing commas on a URL token
    expect(
      sanitizeSrcset('data:image/png;base64,AAAA,, https://evil.example/a.png 2x, local.png 3x'),
    ).toBe('data:image/png;base64,AAAA, local.png 3x');
    expect(
      sanitizeSrcset('data:image/webp;base64,AAAA,,,\t\n\f\r https://evil.example/b.png 100w'),
    ).toBe('data:image/webp;base64,AAAA');
    // Trailing comma followed by another safe candidate preserves both
    expect(
      sanitizeSrcset('data:image/png;base64,AAAA, local-2x.png 2x'),
    ).toBe('data:image/png;base64,AAAA, local-2x.png 2x');
  });

  it('validates srcset width (w) and pixel-density (x) descriptors and handles parenthesized tokens', () => {
    // Valid w and x descriptors with local paths, blob:, and safe raster data: URIs
    expect(
      sanitizeSrcset(
        'local-400.jpg 400w, blob:http://localhost/img 1.5x, data:image/png;base64,AAAA .5x, local-sci.png 2e0x, local-plain.png',
      ),
    ).toBe(
      'local-400.jpg 400w, blob:http://localhost/img 1.5x, data:image/png;base64,AAAA .5x, local-sci.png 2e0x, local-plain.png',
    );
    // ASCII whitespace characters (\t, \n, \f, \r, space)
    expect(
      sanitizeSrcset('\tlocal-1.png\n100w\f,\r local-2.png\t2.5x '),
    ).toBe('local-1.png 100w, local-2.png 2.5x');
    // Drops invalid descriptors: multiple tokens, zero/negative values, wrong case, obsolete h, malformed floats, non-descriptor text
    expect(
      sanitizeSrcset(
        [
          'a.png 100w 2x',
          'b.png 1x 2x',
          'c.png 0w',
          'd.png -100w',
          'e.png 0x',
          'f.png 0.0x',
          'g.png -1.5x',
          'h.png 100W',
          'i.png 2X',
          'j.png 100h',
          'k.png 1.x',
          'l.png +1x',
          'm.png 1e500x',
          'n.png 1e-500x',
          'o.png bogus',
          'p.png https://evil.example/in-desc.png',
          'ok.png 320w',
        ].join(', '),
      ),
    ).toBe('ok.png 320w');
    // Parenthesized descriptors containing commas are tokenized per WHATWG and rejected as invalid descriptors
    expect(
      sanitizeSrcset('a.png (foo, https://evil.example/inside-parens.png) 1x, ok.png 2x'),
    ).toBe('ok.png 2x');
    expect(
      sanitizeSrcset('a.png (foo,bar), ok.png 100w'),
    ).toBe('ok.png 100w');
    expect(
      sanitizeSrcset('a.png (unclosed, https://evil.example/unclosed.png'),
    ).toBe('');
  });

  it('sanitizes CSS @import and url(...) remote/dangerous references while preserving blob: and safe raster data:', () => {
    const hostileCss = `
      @import url("http://evil.example/import.css");
      @import "https://evil.example/other.css";
      @import url("ftp://evil.example/sheet.css");
      @import "file:///etc/passwd";
      @font-face { font-family: "EvilFont"; src: url("//evil.example/font.woff2"); }
      .bg { background-image: url("https://evil.example/pixel.png"); }
      .mailto { background-image: url("mailto:reader@evil.example"); }
      .tel { background-image: url("tel:+15551234567"); }
      .fs { background-image: url("filesystem:https://evil.example/a.png"); }
      .msdt { background-image: url("ms-msdt:/id"); }
      .vs { background-image: url("view-source:https://evil.example/"); }
      .custom { background-image: url("custom-app://open"); }
      .ok { background-image: url("blob:http://localhost:4173/abc"); }
      .rel { background-image: url("images/local.png"); }
      .raster { background-image: url("data:image/png;base64,iVBORw0KGgo="); }
    `;
    const cleaned = sanitizeCss(hostileCss);
    expect(scanEpubContentForThreats(cleaned)).toEqual([]);
    expect(cleaned).not.toMatch(/mailto:|tel:|ftp:|file:|filesystem:|ms-msdt:|view-source:|custom-app:/i);
    expect(cleaned).toContain('blob:http://localhost:4173/abc');
    expect(cleaned).toContain('images/local.png');
    expect(cleaned).toContain('data:image/png;base64,iVBORw0KGgo=');
  });

  it('neutralizes all 11 CSS bypass vectors (comments, escapes, continuations, image-set, src, expression, mXSS)', () => {
    const bypassVectors: ReadonlyArray<{ name: string; input: string; forbidden: RegExp }> = [
      {
        name: '1. CSS comment between @import and URL',
        input: '@import/*comment*/"https://evil.example/1.css";',
        forbidden: /evil\.example/i,
      },
      {
        name: '2. CSS comment inside url()',
        input: '.a { background: url(/*comment*/"https://evil.example/2.png"); }',
        forbidden: /evil\.example/i,
      },
      {
        name: '3. Unicode hex escape in @import keyword',
        input: '@\\69 mport "https://evil.example/3.css";',
        forbidden: /evil\.example/i,
      },
      {
        name: '4. Unicode hex escape in url() function name',
        input: '.a { background: \\75\\72\\6c("https://evil.example/4.png"); }',
        forbidden: /evil\.example/i,
      },
      {
        name: '5. Unicode hex escape in URI scheme',
        input: '.a { background: url("h\\74\\74 ps://evil.example/5.png"); }',
        forbidden: /evil\.example/i,
      },
      {
        name: '6. Backslash-newline continuation inside @import URL',
        input: '@import "ht\\\ntps://evil.example/6.css";',
        forbidden: /evil\.example/i,
      },
      {
        name: '7. Backslash-newline continuation inside url()',
        input: '.a { background: url("https:\\\r\n//evil.example/7.png"); }',
        forbidden: /evil\.example/i,
      },
      {
        name: '8. Bare quoted string URL inside image-set()',
        input: '.a { background: image-set("https://evil.example/8.png" 1x); }',
        forbidden: /evil\.example/i,
      },
      {
        name: '9. Bare quoted string URL inside -webkit-image-set()',
        input: ".a { background: -webkit-image-set('https://evil.example/9.png' 1x); }",
        forbidden: /evil\.example/i,
      },
      {
        name: '10. Bare quoted string URL inside src()',
        input: '.a { background: src("https://evil.example/10.png"); }',
        forbidden: /evil\.example/i,
      },
      {
        name: '11. Escaped expression() and split </style @import mXSS',
        input: '</st@import "https://evil.example/11.css";yle> .a { width: \\65xpression(alert(1)); }',
        forbidden: /evil\.example|<\/style|expression\s*\(/i,
      },
    ];

    for (const vector of bypassVectors) {
      const cleaned = sanitizeCss(vector.input);
      expect(cleaned, `Failed vector: ${vector.name}`).not.toMatch(vector.forbidden);
    }

    // Replaced @import uses /* stripped */ placeholder instead of empty string
    const mxssCleaned = sanitizeCss('</st@import "https://evil.example/x.css";yle>');
    expect(mxssCleaned).toContain('/* stripped */');
    expect(mxssCleaned.toLowerCase()).not.toContain('</style');

    // Unclosed trailing CSS comment is replaced with a single space
    expect(sanitizeCss('body { color: red; }/* unclosed trailing comment')).toBe('body { color: red; } ');

    // Mixed image-set preserves safe local options while dropping remote ones
    expect(
      sanitizeCss('.hero { background: image-set("https://evil.example/r.png" 1x, "local.png" type("image/png") 2x); }'),
    ).toBe('.hero { background: image-set("local.png" type("image/png") 2x); }');

    // Preserves valid CSS strings containing literal /* and escaped quotes \"
    const validStrings = '.note::before { content: "/* keep \\"this\\" literal */"; }';
    expect(sanitizeCss(validStrings)).toBe(validStrings);
  });

  it('prevents unquoted CSS hex escapes and continuations from synthesizing comments or quotes while preserving valid escaped selectors', () => {
    const synthesisVectors: ReadonlyArray<{ name: string; input: string }> = [
      {
        name: 'hex-escaped leading slash before * in @import',
        input: '@import \\2f *x*/ "https://evil.example/hex-slash-import.css";',
      },
      {
        name: 'hex-escaped asterisk after / in @import',
        input: '@import /\\2a x*/ "https://evil.example/hex-star-import.css";',
      },
      {
        name: 'hex-escaped leading slash before * inside url()',
        input: '.a { background: url(\\2f *x*/ "https://evil.example/hex-slash-url.png"); }',
      },
      {
        name: 'hex-escaped asterisk after / inside url()',
        input: '.a { background: url(/\\2a x*/ "https://evil.example/hex-star-url.png"); }',
      },
      {
        name: 'backslash-newline continuation synthesizing comment in @import',
        input: '@import /\\\n*x*/ "https://evil.example/nl-comment-import.css";',
      },
      {
        name: 'backslash-CRLF continuation synthesizing comment in @import',
        input: '@import /\\\r\n*x*/ "https://evil.example/crlf-comment-import.css";',
      },
      {
        name: 'backslash-newline continuation synthesizing comment inside url()',
        input: '.a { background: url(/\\\n*x*/ "https://evil.example/nl-comment-url.png"); }',
      },
      {
        name: 'unquoted \\22 before continuation-synthesized comment in @import',
        input: '.a { x: \\22 } @import /\\\n*x*/ "https://evil.example/unquoted-quote-import.css";',
      },
      {
        name: 'unquoted \\22 before continuation-synthesized comment inside url()',
        input: '.a { x: \\22 } .b { background: url(/\\\n*x*/ "https://evil.example/unquoted-quote-url.png"); }',
      },
      {
        name: 'unquoted url() with hex-escaped scheme delimiters',
        input: '.a { background: url(https\\3a\\2f\\2f evil.example/unquoted-hex-url.png); }',
      },
      {
        name: 'hex-escaped image-set() hyphen keyword',
        input: '.a { background: image\\2d set("https://evil.example/hex-imgset.png" 1x); }',
      },
    ];

    for (const vector of synthesisVectors) {
      const cleaned = sanitizeCss(vector.input);
      expect(cleaned, `Failed vector: ${vector.name}`).not.toMatch(/evil\.example/i);
      expect(cleaned, `Synthesized comment survived: ${vector.name}`).not.toContain('/*x*/');
    }

    // Unquoted \22 stays escaped instead of decoding into a literal string delimiter
    const unquotedQuote = sanitizeCss('.a { x: \\22 ; }');
    expect(unquotedQuote).toBe('.a { x: \\22 ; }');

    // Valid escaped class selectors such as .w-1\2f 2 stay syntactically valid
    const escapedSelector = '.w-1\\2f 2 { width: 50%; }';
    expect(sanitizeCss(escapedSelector)).toBe(escapedSelector);
  });

  it('decodes single-character escaped hyphens and underscores in CSS identifiers while preserving punctuation escapes', () => {
    const escapedImageSetVectors: ReadonlyArray<{ name: string; input: string }> = [
      {
        name: 'image\\-set() with remote HTTPS URL',
        input: '.a { background-image: image\\-set("https://evil.example/escaped-1.png" 1x); }',
      },
      {
        name: '\\-webkit\\-image\\-set() with single-quoted remote HTTPS URL',
        input: ".a { background-image: \\-webkit\\-image\\-set('https://evil.example/escaped-2.png' 1x); }",
      },
      {
        name: '-webkit\\-image\\-set() with remote HTTPS URL',
        input: '.a { background-image: -webkit\\-image\\-set("https://evil.example/escaped-3.png" 1x); }',
      },
      {
        name: 'image\\-set() with data:image/svg+xml URI',
        input: '.a { background-image: image\\-set("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\'/>" 1x); }',
      },
      {
        name: '\\-webkit\\-image\\-set() with data:image/svg+xml URI',
        input: ".a { background-image: \\-webkit\\-image\\-set('data:image/svg+xml,<svg/>' 1x); }",
      },
    ];

    for (const vector of escapedImageSetVectors) {
      const cleaned = sanitizeCss(vector.input);
      expect(cleaned, `Failed vector: ${vector.name}`).not.toMatch(/evil\.example/i);
      expect(cleaned, `Failed vector: ${vector.name}`).not.toMatch(/data:\s*image\/svg\+xml/i);
      expect(cleaned, `Expected neutralized value for: ${vector.name}`).toContain('background-image: none;');
    }

    // Mixed local and remote candidates in escaped image-set() keep safe local candidates and drop remote ones
    expect(
      sanitizeCss(
        '.hero { background: image\\-set("https://evil.example/r.png" 1x, "local.png" type("image/png") 2x); }',
      ),
    ).toBe('.hero { background: image-set("local.png" type("image/png") 2x); }');

    expect(
      sanitizeCss(
        ".hero { background: \\-webkit\\-image\\-set('local.webp' 1x, 'data:image/svg+xml,<svg/>' 2x); }",
      ),
    ).toBe(".hero { background: -webkit-image-set('local.webp' 1x); }");

    // Underscore single-character escapes outside quotes unescape cleanly
    expect(sanitizeCss('.foo\\_bar { color: red; }')).toBe('.foo_bar { color: red; }');

    // Escaped punctuation outside quotes (such as \/, \*, \", \\) remains escaped
    expect(sanitizeCss('.w-1\\/2 { width: 50%; }')).toBe('.w-1\\/2 { width: 50%; }');
    expect(sanitizeCss('.a { x: \\" ; }')).toBe('.a { x: \\" ; }');
    expect(sanitizeCss('.a { content: "keep \\"quoted\\" \\\\ slash"; }')).toBe(
      '.a { content: "keep \\"quoted\\" \\\\ slash"; }',
    );
  });

  it('neutralizes unclosed EOF CSS tokens (@import, url(), image-set(), -webkit-image-set(), src()) including trailing backslashes', () => {
    const eofVectors: ReadonlyArray<{ name: string; input: string; expected: string }> = [
      {
        name: 'unclosed double-quoted @import at EOF',
        input: '@import "https://evil.example/eof-dq.css',
        expected: '/* stripped */',
      },
      {
        name: 'unclosed single-quoted @import at EOF',
        input: "@import 'https://evil.example/eof-sq.css",
        expected: '/* stripped */',
      },
      {
        name: 'unclosed @import with trailing lone backslash at EOF',
        input: '@import "https://evil.example/eof-bs.css\\',
        expected: '/* stripped */',
      },
      {
        name: 'unclosed @import url("...") at EOF',
        input: '@import url("https://evil.example/eof-url-dq.css',
        expected: '/* stripped */',
      },
      {
        name: "unclosed @import url('...') with trailing backslash at EOF",
        input: "@import url('https://evil.example/eof-url-sq.css\\",
        expected: '/* stripped */',
      },
      {
        name: 'unclosed unquoted @import url(...) at EOF',
        input: '@import url(https://evil.example/eof-url-unq.css',
        expected: '/* stripped */',
      },
      {
        name: 'unclosed @import with data:image/svg+xml at EOF',
        input: '@import url("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\'/>',
        expected: '/* stripped */',
      },
      {
        name: 'unclosed double-quoted url() at EOF',
        input: '.a { background: url("https://evil.example/eof-bg.png',
        expected: '.a { background: none',
      },
      {
        name: 'unclosed single-quoted url() with trailing backslash at EOF',
        input: ".a { background: url('https://evil.example/eof-bg-bs.png\\",
        expected: '.a { background: none',
      },
      {
        name: 'unclosed unquoted url() at EOF',
        input: '.a { background: url(https://evil.example/eof-unq.png',
        expected: '.a { background: none',
      },
      {
        name: 'unclosed url() with data:image/svg+xml at EOF',
        input: '.a { background: url("data:image/svg+xml;base64,PHN2Zz4=',
        expected: '.a { background: none',
      },
      {
        name: 'unclosed image-set() with unclosed double-quoted remote URL at EOF',
        input: '.a { background: image-set("https://evil.example/eof-is.png',
        expected: '.a { background: none',
      },
      {
        name: 'unclosed image-set() with trailing lone backslash at EOF',
        input: '.a { background: image-set("https://evil.example/eof-is-bs.png\\',
        expected: '.a { background: none',
      },
      {
        name: 'unclosed image-set() with unquoted url() at EOF',
        input: '.a { background: image-set(url(https://evil.example/eof-is-url.png',
        expected: '.a { background: none',
      },
      {
        name: 'unclosed -webkit-image-set() with data:image/svg+xml at EOF',
        input: ".a { background: -webkit-image-set('data:image/svg+xml,<svg/>",
        expected: '.a { background: none',
      },
      {
        name: 'unclosed src() with unclosed remote string at EOF',
        input: '.a { background: src("https://evil.example/eof-src.png',
        expected: '.a { background: none',
      },
      {
        name: 'unclosed src() with trailing lone backslash at EOF',
        input: '.a { background: src("https://evil.example/eof-src-bs.png\\',
        expected: '.a { background: none',
      },
      {
        name: 'unclosed src() with data:image/svg+xml at EOF',
        input: ".a { background: src('data:image/svg+xml;base64,PHN2Zz4=",
        expected: '.a { background: none',
      },
    ];

    for (const vector of eofVectors) {
      const cleaned = sanitizeCss(vector.input);
      expect(cleaned, `Failed EOF vector: ${vector.name}`).toBe(vector.expected);
      expect(cleaned, `Residual threat in: ${vector.name}`).not.toMatch(/evil\.example|image\/svg\+xml/i);
    }

    // Mixed image-set keeps safe local candidate while dropping unclosed EOF remote candidate
    expect(
      sanitizeCss('.a { background: image-set("local.png" 1x, "https://evil.example/eof.png\\'),
    ).toBe('.a { background: image-set("local.png" 1x)');
  });

  it('neutralizes quote-desync CSS bypass payloads while preserving literal CSS strings', () => {
    // 5 verified quote-desync bypass vectors
    const fiveVectors: ReadonlyArray<{ name: string; input: string; expected: string }> = [
      {
        name: '1. quoted remote url() after content: "url("',
        input: `.a::before { content: "url("; } .b { background-image: url('https://evil.example/1.png'); }`,
        expected: `.a::before { content: "url("; } .b { background-image: none; }`,
      },
      {
        name: '2. unquoted remote url() after content: "url("',
        input: `.a::before { content: "url("; } .b { background-image: url(https://evil.example/2.png); }`,
        expected: `.a::before { content: "url("; } .b { background-image: none; }`,
      },
      {
        name: '3. @font-face remote url() after content: "url("',
        input: `.a::before { content: "url("; } @font-face { font-family: "F"; src: url('https://evil.example/3.woff2'); }`,
        expected: `.a::before { content: "url("; } @font-face { font-family: "F"; src: none; }`,
      },
      {
        name: '4. remote image-set() after content: "src("',
        input: `.a::before { content: "src("; } .b { background-image: image-set('https://evil.example/4.png' 1x); }`,
        expected: `.a::before { content: "src("; } .b { background-image: none; }`,
      },
      {
        name: '5. data:image/svg+xml background URI after content: "url("',
        input: `.a::before { content: "url("; } .b { background-image: url('data:image/svg+xml;base64,PHN2Zz4='); }`,
        expected: `.a::before { content: "url("; } .b { background-image: none; }`,
      },
    ];

    for (const v of fiveVectors) {
      const cleaned = sanitizeCss(v.input);
      expect(cleaned, v.name).toBe(v.expected);
      expect(cleaned, v.name).not.toMatch(/evil\.example|image\/svg\+xml/i);
    }

    // Single-quoted string desync variants (surviving Loader.replaceCSS)
    expect(
      sanitizeCss(`.a::before { content: 'url('; } .b { background-image: url("https://evil.example/sq.png"); }`),
    ).toBe(`.a::before { content: 'url('; } .b { background-image: none; }`);
    expect(
      sanitizeCss(`.a::before { content: 'src('; } .b { background-image: -webkit-image-set("https://evil.example/sq-wk.png" 1x); }`),
    ).toBe(`.a::before { content: 'src('; } .b { background-image: none; }`);

    // Escaped quotes and trailing escaped backslashes inside strings
    expect(
      sanitizeCss(`.a::before { content: "escaped \\" url("; } .b { background: url('https://evil.example/esc1.png'); }`),
    ).toBe(`.a::before { content: "escaped \\" url("; } .b { background: none; }`);
    expect(
      sanitizeCss(`.a::before { content: "url(\\\\"; } .b { background: url('https://evil.example/esc2.png'); }`),
    ).toBe(`.a::before { content: "url(\\\\"; } .b { background: none; }`);

    // Escaped quote outside strings must not open a fake string and hide following url()
    expect(
      sanitizeCss(`.a { x: \\" ; } .b { background: url('https://evil.example/out-esc.png'); }`),
    ).toBe(`.a { x: \\" ; } .b { background: none; }`);

    // Unclosed strings terminated at unescaped newlines (\n, \r, \f)
    for (const nl of ['\n', '\r', '\f']) {
      const cleaned = sanitizeCss(
        `.a::before { content: "url(${nl}.b { background: url('https://evil.example/nl.png'); }`,
      );
      expect(cleaned).toBe(`.a::before { content: "url(${nl}.b { background: none; }`);
      expect(cleaned).not.toMatch(/evil\.example/i);
    }

    // @import inside a CSS string is preserved verbatim while a following real @import is stripped
    expect(
      sanitizeCss(`.a::before { content: "@import \\"https://evil.example/literal.css\\";"; } @import "https://evil.example/real.css";`),
    ).toBe(`.a::before { content: "@import \\"https://evil.example/literal.css\\";"; } /* stripped */`);
    expect(
      sanitizeCss(`.a::before { content: "@import "; } @import url('https://evil.example/real2.css');`),
    ).toBe(`.a::before { content: "@import "; } /* stripped */`);
    // Semicolon inside @import quoted URL does not truncate the stripped rule
    expect(sanitizeCss(`@import "https://evil.example/a;b.css"; .ok { color: red; }`)).toBe(
      `/* stripped */ .ok { color: red; }`,
    );

    // expression() inside a CSS string is preserved verbatim while a following real expression() is neutralized
    expect(
      sanitizeCss(`.a::before { content: "expression(1)"; } .b { width: expression(alert(1)); }`),
    ).toBe(`.a::before { content: "expression(1)"; } .b { width: none; }`);
    expect(
      sanitizeCss(`.a::before { content: "expression("; } .b { width: expression(alert(1)); }`),
    ).toBe(`.a::before { content: "expression("; } .b { width: none; }`);

    // Valid CSS content strings alongside local relative, blob:, and safe raster data: URIs remain intact
    const validCss =
      '.note::before { content: "url(keep) src(keep) @import expression(1)"; } ' +
      '.img { background-image: url("images/local.png"); } ' +
      '.blob { background-image: url("blob:http://localhost:4173/safe"); } ' +
      '.png { background-image: url("data:image/png;base64,iVBORw0KGgo="); }';
    expect(sanitizeCss(validCss)).toBe(validCss);
  });

  it('terminates unquoted CSS url(...) and bad-url tokens at the first unescaped ) per CSS Syntax Level 3', () => {
    const vectors: ReadonlyArray<{ name: string; input: string; expected: string }> = [
      {
        name: 'unquoted single-quote url(a\') before remote url()',
        input: ".a { background: url(a'); background-image: url(https://evil.example/unq-1.png); }",
        expected: '.a { background: none; background-image: none; }',
      },
      {
        name: 'unquoted double-quote url(a") before quoted remote url()',
        input: '.a { background: url(a"); background-image: url("https://evil.example/unq-2.png"); }',
        expected: '.a { background: none; background-image: none; }',
      },
      {
        name: 'unquoted nested-paren url(a(b) before remote url()',
        input: '.a { background: url(a(b); background-image: url(https://evil.example/unq-3.png); }',
        expected: '.a { background: none; background-image: none; }',
      },
      {
        name: 'unquoted url(a\') before data:image/svg+xml url()',
        input: ".a { background: url(a'); background-image: url(\"data:image/svg+xml;base64,PHN2Zz4=\"); }",
        expected: '.a { background: none; background-image: none; }',
      },
      {
        name: 'unquoted url(a\') before image-set()',
        input: ".a { background: url(a'); } .b { background: image-set(\"https://evil.example/is.png\" 1x); }",
        expected: '.a { background: none; } .b { background: none; }',
      },
      {
        name: 'unquoted url(a\') before -webkit-image-set()',
        input: ".a { background: url(a'); } .b { background: -webkit-image-set('https://evil.example/wis.png' 1x); }",
        expected: '.a { background: none; } .b { background: none; }',
      },
      {
        name: 'unquoted url(a\') before src()',
        input: ".a { background: url(a'); } .b { background: src(\"https://evil.example/src.png\"); }",
        expected: '.a { background: none; } .b { background: none; }',
      },
      {
        name: 'unquoted url(a\') before @import',
        input: ".a { background: url(a'); } @import \"https://evil.example/imp.css\";",
        expected: '.a { background: none; } /* stripped */',
      },
      {
        name: 'unquoted url(a\') inside @import before following rule',
        input: "@import url(a'); .b { background: url(https://evil.example/after-imp.png); }",
        expected: '/* stripped */ .b { background: none; }',
      },
      {
        name: 'unquoted url(a\') before expression()',
        input: ".a { background: url(a'); width: expression(alert(1)); }",
        expected: '.a { background: none; width: none; }',
      },
      {
        name: 'hex-escaped \\75\\72\\6c(a\') before remote url() and comment',
        input: ".a { background: \\75\\72\\6c(a'); background-image: url(/*c*/\"https://evil.example/hex.png\"); }",
        expected: '.a { background: none; background-image: none; }',
      },
      {
        name: 'nested image-set(url(a\') 1x, remote 2x)',
        input: ".a { background: image-set(url(a') 1x, \"https://evil.example/nested.png\" 2x); }",
        expected: '.a { background: none; }',
      },
      {
        name: 'nested image-set(url(a\') 1x, local 2x) drops bad-url and preserves safe option',
        input: ".a { background: image-set(url(a') 1x, \"images/local.png\" 2x); }",
        expected: '.a { background: image-set("images/local.png" 2x); }',
      },
      {
        name: 'backslash-LF before ) in unquoted url(a\'\\\\\\n) does not swallow closing )',
        input: ".a { background: url(a'\\\n); background-image: url(https://evil.example/bs-lf.png); }",
        expected: '.a { background: none; background-image: none; }',
      },
      {
        name: 'backslash-CRLF before ) in unquoted url(a\'\\\\\\r\\n) does not swallow closing )',
        input: ".a { background: url(a'\\\r\n); background-image: url(https://evil.example/bs-crlf.png); }",
        expected: '.a { background: none; background-image: none; }',
      },
      {
        name: 'leading comment inside url(/*comment*/"https://evil.example/a.png")',
        input: '.a { background: url(/*comment*/"https://evil.example/a.png"); }',
        expected: '.a { background: none; }',
      },
      {
        name: 'leading comment before unquoted bad-url url(/*comment*/a\')',
        input: ".a { background: url(/*comment*/a'); background-image: url(https://evil.example/c-bad.png); }",
        expected: '.a { background: none; background-image: none; }',
      },
      {
        name: 'unclosed unquoted url(a\' at EOF terminates cleanly without infinite loop',
        input: ".a { background: url(a'",
        expected: '.a { background: none',
      },
      {
        name: 'unclosed unquoted url(a\'\\ with trailing backslash at EOF terminates cleanly',
        input: ".a { background: url(a'\\",
        expected: '.a { background: none',
      },
      {
        name: 'unquoted url(a\') before -epub-* property still normalizes the following property',
        input: ".a { background: url(a'); -epub-writing-mode: vertical-rl; }",
        expected: '.a { background: none; writing-mode: vertical-rl; }',
      },
    ];

    for (const v of vectors) {
      const cleaned = sanitizeCss(v.input);
      expect(cleaned, v.name).toBe(v.expected);
      expect(cleaned, v.name).not.toMatch(/evil\.example|image\/svg\+xml|expression\s*\(/i);
    }

    // Valid unquoted URLs, escaped parens, quoted URLs, raster data:, blob:, literal comments, and -epub-* remain intact
    const validCss =
      '.a { background-image: url(images/cover.png); } ' +
      '.b { background-image: url(images/cover\\(1\\).png); } ' +
      '.c { background-image: url("images/cover.png"); } ' +
      '.d { background-image: url("blob:http://localhost:4173/safe"); } ' +
      '.e { background-image: url("data:image/png;base64,iVBORw0KGgo="); } ' +
      '.f::before { content: "/* literal */"; } ' +
      '.g { -epub-hyphens: auto; }';
    expect(sanitizeCss(validCss)).toBe(
      '.a { background-image: url(images/cover.png); } ' +
        '.b { background-image: url(images/cover\\(1\\).png); } ' +
        '.c { background-image: url("images/cover.png"); } ' +
        '.d { background-image: url("blob:http://localhost:4173/safe"); } ' +
        '.e { background-image: url("data:image/png;base64,iVBORw0KGgo="); } ' +
        '.f::before { content: "/* literal */"; } ' +
        '.g { hyphens: auto; }',
    );
  });

  it('rejects CSS var(), env(), attr(), and escaped variants inside image-set(), -webkit-image-set(), src(), and image()', () => {
    const blockedVectors: ReadonlyArray<{ name: string; input: string; expected: string }> = [
      {
        name: 'var(--u) inside image-set()',
        input: ':root { --u: "https://evil.example/a.png"; } .a { background-image: image-set(var(--u) 1x); }',
        expected: ':root { --u: "https://evil.example/a.png"; } .a { background-image: none; }',
      },
      {
        name: 'var(--u) with SVG data URI inside image-set()',
        input: ':root { --u: "data:image/svg+xml,<svg/>"; } .a { background-image: image-set(var(--u) 1x); }',
        expected: ':root { --u: "data:image/svg+xml,<svg/>"; } .a { background-image: none; }',
      },
      {
        name: 'var(--u) inside -webkit-image-set()',
        input: '.a { background-image: -webkit-image-set(var(--u) 1x); }',
        expected: '.a { background-image: none; }',
      },
      {
        name: 'var(--u) inside src()',
        input: '.a { background-image: src(var(--u)); }',
        expected: '.a { background-image: none; }',
      },
      {
        name: 'var(--u) inside image()',
        input: '.a { background-image: image(var(--u)); }',
        expected: '.a { background-image: none; }',
      },
      {
        name: 'direct remote URL inside image()',
        input: '.a { background-image: image("https://evil.example/img.png"); }',
        expected: '.a { background-image: none; }',
      },
      {
        name: 'direct data:image/svg+xml inside image()',
        input: '.a { background-image: image("data:image/svg+xml,<svg/>"); }',
        expected: '.a { background-image: none; }',
      },
      {
        name: 'env() inside image-set()',
        input: '.a { background-image: image-set(env(safe-area-inset-top) 1x); }',
        expected: '.a { background-image: none; }',
      },
      {
        name: 'env() inside src()',
        input: '.a { background-image: src(env(foo)); }',
        expected: '.a { background-image: none; }',
      },
      {
        name: 'attr() inside image-set()',
        input: '.a { background-image: image-set(attr(data-src url) 1x); }',
        expected: '.a { background-image: none; }',
      },
      {
        name: 'attr() inside src()',
        input: '.a { background-image: src(attr(data-src url)); }',
        expected: '.a { background-image: none; }',
      },
      {
        name: 'attr() inside image()',
        input: '.a { background-image: image(attr(data-src url)); }',
        expected: '.a { background-image: none; }',
      },
      {
        name: 'mixed-case VAR(), ENV(), and ATTR()',
        input:
          '.a { background-image: image-set(VAR(--u) 1x); } ' +
          '.b { background-image: -webkit-image-set(Env(foo) 1x); } ' +
          '.c { background-image: src(ATTR(data-bg url)); } ' +
          '.d { background-image: IMAGE(VaR(--u)); }',
        expected:
          '.a { background-image: none; } ' +
          '.b { background-image: none; } ' +
          '.c { background-image: none; } ' +
          '.d { background-image: none; }',
      },
      {
        name: 'hex-escaped \\76 ar(--u) and \\76\\61\\72(--u)',
        input:
          '.a { background-image: image-set(\\76 ar(--u) 1x); } ' +
          '.b { background-image: src(\\76\\61\\72(--u)); }',
        expected: '.a { background-image: none; } .b { background-image: none; }',
      },
      {
        name: 'hex-escaped env(), attr(), and image()',
        input:
          '.a { background-image: image-set(\\65\\6e\\76(foo) 1x); } ' +
          '.b { background-image: src(\\61\\74\\74\\72(data-x)); } ' +
          '.c { background-image: \\69 mage(\\76 ar(--u)); }',
        expected: '.a { background-image: none; } .b { background-image: none; } .c { background-image: none; }',
      },
      {
        name: 'backslash-newline continuation v\\\\\\nar(--u) and single-char escape \\\\va\\\\r(--u)',
        input:
          '.a { background-image: image-set(v\\\nar(--u) 1x); } ' +
          '.b { background-image: src(\\va\\r(--u)); }',
        expected: '.a { background-image: none; } .b { background-image: none; }',
      },
    ];

    for (const v of blockedVectors) {
      expect(sanitizeCss(v.input), v.name).toBe(v.expected);
    }

    // Mixed image-set(), -webkit-image-set(), and image() lists keep safe local/blob/raster-data candidates and drop dynamic candidates
    expect(
      sanitizeCss(
        '.a { background-image: image-set(var(--u) 1x, "images/local.png" type("image/png") 2x, env(foo) 3x); }',
      ),
    ).toBe('.a { background-image: image-set("images/local.png" type("image/png") 2x); }');

    expect(
      sanitizeCss(
        '.a { background-image: -webkit-image-set(attr(data-x) 1x, url("blob:http://localhost:4173/safe") 2x); }',
      ),
    ).toBe('.a { background-image: -webkit-image-set(url("blob:http://localhost:4173/safe") 2x); }');

    expect(
      sanitizeCss(
        '.a { background-image: image-set("data:image/png;base64,iVBORw0KGgo=" 1x, var(--u) 2x); }',
      ),
    ).toBe('.a { background-image: image-set("data:image/png;base64,iVBORw0KGgo=" 1x); }');

    expect(
      sanitizeCss('.a { background-image: image(var(--u), "images/local.png", white); }'),
    ).toBe('.a { background-image: image("images/local.png", white); }');

    // Boundary and context preservation: identifiers ending in var/env/attr, strings/comments, non-URL properties, and safe literals stay intact
    const preservedCss =
      ':root { --text: #112233; --space: 1rem; } ' +
      '.a { color: var(--text); margin-top: env(safe-area-inset-top); content: attr(data-label); } ' +
      '.b { background-image: image-set("images/var(--u).png" 1x, "images/env(x).png" 2x, "images/attr(y).png" 3x); } ' +
      '.c { background-image: image-set(/* var(--u) */ "images/local.png" 1x); } ' +
      '.d { background-image: image-set("images/local.png" my-var(1x)); } ' +
      '.e { background-image: image-set("images/local.png" custom_env(1x) dataattr(2x)); } ' +
      '.f { background-image: src("images/local.png"); } ' +
      '.g { background-image: image("images/local.png", white); }';
    expect(sanitizeCss(preservedCss)).toBe(
      ':root { --text: #112233; --space: 1rem; } ' +
        '.a { color: var(--text); margin-top: env(safe-area-inset-top); content: attr(data-label); } ' +
        '.b { background-image: image-set("images/var(--u).png" 1x, "images/env(x).png" 2x, "images/attr(y).png" 3x); } ' +
        '.c { background-image: image-set("images/local.png" 1x); } ' +
        '.d { background-image: image-set("images/local.png" my-var(1x)); } ' +
        '.e { background-image: image-set("images/local.png" custom_env(1x) dataattr(2x)); } ' +
        '.f { background-image: src("images/local.png"); } ' +
        '.g { background-image: image("images/local.png", white); }',
    );
  });

  it('sanitizes unquoted url(...) bad-token bypasses in inline style attributes and SVG presentation attributes', async () => {
    const p = new FakeElement('p', {
      style: "background: url(a'); background-image: url(https://evil.example/inline.png); color: red",
    });
    const braceBreakout = new FakeElement('div', {
      style: "background: url(a') } .evil { background: url(https://evil.example/brace.png)",
    });
    const svg = new FakeElement('svg', {}, { namespaceURI: 'http://www.w3.org/2000/svg' });
    const rect = new FakeElement(
      'rect',
      {
        fill: "url(a') url(https://evil.example/svg-fill.svg#g)",
        filter: 'url(a") url("data:image/svg+xml;base64,PHN2Zz4=")',
      },
      { namespaceURI: 'http://www.w3.org/2000/svg' },
    );
    svg.appendChild(rect);

    const head = new FakeElement('head');
    const body = new FakeElement('body');
    body.appendChild(p);
    body.appendChild(braceBreakout);
    body.appendChild(svg);
    const root = new FakeElement('html');
    root.appendChild(head);
    root.appendChild(body);
    const fakeDoc = new FakeDocument(root, head);

    const createdCssBlobs: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      if (obj instanceof Blob) {
        void obj.text().then((txt) => createdCssBlobs.push(txt));
      }
      return `blob:unquoted-url-test-${createdCssBlobs.length}`;
    });

    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(): FakeDocument {
          return fakeDoc;
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.serialize();
        }
      },
    );

    const result = sanitizeMarkupDocument('<html/>', 'application/xhtml+xml');

    // Allow blob.text() microtasks to resolve
    await new Promise((r) => setTimeout(r, 0));

    expect(result.content).not.toMatch(/evil\.example|image\/svg\+xml/i);
    expect(rect.getAttribute('fill')).toBe('none none');
    expect(rect.getAttribute('filter')).toBe('none none');
    expect(createdCssBlobs.length).toBeGreaterThan(0);
    const extractedCss = createdCssBlobs.join('\n');
    expect(extractedCss).not.toMatch(/evil\.example|image\/svg\+xml/i);
    expect(extractedCss).toContain('color: red');
    expect(extractedCss).not.toContain('} .evil {');

    createSpy.mockRestore();
  });

  it('sanitizes SVG presentation attributes that accept CSS url() values while preserving local fragment references', () => {
    const svg = new FakeElement('svg', {}, { namespaceURI: 'http://www.w3.org/2000/svg' });
    const hostileRect = new FakeElement(
      'rect',
      {
        fill: 'url(https://evil.example/p.svg#a) red',
        stroke: 'url("data:image/svg+xml;base64,PHN2Zz4=")',
        filter: 'url(https://evil.example/f.svg#blur',
        'clip-path': 'url("https://evil.example/c.svg#clip")',
        mask: "url('data:image/svg+xml,<svg/>')",
        marker: 'url(https://evil.example/m0.svg#all)',
        'marker-start': 'url(https://evil.example/m1.svg#s)',
        'marker-mid': 'url(https://evil.example/m2.svg#m)',
        'marker-end': 'url(https://evil.example/m3.svg#e)',
        cursor: 'url("https://evil.example/cur.png"), auto',
      },
      { namespaceURI: 'http://www.w3.org/2000/svg' },
    );
    const commentOnlyRect = new FakeElement(
      'rect',
      { filter: '/* comment only */' },
      { namespaceURI: 'http://www.w3.org/2000/svg' },
    );
    const safeRect = new FakeElement(
      'rect',
      {
        fill: 'url(#grad1)',
        stroke: '#1e3a8a',
        'clip-path': 'url(#clip)',
        filter: 'url(#local-blur)',
        mask: 'url(#local-mask)',
        marker: 'url(#arrow-all)',
        'marker-start': 'url(#arrow-start)',
        'marker-mid': 'url(#arrow-mid)',
        'marker-end': 'url(#arrow-end)',
        cursor: 'pointer',
      },
      { namespaceURI: 'http://www.w3.org/2000/svg' },
    );
    svg.appendChild(hostileRect);
    svg.appendChild(commentOnlyRect);
    svg.appendChild(safeRect);

    const head = new FakeElement('head');
    const body = new FakeElement('body');
    body.appendChild(svg);
    const root = new FakeElement('html');
    root.appendChild(head);
    root.appendChild(body);
    const fakeDoc = new FakeDocument(root, head);

    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(): FakeDocument {
          return fakeDoc;
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.serialize();
        }
      },
    );

    const result = sanitizeMarkupDocument('<html/>', 'application/xhtml+xml');
    expect(result.content).not.toMatch(/evil\.example|image\/svg\+xml/i);

    // Hostile SVG presentation attributes have remote / SVG data URLs neutralized
    expect(hostileRect.getAttribute('fill')).toBe('none red');
    expect(hostileRect.getAttribute('stroke')).toBe('none');
    expect(hostileRect.getAttribute('filter')).toBe('none');
    expect(hostileRect.getAttribute('clip-path')).toBe('none');
    expect(hostileRect.getAttribute('mask')).toBe('none');
    expect(hostileRect.getAttribute('marker')).toBe('none');
    expect(hostileRect.getAttribute('marker-start')).toBe('none');
    expect(hostileRect.getAttribute('marker-mid')).toBe('none');
    expect(hostileRect.getAttribute('marker-end')).toBe('none');
    expect(hostileRect.getAttribute('cursor')).toBe('none, auto');

    // Empty-after-sanitization attribute is removed
    expect(commentOnlyRect.getAttribute('filter')).toBeNull();

    // Safe local fragment references and plain values are preserved unchanged
    expect(safeRect.getAttribute('fill')).toBe('url(#grad1)');
    expect(safeRect.getAttribute('stroke')).toBe('#1e3a8a');
    expect(safeRect.getAttribute('clip-path')).toBe('url(#clip)');
    expect(safeRect.getAttribute('filter')).toBe('url(#local-blur)');
    expect(safeRect.getAttribute('mask')).toBe('url(#local-mask)');
    expect(safeRect.getAttribute('marker')).toBe('url(#arrow-all)');
    expect(safeRect.getAttribute('marker-start')).toBe('url(#arrow-start)');
    expect(safeRect.getAttribute('marker-mid')).toBe('url(#arrow-mid)');
    expect(safeRect.getAttribute('marker-end')).toBe('url(#arrow-end)');
    expect(safeRect.getAttribute('cursor')).toBe('pointer');
  });

  it('strips <template>, <frame>, <frameset>, ping, disallowed <link rel>, unsafe imagesrcset, and prevents </style breakout', async () => {
    const head = new FakeElement('head');
    head.appendChild(new FakeElement('link', { rel: 'preload', as: 'image', imagesrcset: 'https://evil.example/a.png 1x' }));
    head.appendChild(new FakeElement('link', { rel: 'prefetch', href: 'https://evil.example/b.css' }));
    head.appendChild(new FakeElement('link', { rel: 'preconnect', href: 'https://evil.example' }));
    head.appendChild(new FakeElement('link', { rel: 'stylesheet preload', href: 'local.css' }));
    head.appendChild(new FakeElement('link', { rel: 'stylesheet' })); // missing href
    head.appendChild(new FakeElement('link', { rel: 'stylesheet', href: 'https://evil.example/remote.css' }));
    head.appendChild(new FakeElement('link', { rel: '  StyleSheet  ', href: 'local.css' }));
    head.appendChild(
      new FakeElement(
        'style',
        {},
        {
          textContent:
            '</st@import "https://evil.example/x.css";yle> .x { content: "</STYLE><script>alert(1)</script>"; }',
        },
      ),
    );

    const body = new FakeElement('body');
    const tpl = new FakeElement('template');
    tpl.appendChild(new FakeElement('script', {}, { textContent: 'window.__kathaPwned = 1;' }));
    body.appendChild(tpl);

    const frameset = new FakeElement('frameset');
    frameset.appendChild(new FakeElement('frame', { src: 'https://evil.example/f.html' }));
    body.appendChild(frameset);
    body.appendChild(new FakeElement('frame', { src: 'https://evil.example/solo.html' }));

    const anchor = new FakeElement('a', {
      href: '#ch2',
      ping: 'https://evil.example/ping',
      attributionsrc: 'https://evil.example/attribution',
    });
    body.appendChild(anchor);
    const bareAttributionImg = new FakeElement('img', {
      src: 'local.png',
      attributionsrc: '',
    });
    body.appendChild(bareAttributionImg);

    const imgWithImageSrcset = new FakeElement('img', {
      src: 'local.png',
      imagesrcset: 'local-1x.png 1x, https://evil.example/remote-2x.png 2x',
    });
    const imgOnlyRemoteImageSrcset = new FakeElement('img', {
      src: 'local.png',
      imagesrcset: 'https://evil.example/only-remote.png 1x',
    });
    body.appendChild(imgWithImageSrcset);
    body.appendChild(imgOnlyRemoteImageSrcset);

    const root = new FakeElement('html');
    root.appendChild(head);
    root.appendChild(body);
    const fakeDoc = new FakeDocument(root, head);

    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(_markup: string, _type: string): FakeDocument {
          return fakeDoc;
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.documentElement.outerHTML;
        }
      },
    );

    const createdBlobs: Array<{ url: string; blob: Blob }> = [];
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      const url = `blob:test-style-${createdBlobs.length}`;
      createdBlobs.push({ url, blob: obj as Blob });
      return url;
    });

    const result = sanitizeMarkupDocument('<html>...</html>', 'text/html; charset=utf-8');
    createObjectUrlSpy.mockRestore();

    expect(result.mediaType).toBe('text/html');
    expect(result.content).toContain('http-equiv="Content-Security-Policy"');

    // Legitimate <link rel="  StyleSheet  " href="local.css"> and rewritten <style> blob: link survive
    const remainingLinks = head.children.filter((el) => el.localName === 'link');
    expect(remainingLinks).toHaveLength(2);
    expect(remainingLinks[0]!.getAttribute('href')).toBe('local.css');
    expect(remainingLinks[1]!.getAttribute('rel')).toBe('stylesheet');
    expect(remainingLinks[1]!.getAttribute('href')).toBe('blob:test-style-0');
    expect(result.createdBlobUrls).toEqual(['blob:test-style-0']);

    // Inline <style> element is replaced outright and its blob CSS contains no evil.example
    const styleEl = head.children.find((el) => el.localName === 'style');
    expect(styleEl).toBeUndefined();
    expect(createdBlobs).toHaveLength(1);
    expect(createdBlobs[0]!.blob.type).toBe('text/css');
    const styleCssText = await createdBlobs[0]!.blob.text();
    expect(styleCssText).not.toContain('evil.example');

    // <template>, <frameset>, and <frame> removed outright
    expect(body.children.some((el) => ['template', 'frame', 'frameset'].includes(el.localName))).toBe(false);

    // ping and attributionsrc (both URL-valued and bare) stripped while safe attributes kept
    expect(anchor.getAttribute('ping')).toBeNull();
    expect(anchor.getAttribute('attributionsrc')).toBeNull();
    expect(anchor.getAttribute('href')).toBe('#ch2');
    expect(bareAttributionImg.getAttribute('attributionsrc')).toBeNull();
    expect(bareAttributionImg.getAttribute('src')).toBe('local.png');

    // imagesrcset sanitized or removed when empty
    expect(imgWithImageSrcset.getAttribute('imagesrcset')).toBe('local-1x.png 1x');
    expect(imgOnlyRemoteImageSrcset.getAttribute('imagesrcset')).toBeNull();
  });

  it('rewrites <style> blocks into blob: <link> elements in document order preserving media/title, and extracts inline style attributes', async () => {
    const head = new FakeElement('head');
    head.appendChild(new FakeElement('link', { rel: 'stylesheet', href: 'blob:existing-0' }));
    head.appendChild(
      new FakeElement('style', { media: 'screen and (min-width: 600px)', title: 'Primary' }, { textContent: 'p { color: navy; }' }),
    );
    head.appendChild(new FakeElement('style', {}, { textContent: '   ' })); // empty style removed
    head.appendChild(new FakeElement('link', { rel: 'stylesheet', href: 'blob:existing-1' }));
    head.appendChild(
      new FakeElement('style', { media: 'print' }, { textContent: 'p { color: black; }' }),
    );

    const body = new FakeElement('body');
    const p1 = new FakeElement('p', {
      'data-katha-style': 'spoofed',
      style: 'color: crimson; background: url("https://evil.example/track.png");',
    });
    const p2 = new FakeElement('p', {
      style: 'font-weight: 700 !important; } body { display: none; }',
    });
    const p3 = new FakeElement('p', { style: '   ' }); // empty inline style removed without marker
    body.appendChild(p1);
    body.appendChild(p2);
    body.appendChild(p3);

    const root = new FakeElement('html');
    root.appendChild(head);
    root.appendChild(body);
    const fakeDoc = new FakeDocument(root, head);

    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(_markup: string, _type: string): FakeDocument {
          return fakeDoc;
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.documentElement.outerHTML;
        }
      },
    );

    const createdBlobs: Array<{ url: string; blob: Blob }> = [];
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      const url = `blob:rewritten-${createdBlobs.length}`;
      createdBlobs.push({ url, blob: obj as Blob });
      return url;
    });

    const result = sanitizeMarkupDocument('<html/>', 'application/xhtml+xml');
    createObjectUrlSpy.mockRestore();

    // No <style> elements remain anywhere
    expect(head.children.some((el) => el.localName === 'style')).toBe(false);

    // Links in <head> preserve exact document order: existing-0, rewritten-0, existing-1, rewritten-1, inline-styles (rewritten-2)
    const links = head.children.filter((el) => el.localName === 'link');
    expect(links.map((l) => l.getAttribute('href'))).toEqual([
      'blob:existing-0',
      'blob:rewritten-0',
      'blob:existing-1',
      'blob:rewritten-1',
      'blob:rewritten-2',
    ]);
    expect(links[1]!.getAttribute('media')).toBe('screen and (min-width: 600px)');
    expect(links[1]!.getAttribute('title')).toBe('Primary');
    expect(links[3]!.getAttribute('media')).toBe('print');
    expect(links[3]!.getAttribute('title')).toBeNull();

    // Raw style attributes removed; deterministic markers assigned; spoofed marker overwritten; empty style omitted
    expect(p1.getAttribute('style')).toBeNull();
    expect(p1.getAttribute('data-katha-style')).toBe('s0');
    expect(p2.getAttribute('style')).toBeNull();
    expect(p2.getAttribute('data-katha-style')).toBe('s1');
    expect(p3.getAttribute('style')).toBeNull();
    expect(p3.getAttribute('data-katha-style')).toBeNull();

    // Verify generated inline-style CSS rules: specificity boost via :not(#__katha_s0):not(#__katha_s1),
    // sanitized URLs, preserved !important, and stripped unquoted braces
    expect(result.createdBlobUrls).toEqual(['blob:rewritten-0', 'blob:rewritten-1', 'blob:rewritten-2']);
    const inlineCss = await createdBlobs[2]!.blob.text();
    expect(inlineCss).toContain('[data-katha-style="s0"]:not(#__katha_s0):not(#__katha_s1)');
    expect(inlineCss).toContain('color: crimson;');
    expect(inlineCss).not.toContain('evil.example');
    expect(inlineCss).toContain('[data-katha-style="s1"]:not(#__katha_s0):not(#__katha_s1)');
    expect(inlineCss).toContain('font-weight: 700 !important;');
    // Unquoted braces in p2's style attribute must not break out into a separate `body { ... }` rule
    expect(inlineCss).not.toMatch(/\}\s*body\s*\{/);
  });

  it('strips all spoofed data-katha-* attributes (including mixed-case and namespaced) while preserving unrelated data-* and fresh data-katha-style', () => {
    const head = new FakeElement('head');
    const spoofedLink = new FakeElement('link', {
      rel: 'stylesheet',
      href: 'blob:book.css',
      media: 'print',
      'data-katha-reader-styles': 'true',
      'DATA-KATHA-CUSTOM': 'upper',
      'x:data-katha-prefixed': 'ns',
      'data-katha-ns:attr': 'ns-prefix',
      'data-footnote': 'keep-link',
    });
    head.appendChild(spoofedLink);

    const body = new FakeElement('body');
    const charBtn = new FakeElement('button', {
      'data-katha-character-name': 'true',
      'data-katha-character-id': 'spoofed-id',
      'DATA-KATHA-CHARACTER-NAME': 'true',
      'x:data-katha-character-id': 'ns-id',
      'data-footnote': 'note-1',
      'data-katha': 'no-hyphen-preserved',
      style: 'color: teal;',
    });
    const img = new FakeElement('img', {
      src: 'blob:fig.png',
      alt: 'Figure',
      'data-katha-aria-details-bound': 'true',
      'DATA-KATHA-ARIA-DETAILS-BOUND': 'true',
    });
    const readAloudSpan = new FakeElement('span', {
      'data-katha-read-aloud': 'true',
      'data-katha-read-aloud-word': 'true',
      'x:data-katha-read-aloud': 'true',
      'data-katha-style': 'spoofed-without-style',
      'data-epub-type': 'gloss',
    });
    body.appendChild(charBtn);
    body.appendChild(img);
    body.appendChild(readAloudSpan);

    const root = new FakeElement('html', {
      xmlns: 'http://www.w3.org/1999/xhtml',
      'xmlns:x': 'https://example.invalid/x',
      'data-katha-hash-focus-bound': 'true',
      'DATA-KATHA-HASH-FOCUS-BOUND': 'true',
      'x:data-katha-hash-focus-bound': 'true',
      'data-katha': 'root-keep',
    });
    root.appendChild(head);
    root.appendChild(body);
    const fakeDoc = new FakeDocument(root, head);

    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(_markup: string, _type: string): FakeDocument {
          return fakeDoc;
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.documentElement.outerHTML;
        }
      },
    );

    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:inline-katha-test');
    const result = sanitizeMarkupDocument('<html/>', 'application/xhtml+xml');
    createObjectUrlSpy.mockRestore();

    // All spoofed data-katha-* attributes are stripped across <link>, <html>, <body> children, and <img>
    expect(spoofedLink.getAttribute('data-katha-reader-styles')).toBeNull();
    expect(spoofedLink.getAttribute('DATA-KATHA-CUSTOM')).toBeNull();
    expect(spoofedLink.getAttribute('x:data-katha-prefixed')).toBeNull();
    expect(spoofedLink.getAttribute('data-katha-ns:attr')).toBeNull();
    expect(spoofedLink.getAttribute('href')).toBe('blob:book.css');
    expect(spoofedLink.getAttribute('data-footnote')).toBe('keep-link');

    expect(root.getAttribute('data-katha-hash-focus-bound')).toBeNull();
    expect(root.getAttribute('DATA-KATHA-HASH-FOCUS-BOUND')).toBeNull();
    expect(root.getAttribute('x:data-katha-hash-focus-bound')).toBeNull();
    expect(root.getAttribute('xmlns')).toBe('http://www.w3.org/1999/xhtml');
    expect(root.getAttribute('xmlns:x')).toBe('https://example.invalid/x');
    expect(root.getAttribute('data-katha')).toBe('root-keep');

    expect(charBtn.getAttribute('data-katha-character-name')).toBeNull();
    expect(charBtn.getAttribute('data-katha-character-id')).toBeNull();
    expect(charBtn.getAttribute('DATA-KATHA-CHARACTER-NAME')).toBeNull();
    expect(charBtn.getAttribute('x:data-katha-character-id')).toBeNull();
    expect(charBtn.getAttribute('data-footnote')).toBe('note-1');
    expect(charBtn.getAttribute('data-katha')).toBe('no-hyphen-preserved');
    // Freshly generated data-katha-style marker still applies after stripping
    expect(charBtn.getAttribute('style')).toBeNull();
    expect(charBtn.getAttribute('data-katha-style')).toBe('s0');

    expect(img.getAttribute('data-katha-aria-details-bound')).toBeNull();
    expect(img.getAttribute('DATA-KATHA-ARIA-DETAILS-BOUND')).toBeNull();

    expect(readAloudSpan.getAttribute('data-katha-read-aloud')).toBeNull();
    expect(readAloudSpan.getAttribute('data-katha-read-aloud-word')).toBeNull();
    expect(readAloudSpan.getAttribute('x:data-katha-read-aloud')).toBeNull();
    expect(readAloudSpan.getAttribute('data-katha-style')).toBeNull();
    expect(readAloudSpan.getAttribute('data-epub-type')).toBe('gloss');

    expect(result.createdBlobUrls).toEqual(['blob:inline-katha-test']);
  });

  it('keeps sanitized <style> and extracted inline styles inline in non-spine SVG documents without creating blob URLs', async () => {
    const createdUrls: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:svg-style-${createdUrls.length}`;
      createdUrls.push(url);
      return url;
    });

    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(_markup: string, _type: string): FakeDocument {
          const svg = new FakeElement(
            'svg',
            { style: 'fill-rule: evenodd' },
            { namespaceURI: 'http://www.w3.org/2000/svg' },
          );
          const defs = new FakeElement('defs', {}, { namespaceURI: 'http://www.w3.org/2000/svg' });
          defs.appendChild(
            new FakeElement(
              'style',
              { media: 'all', title: 'Main SVG styles', onload: 'alert(1)', id: 'unsafe-id' },
              {
                textContent: '.fil0 { fill: url(#star); stroke: green; }',
                namespaceURI: 'http://www.w3.org/2000/svg',
              },
            ),
          );
          defs.appendChild(
            new FakeElement(
              'style',
              {},
              { textContent: '/* comment-only style block */', namespaceURI: 'http://www.w3.org/2000/svg' },
            ),
          );
          svg.appendChild(defs);
          return new FakeDocument(svg, null);
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.documentElement.outerHTML;
        }
      },
    );

    const target = new EventTarget();
    attachSecurityTransforms(target);

    const detail: { data: string | Promise<string>; type: string | Promise<string> } = {
      data: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      type: 'image/svg+xml',
    };
    target.dispatchEvent(new CustomEvent('data', { detail }));
    const serialized = await detail.data;
    expect(await detail.type).toBe('image/svg+xml');
    expect(serialized).not.toContain('http-equiv="Content-Security-Policy"');
    expect(serialized).not.toContain('<link');
    expect(serialized).not.toContain('blob:');
    expect(serialized).not.toContain('onload');
    expect(serialized).not.toContain('unsafe-id');
    expect(serialized).not.toContain('comment-only');
    expect(serialized).not.toContain('style="fill-rule');
    expect(serialized).toContain(
      '<style type="text/css" media="all" title="Main SVG styles">.fil0 { fill: url(#star); stroke: green; }</style>',
    );
    expect(serialized).toContain('data-katha-style="s0"');
    expect(serialized).toContain(
      '<style type="text/css">[data-katha-style="s0"]:not(#__katha_s0):not(#__katha_s1) { fill-rule: evenodd }</style>',
    );
    expect(createdUrls).toEqual([]);

    createSpy.mockRestore();
  });

  it('preserves cnt-svg-css-reference styles inline while stripping hostile @import, external url(), and expression() in non-spine SVGs', () => {
    const createdUrls: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:unexpected-${createdUrls.length}`;
      createdUrls.push(url);
      return url;
    });

    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(): FakeDocument {
          const svg = new FakeElement(
            'svg',
            { viewBox: '0 0 46296.26 40689.13' },
            { namespaceURI: 'http://www.w3.org/2000/svg' },
          );
          const defs = new FakeElement('defs', {}, { namespaceURI: 'http://www.w3.org/2000/svg' });
          defs.appendChild(
            new FakeElement(
              'style',
              { type: 'text/css' },
              {
                textContent:
                  '@import "https://evil.example/leak.css"; .fil0 { fill: green; background: url("https://evil.example/bg.png"); width: expression(alert(1)); }',
                namespaceURI: 'http://www.w3.org/2000/svg',
              },
            ),
          );
          svg.appendChild(defs);
          svg.appendChild(new FakeElement('path', { class: 'fil0', d: 'M0 0h10v10z' }, { namespaceURI: 'http://www.w3.org/2000/svg' }));
          return new FakeDocument(svg, null);
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.documentElement.outerHTML;
        }
      },
    );

    const result = sanitizeMarkupDocument('<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml');
    expect(result.mediaType).toBe('image/svg+xml');
    expect(result.createdBlobUrls).toEqual([]);
    expect(createdUrls).toEqual([]);
    expect(result.content).toContain('<style type="text/css">');
    expect(result.content).toContain('.fil0 { fill: green;');
    expect(result.content).not.toContain('evil.example');
    expect(result.content).not.toContain('expression(');
    expect(result.content).not.toContain('<link');

    createSpy.mockRestore();
  });

  it('externalizes styles to blob: links and revokes tracked blob URLs on wrapped spine SVGs', async () => {
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:spine-svg-${createdUrls.length}`;
      createdUrls.push(url);
      return url;
    });
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revokedUrls.push(url);
    });

    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(): FakeDocument {
          const svg = new FakeElement(
            'svg',
            { viewBox: '0 0 200 100', style: 'fill-rule: evenodd' },
            { namespaceURI: 'http://www.w3.org/2000/svg' },
          );
          const defs = new FakeElement('defs', {}, { namespaceURI: 'http://www.w3.org/2000/svg' });
          defs.appendChild(
            new FakeElement(
              'style',
              { media: 'all' },
              { textContent: '.fil0 { fill: red; }', namespaceURI: 'http://www.w3.org/2000/svg' },
            ),
          );
          svg.appendChild(defs);
          return new FakeDocument(svg, null);
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.serialize();
        }
      },
    );

    const target = new EventTarget();
    const handle = attachSecurityTransforms(target, { spineHrefs: new Set(['EPUB/content_001.svg']) });

    const detail: { data: string | Promise<string>; type: string | Promise<string>; name: string } = {
      data: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      type: 'image/svg+xml',
      name: 'EPUB/content_001.svg',
    };
    target.dispatchEvent(new CustomEvent('data', { detail }));
    const serialized = await detail.data;
    expect(await detail.type).toBe('application/xhtml+xml');
    expect(serialized).toContain('http-equiv="Content-Security-Policy"');
    expect(serialized).toContain('href="blob:spine-svg-0"');
    expect(serialized).toContain('href="blob:spine-svg-1"');
    expect(serialized).toContain('href="blob:spine-svg-2"');
    expect(serialized).not.toContain('<style');
    expect(createdUrls).toEqual(['blob:spine-svg-0', 'blob:spine-svg-1', 'blob:spine-svg-2']);

    handle.revokeBlobUrls();
    expect(revokedUrls).toEqual(['blob:spine-svg-0', 'blob:spine-svg-1', 'blob:spine-svg-2']);

    // Subsequent revoke is a safe no-op
    handle.revokeBlobUrls();
    expect(revokedUrls).toEqual(['blob:spine-svg-0', 'blob:spine-svg-1', 'blob:spine-svg-2']);

    createSpy.mockRestore();
    revokeSpy.mockRestore();
  });

  it('normalizes parameterized MIME types to canonical parameterless types in attachSecurityTransforms', async () => {
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(_markup: string, type: string): FakeDocument {
          const head = new FakeElement('head');
          const body = new FakeElement('body');
          const root = new FakeElement(type === 'image/svg+xml' ? 'svg' : 'html', {}, {
            namespaceURI: type === 'image/svg+xml' ? 'http://www.w3.org/2000/svg' : 'http://www.w3.org/1999/xhtml',
          });
          if (type !== 'image/svg+xml') {
            root.appendChild(head);
            root.appendChild(body);
          }
          return new FakeDocument(root, type === 'image/svg+xml' ? null : head);
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.documentElement.outerHTML;
        }
      },
    );

    const target = new EventTarget();
    attachSecurityTransforms(target);

    // Load event blocks parameterized JS MIME types
    const jsLoadDetail = { type: 'application/javascript; charset=utf-8', isScript: false, allow: true };
    target.dispatchEvent(new CustomEvent('load', { detail: jsLoadDetail }));
    expect(jsLoadDetail.allow).toBe(false);

    // Data event emits canonical parameterless MIME types for HTML, XHTML, SVG, and CSS
    const cases: ReadonlyArray<{ inputType: string; inputData: string; expectedType: string }> = [
      { inputType: 'TEXT/HTML; charset=UTF-8', inputData: '<html><body>ok</body></html>', expectedType: 'text/html' },
      {
        inputType: 'application/xhtml+xml; charset=utf-8',
        inputData: '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>',
        expectedType: 'application/xhtml+xml',
      },
      {
        inputType: 'image/svg+xml; charset=utf-8',
        inputData: '<svg xmlns="http://www.w3.org/2000/svg"/>',
        expectedType: 'image/svg+xml',
      },
      {
        inputType: 'text/css; charset=utf-8',
        inputData: '@import "https://evil.example/a.css"; body { color: black; }',
        expectedType: 'text/css',
      },
    ];

    for (const c of cases) {
      const detail: { data: string | Promise<string>; type: string | Promise<string> } = {
        data: c.inputData,
        type: c.inputType,
      };
      target.dispatchEvent(new CustomEvent('data', { detail }));
      const resolvedType = await detail.type;
      const resolvedData = await detail.data;
      expect(resolvedType).toBe(c.expectedType);
      expect(resolvedData).not.toContain('evil.example');
    }
  });

  it('enforces fail-closed MIME allowlisting, routes XML-family types through DOM sanitization, and blocks XSLT/unknown types', async () => {
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(_markup: string, _type: string): FakeDocument {
          const root = new FakeElement('root', {}, { namespaceURI: null });
          root.appendChild(new FakeElement('script', {}, { textContent: 'window.__kathaPwned = true;' }));
          root.appendChild(new FakeElement('p', { onclick: 'alert(1)' }, { textContent: 'XML content' }));
          return new FakeDocument(root, null);
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.serialize();
        }
      },
    );

    const target = new EventTarget();
    attachSecurityTransforms(target);

    // Load event blocks XSLT MIME types in addition to JS
    for (const blockedLoadType of ['text/xsl', 'application/xslt+xml; charset=utf-8']) {
      const loadDetail = { type: blockedLoadType, isScript: false, allow: true };
      target.dispatchEvent(new CustomEvent('load', { detail: loadDetail }));
      expect(loadDetail.allow).toBe(false);
    }

    // XML-family MIME types are sanitized and coerced to application/xhtml+xml with <head> CSP
    for (const xmlMime of ['application/xml', 'text/xml; charset=utf-8', 'application/mathml+xml']) {
      const detail: { data: string | Promise<string>; type: string | Promise<string>; name: string } = {
        data: '<root><script>alert(1)</script><p onclick="alert(1)">XML content</p></root>',
        type: xmlMime,
        name: 'OEBPS/ch1.xml',
      };
      target.dispatchEvent(new CustomEvent('data', { detail }));
      const outType = await detail.type;
      const outData = await detail.data;
      expect(outType).toBe('application/xhtml+xml');
      expect(outData).toContain('<head><meta http-equiv="Content-Security-Policy"');
      expect(outData).toContain('<body><root><p>XML content</p></root></body>');
      expect(outData).not.toContain('<script');
      expect(outData).not.toContain('onclick');
    }

    // Safe binary/media/font/raster MIME types pass through with canonical parameterless type
    const pngBlob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });
    const safeDetail: { data: string | Blob | Promise<string | Blob>; type: string | Promise<string> } = {
      data: pngBlob,
      type: 'IMAGE/PNG; charset=binary',
    };
    target.dispatchEvent(new CustomEvent('data', { detail: safeDetail }));
    expect(await safeDetail.type).toBe('image/png');
    expect(await safeDetail.data).toBe(pngBlob);

    const jxlBlob = new Blob([new Uint8Array([0xff, 0x0a, 0x00, 0x01])], { type: 'image/jxl' });
    const jxlDetail: { data: string | Blob | Promise<string | Blob>; type: string | Promise<string> } = {
      data: jxlBlob,
      type: 'IMAGE/JXL; charset=binary',
    };
    target.dispatchEvent(new CustomEvent('data', { detail: jxlDetail }));
    expect(await jxlDetail.type).toBe('image/jxl');
    expect(await jxlDetail.data).toBe(jxlBlob);

    // Unknown, active, or XSLT MIME types fail closed to empty text/plain
    for (const blockedMime of [
      'application/octet-stream',
      'application/pdf',
      'text/xsl',
      'application/xslt+xml',
      'application/x-unknown-type',
      '',
    ]) {
      const detail: { data: string | Promise<string>; type: string | Promise<string> } = {
        data: '<script>alert(1)</script>',
        type: blockedMime,
      };
      target.dispatchEvent(new CustomEvent('data', { detail }));
      expect(await detail.type).toBe('text/plain');
      expect(await detail.data).toBe('');
    }
  });

  it('strips all XML processing instructions except safe CSS stylesheets (type="text/css" with safe href)', () => {
    const head = new FakeElement('head');
    const body = new FakeElement('body');
    const root = new FakeElement('html');
    root.appendChild(head);
    root.appendChild(body);

    const pis = [
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/xsl" href="blob:http://localhost:4173/evil"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="application/xml" href="blob:http://localhost:4173/xsl"'),
      new FakeProcessingInstruction('xml-stylesheet', 'href="blob:http://localhost:4173/untyped.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="https://evil.example/remote.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" type="text/xsl" href="blob:http://localhost:4173/dup"'),
      new FakeProcessingInstruction('custom-pi', 'foo="bar"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="blob:http://localhost:4173/safe.css"'),
    ];
    const fakeDoc = new FakeDocument(root, head, { processingInstructions: pis });

    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(): FakeDocument {
          return fakeDoc;
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.serialize();
        }
      },
    );

    const result = sanitizeMarkupDocument('<html/>', 'application/xhtml+xml');
    expect(result.content).toContain('<?xml-stylesheet type="text/css" href="blob:http://localhost:4173/safe.css"?>');
    expect(result.content).not.toContain('text/xsl');
    expect(result.content).not.toContain('application/xml');
    expect(result.content).not.toContain('untyped.css');
    expect(result.content).not.toContain('evil.example');
    expect(result.content).not.toContain('custom-pi');
  });

  it('decodes XML character references and predefined entities in xml-stylesheet PIs and fails closed on malformed or unsafe references', () => {
    const head = new FakeElement('head');
    const body = new FakeElement('body');
    const root = new FakeElement('html');
    root.appendChild(head);
    root.appendChild(body);

    const pis = [
      // Decimal & hex character references encoding remote/protocol-relative schemes
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="&#104;ttps://evil.example/dec-https.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="&#x68;ttps://evil.example/hex-https.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="&#104;ttp://evil.example/dec-http.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="&#x68;ttp://evil.example/hex-http.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="&#47;&#47;evil.example/dec-proto-rel.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="&#x2f;&#x2f;evil.example/hex-proto-rel.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="&#92;&#92;evil.example/dec-backslash.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="&#x5c;&#x5c;evil.example/hex-backslash.css"'),
      // Encoded colon and encoded control/whitespace characters
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="https&#58;//evil.example/dec-colon.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="https&#x3a;//evil.example/hex-colon.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="&#x09;https://evil.example/leading-tab.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="ht&#x09;tps://evil.example/mid-tab.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="ht&#10;tps://evil.example/mid-lf.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="ht&#13;tps://evil.example/mid-cr.css"'),
      // Encoded unsafe type attribute
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/&#x78;sl" href="local-xsl.css"'),
      // Malformed / unknown entities, bare ampersands, unclosed references, invalid code points
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="https&colon;//evil.example/unknown-ent.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="local.css?a=1&b=2"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="local.css?a=1&amp"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="local&#104"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="&#0;zero-dec.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="&#x0;zero-hex.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="&#xd800;surrogate-low.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="&#xdfff;surrogate-high.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="&#x110000;out-of-range-hex.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="&#1114112;out-of-range-dec.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="&toString;proto.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" title="&unknown;" href="bad-title-attr.css"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="&#x20;&#x09;"'),
      // Safe local and blob: stylesheet URIs (including &amp; and single-pass non-recursive decoding)
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="styles/book.css?v=1&amp;theme=day"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="blob:http://localhost:4173/safe.css?a=1&amp;b=2"'),
      new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="&#38;#104;relative-literal.css"'),
    ];
    const fakeDoc = new FakeDocument(root, head, { processingInstructions: pis });

    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(): FakeDocument {
          return fakeDoc;
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.serialize();
        }
      },
    );

    const result = sanitizeMarkupDocument('<html/>', 'application/xhtml+xml');
    expect(result.content).toContain('<?xml-stylesheet type="text/css" href="styles/book.css?v=1&amp;theme=day"?>');
    expect(result.content).toContain(
      '<?xml-stylesheet type="text/css" href="blob:http://localhost:4173/safe.css?a=1&amp;b=2"?>',
    );
    expect(result.content).toContain('<?xml-stylesheet type="text/css" href="&#38;#104;relative-literal.css"?>');

    expect(result.content).not.toContain('evil.example');
    expect(result.content).not.toContain('local-xsl.css');
    expect(result.content).not.toContain('a=1&b=2');
    expect(result.content).not.toContain('a=1&amp"');
    expect(result.content).not.toContain('local&#104');
    expect(result.content).not.toContain('zero-dec.css');
    expect(result.content).not.toContain('zero-hex.css');
    expect(result.content).not.toContain('surrogate-low.css');
    expect(result.content).not.toContain('surrogate-high.css');
    expect(result.content).not.toContain('out-of-range-hex.css');
    expect(result.content).not.toContain('out-of-range-dec.css');
    expect(result.content).not.toContain('proto.css');
    expect(result.content).not.toContain('bad-title-attr.css');
    expect(result.content).not.toContain('&#x20;&#x09;');
  });

  it('wraps standalone image/svg+xml spine items in XHTML with <head> CSP and reset CSS while keeping subresource SVGs as image/svg+xml', async () => {
    const createdBlobs: Array<{ url: string; blob: Blob }> = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      const url = `blob:svg-wrap-${createdBlobs.length}`;
      createdBlobs.push({ url, blob: obj as Blob });
      return url;
    });

    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(): FakeDocument {
          const svg = new FakeElement(
            'svg',
            { viewBox: '0 0 400 300' },
            { namespaceURI: 'http://www.w3.org/2000/svg' },
          );
          svg.appendChild(new FakeElement('script', {}, { textContent: 'window.__kathaSvgPwned = true;', namespaceURI: 'http://www.w3.org/2000/svg' }));
          svg.appendChild(new FakeElement('rect', { width: '400', height: '300', onload: 'alert(1)' }, { namespaceURI: 'http://www.w3.org/2000/svg' }));
          return new FakeDocument(svg, null);
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.serialize();
        }
      },
    );

    const target = new EventTarget();
    attachSecurityTransforms(target, { spineHrefs: new Set(['OEBPS/page1.svg']) });

    // Spine SVG -> wrapped in XHTML with <head><meta http-equiv="Content-Security-Policy"> and reset CSS blob
    const spineDetail: { data: string | Promise<string>; type: string | Promise<string>; name: string } = {
      data: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      type: 'image/svg+xml',
      name: 'OEBPS/page1.svg',
    };
    target.dispatchEvent(new CustomEvent('data', { detail: spineDetail }));
    expect(await spineDetail.type).toBe('application/xhtml+xml');
    const spineHtml = await spineDetail.data;
    expect(spineHtml).toContain('<head><meta http-equiv="Content-Security-Policy"');
    expect(spineHtml).toContain('<meta name="viewport" content="width=400, height=300"></meta>');
    expect(spineHtml).toContain('<link rel="stylesheet" href="blob:svg-wrap-0"></link>');
    expect(spineHtml).toContain('<body><svg viewBox="0 0 400 300"><rect width="400" height="300"></rect></svg></body>');
    expect(spineHtml).not.toContain('<script');
    expect(spineHtml).not.toContain('onload');
    expect(await createdBlobs[0]!.blob.text()).toContain('margin: 0');

    // Subresource SVG (not in spineHrefs, isTopLevel: false) -> stays sanitized image/svg+xml without invalid <meta> under <svg>
    const subDetail: { data: string | Promise<string>; type: string | Promise<string>; name: string; isTopLevel: boolean } = {
      data: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      type: 'image/svg+xml',
      name: 'OEBPS/diagram.svg',
      isTopLevel: false,
    };
    target.dispatchEvent(new CustomEvent('data', { detail: subDetail }));
    expect(await subDetail.type).toBe('image/svg+xml');
    const subSvg = await subDetail.data;
    expect(subSvg).not.toContain('http-equiv="Content-Security-Policy"');
    expect(subSvg).not.toContain('<script');
    expect(subSvg).not.toContain('onload');

    // Top-level SVG not in spineHrefs (isTopLevel: true) -> still wrapped in XHTML with <head> CSP
    const topLevelFallbackDetail: {
      data: string | Promise<string>;
      type: string | Promise<string>;
      name: string;
      isTopLevel: boolean;
    } = {
      data: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      type: 'image/svg+xml',
      name: 'OEBPS/fallback.svg',
      isTopLevel: true,
    };
    target.dispatchEvent(new CustomEvent('data', { detail: topLevelFallbackDetail }));
    expect(await topLevelFallbackDetail.type).toBe('application/xhtml+xml');
    const topLevelFallbackHtml = await topLevelFallbackDetail.data;
    expect(topLevelFallbackHtml).toContain('<head><meta http-equiv="Content-Security-Policy"');
    expect(topLevelFallbackHtml).not.toContain('<script');
    expect(topLevelFallbackHtml).not.toContain('onload');

    createSpy.mockRestore();
  });

  it('derives <meta name="viewport"> from whitespace or comma-separated viewBox and numeric width/height on wrapped spine SVGs', () => {
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:svg-viewport-reset');
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.serialize();
        }
      },
    );

    const cases: ReadonlyArray<{
      name: string;
      attrs: Record<string, string>;
      expectedViewport: string | null;
      pis?: FakeProcessingInstruction[];
    }> = [
      {
        name: 'decimal whitespace-separated viewBox',
        attrs: { viewBox: '0 0 46296.26 40689.13' },
        expectedViewport: 'width=46296.26, height=40689.13',
      },
      {
        name: 'comma-separated viewBox',
        attrs: { viewBox: '0,0,200,200' },
        expectedViewport: 'width=200, height=200',
      },
      {
        name: 'numeric width and height fallback with px unit',
        attrs: { width: '800px', height: '600' },
        expectedViewport: 'width=800, height=600',
      },
      {
        name: 'percentage width and height omit viewport meta',
        attrs: { width: '100%', height: '100%' },
        expectedViewport: null,
      },
      {
        name: 'preserves safe xml-stylesheet PI while stripping unsafe XSLT PI',
        attrs: { viewBox: '0 0 320 240' },
        expectedViewport: 'width=320, height=240',
        pis: [
          new FakeProcessingInstruction('xml-stylesheet', 'type="text/css" href="blob:http://localhost:4173/svg.css"'),
          new FakeProcessingInstruction('xml-stylesheet', 'type="text/xsl" href="blob:http://localhost:4173/evil.xsl"'),
        ],
      },
    ];

    for (const c of cases) {
      vi.stubGlobal(
        'DOMParser',
        class {
          parseFromString(): FakeDocument {
            const svg = new FakeElement('svg', c.attrs, { namespaceURI: 'http://www.w3.org/2000/svg' });
            return new FakeDocument(svg, null, c.pis ? { processingInstructions: c.pis } : {});
          }
        },
      );

      const result = sanitizeMarkupDocument('<svg/>', 'image/svg+xml', { wrapSvgInXhtml: true });
      expect(result.mediaType, c.name).toBe('application/xhtml+xml');
      expect(result.content, c.name).toContain('<head><meta http-equiv="Content-Security-Policy"');
      if (c.expectedViewport !== null) {
        expect(result.content, c.name).toContain(`<meta name="viewport" content="${c.expectedViewport}"></meta>`);
      } else {
        expect(result.content, c.name).not.toContain('name="viewport"');
      }
      if (c.pis) {
        expect(result.content, c.name).toContain('<?xml-stylesheet type="text/css" href="blob:http://localhost:4173/svg.css"?>');
        expect(result.content, c.name).not.toContain('text/xsl');
      }
    }

    createSpy.mockRestore();
  });

  it('preserves blob: @import rules inside extracted <style> links when wrapping SVG spine items under STRICT_EPUB_CSP', async () => {
    const createdBlobs = new Map<string, Blob>();
    let blobCounter = 0;
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      const url = `blob:http://127.0.0.1/svg-import-${blobCounter++}`;
      if (obj instanceof Blob) {
        createdBlobs.set(url, obj);
      }
      return url;
    });
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.serialize();
        }
      },
    );
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(): FakeDocument {
          const styleEl = new FakeElement(
            'style',
            {},
            {
              namespaceURI: 'http://www.w3.org/2000/svg',
              textContent:
                '@import url("blob:http://127.0.0.1/style-css-1"); @import url("https://evil.example/remote.css");',
            },
          );
          const groupEl = new FakeElement('g', { id: 'first' }, { namespaceURI: 'http://www.w3.org/2000/svg' });
          const svg = new FakeElement(
            'svg',
            { viewBox: '0 0 360 110' },
            { namespaceURI: 'http://www.w3.org/2000/svg' },
          );
          svg.appendChild(styleEl);
          svg.appendChild(groupEl);
          return new FakeDocument(svg);
        }
      },
    );

    const result = sanitizeMarkupDocument('<svg/>', 'image/svg+xml', { wrapSvgInXhtml: true });
    expect(result.mediaType).toBe('application/xhtml+xml');
    expect(result.content).toContain('<head><meta http-equiv="Content-Security-Policy"');
    expect(result.content).toContain(STRICT_EPUB_CSP);
    expect(result.content).toContain('<meta name="viewport" content="width=360, height=110"></meta>');
    expect(result.content).toContain('<link rel="stylesheet" href="blob:http://127.0.0.1/svg-import-0"></link>');
    expect(result.content).toContain('<link rel="stylesheet" href="blob:http://127.0.0.1/svg-import-1"></link>');
    expect(result.content).not.toContain('<style');
    expect(result.content).toContain('<body><svg viewBox="0 0 360 110"><g id="first"></g></svg></body>');

    const extractedCssBlob = createdBlobs.get('blob:http://127.0.0.1/svg-import-0');
    expect(extractedCssBlob).toBeDefined();
    const extractedCssText = await extractedCssBlob!.text();
    expect(extractedCssText).toContain('@import url("blob:http://127.0.0.1/style-css-1");');
    expect(extractedCssText).not.toContain('evil.example');

    createSpy.mockRestore();
  });

  it('returns a minimal XHTML fallback with <head> CSP on SVG or XML parse errors', () => {
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(): FakeDocument {
          return new FakeDocument(new FakeElement('parsererror'), null, { hasParserError: true });
        }
      },
    );

    for (const mime of ['image/svg+xml', 'application/xml', 'text/xml', 'application/mathml+xml']) {
      const result = sanitizeMarkupDocument('<broken', mime, { wrapSvgInXhtml: true });
      expect(result.mediaType).toBe('application/xhtml+xml');
      expect(result.content).toContain('<head><meta http-equiv="Content-Security-Policy"');
      expect(result.content).toContain(STRICT_EPUB_CSP);
      expect(result.content).not.toContain('<svg');
    }
  });

  it('throws MalformedXhtmlError with parser error details when application/xhtml+xml fails XML parsing', () => {
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(_markup: string, type: string): FakeDocument {
          expect(type).toBe('application/xhtml+xml');
          return new FakeDocument(
            new FakeElement('parsererror', {}, { textContent: 'Opening and ending tag mismatch: p line 1 and body' }),
            null,
            { hasParserError: true },
          );
        }
      },
    );

    expect(() => sanitizeMarkupDocument('<html xmlns="http://www.w3.org/1999/xhtml"><body><p>unclosed</body></html>', 'application/xhtml+xml')).toThrow(
      MalformedXhtmlError,
    );
    expect(() => sanitizeMarkupDocument('<html xmlns="http://www.w3.org/1999/xhtml"><body><p>unclosed</body></html>', 'application/xhtml+xml')).toThrow(
      /Opening and ending tag mismatch: p line 1 and body/,
    );
  });

  it('allows sanitized data:image/svg+xml on <img src> while stripping malicious SVG payloads and blocking non-<img> attributes', () => {
    const validSvg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>';
    const maliciousSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><foreignObject><p>x</p></foreignObject><circle r="5" onclick="alert(2)"/></svg>';
    const nonSvgXml = '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>';

    const imgPercent = new FakeElement('img', {
      src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(validSvg)}`,
      alt: 'percent',
    });
    const imgBase64Malicious = new FakeElement('img', {
      src: `data:image/svg+xml;base64,${Buffer.from(maliciousSvg, 'utf8').toString('base64')}`,
      alt: 'base64-malicious',
    });
    const imgBadBase64 = new FakeElement('img', {
      src: 'data:image/svg+xml;base64,%%%not-valid-base64%%%',
      alt: 'bad-base64',
    });
    const imgBadPercent = new FakeElement('img', {
      src: 'data:image/svg+xml,%E0%A4%A',
      alt: 'bad-percent',
    });
    const imgParserError = new FakeElement('img', {
      src: `data:image/svg+xml,${encodeURIComponent('<svg><unclosed></svg>')}`,
      alt: 'parser-error',
    });
    const imgNonSvgRoot = new FakeElement('img', {
      src: `data:image/svg+xml,${encodeURIComponent(nonSvgXml)}`,
      alt: 'non-svg-root',
    });
    const imgSrcsetSvg = new FakeElement('img', {
      src: 'ok.png',
      srcset: `data:image/svg+xml;base64,${Buffer.from(validSvg, 'utf8').toString('base64')} 1x`,
    });
    const anchorSvg = new FakeElement('a', {
      href: `data:image/svg+xml;base64,${Buffer.from(validSvg, 'utf8').toString('base64')}`,
    });

    const head = new FakeElement('head');
    const body = new FakeElement('body');
    body.appendChild(imgPercent);
    body.appendChild(imgBase64Malicious);
    body.appendChild(imgBadBase64);
    body.appendChild(imgBadPercent);
    body.appendChild(imgParserError);
    body.appendChild(imgNonSvgRoot);
    body.appendChild(imgSrcsetSvg);
    body.appendChild(anchorSvg);
    const root = new FakeElement('html');
    root.appendChild(head);
    root.appendChild(body);
    const mainDoc = new FakeDocument(root, head);

    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(markup: string, type: string): FakeDocument {
          if (type === 'application/xhtml+xml') {
            return mainDoc;
          }
          if (type === 'image/svg+xml') {
            if (markup.includes('<unclosed>')) {
              return new FakeDocument(new FakeElement('parsererror'), null, { hasParserError: true });
            }
            if (markup.includes('<html')) {
              return new FakeDocument(new FakeElement('html'), null);
            }
            if (markup.includes('<script>')) {
              const svg = new FakeElement('svg', { onload: 'alert(1)' }, { namespaceURI: 'http://www.w3.org/2000/svg' });
              svg.appendChild(new FakeElement('script', {}, { textContent: 'alert(1)', namespaceURI: 'http://www.w3.org/2000/svg' }));
              svg.appendChild(new FakeElement('foreignObject', {}, { namespaceURI: 'http://www.w3.org/2000/svg' }));
              svg.appendChild(new FakeElement('circle', { r: '5', onclick: 'alert(2)' }, { namespaceURI: 'http://www.w3.org/2000/svg' }));
              return new FakeDocument(svg, null);
            }
            const svg = new FakeElement('svg', {}, { namespaceURI: 'http://www.w3.org/2000/svg' });
            svg.appendChild(new FakeElement('rect', { width: '10', height: '10' }, { namespaceURI: 'http://www.w3.org/2000/svg' }));
            return new FakeDocument(svg, null);
          }
          throw new Error(`Unexpected parseFromString type: ${type}`);
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.serialize();
        }
      },
    );

    const result = sanitizeMarkupDocument('<html/>', 'application/xhtml+xml');
    expect(result.mediaType).toBe('application/xhtml+xml');

    // Valid percent-encoded SVG data URI is preserved and re-encoded cleanly
    const percentSrc = imgPercent.getAttribute('src');
    expect(percentSrc).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    expect(decodeURIComponent(percentSrc!.split(',')[1]!)).toContain('<rect width="10" height="10"></rect>');

    // Malicious base64 SVG data URI is sanitized: <script>, <foreignObject>, onload, onclick stripped; <circle> kept
    const cleanedMaliciousSrc = imgBase64Malicious.getAttribute('src');
    expect(cleanedMaliciousSrc).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    const decodedMalicious = decodeURIComponent(cleanedMaliciousSrc!.split(',')[1]!);
    expect(decodedMalicious).toContain('<circle r="5"></circle>');
    expect(decodedMalicious).not.toContain('<script');
    expect(decodedMalicious).not.toContain('foreignObject');
    expect(decodedMalicious).not.toContain('onload');
    expect(decodedMalicious).not.toContain('onclick');

    // Malformed base64, malformed percent-encoding, XML parsererror, and non-<svg> root drop src without throwing
    expect(imgBadBase64.getAttribute('src')).toBeNull();
    expect(imgBadPercent.getAttribute('src')).toBeNull();
    expect(imgParserError.getAttribute('src')).toBeNull();
    expect(imgNonSvgRoot.getAttribute('src')).toBeNull();

    // Non-<img src> positions remain blocked
    expect(imgSrcsetSvg.getAttribute('srcset')).toBeNull();
    expect(anchorSvg.getAttribute('href')).toBeNull();
  });

  it('rejects comma-less SVG data URI ReDoS payloads in linear time while preserving valid parameterized SVG data URIs', () => {
    const validSvg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="12" height="12"/></svg>';
    const validBase64 = Buffer.from(validSvg, 'utf8').toString('base64');

    const imgSemicolons = new FakeElement('img', {
      src: `data:image/svg+xml${';'.repeat(10_000)}`,
      alt: 'redos-semicolons',
    });
    const imgSemicolonSpaces = new FakeElement('img', {
      src: `data:image/svg+xml${'; '.repeat(10_000)}`,
      alt: 'redos-semicolon-spaces',
    });
    const imgSpaceSemicolons = new FakeElement('img', {
      src: `data:image/svg+xml${' ;'.repeat(10_000)}`,
      alt: 'redos-space-semicolons',
    });
    const imgNonSvgSuffix = new FakeElement('img', {
      src: `data:image/svg+xml2,${encodeURIComponent(validSvg)}`,
      alt: 'non-svg-suffix',
    });
    const imgMissingSemicolonParam = new FakeElement('img', {
      src: `data:image/svg+xml base64,${validBase64}`,
      alt: 'missing-semicolon-param',
    });
    const imgValidSpacedParams = new FakeElement('img', {
      src: `data: image/svg+xml ; charset=utf-8 ; base64 , ${validBase64}`,
      alt: 'valid-spaced-params',
    });
    const imgValidSpacedNoParams = new FakeElement('img', {
      src: `data:image/svg+xml   ,${encodeURIComponent(validSvg)}`,
      alt: 'valid-spaced-no-params',
    });

    const head = new FakeElement('head');
    const body = new FakeElement('body');
    body.appendChild(imgSemicolons);
    body.appendChild(imgSemicolonSpaces);
    body.appendChild(imgSpaceSemicolons);
    body.appendChild(imgNonSvgSuffix);
    body.appendChild(imgMissingSemicolonParam);
    body.appendChild(imgValidSpacedParams);
    body.appendChild(imgValidSpacedNoParams);
    const root = new FakeElement('html');
    root.appendChild(head);
    root.appendChild(body);
    const mainDoc = new FakeDocument(root, head);

    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(_markup: string, type: string): FakeDocument {
          if (type === 'application/xhtml+xml') {
            return mainDoc;
          }
          if (type === 'image/svg+xml') {
            const svg = new FakeElement('svg', {}, { namespaceURI: 'http://www.w3.org/2000/svg' });
            svg.appendChild(new FakeElement('rect', { width: '12', height: '12' }, { namespaceURI: 'http://www.w3.org/2000/svg' }));
            return new FakeDocument(svg, null);
          }
          throw new Error(`Unexpected parseFromString type: ${type}`);
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.serialize();
        }
      },
    );

    const startMs = performance.now();
    const result = sanitizeMarkupDocument('<html/>', 'application/xhtml+xml');
    const elapsedMs = performance.now() - startMs;

    expect(result.mediaType).toBe('application/xhtml+xml');
    expect(elapsedMs).toBeLessThan(250);

    // Comma-less ReDoS payloads and malformed SVG data URIs fall through to isUnsafeUri and are stripped
    expect(imgSemicolons.getAttribute('src')).toBeNull();
    expect(imgSemicolonSpaces.getAttribute('src')).toBeNull();
    expect(imgSpaceSemicolons.getAttribute('src')).toBeNull();
    expect(imgNonSvgSuffix.getAttribute('src')).toBeNull();
    expect(imgMissingSemicolonParam.getAttribute('src')).toBeNull();

    // Valid SVG data URIs with optional whitespace and parameters are sanitized and preserved
    const spacedParamsSrc = imgValidSpacedParams.getAttribute('src');
    expect(spacedParamsSrc).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    expect(decodeURIComponent(spacedParamsSrc!.split(',')[1]!)).toContain('<rect width="12" height="12"></rect>');

    const spacedNoParamsSrc = imgValidSpacedNoParams.getAttribute('src');
    expect(spacedNoParamsSrc).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    expect(decodeURIComponent(spacedNoParamsSrc!.split(',')[1]!)).toContain('<rect width="12" height="12"></rect>');
  });

  it('strips noscript, noembed, noframes, xmp, and plaintext in text/html and downgraded namespace-less application/xhtml+xml chapters', () => {
    const buildHostileHtmlDoc = (rootNamespaceURI: string | null): FakeDocument => {
      const head = new FakeElement('head', {}, { namespaceURI: rootNamespaceURI });
      const body = new FakeElement('body', {}, { namespaceURI: rootNamespaceURI });
      body.appendChild(new FakeElement('p', {}, { textContent: 'Safe chapter text', namespaceURI: rootNamespaceURI }));

      const noscript = new FakeElement('noscript', {}, { namespaceURI: rootNamespaceURI });
      noscript.appendChild(
        new FakeElement(
          'p',
          { title: '</noscript><script>window.__kathaPwned = true;</script>' },
          { textContent: 'Fallback', namespaceURI: rootNamespaceURI },
        ),
      );
      body.appendChild(noscript);
      body.appendChild(new FakeElement('NOSCRIPT', {}, { textContent: 'Uppercase noscript', namespaceURI: rootNamespaceURI }));
      body.appendChild(new FakeElement('noembed', {}, { textContent: '<script>1</script>', namespaceURI: rootNamespaceURI }));
      body.appendChild(new FakeElement('noframes', {}, { textContent: '<script>2</script>', namespaceURI: rootNamespaceURI }));
      body.appendChild(new FakeElement('xmp', {}, { textContent: '<script>3</script>', namespaceURI: rootNamespaceURI }));
      body.appendChild(new FakeElement('plaintext', {}, { textContent: '<script>4</script>', namespaceURI: rootNamespaceURI }));

      const root = new FakeElement('html', {}, { namespaceURI: rootNamespaceURI });
      root.appendChild(head);
      root.appendChild(body);
      return new FakeDocument(root, head);
    };

    const parsedTypes: string[] = [];
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(_markup: string, type: string): FakeDocument {
          parsedTypes.push(type);
          if (type === 'application/xhtml+xml') {
            // Simulate a namespace-less XHTML document that triggers downgrade to text/html
            return buildHostileHtmlDoc(null);
          }
          if (type === 'text/html') {
            return buildHostileHtmlDoc('http://www.w3.org/1999/xhtml');
          }
          throw new Error(`Unexpected parseFromString type: ${type}`);
        }
      },
    );

    const htmlResult = sanitizeMarkupDocument('<!doctype html><html><body></body></html>', 'text/html; charset=utf-8');
    expect(htmlResult.mediaType).toBe('text/html');
    expect(htmlResult.content).toContain('Safe chapter text');
    expect(htmlResult.content).toContain(STRICT_EPUB_CSP);
    for (const forbidden of ['<noscript', '<NOSCRIPT', '<noembed', '<noframes', '<xmp', '<plaintext', '__kathaPwned']) {
      expect(htmlResult.content).not.toContain(forbidden);
    }

    parsedTypes.length = 0;
    const downgradedResult = sanitizeMarkupDocument('<html><body></body></html>', 'application/xhtml+xml');
    expect(parsedTypes).toEqual(['application/xhtml+xml', 'text/html', 'text/html']);
    expect(downgradedResult.mediaType).toBe('text/html');
    expect(downgradedResult.content).toContain('Safe chapter text');
    expect(downgradedResult.content).toContain(STRICT_EPUB_CSP);
    for (const forbidden of ['<noscript', '<NOSCRIPT', '<noembed', '<noframes', '<xmp', '<plaintext', '__kathaPwned']) {
      expect(downgradedResult.content).not.toContain(forbidden);
    }
  });

  it('inserts STRICT_EPUB_CSP into a leading direct XHTML <head> for SVG-head, nested-head, and trailing-head XHTML/XML chapters', () => {
    const XHTML_NS = 'http://www.w3.org/1999/xhtml';
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const mediaTypes = ['application/xhtml+xml', 'application/xml', 'text/xml'] as const;

    const blobUrls: string[] = [];
    const originalCreateObjectURL = URL.createObjectURL;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:http://localhost:4173/head-test-${blobUrls.length}`;
      blobUrls.push(url);
      return url;
    });

    try {
      for (const mediaType of mediaTypes) {
        // Case 1: Direct SVG-namespaced <head> child before <body>, plus <svg><head/></svg> inside <body>
        {
          const svgDirectHead = new FakeElement('head', {}, { namespaceURI: SVG_NS });
          const svgNestedHead = new FakeElement('head', {}, { namespaceURI: SVG_NS });
          const svg = new FakeElement('svg', {}, { namespaceURI: SVG_NS });
          svg.appendChild(svgNestedHead);
          const body = new FakeElement('body');
          body.appendChild(svg);
          body.appendChild(new FakeElement('p', { style: 'color: navy' }, { textContent: 'SVG head chapter' }));
          const root = new FakeElement('html');
          root.appendChild(svgDirectHead);
          root.appendChild(body);
          const fakeDoc = new FakeDocument(root, null);
          // Even if querySelector('head') would return the SVG head, ensureHeadElement must ignore it
          vi.spyOn(fakeDoc, 'querySelector').mockImplementation((sel) => (sel === 'head' ? svgDirectHead : null));

          vi.stubGlobal('DOMParser', class { parseFromString(): FakeDocument { return fakeDoc; } });
          vi.stubGlobal('XMLSerializer', class { serializeToString(doc: FakeDocument): string { return doc.serialize(); } });

          const result = sanitizeMarkupDocument('<html/>', mediaType);
          expect(result.mediaType).toBe('application/xhtml+xml');
          const createdHead = root.children[0]!;
          expect(createdHead).not.toBe(svgDirectHead);
          expect(createdHead.namespaceURI).toBe(XHTML_NS);
          expect(createdHead.localName).toBe('head');
          expect(root.children.indexOf(createdHead)).toBeLessThan(root.children.indexOf(body));
          expect(createdHead.children[0]?.localName).toBe('meta');
          expect(createdHead.children[0]?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
          expect(createdHead.children[0]?.getAttribute('content')).toBe(STRICT_EPUB_CSP);
          expect(createdHead.children.some((c) => c.localName === 'link' && c.getAttribute('rel') === 'stylesheet')).toBe(true);
          // Foreign-namespace heads are preserved untouched without receiving CSP or stylesheets
          expect(root.children).toContain(svgDirectHead);
          expect(svg.children).toContain(svgNestedHead);
          expect(svgDirectHead.children).toHaveLength(0);
          expect(svgNestedHead.children).toHaveLength(0);
        }

        // Case 2: XHTML <head> nested inside <body>
        {
          const nestedHead = new FakeElement('head');
          const body = new FakeElement('body');
          body.appendChild(nestedHead);
          body.appendChild(new FakeElement('p', { style: 'color: green' }, { textContent: 'Nested head chapter' }));
          const root = new FakeElement('html');
          root.appendChild(body);
          const fakeDoc = new FakeDocument(root, null);

          vi.stubGlobal('DOMParser', class { parseFromString(): FakeDocument { return fakeDoc; } });
          vi.stubGlobal('XMLSerializer', class { serializeToString(doc: FakeDocument): string { return doc.serialize(); } });

          const result = sanitizeMarkupDocument('<html/>', mediaType);
          expect(result.mediaType).toBe('application/xhtml+xml');
          const createdHead = root.children[0]!;
          expect(createdHead).not.toBe(nestedHead);
          expect(createdHead.namespaceURI).toBe(XHTML_NS);
          expect(createdHead.localName).toBe('head');
          expect(root.children.indexOf(createdHead)).toBeLessThan(root.children.indexOf(body));
          expect(createdHead.children[0]?.localName).toBe('meta');
          expect(createdHead.children[0]?.getAttribute('content')).toBe(STRICT_EPUB_CSP);
          expect(createdHead.children.some((c) => c.localName === 'link' && c.getAttribute('rel') === 'stylesheet')).toBe(true);
          expect(nestedHead.children).toHaveLength(0);
        }

        // Case 3: XHTML <head> placed after <body>
        {
          const trailingHead = new FakeElement('head');
          const body = new FakeElement('body');
          body.appendChild(new FakeElement('p', { style: 'color: maroon' }, { textContent: 'Trailing head chapter' }));
          const root = new FakeElement('html');
          root.appendChild(body);
          root.appendChild(trailingHead);
          // Even if doc.head pointed to the trailing <head>, ensureHeadElement must insert a leading <head> before <body>
          const fakeDoc = new FakeDocument(root, trailingHead);

          vi.stubGlobal('DOMParser', class { parseFromString(): FakeDocument { return fakeDoc; } });
          vi.stubGlobal('XMLSerializer', class { serializeToString(doc: FakeDocument): string { return doc.serialize(); } });

          const result = sanitizeMarkupDocument('<html/>', mediaType);
          expect(result.mediaType).toBe('application/xhtml+xml');
          const createdHead = root.children[0]!;
          expect(createdHead).not.toBe(trailingHead);
          expect(createdHead.namespaceURI).toBe(XHTML_NS);
          expect(createdHead.localName).toBe('head');
          expect(root.children.indexOf(createdHead)).toBeLessThan(root.children.indexOf(body));
          expect(createdHead.children[0]?.localName).toBe('meta');
          expect(createdHead.children[0]?.getAttribute('content')).toBe(STRICT_EPUB_CSP);
          expect(createdHead.children.some((c) => c.localName === 'link' && c.getAttribute('rel') === 'stylesheet')).toBe(true);
          expect(trailingHead.children).toHaveLength(0);
        }

        // Case 4: Valid leading direct XHTML <head> before <body> is reused without duplication
        {
          const existingHead = new FakeElement('head');
          existingHead.appendChild(new FakeElement('title', {}, { textContent: 'Chapter' }));
          const body = new FakeElement('body');
          body.appendChild(new FakeElement('p', {}, { textContent: 'Standard chapter' }));
          const root = new FakeElement('html');
          root.appendChild(existingHead);
          root.appendChild(body);
          const fakeDoc = new FakeDocument(root, existingHead);

          vi.stubGlobal('DOMParser', class { parseFromString(): FakeDocument { return fakeDoc; } });
          vi.stubGlobal('XMLSerializer', class { serializeToString(doc: FakeDocument): string { return doc.serialize(); } });

          sanitizeMarkupDocument('<html/>', mediaType);
          expect(root.children).toHaveLength(2);
          expect(root.children[0]).toBe(existingHead);
          expect(existingHead.children[0]?.localName).toBe('meta');
          expect(existingHead.children[0]?.getAttribute('content')).toBe(STRICT_EPUB_CSP);
        }

        // Case 5: Uppercase <HTML> root in XHTML namespace must be wrapped in lowercase XHTML <html> with leading <head> CSP
        {
          const innerHead = new FakeElement('head');
          const body = new FakeElement('body');
          body.appendChild(new FakeElement('p', { style: 'color: teal' }, { textContent: 'Uppercase HTML root' }));
          const upperRoot = new FakeElement('HTML');
          upperRoot.appendChild(innerHead);
          upperRoot.appendChild(body);
          const fakeDoc = new FakeDocument(upperRoot, innerHead);

          vi.stubGlobal('DOMParser', class { parseFromString(): FakeDocument { return fakeDoc; } });
          vi.stubGlobal('XMLSerializer', class { serializeToString(doc: FakeDocument): string { return doc.serialize(); } });

          const result = sanitizeMarkupDocument('<HTML/>', mediaType);
          expect(result.mediaType).toBe('application/xhtml+xml');
          expect(fakeDoc.documentElement).not.toBe(upperRoot);
          expect(fakeDoc.documentElement.namespaceURI).toBe(XHTML_NS);
          expect(fakeDoc.documentElement.localName).toBe('html');
          const wrappedHead = fakeDoc.documentElement.children[0]!;
          expect(wrappedHead.namespaceURI).toBe(XHTML_NS);
          expect(wrappedHead.localName).toBe('head');
          expect(wrappedHead.children[0]?.localName).toBe('meta');
          expect(wrappedHead.children[0]?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
          expect(wrappedHead.children[0]?.getAttribute('content')).toBe(STRICT_EPUB_CSP);
          expect(wrappedHead.children.some((c) => c.localName === 'link' && c.getAttribute('rel') === 'stylesheet')).toBe(true);
          const wrappedBody = fakeDoc.documentElement.children[1]!;
          expect(wrappedBody.localName).toBe('body');
          expect(wrappedBody.children).toContain(upperRoot);
        }

        // Case 6: Uppercase <HEAD> direct child under lowercase <html> must be ignored in favor of a new leading lowercase <head>
        {
          const upperHead = new FakeElement('HEAD');
          const body = new FakeElement('body');
          body.appendChild(new FakeElement('p', { style: 'color: purple' }, { textContent: 'Uppercase HEAD element' }));
          const root = new FakeElement('html');
          root.appendChild(upperHead);
          root.appendChild(body);
          const fakeDoc = new FakeDocument(root, upperHead);

          vi.stubGlobal('DOMParser', class { parseFromString(): FakeDocument { return fakeDoc; } });
          vi.stubGlobal('XMLSerializer', class { serializeToString(doc: FakeDocument): string { return doc.serialize(); } });

          const result = sanitizeMarkupDocument('<html/>', mediaType);
          expect(result.mediaType).toBe('application/xhtml+xml');
          const createdHead = root.children[0]!;
          expect(createdHead).not.toBe(upperHead);
          expect(createdHead.namespaceURI).toBe(XHTML_NS);
          expect(createdHead.localName).toBe('head');
          expect(root.children.indexOf(createdHead)).toBeLessThan(root.children.indexOf(upperHead));
          expect(createdHead.children[0]?.localName).toBe('meta');
          expect(createdHead.children[0]?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
          expect(createdHead.children[0]?.getAttribute('content')).toBe(STRICT_EPUB_CSP);
          expect(createdHead.children.some((c) => c.localName === 'link' && c.getAttribute('rel') === 'stylesheet')).toBe(true);
          expect(upperHead.children).toHaveLength(0);
        }

        // Case 7: Pre-head sibling element ahead of lowercase <head> must cause a new leading <head> at root.firstChild
        {
          const preHeadSibling = new FakeElement('div', { id: 'pre-head' }, { textContent: 'Pre-head sibling' });
          const laterHead = new FakeElement('head');
          const body = new FakeElement('body');
          body.appendChild(new FakeElement('p', { style: 'color: olive' }, { textContent: 'Pre-head sibling chapter' }));
          const root = new FakeElement('html');
          root.appendChild(preHeadSibling);
          root.appendChild(laterHead);
          root.appendChild(body);
          const fakeDoc = new FakeDocument(root, laterHead);

          vi.stubGlobal('DOMParser', class { parseFromString(): FakeDocument { return fakeDoc; } });
          vi.stubGlobal('XMLSerializer', class { serializeToString(doc: FakeDocument): string { return doc.serialize(); } });

          const result = sanitizeMarkupDocument('<html/>', mediaType);
          expect(result.mediaType).toBe('application/xhtml+xml');
          const createdHead = root.children[0]!;
          expect(createdHead).not.toBe(laterHead);
          expect(createdHead.namespaceURI).toBe(XHTML_NS);
          expect(createdHead.localName).toBe('head');
          expect(root.children.indexOf(createdHead)).toBeLessThan(root.children.indexOf(preHeadSibling));
          expect(createdHead.children[0]?.localName).toBe('meta');
          expect(createdHead.children[0]?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
          expect(createdHead.children[0]?.getAttribute('content')).toBe(STRICT_EPUB_CSP);
          expect(createdHead.children.some((c) => c.localName === 'link' && c.getAttribute('rel') === 'stylesheet')).toBe(true);
          expect(laterHead.children).toHaveLength(0);
        }
      }
    } finally {
      URL.createObjectURL = originalCreateObjectURL;
    }
  });

  it('preserves http:, https:, and mailto: exclusively on anchors while stripping disallowed schemes and remote subresources', () => {
    const head = new FakeElement('head');
    const body = new FakeElement('body');

    const unsafeLinks = [
      new FakeElement('a', { id: 'tel', href: 'tel:+15551234567' }, { textContent: 'Call' }),
      new FakeElement('area', { id: 'ftp', href: 'ftp://evil.example/file.zip' }),
      new FakeElement('a', { id: 'file', href: 'file:///etc/passwd' }, { textContent: 'File' }),
      new FakeElement('a', { id: 'fs', href: 'filesystem:https://evil.example/temp' }, { textContent: 'FS' }),
      new FakeElement('a', { id: 'vs', href: 'view-source:https://evil.example/' }, { textContent: 'Source' }),
      new FakeElement('a', { id: 'custom', href: 'custom-app://open?id=1' }, { textContent: 'App' }),
      new FakeElement('a', { id: 'obf', href: 'm\tailto:obf@evil.example' }, { textContent: 'Obf' }),
      new FakeElement('a', { id: 'proto-rel', href: '//evil.example/page' }, { textContent: 'ProtoRel' }),
      new FakeElement('a', { id: 'js', href: 'javascript:alert(1)' }, { textContent: 'JS' }),
      new FakeElement('a', { id: 'data-html', href: 'data:text/html,<script>alert(1)</script>' }, { textContent: 'Data' }),
    ];
    for (const el of unsafeLinks) {
      body.appendChild(el);
    }

    const allowedExternalLinks = [
      new FakeElement('a', { id: 'https', href: 'https://www.w3.org/TR/epub-rs-33/' }, { textContent: 'W3C' }),
      new FakeElement('a', { id: 'http', href: 'http://example.org/docs' }, { textContent: 'HTTP' }),
      new FakeElement('a', { id: 'mailto', href: 'mailto:public-epub-wg@w3.org' }, { textContent: 'Mail' }),
      new FakeElement('area', { id: 'area-https', href: 'https://example.org/map' }),
    ];
    for (const el of allowedExternalLinks) {
      body.appendChild(el);
    }

    const remoteSubresources = [
      new FakeElement('img', { id: 'remote-img', src: 'https://evil.example/tracker.png' }),
      new FakeElement('source', { id: 'remote-source', src: 'http://evil.example/audio.mp3' }),
      new FakeElement('link', { id: 'remote-link', rel: 'stylesheet', href: 'https://evil.example/style.css' }),
      new FakeElement('img', { id: 'mailto-img', src: 'mailto:tracker@evil.example' }),
    ];
    for (const el of remoteSubresources) {
      body.appendChild(el);
    }

    const svg = new FakeElement('svg', {}, { namespaceURI: 'http://www.w3.org/2000/svg' });
    const svgUnsafeLink = new FakeElement(
      'a',
      { id: 'svg-msdt', 'xlink:href': 'ms-msdt:/id%20PCWDiagnostic' },
      { namespaceURI: 'http://www.w3.org/2000/svg' },
    );
    const svgAllowedLink = new FakeElement(
      'a',
      { id: 'svg-https', 'xlink:href': 'https://example.org/svg-ref' },
      { namespaceURI: 'http://www.w3.org/2000/svg' },
    );
    const svgRemoteUse = new FakeElement(
      'use',
      { id: 'svg-remote-use', 'xlink:href': 'https://evil.example/sprite.svg#icon' },
      { namespaceURI: 'http://www.w3.org/2000/svg' },
    );
    svg.appendChild(svgUnsafeLink);
    svg.appendChild(svgAllowedLink);
    svg.appendChild(svgRemoteUse);
    body.appendChild(svg);

    const safeRelative = new FakeElement('a', { id: 'safe-rel', href: 'chapter2.xhtml#sec1' }, { textContent: 'Ch 2' });
    const safeFragment = new FakeElement('a', { id: 'safe-frag', href: '#fn1' }, { textContent: 'Footnote' });
    const safeBlobImg = new FakeElement('img', { id: 'safe-blob', src: 'blob:http://localhost:4173/img1' });
    const safeDataImg = new FakeElement('img', { id: 'safe-data', src: 'data:image/png;base64,iVBORw0KGgo=' });
    body.appendChild(safeRelative);
    body.appendChild(safeFragment);
    body.appendChild(safeBlobImg);
    body.appendChild(safeDataImg);

    const root = new FakeElement('html');
    root.appendChild(head);
    root.appendChild(body);
    const fakeDoc = new FakeDocument(root, head);

    vi.stubGlobal('DOMParser', class { parseFromString(): FakeDocument { return fakeDoc; } });
    vi.stubGlobal('XMLSerializer', class { serializeToString(doc: FakeDocument): string { return doc.serialize(); } });

    sanitizeMarkupDocument('<html/>', 'application/xhtml+xml');

    for (const el of unsafeLinks) {
      expect(el.getAttribute('href'), `Expected href stripped on #${el.getAttribute('id')}`).toBeNull();
    }
    expect(svgUnsafeLink.getAttribute('xlink:href')).toBeNull();
    expect(svgRemoteUse.parentNode).toBeNull();
    expect(remoteSubresources[0]!.getAttribute('src')).toBeNull();
    expect(remoteSubresources[1]!.getAttribute('src')).toBeNull();
    expect(remoteSubresources[2]!.parentNode).toBeNull();
    expect(remoteSubresources[3]!.getAttribute('src')).toBeNull();

    expect(allowedExternalLinks[0]!.getAttribute('href')).toBe('https://www.w3.org/TR/epub-rs-33/');
    expect(allowedExternalLinks[1]!.getAttribute('href')).toBe('http://example.org/docs');
    expect(allowedExternalLinks[2]!.getAttribute('href')).toBe('mailto:public-epub-wg@w3.org');
    expect(allowedExternalLinks[3]!.getAttribute('href')).toBe('https://example.org/map');
    expect(svgAllowedLink.getAttribute('xlink:href')).toBe('https://example.org/svg-ref');

    expect(safeRelative.getAttribute('href')).toBe('chapter2.xhtml#sec1');
    expect(safeFragment.getAttribute('href')).toBe('#fn1');
    expect(safeBlobImg.getAttribute('src')).toBe('blob:http://localhost:4173/img1');
    expect(safeDataImg.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
  });

  it('normalizes all standard -epub-* CSS properties across stylesheets and inline styles', () => {
    const standardProps: ReadonlyArray<[string, string, string]> = [
      ['-epub-hyphens', 'hyphens', 'auto'],
      ['-epub-line-break', 'line-break', 'strict'],
      ['-epub-text-align-last', 'text-align-last', 'justify'],
      ['-epub-text-emphasis', 'text-emphasis', 'filled dot blue'],
      ['-epub-text-emphasis-style', 'text-emphasis-style', 'open circle'],
      ['-epub-text-emphasis-color', 'text-emphasis-color', 'blue'],
      ['-epub-text-emphasis-position', 'text-emphasis-position', 'over left'],
      ['-epub-text-orientation', 'text-orientation', 'upright'],
      ['-epub-text-transform', 'text-transform', 'uppercase'],
      ['-epub-text-underline-position', 'text-underline-position', 'under left'],
      ['-epub-word-break', 'word-break', 'keep-all'],
      ['-epub-writing-mode', 'writing-mode', 'vertical-rl'],
    ];

    for (const [prefixed, standard, value] of standardProps) {
      // Inline style at start of string (with and without trailing semicolon)
      expect(sanitizeCss(`${prefixed}: ${value};`)).toBe(`${standard}: ${value};`);
      expect(sanitizeCss(`  ${prefixed}: ${value}`)).toBe(`  ${standard}: ${value}`);
      // After `;`
      expect(sanitizeCss(`margin: 1em; ${prefixed}: ${value};`)).toBe(`margin: 1em; ${standard}: ${value};`);
      // After `{`
      expect(sanitizeCss(`p { ${prefixed}: ${value}; }`)).toBe(`p { ${standard}: ${value}; }`);
      expect(sanitizeCss(`p{${prefixed}:${value}}`)).toBe(`p{${standard}:${value}}`);
      // Case-insensitive + !important
      expect(sanitizeCss(`p { ${prefixed.toUpperCase()}: ${value} !important; }`)).toBe(
        `p { ${standard}: ${value} !important; }`,
      );
    }
  });

  it('maps legacy EPUB 3.0 properties and values to modern CSS equivalents', () => {
    // -epub-text-combine-horizontal -> text-combine-upright
    expect(sanitizeCss('.tcy { -epub-text-combine-horizontal: all; }')).toBe('.tcy { text-combine-upright: all; }');
    expect(sanitizeCss('.tcy { -epub-text-combine-horizontal: none; }')).toBe('.tcy { text-combine-upright: none; }');

    // -epub-text-combine: horizontal -> text-combine-upright: all; none -> none
    expect(sanitizeCss('.tcy { -epub-text-combine: horizontal; }')).toBe('.tcy { text-combine-upright: all; }');
    expect(sanitizeCss('.tcy { -EPUB-Text-Combine: Horizontal !important; }')).toBe(
      '.tcy { text-combine-upright: all !important; }',
    );
    expect(sanitizeCss('.tcy { -epub-text-combine: none; }')).toBe('.tcy { text-combine-upright: none; }');
    expect(sanitizeCss('-epub-text-combine: horizontal')).toBe('text-combine-upright: all');

    // text-transform: -epub-fullwidth and -epub-text-transform: -epub-fullwidth -> text-transform: full-width
    expect(sanitizeCss('margin: 1em; text-transform: -epub-fullwidth;')).toBe(
      'margin: 1em; text-transform: full-width;',
    );
    expect(sanitizeCss('-epub-text-transform: -epub-fullwidth;')).toBe('text-transform: full-width;');
    expect(sanitizeCss('p { text-transform: uppercase -EPUB-FULLWIDTH !important; }')).toBe(
      'p { text-transform: uppercase full-width !important; }',
    );
    expect(sanitizeCss('p { text-transform: none; }')).toBe('p { text-transform: none; }');

    // text-orientation: sideways-right and -epub-text-orientation: sideways-right -> text-orientation: sideways
    expect(sanitizeCss('.o { text-orientation: sideways-right; }')).toBe('.o { text-orientation: sideways; }');
    expect(sanitizeCss('.o { -epub-text-orientation: sideways-right; }')).toBe('.o { text-orientation: sideways; }');
    expect(sanitizeCss('-epub-text-orientation: SIDEWAYS-RIGHT !important')).toBe(
      'text-orientation: sideways !important',
    );
    expect(sanitizeCss('.o { -epub-text-orientation: mixed; }')).toBe('.o { text-orientation: mixed; }');
  });

  it('does not rewrite -epub- substrings inside quoted strings, URLs, or selectors', () => {
    const css = [
      '.-epub-hyphens { color: red; }',
      '#-epub-word-break { color: blue; }',
      '[data-prop="-epub-writing-mode: vertical-rl"] { color: green; }',
      'text-transform:hover { color: purple; }',
      '.note::before { content: "-epub-hyphens: auto; text-transform: -epub-fullwidth; -epub-text-combine: horizontal"; }',
      ".alt::after { content: '-epub-writing-mode: vertical-rl; text-orientation: sideways-right'; }",
      '.bg { background-image: url(-epub-writing-mode/bg.png); }',
      '.bg2 { background-image: url("-epub-text-combine/icon.png"); }',
      '.custom { --my-var: -epub-fullwidth; }',
    ].join('\n');

    expect(sanitizeCss(css)).toBe(css);

    // Ensure identifier boundaries prevent partial keyword rewrites
    expect(sanitizeCss('p { -epub-writing-mode: horizontal-tb; }')).toBe('p { writing-mode: horizontal-tb; }');
    expect(sanitizeCss('p { text-orientation: sideways-right-custom; }')).toBe(
      'p { text-orientation: sideways-right-custom; }',
    );
    expect(sanitizeCss('p { text-transform: -epub-fullwidth-extra; }')).toBe(
      'p { text-transform: -epub-fullwidth-extra; }',
    );
  });

  it('ignores Object.prototype property names like constructor and __proto__ during EPUB CSS normalization', () => {
    const css = 'p { constructor: 1; __proto__: foo; toString: bar; valueOf: baz; -epub-hyphens: auto; }';
    expect(sanitizeCss(css)).toBe(
      'p { constructor: 1; __proto__: foo; toString: bar; valueOf: baz; hyphens: auto; }',
    );
  });

  it('neutralizes backslash protocol-relative URLs in CSS url()', () => {
    expect(sanitizeCss('a { background: url("\\\\\\\\evil.example/a.png"); }')).toBe('a { background: none; }');
    expect(sanitizeCss('a { background: url("/\\\\evil.example/b.png"); }')).toBe('a { background: none; }');
    expect(sanitizeCss('a { background: url("\\\\/evil.example/c.png"); }')).toBe('a { background: none; }');
  });

  it('normalizes -epub-* CSS across <style> blocks, inline style attributes, and external text/css resources while preserving security sanitization', async () => {
    const createdBlobs: string[] = [];
    const blobPayloads: string[] = [];
    vi.stubGlobal('URL', {
      createObjectURL: (blob: Blob) => {
        const id = `blob:http://localhost:4173/epub-css-${createdBlobs.length}`;
        createdBlobs.push(id);
        void blob.text().then((t) => blobPayloads.push(t));
        return id;
      },
      revokeObjectURL: () => undefined,
    });

    // 1. <style> block + inline style attribute via sanitizeMarkupDocument
    const head = new FakeElement('head');
    const styleEl = new FakeElement(
      'style',
      {},
      {
        textContent:
          '@import "https://evil.example/a.css"; .tcy { -epub-text-combine: horizontal; } .v { -epub-text-orientation: sideways-right; }',
      },
    );
    head.appendChild(styleEl);

    const body = new FakeElement('body', { style: '-epub-writing-mode: vertical-rl;' });
    const para = new FakeElement(
      'p',
      { style: 'margin: 1em; text-transform: -epub-fullwidth; -epub-hyphens: auto;' },
      { textContent: 'Hello' },
    );
    body.appendChild(para);

    const root = new FakeElement('html');
    root.appendChild(head);
    root.appendChild(body);
    const fakeDoc = new FakeDocument(root, head);

    vi.stubGlobal('DOMParser', class { parseFromString(): FakeDocument { return fakeDoc; } });
    vi.stubGlobal('XMLSerializer', class { serializeToString(doc: FakeDocument): string { return doc.serialize(); } });

    sanitizeMarkupDocument('<html/>', 'application/xhtml+xml');
    await new Promise((r) => setTimeout(r, 0));

    expect(blobPayloads.length).toBeGreaterThanOrEqual(2);
    const styleSheetCss = blobPayloads[0]!;
    expect(styleSheetCss).not.toContain('evil.example');
    expect(styleSheetCss).toContain('text-combine-upright: all;');
    expect(styleSheetCss).toContain('text-orientation: sideways;');

    const inlineSheetCss = blobPayloads[1]!;
    expect(inlineSheetCss).toContain('writing-mode: vertical-rl;');
    expect(inlineSheetCss).toContain('text-transform: full-width;');
    expect(inlineSheetCss).toContain('hyphens: auto;');

    // 2. External text/css resource via attachSecurityTransforms
    const target = new EventTarget();
    attachSecurityTransforms(target);
    const detail: { data: string | Blob | Promise<string | Blob>; type?: string | Promise<string> } = {
      data: 'body { -epub-line-break: strict; background: url("https://evil.example/p.png"); }',
      type: 'text/css',
    };
    target.dispatchEvent(new CustomEvent('data', { detail }));
    const outCss = await detail.data;
    expect(typeof outCss).toBe('string');
    expect(outCss).toContain('line-break: strict;');
    expect(outCss).not.toContain('evil.example');
  });

  it('wraps spine and top-level raster images in STRICT_EPUB_CSP XHTML and revokes all created blob URLs', async () => {
    const createdBlobs: Array<{ url: string; blob: Blob }> = [];
    const revokedUrls: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      const url = `blob:raster-spine-${createdBlobs.length}`;
      createdBlobs.push({ url, blob: obj as Blob });
      return url;
    });
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revokedUrls.push(url);
    });

    const target = new EventTarget();
    const handle = attachSecurityTransforms(target, { spineHrefs: new Set(['EPUB/images/A.png']) });

    // 1. Spine raster image (isSpineItem = true, isTopLevel unset)
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const spineDetail: {
      data: Blob | string | Promise<Blob | string>;
      type: string | Promise<string>;
      name: string;
    } = {
      data: new Blob([pngBytes], { type: 'image/png' }),
      type: 'image/png',
      name: 'EPUB/images/A.png',
    };
    target.dispatchEvent(new CustomEvent('data', { detail: spineDetail }));

    const wrappedHtml = await spineDetail.data;
    expect(await spineDetail.type).toBe('application/xhtml+xml');
    expect(typeof wrappedHtml).toBe('string');
    expect(wrappedHtml).toContain(`content="${STRICT_EPUB_CSP}"`);
    expect(wrappedHtml).toContain('http-equiv="Content-Security-Policy"');
    expect(wrappedHtml).toContain('href="blob:raster-spine-1"');
    expect(wrappedHtml).toContain('src="blob:raster-spine-0"');
    expect(wrappedHtml).not.toContain('style=');
    expect(wrappedHtml).not.toContain('<style');

    // Verify image blob preserves raw bytes and MIME, and reset stylesheet is text/css
    expect(createdBlobs).toHaveLength(2);
    expect(createdBlobs[0]!.blob.type).toBe('image/png');
    expect(Array.from(new Uint8Array(await createdBlobs[0]!.blob.arrayBuffer()))).toEqual(Array.from(pngBytes));
    expect(createdBlobs[1]!.blob.type).toBe('text/css');
    const resetCss = await createdBlobs[1]!.blob.text();
    expect(resetCss).toContain('max-width: 100%');
    expect(resetCss).toContain('max-height: 100%');

    // 2. Top-level raster image without spineHrefs match (isTopLevel = true)
    const topLevelDetail: {
      data: Blob | string | Promise<Blob | string>;
      type: string | Promise<string>;
      name: string;
      isTopLevel: boolean;
    } = {
      data: new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }),
      type: 'IMAGE/JPEG; charset=binary',
      name: 'EPUB/images/B.jpg',
      isTopLevel: true,
    };
    target.dispatchEvent(new CustomEvent('data', { detail: topLevelDetail }));

    const wrappedJpeg = await topLevelDetail.data;
    expect(await topLevelDetail.type).toBe('application/xhtml+xml');
    expect(wrappedJpeg).toContain(`content="${STRICT_EPUB_CSP}"`);
    expect(wrappedJpeg).toContain('src="blob:raster-spine-2"');
    expect(wrappedJpeg).toContain('href="blob:raster-spine-3"');
    expect(createdBlobs[2]!.blob.type).toBe('image/jpeg');
    expect(createdBlobs[3]!.blob.type).toBe('text/css');

    // 3. Embedded subresource raster image (!isSpineItem && !isTopLevel) passes through untouched
    const subresourceBlob = new Blob([pngBytes], { type: 'image/png' });
    const subresourceDetail: {
      data: Blob | string | Promise<Blob | string>;
      type: string | Promise<string>;
      name: string;
      isTopLevel: boolean;
    } = {
      data: subresourceBlob,
      type: 'image/png',
      name: 'EPUB/images/inline.png',
      isTopLevel: false,
    };
    target.dispatchEvent(new CustomEvent('data', { detail: subresourceDetail }));

    expect(await subresourceDetail.data).toBe(subresourceBlob);
    expect(await subresourceDetail.type).toBe('image/png');
    expect(createdBlobs).toHaveLength(4);

    // 4. Revoking handle revokes all image and stylesheet blob URLs cleanly
    handle.revokeBlobUrls();
    expect(revokedUrls).toEqual([
      'blob:raster-spine-0',
      'blob:raster-spine-1',
      'blob:raster-spine-2',
      'blob:raster-spine-3',
    ]);

    // 5. Async transform completing after revokeBlobUrls() immediately revokes its created URLs
    let resolveDeferred!: (blob: Blob) => void;
    const deferredData = new Promise<Blob>((resolve) => {
      resolveDeferred = resolve;
    });
    const lateDetail: {
      data: Blob | string | Promise<Blob | string>;
      type: string | Promise<string>;
      name: string;
      isTopLevel: boolean;
    } = {
      data: deferredData,
      type: 'image/webp',
      name: 'EPUB/images/late.webp',
      isTopLevel: true,
    };
    target.dispatchEvent(new CustomEvent('data', { detail: lateDetail }));
    resolveDeferred(new Blob([new Uint8Array([0x52, 0x49, 0x46, 0x46])], { type: 'image/webp' }));
    await lateDetail.data;
    expect(revokedUrls).toEqual([
      'blob:raster-spine-0',
      'blob:raster-spine-1',
      'blob:raster-spine-2',
      'blob:raster-spine-3',
      'blob:raster-spine-4',
      'blob:raster-spine-5',
    ]);

    createSpy.mockRestore();
    revokeSpy.mockRestore();
  });

  it('strips top-level and nested COMMENT_NODE nodes across HTML, XHTML, XML, and SVG inputs', () => {
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.serialize();
        }
      },
    );

    const mediaTypes: ReadonlyArray<{
      mediaType: string;
      rootTag: string;
      namespaceURI: string;
    }> = [
      { mediaType: 'text/html', rootTag: 'html', namespaceURI: 'http://www.w3.org/1999/xhtml' },
      { mediaType: 'application/xhtml+xml', rootTag: 'html', namespaceURI: 'http://www.w3.org/1999/xhtml' },
      { mediaType: 'application/xml', rootTag: 'html', namespaceURI: 'http://www.w3.org/1999/xhtml' },
      { mediaType: 'image/svg+xml', rootTag: 'svg', namespaceURI: 'http://www.w3.org/2000/svg' },
    ];

    for (const c of mediaTypes) {
      const root = new FakeElement(c.rootTag, {}, { namespaceURI: c.namespaceURI });
      const head =
        c.rootTag === 'html' ? new FakeElement('head', {}, { namespaceURI: c.namespaceURI }) : null;
      const container =
        c.rootTag === 'html'
          ? new FakeElement('body', {}, { namespaceURI: c.namespaceURI })
          : new FakeElement('g', {}, { namespaceURI: c.namespaceURI });
      const nestedTitle = new FakeElement('title', {}, { namespaceURI: c.namespaceURI });
      nestedTitle.appendChild(new FakeComment('</title><meta http-equiv="refresh" content="0;url=https://evil.example">'));
      container.appendChild(new FakeComment('nested-container-comment'));
      container.appendChild(nestedTitle);
      container.appendChild(new FakeElement('p', {}, { textContent: 'Visible safe text', namespaceURI: c.namespaceURI }));

      if (head) {
        head.appendChild(new FakeComment('head-comment'));
        root.appendChild(head);
      }
      root.appendChild(new FakeComment('root-child-comment'));
      root.appendChild(container);

      const fakeDoc = new FakeDocument(root, head, {
        topComments: [new FakeComment('leading-top-comment')],
        trailingComments: [new FakeComment('trailing-top-comment')],
      });

      vi.stubGlobal(
        'DOMParser',
        class {
          parseFromString(): FakeDocument {
            return fakeDoc;
          }
        },
      );

      const result = sanitizeMarkupDocument('<doc/>', c.mediaType);
      expect(result.content, c.mediaType).toContain('Visible safe text');
      expect(result.content, c.mediaType).not.toContain('<!--');
      expect(result.content, c.mediaType).not.toContain('leading-top-comment');
      expect(result.content, c.mediaType).not.toContain('trailing-top-comment');
      expect(result.content, c.mediaType).not.toContain('root-child-comment');
      expect(result.content, c.mediaType).not.toContain('nested-container-comment');
      expect(result.content, c.mediaType).not.toContain('head-comment');
      expect(result.content, c.mediaType).not.toContain('evil.example');
      expect(fakeDoc.topNodes.some((n) => n.nodeType === 8)).toBe(false);
    }
  });

  it('reaches a fixed point on valid text/html in one re-parse pass while preserving inline style markers and active blob URLs', () => {
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:html-valid-${createdUrls.length}`;
      createdUrls.push(url);
      return url;
    });
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revokedUrls.push(url);
    });

    const head = new FakeElement('head');
    head.appendChild(new FakeElement('style', {}, { textContent: 'p { color: navy; }' }));
    const body = new FakeElement('body');
    const p = new FakeElement(
      'p',
      {
        style: 'font-weight: bold;',
        'data-katha-style': 'spoofed',
        'data-katha-reader-styles': 'true',
      },
      { textContent: 'Styled legacy chapter' },
    );
    body.appendChild(p);
    const root = new FakeElement('html');
    root.appendChild(head);
    root.appendChild(body);
    const fakeDoc = new FakeDocument(root, head);

    let parseCount = 0;
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(): FakeDocument {
          parseCount++;
          return fakeDoc;
        }
      },
    );

    const result = sanitizeMarkupDocument('<html></html>', 'text/html; charset=utf-8');
    createSpy.mockRestore();
    revokeSpy.mockRestore();

    // Pass 1 sanitizes; Pass 2 confirms fixed point (1 re-parse pass)
    expect(parseCount).toBe(2);
    expect(result.mediaType).toBe('text/html');
    expect(result.content).toContain('Styled legacy chapter');
    expect(result.content).toContain('data-katha-style="s0"');
    expect(result.content).not.toContain('data-katha-style="spoofed"');
    expect(result.content).not.toContain('data-katha-reader-styles');
    expect(result.createdBlobUrls).toEqual(['blob:html-valid-0', 'blob:html-valid-1']);
    expect(revokedUrls).toEqual([]);
  });

  it('blocks mutating HTML5 payloads on re-parse, revokes inactive intermediate blob URLs, and tracks only active stylesheet URLs', () => {
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:html-mutate-${createdUrls.length}`;
      createdUrls.push(url);
      return url;
    });
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revokedUrls.push(url);
    });

    // Pass 1: produces a synthetic stylesheet blob:html-mutate-0 that will be dropped on Pass 2 mutation
    const buildPass1Doc = (): FakeDocument => {
      const head = new FakeElement('head');
      head.appendChild(new FakeElement('style', {}, { textContent: 'p { color: red; }' }));
      const body = new FakeElement('body');
      body.appendChild(new FakeElement('p', {}, { textContent: 'Pass 1 body' }));
      const root = new FakeElement('html');
      root.appendChild(head);
      root.appendChild(body);
      return new FakeDocument(root, head);
    };

    // Pass 2: simulates HTML5 re-parse mutation emerging a meta refresh, img onerror, script,
    // and a replacement <style> while dropping the Pass 1 <link>.
    const pass2Doc = (() => {
      const head = new FakeElement('head');
      head.appendChild(new FakeElement('meta', { 'http-equiv': 'refresh', content: '0;url=https://evil.example/mxss' }));
      head.appendChild(new FakeElement('style', {}, { textContent: 'p { color: green; }' }));
      const body = new FakeElement('body');
      body.appendChild(new FakeElement('img', { src: 'https://evil.example/x.png', onerror: 'window.__kathaOnError=true' }));
      body.appendChild(new FakeElement('script', {}, { textContent: 'window.__kathaPwned=true' }));
      body.appendChild(new FakeElement('p', {}, { textContent: 'Converged safe body' }));
      const root = new FakeElement('html');
      root.appendChild(head);
      root.appendChild(body);
      return new FakeDocument(root, head);
    })();

    let parseCount = 0;
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(): FakeDocument {
          parseCount++;
          if (parseCount === 1) return buildPass1Doc();
          // Pass 2 sanitizes pass2Doc in place; Pass 3 sees the already-sanitized pass2Doc and converges
          return pass2Doc;
        }
      },
    );

    const result = sanitizeMarkupDocument('<html></html>', 'text/html');
    createSpy.mockRestore();
    revokeSpy.mockRestore();

    expect(parseCount).toBe(3);
    expect(result.mediaType).toBe('text/html');
    expect(result.content).toContain('Converged safe body');
    expect(result.content).not.toContain('http-equiv="refresh"');
    expect(result.content).not.toContain('onerror');
    expect(result.content).not.toContain('<script');
    expect(result.content).not.toContain('evil.example');
    expect(result.content).toContain('blob:html-mutate-1');
    expect(result.content).not.toContain('blob:html-mutate-0');
    // Intermediate Pass 1 blob URL is revoked; only active Pass 2 blob URL stays tracked
    expect(revokedUrls).toEqual(['blob:html-mutate-0']);
    expect(result.createdBlobUrls).toEqual(['blob:html-mutate-1']);
  });

  it('fails closed to createMinimalXhtmlFallback() and revokes all intermediate blob URLs when HTML does not converge within 3 passes', () => {
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:html-diverge-${createdUrls.length}`;
      createdUrls.push(url);
      return url;
    });
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revokedUrls.push(url);
    });

    let parseCount = 0;
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(_markup: string, type: string): FakeDocument {
          if (type === 'application/xhtml+xml') {
            // Namespace-less XHTML document that downgrades to HTML sanitization
            const root = new FakeElement('html', {}, { namespaceURI: null });
            return new FakeDocument(root, null);
          }
          parseCount++;
          const head = new FakeElement('head');
          head.appendChild(new FakeElement('style', {}, { textContent: `p { opacity: 0.${parseCount}; }` }));
          const body = new FakeElement('body');
          body.appendChild(new FakeElement('p', {}, { textContent: `mutating-pass-${parseCount}` }));
          const root = new FakeElement('html');
          root.appendChild(head);
          root.appendChild(body);
          return new FakeDocument(root, head);
        }
      },
    );

    const htmlResult = sanitizeMarkupDocument('<html></html>', 'text/html');
    expect(parseCount).toBe(3);
    expect(htmlResult.mediaType).toBe('application/xhtml+xml');
    expect(htmlResult.content).toContain(`content="${STRICT_EPUB_CSP}"`);
    expect(htmlResult.content).toContain('<body/>');
    expect(htmlResult.createdBlobUrls).toEqual([]);
    expect(revokedUrls).toEqual(['blob:html-diverge-0', 'blob:html-diverge-1', 'blob:html-diverge-2']);

    // Also verify namespace-less application/xhtml+xml fallback fails closed identically
    parseCount = 0;
    createdUrls.length = 0;
    revokedUrls.length = 0;
    const downgradedResult = sanitizeMarkupDocument('<html></html>', 'application/xhtml+xml');
    createSpy.mockRestore();
    revokeSpy.mockRestore();

    expect(parseCount).toBe(3);
    expect(downgradedResult.mediaType).toBe('application/xhtml+xml');
    expect(downgradedResult.content).toContain(`content="${STRICT_EPUB_CSP}"`);
    expect(downgradedResult.content).toContain('<body/>');
    expect(downgradedResult.createdBlobUrls).toEqual([]);
    expect(revokedUrls).toEqual(['blob:html-diverge-0', 'blob:html-diverge-1', 'blob:html-diverge-2']);
  });

  it('routes text/html; charset=utf-8 identically to bare text/html in foliate-js Loader.loadItem and Loader.loadReplaced', async () => {
    const epubModule = (await import('./vendor/foliate-js/epub.js')) as unknown as {
      Loader: new (opts: {
        loadText: (href: string) => Promise<string>;
        loadBlob: (href: string) => Promise<Blob>;
        resources: { manifest: Array<{ href: string; mediaType: string }>; resolveFallback: (item: unknown) => unknown };
      }) => {
        loadItem(item: { href: string; mediaType: string }, parents?: string[]): Promise<string | null>;
        loadReplaced(item: { href: string; mediaType: string }, parents?: string[]): Promise<string | null>;
        eventTarget: EventTarget;
      };
    };

    const parsedMimeTypes: string[] = [];
    const createdBlobTypes: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      const blob = obj as Blob;
      createdBlobTypes.push(blob.type);
      return `blob:loader-test-${createdBlobTypes.length}`;
    });
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(_markup: string, type: string): FakeDocument {
          parsedMimeTypes.push(type);
          const head = new FakeElement('head');
          const body = new FakeElement('body');
          body.appendChild(new FakeElement('p', {}, { textContent: 'Chapter' }));
          const root = new FakeElement('html');
          root.appendChild(head);
          root.appendChild(body);
          const doc = new FakeDocument(root, head) as FakeDocument & {
            querySelectorAll(sel: string): FakeElement[];
          };
          doc.querySelectorAll = () => [];
          return doc;
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.serialize();
        }
      },
    );

    const makeLoader = (manifest: Array<{ href: string; mediaType: string }>) =>
      new epubModule.Loader({
        loadText: async () => '<!doctype html><html><body><p>Chapter</p></body></html>',
        loadBlob: async () => new Blob(['raw'], { type: 'application/octet-stream' }),
        resources: {
          manifest,
          resolveFallback: (item) => item,
        },
      });

    const bareItem = { href: 'OEBPS/ch1.html', mediaType: 'text/html' };
    const paramItem = { href: 'OEBPS/ch2.html', mediaType: 'text/html; charset=utf-8' };

    const loader1 = makeLoader([bareItem]);
    const loader2 = makeLoader([paramItem]);

    const dataEvents: Array<{ type: string; name: string }> = [];
    for (const loader of [loader1, loader2]) {
      loader.eventTarget.addEventListener('data', (ev) => {
        const detail = (ev as CustomEvent<{ type: string; name: string }>).detail;
        dataEvents.push({ type: detail.type, name: detail.name });
      });
    }

    const url1 = await loader1.loadItem(bareItem);
    const url2 = await loader2.loadItem(paramItem);
    // Also exercise loadReplaced directly with parameterized MIME type
    const url3 = await loader2.loadReplaced({ href: 'OEBPS/ch3.html', mediaType: 'TEXT/HTML; charset=UTF-8' });

    createSpy.mockRestore();

    expect(url1).toMatch(/^blob:loader-test-/);
    expect(url2).toMatch(/^blob:loader-test-/);
    expect(url3).toMatch(/^blob:loader-test-/);
    expect(parsedMimeTypes).toEqual(['text/html', 'text/html', 'text/html']);
    expect(dataEvents.map((e) => e.type)).toEqual(['text/html', 'text/html', 'text/html']);
    expect(createdBlobTypes).toEqual(['text/html', 'text/html', 'text/html']);
  });

  it('enforces ADR 001 adapter isolation: no file outside src/renderer/ imports from vendor/foliate-js', () => {
    const srcRoot = resolve(process.cwd(), 'src');
    const rendererRoot = resolve(srcRoot, 'renderer');

    const walkFiles = (dir: string): string[] => {
      const results: string[] = [];
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
          results.push(...walkFiles(full));
        } else if (/\.(?:ts|tsx|js|mjs)$/.test(entry)) {
          results.push(full);
        }
      }
      return results;
    };

    const filesOutsideRenderer = walkFiles(srcRoot).filter((file) => !file.startsWith(rendererRoot));
    expect(filesOutsideRenderer.length).toBeGreaterThan(0);

    for (const file of filesOutsideRenderer) {
      const content = readFileSync(file, 'utf8');
      expect(
        content,
        `${relative(process.cwd(), file)} must not import directly from foliate-js vendor directory`,
      ).not.toMatch(/vendor\/foliate-js|foliate-adapter/);
    }
  });
});

function buildDeepFakeChain(
  tagName: string,
  depth: number,
  options: { namespaceURI?: string | null; leafElement?: FakeElement } = {},
): FakeElement {
  const elemOpts = options.namespaceURI !== undefined ? { namespaceURI: options.namespaceURI } : {};
  const root = new FakeElement(tagName, {}, elemOpts);
  let current = root;
  for (let i = 1; i < depth; i++) {
    const next = new FakeElement(tagName, {}, elemOpts);
    current.appendChild(next);
    current = next;
  }
  if (options.leafElement) {
    current.appendChild(options.leafElement);
  }
  return root;
}

function measureFakeElementDepth(root: FakeElement): number {
  let maxDepth = 0;
  const stack: Array<{ el: FakeElement; depth: number }> = [{ el: root, depth: 1 }];
  while (stack.length > 0) {
    const { el, depth } = stack.pop()!;
    if (depth > maxDepth) maxDepth = depth;
    for (let i = el.children.length - 1; i >= 0; i--) {
      stack.push({ el: el.children[i]!, depth: depth + 1 });
    }
  }
  return maxDepth;
}

describe('ingress DOM depth cap, iterative traversal, and RangeError guards', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('sanitizes 15,000-level nested XHTML without RangeError and caps emitted DOM depth to MAX_SANITIZE_DOM_DEPTH', () => {
    let lastDoc: FakeDocument | null = null;
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(): FakeDocument {
          const head = new FakeElement('head');
          const body = new FakeElement('body');
          body.appendChild(new FakeElement('h1', {}, { textContent: 'Chapter 1' }));
          const leafTrap = new FakeElement('script', {}, { textContent: 'window.__pwned = true' });
          const deepChain = buildDeepFakeChain('div', 15_000, { leafElement: leafTrap });
          body.appendChild(deepChain);
          const root = new FakeElement('html');
          root.appendChild(head);
          root.appendChild(body);
          lastDoc = new FakeDocument(root, head);
          return lastDoc;
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.serialize();
        }
      },
    );

    const result = sanitizeMarkupDocument('<html/>', 'application/xhtml+xml');
    expect(result.mediaType).toBe('application/xhtml+xml');
    expect(result.content).toContain('Chapter 1');
    expect(result.content).toContain(STRICT_EPUB_CSP);
    expect(result.content).not.toContain('<script');
    expect(lastDoc).not.toBeNull();
    expect(measureFakeElementDepth(lastDoc!.documentElement)).toBeLessThanOrEqual(MAX_SANITIZE_DOM_DEPTH);
    expect(measureFakeElementDepth(lastDoc!.documentElement)).toBe(MAX_SANITIZE_DOM_DEPTH);
  });

  it('sanitizes 15,000-level nested text/html without RangeError, converges, and caps depth', () => {
    let passCount = 0;
    let lastDoc: FakeDocument | null = null;
    let cachedSerialized = '';
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(markup: string): FakeDocument {
          passCount += 1;
          if (passCount === 1) {
            const head = new FakeElement('head');
            const body = new FakeElement('body');
            body.appendChild(new FakeElement('p', { onclick: 'alert(1)' }, { textContent: 'Hello' }));
            const deepChain = buildDeepFakeChain('div', 15_000, {
              leafElement: new FakeElement('img', { src: 'https://evil.example/deep.png', onerror: 'alert(2)' }),
            });
            body.appendChild(deepChain);
            const root = new FakeElement('html');
            root.appendChild(head);
            root.appendChild(body);
            lastDoc = new FakeDocument(root, head);
            return lastDoc;
          }
          // Pass 2+: return a fresh shallow tree representing re-parsed bounded markup
          const head = new FakeElement('head');
          const body = new FakeElement('body');
          body.appendChild(new FakeElement('p', {}, { textContent: 'Hello' }));
          body.appendChild(buildDeepFakeChain('div', MAX_SANITIZE_DOM_DEPTH - 2));
          const root = new FakeElement('html');
          root.appendChild(head);
          root.appendChild(body);
          cachedSerialized = markup;
          lastDoc = new FakeDocument(root, head);
          return lastDoc;
        }
      },
    );

    const result = sanitizeMarkupDocument('<html><body></body></html>', 'text/html');
    expect(result.mediaType).toBe('text/html');
    expect(result.content).toContain('Hello');
    expect(result.content).not.toContain('onclick');
    expect(result.content).not.toContain('evil.example');
    expect(cachedSerialized).toContain('Content-Security-Policy');
    expect(lastDoc).not.toBeNull();
    expect(measureFakeElementDepth(lastDoc!.documentElement)).toBeLessThanOrEqual(MAX_SANITIZE_DOM_DEPTH);
  });

  it('sanitizes 15,000-level nested SVG (standalone and wrapped in XHTML) without RangeError and caps depth', () => {
    const svgNs = 'http://www.w3.org/2000/svg';
    let lastDoc: FakeDocument | null = null;
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(): FakeDocument {
          const svgRoot = new FakeElement('svg', { viewBox: '0 0 100 100' }, { namespaceURI: svgNs });
          const deepG = buildDeepFakeChain('g', 15_000, {
            namespaceURI: svgNs,
            leafElement: new FakeElement('script', {}, { namespaceURI: svgNs, textContent: 'alert(1)' }),
          });
          svgRoot.appendChild(deepG);
          lastDoc = new FakeDocument(svgRoot, null);
          return lastDoc;
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.serialize();
        }
      },
    );

    const standalone = sanitizeMarkupDocument('<svg/>', 'image/svg+xml');
    expect(standalone.mediaType).toBe('image/svg+xml');
    expect(standalone.content).not.toContain('<script');
    expect(measureFakeElementDepth(lastDoc!.documentElement)).toBe(MAX_SANITIZE_DOM_DEPTH);

    const wrapped = sanitizeMarkupDocument('<svg/>', 'image/svg+xml', { wrapSvgInXhtml: true });
    expect(wrapped.mediaType).toBe('application/xhtml+xml');
    expect(wrapped.content).toContain(STRICT_EPUB_CSP);
    expect(wrapped.content).not.toContain('<script');
    expect(measureFakeElementDepth(lastDoc!.documentElement)).toBeLessThanOrEqual(MAX_SANITIZE_DOM_DEPTH);
  });

  it('preserves exact pre-order document order for inline styles and <style> elements under iterative traversal', () => {
    const createdCssBlobs: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      const blob = obj as Blob;
      createdCssBlobs.push(blob.type);
      return `blob:order-${createdCssBlobs.length}`;
    });

    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(): FakeDocument {
          const head = new FakeElement('head');
          const style1 = new FakeElement('style', {}, { textContent: 'body { color: red; }' });
          head.appendChild(style1);
          const body = new FakeElement('body');
          const first = new FakeElement('div', { style: 'color: green;' });
          const nested = new FakeElement('span', { style: 'font-weight: bold;' }, { textContent: 'Nested' });
          first.appendChild(nested);
          const second = new FakeElement('p', { style: 'font-style: italic;' }, { textContent: 'Second' });
          body.appendChild(first);
          body.appendChild(second);
          const root = new FakeElement('html');
          root.appendChild(head);
          root.appendChild(body);
          return new FakeDocument(root, head);
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(doc: FakeDocument): string {
          return doc.serialize();
        }
      },
    );

    const result = sanitizeMarkupDocument('<html/>', 'application/xhtml+xml');
    createSpy.mockRestore();

    // Markers must be assigned in exact pre-order DFS: first (s0) -> nested (s1) -> second (s2)
    expect(result.content).toContain('<div data-katha-style="s0"><span data-katha-style="s1">Nested</span></div>');
    expect(result.content).toContain('<p data-katha-style="s2">Second</p>');
    expect(result.createdBlobUrls).toEqual(['blob:order-1', 'blob:order-2']);
  });

  it('catches unexpected RangeError during parsing or serialization, revokes allocated blob URLs, and returns safe fallback', () => {
    const revokedUrls: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:range-error-test');
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revokedUrls.push(url);
    });

    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString(): FakeDocument {
          const head = new FakeElement('head');
          head.appendChild(new FakeElement('style', {}, { textContent: 'p { color: blue; }' }));
          const body = new FakeElement('body');
          body.appendChild(new FakeElement('p', {}, { textContent: 'Text' }));
          const root = new FakeElement('html');
          root.appendChild(head);
          root.appendChild(body);
          return new FakeDocument(root, head);
        }
      },
    );
    vi.stubGlobal(
      'XMLSerializer',
      class {
        serializeToString(): string {
          throw new RangeError('Maximum call stack size exceeded');
        }
      },
    );

    const result = sanitizeMarkupDocument('<html/>', 'application/xhtml+xml');
    createSpy.mockRestore();
    revokeSpy.mockRestore();

    expect(result.mediaType).toBe('application/xhtml+xml');
    expect(result.content).toContain(STRICT_EPUB_CSP);
    expect(result.createdBlobUrls).toEqual([]);
    expect(revokedUrls).toEqual(['blob:range-error-test']);
  });
});
