import type { FootnoteContent, FootnoteInlineNode, FootnoteInlineTag } from './contract';
import type { EPUB } from './vendor/foliate-js/epub.js';

const EPUB_NS = 'http://www.idpf.org/2007/ops';

const NOTEREF_EPUB_TYPES = new Set(['noteref']);
const NOTEREF_ROLES = new Set(['doc-noteref']);

const FOOTNOTE_TARGET_EPUB_TYPES = new Set(['footnote', 'endnote', 'rearnote', 'note']);
const FOOTNOTE_TARGET_ROLES = new Set(['doc-footnote', 'doc-endnote', 'note']);

const BACKLINK_EPUB_TYPES = new Set(['backlink']);
const BACKLINK_ROLES = new Set(['doc-backlink']);

const ALLOWLISTED_INLINE_TAGS: ReadonlyMap<string, FootnoteInlineTag> = new Map<string, FootnoteInlineTag>([
  ['em', 'em'],
  ['strong', 'strong'],
  ['sup', 'sup'],
  ['sub', 'sub'],
  ['code', 'code'],
]);

const BLOCK_TAGS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'dd',
  'details',
  'div',
  'dl',
  'dt',
  'figcaption',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'summary',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
]);

/** Elements whose entire subtrees must be discarded (never rendered or descended into). */
const SKIPPED_TAGS = new Set([
  'applet',
  'audio',
  'base',
  'button',
  'canvas',
  'embed',
  'form',
  'frame',
  'frameset',
  'head',
  'iframe',
  'input',
  'link',
  'math',
  'meta',
  'noscript',
  'object',
  'option',
  'script',
  'select',
  'style',
  'svg',
  'template',
  'textarea',
  'title',
  'video',
]);

const RETURN_ANCHOR_TEXT_RE = /^(?:[↩↪↵↑⇧^←]|back(?:\s+to\s+text)?|return(?:\s+to\s+text)?|\[\s*[↩↑^]\s*\])$/iu;

