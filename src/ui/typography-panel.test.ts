import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_READING_TYPOGRAPHY,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  type ReadingTypography,
} from '../renderer';
import { createTypographyPanel } from './typography-panel';

const EXPECTED_HINT_TEXT = 'Fixed-layout book: typography settings are unavailable. Theme still applies.';

const TYPOGRAPHY_CONTROL_IDS = [
  'typography-font',
  'typography-font-size-decrease',
  'typography-font-size-increase',
  'typography-line-height',
  'typography-margins',
] as const;

interface StubElement {
  readonly tagName: string;
  id: string;
  type: string;
  className: string;
  textContent: string;
  value: string;
  htmlFor: string;
  hidden: boolean;
  disabled: boolean;
  title: string;
  readonly children: StubElement[];
  readonly attributes: Record<string, string>;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  append(...nodes: StubElement[]): void;
  addEventListener(event: string, listener: () => void): void;
  focus(): void;
}

function installStubDocument(): {
  readonly elementsById: Map<string, StubElement>;
  getActiveElement(): StubElement | null;
  setActiveElement(el: StubElement | null): void;
} {
  const elementsById = new Map<string, StubElement>();
  let activeElement: StubElement | null = null;

  const stubDocument = {
    get activeElement(): StubElement | null {
      return activeElement;
    },
    createElement(tag: string): StubElement {
      let id = '';
      let disabled = false;
      const attributes: Record<string, string> = {};
      const el: StubElement = {
        tagName: tag.toUpperCase(),
        get id(): string {
          return id;
        },
        set id(nextId: string) {
          id = nextId;
          if (nextId) {
            elementsById.set(nextId, el);
          }
        },
        type: '',
        className: '',
        textContent: '',
        value: '',
        htmlFor: '',
        hidden: false,
        get disabled(): boolean {
          return disabled;
        },
        set disabled(nextDisabled: boolean) {
          disabled = nextDisabled;
          if (disabled && activeElement === el) {
            activeElement = null;
          }
        },
        get title(): string {
          return attributes.title ?? '';
        },
        set title(nextTitle: string) {
          attributes.title = nextTitle;
        },
        children: [],
        attributes,
        setAttribute(name: string, value: string): void {
          attributes[name] = value;
        },
        getAttribute(name: string): string | null {
          return name in attributes ? attributes[name]! : null;
        },
        removeAttribute(name: string): void {
          delete attributes[name];
        },
        append(...nodes: StubElement[]): void {
          el.children.push(...nodes);
        },
        addEventListener(): void {},
        focus(): void {
          if (!disabled) {
            activeElement = el;
          }
        },
      };
      return el;
    },
  };

  vi.stubGlobal('document', stubDocument);

  return {
    elementsById,
    getActiveElement: () => activeElement,
    setActiveElement: (el: StubElement | null) => {
      activeElement = el;
    },
  };
}

function createPanel(initialTypography: ReadingTypography = DEFAULT_READING_TYPOGRAPHY) {
  return createTypographyPanel(initialTypography, {
    onChange: vi.fn(),
    onThemeChange: vi.fn(),
    onReset: vi.fn(),
  });
}

