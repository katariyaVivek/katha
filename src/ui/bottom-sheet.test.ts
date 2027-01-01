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

  it('skips live-region background elements when applying inert while still marking normal containers inert', () => {
    const { createStubElement } = installStubDom();
    const bgToolbar = createStubElement('div');
    const bgPreInert = createStubElement('div');
    bgPreInert.inert = true;
    bgPreInert.setAttribute('inert', '');

    // Container wrapping a descendant live region (like #reader-body) must still become inert
    const bgReaderBody = createStubElement('div');
    const nestedLiveRegion = createStubElement('p');
    nestedLiveRegion.setAttribute('role', 'status');
    nestedLiveRegion.setAttribute('aria-live', 'polite');
    bgReaderBody.append(nestedLiveRegion);

    const statusRegion = createStubElement('p');
    statusRegion.setAttribute('role', 'status');
    const alertRegion = createStubElement('p');
    alertRegion.setAttribute('role', 'alert');
    const politeRegion = createStubElement('div');
    politeRegion.setAttribute('aria-live', 'polite');
    const assertiveRegion = createStubElement('div');
    assertiveRegion.setAttribute('aria-live', 'assertive');

    const panelEl = createStubElement('aside');
    const sheet = createBottomSheet({
      getBackgroundElements: () => [
        bgToolbar as unknown as HTMLElement,
        bgPreInert as unknown as HTMLElement,
        bgReaderBody as unknown as HTMLElement,
        statusRegion as unknown as HTMLElement,
        alertRegion as unknown as HTMLElement,
        politeRegion as unknown as HTMLElement,
        assertiveRegion as unknown as HTMLElement,
      ],
      onRequestClose: () => undefined,
    });

    sheet.open(panelEl as unknown as HTMLElement, 'Table of contents', () => undefined);

    expect(bgToolbar.inert).toBe(true);
    expect(bgToolbar.getAttribute('inert')).toBe('');
    expect(bgPreInert.inert).toBe(true);
    expect(bgReaderBody.inert).toBe(true);
    expect(bgReaderBody.getAttribute('inert')).toBe('');

    for (const liveEl of [statusRegion, alertRegion, politeRegion, assertiveRegion]) {
      expect(liveEl.inert).toBe(false);
      expect(liveEl.getAttribute('inert')).toBeNull();
    }

    sheet.close();

    expect(bgToolbar.inert).toBe(false);
    expect(bgToolbar.getAttribute('inert')).toBeNull();
    expect(bgPreInert.inert).toBe(true);
    expect(bgPreInert.getAttribute('inert')).toBe('');
    expect(bgReaderBody.inert).toBe(false);
    expect(bgReaderBody.getAttribute('inert')).toBeNull();
    for (const liveEl of [statusRegion, alertRegion, politeRegion, assertiveRegion]) {
      expect(liveEl.inert).toBe(false);
      expect(liveEl.getAttribute('inert')).toBeNull();
    }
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
    expect(sheet.expandButton.getAttribute('aria-label')).toBe('Half sheet height');

    (sheet.expandButton as unknown as StubElement).dispatch('click');
    expect(sheet.isExpanded()).toBe(false);
    expect(sheet.expandButton.getAttribute('aria-label')).toBe('Expand sheet');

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

  it('preserves DOM order on Shift+Tab from a focused tabindex=-1 heading inside the panel', () => {
    const { createStubElement, getActiveElement } = installStubDom();
    const panelEl = createStubElement('aside');
    const heading = createStubElement('h2');
    heading.tabIndex = -1;
    const innerBtn = createStubElement('button');
    panelEl.append(heading, innerBtn);

    const sheet = createBottomSheet({
      getBackgroundElements: () => [],
      onRequestClose: () => undefined,
    });

    sheet.open(panelEl as unknown as HTMLElement, "Who's who", () => undefined);
    heading.focus();
    expect(getActiveElement()).toBe(heading);

    // Shift+Tab from heading inside panelEl lets browser move naturally to #bottom-sheet-close
    const preventDefaultShiftTab = vi.fn();
    (sheet.root as unknown as StubElement).dispatch('keydown', {
      key: 'Tab',
      shiftKey: true,
      preventDefault: preventDefaultShiftTab,
    });
    expect(preventDefaultShiftTab).not.toHaveBeenCalled();
    expect(getActiveElement()).toBe(heading);

    // Forward Tab from heading inside non-empty panelEl lets browser move naturally to innerBtn
    const preventDefaultTab = vi.fn();
    (sheet.root as unknown as StubElement).dispatch('keydown', {
      key: 'Tab',
      shiftKey: false,
      preventDefault: preventDefaultTab,
    });
    expect(preventDefaultTab).not.toHaveBeenCalled();
    expect(getActiveElement()).toBe(heading);
  });

  it('wraps Shift+Tab to last control when focus is on root or outside root, and wraps forward Tab from outside root', () => {
    const { createStubElement, getActiveElement } = installStubDom();
    const outsideBtn = createStubElement('button');
    const panelEl = createStubElement('aside');
    const innerBtn = createStubElement('button');
    panelEl.append(innerBtn);

    const sheet = createBottomSheet({
      getBackgroundElements: () => [],
      onRequestClose: () => undefined,
    });

    sheet.open(panelEl as unknown as HTMLElement, "Who's who", () => undefined);

    // Shift+Tab from root wraps to last control
    sheet.root.focus();
    expect(getActiveElement()).toBe(sheet.root);
    const preventDefaultFromRoot = vi.fn();
    (sheet.root as unknown as StubElement).dispatch('keydown', {
      key: 'Tab',
      shiftKey: true,
      preventDefault: preventDefaultFromRoot,
    });
    expect(preventDefaultFromRoot).toHaveBeenCalledTimes(1);
    expect(getActiveElement()).toBe(innerBtn);

    // Shift+Tab from outside root wraps to last control
    outsideBtn.focus();
    expect(getActiveElement()).toBe(outsideBtn);
    const preventDefaultOutsideShift = vi.fn();
    (sheet.root as unknown as StubElement).dispatch('keydown', {
      key: 'Tab',
      shiftKey: true,
      preventDefault: preventDefaultOutsideShift,
    });
    expect(preventDefaultOutsideShift).toHaveBeenCalledTimes(1);
    expect(getActiveElement()).toBe(innerBtn);

    // Forward Tab from outside root wraps to first control (#bottom-sheet-expand)
    outsideBtn.focus();
    const preventDefaultOutsideTab = vi.fn();
    (sheet.root as unknown as StubElement).dispatch('keydown', {
      key: 'Tab',
      shiftKey: false,
      preventDefault: preventDefaultOutsideTab,
    });
    expect(preventDefaultOutsideTab).toHaveBeenCalledTimes(1);
    expect(getActiveElement()).toBe(sheet.expandButton);
  });

  it('wraps forward Tab from a focused heading in an empty panel to #bottom-sheet-expand', () => {
    const { createStubElement, getActiveElement } = installStubDom();
    const panelEl = createStubElement('aside');
    const heading = createStubElement('h2');
    heading.tabIndex = -1;
    panelEl.append(heading);

    const sheet = createBottomSheet({
      getBackgroundElements: () => [],
      onRequestClose: () => undefined,
    });

    sheet.open(panelEl as unknown as HTMLElement, 'Notes', () => undefined);
    heading.focus();
    expect(getActiveElement()).toBe(heading);

    // Shift+Tab from heading in empty panel lets browser move naturally to #bottom-sheet-close
    const preventDefaultShiftTab = vi.fn();
    (sheet.root as unknown as StubElement).dispatch('keydown', {
      key: 'Tab',
      shiftKey: true,
      preventDefault: preventDefaultShiftTab,
    });
    expect(preventDefaultShiftTab).not.toHaveBeenCalled();
    expect(getActiveElement()).toBe(heading);

    // Forward Tab from heading in empty panel wraps to #bottom-sheet-expand
    const preventDefaultTab = vi.fn();
    (sheet.root as unknown as StubElement).dispatch('keydown', {
      key: 'Tab',
      shiftKey: false,
      preventDefault: preventDefaultTab,
    });
    expect(preventDefaultTab).toHaveBeenCalledTimes(1);
    expect(getActiveElement()).toBe(sheet.expandButton);
  });

  it('includes visible text at the start of #bottom-sheet-expand aria-label in collapsed and expanded states across toggles and reopens', () => {
    const { createStubElement } = installStubDom();
    const panelEl = createStubElement('aside');
    const sheet = createBottomSheet({
      getBackgroundElements: () => [],
      onRequestClose: () => undefined,
    });

    const assertCollapsed = () => {
      expect(sheet.isExpanded()).toBe(false);
      expect(sheet.expandButton.getAttribute('aria-label')).toBe('Expand sheet');
      expect(sheet.expandButton.getAttribute('aria-label')).toBe('Expand sheet');
      expect(sheet.expandButton.getAttribute('aria-label')?.startsWith(sheet.expandButton.textContent ?? '')).toBe(
        true,
      );
    };

    const assertExpanded = () => {
      expect(sheet.isExpanded()).toBe(true);
      expect(sheet.expandButton.getAttribute('aria-label')).toBe('Half sheet height');
      expect(sheet.expandButton.getAttribute('aria-label')).toBe('Half sheet height');
      expect(sheet.expandButton.getAttribute('aria-label')?.startsWith(sheet.expandButton.textContent ?? '')).toBe(
        true,
      );
    };

    sheet.open(panelEl as unknown as HTMLElement, 'Reading settings', () => undefined);
    assertCollapsed();

    (sheet.expandButton as unknown as StubElement).dispatch('click');
    assertExpanded();

    (sheet.expandButton as unknown as StubElement).dispatch('click');
    assertCollapsed();

    // Expand, close, and reopen -> resets to collapsed state with matching label
    (sheet.expandButton as unknown as StubElement).dispatch('click');
    assertExpanded();

    sheet.close();
    sheet.open(panelEl as unknown as HTMLElement, 'Reading settings', () => undefined);
    assertCollapsed();
  });

  it('synchronizes title tooltips with aria-label on #bottom-sheet-expand and #bottom-sheet-close across open, toggles, swipe up, and reopen', () => {
    const { createStubElement } = installStubDom();
    const panelEl = createStubElement('aside');
    const sheet = createBottomSheet({
      getBackgroundElements: () => [],
      onRequestClose: () => undefined,
    });

    // Initial render before open
    expect(sheet.expandButton.getAttribute('title')).toBe('Expand sheet');
    expect(sheet.expandButton.getAttribute('aria-label')).toBe('Expand sheet');
    expect(sheet.closeButton.getAttribute('title')).toBe('Close');
    expect(sheet.closeButton.getAttribute('aria-label')).toBe('Close');

    // Open
    sheet.open(panelEl as unknown as HTMLElement, 'Reading settings', () => undefined);
    expect(sheet.expandButton.getAttribute('title')).toBe('Expand sheet');
    expect(sheet.expandButton.getAttribute('title')).toBe(sheet.expandButton.getAttribute('aria-label'));
    expect(sheet.closeButton.getAttribute('title')).toBe('Close');
    expect(sheet.closeButton.getAttribute('title')).toBe(sheet.closeButton.getAttribute('aria-label'));

    // Expand via click
    (sheet.expandButton as unknown as StubElement).dispatch('click');
    expect(sheet.isExpanded()).toBe(true);
    expect(sheet.expandButton.getAttribute('title')).toBe('Half sheet height');
    expect(sheet.expandButton.getAttribute('title')).toBe(sheet.expandButton.getAttribute('aria-label'));
    expect(sheet.closeButton.getAttribute('title')).toBe('Close');

    // Collapse via click
    (sheet.expandButton as unknown as StubElement).dispatch('click');
    expect(sheet.isExpanded()).toBe(false);
    expect(sheet.expandButton.getAttribute('title')).toBe('Expand sheet');
    expect(sheet.expandButton.getAttribute('title')).toBe(sheet.expandButton.getAttribute('aria-label'));

    // Expand via swipe up on chrome header
    const chrome = (sheet.root as unknown as StubElement).children[0]!;
    chrome.dispatch('pointerdown', { pointerId: 1, clientY: 400, pointerType: 'touch', target: sheet.handle });
    chrome.dispatch('pointerup', { pointerId: 1, clientY: 320, pointerType: 'touch', target: sheet.handle });
    expect(sheet.isExpanded()).toBe(true);
    expect(sheet.expandButton.getAttribute('title')).toBe('Half sheet height');
    expect(sheet.expandButton.getAttribute('title')).toBe(sheet.expandButton.getAttribute('aria-label'));

    // Close and reopen -> resets expand tooltip to collapsed label
    sheet.close();
    expect(sheet.expandButton.getAttribute('title')).toBe('Expand sheet');
    sheet.open(panelEl as unknown as HTMLElement, 'Table of contents', () => undefined);
    expect(sheet.isExpanded()).toBe(false);
    expect(sheet.expandButton.getAttribute('title')).toBe('Expand sheet');
    expect(sheet.expandButton.getAttribute('title')).toBe(sheet.expandButton.getAttribute('aria-label'));
    expect(sheet.closeButton.getAttribute('title')).toBe('Close');
  });
});
