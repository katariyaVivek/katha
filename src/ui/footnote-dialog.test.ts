import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FootnoteContent } from '../renderer';
import { createFootnoteDialog } from './footnote-dialog';

interface StubTextNode {
  readonly nodeType: 3;
  readonly textContent: string;
}

interface StubElement {
  readonly nodeType: 1;
  readonly tagName: string;
  id: string;
  type: string;
  className: string;
  textContent: string;
  hidden: boolean;
  tabIndex: number;
  scrollTop: number;
  readonly attributes: Record<string, string>;
  readonly children: Array<StubElement | StubTextNode>;
  readonly listeners: Map<string, Array<() => void>>;
  setAttribute(name: string, value: string): void;
  append(...nodes: Array<StubElement | StubTextNode>): void;
  replaceChildren(...nodes: Array<StubElement | StubTextNode>): void;
  addEventListener(type: string, listener: () => void): void;
  contains(node: unknown): boolean;
  focus(): void;
}

function installStubDom(): {
  getActiveElement(): StubElement | null;
  getInnerHtmlWrites(): number;
} {
  let activeElement: StubElement | null = null;
  let innerHtmlWrites = 0;

  const createStubElement = (tag: string): StubElement => {
    const el: StubElement = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      id: '',
      type: '',
      className: '',
      textContent: '',
      hidden: false,
      tabIndex: tag.toLowerCase() === 'button' ? 0 : -1,
      scrollTop: 0,
      attributes: {},
      children: [],
      listeners: new Map(),
      setAttribute(name: string, value: string) {
        el.attributes[name] = value;
      },
      append(...nodes: Array<StubElement | StubTextNode>) {
        el.children.push(...nodes);
      },
      replaceChildren(...nodes: Array<StubElement | StubTextNode>) {
        el.children.length = 0;
        el.children.push(...nodes);
      },
      addEventListener(type: string, listener: () => void) {
        const list = el.listeners.get(type) ?? [];
        list.push(listener);
        el.listeners.set(type, list);
      },
      contains(node: unknown): boolean {
        if (node === el) return true;
        return el.children.some((child) => child.nodeType === 1 && child.contains(node));
      },
      focus() {
        activeElement = el;
      },
    };
    Object.defineProperty(el, 'innerHTML', {
      set() {
        innerHtmlWrites += 1;
      },
      get() {
        return '';
      },
    });
    return el;
  };

  vi.stubGlobal('document', {
    createElement: createStubElement,
    createTextNode(text: string): StubTextNode {
      return { nodeType: 3, textContent: text };
    },
  });

  return {
    getActiveElement: () => activeElement,
    getInnerHtmlWrites: () => innerHtmlWrites,
  };
}

describe('createFootnoteDialog', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders a non-modal dialog with safe DOM nodes and never writes innerHTML', () => {
    const dom = installStubDom();
    const onClose = vi.fn();
    const onGoToNote = vi.fn();
    const dialog = createFootnoteDialog({ onClose, onGoToNote });

    const root = dialog.root as unknown as StubElement;
    expect(root.attributes['role']).toBe('dialog');
    expect(root.attributes['aria-modal']).toBe('false');
    expect(root.attributes['aria-labelledby']).toBe('footnote-dialog-heading');
    expect(root.tabIndex).toBe(-1);
    expect(dialog.isHidden()).toBe(true);

    const sameChapterNote: FootnoteContent = {
      label: 'Footnote 1',
      paragraphs: [
        [
          { type: 'text', text: 'See ' },
          { type: 'element', tag: 'em', children: [{ type: 'text', text: 'Chapter 1' }] },
          { type: 'text', text: ' <script>alert(1)</script>' },
        ],
      ],
      isCrossChapter: false,
      restoreFocus: () => true,
    };

    dialog.show(sameChapterNote);
    dialog.focus();

    expect(dialog.isHidden()).toBe(false);
    expect(dialog.heading.textContent).toBe('Footnote 1');
    expect(dialog.goToButton.hidden).toBe(true);
    expect(dom.getActiveElement()).toBe(root);
    expect(dom.getInnerHtmlWrites()).toBe(0);

    const body = dialog.body as unknown as StubElement;
    expect(body.children).toHaveLength(1);
    const p = body.children[0] as StubElement;
    expect(p.tagName).toBe('P');
    expect(p.children).toHaveLength(3);
    expect((p.children[1] as StubElement).tagName).toBe('EM');
    expect((p.children[2] as StubTextNode).textContent).toBe(' <script>alert(1)</script>');

    // Clicking Close invokes onClose
    const closeBtn = dialog.closeButton as unknown as StubElement;
    closeBtn.listeners.get('click')?.forEach((fn) => fn());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows Go to note button for cross-chapter notes and hides it on hide()', () => {
    installStubDom();
    const onClose = vi.fn();
    const onGoToNote = vi.fn();
    const dialog = createFootnoteDialog({ onClose, onGoToNote });

    dialog.show({
      label: 'Footnote 2',
      paragraphs: [[{ type: 'text', text: 'Endnote text.' }]],
      isCrossChapter: true,
      targetHref: 'endnotes.xhtml#en2',
      restoreFocus: () => true,
    });

    expect(dialog.goToButton.hidden).toBe(false);
    const goToBtn = dialog.goToButton as unknown as StubElement;
    goToBtn.listeners.get('click')?.forEach((fn) => fn());
    expect(onGoToNote).toHaveBeenCalledTimes(1);

    dialog.hide();
    expect(dialog.isHidden()).toBe(true);
    expect(dialog.goToButton.hidden).toBe(true);
    expect((dialog.body as unknown as StubElement).children).toHaveLength(0);
  });

  it('exposes #footnote-dialog-body as a focusable named region and resets scrollTop on show() and hide()', () => {
    installStubDom();
    const dialog = createFootnoteDialog({ onClose: vi.fn(), onGoToNote: vi.fn() });
    const body = dialog.body as unknown as StubElement;

    expect(body.tabIndex).toBe(0);
    expect(body.attributes['role']).toBe('region');
    expect(body.attributes['aria-labelledby']).toBe('footnote-dialog-heading');

    dialog.show({
      label: 'Footnote 1',
      paragraphs: [[{ type: 'text', text: 'First long footnote.' }]],
      isCrossChapter: false,
      restoreFocus: () => true,
    });
    body.scrollTop = 180;

    dialog.show({
      label: 'Footnote 2',
      paragraphs: [[{ type: 'text', text: 'Second footnote.' }]],
      isCrossChapter: false,
      restoreFocus: () => true,
    });
    expect(body.scrollTop).toBe(0);

    body.scrollTop = 95;
    dialog.hide();
    expect(body.scrollTop).toBe(0);
  });
});