describe('TypographyPanel fixed-layout disabled hint', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('hides #typography-disabled-hint and omits aria-describedby and title by default', () => {
    const dom = installStubDocument();
    createPanel();

    const hint = dom.elementsById.get('typography-disabled-hint');
    expect(hint).toBeDefined();
    expect(hint?.tagName).toBe('P');
    expect(hint?.className).toBe('typography-hint');
    expect(hint?.hidden).toBe(true);
    expect(hint?.textContent).toBe(EXPECTED_HINT_TEXT);

    for (const id of TYPOGRAPHY_CONTROL_IDS) {
      const control = dom.elementsById.get(id)!;
      expect(control.disabled).toBe(false);
      expect(control.getAttribute('aria-describedby')).toBeNull();
      expect(control.getAttribute('title')).toBeNull();
    }

    const themeSelect = dom.elementsById.get('typography-theme')!;
    const resetButton = dom.elementsById.get('typography-reset')!;
    expect(themeSelect.disabled).toBe(false);
    expect(themeSelect.getAttribute('aria-describedby')).toBeNull();
    expect(themeSelect.getAttribute('title')).toBeNull();
    expect(resetButton.disabled).toBe(false);
    expect(resetButton.getAttribute('aria-describedby')).toBeNull();
    expect(resetButton.getAttribute('title')).toBeNull();
  });

  it('shows #typography-disabled-hint and sets aria-describedby and title on all five typography controls when disabled', () => {
    const dom = installStubDocument();
    const panel = createPanel();

    panel.setTypographyDisabled(true);

    const hint = dom.elementsById.get('typography-disabled-hint')!;
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toBe(EXPECTED_HINT_TEXT);

    for (const id of TYPOGRAPHY_CONTROL_IDS) {
      const control = dom.elementsById.get(id)!;
      expect(control.disabled).toBe(true);
      expect(control.getAttribute('aria-describedby')).toBe('typography-disabled-hint');
      expect(control.getAttribute('title')).toBe(EXPECTED_HINT_TEXT);
    }

    const themeSelect = dom.elementsById.get('typography-theme')!;
    const resetButton = dom.elementsById.get('typography-reset')!;
    expect(themeSelect.disabled).toBe(false);
    expect(themeSelect.getAttribute('aria-describedby')).toBeNull();
    expect(themeSelect.getAttribute('title')).toBeNull();
    expect(resetButton.disabled).toBe(false);
    expect(resetButton.getAttribute('aria-describedby')).toBeNull();
    expect(resetButton.getAttribute('title')).toBeNull();
  });

  it('hides #typography-disabled-hint and clears attributes when re-enabled, even at FONT_SIZE_MIN or FONT_SIZE_MAX', () => {
    const dom = installStubDocument();
    const panel = createPanel({ ...DEFAULT_READING_TYPOGRAPHY, fontSize: FONT_SIZE_MIN });

    panel.setTypographyDisabled(true);
    panel.setTypographyDisabled(false);

    const hint = dom.elementsById.get('typography-disabled-hint')!;
    const decreaseButton = dom.elementsById.get('typography-font-size-decrease')!;
    const increaseButton = dom.elementsById.get('typography-font-size-increase')!;

    expect(hint.hidden).toBe(true);
    expect(decreaseButton.disabled).toBe(true);
    expect(increaseButton.disabled).toBe(false);

    for (const id of TYPOGRAPHY_CONTROL_IDS) {
      const control = dom.elementsById.get(id)!;
      expect(control.getAttribute('aria-describedby')).toBeNull();
      expect(control.getAttribute('title')).toBeNull();
    }

    panel.setValues({ ...DEFAULT_READING_TYPOGRAPHY, fontSize: FONT_SIZE_MAX });
    expect(hint.hidden).toBe(true);
    expect(decreaseButton.disabled).toBe(false);
    expect(increaseButton.disabled).toBe(true);

    for (const id of TYPOGRAPHY_CONTROL_IDS) {
      const control = dom.elementsById.get(id)!;
      expect(control.getAttribute('aria-describedby')).toBeNull();
      expect(control.getAttribute('title')).toBeNull();
    }
  });

  it('remains idempotent across repeated setTypographyDisabled and setDisabled calls', () => {
    const dom = installStubDocument();
    const panel = createPanel();
    const hint = dom.elementsById.get('typography-disabled-hint')!;
    const themeSelect = dom.elementsById.get('typography-theme')!;
    const resetButton = dom.elementsById.get('typography-reset')!;

    panel.setTypographyDisabled(true);
    panel.setDisabled(true);
    expect(hint.hidden).toBe(false);
    for (const id of TYPOGRAPHY_CONTROL_IDS) {
      const control = dom.elementsById.get(id)!;
      expect(control.disabled).toBe(true);
      expect(control.getAttribute('aria-describedby')).toBe('typography-disabled-hint');
      expect(control.getAttribute('title')).toBe(EXPECTED_HINT_TEXT);
    }

    panel.setDisabled(false);
    panel.setTypographyDisabled(false);
    expect(hint.hidden).toBe(true);
    for (const id of TYPOGRAPHY_CONTROL_IDS) {
      const control = dom.elementsById.get(id)!;
      expect(control.disabled).toBe(false);
      expect(control.getAttribute('aria-describedby')).toBeNull();
      expect(control.getAttribute('title')).toBeNull();
    }

    expect(themeSelect.disabled).toBe(false);
    expect(themeSelect.getAttribute('aria-describedby')).toBeNull();
    expect(themeSelect.getAttribute('title')).toBeNull();
    expect(resetButton.disabled).toBe(false);
    expect(resetButton.getAttribute('aria-describedby')).toBeNull();
    expect(resetButton.getAttribute('title')).toBeNull();
  });
});
