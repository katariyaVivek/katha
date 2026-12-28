import { describe, expect, it, vi } from 'vitest';
import type { CharacterNameActivation, CharacterNameTarget } from './contract';
import {
  annotateCharacterNamesInDocument,
  CHARACTER_ID_ATTR,
  CHARACTER_NAME_ATTR,
  CHARACTER_NAME_DESCRIPTION,
  CHARACTER_NAME_SELECTOR,
  createCharacterNamesController,
  syncActiveCharacterInDocument,
  unwrapCharacterNamesInDocument,
} from './foliate-character-names';
import * as CFI from './vendor/foliate-js/epubcfi.js';

const XHTML_NS = 'http://www.w3.org/1999/xhtml';

interface MockNode {
  readonly nodeType: number;
  readonly nodeName: string;
  localName?: string;
  namespaceURI?: string;
  nodeValue: string | null;
  parentNode: MockParent | null;
  ownerDocument: MockDocument | null;
  readonly childNodes: MockNode[];
  readonly textContent: string;
  readonly isConnected: boolean;
}

interface MockParent extends MockNode {
  appendChild<T extends MockNode>(child: T): T;
  insertBefore<T extends MockNode>(child: T, ref: MockNode | null): T;
  removeChild<T extends MockNode>(child: T): T;
  replaceChild<T extends MockNode>(newChild: T, oldChild: MockNode): MockNode;
  normalize(): void;
}

class MockText implements MockNode {
  readonly nodeType = 3;
  readonly nodeName = '#text';
  parentNode: MockParent | null = null;
  ownerDocument: MockDocument | null = null;
  readonly childNodes: MockNode[] = [];
  nodeValue: string;

  constructor(value: string, ownerDocument: MockDocument | null = null) {
    this.nodeValue = value;
    this.ownerDocument = ownerDocument;
  }

  get textContent(): string {
    return this.nodeValue;
  }

  get isConnected(): boolean {
    let curr: MockParent | null = this.parentNode;
    while (curr) {
      if (curr === this.ownerDocument?.documentElement) return true;
      curr = curr.parentNode;
    }
    return false;
  }
}

class MockFragment implements MockParent {
  readonly nodeType = 11;
  readonly nodeName = '#document-fragment';
  nodeValue: string | null = null;
  parentNode: MockParent | null = null;
  ownerDocument: MockDocument | null = null;
  readonly childNodes: MockNode[] = [];

  constructor(ownerDocument: MockDocument) {
    this.ownerDocument = ownerDocument;
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join('');
  }

  get isConnected(): boolean {
    return false;
  }

  appendChild<T extends MockNode>(child: T): T {
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MockNode>(child: T, ref: MockNode | null): T {
    if (!ref) return this.appendChild(child);
    const idx = this.childNodes.indexOf(ref);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.splice(idx >= 0 ? idx : this.childNodes.length, 0, child);
    return child;
  }

  removeChild<T extends MockNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  replaceChild<T extends MockNode>(newChild: T, oldChild: MockNode): MockNode {
    const idx = this.childNodes.indexOf(oldChild);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1, newChild);
      oldChild.parentNode = null;
      newChild.parentNode = this;
    }
    return oldChild;
  }

  normalize(): void {}
}

class MockElement implements MockParent {
  readonly nodeType = 1;
  readonly nodeName: string;
  readonly tagName: string;
  readonly localName: string;
  readonly namespaceURI: string;
  nodeValue: string | null = null;
  parentNode: MockParent | null = null;
  ownerDocument: MockDocument | null = null;
  readonly childNodes: MockNode[] = [];
  private readonly attrs = new Map<string, string>();
  readonly focus = vi.fn();

