import {
  TOC_LIMITS,
  type BookHeading,
  type BookPosition,
  type PageListItem,
  type SectionInfo,
  type TocItem,
} from '../renderer/contract';

export type TocPanelTab = 'contents' | 'headings' | 'pages';

export interface TocPanelCallbacks {
  readonly onSelectHeading?: (heading: BookHeading) => void;
  readonly onPreviousHeading?: () => void;
  readonly onNextHeading?: () => void;
  readonly onSelectPage?: (item: PageListItem) => void;
  readonly onJumpToPageQuery?: (query: string) => void;
}

/**
 * Formats a print page label for display and accessible button naming.
 */
export function formatPageListLabel(label: string): string {
  const trimmed = label.trim();
  if (trimmed.length === 0) {
    return 'Page';
  }
  return /^page\b/i.test(trimmed) ? trimmed : `Page ${trimmed}`;
}

/**
 * Finds a matching print page entry in `pageList` by exact or case-insensitive label
 * (ignoring an optional leading `"page "` prefix in the query).
 */
export function findPageListItem(
  pageList: readonly PageListItem[],
  rawQuery: string,
): PageListItem | null {
  const trimmed = rawQuery.trim();
  if (trimmed.length === 0 || pageList.length === 0) {
    return null;
  }
  const normalizedQuery = trimmed.toLowerCase();
  const strippedQuery = normalizedQuery.replace(/^page\s+/i, '').trim();

  for (const item of pageList) {
    const labelLower = item.label.trim().toLowerCase();
    if (labelLower === normalizedQuery || labelLower === strippedQuery) {
      return item;
    }
  }
  for (const item of pageList) {
    const labelStripped = item.label.trim().toLowerCase().replace(/^page\s+/i, '').trim();
    if (strippedQuery.length > 0 && labelStripped === strippedQuery) {
      return item;
    }
  }
  return null;
}

/**
 * Strips any `#fragment` suffix and safely URI-decodes the base path for section matching.
 */
export function stripHrefFragment(href: string): string {
  const base = href.split('#')[0] ?? href;
  try {
    return decodeURI(base);
  } catch {
    return base;
  }
}

function collectTocHrefs(
  items: readonly TocItem[],
  out: string[] = [],
  depth = 1,
  state: { count: number } = { count: 0 },
): string[] {
  if (depth > TOC_LIMITS.maxDepth) {
    return out;
  }
  for (const item of items) {
    if (state.count >= TOC_LIMITS.maxNodes) {
      break;
    }
    state.count += 1;
    if (item.href !== null) {
      out.push(item.href);
    }
    if (item.subitems.length > 0 && depth < TOC_LIMITS.maxDepth && state.count < TOC_LIMITS.maxNodes) {
      collectTocHrefs(item.subitems, out, depth + 1, state);
    }
  }
  return out;
}

/**
 * Determines which TOC item href represents the reader's current location.
 *
 * Preserves an explicitly selected `#fragment` href while the reader remains in the
 * same spine section; otherwise selects the best matching TOC entry for the current
 * spine section (preferring an entry without a fragment over a fragment sub-entry).
 */
export function findActiveTocHref(
  toc: readonly TocItem[],
  sections: readonly SectionInfo[],
  position: BookPosition,
  selectedHref: string | null,
): string | null {
  const currentSection = sections[position.sectionIndex];
  if (!currentSection) {
    return null;
  }

  const currentBase = stripHrefFragment(currentSection.href);
  const allHrefs = collectTocHrefs(toc);

  if (
    selectedHref !== null &&
    allHrefs.includes(selectedHref) &&
    stripHrefFragment(selectedHref) === currentBase
  ) {
    return selectedHref;
  }

  let firstMatchingFragment: string | null = null;
  for (const href of allHrefs) {
    if (stripHrefFragment(href) !== currentBase) {
      continue;
    }
    if (!href.includes('#')) {
      return href;
    }
    if (firstMatchingFragment === null) {
      firstMatchingFragment = href;
    }
  }

  return firstMatchingFragment;
}

