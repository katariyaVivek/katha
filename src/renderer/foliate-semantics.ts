import type { BookHeading, BookPosition, PageListItem, SectionInfo } from './contract';
import type { FoliateRendererElement } from './foliate-lifecycle';
import type { ResolvedNavigationTarget } from './foliate-position';
import { TOC_LIMITS } from './foliate-toc';
import type { EPUB } from './vendor/foliate-js/epub.js';

const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const EPUB_NS = 'http://www.idpf.org/2007/ops';
const HEADING_SELECTOR = 'h1, h2, h3, h4, h5, h6, [role="heading"]';

function readXmlLang(element: Element): string | null {
  const nsValue =
    typeof element.getAttributeNS === 'function' ? element.getAttributeNS(XML_NS, 'lang') : null;
  if (typeof nsValue === 'string' && nsValue.trim().length > 0) {
    return nsValue.trim();
  }
  const attrValue = element.getAttribute?.('xml:lang');
  if (typeof attrValue === 'string' && attrValue.trim().length > 0) {
    return attrValue.trim();
  }
  return null;
}

function readEpubTypeTokens(element: Element): string[] {
  const nsValue =
    typeof element.getAttributeNS === 'function' ? element.getAttributeNS(EPUB_NS, 'type') : null;
  const raw = nsValue ?? element.getAttribute?.('epub:type') ?? '';
  return raw
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

function isDecorativeImage(img: Element): boolean {
  const alt = img.getAttribute?.('alt');
  if (alt !== null && alt !== undefined && alt.trim().length === 0) {
    return true;
  }
  const role = (img.getAttribute?.('role') ?? '').trim().toLowerCase();
  if (role === 'presentation' || role === 'none') {
    return true;
  }
  return (img.getAttribute?.('aria-hidden') ?? '').trim().toLowerCase() === 'true';
}

function appendAriaDescribedBy(element: Element, targetId: string): void {
  const existing = (element.getAttribute?.('aria-describedby') ?? '')
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  if (existing.includes(targetId)) {
    return;
  }
  existing.push(targetId);
  element.setAttribute('aria-describedby', existing.join(' '));
}

function getDirectSvgChildText(svg: Element, tagName: 'title' | 'desc'): string {
  const children = svg.children ? Array.from(svg.children) : [];
  for (const child of children) {
    const local = (child.localName ?? child.tagName ?? '').toLowerCase();
    if (local === tagName) {
      const text = (child.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (text.length > 0) {
        return text;
      }
    }
  }
  return '';
}

/**
 * Enhances a loaded chapter document's accessibility semantics in place (without altering
 * sanitization or CSP):
 * - Mirrors `xml:lang` onto `lang` without inheriting package metadata language onto content
 *   documents (EPUB 3 requires content documents not to inherit package `dc:language`/`xml:lang`).
 * - Associates `<figure>` `<figcaption>` text with non-decorative `<img>` via `aria-describedby`.
 * - Adds `role="img"` to accessible inline `<svg>` elements lacking an explicit role.
 * - Exposes `epub:type="pagebreak"` markers with `role="doc-pagebreak"` and `aria-label`.
 */
export function enhanceDocumentSemantics(doc: Document): void {
  const root = doc.documentElement;
  if (root) {
    const rootLang = (root.getAttribute?.('lang') ?? '').trim();
    const rootXmlLang = readXmlLang(root);
    if (rootLang.length === 0 && rootXmlLang !== null) {
      root.setAttribute('lang', rootXmlLang);
    }
  }

  if (typeof doc.querySelectorAll !== 'function') {
    return;
  }

  // 1. Mirror xml:lang -> lang and expose epub:type="pagebreak" markers across all elements
  const allElements = Array.from(doc.querySelectorAll('*'));
  for (const el of allElements) {
    const existingLang = (el.getAttribute?.('lang') ?? '').trim();
    if (existingLang.length === 0) {
      const xmlLang = readXmlLang(el);
      if (xmlLang !== null) {
        el.setAttribute('lang', xmlLang);
      }
    }

    const epubTypes = readEpubTypeTokens(el);
    if (epubTypes.includes('pagebreak')) {
      const existingRole = (el.getAttribute?.('role') ?? '').trim();
      if (existingRole.length === 0) {
        el.setAttribute('role', 'doc-pagebreak');
      }
      const existingAriaLabel = (el.getAttribute?.('aria-label') ?? '').trim();
      if (existingAriaLabel.length === 0) {
        const rawLabel =
          (el.getAttribute?.('title') ?? '').trim() ||
          (el.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (rawLabel.length > 0) {
          el.setAttribute('aria-label', /^page\b/i.test(rawLabel) ? rawLabel : `Page ${rawLabel}`);
        }
      }
    }
  }

  // 2. Link <figure> <figcaption> to non-decorative <img> via aria-describedby
  const figures = Array.from(doc.querySelectorAll('figure'));
  let figcaptionCounter = 0;
  for (const figure of figures) {
    if (typeof figure.querySelector !== 'function' || typeof figure.querySelectorAll !== 'function') {
      continue;
    }
    const figcaption = figure.querySelector('figcaption');
    if (!figcaption) {
      continue;
    }
    const captionText = (figcaption.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (captionText.length === 0) {
      continue;
    }
    let captionId = (figcaption.getAttribute?.('id') ?? '').trim();
    if (captionId.length === 0) {
      while (doc.getElementById?.(`katha-figcaption-${figcaptionCounter}`)) {
        figcaptionCounter += 1;
      }
      captionId = `katha-figcaption-${figcaptionCounter++}`;
      figcaption.setAttribute('id', captionId);
    }
    const images = Array.from(figure.querySelectorAll('img'));
    for (const img of images) {
      if (!isDecorativeImage(img)) {
        appendAriaDescribedBy(img, captionId);
      }
    }
  }

  // 3. Ensure titled inline <svg> elements expose role="img" when unset
  const svgs = Array.from(doc.querySelectorAll('svg'));
  for (const svg of svgs) {
    if ((svg.getAttribute?.('aria-hidden') ?? '').trim().toLowerCase() === 'true') {
      continue;
    }
    if ((svg.getAttribute?.('role') ?? '').trim().length > 0) {
      continue;
    }
    const hasAccessibleName =
      (svg.getAttribute?.('aria-label') ?? '').trim().length > 0 ||
      (svg.getAttribute?.('aria-labelledby') ?? '').trim().length > 0 ||
      getDirectSvgChildText(svg, 'title').length > 0 ||
      getDirectSvgChildText(svg, 'desc').length > 0;
    if (hasAccessibleName) {
      svg.setAttribute('role', 'img');
    }
  }

  // 4. Make images with valid same-document aria-details targets keyboard-navigable to their extended description
  const detailedImages = Array.from(doc.querySelectorAll('img[aria-details]'));
  for (const img of detailedImages) {
    if (isDecorativeImage(img)) {
      continue;
    }
    const detailsIds = (img.getAttribute?.('aria-details') ?? '')
      .trim()
      .split(/\s+/)
      .filter((token) => token.length > 0);
    if (detailsIds.length === 0) {
      continue;
    }
    const targetId = detailsIds.find((id) => Boolean(doc.getElementById?.(id)));
    if (!targetId) {
      continue;
    }
    if (img.getAttribute?.('data-katha-aria-details-bound') === 'true') {
      continue;
    }
    img.setAttribute('data-katha-aria-details-bound', 'true');
    if (!img.hasAttribute?.('tabindex') && !(typeof img.closest === 'function' && img.closest('a[href]'))) {
      img.setAttribute('tabindex', '0');
    }
    if (typeof img.addEventListener === 'function') {
      const jumpToDetails = (): void => {
        const target = doc.getElementById?.(targetId);
        if (!target) {
          return;
        }
        const localName = (target.localName ?? target.tagName ?? '').toLowerCase();
        const focusTarget =
          localName === 'details' && typeof target.querySelector === 'function'
            ? (target.querySelector('summary') ?? target)
            : target;
        if (typeof (focusTarget as HTMLElement).scrollIntoView === 'function') {
          try {
            (focusTarget as HTMLElement).scrollIntoView({ block: 'nearest' });
          } catch {
            // Ignore scrollIntoView errors in minimal DOM environments
          }
        }
        focusElementInDocument(doc, focusTarget);
      };
      img.addEventListener('keydown', (event: Event) => {
        const key = (event as KeyboardEvent).key;
        if (key === 'Enter' || key === ' ') {
          event.preventDefault();
          jumpToDetails();
        }
      });
    }
  }

  // 5. Ensure same-document fragment hyperlinks move keyboard focus to their target element
  if (
    root &&
    typeof doc.addEventListener === 'function' &&
    root.getAttribute?.('data-katha-hash-focus-bound') !== 'true'
  ) {
    root.setAttribute('data-katha-hash-focus-bound', 'true');
    doc.addEventListener('click', (event: Event) => {
      const targetNode = event.target as Element | null;
      const anchor =
        targetNode && typeof targetNode.closest === 'function'
          ? (targetNode.closest('a[href^="#"]') as HTMLAnchorElement | null)
          : null;
      if (!anchor) {
        return;
      }
      const roleTokens = (anchor.getAttribute?.('role') ?? '').trim().toLowerCase().split(/\s+/);
      const epubTypes = readEpubTypeTokens(anchor);
      if (roleTokens.includes('doc-noteref') || epubTypes.includes('noteref')) {
        return;
      }
      const rawHref = (anchor.getAttribute?.('href') ?? '').trim();
      if (rawHref.length <= 1 || !rawHref.startsWith('#')) {
        return;
      }
      const rawId = rawHref.slice(1);
      let decodedId = rawId;
      try {
        decodedId = decodeURIComponent(rawId);
      } catch {
        decodedId = rawId;
      }
      const dest = doc.getElementById?.(decodedId) ?? doc.getElementById?.(rawId);
      if (!dest) {
        return;
      }
      setTimeout(() => {
        if (typeof (dest as HTMLElement).scrollIntoView === 'function') {
          try {
            (dest as HTMLElement).scrollIntoView({ block: 'nearest' });
          } catch {
            // Ignore scrollIntoView errors in minimal DOM environments
          }
        }
        focusElementInDocument(doc, dest);
      }, 0);
    });
  }
}

function isElementHiddenForA11y(element: Element, doc: Document): boolean {
  if (element.getAttribute?.('hidden') !== null && element.getAttribute?.('hidden') !== undefined) {
    return true;
  }
  if ((element.getAttribute?.('aria-hidden') ?? '').trim().toLowerCase() === 'true') {
    return true;
  }
  if (typeof element.closest === 'function' && element.closest('[hidden], [aria-hidden="true"]')) {
    return true;
  }
  const view = doc.defaultView;
  if (view && typeof view.getComputedStyle === 'function') {
    try {
      const style = view.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') {
        return true;
      }
    } catch {
      // Ignore detached or cross-realm elements
    }
  }
  return false;
}

function resolveHeadingLevel(element: Element): 1 | 2 | 3 | 4 | 5 | 6 {
  const local = (element.localName ?? element.tagName ?? '').toLowerCase();
  if (/^h[1-6]$/.test(local)) {
    return Number(local[1]) as 1 | 2 | 3 | 4 | 5 | 6;
  }
  const rawLevel = Number.parseInt((element.getAttribute?.('aria-level') ?? '').trim(), 10);
  if (Number.isInteger(rawLevel) && rawLevel >= 1 && rawLevel <= 6) {
    return rawLevel as 1 | 2 | 3 | 4 | 5 | 6;
  }
  return 2;
}

function readHeadingText(element: Element): string {
  const ariaLabel = (element.getAttribute?.('aria-label') ?? '').replace(/\s+/g, ' ').trim();
  if (ariaLabel.length > 0) {
    return ariaLabel.slice(0, TOC_LIMITS.maxLabelLength);
  }
  const raw = (element.textContent ?? '').replace(/\s+/g, ' ').trim();
  return raw.slice(0, TOC_LIMITS.maxLabelLength);
}

interface HeadingEntry {
  readonly heading: BookHeading;
  readonly element: Element;
}

function collectHeadingEntries(doc: Document, sectionIndex: number): HeadingEntry[] {
  if (typeof doc.querySelectorAll !== 'function') {
    return [];
  }
  const candidates = Array.from(doc.querySelectorAll(HEADING_SELECTOR));
  const entries: HeadingEntry[] = [];
  for (const el of candidates) {
    if (entries.length >= TOC_LIMITS.maxNodes) {
      break;
    }
    if (isElementHiddenForA11y(el, doc)) {
      continue;
    }
    const text = readHeadingText(el);
    if (text.length === 0) {
      continue;
    }
    const indexInSection = entries.length;
    const rawId = (el.getAttribute?.('id') ?? '').trim();
    entries.push({
      heading: {
        id: rawId.length > 0 ? rawId : `s${sectionIndex}-h${indexInSection}`,
        sectionIndex,
        level: resolveHeadingLevel(el),
        text,
        indexInSection,
      },
      element: el,
    });
  }
  return entries;
}

/**
 * Extracts visible headings (`h1`–`h6` and `[role="heading"]`) in document order.
 */
export function extractDocumentHeadings(doc: Document, sectionIndex: number): BookHeading[] {
  return collectHeadingEntries(doc, sectionIndex).map((entry) => entry.heading);
}

/**
 * Programmatically focuses an element inside a chapter document, adding `tabindex="-1"`
 * if needed, and returns `true` when focus landed on the element.
 */
export function focusElementInDocument(doc: Document, element: Element): boolean {
  const focusable = element as HTMLElement;
  if (typeof focusable.focus !== 'function') {
    return false;
  }
  if (!element.hasAttribute?.('tabindex')) {
    element.setAttribute('tabindex', '-1');
  }
  try {
    focusable.focus({ preventScroll: true });
  } catch {
    try {
      focusable.focus();
    } catch {
      return false;
    }
  }
  return doc.activeElement === element;
}

export interface SemanticsControllerOptions {
  readonly book: EPUB;
  readonly sections: readonly SectionInfo[];
  readonly getRendererEl: () => FoliateRendererElement | null;
  readonly navigateToTarget?: (target: ResolvedNavigationTarget) => Promise<void>;
  readonly goToHref: (href: string) => Promise<BookPosition | null>;
  readonly getPosition: () => BookPosition;
  readonly assertOpen: () => void;
}

export interface SemanticsController {
  getHeadings(): readonly BookHeading[];
  goToHeading(heading: Pick<BookHeading, 'sectionIndex' | 'indexInSection'>): Promise<BookHeading | null>;
  navigateHeading(direction: 'next' | 'previous'): Promise<BookHeading | null>;
  goToPageListItem(item: PageListItem): Promise<BookPosition | null>;
}

export function createSemanticsController(options: SemanticsControllerOptions): SemanticsController {
  const { book, sections, getRendererEl, navigateToTarget, goToHref, getPosition, assertOpen } = options;
  let lastFocusedHeading: { readonly sectionIndex: number; readonly indexInSection: number } | null = null;

  const findLoadedDocumentForSection = (sectionIndex: number): Document | null => {
    const rendererEl = getRendererEl();
    if (!rendererEl || !('getContents' in rendererEl) || typeof rendererEl.getContents !== 'function') {
      return null;
    }
    const contents = rendererEl.getContents();
    for (const item of contents) {
      if (item?.doc && item.index === sectionIndex) {
        return item.doc;
      }
    }
    return contents[0]?.doc ?? null;
  };

  const navigateTarget = async (target: ResolvedNavigationTarget): Promise<boolean> => {
    const rendererEl = getRendererEl();
    if (!rendererEl) {
      return false;
    }
    if (navigateToTarget) {
      await navigateToTarget(target);
    } else {
      await rendererEl.goTo(target);
    }
    return true;
  };

  const getHeadings = (): readonly BookHeading[] => {
    assertOpen();
    const currentSectionIndex = getPosition().sectionIndex;
    const doc = findLoadedDocumentForSection(currentSectionIndex);
    if (!doc) {
      return [];
    }
    return extractDocumentHeadings(doc, currentSectionIndex);
  };

  const goToHeading = async (
    target: Pick<BookHeading, 'sectionIndex' | 'indexInSection'>,
  ): Promise<BookHeading | null> => {
    assertOpen();
    if (
      !Number.isInteger(target.sectionIndex) ||
      target.sectionIndex < 0 ||
      target.sectionIndex >= sections.length ||
      !Number.isInteger(target.indexInSection) ||
      target.indexInSection < 0
    ) {
      return null;
    }

    let doc = findLoadedDocumentForSection(target.sectionIndex);
    const currentIndex = getPosition().sectionIndex;
    if (!doc || currentIndex !== target.sectionIndex) {
      await navigateTarget({ index: target.sectionIndex });
      doc = findLoadedDocumentForSection(target.sectionIndex);
    }
    if (!doc) {
      return null;
    }

    const entries = collectHeadingEntries(doc, target.sectionIndex);
    const entry = entries[target.indexInSection];
    if (!entry) {
      return null;
    }

    await navigateTarget({
      index: target.sectionIndex,
      anchor: (loadedDoc: Document) => {
        const refreshed = collectHeadingEntries(loadedDoc, target.sectionIndex);
        return refreshed[target.indexInSection]?.element ?? 0;
      },
    });

    const finalDoc = findLoadedDocumentForSection(target.sectionIndex) ?? doc;
    const finalEntry = collectHeadingEntries(finalDoc, target.sectionIndex)[target.indexInSection] ?? entry;
    focusElementInDocument(finalDoc, finalEntry.element);
    lastFocusedHeading = {
      sectionIndex: target.sectionIndex,
      indexInSection: target.indexInSection,
    };
    return finalEntry.heading;
  };

  const navigateHeading = async (direction: 'next' | 'previous'): Promise<BookHeading | null> => {
    assertOpen();
    const currentSectionIndex = getPosition().sectionIndex;
    const doc = findLoadedDocumentForSection(currentSectionIndex);
    const entries = doc ? collectHeadingEntries(doc, currentSectionIndex) : [];

    let currentIdx = -1;
    if (doc && doc.activeElement) {
      currentIdx = entries.findIndex(
        (entry) => entry.element === doc.activeElement || entry.element.contains?.(doc.activeElement),
      );
    }
    if (currentIdx === -1 && lastFocusedHeading?.sectionIndex === currentSectionIndex) {
      if (lastFocusedHeading.indexInSection < entries.length) {
        currentIdx = lastFocusedHeading.indexInSection;
      }
    }
    if (currentIdx === -1 && doc && entries.length > 0) {
      // Infer current heading from active Media Overlay / Read Aloud highlight if present
      const activeHighlight =
        typeof doc.querySelector === 'function'
          ? doc.querySelector('.-epub-media-overlay-active, [data-katha-read-aloud="true"]')
          : null;
      if (activeHighlight) {
        for (let i = entries.length - 1; i >= 0; i -= 1) {
          const hEl = entries[i]!.element;
          if (
            hEl === activeHighlight ||
            hEl.contains?.(activeHighlight) ||
            (typeof hEl.compareDocumentPosition === 'function' &&
              Boolean(hEl.compareDocumentPosition(activeHighlight) & 4))
          ) {
            currentIdx = i;
            break;
          }
        }
      }
    }
    if (currentIdx === -1 && doc && entries.length > 0) {
      // Fall back to the last heading positioned at or before the current scroll/viewport top
      const frameEl = doc.defaultView?.frameElement as HTMLElement | null | undefined;
      const frameTop = frameEl && typeof frameEl.getBoundingClientRect === 'function'
        ? frameEl.getBoundingClientRect().top
        : 0;
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const hEl = entries[i]!.element;
        if (typeof hEl.getBoundingClientRect === 'function') {
          const rect = hEl.getBoundingClientRect();
          if (rect.top + frameTop <= 140) {
            currentIdx = i;
            break;
          }
        }
      }
    }

    if (entries.length > 0) {
      let nextIdx: number;
      if (currentIdx === -1) {
        nextIdx = direction === 'next' ? 0 : entries.length - 1;
      } else {
        nextIdx = direction === 'next' ? currentIdx + 1 : currentIdx - 1;
      }
      if (nextIdx >= 0 && nextIdx < entries.length) {
        return goToHeading({ sectionIndex: currentSectionIndex, indexInSection: nextIdx });
      }
    }

    // Search adjacent sections for the next/previous heading
    const step = direction === 'next' ? 1 : -1;
    for (let idx = currentSectionIndex + step; idx >= 0 && idx < sections.length; idx += step) {
      const section = book.sections[idx];
      if (!section || section.linear === 'no') {
        continue;
      }
      try {
        const sectionDoc = await section.createDocument();
        const sectionHeadings = extractDocumentHeadings(sectionDoc, idx);
        if (sectionHeadings.length > 0) {
          const targetIdx = direction === 'next' ? 0 : sectionHeadings.length - 1;
          return goToHeading({ sectionIndex: idx, indexInSection: targetIdx });
        }
      } catch {
        // Skip sections that cannot be parsed
      }
    }

    return null;
  };

  const goToPageListItem = async (item: PageListItem): Promise<BookPosition | null> => {
    assertOpen();
    const position = await goToHref(item.href);
    if (!position) {
      return null;
    }

    const doc = findLoadedDocumentForSection(position.sectionIndex);
    if (doc) {
      const hashIdx = item.href.indexOf('#');
      const rawFragment = hashIdx >= 0 ? item.href.slice(hashIdx + 1) : '';
      let decodedFragment = rawFragment;
      if (rawFragment.length > 0) {
        try {
          decodedFragment = decodeURIComponent(rawFragment);
        } catch {
          decodedFragment = rawFragment;
        }
      }
      const anchorEl =
        decodedFragment.length > 0
          ? (doc.getElementById?.(decodedFragment) ?? doc.getElementById?.(rawFragment))
          : null;

      if (anchorEl) {
        const focused = focusElementInDocument(doc, anchorEl);
        if (!focused) {
          const fallbackTarget = anchorEl.nextElementSibling ?? anchorEl.parentElement;
          if (fallbackTarget) {
            focusElementInDocument(doc, fallbackTarget);
          }
        }
      }
    }

    return position;
  };

  return {
    getHeadings,
    goToHeading,
    navigateHeading,
    goToPageListItem,
  };
}
