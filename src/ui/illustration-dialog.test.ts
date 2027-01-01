import { afterEach, describe, expect, it, vi } from 'vitest';
import { createIllustrationDialog } from './illustration-dialog';

interface StubTextNode {
  readonly nodeType: 3;
  readonly textContent: string;
}

interface StubElement {
  readonly nodeType: 1;
  readonly tagName: string;
  id: string;
  type: string;
  className: string;
  textContent: string;
  value: string;
  src: string;
  alt: string;
  rows: number;
  maxLength: number;
  htmlFor: string;
  hidden: boolean;
  disabled: boolean;
  tabIndex: number;
  scrollTop: number;
  readonly attributes: Record<string, string>;
  readonly children: Array<StubElement | StubTextNode>;
  readonly listeners: Map<string, Array<(event?: unknown) => void>>;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  append(...nodes: Array<StubElement | StubTextNode>): void;
  replaceChildren(...nodes: Array<StubElement | StubTextNode>): void;
  addEventListener(type: string, listener: (event?: unknown) => void): void;
  dispatch(type: string, event?: Record<string, unknown>): void;
  contains(node: unknown): boolean;
  querySelectorAll(): StubElement[];
  focus(): void;
}

function installStubDom(): {
  getActiveElement(): StubElement | null;
  getInnerHtmlWrites(): number;
  createdUrls: string[];
  revokedUrls: string[];
} {
  let activeElement: StubElement | null = null;
  let innerHtmlWrites = 0;
  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];

  const createStubElement = (tag: string): StubElement => {
    const el: StubElement = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      id: '',
      type: '',
      className: '',
      textContent: '',
      value: '',
      src: '',
      alt: '',
      rows: 0,
      maxLength: 0,
      htmlFor: '',
      hidden: false,
      disabled: false,
      tabIndex: tag.toLowerCase() === 'button' || tag.toLowerCase() === 'textarea' ? 0 : -1,
      scrollTop: 0,
      attributes: {},
      children: [],
      listeners: new Map(),
      setAttribute(name: string, value: string) {
        el.attributes[name] = value;
      },
      getAttribute(name: string): string | null {
        return name in el.attributes ? (el.attributes[name] ?? null) : null;
      },
      removeAttribute(name: string) {
        delete el.attributes[name];
      },
      append(...nodes: Array<StubElement | StubTextNode>) {
        el.children.push(...nodes);
      },
      replaceChildren(...nodes: Array<StubElement | StubTextNode>) {
        el.children.length = 0;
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
        return el.children.some((child) => child.nodeType === 1 && child.contains(node));
      },
      querySelectorAll(): StubElement[] {
        const results: StubElement[] = [];
        const walk = (node: StubElement) => {
          for (const child of node.children) {
            if (child.nodeType === 1) {
              if (child.tagName === 'BUTTON' || child.tagName === 'TEXTAREA' || child.tabIndex >= 0) {
                results.push(child);
              }
              walk(child);
            }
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
    createTextNode(text: string): StubTextNode {
      return { nodeType: 3, textContent: text };
    },
    get activeElement() {
      return activeElement;
    },
  });

  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => {
      const url = `blob:test-${createdUrls.length + 1}`;
      createdUrls.push(url);
      return url;
    }),
    revokeObjectURL: vi.fn((url: string) => {
      revokedUrls.push(url);
    }),
  });

  return {
    getActiveElement: () => activeElement,
    getInnerHtmlWrites: () => innerHtmlWrites,
    createdUrls,
    revokedUrls,
  };
}

