import type { HighlightSelection, HighlightSentenceStep } from '../renderer';
import { HIGHLIGHT_LIMITS, type StoredHighlight } from '../storage';

export interface HighlightsPanelCallbacks {
  readonly onSelectSentence: (step: HighlightSentenceStep, extend: boolean) => void;
  readonly onClearSelection: () => void;
  readonly onSaveNewHighlight: (note: string) => void;
  readonly onSelectHighlight: (highlight: StoredHighlight) => void;
  readonly onSaveHighlightNote: (highlight: StoredHighlight, note: string) => void;
  readonly onRemoveHighlight: (highlight: StoredHighlight) => void;
  readonly onExportNotes?: () => void;
}

export interface HighlightsPanel {
  readonly root: HTMLElement;
  readonly heading: HTMLHeadingElement;
  readonly count: HTMLParagraphElement;
  readonly exportButton: HTMLButtonElement;
  readonly emptyState: HTMLParagraphElement;
  readonly list: HTMLOListElement;
  readonly noteInput: HTMLTextAreaElement;
  setHidden(hidden: boolean): void;
  setCanExport?(canExport: boolean): void;
  setSelection(selection: HighlightSelection | null, options?: { readonly focusNote?: boolean }): void;
  setHighlights(highlights: readonly StoredHighlight[], activeHighlightId?: string | null): void;
  setActiveHighlight(highlightId: string | null): void;
  isEditingNote(): boolean;
  cancelEditing(options?: { readonly restoreFocus?: boolean }): boolean;
  focusHeading(): void;
  focusNoteInput(): void;
  focusSelectCurrent(): void;
  focusHighlightAt(index: number): void;
  focusHighlightById(highlightId: string): boolean;
  focusEditButton(highlightId: string): boolean;
  clear(): void;
  containsTarget(target: EventTarget | null): boolean;
}

const MAX_ACTION_EXCERPT_LENGTH = 48;

