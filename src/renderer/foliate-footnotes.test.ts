import { describe, expect, it, vi } from 'vitest';
import {
  createRestoreFocus,
  extractFootnoteParagraphs,
  formatFootnoteLabel,
  isFootnoteTarget,
  isNoterefLink,
  resolveFootnoteFromLink,
} from './foliate-footnotes';
import type { EPUB } from './vendor/foliate-js/epub.js';

interface FakeTextNode {
  readonly nodeType: 3;
  readonly textContent: string;
}

interface FakeElement {
  readonly nodeType: 1;
  readonly tagName: string;
  readonly localName: string;
  readonly attributes: Map<string, string>;
  readonly nsAttributes: Map<string, string>;
  readonly childNodes: Array<FakeElement | FakeTextNode>;
  parentElement: FakeElement | null;
  isConnected: boolean;
  ownerDocument?: { defaultView?: { frameElement?: { isConnected: boolean } | null } | null };
  readonly textContent: string;
  getAttribute(name: string): string | null;
  getAttributeNS(ns: string | null, localName: string): string | null;
  focus?: () => void;
}

function text(value: string): FakeTextNode {
  return { nodeType: 3, textContent: value };
}

function el(
  tag: string,
  attrs: Record<string, string> = {},
  children: Array<FakeElement | FakeTextNode | string> = [],
  options: {
    nsAttrs?: Record<string, string>;
    isConnected?: boolean;
    focus?: () => void;
    frameConnected?: boolean;
  } = {},
): FakeElement {
  const attributes = new Map<string, string>(Object.entries(attrs));
  const nsAttributes = new Map<string, string>(Object.entries(options.nsAttrs ?? {}));
  const normalizedChildren: Array<FakeElement | FakeTextNode> = children.map((child) =>
    typeof child === 'string' ? text(child) : child,
  );

  const node: FakeElement = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    localName: tag.toLowerCase(),
    attributes,
    nsAttributes,
    childNodes: normalizedChildren,
    parentElement: null,
    isConnected: options.isConnected ?? true,
    ...(options.frameConnected !== undefined
      ? { ownerDocument: { defaultView: { frameElement: { isConnected: options.frameConnected } } } }
      : {}),
    get textContent(): string {
      return normalizedChildren.map((child) => child.textContent).join('');
    },
    getAttribute(name: string): string | null {
      return attributes.get(name) ?? null;
    },
    getAttributeNS(ns: string | null, localName: string): string | null {
      return nsAttributes.get(`${ns ?? ''}|${localName}`) ?? null;
    },
    ...(options.focus ? { focus: options.focus } : {}),
  };

  for (const child of normalizedChildren) {
    if (child.nodeType === 1) {
      child.parentElement = node;
    }
  }
  return node;
}

function createFakeDoc(elementsById: Record<string, FakeElement>): Document {
  return {
    getElementById(id: string) {
      return (elementsById[id] as unknown as HTMLElement | undefined) ?? null;
    },
  } as unknown as Document;
}

