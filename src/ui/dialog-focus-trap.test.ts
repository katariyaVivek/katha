import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachDialogFocusTrap, getVisibleFocusableElements } from './dialog-focus-trap';

interface StubElement {
  readonly nodeType: 1;
  readonly tagName: string;
  id: string;
  hidden: boolean;
  disabled: boolean;
  inert: boolean;
  tabIndex: number;
  parentElement: StubElement | null;
  readonly attributes: Record<string, string>;
  readonly children: StubElement[];
  readonly listeners: Map<string, Array<(event: unknown) => void>>;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  append(...nodes: StubElement[]): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  dispatch(type: string, event: Record<string, unknown>): void;
  closest(selector: string): StubElement | null;
  querySelectorAll(): StubElement[];
  focus(): void;
}

function installStubDom(): {
  createStubElement: (tag: string) => StubElement;
  getActiveElement: () => StubElement | null;
  setActiveElement: (el: StubElement | null) => void;
} {
  let activeElement: StubElement | null = null;

  const createStubElement = (tag: string): StubElement => {
    const lower = tag.toLowerCase();
    const el: StubElement = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      id: '',
      hidden: false,
      disabled: false,
      inert: false,
      tabIndex: lower === 'button' || lower === 'textarea' || lower === 'input' || lower === 'select' ? 0 : -1,
      parentElement: null,
      attributes: {},
      children: [],
      listeners: new Map(),
      setAttribute(name: string, value: string) {
        el.attributes[name] = value;
      },
      getAttribute(name: string) {
        return name in el.attributes ? (el.attributes[name] ?? null) : null;
      },
      append(...nodes: StubElement[]) {
        for (const node of nodes) {
          node.parentElement = el;
          el.children.push(node);
        }
      },
      addEventListener(type: string, listener: (event: unknown) => void) {
        const list = el.listeners.get(type) ?? [];
        list.push(listener);
        el.listeners.set(type, list);
      },
      dispatch(type: string, event: Record<string, unknown>) {
        const list = el.listeners.get(type) ?? [];
        for (const listener of list) {
          listener(event);
        }
      },
      closest(selector: string): StubElement | null {
        const checks = selector.split(',').map((s) => s.trim());
        for (let node: StubElement | null = el; node; node = node.parentElement) {
          for (const check of checks) {
            if (check === '[hidden]' && node.hidden) return node;
            if (check === '[aria-hidden="true"]' && node.attributes['aria-hidden'] === 'true') return node;
            if (check === '[inert]' && (node.inert || 'inert' in node.attributes)) return node;
          }
        }
        return null;
      },
      querySelectorAll(): StubElement[] {
        const results: StubElement[] = [];
        const walk = (node: StubElement) => {
          for (const child of node.children) {
            const isButton = child.tagName === 'BUTTON' && !child.disabled;
            const isTextarea = child.tagName === 'TEXTAREA' && !child.disabled;
            const isInput = child.tagName === 'INPUT' && !child.disabled;
            const isTabbable = child.tabIndex >= 0;
            if (isButton || isTextarea || isInput || isTabbable) {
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
    setActiveElement: (el) => {
      activeElement = el;
    },
  };
}

describe('attachDialogFocusTrap', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('wraps Tab from last to first and Shift+Tab from root or first to last while excluding hidden/disabled controls', () => {
    const { createStubElement, getActiveElement } = installStubDom();
    const root = createStubElement('div');
    root.tabIndex = -1;
    root.hidden = false;

    const hiddenBtn = createStubElement('button');
    hiddenBtn.id = 'hidden-btn';
    hiddenBtn.hidden = true;

    const firstBtn = createStubElement('button');
    firstBtn.id = 'first-btn';

    const body = createStubElement('div');
    body.id = 'body';
    body.tabIndex = 0;

    const disabledBtn = createStubElement('button');
    disabledBtn.id = 'disabled-btn';
    disabledBtn.disabled = true;

    const ariaHiddenWrap = createStubElement('div');
    ariaHiddenWrap.setAttribute('aria-hidden', 'true');
    const ariaHiddenBtn = createStubElement('button');
    ariaHiddenWrap.append(ariaHiddenBtn);

    root.append(hiddenBtn, firstBtn, body, disabledBtn, ariaHiddenWrap);
    attachDialogFocusTrap(root as unknown as HTMLElement);

    expect(getVisibleFocusableElements(root as unknown as HTMLElement)).toEqual([firstBtn, body]);

    // Shift+Tab from root wraps to last visible focusable (body)
    root.focus();
    const prevent1 = vi.fn();
    root.dispatch('keydown', { key: 'Tab', shiftKey: true, preventDefault: prevent1 });
    expect(prevent1).toHaveBeenCalledTimes(1);
    expect(getActiveElement()).toBe(body);

    // Tab from last visible focusable wraps to first visible focusable (firstBtn)
    const prevent2 = vi.fn();
    root.dispatch('keydown', { key: 'Tab', shiftKey: false, preventDefault: prevent2 });
    expect(prevent2).toHaveBeenCalledTimes(1);
    expect(getActiveElement()).toBe(firstBtn);

    // Shift+Tab from first visible focusable wraps to last visible focusable (body)
    const prevent3 = vi.fn();
    root.dispatch('keydown', { key: 'Tab', shiftKey: true, preventDefault: prevent3 });
    expect(prevent3).toHaveBeenCalledTimes(1);
    expect(getActiveElement()).toBe(body);

    // Dynamically unhiding hiddenBtn immediately includes it on the next Tab press
    hiddenBtn.hidden = false;
    const prevent4 = vi.fn();
    root.dispatch('keydown', { key: 'Tab', shiftKey: false, preventDefault: prevent4 });
    expect(prevent4).toHaveBeenCalledTimes(1);
    expect(getActiveElement()).toBe(hiddenBtn);
  });

  it('keeps focus on root when a dialog has zero visible focusable descendants', () => {
    const { createStubElement, getActiveElement } = installStubDom();
    const root = createStubElement('div');
    root.tabIndex = -1;
    root.hidden = false;

    const hiddenBtn = createStubElement('button');
    hiddenBtn.hidden = true;
    root.append(hiddenBtn);

    attachDialogFocusTrap(root as unknown as HTMLElement);
    root.focus();

    const preventTab = vi.fn();
    root.dispatch('keydown', { key: 'Tab', shiftKey: false, preventDefault: preventTab });
    expect(preventTab).toHaveBeenCalledTimes(1);
    expect(getActiveElement()).toBe(root);

    const preventShiftTab = vi.fn();
    root.dispatch('keydown', { key: 'Tab', shiftKey: true, preventDefault: preventShiftTab });
    expect(preventShiftTab).toHaveBeenCalledTimes(1);
    expect(getActiveElement()).toBe(root);
  });

  it('does nothing when root is hidden or key is not Tab', () => {
    const { createStubElement, getActiveElement } = installStubDom();
    const root = createStubElement('div');
    root.hidden = true;
    const btn = createStubElement('button');
    root.append(btn);
    attachDialogFocusTrap(root as unknown as HTMLElement);

    btn.focus();
    const preventHidden = vi.fn();
    root.dispatch('keydown', { key: 'Tab', shiftKey: false, preventDefault: preventHidden });
    expect(preventHidden).not.toHaveBeenCalled();
    expect(getActiveElement()).toBe(btn);

    root.hidden = false;
    const preventEscape = vi.fn();
    root.dispatch('keydown', { key: 'Escape', shiftKey: false, preventDefault: preventEscape });
    expect(preventEscape).not.toHaveBeenCalled();
  });
});
