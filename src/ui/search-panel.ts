import type { SearchMatch, SearchResult } from '../renderer';

const IDLE_SEARCH_STATUS = 'Enter a word or phrase to search';

export interface SearchPanelCallbacks {
  readonly onSubmit: (query: string) => void;
  readonly onClear: () => void;
  readonly onSelectMatch: (match: SearchMatch) => void;
}

export interface SearchPanel {
  readonly root: HTMLElement;
  readonly input: HTMLInputElement;
  readonly status: HTMLElement;
  readonly error: HTMLElement;
  readonly resultsList: HTMLOListElement;
  setHidden(hidden: boolean): void;
  focusInput(): void;
  setSearching(query: string): void;
  setResults(result: SearchResult): void;
  setError(message: string): void;
  setActiveMatch(cfi: string | null): void;
  clear(): void;
  setPoliteAnnouncementsSuppressed?(suppressed: boolean): void;
  containsTarget(target: EventTarget | null): boolean;
}

export function formatSearchStatus(result: SearchResult): string {
  const query = result.query.trim();
  if (query.length === 0) {
    return IDLE_SEARCH_STATUS;
  }
  const count = result.matches.length;
  if (count === 0) {
    return `No results for "${query}"`;
  }
  if (count === 1) {
    return `1 result for "${query}"`;
  }
  if (result.truncated) {
    return `Showing first ${count} results for "${query}"`;
  }
  return `${count} results for "${query}"`;
}

/**
 * Renders the docked Search side panel (`<aside id="search-panel">`).
 *
 * Every snippet is constructed strictly via `document.createTextNode()` and
 * `<mark>` elements—never `innerHTML`—to prevent HTML injection from book text.
 */
export function createSearchPanel(callbacks: SearchPanelCallbacks): SearchPanel {
  let activeCfi: string | null = null;
  let renderedButtons: HTMLButtonElement[] = [];

  const root = document.createElement('aside');
  root.id = 'search-panel';
  root.className = 'search-panel';
  root.setAttribute('aria-label', 'Search in book');
  root.hidden = true;

  const heading = document.createElement('h2');
  heading.className = 'search-heading';
  heading.textContent = 'Search in book';

  const form = document.createElement('form');
  form.id = 'search-form';
  form.className = 'search-form';
  form.setAttribute('role', 'search');

  const inputLabel = document.createElement('label');
  inputLabel.htmlFor = 'search-input';
  inputLabel.className = 'visually-hidden';
  inputLabel.textContent = 'Search in book';

  const input = document.createElement('input');
  input.id = 'search-input';
  input.type = 'text';
  input.className = 'search-input';
  input.placeholder = 'Search passages...';
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('spellcheck', 'false');

  const actions = document.createElement('div');
  actions.className = 'search-actions';

  const submitButton = document.createElement('button');
  submitButton.id = 'search-submit';
  submitButton.type = 'submit';
  submitButton.className = 'button primary-button search-submit-button';
  submitButton.textContent = 'Search';

  const clearButton = document.createElement('button');
  clearButton.id = 'search-clear';
  clearButton.type = 'button';
  clearButton.className = 'button search-clear-button';
  clearButton.textContent = 'Clear';

  actions.append(submitButton, clearButton);
  form.append(inputLabel, input, actions);

  const status = document.createElement('p');
  status.id = 'search-status';
  status.className = 'search-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.setAttribute('aria-atomic', 'true');
  status.textContent = IDLE_SEARCH_STATUS;

  const error = document.createElement('p');
  error.id = 'search-error';
  error.className = 'search-error';
  error.setAttribute('role', 'alert');
  error.setAttribute('aria-atomic', 'true');
  error.hidden = true;

  const resultsList = document.createElement('ol');
  resultsList.id = 'search-results';
  resultsList.className = 'search-results';

  root.append(heading, form, status, error, resultsList);

  const syncActiveButtons = (): void => {
    for (const button of renderedButtons) {
      if (activeCfi !== null && button.dataset.searchCfi === activeCfi) {
        button.setAttribute('aria-current', 'true');
      } else {
        button.removeAttribute('aria-current');
      }
    }
  };

  const resetResults = (): void => {
    activeCfi = null;
    renderedButtons = [];
    resultsList.replaceChildren();
  };

  const clearError = (): void => {
    error.textContent = '';
    error.hidden = true;
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    callbacks.onSubmit(input.value);
  });

  clearButton.addEventListener('click', () => {
    input.value = '';
    resetResults();
    clearError();
    status.hidden = false;
    status.textContent = IDLE_SEARCH_STATUS;
    callbacks.onClear();
    input.focus();
  });

  return {
    root,
    input,
    status,
    error,
    resultsList,
    setHidden(hidden: boolean): void {
      root.hidden = hidden;
    },
    focusInput(): void {
      input.focus();
      if (typeof input.select === 'function' && input.value.length > 0) {
        input.select();
      }
    },
    setSearching(query: string): void {
      const trimmed = query.trim();
      resetResults();
      clearError();
      status.hidden = false;
      status.textContent = trimmed.length > 0 ? `Searching for "${trimmed}"...` : IDLE_SEARCH_STATUS;
    },
    setResults(result: SearchResult): void {
      resetResults();
      clearError();
      status.hidden = false;
      status.textContent = formatSearchStatus(result);

      const items: HTMLLIElement[] = [];
      for (const match of result.matches) {
        const li = document.createElement('li');
        li.className = 'search-result-item';

        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'search-result-button';
        button.dataset.searchCfi = match.cfi;

        const chapter = document.createElement('span');
        chapter.className = 'search-result-chapter';
        chapter.textContent = match.sectionTitle;

        const snippetEl = document.createElement('span');
        snippetEl.className = 'search-result-snippet';

        if (match.snippet.before.length > 0) {
          snippetEl.append(document.createTextNode(match.snippet.before));
        }

        const mark = document.createElement('mark');
        mark.className = 'search-highlight';
        mark.textContent = match.snippet.match;
        snippetEl.append(mark);

        if (match.snippet.after.length > 0) {
          snippetEl.append(document.createTextNode(match.snippet.after));
        }

        button.append(chapter, snippetEl);
        button.addEventListener('click', () => {
          callbacks.onSelectMatch(match);
        });

        renderedButtons.push(button);
        li.append(button);
        items.push(li);
      }

      resultsList.replaceChildren(...items);
    },
    setError(message: string): void {
      resetResults();
      status.textContent = '';
      status.hidden = true;
      error.textContent = message;
      error.hidden = false;
    },
    setActiveMatch(cfi: string | null): void {
      activeCfi = cfi;
      syncActiveButtons();
    },
    clear(): void {
      input.value = '';
      resetResults();
      clearError();
      status.hidden = false;
      status.textContent = IDLE_SEARCH_STATUS;
    },
    setPoliteAnnouncementsSuppressed(suppressed: boolean): void {
      status.setAttribute('aria-live', suppressed ? 'off' : 'polite');
    },
    containsTarget(target: EventTarget | null): boolean {
      return typeof Node !== 'undefined' && target instanceof Node && root.contains(target);
    },
  };
}
