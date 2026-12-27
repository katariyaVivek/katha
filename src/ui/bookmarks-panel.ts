import type { StoredBookmark } from '../storage';

export interface BookmarksPanelCallbacks {
  readonly onSelectBookmark: (bookmark: StoredBookmark) => void;
  readonly onRemoveBookmark: (bookmark: StoredBookmark) => void;
  readonly onExportNotes?: () => void;
}

export interface BookmarksPanel {
  readonly root: HTMLElement;
  readonly heading: HTMLHeadingElement;
  readonly count: HTMLParagraphElement;
  readonly exportButton: HTMLButtonElement;
  readonly emptyState: HTMLParagraphElement;
  readonly list: HTMLOListElement;
  setHidden(hidden: boolean): void;
  setCanExport?(canExport: boolean): void;
  setBookmarks(bookmarks: readonly StoredBookmark[], activeBookmarkId?: string | null): void;
  setActiveBookmark(bookmarkId: string | null): void;
  focusHeading(): void;
  focusBookmarkAt(index: number): void;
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

function buildBookmarkBaseDescriptor(bookmark: StoredBookmark): string {
  const excerpt = normalizeActionExcerpt(bookmark.snippet);
  return excerpt.length > 0 ? `${bookmark.sectionTitle}: “${excerpt}”` : bookmark.sectionTitle;
}

export function formatBookmarkCount(count: number): string {
  if (count === 0) {
    return '0 bookmarks';
  }
  return count === 1 ? '1 bookmark' : `${count} bookmarks`;
}

/**
 * Renders the docked Bookmarks side panel (`<aside id="bookmarks-panel">`).
 *
 * Every chapter title and passage snippet is rendered strictly via `textContent`
 * and `document.createTextNode()`—never `innerHTML`—to prevent HTML injection
 * from book content.
 */
export interface BookmarksPanelOptions {
  readonly embedded?: boolean;
}

export function createBookmarksPanel(
  callbacks: BookmarksPanelCallbacks,
  options: BookmarksPanelOptions = {},
): BookmarksPanel {
  const embedded = options.embedded === true;
  let activeBookmarkId: string | null = null;
  let renderedRows: Array<{
    readonly id: string;
    readonly item: HTMLLIElement;
    readonly jumpButton: HTMLButtonElement;
  }> = [];

  const root = document.createElement(embedded ? 'div' : 'aside');
  root.id = embedded ? 'bookmarks-tab-content' : 'bookmarks-panel';
  root.className = embedded ? 'bookmarks-tab-content' : 'bookmarks-panel';
  if (!embedded) {
    root.setAttribute('aria-label', 'Bookmarks');
    root.hidden = true;
  }

  const header = document.createElement('div');
  header.className = 'bookmarks-header';

  const heading = document.createElement('h2');
  heading.id = 'bookmarks-heading';
  heading.className = 'bookmarks-heading';
  heading.tabIndex = -1;
  heading.textContent = 'Bookmarks';

  const count = document.createElement('p');
  count.id = 'bookmarks-count';
  count.className = 'bookmarks-count';
  count.textContent = formatBookmarkCount(0);

  const headerActions = document.createElement('div');
  headerActions.className = 'highlight-item-actions';

  const exportButton = document.createElement('button');
  exportButton.id = 'bookmarks-export-button';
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

  const emptyState = document.createElement('p');
  emptyState.id = 'bookmarks-empty';
  emptyState.className = 'bookmarks-empty';
  emptyState.textContent =
    'No bookmarks saved for this book yet. Activate Bookmark or press Alt+B to save your current place.';

  const list = document.createElement('ol');
  list.id = 'bookmarks-list';
  list.className = 'bookmarks-list';
  list.hidden = true;

  if (embedded) {
    root.append(count, emptyState, list);
  } else {
    root.append(header, emptyState, list);
  }

  const syncActiveRows = (): void => {
    for (const row of renderedRows) {
      const isActive = activeBookmarkId !== null && row.id === activeBookmarkId;
      row.item.classList.toggle('is-active', isActive);
      if (isActive) {
        row.jumpButton.setAttribute('aria-current', 'true');
      } else {
        row.jumpButton.removeAttribute('aria-current');
      }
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
    setHidden(hidden: boolean): void {
      root.hidden = hidden;
    },
    setCanExport,
    setBookmarks(bookmarks: readonly StoredBookmark[], nextActiveId?: string | null): void {
      if (nextActiveId !== undefined) {
        activeBookmarkId = nextActiveId;
      }
      count.textContent = formatBookmarkCount(bookmarks.length);
      renderedRows = [];

      if (bookmarks.length === 0) {
        emptyState.hidden = false;
        list.hidden = true;
        list.replaceChildren();
        return;
      }

      emptyState.hidden = true;
      list.hidden = false;

      const baseDescriptors = bookmarks.map(buildBookmarkBaseDescriptor);
      const baseCounts = new Map<string, number>();
      for (const base of baseDescriptors) {
        baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1);
      }
      const seenCounts = new Map<string, number>();

      const items: HTMLLIElement[] = [];
      for (let i = 0; i < bookmarks.length; i += 1) {
        const bookmark = bookmarks[i]!;
        const base = baseDescriptors[i]!;
        let descriptor = base;
        if ((baseCounts.get(base) ?? 0) > 1) {
          const ordinal = (seenCounts.get(base) ?? 0) + 1;
          seenCounts.set(base, ordinal);
          descriptor = `${base} (${ordinal})`;
        }

        const li = document.createElement('li');
        li.className = 'bookmark-item';

        const jumpButton = document.createElement('button');
        jumpButton.type = 'button';
        jumpButton.className = 'bookmark-jump-button';
        jumpButton.dataset.bookmarkId = bookmark.id;

        const chapter = document.createElement('span');
        chapter.className = 'bookmark-chapter';
        chapter.textContent = bookmark.sectionTitle;
        jumpButton.append(chapter);

        if (bookmark.snippet.length > 0) {
          const snippetEl = document.createElement('span');
          snippetEl.className = 'bookmark-snippet';
          snippetEl.append(document.createTextNode(bookmark.snippet));
          jumpButton.append(snippetEl);
        }

        jumpButton.addEventListener('click', () => {
          callbacks.onSelectBookmark(bookmark);
        });

        const removeButton = document.createElement('button');
        removeButton.type = 'button';
        removeButton.className = 'button bookmark-remove-button';
        removeButton.dataset.bookmarkId = bookmark.id;
        removeButton.textContent = 'Remove';
        removeButton.setAttribute('aria-label', `Remove bookmark in ${descriptor}`);
        removeButton.addEventListener('click', () => {
          callbacks.onRemoveBookmark(bookmark);
        });

        li.append(jumpButton, removeButton);
        items.push(li);
        renderedRows.push({ id: bookmark.id, item: li, jumpButton });
      }

      list.replaceChildren(...items);
      syncActiveRows();
    },
    setActiveBookmark(bookmarkId: string | null): void {
      activeBookmarkId = bookmarkId;
      syncActiveRows();
    },
    focusHeading(): void {
      focusPanelHeading();
    },
    focusBookmarkAt(index: number): void {
      if (renderedRows.length === 0) {
        focusPanelHeading();
        return;
      }
      const targetIndex = Math.min(Math.max(0, index), renderedRows.length - 1);
      renderedRows[targetIndex]?.jumpButton.focus();
    },
    clear(): void {
      activeBookmarkId = null;
      renderedRows = [];
      count.textContent = formatBookmarkCount(0);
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
