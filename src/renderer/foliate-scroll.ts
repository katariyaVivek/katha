import type { ReadingLayout, ScrollDirection, ScrollEdge, ScrollOptions } from './contract';
import type { FoliateRendererElement } from './foliate-lifecycle';
import type { Paginator } from './vendor/foliate-js/paginator.js';

const KEYBOARD_SCROLL_STEP_PX = 60;

const EDITABLE_OR_BUTTON_SELECTOR = [
  'input',
  'textarea',
  'select',
  'button',
  'summary',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
  '[role="searchbox"]',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="spinbutton"]',
  '[role="slider"]',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="menuitem"]',
  '[role="tab"]',
].join(', ');

export function isElementNode(target: EventTarget | null): target is Element {
  return (
    target !== null &&
    typeof target === 'object' &&
    'nodeType' in target &&
    (target as { nodeType?: unknown }).nodeType === 1
  );
}

function isInteractiveScrollConsumer(target: EventTarget | null): boolean {
  if (!isElementNode(target)) {
    return false;
  }
  const htmlTarget = target as HTMLElement;
  if (htmlTarget.isContentEditable === true) {
    return true;
  }
  const tag = (target.tagName ?? '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'SUMMARY') {
    return true;
  }
  if (typeof target.closest === 'function' && target.closest(EDITABLE_OR_BUTTON_SELECTOR) !== null) {
    return true;
  }
  return false;
}

export interface ScrollControllerOptions {
  readonly getRendererEl: () => FoliateRendererElement | null;
  readonly isClosed: () => boolean;
  readonly isFixedLayout: boolean | (() => boolean);
  readonly getActiveLayout: () => ReadingLayout;
  readonly assertOpen: () => void;
}

export interface ScrollController {
  scrollBy(delta: number, scrollOptions?: ScrollOptions): boolean;
  scrollPage(direction: ScrollDirection, scrollOptions?: ScrollOptions): boolean;
  scrollToEdge(edge: ScrollEdge, scrollOptions?: ScrollOptions): boolean;
  handleScrollKeydown(event: KeyboardEvent): void;
  attachContainerKeydown(container: HTMLElement): (() => void) | null;
}

export function createScrollController(options: ScrollControllerOptions): ScrollController {
  const { getRendererEl, isClosed, isFixedLayout, getActiveLayout, assertOpen } = options;

  const isCurrentSectionFixed = (): boolean =>
    typeof isFixedLayout === 'function' ? isFixedLayout() : isFixedLayout;

  const runPaginatorScroll = (scrollParams: {
    readonly delta?: number;
    readonly page?: number;
    readonly edge?: ScrollEdge;
    readonly instant?: boolean;
  }): boolean => {
    const rendererEl = getRendererEl();
    if (isClosed() || isCurrentSectionFixed() || getActiveLayout() !== 'scrolled' || !rendererEl) {
      return false;
    }
    const paginator = rendererEl as Paginator;
    if (typeof paginator.scrollContent !== 'function') {
      return false;
    }
    return paginator.scrollContent(scrollParams);
  };

  const scrollBy = (delta: number, scrollOptions?: ScrollOptions): boolean => {
    assertOpen();
    if (!Number.isFinite(delta) || delta === 0) {
      return false;
    }
    return runPaginatorScroll({
      delta,
      ...(scrollOptions?.instant !== undefined ? { instant: scrollOptions.instant } : {}),
    });
  };

  const scrollPage = (direction: ScrollDirection, scrollOptions?: ScrollOptions): boolean => {
    assertOpen();
    return runPaginatorScroll({
      page: direction === 'forward' ? 1 : -1,
      ...(scrollOptions?.instant !== undefined ? { instant: scrollOptions.instant } : {}),
    });
  };

  const scrollToEdge = (edge: ScrollEdge, scrollOptions?: ScrollOptions): boolean => {
    assertOpen();
    return runPaginatorScroll({
      edge,
      ...(scrollOptions?.instant !== undefined ? { instant: scrollOptions.instant } : {}),
    });
  };

  const handleScrollKeydown = (event: KeyboardEvent): void => {
    if (isClosed() || isCurrentSectionFixed() || getActiveLayout() !== 'scrolled') {
      return;
    }
    if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) {
      return;
    }
    if (isInteractiveScrollConsumer(event.target)) {
      return;
    }

    const key = event.key;
    let handled = false;
    if (key === ' ' || key === 'Spacebar') {
      handled = scrollPage(event.shiftKey ? 'backward' : 'forward');
    } else if (!event.shiftKey) {
      if (key === 'PageDown') {
        handled = scrollPage('forward');
      } else if (key === 'PageUp') {
        handled = scrollPage('backward');
      } else if (key === 'ArrowDown') {
        handled = scrollBy(KEYBOARD_SCROLL_STEP_PX);
      } else if (key === 'ArrowUp') {
        handled = scrollBy(-KEYBOARD_SCROLL_STEP_PX);
      } else if (key === 'Home') {
        handled = scrollToEdge('start');
      } else if (key === 'End') {
        handled = scrollToEdge('end');
      }
    }

    if (handled) {
      event.preventDefault();
    }
  };

  const attachContainerKeydown = (container: HTMLElement): (() => void) | null => {
    if (typeof container.addEventListener !== 'function') {
      return null;
    }
    container.addEventListener('keydown', handleScrollKeydown);
    return () => {
      if (typeof container.removeEventListener === 'function') {
        container.removeEventListener('keydown', handleScrollKeydown);
      }
    };
  };

  return {
    scrollBy,
    scrollPage,
    scrollToEdge,
    handleScrollKeydown,
    attachContainerKeydown,
  };
}
