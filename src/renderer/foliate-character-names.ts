import type { CharacterNameActivateHandler, CharacterNameTarget } from './contract';
import { getTagNameLower, isNonContentElement } from './non-content-tags';

export const CHARACTER_NAME_ATTR = 'data-katha-character-name';
export const CHARACTER_ID_ATTR = 'data-katha-character-id';
export const CHARACTER_NAME_SELECTOR = `[${CHARACTER_NAME_ATTR}="true"]`;
export const CHARACTER_NAME_DESCRIPTION = "Open Who's who card";

const NODE_TYPE_ELEMENT = 1;
const NODE_TYPE_TEXT = 3;
const XHTML_NS = 'http://www.w3.org/1999/xhtml';

/**
 * Element tag names whose subtrees must never be annotated with inline character
 * name controls so EPUB navigation, footnotes, headings, interactive controls,
 * ruby annotations, and code blocks preserve their original semantics.
 */
const SKIPPED_ANCESTOR_TAGS: ReadonlySet<string> = new Set([
  // Links and interactive controls
  'a',
  'area',
  'button',
  'input',
  'select',
  'textarea',
  'summary',
  'label',
  'option',
  'optgroup',
  'audio',
  'video',
  'canvas',
  // Headings
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  // Code / preformatted / ruby / math / svg
  'code',
  'pre',
  'kbd',
  'samp',
  'var',
  'rt',
  'rp',
  'svg',
  'math',
]);

const SKIPPED_ROLES: ReadonlySet<string> = new Set([
  'button',
  'link',
  'heading',
  'menuitem',
  'option',
  'tab',
  'textbox',
  'checkbox',
  'radio',
  'switch',
  'slider',
  'spinbutton',
  'combobox',
]);

const BARE_HONORIFICS: ReadonlySet<string> = new Set([
  'mr',
  'mrs',
  'ms',
  'miss',
  'dr',
  'doctor',
  'prof',
  'professor',
  'sir',
  'lady',
  'lord',
  'capt',
  'captain',
  'col',
  'colonel',
  'maj',
  'major',
  'gen',
  'general',
  'lt',
  'lieutenant',
  'sgt',
  'sergeant',
  'rev',
  'reverend',
  'father',
  'mother',
  'brother',
  'sister',
  'squire',
  'king',
  'queen',
  'prince',
  'princess',
  'duke',
  'duchess',
  'count',
  'baron',
  'the',
]);