function normalizeActionExcerpt(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_ACTION_EXCERPT_LENGTH) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_ACTION_EXCERPT_LENGTH - 1).trimEnd()}…`;
}

function buildHighlightBaseDescriptor(highlight: StoredHighlight): string {
  const excerpt = normalizeActionExcerpt(highlight.text);
  return excerpt.length > 0 ? `${highlight.sectionTitle}: “${excerpt}”` : highlight.sectionTitle;
}

export function formatHighlightCount(count: number): string {
  if (count === 0) {
    return '0 highlights';
  }
  return count === 1 ? '1 highlight' : `${count} highlights`;
}

const DEFAULT_SELECTION_HINT =
  'Select text in the chapter, or choose Select sentence to pick a passage with the keyboard.';

/**
 * Renders the docked Highlights side panel (`<aside id="highlights-panel">`).
 *
 * Every chapter title, passage quote, and reader note is rendered strictly via
 * `textContent` and `document.createTextNode()`—never `innerHTML`—to prevent
 * HTML injection from book content or user notes.
 */
export interface HighlightsPanelOptions {
  readonly embedded?: boolean;
}

export function createHighlightsPanel(
  callbacks: HighlightsPanelCallbacks,
  options: HighlightsPanelOptions = {},
): HighlightsPanel {
  const embedded = options.embedded === true;
  let activeHighlightId: string | null = null;
  let editingHighlightId: string | null = null;
  let currentHighlights: StoredHighlight[] = [];
  let currentSelection: HighlightSelection | null = null;
  let renderedRows: Array<{
    readonly id: string;
    readonly item: HTMLLIElement;
    readonly jumpButton: HTMLButtonElement;
    readonly editButton: HTMLButtonElement;
  }> = [];

  const root = document.createElement(embedded ? 'div' : 'aside');
  root.id = embedded ? 'highlights-tab-content' : 'highlights-panel';
  root.className = embedded ? 'highlights-tab-content' : 'highlights-panel';
  if (!embedded) {
    root.setAttribute('aria-label', 'Highlights');
    root.hidden = true;
  }

  const header = document.createElement('div');
  header.className = 'highlights-header';

  const heading = document.createElement('h2');
  heading.id = 'highlights-heading';
  heading.className = 'highlights-heading';
  heading.tabIndex = -1;
  heading.textContent = 'Highlights';

  const count = document.createElement('p');
  count.id = 'highlights-count';
  count.className = 'highlights-count';
  count.textContent = formatHighlightCount(0);

  const headerActions = document.createElement('div');
  headerActions.className = 'highlight-item-actions';

  const exportButton = document.createElement('button');
  exportButton.id = 'highlights-export-button';
  exportButton.type = 'button';
  exportButton.className = 'button';
  exportButton.textContent = 'Export notes';
  exportButton.disabled = true;
  exportButton.addEventListener('click', () => {
    if (exportButton.disabled) {
      return;
    }
    callbacks.onExportNotes?.();
  });

  headerActions.append(exportButton);
  header.append(heading, count, headerActions);

  const body = document.createElement('div');
  body.className = 'highlights-body';

  // Composer for pointer or keyboard-only sentence-range highlights + optional note
  const composer = document.createElement('form');
  composer.id = 'highlight-composer';
  composer.className = 'highlight-composer';
  composer.setAttribute('aria-label', 'Add highlight');

  const sentenceControls = document.createElement('div');
  sentenceControls.className = 'highlight-sentence-controls';
  sentenceControls.setAttribute('role', 'group');
  sentenceControls.setAttribute('aria-label', 'Select passage by sentence');

  const selectCurrentBtn = document.createElement('button');
  selectCurrentBtn.id = 'highlight-select-current';
  selectCurrentBtn.type = 'button';
  selectCurrentBtn.className = 'button highlight-sentence-button';
  selectCurrentBtn.textContent = 'Select sentence';

  const selectPrevBtn = document.createElement('button');
  selectPrevBtn.id = 'highlight-select-prev';
  selectPrevBtn.type = 'button';
  selectPrevBtn.className = 'button highlight-sentence-button';
  selectPrevBtn.textContent = 'Previous sentence';

  const selectNextBtn = document.createElement('button');
  selectNextBtn.id = 'highlight-select-next';
  selectNextBtn.type = 'button';
  selectNextBtn.className = 'button highlight-sentence-button';
  selectNextBtn.textContent = 'Next sentence';

  const expandBtn = document.createElement('button');
  expandBtn.id = 'highlight-select-expand';
  expandBtn.type = 'button';
  expandBtn.className = 'button highlight-sentence-button';
  expandBtn.textContent = 'Expand selection';

  sentenceControls.append(selectCurrentBtn, selectPrevBtn, selectNextBtn, expandBtn);

  const selectionPreview = document.createElement('p');
  selectionPreview.id = 'highlight-selection-preview';
  selectionPreview.className = 'highlight-selection-preview';
  selectionPreview.textContent = DEFAULT_SELECTION_HINT;

  const noteField = document.createElement('div');
  noteField.className = 'highlight-note-field';

  const noteLabel = document.createElement('label');
  noteLabel.htmlFor = 'highlight-note-input';
  noteLabel.className = 'highlight-note-label';
  noteLabel.textContent = 'Note (optional)';

  const noteInput = document.createElement('textarea');
  noteInput.id = 'highlight-note-input';
  noteInput.className = 'highlight-note-input';
  noteInput.rows = 2;
  noteInput.maxLength = HIGHLIGHT_LIMITS.maxNoteLength;
  noteInput.placeholder = 'Add an optional note about this passage…';

  noteField.append(noteLabel, noteInput);

  const composerActions = document.createElement('div');
  composerActions.className = 'highlight-composer-actions';

  const saveButton = document.createElement('button');
  saveButton.id = 'highlight-save-button';
  saveButton.type = 'submit';
  saveButton.className = 'button highlight-save-button';
  saveButton.textContent = 'Save highlight';
  saveButton.disabled = true;

  const clearSelectionButton = document.createElement('button');
  clearSelectionButton.id = 'highlight-clear-selection';
  clearSelectionButton.type = 'button';
  clearSelectionButton.className = 'button highlight-clear-button';
  clearSelectionButton.textContent = 'Clear selection';
  clearSelectionButton.hidden = true;

  composerActions.append(saveButton, clearSelectionButton);
  composer.append(sentenceControls, selectionPreview, noteField, composerActions);

  const emptyState = document.createElement('p');
  emptyState.id = 'highlights-empty';
  emptyState.className = 'highlights-empty';
  emptyState.textContent =
    'No highlights saved for this book yet. Select text in the chapter or press Alt+H to highlight the current sentence.';

  const list = document.createElement('ol');
  list.id = 'highlights-list';
  list.className = 'highlights-list';
  list.hidden = true;

  body.append(composer, emptyState, list);
  if (embedded) {
    root.append(count, body);
  } else {
    root.append(header, body);
  }

  body.addEventListener('focusin', (event) => {
    const target = event.target;
    if (
      !target ||
      typeof target !== 'object' ||
      typeof (target as HTMLElement).getBoundingClientRect !== 'function' ||
      typeof body.getBoundingClientRect !== 'function'
    ) {
      return;
    }
    if (body.scrollHeight <= body.clientHeight) {
      return;
    }
    const bodyRect = body.getBoundingClientRect();
    const targetRect = (target as HTMLElement).getBoundingClientRect();
    const pad = 6;
    if (targetRect.bottom + pad > bodyRect.bottom) {
      body.scrollTop += targetRect.bottom + pad - bodyRect.bottom;
    } else if (targetRect.top - pad < bodyRect.top) {
      body.scrollTop -= bodyRect.top - (targetRect.top - pad);
    }
  });

  selectCurrentBtn.addEventListener('click', () => {
    callbacks.onSelectSentence('current', false);
  });
  selectPrevBtn.addEventListener('click', () => {
    callbacks.onSelectSentence('previous', false);
  });
  selectNextBtn.addEventListener('click', () => {
    callbacks.onSelectSentence('next', false);
  });
  expandBtn.addEventListener('click', () => {
    callbacks.onSelectSentence('next', true);
  });
  clearSelectionButton.addEventListener('click', () => {
    callbacks.onClearSelection();
  });
  composer.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!currentSelection) {
      return;
    }
    callbacks.onSaveNewHighlight(noteInput.value);
  });

  const syncSelectionUi = (): void => {
    if (!currentSelection) {
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      const focusOnSelectionAction = activeEl === saveButton || activeEl === clearSelectionButton;
      if (focusOnSelectionAction && !root.hidden) {
        selectCurrentBtn.focus();
      }
      selectionPreview.classList.remove('has-selection');
      selectionPreview.textContent = DEFAULT_SELECTION_HINT;
      saveButton.disabled = true;
      clearSelectionButton.hidden = true;
      return;
    }
    selectionPreview.classList.add('has-selection');
    const previewText =
      currentSelection.text.length > 180
        ? `${currentSelection.text.slice(0, 177).trimEnd()}…`
        : currentSelection.text;
    selectionPreview.textContent = `“${previewText}”`;
    saveButton.disabled = false;
    clearSelectionButton.hidden = false;
  };

  const syncActiveRows = (): void => {
    for (const row of renderedRows) {
      const isActive = activeHighlightId !== null && row.id === activeHighlightId;
      row.item.classList.toggle('is-active', isActive);
      if (isActive) {
        row.jumpButton.setAttribute('aria-current', 'true');
      } else {
        row.jumpButton.removeAttribute('aria-current');
      }
    }
  };

  const renderHighlightsList = (focusEditorForId?: string | null): void => {
    count.textContent = formatHighlightCount(currentHighlights.length);
    renderedRows = [];

    if (currentHighlights.length === 0) {
      editingHighlightId = null;
      emptyState.hidden = false;
      list.hidden = true;
      list.replaceChildren();
      return;
    }

    emptyState.hidden = true;
    list.hidden = false;

    const baseDescriptors = currentHighlights.map(buildHighlightBaseDescriptor);
    const baseCounts = new Map<string, number>();
    for (const base of baseDescriptors) {
      baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1);
    }
    const seenCounts = new Map<string, number>();

    const items: HTMLLIElement[] = [];
    let editorToFocus: HTMLTextAreaElement | null = null;

    for (let i = 0; i < currentHighlights.length; i += 1) {
      const highlight = currentHighlights[i]!;
      const base = baseDescriptors[i]!;
      let descriptor = base;
      if ((baseCounts.get(base) ?? 0) > 1) {
        const ordinal = (seenCounts.get(base) ?? 0) + 1;
        seenCounts.set(base, ordinal);
        descriptor = `${base} (${ordinal})`;
      }

      const isEditing = editingHighlightId === highlight.id;
      const editFormId = `highlight-edit-form-${highlight.id}`;
      const li = document.createElement('li');
      li.className = 'highlight-item';
      li.dataset.highlightId = highlight.id;
      if (highlight.note.length > 0) {
        li.classList.add('has-note');
      }

      const jumpButton = document.createElement('button');
      jumpButton.type = 'button';
      jumpButton.className = 'highlight-jump-button';
      jumpButton.dataset.highlightId = highlight.id;

      const chapter = document.createElement('span');
      chapter.className = 'highlight-chapter';
      chapter.textContent = highlight.sectionTitle;
      jumpButton.append(chapter);

      const quoteEl = document.createElement('span');
      quoteEl.className = 'highlight-quote';
      quoteEl.append(document.createTextNode(highlight.text));
      jumpButton.append(quoteEl);

      if (highlight.note.length > 0) {
        const noteEl = document.createElement('span');
        noteEl.className = 'highlight-note';
        const notePrefix = document.createElement('strong');
        notePrefix.className = 'highlight-note-prefix';
        notePrefix.textContent = 'Note: ';
        noteEl.append(notePrefix, document.createTextNode(highlight.note));
        jumpButton.append(noteEl);
      }

      jumpButton.addEventListener('click', () => {
        callbacks.onSelectHighlight(highlight);
      });

      const actions = document.createElement('div');
      actions.className = 'highlight-item-actions';

      const editButton = document.createElement('button');
      editButton.type = 'button';
      editButton.className = 'button highlight-edit-button';
      editButton.dataset.highlightId = highlight.id;
      editButton.textContent = highlight.note.length > 0 ? 'Edit note' : 'Add note';
      editButton.setAttribute(
        'aria-label',
        `${highlight.note.length > 0 ? 'Edit' : 'Add'} note for highlight in ${descriptor}`,
      );
      editButton.setAttribute('aria-expanded', isEditing ? 'true' : 'false');
      if (isEditing) {
        editButton.setAttribute('aria-controls', editFormId);
      }
      editButton.addEventListener('click', () => {
        if (editingHighlightId === highlight.id) {
          editingHighlightId = null;
          renderHighlightsList();
          const row = renderedRows.find((r) => r.id === highlight.id);
          row?.editButton.focus();
        } else {
          editingHighlightId = highlight.id;
          renderHighlightsList(highlight.id);
        }
      });

      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.className = 'button highlight-remove-button';
      removeButton.dataset.highlightId = highlight.id;
      removeButton.textContent = 'Remove';
      removeButton.setAttribute('aria-label', `Remove highlight in ${descriptor}`);
      removeButton.addEventListener('click', () => {
        if (editingHighlightId === highlight.id) {
          editingHighlightId = null;
        }
        callbacks.onRemoveHighlight(highlight);
      });

      actions.append(editButton, removeButton);
      li.append(jumpButton, actions);

      if (isEditing) {
        const editForm = document.createElement('form');
        editForm.id = editFormId;
        editForm.className = 'highlight-edit-form';
        editForm.setAttribute('aria-label', `Edit note for highlight in ${descriptor}`);

        const editId = `highlight-edit-note-${highlight.id}`;
        const editLabel = document.createElement('label');
        editLabel.htmlFor = editId;
        editLabel.className = 'highlight-edit-label';
        editLabel.textContent = 'Highlight note';

        const editTextarea = document.createElement('textarea');
        editTextarea.id = editId;
        editTextarea.className = 'highlight-edit-textarea';
        editTextarea.rows = 3;
        editTextarea.maxLength = HIGHLIGHT_LIMITS.maxNoteLength;
        editTextarea.value = highlight.note;

        const editActions = document.createElement('div');
        editActions.className = 'highlight-edit-actions';

        const saveNoteBtn = document.createElement('button');
        saveNoteBtn.type = 'submit';
        saveNoteBtn.className = 'button highlight-edit-save';
        saveNoteBtn.textContent = 'Save note';

        const cancelNoteBtn = document.createElement('button');
        cancelNoteBtn.type = 'button';
        cancelNoteBtn.className = 'button highlight-edit-cancel';
        cancelNoteBtn.textContent = 'Cancel';

        const cancelThisEdit = (): void => {
          editingHighlightId = null;
          renderHighlightsList();
          const row = renderedRows.find((r) => r.id === highlight.id);
          row?.editButton.focus();
        };

        cancelNoteBtn.addEventListener('click', cancelThisEdit);
        editForm.addEventListener('keydown', (event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            cancelThisEdit();
          }
        });
        editForm.addEventListener('submit', (event) => {
          event.preventDefault();
          editingHighlightId = null;
          callbacks.onSaveHighlightNote(highlight, editTextarea.value);
        });

        editActions.append(saveNoteBtn, cancelNoteBtn);
        editForm.append(editLabel, editTextarea, editActions);
        li.append(editForm);

        if (focusEditorForId === highlight.id) {
          editorToFocus = editTextarea;
        }
      }

      items.push(li);
      renderedRows.push({ id: highlight.id, item: li, jumpButton, editButton });
    }

    list.replaceChildren(...items);
    syncActiveRows();
    if (editorToFocus) {
      editorToFocus.focus();
    }
  };

  const focusPanelHeading = (): void => {
    if (embedded && typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const notesHeading = document.getElementById('notes-heading');
      if (notesHeading && typeof (notesHeading as HTMLElement).focus === 'function') {
        (notesHeading as HTMLElement).focus();
        return;
      }
    }
    heading.focus();
  };

  const setCanExport = (canExport: boolean): void => {
    if (!canExport) {
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      if (activeEl === exportButton && !root.hidden) {
        focusPanelHeading();
      }
    }
    exportButton.disabled = !canExport;
  };

  return {
    root,
    heading,
    count,
    exportButton,
    emptyState,
    list,
    noteInput,
    setHidden(hidden: boolean): void {
      root.hidden = hidden;
      if (hidden && editingHighlightId !== null) {
        editingHighlightId = null;
        renderHighlightsList();
      }
    },
    setCanExport,
    setSelection(selection: HighlightSelection | null, options?: { readonly focusNote?: boolean }): void {
      currentSelection = selection;
      if (!selection) {
        noteInput.value = '';
      }
      syncSelectionUi();
      if (selection && options?.focusNote) {
        noteInput.focus();
      }
    },
    setHighlights(highlights: readonly StoredHighlight[], nextActiveId?: string | null): void {
      if (nextActiveId !== undefined) {
        activeHighlightId = nextActiveId;
      }
      currentHighlights = [...highlights];
      if (editingHighlightId !== null && !currentHighlights.some((h) => h.id === editingHighlightId)) {
        editingHighlightId = null;
      }
      renderHighlightsList();
    },
    setActiveHighlight(highlightId: string | null): void {
      activeHighlightId = highlightId;
      syncActiveRows();
    },
    isEditingNote(): boolean {
      return editingHighlightId !== null;
    },
    cancelEditing(options?: { readonly restoreFocus?: boolean }): boolean {
      if (editingHighlightId === null) {
        return false;
      }
      const prevId = editingHighlightId;
      editingHighlightId = null;
      renderHighlightsList();
      if (options?.restoreFocus) {
        const row = renderedRows.find((r) => r.id === prevId);
        row?.editButton.focus();
      }
      return true;
    },
    focusHeading(): void {
      focusPanelHeading();
    },
    focusNoteInput(): void {
      noteInput.focus();
    },
    focusSelectCurrent(): void {
      selectCurrentBtn.focus();
    },
    focusHighlightAt(index: number): void {
      if (renderedRows.length === 0) {
        focusPanelHeading();
        return;
      }
      const targetIndex = Math.min(Math.max(0, index), renderedRows.length - 1);
      renderedRows[targetIndex]?.jumpButton.focus();
    },
    focusHighlightById(highlightId: string): boolean {
      const row = renderedRows.find((r) => r.id === highlightId);
      if (!row) {
        return false;
      }
      row.jumpButton.focus();
      return true;
    },
    focusEditButton(highlightId: string): boolean {
      const row = renderedRows.find((r) => r.id === highlightId);
      if (!row) {
        return false;
      }
      row.editButton.focus();
      return true;
    },
    clear(): void {
      activeHighlightId = null;
      editingHighlightId = null;
      currentHighlights = [];
      currentSelection = null;
      renderedRows = [];
      noteInput.value = '';
      syncSelectionUi();
      count.textContent = formatHighlightCount(0);
      setCanExport(false);
      emptyState.hidden = false;
      list.hidden = true;
      list.replaceChildren();
    },
    containsTarget(target: EventTarget | null): boolean {
      if (target === null || typeof target !== 'object') {
        return false;
      }
      if (typeof Node !== 'undefined') {
        return target instanceof Node && root.contains(target);
      }
      return root.contains(target as Node);
    },
  };
}
