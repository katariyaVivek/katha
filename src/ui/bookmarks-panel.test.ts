import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoredBookmark } from '../storage';
import { createBookmarksPanel, formatBookmarkCount } from './bookmarks-panel';

interface StubNode {
  readonly nodeType: 1 | 3;
  textContent: string;
}

interface StubElement extends StubNode {
  readonly nodeType: 1;
  readonly tagName: string;
  id: string;
  type: string;
  className: string;
  hidden: boolean;
  disabled: boolean;
  tabIndex: number;
  readonly dataset: Record<string, string>;
  readonly attributes: Record<string, string>;
  readonly classes: Set<string>;
  readonly classList: {
    toggle(cls: string, force?: boolean): boolean;
  };
  readonly children: StubNode[];
  readonly listeners: Record<string, Array<(event: unknown) => void>>;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  append(...nodes: StubNode[]): void;
  replaceChildren(...nodes: StubNode[]): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  contains(node: unknown): boolean;
  focus(): void;
}

function installStubDom() {
  const elementsById = new Map<string, StubElement>();
  let activeElement: StubElement | null = null;
  let innerHtmlAssigned = false;

  const createElement = (tag: string): StubElement => {
    let id = '';
    const classes = new Set<string>();
    const el: StubElement = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      get id() {
        return id;
      },
      set id(nextId: string) {
        id = nextId;
        if (nextId) {
          elementsById.set(nextId, el);
        }
      },
      type: '',
      className: '',
      textContent: '',
      hidden: false,
      disabled: false,
      tabIndex: 0,
      dataset: {},
      attributes: {},
      classes,
      classList: {
        toggle(cls: string, force?: boolean) {
          if (force === undefined) {
            if (classes.has(cls)) {
              classes.delete(cls);
              return false;
            }
            classes.add(cls);
            return true;
          }
          if (force) {
            classes.add(cls);
            return true;
          }
          classes.delete(cls);
          return false;
        },
      },
      children: [],
      listeners: {},
      setAttribute(name: string, value: string) {
        el.attributes[name] = value;
      },
      removeAttribute(name: string) {
        delete el.attributes[name];
      },
      append(...nodes: StubNode[]) {
        el.children.push(...nodes);
      },
      replaceChildren(...nodes: StubNode[]) {
        el.children.length = 0;
        el.children.push(...nodes);
      },
      addEventListener(type: string, listener: (event: unknown) => void) {
        (el.listeners[type] ??= []).push(listener);
      },
      contains(node: unknown) {
        if (node === el) return true;
        return el.children.some((child) => child.nodeType === 1 && (child as StubElement).contains(node));
      },
      focus() {
        activeElement = el;
      },
    };
    Object.defineProperty(el, 'innerHTML', {
      set() {
        innerHtmlAssigned = true;
        throw new Error('innerHTML must never be used in bookmarks-panel');
      },
      get() {
        return '';
      },
    });
    return el;
  };

  vi.stubGlobal('document', {
    createElement,
    createTextNode(text: string): StubNode {
      return { nodeType: 3, textContent: text };
    },
    get activeElement() {
      return activeElement;
    },
  });

  return {
    elementsById,
    getActiveElement: () => activeElement,
    wasInnerHtmlAssigned: () => innerHtmlAssigned,
  };
}

function makeBookmark(overrides?: Partial<StoredBookmark>): StoredBookmark {
  return {
    id: 'bm-1',
    bookId: 'book-1',
    cfi: 'epubcfi(/6/2!/4/2/1:0)',
    sectionIndex: 0,
    characterOffset: 0,
    sectionTitle: 'Chapter 1: Loomings',
    snippet: 'Call me Ishmael. Some years ago I thought I would sail about a little.',
    createdAt: 1000,
    ...overrides,
  };
}

