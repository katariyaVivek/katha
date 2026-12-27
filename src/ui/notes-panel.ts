import type { BookmarksPanel } from './bookmarks-panel';
import type { HighlightsPanel } from './highlights-panel';

export type NotesPanelTab = 'bookmarks' | 'highlights';

export interface NotesPanelCallbacks {
  readonly onTabChange?: (tab: NotesPanelTab) => void;
  readonly onExportNotes?: () => void;
}

export interface NotesPanel {
  readonly root: HTMLElement;
  readonly heading: HTMLHeadingElement;
  readonly exportButton: HTMLButtonElement;
  readonly bookmarksTab: HTMLButtonElement;
  readonly highlightsTab: HTMLButtonElement;
  readonly bookmarksTabPanel: HTMLDivElement;
  readonly highlightsTabPanel: HTMLDivElement;
  getActiveTab(): NotesPanelTab;
  setActiveTab(tab: NotesPanelTab, options?: { readonly focusTab?: boolean }): void;
  setHidden(hidden: boolean): void;
  setCanExport(canExport: boolean): void;
  focusHeading(): void;
  clear(): void;
  containsTarget(target: EventTarget | null): boolean;
}

/**
 * Renders the unified Notes side panel (`<aside id="notes-panel">`)
 * merging Bookmarks and Highlights into two WAI-ARIA tabs.
 */
export function createNotesPanel(
  bookmarksPanel: BookmarksPanel,
  highlightsPanel: HighlightsPanel,
  callbacks: NotesPanelCallbacks = {},
): NotesPanel {
  let activeTab: NotesPanelTab = 'bookmarks';

  const root = document.createElement('aside');
  root.id = 'notes-panel';
  root.className = 'notes-panel';
  root.setAttribute('aria-label', 'Notes');
  root.hidden = true;

  const header = document.createElement('div');
  header.className = 'notes-header';

  const heading = document.createElement('h2');
  heading.id = 'notes-heading';
  heading.className = 'notes-heading';
  heading.tabIndex = -1;
  heading.textContent = 'Notes';

  const exportButton = document.createElement('button');
  exportButton.id = 'notes-export-button';
  exportButton.type = 'button';
  exportButton.className = 'button notes-export-button';
  exportButton.textContent = 'Export notes';
  exportButton.disabled = true;
  exportButton.addEventListener('click', () => {
    if (exportButton.disabled) {
      return;
    }
    callbacks.onExportNotes?.();
  });

  header.append(heading, exportButton);

  const tablist = document.createElement('div');
  tablist.className = 'notes-tabs';
  tablist.setAttribute('role', 'tablist');
  tablist.setAttribute('aria-label', 'Notes sections');

  const bookmarksTab = document.createElement('button');
  bookmarksTab.id = 'notes-tab-bookmarks';
  bookmarksTab.type = 'button';
  bookmarksTab.className = 'notes-tab';
  bookmarksTab.setAttribute('role', 'tab');
  bookmarksTab.setAttribute('aria-selected', 'true');
  bookmarksTab.setAttribute('aria-controls', 'notes-tabpanel-bookmarks');
  bookmarksTab.tabIndex = 0;
  bookmarksTab.textContent = 'Bookmarks';

  const highlightsTab = document.createElement('button');
  highlightsTab.id = 'notes-tab-highlights';
  highlightsTab.type = 'button';
  highlightsTab.className = 'notes-tab';
  highlightsTab.setAttribute('role', 'tab');
  highlightsTab.setAttribute('aria-selected', 'false');
  highlightsTab.setAttribute('aria-controls', 'notes-tabpanel-highlights');
  highlightsTab.tabIndex = -1;
  highlightsTab.textContent = 'Highlights';

  tablist.append(bookmarksTab, highlightsTab);

  const bookmarksTabPanel = document.createElement('div');
  bookmarksTabPanel.id = 'notes-tabpanel-bookmarks';
  bookmarksTabPanel.className = 'notes-tabpanel';
  bookmarksTabPanel.setAttribute('role', 'tabpanel');
  bookmarksTabPanel.setAttribute('aria-labelledby', bookmarksTab.id);
  bookmarksTabPanel.append(bookmarksPanel.root);

  const highlightsTabPanel = document.createElement('div');
  highlightsTabPanel.id = 'notes-tabpanel-highlights';
  highlightsTabPanel.className = 'notes-tabpanel';
  highlightsTabPanel.setAttribute('role', 'tabpanel');
  highlightsTabPanel.setAttribute('aria-labelledby', highlightsTab.id);
  highlightsTabPanel.hidden = true;
  highlightsTabPanel.append(highlightsPanel.root);

  root.append(header, tablist, bookmarksTabPanel, highlightsTabPanel);

  const setActiveTab = (nextTab: NotesPanelTab, options?: { readonly focusTab?: boolean }): void => {
    const changed = activeTab !== nextTab;
    activeTab = nextTab;

    const isBookmarks = nextTab === 'bookmarks';
    bookmarksTab.setAttribute('aria-selected', isBookmarks ? 'true' : 'false');
    bookmarksTab.tabIndex = isBookmarks ? 0 : -1;
    bookmarksTabPanel.hidden = !isBookmarks;

    highlightsTab.setAttribute('aria-selected', !isBookmarks ? 'true' : 'false');
    highlightsTab.tabIndex = !isBookmarks ? 0 : -1;
    highlightsTabPanel.hidden = isBookmarks;

    if (isBookmarks && highlightsPanel.isEditingNote()) {
      highlightsPanel.cancelEditing({ restoreFocus: false });
    }

    if (options?.focusTab) {
      (isBookmarks ? bookmarksTab : highlightsTab).focus();
    }

    if (changed) {
      callbacks.onTabChange?.(nextTab);
    }
  };

  bookmarksTab.addEventListener('click', () => {
    setActiveTab('bookmarks');
  });
  highlightsTab.addEventListener('click', () => {
    setActiveTab('highlights');
  });

  const tabs: ReadonlyArray<{ readonly tab: NotesPanelTab; readonly button: HTMLButtonElement }> = [
    { tab: 'bookmarks', button: bookmarksTab },
    { tab: 'highlights', button: highlightsTab },
  ];

  tablist.addEventListener('keydown', (event) => {
    const currentIndex = tabs.findIndex((entry) => entry.tab === activeTab);
    let nextIndex = -1;
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % tabs.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = tabs.length - 1;
    }
    if (nextIndex >= 0) {
      event.preventDefault();
      const target = tabs[nextIndex];
      if (target) {
        setActiveTab(target.tab, { focusTab: true });
      }
    }
  });

  const setCanExport = (canExport: boolean): void => {
    if (!canExport) {
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      if (activeEl === exportButton && !root.hidden) {
        heading.focus();
      }
    }
    exportButton.disabled = !canExport;
    bookmarksPanel.setCanExport?.(canExport);
    highlightsPanel.setCanExport?.(canExport);
  };

  return {
    root,
    heading,
    exportButton,
    bookmarksTab,
    highlightsTab,
    bookmarksTabPanel,
    highlightsTabPanel,
    getActiveTab: () => activeTab,
    setActiveTab,
    setHidden(hidden: boolean): void {
      root.hidden = hidden;
      if (hidden && highlightsPanel.isEditingNote()) {
        highlightsPanel.cancelEditing({ restoreFocus: false });
      }
    },
    setCanExport,
    focusHeading(): void {
      heading.focus();
    },
    clear(): void {
      bookmarksPanel.clear();
      highlightsPanel.clear();
      setCanExport(false);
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
