import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBottomSheet } from './bottom-sheet';

interface StubElement {
  readonly nodeType: 1;
  readonly tagName: string;
  id: string;
  type: string;
  className: string;
  textContent: string;
  hidden: boolean;
  inert: boolean;
  tabIndex: number;
  scrollTop: number;
  readonly style: Record<string, string>;
  readonly classList: {
    toggle(name: string, force?: boolean): boolean;
    add(name: string): void;
    remove(name: string): void;
    contains(name: string): boolean;
  };
  readonly attributes: Record<string, string>;
  readonly children: StubElement[];
  readonly listeners: Map<string, Array<(event: unknown) => void>>;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  append(...nodes: StubElement[]): void;
  replaceChildren(...nodes: StubElement[]): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  dispatch(type: string, event?: Record<string, unknown>): void;
  contains(node: unknown): boolean;
  closest(selector: string): StubElement | null;
  querySelectorAll(selector: string): StubElement[];
  focus(): void;
}

function installStubDom(): {
  createStubElement: (tag: string) => StubElement;
  getActiveElement: () => StubElement | null;
} {
  let activeElement: StubElement | null = null;

  const createStubElement = (tag: string): StubElement => {
    const classes = new Set<string>();
    const el: StubElement = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      id: '',
      type: '',
      className: '',
      textContent: '',
      hidden: false,
      inert: false,
      tabIndex: tag.toLowerCase() === 'button' ? 0 : -1,
      scrollTop: 0,
      style: {},
      classList: {
        toggle(name: string, force?: boolean): boolean {
          const next = force ?? !classes.has(name);
          if (next) classes.add(name);
          else classes.delete(name);
          return next;
        },
        add(name: string) {
          classes.add(name);
        },
        remove(name: string) {
          classes.delete(name);
        },
        contains(name: string) {
          return classes.has(name);
        },
      },
      attributes: {},
      children: [],
      listeners: new Map(),
      setAttribute(name: string, value: string) {
        el.attributes[name] = value;
      },
      getAttribute(name: string) {
        return name in el.attributes ? el.attributes[name]! : null;
      },
      removeAttribute(name: string) {
        delete el.attributes[name];
      },
      append(...nodes: StubElement[]) {
        el.children.push(...nodes);
      },
      replaceChildren(...nodes: StubElement[]) {
        el.children.length = 0;
        el.children.push(...nodes);
      },
      addEventListener(type: string, listener: (event: unknown) => void) {
        const list = el.listeners.get(type) ?? [];
        list.push(listener);
        el.listeners.set(type, list);
      },
      dispatch(type: string, event: Record<string, unknown> = {}) {
        const list = el.listeners.get(type) ?? [];
        for (const listener of list) {
          listener(event);
        }
      },
      contains(node: unknown): boolean {
        if (node === el) return true;
        return el.children.some((child) => child.contains(node));
      },
      closest(selector: string): StubElement | null {
        if (selector === 'button' && el.tagName === 'BUTTON') {
          return el;
        }
        return null;
      },
      querySelectorAll(): StubElement[] {
        const results: StubElement[] = [];
        const walk = (node: StubElement) => {
          for (const child of node.children) {
            if (child.tagName === 'BUTTON' || child.tagName === 'INPUT') {
              results.push(child);
            }
            walk(child);
          }
        };
        walk(el);
        return results;
      },
      focus() {
        activeElement = el;
      },
    };
    return el;
  };

  vi.stubGlobal('document', {
    createElement: createStubElement,
    get activeElement() {
      return activeElement;
    },
    documentElement: createStubElement('html'),
  });

  return {
    createStubElement,
    getActiveElement: () => activeElement,
  };
}