function populateTocList(
  listEl: HTMLOListElement,
  items: readonly TocItem[],
  onSelect: (item: TocItem) => void,
  depth = 1,
  state: { count: number } = { count: 0 },
): void {
  if (depth > TOC_LIMITS.maxDepth) {
    return;
  }
  for (const item of items) {
    if (state.count >= TOC_LIMITS.maxNodes) {
      break;
    }
    state.count += 1;

    const li = document.createElement('li');
    li.className = 'toc-item';

    if (item.href !== null) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'toc-button';
      button.textContent = item.label;
      button.dataset.tocHref = item.href;
      button.addEventListener('click', () => {
        onSelect(item);
      });
      li.append(button);
    } else {
      const labelSpan = document.createElement('span');
      labelSpan.className = 'toc-group-label';
      labelSpan.textContent = item.label;
      li.append(labelSpan);
    }

    if (item.subitems.length > 0 && depth < TOC_LIMITS.maxDepth && state.count < TOC_LIMITS.maxNodes) {
      const sublist = document.createElement('ol');
      sublist.className = 'toc-sublist';
      populateTocList(sublist, item.subitems, onSelect, depth + 1, state);
      li.append(sublist);
    }

    listEl.append(li);
  }
}

/**
 * Renders the hierarchical TOC tree as semantic nested `<ol>` lists of `<button>` items.
 */
export function renderTocList(
  listEl: HTMLOListElement,
  items: readonly TocItem[],
  onSelect: (item: TocItem) => void,
): void {
  listEl.replaceChildren();
  populateTocList(listEl, items, onSelect);
}

/**
 * Synchronizes `aria-current="location"` across rendered TOC buttons.
 */
export function syncActiveTocItem(listEl: HTMLOListElement, activeHref: string | null): void {
  const buttons = listEl.querySelectorAll<HTMLButtonElement>('button[data-toc-href]');
  let marked = false;
  for (const button of buttons) {
    if (!marked && activeHref !== null && button.dataset.tocHref === activeHref) {
      button.setAttribute('aria-current', 'location');
      marked = true;
    } else {
      button.removeAttribute('aria-current');
    }
  }
}

export interface TocPanel {
  readonly root: HTMLElement;
  readonly list: HTMLOListElement;
  setHidden(hidden: boolean): void;
  getActiveTab(): TocPanelTab;
  setActiveTab(tab: TocPanelTab, options?: { readonly focusTab?: boolean }): void;
  setHeadings(headings: readonly BookHeading[], activeHeadingIndex?: number | null): void;
  setPageList(items: readonly PageListItem[], activeHref?: string | null): void;
  setActivePageHref(href: string | null): void;
  focusHeading(): void;
  setPageJumpError(message: string | null): void;
  focusPageJumpInput(): void;
  clear(): void;
  containsTarget(target: EventTarget | null): boolean;
}

/**
 * Renders the Table of Contents navigation landmark (`<nav id="toc-panel">`)
 * with Contents, Headings, and (when available) Print Pages tabs.
 */
