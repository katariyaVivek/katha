/**
 * Shared Tab focus-trap helper for modal reader dialogs (`role="dialog"`, `aria-modal="true"`).
 *
 * Queries visible focusable descendants live on every `Tab` press so dynamically hidden
 * controls (such as `#footnote-go-to-button` or `#illustration-delete-button`) are excluded.
 */

export const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export function isVisibleFocusable(el: HTMLElement): boolean {
  if (el.hidden) {
    return false;
  }
  if ('disabled' in el && Boolean((el as HTMLButtonElement).disabled)) {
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

export function getVisibleFocusableElements(root: HTMLElement): HTMLElement[] {
  if (typeof root.querySelectorAll !== 'function') {
    return [];
  }
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isVisibleFocusable);
}

/**
 * Attaches a `keydown` handler on `root` that wraps `Tab` from the last visible focusable
 * descendant to the first, and wraps `Shift+Tab` from `root` or the first visible focusable
 * descendant to the last while `!root.hidden`. If no visible focusable descendants exist,
 * `Tab` keeps focus on `root`.
 */
export function attachDialogFocusTrap(root: HTMLElement): void {
  root.addEventListener('keydown', (event) => {
    if (root.hidden || event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }

    const focusables = getVisibleFocusableElements(root);
    if (focusables.length === 0) {
      event.preventDefault();
      root.focus();
      return;
    }

    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const active = typeof document !== 'undefined' ? document.activeElement : null;

    if (event.shiftKey) {
      if (active === first || active === root || !focusables.includes(active as HTMLElement)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || (active !== root && !focusables.includes(active as HTMLElement))) {
      event.preventDefault();
      first.focus();
    }
  });
}