describe('foliate-footnotes detection', () => {
  it('detects epub:type="noteref" (both attribute and namespace) and role="doc-noteref"', () => {
    const attrNoteref = el('a', { href: '#fn1', 'epub:type': 'noteref' }, ['1']);
    const nsNoteref = el(
      'a',
      { href: '#fn2' },
      ['2'],
      { nsAttrs: { 'http://www.idpf.org/2007/ops|type': 'noteref' } },
    );
    const roleNoteref = el('a', { href: '#fn3', role: 'doc-noteref' }, ['3']);
    const ordinaryLink = el('a', { href: '#chapter-2' }, ['Chapter 2']);

    expect(isNoterefLink(attrNoteref as unknown as Element)).toBe(true);
    expect(isNoterefLink(nsNoteref as unknown as Element)).toBe(true);
    expect(isNoterefLink(roleNoteref as unknown as Element)).toBe(true);
    expect(isNoterefLink(ordinaryLink as unknown as Element)).toBe(false);
  });

  it('detects footnote/endnote/rearnote/note targets, DPUB-ARIA roles, and <aside> elements', () => {
    expect(isFootnoteTarget(el('aside', { id: 'fn1' }) as unknown as Element)).toBe(true);
    expect(isFootnoteTarget(el('div', { 'epub:type': 'footnote' }) as unknown as Element)).toBe(true);
    expect(isFootnoteTarget(el('li', { 'epub:type': 'endnote' }) as unknown as Element)).toBe(true);
    expect(isFootnoteTarget(el('div', { 'epub:type': 'rearnote' }) as unknown as Element)).toBe(true);
    expect(isFootnoteTarget(el('p', { 'epub:type': 'note' }) as unknown as Element)).toBe(true);
    expect(isFootnoteTarget(el('div', { role: 'doc-footnote' }) as unknown as Element)).toBe(true);
    expect(isFootnoteTarget(el('li', { role: 'doc-endnote' }) as unknown as Element)).toBe(true);
    expect(isFootnoteTarget(el('h2', { id: 'lighthouse' }) as unknown as Element)).toBe(false);
  });

  it('rejects <title> and descendants of <head> or other SKIPPED_TAGS in isFootnoteTarget', () => {
    const titleNote = el('title', { id: 'the_note', 'epub:type': 'footnote' }, ['Title as footnote']);
    el('head', {}, [titleNote]);
    const headAside = el('aside', { id: 'head_aside', 'epub:type': 'footnote' }, ['Hidden aside']);
    el('head', {}, [headAside]);
    const templateNote = el('div', { id: 'tpl_note', role: 'doc-footnote' }, ['Template note']);
    el('template', {}, [templateNote]);
    const scriptNote = el('script', { id: 'scr_note', 'epub:type': 'footnote' }, ['alert(1)']);
    const styleNote = el('style', { id: 'sty_note', 'epub:type': 'footnote' }, ['body {}']);
    const bodyNote = el('aside', { id: 'body_note', 'epub:type': 'footnote' }, ['Valid body note']);
    el('body', {}, [bodyNote]);

    expect(isFootnoteTarget(titleNote as unknown as Element)).toBe(false);
    expect(isFootnoteTarget(headAside as unknown as Element)).toBe(false);
    expect(isFootnoteTarget(templateNote as unknown as Element)).toBe(false);
    expect(isFootnoteTarget(scriptNote as unknown as Element)).toBe(false);
    expect(isFootnoteTarget(styleNote as unknown as Element)).toBe(false);
    expect(isFootnoteTarget(bodyNote as unknown as Element)).toBe(true);
  });
});

