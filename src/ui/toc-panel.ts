import { TOC_LIMITS, type BookPosition, type SectionInfo, type TocItem } from '../renderer';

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
  clear(): void;
  containsTarget(target: EventTarget | null): boolean;
}

/**
 * Renders the Table of Contents navigation landmark (`<nav id="toc-panel">`).
 */
export function createTocPanel(): TocPanel {
  const root = document.createElement('nav');
  root.id = 'toc-panel';
  root.className = 'toc-panel';
  root.setAttribute('aria-label', 'Table of contents');
  root.hidden = true;

  const heading = document.createElement('h2');
  heading.className = 'toc-heading';
  heading.textContent = 'Table of contents';

  const list = document.createElement('ol');
  list.id = 'toc-list';
  list.className = 'toc-list';

  root.append(heading, list);

  return {
    root,
    list,
    setHidden(hidden: boolean): void {
      root.hidden = hidden;
    },
    clear(): void {
      list.replaceChildren();
    },
    containsTarget(target: EventTarget | null): boolean {
      return typeof Node !== 'undefined' && target instanceof Node && root.contains(target);
    },
  };
}