interface CompiledNameMatcher {
  readonly regex: RegExp;
  readonly idBySurfaceKey: ReadonlyMap<string, string>;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeSurfaceKey(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function buildCharactersSignature(characters: readonly CharacterNameTarget[]): string {
  if (characters.length === 0) {
    return '';
  }
  return characters
    .map((ch) => `${ch.id}:${ch.mainName}:${ch.aliases.join('\u001f')}`)
    .join('\u001e');
}

function compileCharacterNameMatcher(
  characters: readonly CharacterNameTarget[],
): CompiledNameMatcher | null {
  if (characters.length === 0) {
    return null;
  }

  const idBySurfaceKey = new Map<string, string>();
  const surfaceVariants: string[] = [];
  const seenVariant = new Set<string>();

  const registerSurface = (rawSurface: string, characterId: string): void => {
    const collapsed = rawSurface.trim().replace(/\s+/g, ' ');
    if (collapsed.length < 2) {
      return;
    }
    const strippedHonorificCheck = collapsed.replace(/\./g, '').toLowerCase();
    if (BARE_HONORIFICS.has(strippedHonorificCheck)) {
      return;
    }
    const key = normalizeSurfaceKey(collapsed);
    if (!idBySurfaceKey.has(key)) {
      idBySurfaceKey.set(key, characterId);
    }

    // Match exact capitalization as discovered and ALL-CAPS variants so common
    // lowercase English words (e.g. "will", "may", "long") are not falsely wrapped.
    if (!seenVariant.has(collapsed)) {
      seenVariant.add(collapsed);
      surfaceVariants.push(collapsed);
    }
    const upper = collapsed.toUpperCase();
    if (upper !== collapsed && !seenVariant.has(upper)) {
      seenVariant.add(upper);
      surfaceVariants.push(upper);
    }
  };

  for (const ch of characters) {
    registerSurface(ch.mainName, ch.id);
    for (const alias of ch.aliases) {
      registerSurface(alias, ch.id);
    }
  }

  if (surfaceVariants.length === 0) {
    return null;
  }

  // Sort longest surface first so multi-word names ("Jim Hawkins") win over partial aliases ("Hawkins")
  surfaceVariants.sort((a, b) => b.length - a.length || a.localeCompare(b));

  const alternatives = surfaceVariants.map((surface) =>
    escapeRegExp(surface).replace(/\s+/g, '\\s+'),
  );
  const pattern = `(?<![\\p{L}\\p{N}_])(?:${alternatives.join('|')})(?![\\p{L}\\p{N}_])`;
  return {
    regex: new RegExp(pattern, 'gu'),
    idBySurfaceKey,
  };
}

function shouldSkipElement(node: Node): boolean {
  if (node.nodeType !== NODE_TYPE_ELEMENT) {
    return false;
  }
  if (isNonContentElement(node)) {
    return true;
  }
  const el = node as Element;
  const tag = getTagNameLower(el);
  if (SKIPPED_ANCESTOR_TAGS.has(tag)) {
    return true;
  }
  if (typeof el.namespaceURI === 'string' && el.namespaceURI !== XHTML_NS) {
    return true;
  }
  if (typeof el.hasAttribute === 'function') {
    if (
      el.hasAttribute(CHARACTER_NAME_ATTR) ||
      el.hasAttribute('data-katha-read-aloud') ||
      el.hasAttribute('data-katha-read-aloud-word') ||
      el.hasAttribute('tabindex') ||
      el.hasAttribute('contenteditable')
    ) {
      return true;
    }
  }
  if (typeof el.getAttribute === 'function') {
    const role = el.getAttribute('role');
    if (role) {
      for (const token of role.trim().toLowerCase().split(/\s+/)) {
        if (SKIPPED_ROLES.has(token)) {
          return true;
        }
      }
    }
  }
  return false;
}

function collectAnnotatableTextNodes(root: Node): Text[] {
  const result: Text[] = [];
  const visit = (node: Node): void => {
    if (node.nodeType === NODE_TYPE_TEXT) {
      const value = node.nodeValue ?? '';
      if (value.trim().length >= 2) {
        result.push(node as Text);
      }
      return;
    }
    if (node.nodeType !== NODE_TYPE_ELEMENT) {
      return;
    }
    if (shouldSkipElement(node)) {
      return;
    }
    const children = node.childNodes;
    if (!children) {
      return;
    }
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child) {
        visit(child);
      }
    }
  };
  visit(root);
  return result;
}

