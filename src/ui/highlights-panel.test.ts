import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HighlightSelection } from '../renderer';
import type { StoredHighlight } from '../storage';
import { createHighlightsPanel, formatHighlightCount } from './highlights-panel';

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
  value: string;
  rows: number;
  maxLength: number;
  placeholder: string;
  htmlFor: string;
  readonly dataset: Record<string, string>;
  readonly attributes: Record<string, string>;
  readonly classes: Set<string>;
  readonly classList: {
    add(cls: string): void;
    remove(cls: string): void;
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
      value: '',
      rows: 0,
      maxLength: 0,
      placeholder: '',
      htmlFor: '',
      dataset: {},
      attributes: {},
      classes,
      classList: {
        add(cls: string) {
          classes.add(cls);
        },
        remove(cls: string) {
          classes.delete(cls);
        },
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
        throw new Error('innerHTML must never be used in highlights-panel');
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

function makeHighlight(overrides?: Partial<StoredHighlight>): StoredHighlight {
  return {
    id: 'hl-1',
    bookId: 'book-1',
    cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:16)',
    sectionIndex: 0,
    characterOffset: 0,
    sectionTitle: 'Chapter 1: Loomings',
    text: 'Call me Ishmael.',
    note: '',
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeSelection(overrides?: Partial<HighlightSelection>): HighlightSelection {
  return {
    cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:16)',
    sectionIndex: 0,
    characterOffset: 0,
    sectionTitle: 'Chapter 1: Loomings',
    text: 'Call me Ishmael.',
    ...overrides,
  };
}

describe('highlights-panel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('formats highlight counts cleanly', () => {
    expect(formatHighlightCount(0)).toBe('0 highlights');
    expect(formatHighlightCount(1)).toBe('1 highlight');
    expect(formatHighlightCount(4)).toBe('4 highlights');
  });

  it('renders highlights and notes safely with text nodes and never assigns innerHTML', () => {
    const dom = installStubDom();
    const onSelectHighlight = vi.fn();
    const onSaveHighlightNote = vi.fn();
    const onRemoveHighlight = vi.fn();

    const panel = createHighlightsPanel({
      onSelectSentence: vi.fn(),
      onClearSelection: vi.fn(),
      onSaveNewHighlight: vi.fn(),
      onSelectHighlight,
      onSaveHighlightNote,
      onRemoveHighlight,
    });

    expect(panel.root.id).toBe('highlights-panel');
    expect((panel.root as unknown as StubElement).attributes['aria-label']).toBe('Highlights');
    expect(panel.root.hidden).toBe(true);
    expect(panel.emptyState.hidden).toBe(false);
    expect(panel.list.hidden).toBe(true);

    const xssHighlight = makeHighlight({
      id: 'hl-xss',
      sectionTitle: '<img src=x onerror=alert(1)>',
      text: '<script>alert("xss")</script> Safe quote',
      note: '<b>Not bold</b> & safe note',
    });
    const secondHighlight = makeHighlight({
      id: 'hl-2',
      sectionIndex: 1,
      sectionTitle: 'Chapter 2: The Spouter-Inn',
      text: 'Entering that gable-ended Spouter-Inn.',
      note: '',
    });

    panel.setHighlights([xssHighlight, secondHighlight], 'hl-xss');

    expect(dom.wasInnerHtmlAssigned()).toBe(false);
    expect(panel.count.textContent).toBe('2 highlights');
    expect(panel.emptyState.hidden).toBe(true);
    expect(panel.list.hidden).toBe(false);

    const listEl = panel.list as unknown as StubElement;
    expect(listEl.children).toHaveLength(2);

    const firstRow = listEl.children[0] as StubElement;
    expect(firstRow.classes.has('is-active')).toBe(true);
    expect(firstRow.classes.has('has-note')).toBe(true);

    const jumpBtn = firstRow.children[0] as StubElement;
    expect(jumpBtn.attributes['aria-current']).toBe('true');

    jumpBtn.listeners.click?.[0]?.({});
    expect(onSelectHighlight).toHaveBeenCalledWith(xssHighlight);

    const actions = firstRow.children[1] as StubElement;
    const editBtn = actions.children[0] as StubElement;
    const removeBtn = actions.children[1] as StubElement;
    expect(editBtn.textContent).toBe('Edit note');
    expect(editBtn.attributes['aria-label']).toBe(
      'Edit note for highlight in <img src=x onerror=alert(1)>: “<script>alert("xss")</script> Safe quote”',
    );
    expect(editBtn.attributes['aria-expanded']).toBe('false');
    expect(editBtn.attributes['aria-controls']).toBeUndefined();
    expect(removeBtn.attributes['aria-label']).toBe(
      'Remove highlight in <img src=x onerror=alert(1)>: “<script>alert("xss")</script> Safe quote”',
    );

    removeBtn.listeners.click?.[0]?.({});
    expect(onRemoveHighlight).toHaveBeenCalledWith(xssHighlight);
  });

  it('supports keyboard sentence selection composer and saving a new highlight with note', () => {
    const dom = installStubDom();
    const onSelectSentence = vi.fn();
    const onClearSelection = vi.fn();
    const onSaveNewHighlight = vi.fn();

    const panel = createHighlightsPanel({
      onSelectSentence,
      onClearSelection,
      onSaveNewHighlight,
      onSelectHighlight: vi.fn(),
      onSaveHighlightNote: vi.fn(),
      onRemoveHighlight: vi.fn(),
    });

    const saveBtn = dom.elementsById.get('highlight-save-button')!;
    const clearBtn = dom.elementsById.get('highlight-clear-selection')!;
    expect(saveBtn.disabled).toBe(true);
    expect(clearBtn.hidden).toBe(true);

    dom.elementsById.get('highlight-select-current')?.listeners.click?.[0]?.({});
    expect(onSelectSentence).toHaveBeenCalledWith('current', false);

    dom.elementsById.get('highlight-select-expand')?.listeners.click?.[0]?.({});
    expect(onSelectSentence).toHaveBeenCalledWith('next', true);

    panel.setSelection(makeSelection(), { focusNote: true });
    expect(saveBtn.disabled).toBe(false);
    expect(clearBtn.hidden).toBe(false);
    expect(dom.getActiveElement()).toBe(panel.noteInput);

    panel.noteInput.value = 'Opening line';
    const composer = dom.elementsById.get('highlight-composer')!;
    const preventDefault = vi.fn();
    composer.listeners.submit?.[0]?.({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(onSaveNewHighlight).toHaveBeenCalledWith('Opening line');

    clearBtn.listeners.click?.[0]?.({});
    expect(onClearSelection).toHaveBeenCalled();
  });

  it('supports inline note editing, saving, and Escape cancellation', () => {
    const dom = installStubDom();
    const onSaveHighlightNote = vi.fn();

    const panel = createHighlightsPanel({
      onSelectSentence: vi.fn(),
      onClearSelection: vi.fn(),
      onSaveNewHighlight: vi.fn(),
      onSelectHighlight: vi.fn(),
      onSaveHighlightNote,
      onRemoveHighlight: vi.fn(),
    });

    const hl = makeHighlight({ id: 'hl-edit', note: 'Initial note' });
    panel.setHighlights([hl], null);

    const listEl = panel.list as unknown as StubElement;
    const row = listEl.children[0] as StubElement;
    const actions = row.children[1] as StubElement;
    const editBtn = actions.children[0] as StubElement;

    editBtn.listeners.click?.[0]?.({});
    expect(panel.isEditingNote()).toBe(true);

    const editTextarea = dom.elementsById.get('highlight-edit-note-hl-edit')!;
    expect(editTextarea.value).toBe('Initial note');
    expect(dom.getActiveElement()).toBe(editTextarea);

    // Cancel editing restores focus to edit button
    expect(panel.cancelEditing({ restoreFocus: true })).toBe(true);
    expect(panel.isEditingNote()).toBe(false);

    // Re-open editor and submit updated note
    const refreshedRow = listEl.children[0] as StubElement;
    const refreshedEditBtn = (refreshedRow.children[1] as StubElement).children[0] as StubElement;
    refreshedEditBtn.listeners.click?.[0]?.({});
    const textareaAgain = dom.elementsById.get('highlight-edit-note-hl-edit')!;
    textareaAgain.value = 'Updated note';

    const editForm = (listEl.children[0] as StubElement).children[2] as StubElement;
    editForm.listeners.submit?.[0]?.({ preventDefault: vi.fn() });
    expect(onSaveHighlightNote).toHaveBeenCalledWith(hl, 'Updated note');
    expect(panel.isEditingNote()).toBe(false);
  });

  it('moves focus to the next highlight or heading after removal', () => {
    const dom = installStubDom();
    const panel = createHighlightsPanel({
      onSelectSentence: vi.fn(),
      onClearSelection: vi.fn(),
      onSaveNewHighlight: vi.fn(),
      onSelectHighlight: vi.fn(),
      onSaveHighlightNote: vi.fn(),
      onRemoveHighlight: vi.fn(),
    });

    const hl1 = makeHighlight({ id: 'hl-1' });
    const hl2 = makeHighlight({ id: 'hl-2', sectionIndex: 1, sectionTitle: 'Chapter 2' });
    panel.setHighlights([hl1, hl2], null);

    panel.focusHighlightAt(1);
    const listEl = panel.list as unknown as StubElement;
    expect(dom.getActiveElement()).toBe((listEl.children[1] as StubElement).children[0]);

    panel.setHighlights([], null);
    panel.focusHighlightAt(0);
    expect(dom.getActiveElement()).toBe(panel.heading);
    expect(panel.emptyState.hidden).toBe(false);
    expect(panel.list.hidden).toBe(true);
  });

  it('moves focus to #highlight-select-current when clearing selection from focused composer action buttons', () => {
    const dom = installStubDom();
    const panel = createHighlightsPanel({
      onSelectSentence: vi.fn(),
      onClearSelection: vi.fn(),
      onSaveNewHighlight: vi.fn(),
      onSelectHighlight: vi.fn(),
      onSaveHighlightNote: vi.fn(),
      onRemoveHighlight: vi.fn(),
    });

    panel.setHidden(false);
    const selectCurrentBtn = dom.elementsById.get('highlight-select-current')!;
    const saveBtn = dom.elementsById.get('highlight-save-button')!;
    const clearBtn = dom.elementsById.get('highlight-clear-selection')!;

    // Clearing while #highlight-clear-selection is focused moves focus to #highlight-select-current
    panel.setSelection(makeSelection());
    clearBtn.focus();
    panel.setSelection(null);
    expect(clearBtn.hidden).toBe(true);
    expect(saveBtn.disabled).toBe(true);
    expect(dom.getActiveElement()).toBe(selectCurrentBtn);

    // Clearing while #highlight-save-button is focused also moves focus to #highlight-select-current
    panel.setSelection(makeSelection());
    saveBtn.focus();
    panel.setSelection(null);
    expect(dom.getActiveElement()).toBe(selectCurrentBtn);

    // Clearing while focus is elsewhere (e.g. #highlight-note-input) does not steal focus
    panel.setSelection(makeSelection());
    panel.noteInput.focus();
    panel.setSelection(null);
    expect(dom.getActiveElement()).toBe(panel.noteInput);

    // Clearing while panel is hidden does not move focus to #highlight-select-current
    panel.setSelection(makeSelection());
    clearBtn.focus();
    panel.setHidden(true);
    panel.setSelection(null);
    expect(dom.getActiveElement()).toBe(clearBtn);
  });

  it('focuses specific highlight rows and edit buttons via focusSelectCurrent, focusHighlightById, and focusEditButton', () => {
    const dom = installStubDom();
    const panel = createHighlightsPanel({
      onSelectSentence: vi.fn(),
      onClearSelection: vi.fn(),
      onSaveNewHighlight: vi.fn(),
      onSelectHighlight: vi.fn(),
      onSaveHighlightNote: vi.fn(),
      onRemoveHighlight: vi.fn(),
    });

    const hl1 = makeHighlight({ id: 'hl-1' });
    const hl2 = makeHighlight({ id: 'hl-2', sectionIndex: 1, sectionTitle: 'Chapter 2' });
    panel.setHighlights([hl1, hl2], null);

    const listEl = panel.list as unknown as StubElement;
    const secondRow = listEl.children[1] as StubElement;
    const secondJumpBtn = secondRow.children[0] as StubElement;
    const secondEditBtn = (secondRow.children[1] as StubElement).children[0] as StubElement;

    expect(panel.focusHighlightById('hl-2')).toBe(true);
    expect(dom.getActiveElement()).toBe(secondJumpBtn);
    expect(panel.focusHighlightById('missing')).toBe(false);

    expect(panel.focusEditButton('hl-2')).toBe(true);
    expect(dom.getActiveElement()).toBe(secondEditBtn);
    expect(panel.focusEditButton('missing')).toBe(false);

    panel.focusSelectCurrent();
    expect(dom.getActiveElement()).toBe(dom.elementsById.get('highlight-select-current'));
  });

  it('disambiguates highlight action/form aria-labels in the same chapter and links aria-controls only while editing', () => {
    const dom = installStubDom();
    const panel = createHighlightsPanel({
      onSelectSentence: vi.fn(),
      onClearSelection: vi.fn(),
      onSaveNewHighlight: vi.fn(),
      onSelectHighlight: vi.fn(),
      onSaveHighlightNote: vi.fn(),
      onRemoveHighlight: vi.fn(),
    });

    const longPrefix = 'Call me Ishmael. Some years ago never mind how long precisely';
    const highlights: StoredHighlight[] = [
      makeHighlight({
        id: 'hl-1',
        sectionTitle: 'Chapter 1: Morning',
        text: '  First   quote\nwith   spaces.  ',
        note: 'Has note',
      }),
      makeHighlight({
        id: 'hl-2',
        sectionTitle: 'Chapter 1: Morning',
        text: `${longPrefix} — first ending`,
        note: '',
      }),
      makeHighlight({
        id: 'hl-3',
        sectionTitle: 'Chapter 1: Morning',
        text: `${longPrefix} — second ending`,
        note: 'Second note',
      }),
      makeHighlight({
        id: 'hl-4',
        sectionTitle: 'Chapter 1: Morning',
        text: '',
        note: '',
      }),
      makeHighlight({
        id: 'hl-5',
        sectionTitle: 'Chapter 1: Morning',
        text: '   ',
        note: '',
      }),
    ];

    panel.setHighlights(highlights, null);

    const listEl = panel.list as unknown as StubElement;
    const getButtons = (index: number) => {
      const row = listEl.children[index] as StubElement;
      const actions = row.children[1] as StubElement;
      return {
        row,
        editBtn: actions.children[0] as StubElement,
        removeBtn: actions.children[1] as StubElement,
      };
    };

    const editLabels = highlights.map((_, i) => getButtons(i).editBtn.attributes['aria-label']);
    const removeLabels = highlights.map((_, i) => getButtons(i).removeBtn.attributes['aria-label']);

    expect(editLabels).toEqual([
      'Edit note for highlight in Chapter 1: Morning: “First quote with spaces.”',
      'Add note for highlight in Chapter 1: Morning: “Call me Ishmael. Some years ago never mind how…” (1)',
      'Edit note for highlight in Chapter 1: Morning: “Call me Ishmael. Some years ago never mind how…” (2)',
      'Add note for highlight in Chapter 1: Morning (1)',
      'Add note for highlight in Chapter 1: Morning (2)',
    ]);
    expect(removeLabels).toEqual([
      'Remove highlight in Chapter 1: Morning: “First quote with spaces.”',
      'Remove highlight in Chapter 1: Morning: “Call me Ishmael. Some years ago never mind how…” (1)',
      'Remove highlight in Chapter 1: Morning: “Call me Ishmael. Some years ago never mind how…” (2)',
      'Remove highlight in Chapter 1: Morning (1)',
      'Remove highlight in Chapter 1: Morning (2)',
    ]);
    expect(new Set(editLabels).size).toBe(editLabels.length);
    expect(new Set(removeLabels).size).toBe(removeLabels.length);

    // Collapsed edit buttons omit aria-controls to avoid dangling ARIA ID references
    for (let i = 0; i < highlights.length; i += 1) {
      const { editBtn } = getButtons(i);
      expect(editBtn.attributes['aria-expanded']).toBe('false');
      expect(editBtn.attributes['aria-controls']).toBeUndefined();
    }

    // Expanding inline editor assigns stable form id and links aria-controls only on the expanded row
    getButtons(2).editBtn.listeners.click?.[0]?.({});
    const expanded = getButtons(2);
    expect(expanded.editBtn.attributes['aria-expanded']).toBe('true');
    expect(expanded.editBtn.attributes['aria-controls']).toBe('highlight-edit-form-hl-3');
    expect(getButtons(1).editBtn.attributes['aria-controls']).toBeUndefined();

    const editForm = expanded.row.children[2] as StubElement;
    expect(editForm.id).toBe('highlight-edit-form-hl-3');
    expect(dom.elementsById.get('highlight-edit-form-hl-3')).toBe(editForm);
    expect(editForm.attributes['aria-label']).toBe(
      'Edit note for highlight in Chapter 1: Morning: “Call me Ishmael. Some years ago never mind how…” (2)',
    );

    // Collapsing inline editor removes aria-controls again
    expect(panel.cancelEditing({ restoreFocus: true })).toBe(true);
    const collapsed = getButtons(2);
    expect(collapsed.editBtn.attributes['aria-expanded']).toBe('false');
    expect(collapsed.editBtn.attributes['aria-controls']).toBeUndefined();
    expect(collapsed.row.children).toHaveLength(2);
  });

  it('renders an Export notes button that stays disabled when empty and moves focus to heading if disabled while focused', () => {
    const dom = installStubDom();
    const onExportNotes = vi.fn();
    const panel = createHighlightsPanel({
      onSelectSentence: vi.fn(),
      onClearSelection: vi.fn(),
      onSaveNewHighlight: vi.fn(),
      onSelectHighlight: vi.fn(),
      onSaveHighlightNote: vi.fn(),
      onRemoveHighlight: vi.fn(),
      onExportNotes,
    });

    panel.setHidden(false);
    expect(panel.exportButton.id).toBe('highlights-export-button');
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