describe('createBottomSheet', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens as a modal dialog, marks background elements inert, and restores panel + inert on close', () => {
    const { createStubElement } = installStubDom();
    const bgToolbar = createStubElement('div');
    const bgViewport = createStubElement('div');
    const panelEl = createStubElement('aside');
    const onRequestClose = vi.fn();
    const restoreHost = vi.fn();

    const sheet = createBottomSheet({
      getBackgroundElements: () => [bgToolbar as unknown as HTMLElement, bgViewport as unknown as HTMLElement],
      onRequestClose,
    });

    expect(sheet.root.getAttribute('role')).toBe('dialog');
    expect(sheet.root.getAttribute('aria-modal')).toBe('true');
    expect(sheet.isOpen()).toBe(false);

    sheet.open(panelEl as unknown as HTMLElement, 'Reading settings', restoreHost);
    expect(sheet.isOpen()).toBe(true);
    expect(sheet.root.hidden).toBe(false);
    expect(sheet.backdrop.hidden).toBe(false);
    expect(sheet.root.getAttribute('aria-label')).toBe('Reading settings');
    expect(bgToolbar.inert).toBe(true);
    expect(bgViewport.inert).toBe(true);

    sheet.close();
    expect(sheet.isOpen()).toBe(false);
    expect(sheet.root.hidden).toBe(true);
    expect(sheet.backdrop.hidden).toBe(true);
    expect(bgToolbar.inert).toBe(false);
    expect(bgViewport.inert).toBe(false);
    expect(restoreHost).toHaveBeenCalledTimes(1);
  });

  it('toggles half/expanded height via Expand button and closes on Close button, backdrop click, or swipe down', () => {
    const { createStubElement } = installStubDom();
    const panelEl = createStubElement('aside');
    const onRequestClose = vi.fn();
    const sheet = createBottomSheet({
      getBackgroundElements: () => [],
      onRequestClose,
    });

    sheet.open(panelEl as unknown as HTMLElement, 'Bookmarks', () => undefined);
    expect(sheet.isExpanded()).toBe(false);
    expect(sheet.expandButton.getAttribute('aria-expanded')).toBe('false');

    (sheet.expandButton as unknown as StubElement).dispatch('click');
    expect(sheet.isExpanded()).toBe(true);
    expect(sheet.expandButton.getAttribute('aria-expanded')).toBe('true');
    expect(sheet.expandButton.textContent).toBe('Half');

    (sheet.expandButton as unknown as StubElement).dispatch('click');
    expect(sheet.isExpanded()).toBe(false);
    expect(sheet.expandButton.textContent).toBe('Expand');

    (sheet.closeButton as unknown as StubElement).dispatch('click');
    (sheet.backdrop as unknown as StubElement).dispatch('click');
    expect(onRequestClose).toHaveBeenCalledTimes(2);

    // Swipe up on chrome expands the sheet; swipe down requests close
    const chrome = (sheet.root as unknown as StubElement).children[0]!;
    chrome.dispatch('pointerdown', { pointerId: 1, clientY: 400, pointerType: 'touch', target: sheet.handle });
    chrome.dispatch('pointerup', { pointerId: 1, clientY: 320, pointerType: 'touch', target: sheet.handle });
    expect(sheet.isExpanded()).toBe(true);

    chrome.dispatch('pointerdown', { pointerId: 2, clientY: 200, pointerType: 'touch', target: sheet.handle });
    chrome.dispatch('pointerup', { pointerId: 2, clientY: 320, pointerType: 'touch', target: sheet.handle });
    expect(onRequestClose).toHaveBeenCalledTimes(3);
  });

  it('traps Tab and Shift+Tab focus within the open bottom sheet', () => {
    const { createStubElement, getActiveElement } = installStubDom();
    const panelEl = createStubElement('aside');
    const innerBtn = createStubElement('button');
    panelEl.append(innerBtn);

    const sheet = createBottomSheet({
      getBackgroundElements: () => [],
      onRequestClose: () => undefined,
    });

    sheet.open(panelEl as unknown as HTMLElement, 'Search in book', () => undefined);
    sheet.focusFirstControl();
    expect(getActiveElement()).toBe(sheet.expandButton);

    // Shift+Tab from first control wraps to last control (innerBtn)
    const preventDefault1 = vi.fn();
    (sheet.root as unknown as StubElement).dispatch('keydown', {
      key: 'Tab',
      shiftKey: true,
      preventDefault: preventDefault1,
    });
    expect(preventDefault1).toHaveBeenCalledTimes(1);
    expect(getActiveElement()).toBe(innerBtn);

    // Tab from last control wraps back to first control (expandButton)
    const preventDefault2 = vi.fn();
    (sheet.root as unknown as StubElement).dispatch('keydown', {
      key: 'Tab',
      shiftKey: false,
      preventDefault: preventDefault2,
    });
    expect(preventDefault2).toHaveBeenCalledTimes(1);
    expect(getActiveElement()).toBe(sheet.expandButton);
  });
});