describe('bookmarks-panel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('formats bookmark counts cleanly', () => {
    expect(formatBookmarkCount(0)).toBe('0 bookmarks');
    expect(formatBookmarkCount(1)).toBe('1 bookmark');
    expect(formatBookmarkCount(3)).toBe('3 bookmarks');
  });

  it('renders bookmarks strictly with text nodes and never assigns innerHTML', () => {
    const dom = installStubDom();
    const onSelectBookmark = vi.fn();
    const onRemoveBookmark = vi.fn();

    const panel = createBookmarksPanel({ onSelectBookmark, onRemoveBookmark });

    expect(panel.root.id).toBe('bookmarks-panel');
    expect((panel.root as unknown as StubElement).attributes['aria-label']).toBe('Bookmarks');
    expect(panel.root.hidden).toBe(true);
    expect(panel.emptyState.hidden).toBe(false);
    expect(panel.list.hidden).toBe(true);

    const maliciousBookmark = makeBookmark({
      id: 'bm-xss',
      sectionTitle: '<img src=x onerror=alert(1)>',
      snippet: '<script>alert("xss")</script> Safe excerpt',
    });
    const secondBookmark = makeBookmark({
      id: 'bm-2',
      sectionIndex: 1,
      sectionTitle: 'Chapter 2: The Spouter-Inn',
      snippet: 'Entering that gable-ended Spouter-Inn.',
    });

    panel.setBookmarks([maliciousBookmark, secondBookmark], 'bm-xss');

    expect(dom.wasInnerHtmlAssigned()).toBe(false);
    expect(panel.count.textContent).toBe('2 bookmarks');
    expect(panel.emptyState.hidden).toBe(true);
    expect(panel.list.hidden).toBe(false);

    const listEl = panel.list as unknown as StubElement;
    expect(listEl.children).toHaveLength(2);

    const firstRow = listEl.children[0] as StubElement;
    expect(firstRow.classes.has('is-active')).toBe(true);
    const jumpBtn = firstRow.children[0] as StubElement;
    const removeBtn = firstRow.children[1] as StubElement;
    expect(jumpBtn.attributes['aria-current']).toBe('true');
    expect(removeBtn.attributes['aria-label']).toBe(
      'Remove bookmark in <img src=x onerror=alert(1)>: “<script>alert("xss")</script> Safe excerpt”',
    );

    const chapterEl = jumpBtn.children[0] as StubElement;
    const snippetEl = jumpBtn.children[1] as StubElement;
    expect(chapterEl.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(snippetEl.children[0]?.nodeType).toBe(3);
    expect(snippetEl.children[0]?.textContent).toBe('<script>alert("xss")</script> Safe excerpt');

    jumpBtn.listeners.click?.[0]?.({});
    expect(onSelectBookmark).toHaveBeenCalledWith(maliciousBookmark);

    removeBtn.listeners.click?.[0]?.({});
    expect(onRemoveBookmark).toHaveBeenCalledWith(maliciousBookmark);
  });

  it('moves focus to the next bookmark or panel heading after removal', () => {
    const dom = installStubDom();
    const panel = createBookmarksPanel({
      onSelectBookmark: vi.fn(),
      onRemoveBookmark: vi.fn(),
    });

    const bm1 = makeBookmark({ id: 'bm-1', sectionTitle: 'Chapter 1' });
    const bm2 = makeBookmark({ id: 'bm-2', sectionIndex: 1, sectionTitle: 'Chapter 2' });
    panel.setBookmarks([bm1, bm2], null);

    panel.focusBookmarkAt(1);
    const listEl = panel.list as unknown as StubElement;
    expect(dom.getActiveElement()).toBe((listEl.children[1] as StubElement).children[0]);

    // When removing the last bookmark, focus falls back to the panel heading
    panel.setBookmarks([], null);
    panel.focusBookmarkAt(0);
    expect(dom.getActiveElement()).toBe(panel.heading);
    expect(panel.emptyState.hidden).toBe(false);
    expect(panel.list.hidden).toBe(true);
  });

  it('disambiguates bookmark remove aria-labels in the same chapter with normalized excerpts and 1-based ordinals', () => {
    installStubDom();
    const panel = createBookmarksPanel({
      onSelectBookmark: vi.fn(),
      onRemoveBookmark: vi.fn(),
    });

    const longPrefix = 'Call me Ishmael. Some years ago never mind how long precisely';
    const bookmarks: StoredBookmark[] = [
      makeBookmark({
        id: 'bm-1',
        sectionTitle: 'Chapter 1: Morning',
        snippet: '  First   passage\nwith   extra spaces.  ',
      }),
      makeBookmark({
        id: 'bm-2',
        sectionTitle: 'Chapter 1: Morning',
        snippet: 'Second distinct passage in the chapter.',
      }),
      makeBookmark({
        id: 'bm-3',
        sectionTitle: 'Chapter 1: Morning',
        snippet: `${longPrefix} — first ending`,
      }),
      makeBookmark({
        id: 'bm-4',
        sectionTitle: 'Chapter 1: Morning',
        snippet: `${longPrefix} — second ending`,
      }),
      makeBookmark({
        id: 'bm-5',
        sectionTitle: 'Chapter 1: Morning',
        snippet: '',
      }),
      makeBookmark({
        id: 'bm-6',
        sectionTitle: 'Chapter 1: Morning',
        snippet: '   \n\t  ',
      }),
      makeBookmark({
        id: 'bm-7',
        sectionTitle: 'Chapter 2: Evening',
        snippet: '',
      }),
    ];

    panel.setBookmarks(bookmarks, null);

    const listEl = panel.list as unknown as StubElement;
    const labels = listEl.children.map((row) => ((row as StubElement).children[1] as StubElement).attributes['aria-label']);

    expect(labels).toEqual([
      'Remove bookmark in Chapter 1: Morning: “First passage with extra spaces.”',
      'Remove bookmark in Chapter 1: Morning: “Second distinct passage in the chapter.”',
      'Remove bookmark in Chapter 1: Morning: “Call me Ishmael. Some years ago never mind how…” (1)',
      'Remove bookmark in Chapter 1: Morning: “Call me Ishmael. Some years ago never mind how…” (2)',
      'Remove bookmark in Chapter 1: Morning (1)',
      'Remove bookmark in Chapter 1: Morning (2)',
      'Remove bookmark in Chapter 2: Evening',
    ]);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('renders an Export notes button that stays disabled when empty and moves focus to heading if disabled while focused', () => {
    const dom = installStubDom();
    const onExportNotes = vi.fn();
    const panel = createBookmarksPanel({
      onSelectBookmark: vi.fn(),
      onRemoveBookmark: vi.fn(),
      onExportNotes,
    });

    panel.setHidden(false);
    expect(panel.exportButton.id).toBe('bookmarks-export-button');
    expect(panel.exportButton.textContent).toBe('Export notes');
    expect(panel.exportButton.disabled).toBe(true);

    const exportBtnStub = panel.exportButton as unknown as StubElement;
    exportBtnStub.listeners.click?.[0]?.({});
    expect(onExportNotes).not.toHaveBeenCalled();

    panel.setCanExport?.(true);
    expect(panel.exportButton.disabled).toBe(false);
    exportBtnStub.listeners.click?.[0]?.({});
    expect(onExportNotes).toHaveBeenCalledTimes(1);

    panel.exportButton.focus();
    expect(dom.getActiveElement()).toBe(panel.exportButton);

    panel.setCanExport?.(false);
    expect(panel.exportButton.disabled).toBe(true);
    expect(dom.getActiveElement()).toBe(panel.heading);

    panel.setCanExport?.(true);
    panel.clear();
    expect(panel.exportButton.disabled).toBe(true);
  });
});