describe('extractFootnoteParagraphs', () => {
  it('preserves allowlisted inline nodes, splits paragraphs, and strips back-links', () => {
    const note = el('aside', { id: 'fn1', 'epub:type': 'footnote' }, [
      el('p', {}, [
        'First ',
        el('em', {}, ['italic']),
        ' and ',
        el('strong', {}, ['bold']),
        ' with ',
        el('code', {}, ['x']),
        el('sup', {}, ['2']),
        el('sub', {}, ['i']),
        el('br'),
        'second line. ',
        el('a', { href: '#ref1', role: 'doc-backlink' }, ['Back']),
      ]),
      el('p', {}, [
        el('span', { class: 'note-extra', style: 'color:red' }, ['Second paragraph.']),
        ' ',
        el('a', { href: '#ref1' }, ['↩']),
      ]),
    ]);

    const paragraphs = extractFootnoteParagraphs(note as unknown as Element, new Set(['ref1']));
    expect(paragraphs).toEqual([
      [
        { type: 'text', text: 'First ' },
        { type: 'element', tag: 'em', children: [{ type: 'text', text: 'italic' }] },
        { type: 'text', text: ' and ' },
        { type: 'element', tag: 'strong', children: [{ type: 'text', text: 'bold' }] },
        { type: 'text', text: ' with ' },
        { type: 'element', tag: 'code', children: [{ type: 'text', text: 'x' }] },
        { type: 'element', tag: 'sup', children: [{ type: 'text', text: '2' }] },
        { type: 'element', tag: 'sub', children: [{ type: 'text', text: 'i' }] },
        { type: 'br' },
        { type: 'text', text: 'second line.' },
      ],
      [{ type: 'text', text: 'Second paragraph.' }],
    ]);
  });

  it('rejects XSS payloads (script, style, svg, iframe, img onerror, javascript: links)', () => {
    const maliciousNote = el('aside', { id: 'fn-xss', onclick: 'alert(1)' }, [
      el('script', {}, ['window.__pwned = true;']),
      el('style', {}, ['body { display: none; }']),
      el('svg', { onload: 'alert(1)' }, ['<script>alert(2)</script>']),
      el('iframe', { src: 'javascript:alert(3)' }, ['fallback']),
      el('img', { src: 'x', onerror: 'alert(4)' }),
      el('p', { onmouseover: 'alert(5)' }, [
        'Safe ',
        el('a', { href: 'javascript:alert(6)', onclick: 'alert(7)' }, ['text']),
        ' only.',
      ]),
    ]);

    const paragraphs = extractFootnoteParagraphs(maliciousNote as unknown as Element);
    expect(paragraphs).toEqual([[{ type: 'text', text: 'Safe text only.' }]]);
  });

  it('returns an empty array when a note contains only XSS payloads or back-links', () => {
    const emptyNote = el('aside', { id: 'fn-empty' }, [
      el('script', {}, ['alert(1)']),
      el('a', { role: 'doc-backlink', href: '#ref1' }, ['↩']),
    ]);

    expect(extractFootnoteParagraphs(emptyNote as unknown as Element, new Set(['ref1']))).toEqual([]);
  });

  it('unwraps Object.prototype-named elements (constructor, __proto__, toString) as plain text', () => {
    const protoNote = el('aside', { id: 'fn-proto' }, [
      el('p', {}, [
        'Before ',
        el('constructor', {}, ['ctor']),
        ' ',
        el('__proto__', {}, ['proto']),
        ' ',
        el('toString', {}, ['str']),
        ' ',
        el('em', {}, ['kept']),
        '.',
      ]),
    ]);

    const paragraphs = extractFootnoteParagraphs(protoNote as unknown as Element);
    expect(paragraphs).toEqual([
      [
        { type: 'text', text: 'Before ctor proto str ' },
        { type: 'element', tag: 'em', children: [{ type: 'text', text: 'kept' }] },
        { type: 'text', text: '.' },
      ],
    ]);
  });

  it('returns an empty array when targetEl is <title> or inside <head> or another SKIPPED_TAGS ancestor', () => {
    const titleNote = el('title', { id: 'the_note', 'epub:type': 'footnote' }, ['Title set as footnote']);
    el('head', {}, [titleNote]);
    const headNested = el('div', { id: 'head_div', 'epub:type': 'footnote' }, [el('p', {}, ['Head text'])]);
    el('head', {}, [headNested]);
    const templateNested = el('aside', { id: 'tpl_aside' }, ['Template text']);
    el('template', {}, [templateNested]);
    const scriptTarget = el('script', { id: 'scr_target' }, ['const x = 1;']);
    const styleTarget = el('style', { id: 'sty_target' }, ['p { color: red; }']);

    expect(extractFootnoteParagraphs(titleNote as unknown as Element)).toEqual([]);
    expect(extractFootnoteParagraphs(headNested as unknown as Element)).toEqual([]);
    expect(extractFootnoteParagraphs(templateNested as unknown as Element)).toEqual([]);
    expect(extractFootnoteParagraphs(scriptTarget as unknown as Element)).toEqual([]);
    expect(extractFootnoteParagraphs(styleTarget as unknown as Element)).toEqual([]);
  });
});