function normalizeActiveCharacterId(characterId: string | null | undefined): string | null {
  if (typeof characterId !== 'string') {
    return null;
  }
  const trimmed = characterId.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Creates the inline control for one character name. It is a `<span role="button">`
 * rather than a `<button>` because browsers lay a `<button>` out as an atomic
 * inline-block that cannot break across lines, which tore multi-word names out
 * of the paragraph's line boxes. A span wraps exactly like
 * the surrounding text; keyboard activation is handled by the controller.
 */
function createCharacterNameButton(
  doc: Document,
  characterId: string,
  surfaceText: string,
  activeCharacterId: string | null = null,
): HTMLElement {
  const button =
    typeof doc.createElementNS === 'function'
      ? (doc.createElementNS(XHTML_NS, 'span') as HTMLElement)
      : doc.createElement('span');
  button.setAttribute('role', 'button');
  button.setAttribute('tabindex', '0');
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-description', CHARACTER_NAME_DESCRIPTION);
  button.setAttribute('aria-expanded', activeCharacterId === characterId ? 'true' : 'false');
  button.setAttribute(CHARACTER_NAME_ATTR, 'true');
  button.setAttribute(CHARACTER_ID_ATTR, characterId);
  button.textContent = surfaceText;
  return button;
}

/**
 * Synchronizes `aria-expanded` across all annotated character name buttons in `doc`
 * so buttons matching `activeCharacterId` expose `"true"` and all others expose `"false"`.
 */
export function syncActiveCharacterInDocument(doc: Document, activeCharacterId: string | null): void {
  if (typeof doc.querySelectorAll !== 'function') {
    return;
  }
  const normalized = normalizeActiveCharacterId(activeCharacterId);
  const buttons = doc.querySelectorAll(CHARACTER_NAME_SELECTOR);
  for (let i = 0; i < buttons.length; i += 1) {
    const button = buttons[i];
    if (!button || typeof button.setAttribute !== 'function') {
      continue;
    }
    const buttonId = button.getAttribute(CHARACTER_ID_ATTR)?.trim() ?? '';
    button.setAttribute('aria-expanded', normalized !== null && buttonId === normalized ? 'true' : 'false');
  }
}

/**
 * Unwraps all Katha-injected character name buttons in `doc`, restoring plain
 * normalized text nodes.
 */
export function unwrapCharacterNamesInDocument(doc: Document): number {
  if (typeof doc.querySelectorAll !== 'function') {
    return 0;
  }
  const buttons = Array.from(doc.querySelectorAll(CHARACTER_NAME_SELECTOR));
  if (buttons.length === 0) {
    return 0;
  }
  const parentsToNormalize = new Set<Node>();
  for (const button of buttons) {
    const parent = button.parentNode;
    if (!parent) {
      continue;
    }
    while (button.firstChild) {
      parent.insertBefore(button.firstChild, button);
    }
    parent.removeChild(button);
    parentsToNormalize.add(parent);
  }
  for (const parent of parentsToNormalize) {
    if (typeof (parent as { normalize?: () => void }).normalize === 'function') {
      parent.normalize();
    }
  }
  return buttons.length;
}

function isDocumentConnected(doc: Document): boolean {
  try {
    if (doc.body?.isConnected === false) {
      return false;
    }
    if (doc.defaultView?.frameElement?.isConnected === false) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function findCharacterButtonOccurrenceIndex(
  doc: Document,
  targetButton: Element,
  characterId: string,
): number {
  if (typeof doc.querySelectorAll !== 'function') {
    return 0;
  }
  const existing = Array.from(doc.querySelectorAll(CHARACTER_NAME_SELECTOR));
  let occurrence = 0;
  for (const btn of existing) {
    if (btn === targetButton) {
      return occurrence;
    }
    if ((btn.getAttribute(CHARACTER_ID_ATTR)?.trim() ?? '') === characterId) {
      occurrence += 1;
    }
  }
  return 0;
}

function focusElementWithoutScroll(element: Element): boolean {
  const focusable = element as Element & { focus?: (options?: FocusOptions) => void };
  if (typeof focusable.focus !== 'function') {
    return false;
  }
  try {
    focusable.focus({ preventScroll: true });
    return true;
  } catch {
    try {
      focusable.focus();
      return true;
    } catch {
      return false;
    }
  }
}

function createCharacterRestoreFocus(
  doc: Document,
  button: Element,
  characterId: string,
): () => boolean {
  const occurrenceIndex = findCharacterButtonOccurrenceIndex(doc, button, characterId);
  return (): boolean => {
    if (!isDocumentConnected(doc)) {
      return false;
    }
    if (button.isConnected) {
      return focusElementWithoutScroll(button);
    }
    if (typeof doc.querySelectorAll !== 'function') {
      return false;
    }
    const candidates = Array.from(doc.querySelectorAll(CHARACTER_NAME_SELECTOR)).filter(
      (el) =>
        el.isConnected !== false &&
        (el.getAttribute(CHARACTER_ID_ATTR)?.trim() ?? '') === characterId,
    );
    if (candidates.length === 0) {
      return false;
    }
    const target = candidates[Math.min(occurrenceIndex, candidates.length - 1)]!;
    return focusElementWithoutScroll(target);
  };
}

/**
 * Annotates matched character names in `doc` as inline `<span role="button">`
 * controls strictly for characters in `characters`, skipping links, headings,
 * interactive controls, and non-content elements.
 */
export function annotateCharacterNamesInDocument(
  doc: Document,
  characters: readonly CharacterNameTarget[],
  activeCharacterId: string | null = null,
): number {
  const normalizedActiveId = normalizeActiveCharacterId(activeCharacterId);
  let focusedCharacter: { readonly id: string; readonly occurrence: number } | null = null;
  const activeEl = doc.activeElement;
  if (
    activeEl &&
    typeof activeEl.getAttribute === 'function' &&
    activeEl.getAttribute(CHARACTER_NAME_ATTR) === 'true'
  ) {
    const activeId = activeEl.getAttribute(CHARACTER_ID_ATTR)?.trim() ?? '';
    if (activeId.length > 0 && typeof doc.querySelectorAll === 'function') {
      const existing = Array.from(doc.querySelectorAll(CHARACTER_NAME_SELECTOR));
      if (existing.includes(activeEl)) {
        focusedCharacter = {
          id: activeId,
          occurrence: findCharacterButtonOccurrenceIndex(doc, activeEl, activeId),
        };
      }
    }
  }

  unwrapCharacterNamesInDocument(doc);

  const body = doc.body;
  if (!body || characters.length === 0) {
    return 0;
  }
  const matcher = compileCharacterNameMatcher(characters);
  if (!matcher) {
    return 0;
  }

  const textNodes = collectAnnotatableTextNodes(body);
  let createdCount = 0;
  let seenFocusedIdCount = 0;
  let buttonToRefocus: HTMLElement | null = null;

  for (const textNode of textNodes) {
    const parent = textNode.parentNode;
    const text = textNode.nodeValue ?? '';
    if (!parent || text.length < 2) {
      continue;
    }

    matcher.regex.lastIndex = 0;
    const matches: Array<{ readonly start: number; readonly end: number; readonly surface: string; readonly id: string }> = [];
    let match: RegExpExecArray | null;
    while ((match = matcher.regex.exec(text)) !== null) {
      const surface = match[0];
      const characterId = matcher.idBySurfaceKey.get(normalizeSurfaceKey(surface));
      if (characterId) {
        matches.push({
          start: match.index,
          end: match.index + surface.length,
          surface,
          id: characterId,
        });
      }
      if (surface.length === 0) {
        matcher.regex.lastIndex += 1;
      }
    }

    if (matches.length === 0) {
      continue;
    }

    const fragment = doc.createDocumentFragment();
    let cursor = 0;
    for (const m of matches) {
      if (m.start > cursor) {
        fragment.appendChild(doc.createTextNode(text.slice(cursor, m.start)));
      }
      const btn = createCharacterNameButton(doc, m.id, m.surface, normalizedActiveId);
      if (focusedCharacter && m.id === focusedCharacter.id) {
        if (seenFocusedIdCount === focusedCharacter.occurrence) {
          buttonToRefocus = btn;
        }
        seenFocusedIdCount += 1;
      }
      fragment.appendChild(btn);
      createdCount += 1;
      cursor = m.end;
    }
    if (cursor < text.length) {
      fragment.appendChild(doc.createTextNode(text.slice(cursor)));
    }
    parent.replaceChild(fragment, textNode);
  }

  if (buttonToRefocus && typeof buttonToRefocus.focus === 'function') {
    try {
      buttonToRefocus.focus({ preventScroll: true });
    } catch {
      buttonToRefocus.focus();
    }
  }

  return createdCount;
}

function resolveClickElement(target: EventTarget | null, doc: Document): Element | null {
  if (target !== null && typeof target === 'object') {
    const viewElement = doc.defaultView?.Element;
    if (typeof viewElement === 'function' && target instanceof viewElement) {
      return target;
    }
    if ('nodeType' in target && (target as Node).nodeType === NODE_TYPE_ELEMENT) {
      return target as Element;
    }
    if ('parentElement' in target) {
      const parent = (target as { parentElement?: EventTarget | null }).parentElement ?? null;
      if (parent && typeof parent === 'object' && 'nodeType' in parent && (parent as Node).nodeType === NODE_TYPE_ELEMENT) {
        return parent as Element;
      }
    }
  }
  return null;
}

function hasActiveNonCollapsedSelection(doc: Document): boolean {
  try {
    const selection = doc.getSelection?.() ?? doc.defaultView?.getSelection?.() ?? null;
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      return false;
    }
    return selection.toString().trim().length > 0;
  } catch {
    return false;
  }
}

export interface CharacterNamesControllerOptions {
  readonly onCharacterNameActivate?: CharacterNameActivateHandler;
  readonly isClosed: () => boolean;
}

export interface CharacterNamesController {
  handleDocumentLoaded(doc: Document, sectionIndex: number | undefined): void;
  setCharacterNames(characters: readonly CharacterNameTarget[]): void;
  setActiveCharacterId(characterId: string | null): void;
  destroy(): void;
}

export function createCharacterNamesController(
  options: CharacterNamesControllerOptions,
): CharacterNamesController {
  const { onCharacterNameActivate, isClosed } = options;
  let currentCharacters: readonly CharacterNameTarget[] = [];
  let currentSignature = '';
  let activeCharacterId: string | null = null;

  const loadedDocs = new Map<number, Document>();
  const docSignatures = new WeakMap<Document, string>();
  const attachedDocs = new WeakSet<Document>();
  let pendingClickTimer: ReturnType<typeof setTimeout> | null = null;

  const clearPendingClick = (): void => {
    if (pendingClickTimer !== null) {
      clearTimeout(pendingClickTimer);
      pendingClickTimer = null;
    }
  };

  const attachDelegatedListener = (doc: Document): void => {
    if (attachedDocs.has(doc) || typeof doc.addEventListener !== 'function') {
      return;
    }
    attachedDocs.add(doc);
    doc.addEventListener('click', (event) => {
      if (isClosed() || !onCharacterNameActivate) {
        clearPendingClick();
        return;
      }
      const element = resolveClickElement(event.target, doc);
      if (!element || typeof element.closest !== 'function') {
        clearPendingClick();
        return;
      }
      const button = element.closest(CHARACTER_NAME_SELECTOR);
      if (!button) {
        clearPendingClick();
        return;
      }
      const clickDetail =
        'detail' in event && typeof (event as MouseEvent).detail === 'number'
          ? (event as MouseEvent).detail
          : 0;
      if (clickDetail >= 2) {
        // Double-/triple-click selects words for highlighting or selection-based
        // Who's who lookup; cancel any pending single-click activation so the
        // side panel does not shift the viewport mid-selection.
        clearPendingClick();
        return;
      }
      // Do not hijack drag-selections or double-click text selections so passage
      // highlighting and selection-based lookup continue to work cleanly.
      if (hasActiveNonCollapsedSelection(doc)) {
        clearPendingClick();
        return;
      }
      const characterId = button.getAttribute(CHARACTER_ID_ATTR)?.trim() ?? '';
      const surfaceText = (button.textContent ?? '').trim();
      if (characterId.length === 0 || surfaceText.length === 0) {
        clearPendingClick();
        return;
      }
      event.preventDefault();
      event.stopPropagation();

      const restoreFocus = createCharacterRestoreFocus(doc, button, characterId);
      const activate = (): void => {
        if (isClosed() || hasActiveNonCollapsedSelection(doc)) {
          return;
        }
        onCharacterNameActivate({
          characterId,
          surfaceText,
          restoreFocus,
        });
      };

      clearPendingClick();
      if (clickDetail === 1) {
        // Defer pointer single-click briefly to distinguish from a double-click
        // text selection; keyboard activation (detail === 0) runs immediately.
        pendingClickTimer = setTimeout(() => {
          pendingClickTimer = null;
          activate();
        }, 180);
      } else {
        activate();
      }
    });
    // A <span role="button"> has no native keyboard activation, so Enter and Space
    // open Who's who the way a <button> would. Capture phase runs before the
    // reader's scroll and shortcut routing, and preventDefault stops Space from
    // scrolling and the key from turning the page.
    doc.addEventListener(
      'keydown',
      (event) => {
        const key = (event as KeyboardEvent).key;
        if (key !== 'Enter' && key !== ' ' && key !== 'Spacebar') {
          return;
        }
        const keyEvent = event as KeyboardEvent;
        if (keyEvent.altKey || keyEvent.ctrlKey || keyEvent.metaKey || keyEvent.shiftKey) {
          return;
        }
        const element = resolveClickElement(event.target, doc);
        if (!element || typeof element.closest !== 'function') {
          return;
        }
        const button = element.closest(CHARACTER_NAME_SELECTOR);
        if (!button) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (keyEvent.repeat || isClosed() || !onCharacterNameActivate) {
          return;
        }
        const characterId = button.getAttribute(CHARACTER_ID_ATTR)?.trim() ?? '';
        const surfaceText = (button.textContent ?? '').trim();
        if (characterId.length === 0 || surfaceText.length === 0) {
          return;
        }
        clearPendingClick();
        onCharacterNameActivate({
          characterId,
          surfaceText,
          restoreFocus: createCharacterRestoreFocus(doc, button, characterId),
        });
      },
      true,
    );
  };

  const pruneDisconnectedDocs = (): void => {
    for (const [sectionIndex, doc] of loadedDocs.entries()) {
      if (!isDocumentConnected(doc)) {
        loadedDocs.delete(sectionIndex);
      }
    }
  };

  const syncDocument = (doc: Document): void => {
    if (isClosed() || !isDocumentConnected(doc)) {
      return;
    }
    attachDelegatedListener(doc);
    const previousSignature = docSignatures.get(doc) ?? '';
    if (previousSignature === currentSignature) {
      syncActiveCharacterInDocument(doc, activeCharacterId);
      return;
    }
    annotateCharacterNamesInDocument(doc, currentCharacters, activeCharacterId);
    docSignatures.set(doc, currentSignature);
  };

  const handleDocumentLoaded = (doc: Document, sectionIndex: number | undefined): void => {
    if (isClosed()) {
      return;
    }
    pruneDisconnectedDocs();
    if (!isDocumentConnected(doc)) {
      return;
    }
    if (sectionIndex !== undefined && Number.isInteger(sectionIndex)) {
      loadedDocs.set(sectionIndex, doc);
    }
    syncDocument(doc);
  };

  const setCharacterNames = (characters: readonly CharacterNameTarget[]): void => {
    if (isClosed()) {
      return;
    }
    const nextSignature = buildCharactersSignature(characters);
    currentCharacters = characters;
    currentSignature = nextSignature;
    pruneDisconnectedDocs();
    for (const doc of loadedDocs.values()) {
      syncDocument(doc);
    }
  };

  const setActiveCharacterId = (characterId: string | null): void => {
    if (isClosed()) {
      return;
    }
    activeCharacterId = normalizeActiveCharacterId(characterId);
    pruneDisconnectedDocs();
    for (const doc of loadedDocs.values()) {
      try {
        syncActiveCharacterInDocument(doc, activeCharacterId);
      } catch {
        // Ignore updates on detached iframe documents
      }
    }
  };

  const destroy = (): void => {
    clearPendingClick();
    for (const doc of loadedDocs.values()) {
      try {
        unwrapCharacterNamesInDocument(doc);
      } catch {
        // Ignore cleanup errors on detached iframe documents
      }
    }
    loadedDocs.clear();
    currentCharacters = [];
    currentSignature = '';
    activeCharacterId = null;
  };

  return {
    handleDocumentLoaded,
    setCharacterNames,
    setActiveCharacterId,
    destroy,
  };
}