  constructor(
    tagName: string,
    ownerDocument: MockDocument,
    namespaceURI: string = XHTML_NS,
    attrs?: Record<string, string>,
  ) {
    this.localName = tagName.toLowerCase();
    this.tagName = tagName.toUpperCase();
    this.nodeName = this.tagName;
    this.namespaceURI = namespaceURI;
    this.ownerDocument = ownerDocument;
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        this.attrs.set(k, v);
      }
    }
  }

  get id(): string {
    return this.attrs.get('id') ?? '';
  }

  get firstChild(): MockNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): MockNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join('');
  }

  set textContent(value: string) {
    this.childNodes.length = 0;
    if (value.length > 0) {
      this.appendChild(new MockText(value, this.ownerDocument));
    }
  }

  get isConnected(): boolean {
    if (this === this.ownerDocument?.documentElement) return true;
    let curr: MockParent | null = this.parentNode;
    while (curr) {
      if (curr === this.ownerDocument?.documentElement) return true;
      curr = curr.parentNode;
    }
    return false;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  appendChild<T extends MockNode>(child: T): T {
    if (child.nodeType === 11) {
      for (const grand of [...child.childNodes]) {
        this.appendChild(grand);
      }
      child.childNodes.length = 0;
      return child;
    }
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MockNode>(child: T, ref: MockNode | null): T {
    if (!ref) return this.appendChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    if (child.nodeType === 11) {
      const items = [...child.childNodes];
      child.childNodes.length = 0;
      for (const item of items) {
        this.insertBefore(item, ref);
      }
      return child;
    }
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.splice(idx, 0, child);
    return child;
  }

  removeChild<T extends MockNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  replaceChild<T extends MockNode>(newChild: T, oldChild: MockNode): MockNode {
    const idx = this.childNodes.indexOf(oldChild);
    if (idx < 0) return oldChild;
    oldChild.parentNode = null;
    if (newChild.nodeType === 11) {
      const items = [...newChild.childNodes];
      newChild.childNodes.length = 0;
      for (const item of items) {
        item.parentNode = this;
        item.ownerDocument = this.ownerDocument;
      }
      this.childNodes.splice(idx, 1, ...items);
      return oldChild;
    }
    newChild.parentNode = this;
    newChild.ownerDocument = this.ownerDocument;
    this.childNodes.splice(idx, 1, newChild);
    return oldChild;
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  normalize(): void {
    let i = 0;
    while (i < this.childNodes.length) {
      const cur = this.childNodes[i]!;
      const next = this.childNodes[i + 1];
      if (cur.nodeType === 3 && next && next.nodeType === 3) {
        (cur as MockText).nodeValue += (next as MockText).nodeValue;
        this.childNodes.splice(i + 1, 1);
        next.parentNode = null;
        continue;
      }
      i += 1;
    }
  }

  closest(selector: string): MockElement | null {
    let curr: MockParent | null = this;
    while (curr && curr.nodeType === 1) {
      const el = curr as MockElement;
      if (
        selector === CHARACTER_NAME_SELECTOR &&
        el.getAttribute('role') === 'button' &&
        el.getAttribute(CHARACTER_NAME_ATTR) === 'true'
      ) {
        return el;
      }
      curr = el.parentNode;
    }
    return null;
  }

  click(): void {
    this.ownerDocument?.dispatchClick(this);
  }
}

class MockRange {
  startContainer: MockNode;
  startOffset = 0;
  endContainer: MockNode;
  endOffset = 0;

  constructor(doc: MockDocument) {
    this.startContainer = doc.body;
    this.endContainer = doc.body;
  }

  get collapsed(): boolean {
    return this.startContainer === this.endContainer && this.startOffset === this.endOffset;
  }

  setStart(node: MockNode, offset: number): void {
    this.startContainer = node;
    this.startOffset = offset;
  }

  setEnd(node: MockNode, offset: number): void {
    this.endContainer = node;
    this.endOffset = offset;
  }

  toString(): string {
    if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3) {
      return (this.startContainer.nodeValue ?? '').slice(this.startOffset, this.endOffset);
    }
    const texts: MockText[] = [];
    const walk = (node: MockNode): void => {
      if (node.nodeType === 3) {
        texts.push(node as MockText);
        return;
      }
      for (const child of node.childNodes) {
        walk(child);
      }
    };
    walk(this.startContainer.ownerDocument!.body);
    let out = '';
    let active = false;
    for (const t of texts) {
      if (t === this.startContainer) {
        active = true;
        out += t.nodeValue.slice(this.startOffset);
        continue;
      }
      if (t === this.endContainer) {
        out += t.nodeValue.slice(0, this.endOffset);
        break;
      }
      if (active) {
        out += t.nodeValue;
      }
    }
    return out;
  }
}

class MockDocument {
  readonly documentElement: MockElement;
  readonly body: MockElement;
  readonly defaultView = { Element: MockElement };
  private readonly keydownListeners: Array<(ev: MockKeyEvent) => void> = [];
  private readonly clickListeners: Array<(ev: { target: unknown; preventDefault: () => void; stopPropagation: () => void }) => void> = [];
  private selection: { rangeCount: number; isCollapsed: boolean; toString: () => string } | null = null;

  constructor() {
    this.documentElement = new MockElement('html', this);
    this.body = new MockElement('body', this);
    this.documentElement.appendChild(this.body);
  }

  createElement(tag: string): MockElement {
    return new MockElement(tag, this);
  }

  createElementNS(ns: string, tag: string): MockElement {
    return new MockElement(tag, this, ns);
  }

  createTextNode(text: string): MockText {
    return new MockText(text, this);
  }

  createDocumentFragment(): MockFragment {
    return new MockFragment(this);
  }

  createRange(): MockRange {
    return new MockRange(this);
  }

  getElementById(id: string): MockElement | null {
    const visit = (node: MockNode): MockElement | null => {
      if (node.nodeType === 1 && (node as MockElement).id === id) {
        return node as MockElement;
      }
      for (const child of node.childNodes) {
        const found = visit(child);
        if (found) return found;
      }
      return null;
    };
    return visit(this.documentElement);
  }

  querySelectorAll(selector: string): MockElement[] {
    const out: MockElement[] = [];
    const visit = (node: MockNode): void => {
      if (node.nodeType === 1) {
        const el = node as MockElement;
        if (
          selector === CHARACTER_NAME_SELECTOR &&
          el.getAttribute('role') === 'button' &&
          el.getAttribute(CHARACTER_NAME_ATTR) === 'true'
        ) {
          out.push(el);
        }
        for (const child of el.childNodes) {
          visit(child);
        }
      }
    };
    visit(this.body);
    return out;
  }

  addEventListener(
    type: string,
    listener: (ev: { target: unknown; preventDefault: () => void; stopPropagation: () => void }) => void,
  ): void {
    if (type === 'click') {
      this.clickListeners.push(listener);
    } else if (type === 'keydown') {
      this.keydownListeners.push(listener as unknown as (ev: MockKeyEvent) => void);
    }
  }

  dispatchKeydown(target: MockElement, key: string, init: Partial<MockKeyEvent> = {}): MockKeyEvent {
    const ev: MockKeyEvent = {
      target,
      key,
      repeat: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      ...init,
    };
    for (const listener of this.keydownListeners) {
      listener(ev);
    }
    return ev;
  }

  dispatchClick(target: MockElement): void {
    const ev = { target, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    for (const listener of this.clickListeners) {
      listener(ev);
    }
  }

  setMockSelection(sel: { rangeCount: number; isCollapsed: boolean; toString: () => string } | null): void {
    this.selection = sel;
  }

  getSelection(): { rangeCount: number; isCollapsed: boolean; toString: () => string } | null {
    return this.selection;
  }
}

interface MockKeyEvent {
  readonly target: unknown;
  readonly key: string;
  readonly repeat: boolean;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly preventDefault: ReturnType<typeof vi.fn>;
  readonly stopPropagation: ReturnType<typeof vi.fn>;
}

const SAMPLE_CHARACTERS: readonly CharacterNameTarget[] = [
  { id: 'char-jim', mainName: 'Jim Hawkins', aliases: ['Hawkins', 'Jim'] },
  { id: 'char-bones', mainName: 'Billy Bones', aliases: ['Captain Bones'] },
  { id: 'char-livesey', mainName: 'Dr. Livesey', aliases: ['Livesey'] },
];

describe('foliate-character-names', () => {
  it('annotates discovered character names and aliases as inline native buttons with word boundaries', () => {
    const doc = new MockDocument();
    const p = doc.createElement('p');
    p.appendChild(
      doc.createTextNode(
        `I, Jim Hawkins, watched Billy Bones argue with Dr. Livesey while Hawkins's lantern glowed. Jimmy did not move.`,
      ),
    );
    doc.body.appendChild(p);

    const count = annotateCharacterNamesInDocument(doc as unknown as Document, SAMPLE_CHARACTERS);
    expect(count).toBe(4);

    const buttons = doc.querySelectorAll(CHARACTER_NAME_SELECTOR);
    expect(buttons.map((b) => [b.textContent, b.getAttribute(CHARACTER_ID_ATTR)])).toEqual([
      ['Jim Hawkins', 'char-jim'],
      ['Billy Bones', 'char-bones'],
      ['Dr. Livesey', 'char-livesey'],
      ['Hawkins', 'char-jim'],
    ]);

    for (const btn of buttons) {
      // An inline span, not a <button>: buttons are atomic inline-blocks that cannot
      // wrap across lines and tear multi-word names out of the paragraph.
      expect(btn.tagName).toBe('SPAN');
      expect(btn.getAttribute('role')).toBe('button');
      expect(btn.getAttribute('tabindex')).toBe('0');
      expect(btn.getAttribute(CHARACTER_NAME_ATTR)).toBe('true');
    }

    expect(doc.body.textContent).toBe(
      `I, Jim Hawkins, watched Billy Bones argue with Dr. Livesey while Hawkins's lantern glowed. Jimmy did not move.`,
    );
  });

  it('skips links, headings, interactive controls, code, ruby, SVG, read-aloud spans, and non-content elements', () => {
    const doc = new MockDocument();
    const h1 = doc.createElement('h1');
    h1.textContent = 'Chapter 1: Jim Hawkins';
    const h2 = doc.createElement('div');
    h2.setAttribute('role', 'heading');
    h2.textContent = 'Billy Bones';

    const p = doc.createElement('p');
    const a = doc.createElement('a');
    a.setAttribute('href', '#note1');
    a.textContent = 'Jim Hawkins';
    const btn = doc.createElement('button');
    btn.textContent = 'Billy Bones';
    const roleBtn = doc.createElement('span');
    roleBtn.setAttribute('role', 'button');
    roleBtn.textContent = 'Dr. Livesey';
    const tabSpan = doc.createElement('span');
    tabSpan.setAttribute('tabindex', '0');
    tabSpan.textContent = 'Hawkins';
    const code = doc.createElement('code');
    code.textContent = 'Jim Hawkins';
    const rt = doc.createElement('rt');
    rt.textContent = 'Hawkins';
    const readAloud = doc.createElement('span');
    readAloud.setAttribute('data-katha-read-aloud', 'true');
    readAloud.textContent = 'Billy Bones';

    p.appendChild(a);
    p.appendChild(btn);
    p.appendChild(roleBtn);
    p.appendChild(tabSpan);
    p.appendChild(code);
    p.appendChild(rt);
    p.appendChild(readAloud);
    p.appendChild(doc.createTextNode(' and finally Dr. Livesey arrived.'));

    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const svgText = doc.createElementNS('http://www.w3.org/2000/svg', 'text');
    svgText.textContent = 'Jim Hawkins';
    svg.appendChild(svgText);

    const script = doc.createElement('script');
    script.textContent = 'const x = "Jim Hawkins";';

    doc.body.appendChild(h1);
    doc.body.appendChild(h2);
    doc.body.appendChild(p);
    doc.body.appendChild(svg);
    doc.body.appendChild(script);

    const count = annotateCharacterNamesInDocument(doc as unknown as Document, SAMPLE_CHARACTERS);
    expect(count).toBe(1);

    const buttons = doc.querySelectorAll(CHARACTER_NAME_SELECTOR);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.textContent).toBe('Dr. Livesey');
    expect(buttons[0]!.getAttribute(CHARACTER_ID_ATTR)).toBe('char-livesey');
  });

  it('avoids false positives on lowercase common words while matching ALL-CAPS text', () => {
    const doc = new MockDocument();
    const p = doc.createElement('p');
    p.textContent = 'He will wait a long time before Will and LONG JOHN SILVER arrive.';
    doc.body.appendChild(p);

    const chars: readonly CharacterNameTarget[] = [
      { id: 'char-will', mainName: 'Will', aliases: [] },
      { id: 'char-silver', mainName: 'Long John Silver', aliases: ['Long'] },
    ];

    const count = annotateCharacterNamesInDocument(doc as unknown as Document, chars);
    expect(count).toBe(2);

    const buttons = doc.querySelectorAll(CHARACTER_NAME_SELECTOR);
    expect(buttons.map((b) => b.textContent)).toEqual(['Will', 'LONG JOHN SILVER']);
  });

  it('unwraps and re-annotates cleanly when the prefix character list changes (no-spoiler rollback)', () => {
    const doc = new MockDocument();
    const p = doc.createElement('p');
    p.textContent = 'Jim Hawkins met Long John Silver at the inn.';
    doc.body.appendChild(p);

    const allChars: readonly CharacterNameTarget[] = [
      { id: 'char-jim', mainName: 'Jim Hawkins', aliases: [] },
      { id: 'char-silver', mainName: 'Long John Silver', aliases: [] },
    ];
    annotateCharacterNamesInDocument(doc as unknown as Document, allChars);
    expect(doc.querySelectorAll(CHARACTER_NAME_SELECTOR)).toHaveLength(2);

    // Roll back to Chapter 1 prefix where only Jim Hawkins is discovered
    annotateCharacterNamesInDocument(doc as unknown as Document, [allChars[0]!]);
    const remaining = doc.querySelectorAll(CHARACTER_NAME_SELECTOR);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.textContent).toBe('Jim Hawkins');

    const unwrapped = unwrapCharacterNamesInDocument(doc as unknown as Document);
    expect(unwrapped).toBe(1);
    expect(doc.querySelectorAll(CHARACTER_NAME_SELECTOR)).toHaveLength(0);
    expect(doc.body.textContent).toBe('Jim Hawkins met Long John Silver at the inn.');
  });

  it('invokes onCharacterNameActivate on single click with restoreFocus, and ignores non-collapsed selections', () => {
    const activations: CharacterNameActivation[] = [];
    const controller = createCharacterNamesController({
      onCharacterNameActivate: (act) => activations.push(act),
      isClosed: () => false,
    });

    const doc = new MockDocument();
    const p = doc.createElement('p');
    p.textContent = 'Jim Hawkins spoke with Billy Bones.';
    doc.body.appendChild(p);

    controller.handleDocumentLoaded(doc as unknown as Document, 0);
    controller.setCharacterNames(SAMPLE_CHARACTERS);

    const buttons = doc.querySelectorAll(CHARACTER_NAME_SELECTOR);
    const jimButton = buttons.find((b) => b.getAttribute(CHARACTER_ID_ATTR) === 'char-jim')!;
    const bonesButton = buttons.find((b) => b.getAttribute(CHARACTER_ID_ATTR) === 'char-bones')!;
    expect(jimButton).toBeDefined();
    expect(bonesButton).toBeDefined();

    jimButton.click();
    expect(activations).toHaveLength(1);
    expect(activations[0]!.characterId).toBe('char-jim');
    expect(activations[0]!.surfaceText).toBe('Jim Hawkins');
    expect(activations[0]!.restoreFocus()).toBe(true);
    expect(jimButton.focus).toHaveBeenCalledTimes(1);

    // Detached element returns false so caller falls back to #whos-who-toggle
    jimButton.remove();
    expect(activations[0]!.restoreFocus()).toBe(false);

    // Active non-collapsed text selection suppresses single-click activation
    doc.setMockSelection({
      rangeCount: 1,
      isCollapsed: false,
      toString: () => 'spoke with Billy Bones',
    });
    bonesButton.click();
    expect(activations).toHaveLength(1);

    controller.destroy();
    expect(doc.querySelectorAll(CHARACTER_NAME_SELECTOR)).toHaveLength(0);
  });

  it('activates inline character names with Enter and Space and keeps the keys from scrolling or turning the page', () => {
    const activations: CharacterNameActivation[] = [];
    const controller = createCharacterNamesController({
      onCharacterNameActivate: (act) => activations.push(act),
      isClosed: () => false,
    });

    const doc = new MockDocument();
    const p = doc.createElement('p');
    p.textContent = 'Jim Hawkins spoke with Billy Bones.';
    doc.body.appendChild(p);
    controller.handleDocumentLoaded(doc as unknown as Document, 0);
    controller.setCharacterNames(SAMPLE_CHARACTERS);

    const buttons = doc.querySelectorAll(CHARACTER_NAME_SELECTOR);
    const jimButton = buttons.find((b) => b.getAttribute(CHARACTER_ID_ATTR) === 'char-jim')!;
    const bonesButton = buttons.find((b) => b.getAttribute(CHARACTER_ID_ATTR) === 'char-bones')!;

    const enter = doc.dispatchKeydown(jimButton, 'Enter');
    expect(enter.preventDefault).toHaveBeenCalled();
    expect(activations.map((a) => a.characterId)).toEqual(['char-jim']);
    expect(activations[0]!.restoreFocus()).toBe(true);

    const space = doc.dispatchKeydown(bonesButton, ' ');
    expect(space.preventDefault).toHaveBeenCalled();
    expect(activations.map((a) => a.characterId)).toEqual(['char-jim', 'char-bones']);

    // Held keys, modified keys and other keys do nothing extra
    doc.dispatchKeydown(bonesButton, ' ', { repeat: true });
    const ctrlEnter = doc.dispatchKeydown(jimButton, 'Enter', { ctrlKey: true });
    expect(ctrlEnter.preventDefault).not.toHaveBeenCalled();
    const arrow = doc.dispatchKeydown(jimButton, 'ArrowDown');
    expect(arrow.preventDefault).not.toHaveBeenCalled();
    expect(activations).toHaveLength(2);

    // Keys on ordinary text are left alone
    const plain = doc.dispatchKeydown(p, ' ');
    expect(plain.preventDefault).not.toHaveBeenCalled();

    controller.destroy();
  });

  it('preserves canonical EPUB CFIs across fromRange and toRange when character names are wrapped', () => {
    const sentence =
      'I still recall when Jim Hawkins watched Billy Bones cross the threshold of the inn.';
    const plainDoc = new MockDocument();
    const plainP = plainDoc.createElement('p');
    plainP.textContent = sentence;
    plainDoc.body.appendChild(plainP);

    const wrappedDoc = new MockDocument();
    const wrappedP = wrappedDoc.createElement('p');
    wrappedP.textContent = sentence;
    wrappedDoc.body.appendChild(wrappedP);

    annotateCharacterNamesInDocument(wrappedDoc as unknown as Document, SAMPLE_CHARACTERS);
    expect(wrappedDoc.querySelectorAll(CHARACTER_NAME_SELECTOR)).toHaveLength(2);

    const plainText = plainP.firstChild as MockText;
    const targetPhrase = 'watched Billy Bones cross';
    const startIdx = sentence.indexOf(targetPhrase);
    const endIdx = startIdx + targetPhrase.length;

    const plainRange = plainDoc.createRange();
    plainRange.setStart(plainText, startIdx);
    plainRange.setEnd(plainText, endIdx);
    const canonicalCfi = CFI.fromRange(plainRange as unknown as Range);

    const parsed = CFI.parse(canonicalCfi);
    const resolvedRange = CFI.toRange(wrappedDoc as unknown as Document, parsed);
    expect(resolvedRange.toString()).toBe(targetPhrase);

    const roundTrippedCfi = CFI.fromRange(resolvedRange);
    expect(roundTrippedCfi).toBe(canonicalCfi);
  });

  it('preserves keyboard focus on the active character-name button when re-annotating a document', () => {
    const doc = new MockDocument();
    const p = doc.createElement('p');
    p.textContent = 'Jim Hawkins met Billy Bones, and then Jim Hawkins looked back.';
    doc.body.appendChild(p);

    annotateCharacterNamesInDocument(doc as unknown as Document, SAMPLE_CHARACTERS);
    const initialButtons = doc.querySelectorAll(CHARACTER_NAME_SELECTOR);
    const jimButtons = initialButtons.filter((b) => b.getAttribute(CHARACTER_ID_ATTR) === 'char-jim');
    expect(jimButtons).toHaveLength(2);

    // Simulate keyboard focus on the second occurrence of Jim Hawkins
    (doc as unknown as { activeElement: unknown }).activeElement = jimButtons[1];

    // Re-annotate with an expanded character list (e.g. after scrolling forward)
    annotateCharacterNamesInDocument(doc as unknown as Document, [
      ...SAMPLE_CHARACTERS,
      { id: 'char-livesey', mainName: 'Dr. Livesey', aliases: ['Livesey'] },
    ]);

    const updatedJimButtons = doc
      .querySelectorAll(CHARACTER_NAME_SELECTOR)
      .filter((b) => b.getAttribute(CHARACTER_ID_ATTR) === 'char-jim');
    expect(updatedJimButtons).toHaveLength(2);
    expect(updatedJimButtons[0]!.focus).not.toHaveBeenCalled();
    expect(updatedJimButtons[1]!.focus).toHaveBeenCalledTimes(1);
    expect(updatedJimButtons[1]!.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('sets aria-haspopup, aria-description, and default aria-expanded="false" on generated buttons and cleans up on unwrap', () => {
    const doc = new MockDocument();
    const p = doc.createElement('p');
    p.textContent = 'Jim Hawkins spoke with Billy Bones, and Hawkins nodded.';
    doc.body.appendChild(p);

    const count = annotateCharacterNamesInDocument(doc as unknown as Document, SAMPLE_CHARACTERS);
    expect(count).toBe(3);

    const buttons = doc.querySelectorAll(CHARACTER_NAME_SELECTOR);
    expect(buttons).toHaveLength(3);
    for (const btn of buttons) {
      expect(btn.getAttribute('role')).toBe('button');
      expect(btn.getAttribute('tabindex')).toBe('0');
      expect(btn.getAttribute('aria-haspopup')).toBe('dialog');
      expect(btn.getAttribute('aria-description')).toBe(CHARACTER_NAME_DESCRIPTION);
      expect(btn.getAttribute('aria-expanded')).toBe('false');
    }

    // Direct sync helper toggles matching occurrences only
    syncActiveCharacterInDocument(doc as unknown as Document, 'char-jim');
    expect(buttons.map((b) => [b.textContent, b.getAttribute('aria-expanded')])).toEqual([
      ['Jim Hawkins', 'true'],
      ['Billy Bones', 'false'],
      ['Hawkins', 'true'],
    ]);

    // Unwrapping removes all buttons and leaves no orphaned ARIA nodes or text changes
    expect(unwrapCharacterNamesInDocument(doc as unknown as Document)).toBe(3);
    expect(doc.querySelectorAll(CHARACTER_NAME_SELECTOR)).toHaveLength(0);
    expect(doc.body.textContent).toBe('Jim Hawkins spoke with Billy Bones, and Hawkins nodded.');
    expect(p.childNodes).toHaveLength(1);
  });

  it('synchronizes aria-expanded across multiple loaded chapter documents and preserves it across re-annotation', () => {
    const controller = createCharacterNamesController({
      isClosed: () => false,
    });

    const doc0 = new MockDocument();
    const p0 = doc0.createElement('p');
    p0.textContent = 'Jim Hawkins met Billy Bones, then Hawkins ran.';
    doc0.body.appendChild(p0);

    const doc1 = new MockDocument();
    const p1 = doc1.createElement('p');
    p1.textContent = 'Billy Bones glared at Jim Hawkins.';
    doc1.body.appendChild(p1);

    controller.handleDocumentLoaded(doc0 as unknown as Document, 0);
    controller.handleDocumentLoaded(doc1 as unknown as Document, 1);
    controller.setCharacterNames(SAMPLE_CHARACTERS);

    const getExpandedStates = (d: MockDocument) =>
      d.querySelectorAll(CHARACTER_NAME_SELECTOR).map((b) => [
        b.getAttribute(CHARACTER_ID_ATTR),
        b.getAttribute('aria-expanded'),
      ]);

    expect(getExpandedStates(doc0)).toEqual([
      ['char-jim', 'false'],
      ['char-bones', 'false'],
      ['char-jim', 'false'],
    ]);
    expect(getExpandedStates(doc1)).toEqual([
      ['char-bones', 'false'],
      ['char-jim', 'false'],
    ]);

    // Opening Jim Hawkins expands all occurrences across both documents
    controller.setActiveCharacterId('char-jim');
    expect(getExpandedStates(doc0)).toEqual([
      ['char-jim', 'true'],
      ['char-bones', 'false'],
      ['char-jim', 'true'],
    ]);
    expect(getExpandedStates(doc1)).toEqual([
      ['char-bones', 'false'],
      ['char-jim', 'true'],
    ]);

    // Newly loaded chapter document inherits the active character expanded state
    const doc2 = new MockDocument();
    const p2 = doc2.createElement('p');
    p2.textContent = 'Jim Hawkins and Dr. Livesey arrived.';
    doc2.body.appendChild(p2);
    controller.handleDocumentLoaded(doc2 as unknown as Document, 2);
    expect(getExpandedStates(doc2)).toEqual([
      ['char-jim', 'true'],
      ['char-livesey', 'false'],
    ]);

    // Switching active character updates all documents
    controller.setActiveCharacterId('char-bones');
    expect(getExpandedStates(doc0)).toEqual([
      ['char-jim', 'false'],
      ['char-bones', 'true'],
      ['char-jim', 'false'],
    ]);
    expect(getExpandedStates(doc1)).toEqual([
      ['char-bones', 'true'],
      ['char-jim', 'false'],
    ]);
    expect(getExpandedStates(doc2)).toEqual([
      ['char-jim', 'false'],
      ['char-livesey', 'false'],
    ]);

    // Re-annotating while a character is active preserves aria-expanded
    controller.setCharacterNames([
      ...SAMPLE_CHARACTERS,
      { id: 'char-silver', mainName: 'Long John Silver', aliases: [] },
    ]);
    expect(getExpandedStates(doc0)).toEqual([
      ['char-jim', 'false'],
      ['char-bones', 'true'],
      ['char-jim', 'false'],
    ]);

    // Closing resets all buttons to aria-expanded="false"
    controller.setActiveCharacterId(null);
    expect(getExpandedStates(doc0)).toEqual([
      ['char-jim', 'false'],
      ['char-bones', 'false'],
      ['char-jim', 'false'],
    ]);
    expect(getExpandedStates(doc1)).toEqual([
      ['char-bones', 'false'],
      ['char-jim', 'false'],
    ]);

    controller.destroy();
    expect(doc0.querySelectorAll(CHARACTER_NAME_SELECTOR)).toHaveLength(0);
    expect(doc1.querySelectorAll(CHARACTER_NAME_SELECTOR)).toHaveLength(0);
    expect(doc2.querySelectorAll(CHARACTER_NAME_SELECTOR)).toHaveLength(0);
  });

  it('evicts disconnected chapter documents from loadedDocs and performs zero DOM mutations on them', () => {
    const controller = createCharacterNamesController({
      isClosed: () => false,
    });

    const doc0 = new MockDocument();
    const p0 = doc0.createElement('p');
    p0.textContent = 'Jim Hawkins walked down the quay.';
    doc0.body.appendChild(p0);
    const frame0 = { isConnected: true };
    (doc0.defaultView as { Element: typeof MockElement; frameElement?: { isConnected: boolean } }).frameElement =
      frame0;

    const doc1 = new MockDocument();
    const p1 = doc1.createElement('p');
    p1.textContent = 'Billy Bones met Long John Silver at the inn.';
    doc1.body.appendChild(p1);
    const frame1 = { isConnected: true };
    (doc1.defaultView as { Element: typeof MockElement; frameElement?: { isConnected: boolean } }).frameElement =
      frame1;

    controller.handleDocumentLoaded(doc0 as unknown as Document, 0);
    controller.handleDocumentLoaded(doc1 as unknown as Document, 1);
    controller.setCharacterNames(SAMPLE_CHARACTERS);

    expect(doc0.querySelectorAll(CHARACTER_NAME_SELECTOR)).toHaveLength(1);
    expect(doc1.querySelectorAll(CHARACTER_NAME_SELECTOR)).toHaveLength(1);

    // Simulate renderer unloading doc0's iframe
    frame0.isConnected = false;

    const doc0QuerySpy = vi.spyOn(doc0, 'querySelectorAll');
    const doc0CreateElementSpy = vi.spyOn(doc0, 'createElement');
    const doc0CreateElementNsSpy = vi.spyOn(doc0, 'createElementNS');

    // Updating cast must evict doc0 without touching its DOM, while still updating doc1
    controller.setCharacterNames([
      ...SAMPLE_CHARACTERS,
      { id: 'char-silver', mainName: 'Long John Silver', aliases: [] },
    ]);

    expect(doc0QuerySpy).not.toHaveBeenCalled();
    expect(doc0CreateElementSpy).not.toHaveBeenCalled();
    expect(doc0CreateElementNsSpy).not.toHaveBeenCalled();
    expect(doc1.querySelectorAll(CHARACTER_NAME_SELECTOR)).toHaveLength(2);

    // Simulate doc1's body becoming disconnected before a new chapter loads
    doc1.body.remove();
    const doc1QuerySpy = vi.spyOn(doc1, 'querySelectorAll');

    const doc2 = new MockDocument();
    const p2 = doc2.createElement('p');
    p2.textContent = 'Long John Silver smiled.';
    doc2.body.appendChild(p2);
    controller.handleDocumentLoaded(doc2 as unknown as Document, 2);
    controller.setActiveCharacterId('char-silver');

    expect(doc1QuerySpy).not.toHaveBeenCalled();
    expect(doc2.querySelectorAll(CHARACTER_NAME_SELECTOR)[0]?.getAttribute('aria-expanded')).toBe('true');

    controller.destroy();
  });

  it('restores keyboard focus to the matching replacement inline button after re-annotation detaches the original', () => {
    const activations: CharacterNameActivation[] = [];
    const controller = createCharacterNamesController({
      onCharacterNameActivate: (act) => activations.push(act),
      isClosed: () => false,
    });

    const doc = new MockDocument();
    const p = doc.createElement('p');
    p.textContent = 'Jim Hawkins met Billy Bones, and then Jim Hawkins watched Long John Silver.';
    doc.body.appendChild(p);
    const frame = { isConnected: true };
    (doc.defaultView as { Element: typeof MockElement; frameElement?: { isConnected: boolean } }).frameElement =
      frame;

    controller.handleDocumentLoaded(doc as unknown as Document, 0);
    controller.setCharacterNames(SAMPLE_CHARACTERS);

    const initialJimButtons = doc
      .querySelectorAll(CHARACTER_NAME_SELECTOR)
      .filter((b) => b.getAttribute(CHARACTER_ID_ATTR) === 'char-jim');
    expect(initialJimButtons).toHaveLength(2);
    const secondJimOriginal = initialJimButtons[1]!;

    // Activate the second occurrence of Jim Hawkins via Enter
    doc.dispatchKeydown(secondJimOriginal, 'Enter');
    expect(activations).toHaveLength(1);
    const activation = activations[0]!;

    // Trigger re-annotation with a new cast signature (unwraps and recreates all name spans)
    controller.setCharacterNames([
      ...SAMPLE_CHARACTERS,
      { id: 'char-silver', mainName: 'Long John Silver', aliases: [] },
    ]);

    expect(secondJimOriginal.isConnected).toBe(false);

    const replacementJimButtons = doc
      .querySelectorAll(CHARACTER_NAME_SELECTOR)
      .filter((b) => b.getAttribute(CHARACTER_ID_ATTR) === 'char-jim');
    expect(replacementJimButtons).toHaveLength(2);
    expect(replacementJimButtons[1]).not.toBe(secondJimOriginal);

    // Pressing Escape invokes activation.restoreFocus() -> focuses the second replacement button
    expect(activation.restoreFocus()).toBe(true);
    expect(secondJimOriginal.focus).not.toHaveBeenCalled();
    expect(replacementJimButtons[0]!.focus).not.toHaveBeenCalled();
    expect(replacementJimButtons[1]!.focus).toHaveBeenCalledTimes(1);
    expect(replacementJimButtons[1]!.focus).toHaveBeenCalledWith({ preventScroll: true });

    // If occurrences shrink, restoreFocus falls back to the nearest remaining occurrence
    replacementJimButtons[1]!.remove();
    expect(activation.restoreFocus()).toBe(true);
    expect(replacementJimButtons[0]!.focus).toHaveBeenCalledTimes(1);
    expect(replacementJimButtons[0]!.focus).toHaveBeenCalledWith({ preventScroll: true });

    // If the host iframe detaches, restoreFocus returns false
    frame.isConnected = false;
    expect(activation.restoreFocus()).toBe(false);

    controller.destroy();
  });
});
