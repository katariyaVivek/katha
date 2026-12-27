/**
 * Tracks `window.visualViewport` resize and scroll events so bottom sheets and
 * form controls (such as Search and AI API key inputs) stay visible above an
 * on-screen mobile keyboard.
 */

export interface VisualViewportSyncOptions {
  readonly root?: HTMLElement;
  readonly getActiveContainer?: () => HTMLElement | null;
}

export interface VisualViewportSync {
  sync(): void;
  destroy(): void;
}

function isTextInputElement(el: Element | null): el is HTMLElement {
  if (!el || typeof el !== 'object' || !('tagName' in el)) {
    return false;
  }
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA') {
    return true;
  }
  if (tag === 'INPUT') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    return type !== 'checkbox' && type !== 'radio' && type !== 'button' && type !== 'submit' && type !== 'reset';
  }
  return (el as HTMLElement).isContentEditable === true;
}

export function bindVisualViewportSync(options: VisualViewportSyncOptions = {}): VisualViewportSync {
  const rootEl =
    options.root ?? (typeof document !== 'undefined' ? document.documentElement : null);

  const sync = (): void => {
    if (!rootEl || typeof window === 'undefined') {
      return;
    }
    const vv = window.visualViewport;
    if (!vv) {
      rootEl.style.removeProperty('--visual-viewport-height');
      rootEl.style.removeProperty('--keyboard-inset-bottom');
      return;
    }

    const viewportHeight = Math.max(0, Math.round(vv.height));
    const layoutHeight = typeof window.innerHeight === 'number' ? window.innerHeight : viewportHeight;
    const keyboardInset = Math.max(0, Math.round(layoutHeight - vv.height - vv.offsetTop));

    rootEl.style.setProperty('--visual-viewport-height', `${viewportHeight}px`);
    rootEl.style.setProperty('--keyboard-inset-bottom', `${keyboardInset}px`);

    if (keyboardInset > 0 && typeof document !== 'undefined') {
      const active = document.activeElement;
      const container = options.getActiveContainer?.() ?? null;
      if (
        isTextInputElement(active) &&
        (!container || (typeof container.contains === 'function' && container.contains(active))) &&
        typeof active.scrollIntoView === 'function'
      ) {
        active.scrollIntoView({ block: 'nearest' });
      }
    }
  };

  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  if (vv && typeof vv.addEventListener === 'function') {
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
  }
  sync();

  return {
    sync,
    destroy(): void {
      if (vv && typeof vv.removeEventListener === 'function') {
        vv.removeEventListener('resize', sync);
        vv.removeEventListener('scroll', sync);
      }
      if (rootEl) {
        rootEl.style.removeProperty('--visual-viewport-height');
        rootEl.style.removeProperty('--keyboard-inset-bottom');
      }
    },
  };
}
