import type { PageListItem, SectionInfo, TocItem } from './contract';
import type { FoliateTocItem } from './vendor/foliate-js/epub.js';

export const TOC_LIMITS = {
  maxNodes: 2_000,
  maxDepth: 16,
  maxLabelLength: 256,
} as const;

function clampTocLabel(value: string, maxLength: number = TOC_LIMITS.maxLabelLength): string {
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLength) {
    return collapsed;
  }
  let end = maxLength;
  const lastCodeUnit = collapsed.charCodeAt(end - 1);
  if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) {
    end -= 1;
  }
  return collapsed.slice(0, end).trimEnd();
}

export function normalizeTocLabel(label: string | undefined): string {
  if (typeof label !== 'string') return '';
  return clampTocLabel(label, TOC_LIMITS.maxLabelLength);
}

export function normalizeTocHref(href: string | null | undefined): string | null {
  if (typeof href !== 'string') return null;
  const trimmed = href.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function stripHrefFragment(href: string): string {
  const base = href.split('#')[0] ?? href;
  try {
    return decodeURI(base);
  } catch {
    return base;
  }
}

function normalizeTocLevel(
  items: readonly FoliateTocItem[] | undefined,
  depth: number,
  state: { count: number },
): TocItem[] {
  if (!items || items.length === 0 || depth > TOC_LIMITS.maxDepth || state.count >= TOC_LIMITS.maxNodes) {
    return [];
  }

  const result: TocItem[] = [];
  for (const item of items) {
    if (state.count >= TOC_LIMITS.maxNodes) {
      break;
    }

    const label = normalizeTocLabel(item.label);
    const href = normalizeTocHref(item.href);

    if (label.length === 0 && href === null) {
      if (depth < TOC_LIMITS.maxDepth && item.subitems && item.subitems.length > 0) {
        const subitems = normalizeTocLevel(item.subitems, depth + 1, state);
        if (subitems.length > 0) {
          result.push(...subitems);
        }
      }
      continue;
    }

    state.count += 1;
    const subitems =
      depth < TOC_LIMITS.maxDepth && state.count < TOC_LIMITS.maxNodes
        ? normalizeTocLevel(item.subitems ?? undefined, depth + 1, state)
        : [];

    result.push({
      label: label.length > 0 ? label : clampTocLabel(href ?? 'Untitled section', TOC_LIMITS.maxLabelLength),
      href,
      subitems,
    });
  }
  return result;
}

export function normalizeTocTree(items: readonly FoliateTocItem[] | undefined): TocItem[] {
  return normalizeTocLevel(items, 1, { count: 0 });
}

export function normalizePageList(items: readonly FoliateTocItem[] | null | undefined): PageListItem[] {
  if (!items || items.length === 0) {
    return [];
  }
  const result: PageListItem[] = [];
  const visit = (nodes: readonly FoliateTocItem[], depth: number): void => {
    if (depth > TOC_LIMITS.maxDepth || result.length >= TOC_LIMITS.maxNodes) {
      return;
    }
    for (const item of nodes) {
      if (result.length >= TOC_LIMITS.maxNodes) {
        break;
      }
      const label = normalizeTocLabel(item.label);
      const href = normalizeTocHref(item.href);
      if (label.length > 0 && href !== null) {
        result.push({ label, href });
      }
      if (item.subitems && item.subitems.length > 0 && depth < TOC_LIMITS.maxDepth) {
        visit(item.subitems, depth + 1);
      }
    }
  };
  visit(items, 1);
  return result;
}

export function buildFallbackSpineToc(sections: readonly SectionInfo[]): TocItem[] {
  const linearSections = sections.filter((section) => section.linear);
  const sourceSections = (linearSections.length > 0 ? linearSections : sections).slice(0, TOC_LIMITS.maxNodes);
  return sourceSections.map((section, idx) => {
    const rawLabel = section.title && section.title.trim().length > 0 ? section.title : `Section ${idx + 1}`;
    const clamped = clampTocLabel(rawLabel, TOC_LIMITS.maxLabelLength);
    return {
      label: clamped.length > 0 ? clamped : `Section ${idx + 1}`,
      href: section.href,
      subitems: [],
    };
  });
}

export function flattenTocLabels(toc: readonly TocItem[]): Map<string, string> {
  const map = new Map<string, string>();
  let visited = 0;
  const visit = (items: readonly TocItem[], depth: number): void => {
    if (depth > TOC_LIMITS.maxDepth) return;
    for (const item of items) {
      if (visited >= TOC_LIMITS.maxNodes) return;
      visited += 1;
      if (item.href && item.label) {
        const cleanHref = stripHrefFragment(item.href);
        if (!map.has(cleanHref)) {
          const clamped = clampTocLabel(item.label, TOC_LIMITS.maxLabelLength);
          if (clamped.length > 0) {
            map.set(cleanHref, clamped);
          }
        }
      }
      if (item.subitems.length > 0 && depth < TOC_LIMITS.maxDepth) {
        visit(item.subitems, depth + 1);
      }
    }
  };
  visit(toc, 1);
  return map;
}