describe('formatFootnoteLabel and createRestoreFocus', () => {
  it('formats concise footnote headings from link text', () => {
    expect(formatFootnoteLabel(el('a', {}, ['[1]']) as unknown as Element)).toBe('Footnote 1');
    expect(formatFootnoteLabel(el('a', {}, ['Note 3']) as unknown as Element)).toBe('Note 3');
    expect(formatFootnoteLabel(el('a', {}, ['']) as unknown as Element)).toBe('Footnote');
  });

  it('focuses connected originating links and returns false when detached or frame detached', () => {
    const focusSpy = vi.fn();
    const connectedLink = el('a', { href: '#fn1' }, ['1'], { isConnected: true, focus: focusSpy, frameConnected: true });
    const restoreConnected = createRestoreFocus(connectedLink as unknown as Element);
    expect(restoreConnected()).toBe(true);
    expect(focusSpy).toHaveBeenCalledTimes(1);

    const detachedLink = el('a', { href: '#fn1' }, ['1'], { isConnected: false, focus: vi.fn() });
    expect(createRestoreFocus(detachedLink as unknown as Element)()).toBe(false);

    const detachedFrameLink = el('a', { href: '#fn1' }, ['1'], {
      isConnected: true,
      focus: vi.fn(),
      frameConnected: false,
    });
    expect(createRestoreFocus(detachedFrameLink as unknown as Element)()).toBe(false);
  });
});

