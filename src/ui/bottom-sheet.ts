/**
 * Modal bottom sheet container for narrow viewports (< 700px wide or short landscape).
 *
 * Hosts an existing side panel / settings view inside a `role="dialog"` `aria-modal="true"`
 * sheet with a visible drag handle, icon Expand/Collapse and Close buttons, swipe-down to close,
 * Tab focus trapping, and `inert` background management.
 */

import { createToolbarIcon } from './icons';

export interface BottomSheetOptions {
  readonly getBackgroundElements: () => readonly (HTMLElement | null | undefined)[];
  readonly onRequestClose: () => void;
}

export interface BottomSheet {
  readonly backdrop: HTMLDivElement;
  readonly root: HTMLDivElement;
  readonly handle: HTMLDivElement;
  readonly expandButton: HTMLButtonElement;
  readonly closeButton: HTMLButtonElement;
  readonly content: HTMLDivElement;
  isOpen(): boolean;
  isExpanded(): boolean;
  setExpanded(expanded: boolean): void;
  open(panelEl: HTMLElement, label: string, restoreHost: () => void): void;
  close(): void;
  focusFirstControl(): void;
  containsTarget(target: EventTarget | null): boolean;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function isVisibleFocusable(el: HTMLElement): boolean {
  if (el.hidden) {
    return false;
  }
  if (typeof el.closest === 'function' && el.closest('[hidden], [aria-hidden="true"], [inert]')) {
    return false;
  }
  if (typeof getComputedStyle === 'function') {
    try {
      for (let node: Element | null = el; node && node !== document.documentElement; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden') {
          return false;
        }
      }
    } catch {
      // Ignore synthetic DOM style errors
    }
  }
  return true;
}