export function createTocPanel(callbacks: TocPanelCallbacks = {}): TocPanel {
  let activeTab: TocPanelTab = 'contents';
  let hasPages = false;
  let activePageHref: string | null = null;

  const root = document.createElement('nav');
  root.id = 'toc-panel';
  root.className = 'toc-panel';
  root.setAttribute('aria-label', 'Table of contents');
  root.hidden = true;

  const heading = document.createElement('h2');
  heading.id = 'toc-heading';
  heading.className = 'toc-heading';
  heading.tabIndex = -1;
  heading.textContent = 'Table of contents';

  const tablist = document.createElement('div');
  tablist.className = 'toc-tabs';
  tablist.setAttribute('role', 'tablist');
  tablist.setAttribute('aria-label', 'Book structure');

  const contentsTab = document.createElement('button');
  contentsTab.id = 'toc-tab-contents';
  contentsTab.type = 'button';
  contentsTab.className = 'toc-tab';
  contentsTab.setAttribute('role', 'tab');
  contentsTab.setAttribute('aria-selected', 'true');
  contentsTab.setAttribute('aria-controls', 'toc-tabpanel-contents');
  contentsTab.tabIndex = 0;
  contentsTab.textContent = 'Contents';

  const headingsTab = document.createElement('button');
  headingsTab.id = 'toc-tab-headings';
  headingsTab.type = 'button';
  headingsTab.className = 'toc-tab';
  headingsTab.setAttribute('role', 'tab');
  headingsTab.setAttribute('aria-selected', 'false');
  headingsTab.setAttribute('aria-controls', 'toc-tabpanel-headings');
  headingsTab.tabIndex = -1;
  headingsTab.textContent = 'Headings';

  const pagesTab = document.createElement('button');
  pagesTab.id = 'toc-tab-pages';
  pagesTab.type = 'button';
  pagesTab.className = 'toc-tab';
  pagesTab.setAttribute('role', 'tab');
  pagesTab.setAttribute('aria-selected', 'false');
  pagesTab.setAttribute('aria-controls', 'toc-tabpanel-pages');
  pagesTab.tabIndex = -1;
  pagesTab.textContent = 'Pages';
  pagesTab.hidden = true;

  tablist.append(contentsTab, headingsTab, pagesTab);

  // Tabpanel 1: Table of contents
  const contentsPanel = document.createElement('div');
  contentsPanel.id = 'toc-tabpanel-contents';
  contentsPanel.className = 'toc-tabpanel';
  contentsPanel.setAttribute('role', 'tabpanel');
  contentsPanel.setAttribute('aria-labelledby', contentsTab.id);

  const list = document.createElement('ol');
  list.id = 'toc-list';
  list.className = 'toc-list';
  contentsPanel.append(list);

  // Tabpanel 2: Headings
  const headingsPanel = document.createElement('div');
  headingsPanel.id = 'toc-tabpanel-headings';
  headingsPanel.className = 'toc-tabpanel';
  headingsPanel.setAttribute('role', 'tabpanel');
  headingsPanel.setAttribute('aria-labelledby', headingsTab.id);
  headingsPanel.hidden = true;

  const headingsActions = document.createElement('div');
  headingsActions.className = 'headings-nav-actions';
  headingsActions.setAttribute('role', 'group');
  headingsActions.setAttribute('aria-label', 'Heading navigation');

  const prevHeadingBtn = document.createElement('button');
  prevHeadingBtn.id = 'prev-heading-button';
  prevHeadingBtn.type = 'button';
  prevHeadingBtn.className = 'button headings-nav-button';
  prevHeadingBtn.textContent = 'Previous heading';

  const nextHeadingBtn = document.createElement('button');
  nextHeadingBtn.id = 'next-heading-button';
  nextHeadingBtn.type = 'button';
  nextHeadingBtn.className = 'button headings-nav-button';
  nextHeadingBtn.textContent = 'Next heading';

  headingsActions.append(prevHeadingBtn, nextHeadingBtn);

  const headingsEmpty = document.createElement('p');
  headingsEmpty.id = 'headings-empty';
  headingsEmpty.className = 'toc-empty-message';
  headingsEmpty.textContent = 'No headings in this section.';
  headingsEmpty.hidden = true;

  const headingsList = document.createElement('ol');
  headingsList.id = 'headings-list';
  headingsList.className = 'toc-list headings-list';

  headingsPanel.append(headingsActions, headingsEmpty, headingsList);

  // Tabpanel 3: Print page list
  const pagesPanel = document.createElement('div');
  pagesPanel.id = 'toc-tabpanel-pages';
  pagesPanel.className = 'toc-tabpanel';
  pagesPanel.setAttribute('role', 'tabpanel');
  pagesPanel.setAttribute('aria-labelledby', pagesTab.id);
  pagesPanel.hidden = true;

  const pageJumpForm = document.createElement('form');
  pageJumpForm.id = 'page-jump-form';
  pageJumpForm.className = 'page-jump-form';
  pageJumpForm.setAttribute('novalidate', '');

  const pageJumpLabel = document.createElement('label');
  pageJumpLabel.htmlFor = 'page-jump-input';
  pageJumpLabel.className = 'page-jump-label';
  pageJumpLabel.textContent = 'Go to print page';

  const pageJumpControls = document.createElement('div');
  pageJumpControls.className = 'page-jump-controls';

  const pageJumpInput = document.createElement('input');
  pageJumpInput.id = 'page-jump-input';
  pageJumpInput.type = 'text';
  pageJumpInput.className = 'search-input page-jump-input';
  pageJumpInput.setAttribute('autocomplete', 'off');
  pageJumpInput.setAttribute('aria-describedby', 'page-jump-error');
  pageJumpInput.placeholder = 'e.g. 12';

  const pageJumpSubmit = document.createElement('button');
  pageJumpSubmit.id = 'page-jump-submit';
  pageJumpSubmit.type = 'submit';
  pageJumpSubmit.className = 'button page-jump-submit';
  pageJumpSubmit.textContent = 'Go';

  const pageJumpError = document.createElement('p');
  pageJumpError.id = 'page-jump-error';
  pageJumpError.className = 'ai-key-error page-jump-error';
  pageJumpError.setAttribute('role', 'alert');
  pageJumpError.hidden = true;

  pageJumpControls.append(pageJumpInput, pageJumpSubmit);
  pageJumpForm.append(pageJumpLabel, pageJumpControls, pageJumpError);

  const pageListEl = document.createElement('ol');
  pageListEl.id = 'page-list';
  pageListEl.className = 'toc-list page-list';

  pagesPanel.append(pageJumpForm, pageListEl);

  root.append(heading, tablist, contentsPanel, headingsPanel, pagesPanel);

  const getVisibleTabs = (): Array<{ tab: TocPanelTab; button: HTMLButtonElement }> => {
    const tabs: Array<{ tab: TocPanelTab; button: HTMLButtonElement }> = [
      { tab: 'contents', button: contentsTab },
      { tab: 'headings', button: headingsTab },
    ];
    if (hasPages) {
      tabs.push({ tab: 'pages', button: pagesTab });
    }
    return tabs;
  };

  const setPageJumpError = (message: string | null): void => {
    const trimmed = message?.trim() ?? '';
    if (trimmed.length === 0) {
      pageJumpError.textContent = '';
      pageJumpError.hidden = true;
      pageJumpInput.removeAttribute('aria-invalid');
      return;
    }
    pageJumpError.textContent = trimmed;
    pageJumpError.hidden = false;
    pageJumpInput.setAttribute('aria-invalid', 'true');
  };

  const setActiveTab = (nextTab: TocPanelTab, options?: { readonly focusTab?: boolean }): void => {
    const targetTab: TocPanelTab = nextTab === 'pages' && !hasPages ? 'contents' : nextTab;
    activeTab = targetTab;
    if (targetTab !== 'pages') {
      setPageJumpError(null);
    }

    const pairs: Array<{ tab: TocPanelTab; button: HTMLButtonElement; panel: HTMLDivElement }> = [
      { tab: 'contents', button: contentsTab, panel: contentsPanel },
      { tab: 'headings', button: headingsTab, panel: headingsPanel },
      { tab: 'pages', button: pagesTab, panel: pagesPanel },
    ];
    for (const pair of pairs) {
      const selected = pair.tab === targetTab;
      pair.button.setAttribute('aria-selected', selected ? 'true' : 'false');
      pair.button.tabIndex = selected ? 0 : -1;
      pair.panel.hidden = !selected;
      if (selected && options?.focusTab) {
        pair.button.focus();
      }
    }
  };

  contentsTab.addEventListener('click', () => {
    setActiveTab('contents');
  });
  headingsTab.addEventListener('click', () => {
    setActiveTab('headings');
  });
  pagesTab.addEventListener('click', () => {
    setActiveTab('pages');
  });

  tablist.addEventListener('keydown', (event: KeyboardEvent) => {
    const visible = getVisibleTabs();
    const currentIndex = visible.findIndex((entry) => entry.tab === activeTab);
    if (currentIndex < 0 || visible.length === 0) {
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      const next = visible[(currentIndex + 1) % visible.length]!;
      setActiveTab(next.tab, { focusTab: true });
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      const prev = visible[(currentIndex - 1 + visible.length) % visible.length]!;
      setActiveTab(prev.tab, { focusTab: true });
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveTab(visible[0]!.tab, { focusTab: true });
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveTab(visible[visible.length - 1]!.tab, { focusTab: true });
    }
  });

  prevHeadingBtn.addEventListener('click', () => {
    callbacks.onPreviousHeading?.();
  });
  nextHeadingBtn.addEventListener('click', () => {
    callbacks.onNextHeading?.();
  });

  pageJumpInput.addEventListener('input', () => {
    if (!pageJumpError.hidden || pageJumpInput.hasAttribute('aria-invalid')) {
      setPageJumpError(null);
    }
  });

  pageJumpForm.addEventListener('submit', (event) => {
    event.preventDefault();
    callbacks.onJumpToPageQuery?.(pageJumpInput.value);
  });

  const syncActivePageItem = (href: string | null): void => {
    activePageHref = href;
    const buttons = pageListEl.querySelectorAll<HTMLButtonElement>('button[data-page-href]');
    let marked = false;
    for (const button of buttons) {
      if (!marked && href !== null && button.dataset.pageHref === href) {
        button.setAttribute('aria-current', 'page');
        marked = true;
      } else {
        button.removeAttribute('aria-current');
      }
    }
  };

  const setHeadings = (headings: readonly BookHeading[], activeHeadingIndex: number | null = null): void => {
    headingsList.replaceChildren();
    const bounded = headings.slice(0, TOC_LIMITS.maxNodes);
    headingsEmpty.hidden = bounded.length > 0;
    for (const item of bounded) {
      const li = document.createElement('li');
      li.className = 'toc-item heading-item';
      li.dataset.headingLevel = String(item.level);

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'toc-button heading-button';
      button.dataset.headingIndex = String(item.indexInSection);
      if (activeHeadingIndex !== null && item.indexInSection === activeHeadingIndex) {
        button.setAttribute('aria-current', 'location');
      }

      const srPrefix = document.createElement('span');
      srPrefix.className = 'visually-hidden';
      srPrefix.textContent = `Heading level ${item.level}: `;

      const badge = document.createElement('span');
      badge.className = 'heading-level-badge';
      badge.setAttribute('aria-hidden', 'true');
      badge.textContent = `H${item.level}`;

      const labelSpan = document.createElement('span');
      labelSpan.className = 'heading-button-text';
      labelSpan.textContent = item.text;

      button.append(srPrefix, badge, labelSpan);
      button.addEventListener('click', () => {
        callbacks.onSelectHeading?.(item);
      });
      li.append(button);
      headingsList.append(li);
    }
  };

  const setPageList = (items: readonly PageListItem[], initialActiveHref: string | null = null): void => {
    pageListEl.replaceChildren();
    const bounded = items.slice(0, TOC_LIMITS.maxNodes);
    hasPages = bounded.length > 0;
    pagesTab.hidden = !hasPages;
    if (!hasPages && activeTab === 'pages') {
      setActiveTab('contents');
    }
    for (const item of bounded) {
      const li = document.createElement('li');
      li.className = 'toc-item';

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'toc-button page-list-button';
      button.dataset.pageHref = item.href;
      button.textContent = formatPageListLabel(item.label);
      button.addEventListener('click', () => {
        callbacks.onSelectPage?.(item);
      });
      li.append(button);
      pageListEl.append(li);
    }
    syncActivePageItem(initialActiveHref);
  };

  return {
    root,
    list,
    setHidden(hidden: boolean): void {
      root.hidden = hidden;
      if (hidden) {
        setPageJumpError(null);
      }
    },
    getActiveTab: () => activeTab,
    setActiveTab,
    setHeadings,
    setPageList,
    setActivePageHref(href: string | null): void {
      syncActivePageItem(href);
    },
    focusHeading(): void {
      heading.focus();
    },
    setPageJumpError,
    focusPageJumpInput(): void {
      pageJumpInput.focus();
    },
    clear(): void {
      list.replaceChildren();
      headingsList.replaceChildren();
      headingsEmpty.hidden = true;
      pageListEl.replaceChildren();
      pageJumpInput.value = '';
      setPageJumpError(null);
      hasPages = false;
      activePageHref = null;
      pagesTab.hidden = true;
      setActiveTab('contents');
    },
    containsTarget(target: EventTarget | null): boolean {
      return typeof Node !== 'undefined' && target instanceof Node && root.contains(target);
    },
  };
}