function tokenizeAttribute(value: string | null | undefined): string[] {
  if (typeof value !== 'string') {
    return [];
  }
  return value
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

function getEpubTypeTokens(el: Element): string[] {
  const nsVal = typeof el.getAttributeNS === 'function' ? el.getAttributeNS(EPUB_NS, 'type') : null;
  const rawVal = typeof el.getAttribute === 'function' ? el.getAttribute('epub:type') : null;
  return [...tokenizeAttribute(nsVal), ...tokenizeAttribute(rawVal)];
}

function getRoleTokens(el: Element): string[] {
  const raw = typeof el.getAttribute === 'function' ? el.getAttribute('role') : null;
  return tokenizeAttribute(raw);
}

function getLocalTagName(el: Element): string {
  const raw = typeof el.localName === 'string' && el.localName.length > 0 ? el.localName : el.tagName;
  return typeof raw === 'string' ? raw.toLowerCase() : '';
}

function getElementAttribute(el: Element, name: string): string | null {
  return typeof el.getAttribute === 'function' ? el.getAttribute(name) : null;
}

/**
 * Returns true if the anchor element carries EPUB 3 `epub:type="noteref"` or DPUB-ARIA `role="doc-noteref"`.
 */
export function isNoterefLink(linkEl: Element): boolean {
  if (getEpubTypeTokens(linkEl).some((token) => NOTEREF_EPUB_TYPES.has(token))) {
    return true;
  }
  return getRoleTokens(linkEl).some((token) => NOTEREF_ROLES.has(token));
}

function isDisallowedFootnoteElement(el: Element): boolean {
  let current: Element | null = el;
  while (current) {
    if (SKIPPED_TAGS.has(getLocalTagName(current))) {
      return true;
    }
    current = current.parentElement ?? null;
  }
  return false;
}

/**
 * Returns true if the target element carries footnote/endnote/aside semantics.
 */
export function isFootnoteTarget(targetEl: Element): boolean {
  if (isDisallowedFootnoteElement(targetEl)) {
    return false;
  }
  if (getLocalTagName(targetEl) === 'aside') {
    return true;
  }
  if (getEpubTypeTokens(targetEl).some((token) => FOOTNOTE_TARGET_EPUB_TYPES.has(token))) {
    return true;
  }
  return getRoleTokens(targetEl).some((token) => FOOTNOTE_TARGET_ROLES.has(token));
}

function extractFragmentId(href: string): string | null {
  const hashIndex = href.indexOf('#');
  if (hashIndex < 0) {
    return null;
  }
  const rawFragment = href.slice(hashIndex + 1).trim();
  if (rawFragment.length === 0) {
    return null;
  }
  try {
    return decodeURIComponent(rawFragment);
  } catch {
    return rawFragment;
  }
}

function isBacklinkElement(el: Element, backlinkTargetIds: ReadonlySet<string>): boolean {
  if (getEpubTypeTokens(el).some((token) => BACKLINK_EPUB_TYPES.has(token))) {
    return true;
  }
  if (getRoleTokens(el).some((token) => BACKLINK_ROLES.has(token))) {
    return true;
  }
  if (getLocalTagName(el) !== 'a') {
    return false;
  }
  const href = getElementAttribute(el, 'href')?.trim() ?? '';
  if (href.length > 0) {
    const fragment = extractFragmentId(href);
    if (fragment !== null && backlinkTargetIds.has(fragment)) {
      return true;
    }
  }
  const text = (el.textContent ?? '').replace(/\uFE0E|\uFE0F/g, '').trim();
  if (text.length > 0 && RETURN_ANCHOR_TEXT_RE.test(text)) {
    return true;
  }
  return false;
}

function collectBacklinkTargetIds(linkEl: Element): Set<string> {
  const ids = new Set<string>();
  const linkId = getElementAttribute(linkEl, 'id')?.trim();
  if (linkId) {
    ids.add(linkId);
  }
  const parent = linkEl.parentElement;
  if (parent) {
    const parentTag = getLocalTagName(parent);
    if (parentTag === 'sup' || parentTag === 'span') {
      const parentId = getElementAttribute(parent, 'id')?.trim();
      if (parentId) {
        ids.add(parentId);
      }
    }
  }
  return ids;
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ');
}

function trimInlineNodes(nodes: readonly FootnoteInlineNode[]): FootnoteInlineNode[] {
  const result: FootnoteInlineNode[] = [];
  for (const node of nodes) {
    if (node.type === 'text') {
      const collapsed = collapseWhitespace(node.text);
      if (collapsed.length === 0) continue;
      const prev = result[result.length - 1];
      if (prev && prev.type === 'text') {
        result[result.length - 1] = { type: 'text', text: collapseWhitespace(prev.text + collapsed) };
      } else {
        result.push({ type: 'text', text: collapsed });
      }
    } else if (node.type === 'br') {
      result.push(node);
    } else {
      const cleanedChildren = trimInlineNodes(node.children);
      if (cleanedChildren.length > 0) {
        result.push({ type: 'element', tag: node.tag, children: cleanedChildren });
      }
    }
  }

  // Trim leading whitespace/breaks
  while (result.length > 0) {
    const first = result[0]!;
    if (first.type === 'br') {
      result.shift();
      continue;
    }
    if (first.type === 'text') {
      const trimmed = first.text.trimStart();
      if (trimmed.length === 0) {
        result.shift();
        continue;
      }
      result[0] = { type: 'text', text: trimmed };
    }
    break;
  }

  // Trim trailing whitespace/breaks
  while (result.length > 0) {
    const last = result[result.length - 1]!;
    if (last.type === 'br') {
      result.pop();
      continue;
    }
    if (last.type === 'text') {
      const trimmed = last.text.trimEnd();
      if (trimmed.length === 0) {
        result.pop();
        continue;
      }
      result[result.length - 1] = { type: 'text', text: trimmed };
    }
    break;
  }

  return result;
}

function hasVisibleText(nodes: readonly FootnoteInlineNode[]): boolean {
  for (const node of nodes) {
    if (node.type === 'text' && node.text.trim().length > 0) {
      return true;
    }
    if (node.type === 'element' && hasVisibleText(node.children)) {
      return true;
    }
  }
  return false;
}

/**
 * Extracts safe, structured paragraphs containing only text and allowlisted inline nodes
 * (`em`, `strong`, `sup`, `sub`, `code`, `br`) from a footnote target element.
 *
 * Strips back-links, scripts, styles, embedded media, and all element attributes so
 * raw EPUB documents loaded via `createDocument()` can never inject HTML or scripts
 * into the host reader UI.
 */
export function extractFootnoteParagraphs(
  targetEl: Element,
  backlinkTargetIds: ReadonlySet<string> = new Set(),
): readonly (readonly FootnoteInlineNode[])[] {
  if (isDisallowedFootnoteElement(targetEl)) {
    return [];
  }
  const paragraphs: FootnoteInlineNode[][] = [];
  let currentInline: FootnoteInlineNode[] = [];

  const flushParagraph = (): void => {
    const trimmed = trimInlineNodes(currentInline);
    currentInline = [];
    if (hasVisibleText(trimmed)) {
      paragraphs.push(trimmed);
    }
  };

  const collectInlineInto = (node: Node, out: FootnoteInlineNode[]): void => {
    if (node.nodeType === 3) {
      const text = node.textContent ?? '';
      if (text.length > 0) {
        out.push({ type: 'text', text });
      }
      return;
    }
    if (node.nodeType !== 1) {
      return;
    }

    const el = node as Element;
    const tag = getLocalTagName(el);
    if (SKIPPED_TAGS.has(tag) || isBacklinkElement(el, backlinkTargetIds)) {
      return;
    }
    if (tag === 'br') {
      out.push({ type: 'br' });
      return;
    }

    const allowlistedTag = ALLOWLISTED_INLINE_TAGS.get(tag);
    if (allowlistedTag) {
      const children: FootnoteInlineNode[] = [];
      for (const child of Array.from(el.childNodes)) {
        collectInlineInto(child, children);
      }
      if (children.length > 0) {
        out.push({ type: 'element', tag: allowlistedTag, children });
      }
      return;
    }

    // Unwrap other non-blocked inline elements without copying attributes
    for (const child of Array.from(el.childNodes)) {
      collectInlineInto(child, out);
    }
  };

  const walkNode = (node: Node): void => {
    if (node.nodeType === 3) {
      const text = node.textContent ?? '';
      if (text.length > 0) {
        currentInline.push({ type: 'text', text });
      }
      return;
    }
    if (node.nodeType !== 1) {
      return;
    }

    const el = node as Element;
    const tag = getLocalTagName(el);
    if (SKIPPED_TAGS.has(tag) || isBacklinkElement(el, backlinkTargetIds)) {
      return;
    }

    if (BLOCK_TAGS.has(tag)) {
      flushParagraph();
      for (const child of Array.from(el.childNodes)) {
        walkNode(child);
      }
      flushParagraph();
      return;
    }

    collectInlineInto(el, currentInline);
  };

  for (const child of Array.from(targetEl.childNodes)) {
    walkNode(child);
  }
  flushParagraph();

  return paragraphs;
}

/**
 * Formats a concise, screen-reader-friendly heading label for the footnote dialog.
 */
export function formatFootnoteLabel(linkEl: Element): string {
  const rawText = (linkEl.textContent ?? '').trim().replace(/\s+/g, ' ');
  if (rawText.length === 0) {
    return 'Footnote';
  }
  if (/^(?:footnote|endnote|note)\b/i.test(rawText)) {
    return rawText.slice(0, 60);
  }
  const stripped = rawText.replace(/^[\[\(\s]+|[\]\)\s]+$/g, '');
  if (stripped.length > 0 && stripped.length <= 16) {
    return `Footnote ${stripped}`;
  }
  return 'Footnote';
}

/**
 * Creates a safe focus-return callback for an originating chapter footnote link.
 * Returns true if focus was moved back to a still-connected link, or false if the
 * link or its host iframe has been detached.
 */
export function createRestoreFocus(linkEl: Element): () => boolean {
  return (): boolean => {
    if (!linkEl.isConnected) {
      return false;
    }
    const frameEl = linkEl.ownerDocument?.defaultView?.frameElement;
    if (frameEl && !frameEl.isConnected) {
      return false;
    }
    const focusable = linkEl as Element & { focus?: () => void };
    if (typeof focusable.focus !== 'function') {
      return false;
    }
    try {
      focusable.focus();
      return true;
    } catch {
      return false;
    }
  };
}

function findTargetElementInDocument(
  doc: Document,
  fragmentId: string | null,
  anchorFn?: (doc: Document) => Element | Range | number | null,
): Element | null {
  if (fragmentId !== null) {
    const byId = doc.getElementById?.(fragmentId);
    if (byId) {
      return byId;
    }
    if (
      typeof doc.querySelector === 'function' &&
      typeof CSS !== 'undefined' &&
      typeof CSS.escape === 'function'
    ) {
      const byName = doc.querySelector(`[name="${CSS.escape(fragmentId)}"]`);
      if (byName) {
        return byName;
      }
    }
  }
  if (typeof anchorFn === 'function') {
    try {
      const anchored = anchorFn(doc);
      if (anchored && typeof anchored === 'object' && 'nodeType' in anchored && anchored.nodeType === 1) {
        return anchored as Element;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function resolveEffectiveNoteContainer(targetEl: Element): Element {
  const text = (targetEl.textContent ?? '').trim();
  if (text.length > 0) {
    return targetEl;
  }
  const tag = getLocalTagName(targetEl);
  if ((tag === 'a' || tag === 'span') && targetEl.parentElement) {
    const parent = targetEl.parentElement;
    if (isFootnoteTarget(parent) || BLOCK_TAGS.has(getLocalTagName(parent))) {
      return parent;
    }
  }
  return targetEl;
}

export interface ResolveFootnoteOptions {
  readonly linkEl: Element;
  readonly currentDoc: Document;
  readonly currentSectionIndex: number | undefined;
  readonly book: EPUB;
  readonly resolvedHref: string;
  readonly navTarget: { readonly index: number; readonly anchor?: (doc: Document) => Element | Range | number | null };
}

/**
 * Resolves a clicked internal chapter link as a footnote or endnote if it matches
 * EPUB 3 `noteref`, ARIA `doc-noteref`, or target note semantics.
 *
 * Returns null for ordinary internal cross-references or unresolvable targets so the
 * caller can fall back to standard navigation via `rendererEl.goTo`.
 */
export async function resolveFootnoteFromLink(
  options: ResolveFootnoteOptions,
): Promise<FootnoteContent | null> {
  const { linkEl, currentDoc, currentSectionIndex, book, resolvedHref, navTarget } = options;

  const linkIsNoteref = isNoterefLink(linkEl);
  const fragmentId = extractFragmentId(resolvedHref);

  // Ordinary links without a fragment cannot target an individual footnote element
  if (!linkIsNoteref && fragmentId === null) {
    return null;
  }

  const isCrossChapter = currentSectionIndex === undefined || navTarget.index !== currentSectionIndex;

  let targetDoc: Document | null = null;
  if (!isCrossChapter) {
    targetDoc = currentDoc;
  } else {
    const targetSection = book.sections[navTarget.index];
    if (!targetSection || typeof targetSection.createDocument !== 'function') {
      return null;
    }
    try {
      targetDoc = await targetSection.createDocument();
    } catch {
      return null;
    }
  }

  if (!targetDoc) {
    return null;
  }

  const rawTarget = findTargetElementInDocument(targetDoc, fragmentId, navTarget.anchor);
  if (!rawTarget || isDisallowedFootnoteElement(rawTarget)) {
    return null;
  }

  const effectiveTarget = resolveEffectiveNoteContainer(rawTarget);
  if (isDisallowedFootnoteElement(effectiveTarget)) {
    return null;
  }
  if (!linkIsNoteref && !isFootnoteTarget(rawTarget) && !isFootnoteTarget(effectiveTarget)) {
    return null;
  }

  const backlinkTargetIds = collectBacklinkTargetIds(linkEl);
  const paragraphs = extractFootnoteParagraphs(effectiveTarget, backlinkTargetIds);
  if (paragraphs.length === 0) {
    return null;
  }

  return {
    label: formatFootnoteLabel(linkEl),
    paragraphs,
    isCrossChapter,
    ...(isCrossChapter ? { targetHref: resolvedHref } : {}),
    restoreFocus: createRestoreFocus(linkEl),
  };
}