function isLiveRegionElement(el: HTMLElement): boolean {
  if (typeof el.getAttribute !== 'function') {
    return false;
  }
  const role = el.getAttribute('role')?.trim().toLowerCase();
  if (role === 'status' || role === 'alert') {
    return true;
  }
  const ariaLive = el.getAttribute('aria-live')?.trim().toLowerCase();
  return ariaLive === 'polite' || ariaLive === 'assertive';
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function createBottomSheet(options: BottomSheetOptions): BottomSheet {
  let openState = false;
  let expandedState = false;
  let activeRestoreHost: (() => void) | null = null;
  const inertEntries: Array<{ readonly el: HTMLElement; readonly prevInert: boolean }> = [];

  const backdrop = document.createElement('div');
  backdrop.id = 'reader-bottom-sheet-backdrop';
  backdrop.className = 'bottom-sheet-backdrop';
  backdrop.setAttribute('aria-hidden', 'true');
  backdrop.hidden = true;

  const root = document.createElement('div');
  root.id = 'reader-bottom-sheet';
  root.className = 'bottom-sheet';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', 'Panel');
  root.tabIndex = -1;
  root.hidden = true;

  const chrome = document.createElement('div');
  chrome.className = 'bottom-sheet-chrome';

  const handle = document.createElement('div');
  handle.className = 'bottom-sheet-handle';
  handle.setAttribute('aria-hidden', 'true');

  const handleBar = document.createElement('span');
  handleBar.className = 'bottom-sheet-handle-bar';
  handle.append(handleBar);

  const actions = document.createElement('div');
  actions.className = 'bottom-sheet-actions';

  const expandButton = document.createElement('button');
  expandButton.id = 'bottom-sheet-expand';
  expandButton.type = 'button';
  expandButton.className = 'button bottom-sheet-expand';
  expandButton.setAttribute('aria-expanded', 'false');
  expandButton.setAttribute('aria-label', 'Expand sheet');
  expandButton.setAttribute('title', 'Expand sheet');
  expandButton.append(createToolbarIcon('chevron-up'));

  const closeButton = document.createElement('button');
  closeButton.id = 'bottom-sheet-close';
  closeButton.type = 'button';
  closeButton.className = 'button bottom-sheet-close';
  closeButton.setAttribute('aria-label', 'Close');
  closeButton.setAttribute('title', 'Close');
  closeButton.append(createToolbarIcon('close'));

  actions.append(expandButton, closeButton);
  chrome.append(handle, actions);

  const content = document.createElement('div');
  content.id = 'reader-bottom-sheet-content';
  content.className = 'bottom-sheet-content';

  root.append(chrome, content);

  const setExpanded = (expanded: boolean): void => {
    expandedState = expanded;
    root.classList.toggle('is-expanded', expanded);
    expandButton.setAttribute('aria-expanded', String(expanded));
    const expandLabel = expanded ? 'Half sheet height' : 'Expand sheet';
    expandButton.setAttribute('aria-label', expandLabel);
    expandButton.setAttribute('title', expandLabel);
    expandButton.replaceChildren(createToolbarIcon(expanded ? 'chevron-down' : 'chevron-up'));
  };

  expandButton.addEventListener('click', () => {
    setExpanded(!expandedState);
  });

  closeButton.addEventListener('click', () => {
    options.onRequestClose();
  });

  backdrop.addEventListener('click', () => {
    options.onRequestClose();
  });

  const applyBackgroundInert = (): void => {
    inertEntries.length = 0;
    for (const el of options.getBackgroundElements()) {
      if (!el || el === root || el === backdrop) {
        continue;
      }
      if (typeof el.contains === 'function' && el.contains(root)) {
        continue;
      }
      if (isLiveRegionElement(el)) {
        continue;
      }
      const prevInert = Boolean((el as HTMLElement & { inert?: boolean }).inert);
      inertEntries.push({ el, prevInert });
      (el as HTMLElement & { inert?: boolean }).inert = true;
      el.setAttribute('inert', '');
    }
  };

  const restoreBackgroundInert = (): void => {
    for (const entry of inertEntries) {
      (entry.el as HTMLElement & { inert?: boolean }).inert = entry.prevInert;
      if (!entry.prevInert) {
        entry.el.removeAttribute('inert');
      }
    }
    inertEntries.length = 0;
  };

  const getFocusableElements = (): HTMLElement[] => {
    if (typeof root.querySelectorAll !== 'function') {
      return [expandButton, closeButton];
    }
    return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isVisibleFocusable);
  };

  const DOCUMENT_POSITION_FOLLOWING = 4;

  const isBeforeInDom = (node: Element, reference: HTMLElement): boolean => {
    if (typeof node.compareDocumentPosition === 'function') {
      return (node.compareDocumentPosition(reference) & DOCUMENT_POSITION_FOLLOWING) !== 0;
    }
    return !(typeof content.contains === 'function' && content.contains(node as Node));
  };

  const isAfterInDom = (node: Element, reference: HTMLElement): boolean => {
    if (typeof reference.compareDocumentPosition === 'function') {
      return (reference.compareDocumentPosition(node) & DOCUMENT_POSITION_FOLLOWING) !== 0;
    }
    return (
      typeof content.contains === 'function' &&
      content.contains(node as Node) &&
      !content.contains(reference as Node)
    );
  };

  root.addEventListener('keydown', (event) => {
    if (!openState || event.key !== 'Tab') {
      return;
    }
    const focusables = getFocusableElements();
    if (focusables.length === 0) {
      event.preventDefault();
      root.focus();
      return;
    }
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const activeInsideRoot = Boolean(
      active && (active === root || (typeof root.contains === 'function' && root.contains(active as Node))),
    );
    const activeIsFocusable = Boolean(active && focusables.includes(active as HTMLElement));

    if (event.shiftKey) {
      if (
        active === first ||
        active === root ||
        !activeInsideRoot ||
        (!activeIsFocusable && active !== null && isBeforeInDom(active, first))
      ) {
        event.preventDefault();
        last.focus();
      }
    } else if (
      active === last ||
      !activeInsideRoot ||
      (!activeIsFocusable && active !== null && active !== root && isAfterInDom(active, last))
    ) {
      event.preventDefault();
      first.focus();
    }
  });

  root.addEventListener('focusin', (event) => {
    const target = event.target as HTMLElement | null;
    if (target && target !== root && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'nearest' });
    }
  });

  // Swipe down on the drag handle / chrome header to close, swipe up to expand
  let dragState: {
    readonly pointerId: number | null;
    readonly startY: number;
    readonly viaTouch: boolean;
  } | null = null;

  const isActionButton = (target: EventTarget | null): boolean => {
    if (!target || typeof target !== 'object') {
      return false;
    }
    const el = target as Element;
    return typeof el.closest === 'function' && Boolean(el.closest('button'));
  };

  const applyDragOffset = (dy: number): void => {
    if (prefersReducedMotion()) {
      return;
    }
    if (dy > 0) {
      root.style.transform = `translateY(${Math.round(dy)}px)`;
    } else {
      root.style.transform = '';
    }
  };

  const finishDrag = (dy: number): void => {
    root.classList.remove('is-dragging');
    root.style.transform = '';
    if (dy >= 72) {
      options.onRequestClose();
    } else if (dy <= -48 && !expandedState) {
      setExpanded(true);
    }
  };

  chrome.addEventListener('pointerdown', (rawEvent) => {
    const event = rawEvent as PointerEvent;
    if (!openState || isActionButton(event.target)) {
      return;
    }
    if (event.pointerType === 'mouse' && event.button !== 0) {
      return;
    }
    dragState = { pointerId: event.pointerId, startY: event.clientY, viaTouch: false };
    root.classList.add('is-dragging');
    if (typeof chrome.setPointerCapture === 'function') {
      try {
        chrome.setPointerCapture(event.pointerId);
      } catch {
        // Ignore synthetic pointer capture errors
      }
    }
  });

  chrome.addEventListener('pointermove', (rawEvent) => {
    const event = rawEvent as PointerEvent;
    if (!dragState || dragState.viaTouch || dragState.pointerId !== event.pointerId) {
      return;
    }
    applyDragOffset(event.clientY - dragState.startY);
  });

  chrome.addEventListener('pointerup', (rawEvent) => {
    const event = rawEvent as PointerEvent;
    if (!dragState || dragState.viaTouch || dragState.pointerId !== event.pointerId) {
      return;
    }
    const dy = event.clientY - dragState.startY;
    dragState = null;
    finishDrag(dy);
  });

  chrome.addEventListener('pointercancel', () => {
    if (!dragState || dragState.viaTouch) {
      return;
    }
    dragState = null;
    root.classList.remove('is-dragging');
    root.style.transform = '';
  });

  // Fallback for synthetic TouchEvent tests
  chrome.addEventListener('touchstart', (rawEvent) => {
    const event = rawEvent as TouchEvent;
    if (!openState || dragState !== null || isActionButton(event.target)) {
      return;
    }
    const touch = event.touches?.[0];
    if (!touch) {
      return;
    }
    dragState = { pointerId: null, startY: touch.clientY, viaTouch: true };
    root.classList.add('is-dragging');
  });

  chrome.addEventListener('touchmove', (rawEvent) => {
    const event = rawEvent as TouchEvent;
    if (!dragState || !dragState.viaTouch) {
      return;
    }
    const touch = event.touches?.[0];
    if (!touch) {
      return;
    }
    applyDragOffset(touch.clientY - dragState.startY);
  });

  chrome.addEventListener('touchend', (rawEvent) => {
    const event = rawEvent as TouchEvent;
    if (!dragState || !dragState.viaTouch) {
      return;
    }
    const touch = event.changedTouches?.[0];
    const dy = touch ? touch.clientY - dragState.startY : 0;
    dragState = null;
    finishDrag(dy);
  });

  const close = (): void => {
    if (!openState) {
      return;
    }
    openState = false;
    dragState = null;
    root.classList.remove('is-dragging');
    root.style.transform = '';
    setExpanded(false);
    restoreBackgroundInert();
    backdrop.hidden = true;
    root.hidden = true;
    const restore = activeRestoreHost;
    activeRestoreHost = null;
    restore?.();
  };

  const open = (panelEl: HTMLElement, label: string, restoreHost: () => void): void => {
    if (openState) {
      const previousRestore = activeRestoreHost;
      activeRestoreHost = null;
      previousRestore?.();
    } else {
      applyBackgroundInert();
    }
    openState = true;
    activeRestoreHost = restoreHost;
    setExpanded(false);
    root.setAttribute('aria-label', label);
    content.replaceChildren(panelEl);
    backdrop.hidden = false;
    root.hidden = false;
    content.scrollTop = 0;
  };

  const focusFirstControl = (): void => {
    if (!openState) {
      return;
    }
    const focusables = getFocusableElements();
    const target = focusables[0];
    if (target) {
      target.focus();
    } else {
      root.focus();
    }
  };

  return {
    backdrop,
    root,
    handle,
    expandButton,
    closeButton,
    content,
    isOpen: () => openState,
    isExpanded: () => expandedState,
    setExpanded,
    open,
    close,
    focusFirstControl,
    containsTarget(target: EventTarget | null): boolean {
      if (target === root || target === backdrop) {
        return true;
      }
      return typeof Node !== 'undefined' && target instanceof Node
        ? root.contains(target) || backdrop.contains(target)
        : false;
    },
  };
}