describe('createIllustrationDialog', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows AI-made label, editable alt text synced to the image, passage as textContent, and Save/Discard controls', () => {
    const dom = installStubDom();
    const onSave = vi.fn();
    const onDiscard = vi.fn();
    const onDelete = vi.fn();

    const dialog = createIllustrationDialog({ onSave, onDiscard, onDelete });
    const root = dialog.root as unknown as StubElement;
    const badge = dialog.aiBadge as unknown as StubElement;
    const image = dialog.image as unknown as StubElement;
    const altInput = dialog.altInput as unknown as StubElement;
    const passage = dialog.passageText as unknown as StubElement;
    const saveBtn = dialog.saveButton as unknown as StubElement;
    const discardBtn = dialog.discardButton as unknown as StubElement;
    const deleteBtn = dialog.deleteButton as unknown as StubElement;

    expect(root.attributes['role']).toBe('dialog');
    expect(root.attributes['aria-modal']).toBe('true');
    expect(root.attributes['aria-labelledby']).toBe('illustration-dialog-heading');
    const body = root.children.find(
      (child): child is StubElement => child.nodeType === 1 && child.id === 'illustration-dialog-body',
    );
    expect(body).toBeDefined();
    expect(body?.tabIndex).toBe(0);
    expect(body?.attributes['role']).toBeUndefined();
    expect(body?.attributes['aria-labelledby']).toBeUndefined();
    expect(badge.textContent).toBe('AI-made');
    expect(dialog.isHidden()).toBe(true);

    dialog.show({
      sectionTitle: 'Chapter 1: The Harbor',
      provider: 'openai',
      model: 'gpt-image-1',
      mimeType: 'image/png',
      imageBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      altText: 'Lantern light across the misty harbor pier.',
      passage: 'Captain Rowan stood at the pier. <script>alert(1)</script>',
    });

    expect(dialog.isHidden()).toBe(false);
    expect(dom.getInnerHtmlWrites()).toBe(0);
    expect(dom.createdUrls).toEqual(['blob:test-1']);
    expect(image.src).toBe('blob:test-1');
    expect(image.alt).toBe('Lantern light across the misty harbor pier.');
    expect(altInput.value).toBe('Lantern light across the misty harbor pier.');
    expect(passage.textContent).toBe('Captain Rowan stood at the pier. <script>alert(1)</script>');
    expect(saveBtn.textContent).toBe('Save');
    expect(discardBtn.textContent).toBe('Discard');
    expect(deleteBtn.hidden).toBe(true);

    // Editing alt text updates <img alt> live
    altInput.value = 'Edited harbor description with warm twilight.';
    altInput.listeners.get('input')?.forEach((fn) => fn());
    expect(image.alt).toBe('Edited harbor description with warm twilight.');

    // Blank alt text is rejected with validation error
    altInput.value = '   ';
    saveBtn.listeners.get('click')?.forEach((fn) => fn());
    expect(onSave).not.toHaveBeenCalled();
    expect(altInput.attributes['aria-invalid']).toBe('true');

    // Valid alt text invokes onSave
    altInput.value = 'Final alt text for the harbor scene.';
    altInput.listeners.get('input')?.forEach((fn) => fn());
    saveBtn.listeners.get('click')?.forEach((fn) => fn());
    expect(onSave).toHaveBeenCalledWith('Final alt text for the harbor scene.');

    // Discard invokes onDiscard
    discardBtn.listeners.get('click')?.forEach((fn) => fn());
    expect(onDiscard).toHaveBeenCalledTimes(1);

    // Hide revokes object URL
    dialog.hide();
    expect(dialog.isHidden()).toBe(true);
    expect(dom.revokedUrls).toEqual(['blob:test-1']);
  });

  it('shows Save changes, Close, and Delete controls for a saved illustration', () => {
    installStubDom();
    const onSave = vi.fn();
    const onDiscard = vi.fn();
    const onDelete = vi.fn();

    const dialog = createIllustrationDialog({ onSave, onDiscard, onDelete });
    const saveBtn = dialog.saveButton as unknown as StubElement;
    const discardBtn = dialog.discardButton as unknown as StubElement;
    const deleteBtn = dialog.deleteButton as unknown as StubElement;

    dialog.show({
      savedId: 'ill-42',
      sectionTitle: 'Chapter 1',
      provider: 'google',
      model: 'imagen-3.0-generate-002',
      mimeType: 'image/png',
      imageBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      altText: 'Saved harbor view.',
      passage: 'A quiet pier at dusk.',
    });

    expect(saveBtn.textContent).toBe('Save changes');
    expect(discardBtn.textContent).toBe('Close');
    expect(deleteBtn.hidden).toBe(false);

    deleteBtn.listeners.get('click')?.forEach((fn) => fn());
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it('refuses to create a blob URL for image/svg+xml or spoofed magic bytes', () => {
    const dom = installStubDom();
    const dialog = createIllustrationDialog({ onSave: vi.fn(), onDiscard: vi.fn() });
    const image = dialog.image as unknown as StubElement;
    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

    dialog.show({
      sectionTitle: 'Chapter 1',
      provider: 'fixture',
      model: 'test',
      mimeType: 'image/svg+xml' as unknown as 'image/png',
      imageBytes: svgBytes,
      altText: 'SVG payload',
      passage: 'Harbor pier.',
    });
    expect(dom.createdUrls).toEqual([]);
    expect(image.src).toBe('');

    dialog.show({
      sectionTitle: 'Chapter 1',
      provider: 'openai',
      model: 'gpt-image-1',
      mimeType: 'image/png',
      imageBytes: svgBytes,
      altText: 'Spoofed PNG payload',
      passage: 'Harbor pier.',
    });
    expect(dom.createdUrls).toEqual([]);
    expect(image.src).toBe('');

    // Valid JPEG creates a blob URL
    dialog.show({
      sectionTitle: 'Chapter 1',
      provider: 'google',
      model: 'imagen-3.0-generate-002',
      mimeType: 'image/jpeg',
      imageBytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
      altText: 'Valid JPEG harbor view.',
      passage: 'Harbor pier.',
    });
    expect(dom.createdUrls).toEqual(['blob:test-1']);
    expect(image.src).toBe('blob:test-1');
  });

  it('traps Tab and Shift+Tab inside the open dialog for both unsaved and saved modes', () => {
    const dom = installStubDom();
    const dialog = createIllustrationDialog({ onSave: vi.fn(), onDiscard: vi.fn(), onDelete: vi.fn() });
    const root = dialog.root as unknown as StubElement;
    const body = root.children.find(
      (child): child is StubElement => child.nodeType === 1 && child.id === 'illustration-dialog-body',
    )!;
    const discardBtn = dialog.discardButton as unknown as StubElement;
    const deleteBtn = dialog.deleteButton as unknown as StubElement;

    // Unsaved illustration: deleteButton is hidden -> last focusable is discardButton
    dialog.show({
      sectionTitle: 'Chapter 1',
      provider: 'openai',
      model: 'gpt-image-1',
      mimeType: 'image/png',
      imageBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      altText: 'Lantern light at the harbor.',
      passage: 'Captain Rowan stood at the pier.',
    });
    dialog.focus();
    expect(dom.getActiveElement()).toBe(root);

    // Shift+Tab from root wraps to discardBtn (skipping hidden deleteBtn)
    const prevent1 = vi.fn();
    root.dispatch('keydown', { key: 'Tab', shiftKey: true, preventDefault: prevent1 });
    expect(prevent1).toHaveBeenCalledTimes(1);
    expect(dom.getActiveElement()).toBe(discardBtn);

    // Tab from discardBtn wraps to body
    const prevent2 = vi.fn();
    root.dispatch('keydown', { key: 'Tab', shiftKey: false, preventDefault: prevent2 });
    expect(prevent2).toHaveBeenCalledTimes(1);
    expect(dom.getActiveElement()).toBe(body);

    // Saved illustration: deleteButton is visible -> last focusable is deleteButton
    dialog.show({
      savedId: 'ill-42',
      sectionTitle: 'Chapter 1',
      provider: 'google',
      model: 'imagen-3.0-generate-002',
      mimeType: 'image/png',
      imageBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      altText: 'Saved harbor view.',
      passage: 'A quiet pier at dusk.',
    });
    body.focus();

    const prevent3 = vi.fn();
    root.dispatch('keydown', { key: 'Tab', shiftKey: true, preventDefault: prevent3 });
    expect(prevent3).toHaveBeenCalledTimes(1);
    expect(dom.getActiveElement()).toBe(deleteBtn);

    const prevent4 = vi.fn();
    root.dispatch('keydown', { key: 'Tab', shiftKey: false, preventDefault: prevent4 });
    expect(prevent4).toHaveBeenCalledTimes(1);
    expect(dom.getActiveElement()).toBe(body);
  });
});
