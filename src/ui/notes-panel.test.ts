import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBookmarksPanel } from './bookmarks-panel';
import { createHighlightsPanel } from './highlights-panel';
import { createNotesPanel } from './notes-panel';

interface StubNode {
  readonly nodeType: number;
  readonly tagName: string;
  id: string;
  type: string;
  className: string;
  textContent: string;
  value: string;
  htmlFor: string;
  rows: number;
  maxLength: number;
  placeholder: string;
  tabIndex: number;
  disabled: boolean;
  hidden: boolean;
  readonly dataset: Record<string, string>;
  readonly attributes: Record<string, string>;
  readonly listeners: Record<string, Array<(event?: unknown) => void>>;
  readonly children: StubNode[];
  readonly classList: {
    add: (cls: string) => void;
    remove: (cls: string) => void;
    toggle: (cls: string, force?: boolean) => void;
  };
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  append(...nodes: unknown[]): void;
  replaceChildren(...nodes: unknown[]): void;
  addEventListener(event: string, listener: (event?: unknown) => void): void;
  contains(target: unknown): boolean;
  focus(): void;
}

function installStubDom() {
  const elementsById = new Map<string, StubNode>();
  let activeElement: StubNode | null = null;

  const makeEl = (tag: string): StubNode => {
    let id = '';
    const classes = new Set<string>();
    const el: StubNode = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      get id() {
        return id;
      },
      set id(val: string) {
        id = val;
        if (val) {
          elementsById.set(val, el);
        }
      },
      type: '',
      className: '',
      textContent: '',
      value: '',
      htmlFor: '',
      rows: 0,
      maxLength: 0,
      placeholder: '',
      tabIndex: 0,
      disabled: false,
      hidden: false,
      dataset: {},
      attributes: {},
      listeners: {},
      children: [],
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        toggle: (c, force) => {
          if (force === undefined ? !classes.has(c) : force) {
            classes.add(c);
          } else {
            classes.delete(c);
          }
        },
      },
      setAttribute(name, value) {
        el.attributes[name] = value;
      },
      removeAttribute(name) {
        delete el.attributes[name];
      },
      append(...nodes) {
        for (const n of nodes) {
          if (n && typeof n === 'object') {
            el.children.push(n as StubNode);
          }
        }
      },
      replaceChildren(...nodes) {
        el.children.length = 0;
        el.append(...nodes);
      },
      addEventListener(event, listener) {
        (el.listeners[event] ??= []).push(listener);
      },
      contains(target) {
        if (target === el) return true;
        return el.children.some((c) => typeof c.contains === 'function' && c.contains(target));
      },
      focus() {
        if (!el.disabled) {
          activeElement = el;
        }
      },
    };
    return el;
  };

  vi.stubGlobal('document', {
    get activeElement() {
      return activeElement;
    },
    createElement: makeEl,
    createTextNode: (text: string) => ({ nodeType: 3, textContent: text }),
  });

  return {
    elementsById,
    getActiveElement: () => activeElement,
  };
}

describe('notes-panel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('merges Bookmarks and Highlights into one aside landmark with WAI-ARIA tabs and keyboard navigation', () => {
    const dom = installStubDom();
    const onTabChange = vi.fn();
    const onExportNotes = vi.fn();
    const bookmarksPanel = createBookmarksPanel(
      { onSelectBookmark: vi.fn(), onRemoveBookmark: vi.fn(), onExportNotes },
      { embedded: true },
    );
    const highlightsPanel = createHighlightsPanel(
      {
        onSelectSentence: vi.fn(),
        onClearSelection: vi.fn(),
        onSaveNewHighlight: vi.fn(),
        onSelectHighlight: vi.fn(),
        onSaveHighlightNote: vi.fn(),
        onRemoveHighlight: vi.fn(),
        onExportNotes,
      },
      { embedded: true },
    );
    const notesPanel = createNotesPanel(bookmarksPanel, highlightsPanel, { onTabChange, onExportNotes });

    expect(notesPanel.root.id).toBe('notes-panel');
    expect(notesPanel.root.tagName).toBe('ASIDE');
    expect((notesPanel.root as unknown as StubNode).attributes['aria-label']).toBe('Notes');
    expect(notesPanel.getActiveTab()).toBe('bookmarks');
    expect((notesPanel.bookmarksTab as unknown as StubNode).attributes['aria-selected']).toBe('true');
    expect((notesPanel.highlightsTab as unknown as StubNode).attributes['aria-selected']).toBe('false');
    expect(notesPanel.bookmarksTabPanel.hidden).toBe(false);
    expect(notesPanel.highlightsTabPanel.hidden).toBe(true);

    // ArrowRight on tablist switches to Highlights tab and focuses it
    const tablist = (notesPanel.root as unknown as StubNode).children[1]!;
    tablist.listeners.keydown?.[0]?.({ key: 'ArrowRight', preventDefault: vi.fn() });
    expect(notesPanel.getActiveTab()).toBe('highlights');
    expect(onTabChange).toHaveBeenCalledWith('highlights');
    expect((notesPanel.highlightsTab as unknown as StubNode).attributes['aria-selected']).toBe('true');
    expect(notesPanel.highlightsTabPanel.hidden).toBe(false);
    expect(notesPanel.bookmarksTabPanel.hidden).toBe(true);
    expect(dom.getActiveElement()).toBe(notesPanel.highlightsTab);

    // Home returns to Bookmarks tab
    tablist.listeners.keydown?.[0]?.({ key: 'Home', preventDefault: vi.fn() });
    expect(notesPanel.getActiveTab()).toBe('bookmarks');
    expect(dom.getActiveElement()).toBe(notesPanel.bookmarksTab);

    // Export button starts disabled and invokes callback once enabled
    expect(notesPanel.exportButton.disabled).toBe(true);
    notesPanel.setCanExport(true);
    expect(notesPanel.exportButton.disabled).toBe(false);
    (notesPanel.exportButton as unknown as StubNode).listeners.click?.[0]?.();
    expect(onExportNotes).toHaveBeenCalledTimes(1);
  });
});
