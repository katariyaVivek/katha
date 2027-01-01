import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExternalLinkActivation } from '../renderer';
import { createExternalLinkDialog } from './external-link-dialog';

interface StubElement {
  readonly nodeType: 1;
  readonly tagName: string;
  id: string;
  type: string;
  className: string;
  textContent: string;
  hidden: boolean;
  tabIndex: number;
  scrollTop: number;
  readonly attributes: Record<string, string>;
  readonly children: StubElement[];
  readonly listeners: Map<string, Array<(event?: unknown) => void>>;
  setAttribute(name: string, value: string): void;
  append(...nodes: StubElement[]): void;
  addEventListener(type: string, listener: (event?: unknown) => void): void;
  dispatch(type: string, event?: Record<string, unknown>): void;
  contains(node: unknown): boolean;
  querySelectorAll(): StubElement[];
  focus(): void;
}

function installStubDom(): {
  getActiveElement(): StubElement | null;
  getInnerHtmlWrites(): number;
} {
  let activeElement: StubElement | null = null;
  let innerHtmlWrites = 0;

  const createStubElement = (tag: string): StubElement => {
    const el: StubElement = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      id: '',
      type: '',
      className: '',
      textContent: '',
      hidden: false,
      tabIndex: tag.toLowerCase() === 'button' ? 0 : -1,
      scrollTop: 0,
      attributes: {},
      children: [],
      listeners: new Map(),
      setAttribute(name: string, value: string) {
        el.attributes[name] = value;
      },
      append(...nodes: StubElement[]) {
        el.children.push(...nodes);
      },
      addEventListener(type: string, listener: (event?: unknown) => void) {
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
      querySelectorAll(): StubElement[] {
        const results: StubElement[] = [];
        const walk = (node: StubElement) => {
          for (const child of node.children) {
            if (child.tagName === 'BUTTON' || child.tabIndex >= 0) {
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
    Object.defineProperty(el, 'innerHTML', {
      set() {
        innerHtmlWrites += 1;
      },
      get() {
        return '';
      },
    });
    return el;
  };

  vi.stubGlobal('document', {
    createElement: createStubElement,
    get activeElement() {
      return activeElement;
    },
  });

  return {
    getActiveElement: () => activeElement,
    getInnerHtmlWrites: () => innerHtmlWrites,
  };
}

describe('createExternalLinkDialog', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders an accessible dialog for web links using only textContent and never writes innerHTML', () => {
    const dom = installStubDom();
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const dialog = createExternalLinkDialog({ onConfirm, onCancel });

    const root = dialog.root as unknown as StubElement;
    expect(root.attributes['role']).toBe('dialog');
    expect(root.attributes['aria-modal']).toBe('true');
    expect(root.attributes['aria-labelledby']).toBe('external-link-dialog-heading');
    expect(root.attributes['aria-describedby']).toBe('external-link-dialog-description external-link-dialog-url');
    expect(root.tabIndex).toBe(-1);
    expect(dialog.isHidden()).toBe(true);
    expect(root.children.map((child) => child.className)).toEqual([
      'external-link-dialog-header',
      'external-link-dialog-body',
      'external-link-dialog-actions',
    ]);
    expect(root.children[0]?.children).toEqual([dialog.heading as unknown as StubElement]);
    expect(root.children[1]?.id).toBe('external-link-dialog-body');
    expect(root.children[1]?.attributes['role']).toBeUndefined();
    expect(root.children[1]?.attributes['aria-labelledby']).toBeUndefined();
    expect(root.children[1]?.tabIndex).toBe(0);
    expect(root.children[2]?.children).toEqual([
      dialog.confirmButton as unknown as StubElement,
      dialog.cancelButton as unknown as StubElement,
    ]);

    const webLink: ExternalLinkActivation = {
      url: 'https://example.org/docs?q=<script>alert(1)</script>',
      kind: 'web',
      restoreFocus: () => true,
    };

    dialog.show(webLink);
    dialog.focus();

    expect(dialog.isHidden()).toBe(false);
    expect(dialog.heading.textContent).toBe('Open external link?');
    expect(dialog.description.textContent).toContain('new browser tab');
    expect(dialog.destination.textContent).toBe(webLink.url);
    expect(dialog.confirmButton.textContent).toBe('Open link');
    expect(dialog.cancelButton.textContent).toBe('Cancel');
    expect(dom.getActiveElement()).toBe(root);
    expect(dom.getInnerHtmlWrites()).toBe(0);

    (dialog.confirmButton as unknown as StubElement).listeners.get('click')?.forEach((fn) => fn());
    expect(onConfirm).toHaveBeenCalledTimes(1);

    (dialog.cancelButton as unknown as StubElement).listeners.get('click')?.forEach((fn) => fn());
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('displays email-specific wording for mailto: links and clears destination on hide()', () => {
    const dom = installStubDom();
    const dialog = createExternalLinkDialog({ onConfirm: vi.fn(), onCancel: vi.fn() });

    dialog.show({
      url: 'mailto:public-epub-wg@w3.org',
      kind: 'email',
      restoreFocus: () => true,
    });

    expect(dialog.isHidden()).toBe(false);
    expect(dialog.heading.textContent).toBe('Open email link?');
    expect(dialog.description.textContent).toContain('email application');
    expect(dialog.destination.textContent).toBe('mailto:public-epub-wg@w3.org');
    expect(dialog.confirmButton.textContent).toBe('Open email');
    expect(dom.getInnerHtmlWrites()).toBe(0);

    dialog.hide();
    expect(dialog.isHidden()).toBe(true);
    expect(dialog.destination.textContent).toBe('');
  });

  it('traps Tab and Shift+Tab inside the open external link dialog', () => {
    const dom = installStubDom();
    const dialog = createExternalLinkDialog({ onConfirm: vi.fn(), onCancel: vi.fn() });
    const root = dialog.root as unknown as StubElement;
    const body = root.children[1]!;
    const cancelBtn = dialog.cancelButton as unknown as StubElement;

    dialog.show({
      url: 'https://example.org/docs',
      kind: 'web',
      restoreFocus: () => true,
    });
    dialog.focus();
    expect(dom.getActiveElement()).toBe(root);

    // Shift+Tab from root wraps to cancelButton
    const prevent1 = vi.fn();
    root.dispatch('keydown', { key: 'Tab', shiftKey: true, preventDefault: prevent1 });
    expect(prevent1).toHaveBeenCalledTimes(1);
    expect(dom.getActiveElement()).toBe(cancelBtn);

    // Tab from cancelButton wraps to body (first focusable descendant)
    const prevent2 = vi.fn();
    root.dispatch('keydown', { key: 'Tab', shiftKey: false, preventDefault: prevent2 });
    expect(prevent2).toHaveBeenCalledTimes(1);
    expect(dom.getActiveElement()).toBe(body);

    // Shift+Tab from body wraps to cancelButton
    const prevent3 = vi.fn();
    root.dispatch('keydown', { key: 'Tab', shiftKey: true, preventDefault: prevent3 });
    expect(prevent3).toHaveBeenCalledTimes(1);
    expect(dom.getActiveElement()).toBe(cancelBtn);
  });
});