describe('resolveFootnoteFromLink', () => {
  it('resolves same-chapter footnotes from the active document without calling createDocument', async () => {
    const createDocSpy = vi.fn();
    const linkEl = el('a', { id: 'ref1', href: '#fn1', 'epub:type': 'noteref' }, ['1'], { focus: vi.fn() });
    const fnEl = el('aside', { id: 'fn1', 'epub:type': 'footnote' }, [
      el('p', {}, ['Harbor foghorn sounded at ', el('em', {}, ['dusk']), '.']),
    ]);
    const currentDoc = createFakeDoc({ fn1: fnEl });
    const book = {
      sections: [{ id: 'ch1.xhtml', createDocument: createDocSpy }],
    } as unknown as EPUB;

    const footnote = await resolveFootnoteFromLink({
      linkEl: linkEl as unknown as Element,
      currentDoc,
      currentSectionIndex: 0,
      book,
      resolvedHref: 'ch1.xhtml#fn1',
      navTarget: { index: 0 },
    });

    expect(createDocSpy).not.toHaveBeenCalled();
    expect(footnote).not.toBeNull();
    expect(footnote?.label).toBe('Footnote 1');
    expect(footnote?.isCrossChapter).toBe(false);
    expect(footnote?.targetHref).toBeUndefined();
    expect(footnote?.paragraphs).toEqual([
      [
        { type: 'text', text: 'Harbor foghorn sounded at ' },
        { type: 'element', tag: 'em', children: [{ type: 'text', text: 'dusk' }] },
        { type: 'text', text: '.' },
      ],
    ]);
  });

  it('resolves cross-chapter endnotes via book.sections[index].createDocument() and includes targetHref', async () => {
    const endnoteEl = el('li', { id: 'en1', role: 'doc-endnote' }, [
      el('p', {}, ['Archived in the ', el('strong', {}, ['1894']), ' harbor ledger.']),
      el('a', { href: 'ch1.xhtml#ref-en1', role: 'doc-backlink' }, ['↩']),
    ]);
    const endnotesDoc = createFakeDoc({ en1: endnoteEl });
    const createDocument = vi.fn(async () => endnotesDoc);
    const linkEl = el('a', { id: 'ref-en1', href: 'endnotes.xhtml#en1', role: 'doc-noteref' }, ['2'], {
      focus: vi.fn(),
    });
    const book = {
      sections: [
        { id: 'ch1.xhtml', createDocument: vi.fn() },
        { id: 'endnotes.xhtml', createDocument },
      ],
    } as unknown as EPUB;

    const footnote = await resolveFootnoteFromLink({
      linkEl: linkEl as unknown as Element,
      currentDoc: createFakeDoc({}),
      currentSectionIndex: 0,
      book,
      resolvedHref: 'endnotes.xhtml#en1',
      navTarget: { index: 1 },
    });

    expect(createDocument).toHaveBeenCalledTimes(1);
    expect(footnote).not.toBeNull();
    expect(footnote?.label).toBe('Footnote 2');
    expect(footnote?.isCrossChapter).toBe(true);
    expect(footnote?.targetHref).toBe('endnotes.xhtml#en1');
    expect(footnote?.paragraphs).toEqual([
      [
        { type: 'text', text: 'Archived in the ' },
        { type: 'element', tag: 'strong', children: [{ type: 'text', text: '1894' }] },
        { type: 'text', text: ' harbor ledger.' },
      ],
    ]);
  });

  it('returns null for normal internal cross-references so standard navigation runs', async () => {
    const linkEl = el('a', { href: '#lighthouse' }, ['Jump to lighthouse']);
    const headingEl = el('h2', { id: 'lighthouse' }, ['1.1 The Lighthouse']);
    const currentDoc = createFakeDoc({ lighthouse: headingEl });
    const book = {
      sections: [{ id: 'ch1.xhtml', createDocument: vi.fn() }],
    } as unknown as EPUB;

    const footnote = await resolveFootnoteFromLink({
      linkEl: linkEl as unknown as Element,
      currentDoc,
      currentSectionIndex: 0,
      book,
      resolvedHref: 'ch1.xhtml#lighthouse',
      navTarget: { index: 0 },
    });

    expect(footnote).toBeNull();
  });

  it('returns null when an epub:type="noteref" link targets <title> in <head> or other SKIPPED_TAGS targets', async () => {
    const titleNote = el('title', { id: 'the_note', 'epub:type': 'footnote' }, [
      'Ignore structural semantics on title — title set as a footnote',
    ]);
    el('head', {}, [titleNote]);
    const templateNote = el('aside', { id: 'tpl_note', 'epub:type': 'footnote' }, ['Inside template']);
    el('template', {}, [templateNote]);
    const styleNote = el('style', { id: 'sty_note' }, ['body { color: red; }']);
    const bodyNote = el('aside', { id: 'body_note', 'epub:type': 'footnote' }, ['Valid body footnote.']);
    el('body', {}, [bodyNote]);

    const currentDoc = createFakeDoc({
      the_note: titleNote,
      tpl_note: templateNote,
      sty_note: styleNote,
      body_note: bodyNote,
    });
    const book = {
      sections: [{ id: 'content_002.xhtml', createDocument: vi.fn() }],
    } as unknown as EPUB;

    const titleLink = el('a', { href: '#the_note', 'epub:type': 'noteref' }, ['this link']);
    expect(
      await resolveFootnoteFromLink({
        linkEl: titleLink as unknown as Element,
        currentDoc,
        currentSectionIndex: 0,
        book,
        resolvedHref: 'content_002.xhtml#the_note',
        navTarget: { index: 0 },
      }),
    ).toBeNull();

    const templateLink = el('a', { href: '#tpl_note', role: 'doc-noteref' }, ['template link']);
    expect(
      await resolveFootnoteFromLink({
        linkEl: templateLink as unknown as Element,
        currentDoc,
        currentSectionIndex: 0,
        book,
        resolvedHref: 'content_002.xhtml#tpl_note',
        navTarget: { index: 0 },
      }),
    ).toBeNull();

    const styleLink = el('a', { href: '#sty_note', 'epub:type': 'noteref' }, ['style link']);
    expect(
      await resolveFootnoteFromLink({
        linkEl: styleLink as unknown as Element,
        currentDoc,
        currentSectionIndex: 0,
        book,
        resolvedHref: 'content_002.xhtml#sty_note',
        navTarget: { index: 0 },
      }),
    ).toBeNull();

    const validLink = el('a', { href: '#body_note', 'epub:type': 'noteref' }, ['valid link']);
    const validResult = await resolveFootnoteFromLink({
      linkEl: validLink as unknown as Element,
      currentDoc,
      currentSectionIndex: 0,
      book,
      resolvedHref: 'content_002.xhtml#body_note',
      navTarget: { index: 0 },
    });
    expect(validResult).not.toBeNull();
    expect(validResult?.paragraphs).toEqual([[{ type: 'text', text: 'Valid body footnote.' }]]);
  });
});
