import type { SectionInfo, TocItem } from './contract';
import type { FoliateTocItem } from './vendor/foliate-js/epub.js';

export function normalizeTocLabel(label: string | undefined): string {
  if (typeof label !== 'string') return '';
  return label.replace(/\s+/g, ' ').trim();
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

export function normalizeTocTree(items: readonly FoliateTocItem[] | undefined): TocItem[] {
  if (!items || items.length === 0) return [];

  const result: TocItem[] = [];
  for (const item of items) {
    const label = normalizeTocLabel(item.label);
    const href = normalizeTocHref(item.href);
    const subitems = normalizeTocTree(item.subitems ?? undefined);

    if (label.length === 0 && href === null) {
      if (subitems.length > 0) {
        result.push(...subitems);
      }
      continue;
    }

    result.push({
      label: label.length > 0 ? label : (href ?? 'Untitled section'),
      href,
      subitems,
    });
  }
  return result;
}

export function buildFallbackSpineToc(sections: readonly SectionInfo[]): TocItem[] {
  const linearSections = sections.filter((section) => section.linear);
  const sourceSections = linearSections.length > 0 ? linearSections : sections;
  return sourceSections.map((section, idx) => ({
    label: section.title && section.title.trim().length > 0 ? section.title.trim() : `Section ${idx + 1}`,
    href: section.href,
    subitems: [],
  }));
}

export function flattenTocLabels(toc: readonly TocItem[]): Map<string, string> {
  const map = new Map<string, string>();
  const visit = (items: readonly TocItem[]): void => {
    for (const item of items) {
      if (item.href && item.label) {
        const cleanHref = stripHrefFragment(item.href);
        if (!map.has(cleanHref)) {
          map.set(cleanHref, item.label);
        }
      }
      if (item.subitems.length > 0) {
        visit(item.subitems);
      }
    }
  };
  visit(toc);
  return map;
}
