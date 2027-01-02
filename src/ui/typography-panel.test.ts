import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_READING_TYPOGRAPHY,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  type ReadingTypography,
} from '../renderer';
import { AI_SETTINGS_LIMITS } from '../storage/library-db';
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
  checked: boolean;
  tabIndex: number;
  htmlFor: string;
  hidden: boolean;
  disabled: boolean;
  title: string;
  readonly children: StubElement[];
  readonly attributes: Record<string, string>;
  readonly listeners: Map<string, Array<(event?: unknown) => void>>;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  append(...nodes: StubElement[]): void;
  addEventListener(event: string, listener: (event?: unknown) => void): void;
  dispatch(event: string, payload?: unknown): void;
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
      const listeners = new Map<string, Array<(event?: unknown) => void>>();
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
        checked: false,
        tabIndex: 0,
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
        listeners,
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
        addEventListener(event: string, listener: (event?: unknown) => void): void {
          const list = listeners.get(event) ?? [];
          list.push(listener);
          listeners.set(event, list);
        },
        dispatch(event: string, payload?: unknown): void {
          for (const listener of listeners.get(event) ?? []) {
            listener(payload);
          }
        },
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

  it('wraps #typography-keep-justified inside a full-row label with a span label text', () => {
    const dom = installStubDocument();
    const panel = createPanel();

    const findElement = (
      root: StubElement,
      predicate: (el: StubElement) => boolean,
    ): StubElement | null => {
      if (predicate(root)) return root;
      for (const child of root.children) {
        const match = findElement(child, predicate);
        if (match) return match;
      }
      return null;
    };

    const displayPanel = dom.elementsById.get('settings-tabpanel-display')!;
    const checkbox = dom.elementsById.get('typography-keep-justified')!;
    expect(checkbox).toBeDefined();
    expect(checkbox.tagName).toBe('INPUT');
    expect(checkbox.type).toBe('checkbox');
    expect(checkbox.className).toBe('typography-checkbox');

    const wrappingLabel = findElement(
      displayPanel,
      (el) => el.tagName === 'LABEL' && el.children.includes(checkbox),
    );
    expect(wrappingLabel).not.toBeNull();
    expect(wrappingLabel!.htmlFor).toBe('typography-keep-justified');
    expect(wrappingLabel!.className).toBe('typography-field typography-checkbox-field');

    const labelText = wrappingLabel!.children.find((child) => child !== checkbox);
    expect(labelText).toBeDefined();
    expect(labelText!.tagName).toBe('SPAN');
    expect(labelText!.className).toBe('typography-checkbox-label');
    expect(labelText!.textContent).toBe('Keep justified text on small screens');

    panel.setTypographyDisabled(true);
    expect(checkbox.disabled).toBe(true);
    expect(checkbox.getAttribute('aria-describedby')).toBe('typography-disabled-hint');
    expect(checkbox.getAttribute('title')).toBe(EXPECTED_HINT_TEXT);
  });
});

describe('TypographyPanel Settings › AI section', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function collectText(el: StubElement): string {
    return [el.textContent, ...el.children.map((child) => collectText(child))].join('');
  }

  it('defaults to Display tab, starts AI off with plain-language disclosure, and switches tabs via keyboard', () => {
    const dom = installStubDocument();
    const panel = createPanel();

    const displayTab = dom.elementsById.get('settings-tab-display')!;
    const aiTab = dom.elementsById.get('settings-tab-ai')!;
    const displayPanel = dom.elementsById.get('settings-tabpanel-display')!;
    const aiPanel = dom.elementsById.get('settings-tabpanel-ai')!;
    const enableToggle = dom.elementsById.get('ai-enabled-toggle')!;
    const keyInput = dom.elementsById.get('ai-api-key-input')!;
    const removeButton = dom.elementsById.get('ai-remove-key')!;
    const disclosure = dom.elementsById.get('ai-disclosure-summary')!;
    const status = dom.elementsById.get('ai-settings-status')!;

    expect(panel.getActiveTab()).toBe('display');
    expect(displayTab.getAttribute('aria-selected')).toBe('true');
    expect(aiTab.getAttribute('aria-selected')).toBe('false');
    expect(displayPanel.hidden).toBe(false);
    expect(aiPanel.hidden).toBe(true);
    expect(keyInput.type).toBe('text');

    // Switch to AI tab via ArrowRight keyboard navigation
    const preventDefault = vi.fn();
    displayTab.dispatch('keydown', { key: 'ArrowRight', preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(panel.getActiveTab()).toBe('ai');
    expect(displayPanel.hidden).toBe(true);
    expect(aiPanel.hidden).toBe(false);
    expect(dom.getActiveElement()).toBe(aiTab);

    // Off by default, masked password input, remove hidden
    expect(status.textContent).toContain('Off');
    expect(enableToggle.checked).toBe(false);
    expect(enableToggle.disabled).toBe(true);
    expect(keyInput.type).toBe('password');
    expect(removeButton.hidden).toBe(true);

    // Disclosure explains what is sent, to whom, cost, and browser-only storage
    const disclosureText = collectText(disclosure);
    expect(disclosureText).toMatch(/chapter text up to your reading position/i);
    expect(disclosureText).toMatch(/Anthropic/i);
    expect(disclosureText).toMatch(/cost you money/i);
    expect(disclosureText).toMatch(/only in this browser/i);

    // Switching back to Display tab or hiding the panel clears unsaved input and removes password type
    keyInput.value = 'unsaved-draft-key';
    aiTab.dispatch('keydown', { key: 'Home', preventDefault });
    expect(panel.getActiveTab()).toBe('display');
    expect(keyInput.value).toBe('');
    expect(keyInput.type).toBe('text');

    panel.setActiveTab('ai');
    expect(keyInput.type).toBe('password');
    keyInput.value = 'unsaved-draft-key';
    panel.setHidden(true);
    expect(keyInput.value).toBe('');
    expect(keyInput.type).toBe('text');
    panel.setHidden(false);
    expect(keyInput.type).toBe('password');
  });

  it('validates empty keys, clears input on save, displays masked key, toggles enabled, and removes in one step', () => {
    const dom = installStubDocument();
    const onSaveAiKey = vi.fn();
    const onRemoveAiKey = vi.fn();
    const onToggleAiEnabled = vi.fn();

    const panel = createTypographyPanel(DEFAULT_READING_TYPOGRAPHY, {
      onChange: vi.fn(),
      onThemeChange: vi.fn(),
      onReset: vi.fn(),
      onSaveAiKey,
      onRemoveAiKey,
      onToggleAiEnabled,
    });

    const form = dom.elementsById.get('ai-key-form')!;
    const keyInput = dom.elementsById.get('ai-api-key-input')!;
    const keyError = dom.elementsById.get('ai-key-error')!;
    const removeButton = dom.elementsById.get('ai-remove-key')!;
    const savedKeyBox = dom.elementsById.get('ai-saved-key-box')!;
    const savedKeyMask = dom.elementsById.get('ai-saved-key-mask')!;
    const enableToggle = dom.elementsById.get('ai-enabled-toggle')!;

    // Submitting blank key shows accessible error and does not invoke callback
    keyInput.value = '   ';
    form.dispatch('submit', { preventDefault: vi.fn() });
    expect(onSaveAiKey).not.toHaveBeenCalled();
    expect(keyError.hidden).toBe(false);
    expect(keyInput.getAttribute('aria-invalid')).toBe('true');

    // Submitting a real key clears the input and invokes callback with trimmed key
    const testKey = 'example-key-panel-4321';
    keyInput.value = `  ${testKey}  `;
    form.dispatch('submit', { preventDefault: vi.fn() });
    expect(onSaveAiKey).toHaveBeenCalledWith(testKey);
    expect(keyInput.value).toBe('');
    expect(keyError.hidden).toBe(true);

    // Updating panel state masks the key and reveals one-step Remove button
    panel.setAiSettings({ enabled: false, hasKey: true, maskedKey: '••••••••4321' });
    expect(savedKeyBox.hidden).toBe(false);
    expect(savedKeyMask.textContent).toBe('Saved key: ••••••••4321');
    expect(savedKeyMask.textContent).not.toContain(testKey);
    expect(removeButton.hidden).toBe(false);
    expect(enableToggle.disabled).toBe(false);
    expect(enableToggle.checked).toBe(false);

    // Toggling enable checkbox invokes callback
    enableToggle.checked = true;
    enableToggle.dispatch('change');
    expect(onToggleAiEnabled).toHaveBeenCalledWith(true);

    // One-step remove invokes callback and returns focus to input
    removeButton.dispatch('click');
    expect(onRemoveAiKey).toHaveBeenCalledTimes(1);
    expect(dom.getActiveElement()).toBe(keyInput);
  });

  it('exposes model choice defaulting to claude-sonnet-5-6, shows cost note before Test key button, and renders accessible test feedback', () => {
    const dom = installStubDocument();
    const onSelectAiModel = vi.fn();
    const onTestAiKey = vi.fn();

    const panel = createTypographyPanel(DEFAULT_READING_TYPOGRAPHY, {
      onChange: vi.fn(),
      onThemeChange: vi.fn(),
      onReset: vi.fn(),
      onSelectAiModel,
      onTestAiKey,
    });

    const modelInput = dom.elementsById.get('ai-model-input')!;
    const modelSuggestions = dom.elementsById.get('ai-model-suggestions')!;
    const savedKeyBox = dom.elementsById.get('ai-saved-key-box')!;
    const costNote = dom.elementsById.get('ai-test-key-note')!;
    const testButton = dom.elementsById.get('ai-test-key')!;
    const testStatus = dom.elementsById.get('ai-test-status')!;
    const testError = dom.elementsById.get('ai-test-error')!;

    expect(modelInput.value).toBe('claude-sonnet-5-6');
    expect(modelInput.getAttribute('list')).toBe('ai-model-suggestions');
    expect(modelSuggestions.children.length).toBeGreaterThan(0);
    expect(testButton.disabled).toBe(true);
    expect(testButton.getAttribute('aria-describedby')).toBe('ai-test-key-note');
    expect(costNote.textContent).toMatch(/small request|bills your account/i);

    // Cost note appears before Test key button inside saved-key box
    const costNoteIdx = savedKeyBox.children.indexOf(costNote);
    const testActionsIdx = savedKeyBox.children.findIndex((child) => child.children.includes(testButton));
    expect(costNoteIdx).toBeGreaterThanOrEqual(0);
    expect(testActionsIdx).toBeGreaterThan(costNoteIdx);

    // Model selection fires callback (free-text input)
    modelInput.value = 'claude-haiku-4-5';
    modelInput.dispatch('change');
    expect(onSelectAiModel).toHaveBeenCalledWith('claude-haiku-4-5');

    // Clicking Test key while no key is saved does nothing
    testButton.dispatch('click');
    expect(onTestAiKey).not.toHaveBeenCalled();

    // With key saved, Test key is enabled and invokes callback
    panel.setAiSettings({
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••4321',
      model: 'claude-haiku-4-5',
      testState: { status: 'idle', message: '' },
    });
    expect(testButton.disabled).toBe(false);
    testButton.dispatch('click');
    expect(onTestAiKey).toHaveBeenCalledTimes(1);

    // Testing state keeps button focusable with aria-disabled and aria-busy, ignores duplicate clicks, and announces via polite status live region
    testButton.focus();
    panel.setAiSettings({
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••4321',
      model: 'claude-haiku-4-5',
      testState: { status: 'testing', message: 'Testing Anthropic API key…' },
    });
    expect(testButton.disabled).toBe(false);
    expect(testButton.getAttribute('aria-disabled')).toBe('true');
    expect(testButton.getAttribute('aria-busy')).toBe('true');
    expect(dom.getActiveElement()).toBe(testButton);
    testButton.dispatch('click');
    expect(onTestAiKey).toHaveBeenCalledTimes(1);
    expect(testStatus.hidden).toBe(false);
    expect(testStatus.getAttribute('role')).toBe('status');
    expect(testError.hidden).toBe(true);

    // Error state clears aria-disabled/aria-busy, keeps focus, shows accessible alert, and clears status region
    panel.setAiSettings({
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••4321',
      model: 'claude-haiku-4-5',
      testState: { status: 'error', message: 'Anthropic rejected your API key (401).' },
    });
    expect(testButton.disabled).toBe(false);
    expect(testButton.getAttribute('aria-disabled')).toBeNull();
    expect(testButton.getAttribute('aria-busy')).toBeNull();
    expect(dom.getActiveElement()).toBe(testButton);
    expect(testStatus.hidden).toBe(true);
    expect(testError.hidden).toBe(false);
    expect(testError.getAttribute('role')).toBe('alert');
    expect(testError.textContent).toContain('401');

    // Success state shows status and clears alert
    panel.setAiSettings({
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••4321',
      model: 'claude-haiku-4-5',
      testState: { status: 'success', message: 'Connection succeeded with claude-haiku-4-5.' },
    });
    expect(testButton.disabled).toBe(false);
    expect(testButton.getAttribute('aria-disabled')).toBeNull();
    expect(testButton.getAttribute('aria-busy')).toBeNull();
    expect(dom.getActiveElement()).toBe(testButton);
    expect(testError.hidden).toBe(true);
    expect(testStatus.hidden).toBe(false);
    expect(testStatus.textContent).toContain('Connection succeeded');

    // Reload-required state shows polite status with Reload button, hides alert, and invokes callback
    const reloadButton = dom.elementsById.get('ai-test-reload')!;
    expect(reloadButton.hidden).toBe(true);
    panel.setAiSettings({
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••4321',
      model: 'claude-haiku-4-5',
      testState: {
        status: 'reload-required',
        message: 'Katha was updated while this page was open. Reload to finish updating, then try again.',
      },
    });
    expect(testButton.disabled).toBe(false);
    expect(testButton.getAttribute('aria-disabled')).toBeNull();
    expect(testButton.getAttribute('aria-busy')).toBeNull();
    expect(testError.hidden).toBe(true);
    expect(testStatus.hidden).toBe(false);
    expect(testStatus.getAttribute('role')).toBe('status');
    expect(testStatus.getAttribute('aria-live')).toBe('polite');
    expect(testStatus.textContent).toBe(
      'Katha was updated while this page was open. Reload to finish updating, then try again.',
    );
    expect(reloadButton.hidden).toBe(false);

    // Removing the key disables the hidden test button and clears busy/aria-disabled attributes
    panel.setAiSettings({
      enabled: false,
      hasKey: false,
      maskedKey: '',
      model: 'claude-haiku-4-5',
      testState: { status: 'idle', message: '' },
    });
    expect(reloadButton.hidden).toBe(true);
    expect(testButton.disabled).toBe(true);
    expect(testButton.getAttribute('aria-disabled')).toBeNull();
    expect(testButton.getAttribute('aria-busy')).toBeNull();
  });

  it('renders Settings > AI > Illustrations off by default, supports provider/model selection, key masking, and one-step removal', () => {
    const dom = installStubDocument();
    const onToggleIllustrationsEnabled = vi.fn();
    const onSelectIllustrationProvider = vi.fn();
    const onSelectIllustrationModel = vi.fn();
    const onSaveIllustrationKey = vi.fn();
    const onRemoveIllustrationKey = vi.fn();

    const panel = createTypographyPanel(DEFAULT_READING_TYPOGRAPHY, {
      onChange: vi.fn(),
      onThemeChange: vi.fn(),
      onReset: vi.fn(),
      onToggleIllustrationsEnabled,
      onSelectIllustrationProvider,
      onSelectIllustrationModel,
      onSaveIllustrationKey,
      onRemoveIllustrationKey,
    });

    const toggle = dom.elementsById.get('ai-illustrations-enabled-toggle')!;
    const providerSelect = dom.elementsById.get('ai-illustrations-provider')!;
    const modelSelect = dom.elementsById.get('ai-illustrations-model')!;
    const keyInput = dom.elementsById.get('ai-illustrations-api-key-input')!;
    const keyForm = dom.elementsById.get('ai-illustrations-key-form')!;
    const keyError = dom.elementsById.get('ai-illustrations-key-error')!;
    const removeButton = dom.elementsById.get('ai-illustrations-remove-key')!;
    const disclosure = dom.elementsById.get('ai-illustrations-disclosure')!;
    const savedMask = dom.elementsById.get('ai-illustrations-saved-key-mask')!;

    // Default state: off, toggle disabled until key saved, plain-language disclosure present
    const collectStubText = (node: StubElement): string =>
      [node.textContent, ...node.children.map(collectStubText)].join(' ');
    expect(toggle.checked).toBe(false);
    expect(toggle.disabled).toBe(true);
    expect(removeButton.hidden).toBe(true);
    const disclosureText = collectStubText(disclosure);
    expect(disclosureText).toContain('costs you money');
    expect(disclosureText).toContain('short scene description');

    // Submitting blank key shows validation error and does not call handler
    keyInput.value = '   ';
    keyForm.dispatch('submit', { preventDefault: vi.fn() });
    expect(onSaveIllustrationKey).not.toHaveBeenCalled();
    expect(keyError.hidden).toBe(false);

    // Submitting a key clears the input and calls onSaveIllustrationKey
    keyInput.value = 'img-demo-key-9999';
    keyForm.dispatch('submit', { preventDefault: vi.fn() });
    expect(onSaveIllustrationKey).toHaveBeenCalledWith('img-demo-key-9999');
    expect(keyInput.value).toBe('');
    expect(keyError.hidden).toBe(true);

    // Switching provider updates options and notifies controller
    providerSelect.value = 'google';
    providerSelect.dispatch('change');
    expect(onSelectIllustrationProvider).toHaveBeenCalledWith('google');

    // Switching model notifies controller
    modelSelect.value = 'imagen-3.0-fast-generate-001';
    modelSelect.dispatch('change');
    expect(onSelectIllustrationModel).toHaveBeenCalledWith('imagen-3.0-fast-generate-001');

    // Updating settings with a saved key enables toggle, shows masked key, and enables one-step removal
    panel.setIllustrationSettings?.({
      enabled: true,
      hasKey: true,
      maskedKey: '••••••••9999',
      provider: 'google',
      model: 'imagen-3.0-fast-generate-001',
    });
    expect(toggle.disabled).toBe(false);
    expect(toggle.checked).toBe(true);
    expect(savedMask.textContent).toContain('••••••••9999');
    expect(removeButton.hidden).toBe(false);

    // Toggling off invokes callback
    toggle.checked = false;
    toggle.dispatch('change');
    expect(onToggleIllustrationsEnabled).toHaveBeenCalledWith(false);

    // Clicking Remove illustration key calls onRemoveIllustrationKey in one step
    removeButton.dispatch('click');
    expect(onRemoveIllustrationKey).toHaveBeenCalledTimes(1);
  });

  it('supports Test key button, note, testing, success, and error states in Settings > AI > Illustrations', () => {
    const dom = installStubDocument();
    const onTestIllustrationKey = vi.fn();
    const panel = createTypographyPanel(DEFAULT_READING_TYPOGRAPHY, {
      onChange: vi.fn(),
      onReset: vi.fn(),
      onTestIllustrationKey,
    });

    const testButton = dom.elementsById.get('ai-illustrations-test-key')!;
    const testNote = dom.elementsById.get('ai-illustrations-test-key-note')!;
    const testStatus = dom.elementsById.get('ai-illustrations-test-status')!;
    const testError = dom.elementsById.get('ai-illustrations-test-error')!;

    expect(testButton.disabled).toBe(true);
    expect(testButton.getAttribute('aria-describedby')).toBe('ai-illustrations-test-key-note');
    expect(testNote.textContent).toContain('OpenAI');

    // Clicking while no key saved does nothing
    testButton.dispatch('click');
    expect(onTestIllustrationKey).not.toHaveBeenCalled();

    // With a saved key, Test key is enabled and invokes callback
    panel.setIllustrationSettings?.({
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••4321',
      provider: 'openai',
      model: 'gpt-image-1',
      testState: { status: 'idle', message: '' },
    });
    expect(testButton.disabled).toBe(false);
    testButton.dispatch('click');
    expect(onTestIllustrationKey).toHaveBeenCalledTimes(1);

    // Testing state keeps button focusable with aria-disabled and aria-busy and ignores duplicate clicks
    testButton.focus();
    panel.setIllustrationSettings?.({
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••4321',
      provider: 'openai',
      model: 'gpt-image-1',
      testState: { status: 'testing', message: 'Testing OpenAI API key…' },
    });
    expect(testButton.disabled).toBe(false);
    expect(testButton.getAttribute('aria-disabled')).toBe('true');
    expect(testButton.getAttribute('aria-busy')).toBe('true');
    expect(dom.getActiveElement()).toBe(testButton);
    testButton.dispatch('click');
    expect(onTestIllustrationKey).toHaveBeenCalledTimes(1);
    expect(testStatus.hidden).toBe(false);
    expect(testError.hidden).toBe(true);

    // Success state clears aria-disabled/aria-busy, keeps focus, and displays polite status
    panel.setIllustrationSettings?.({
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••4321',
      provider: 'openai',
      model: 'gpt-image-1',
      testState: { status: 'success', message: 'Connection succeeded with OpenAI (gpt-image-1).' },
    });
    expect(testButton.disabled).toBe(false);
    expect(testButton.getAttribute('aria-disabled')).toBeNull();
    expect(testButton.getAttribute('aria-busy')).toBeNull();
    expect(dom.getActiveElement()).toBe(testButton);
    expect(testStatus.hidden).toBe(false);
    expect(testStatus.textContent).toContain('Connection succeeded');
    expect(testError.hidden).toBe(true);

    // Error state clears aria-disabled/aria-busy, keeps focus, and displays alert error
    panel.setIllustrationSettings?.({
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••4321',
      provider: 'openai',
      model: 'gpt-image-1',
      testState: { status: 'error', message: 'OpenAI rejected your API key (401).' },
    });
    expect(testButton.disabled).toBe(false);
    expect(testButton.getAttribute('aria-disabled')).toBeNull();
    expect(testButton.getAttribute('aria-busy')).toBeNull();
    expect(dom.getActiveElement()).toBe(testButton);
    expect(testStatus.hidden).toBe(true);
    expect(testError.hidden).toBe(false);
    expect(testError.textContent).toContain('401');

    // Removing the key disables the hidden test button and clears busy/aria-disabled attributes
    panel.setIllustrationSettings?.({
      enabled: false,
      hasKey: false,
      maskedKey: '',
      provider: 'openai',
      model: 'gpt-image-1',
      testState: { status: 'idle', message: '' },
    });
    expect(testButton.disabled).toBe(true);
    expect(testButton.getAttribute('aria-disabled')).toBeNull();
    expect(testButton.getAttribute('aria-busy')).toBeNull();
  });

  it('clears the old masked key and disables Test key and toggle immediately when switching to another provider', () => {
    const dom = installStubDocument();
    const onSelectIllustrationProvider = vi.fn();
    const onTestIllustrationKey = vi.fn();
    const panel = createTypographyPanel(DEFAULT_READING_TYPOGRAPHY, {
      onChange: vi.fn(),
      onReset: vi.fn(),
      onSelectIllustrationProvider,
      onTestIllustrationKey,
    });

    const providerSelect = dom.elementsById.get('ai-illustrations-provider')!;
    const toggle = dom.elementsById.get('ai-illustrations-enabled-toggle')!;
    const testButton = dom.elementsById.get('ai-illustrations-test-key')!;
    const testStatus = dom.elementsById.get('ai-illustrations-test-status')!;
    const statusText = dom.elementsById.get('ai-illustrations-status')!;
    const savedKeyBox = dom.elementsById.get('ai-illustrations-saved-key-box')!;
    const savedMask = dom.elementsById.get('ai-illustrations-saved-key-mask')!;
    const removeButton = dom.elementsById.get('ai-illustrations-remove-key')!;

    // Start with OpenAI configured, enabled, and tested
    panel.setIllustrationSettings?.({
      enabled: true,
      hasKey: true,
      maskedKey: '••••••••1234',
      provider: 'openai',
      model: 'gpt-image-1',
      testState: { status: 'success', message: 'Connection succeeded with OpenAI (gpt-image-1).' },
    });
    expect(toggle.disabled).toBe(false);
    expect(toggle.checked).toBe(true);
    expect(testButton.disabled).toBe(false);
    expect(savedKeyBox.hidden).toBe(false);
    expect(savedMask.textContent).toContain('••••••••1234');
    expect(statusText.textContent).toContain('OpenAI');

    // Switch provider to Google Imagen: immediately clears OpenAI masked key and disables controls
    providerSelect.value = 'google';
    providerSelect.dispatch('change');
    expect(onSelectIllustrationProvider).toHaveBeenCalledWith('google');
    expect(savedKeyBox.hidden).toBe(true);
    expect(savedMask.textContent).toBe('');
    expect(removeButton.hidden).toBe(true);
    expect(toggle.checked).toBe(false);
    expect(toggle.disabled).toBe(true);
    expect(testButton.disabled).toBe(true);
    expect(testStatus.hidden).toBe(true);
    expect(statusText.textContent).toBe('Status: Off — no illustration key saved.');

    // Clicking disabled Test key does not fire callback
    testButton.dispatch('click');
    expect(onTestIllustrationKey).not.toHaveBeenCalled();

    // Switching back to OpenAI and receiving restored settings re-enables controls
    panel.setIllustrationSettings?.({
      enabled: true,
      hasKey: true,
      maskedKey: '••••••••1234',
      provider: 'openai',
      model: 'gpt-image-1',
      testState: { status: 'idle', message: '' },
    });
    expect(savedKeyBox.hidden).toBe(false);
    expect(savedMask.textContent).toContain('••••••••1234');
    expect(toggle.disabled).toBe(false);
    expect(toggle.checked).toBe(true);
    expect(testButton.disabled).toBe(false);
  });

  it('links both AI key inputs to their error alerts via aria-describedby, clears errors on non-empty input or tab/panel close, and wraps #ai-illustrations-heading in an h3', () => {
    const dom = installStubDocument();
    const panel = createPanel();

    const aiKeyInput = dom.elementsById.get('ai-api-key-input')!;
    const aiKeyForm = dom.elementsById.get('ai-key-form')!;
    const aiKeyError = dom.elementsById.get('ai-key-error')!;

    const illustrationsSection = dom.elementsById.get('ai-illustrations-section')!;
    const illustrationsHeading = dom.elementsById.get('ai-illustrations-heading')!;
    const illustrationsKeyInput = dom.elementsById.get('ai-illustrations-api-key-input')!;
    const illustrationsKeyForm = dom.elementsById.get('ai-illustrations-key-form')!;
    const illustrationsKeyError = dom.elementsById.get('ai-illustrations-key-error')!;

    const aiEnableToggle = dom.elementsById.get('ai-enabled-toggle')!;
    const illustrationsEnableToggle = dom.elementsById.get('ai-illustrations-enabled-toggle')!;
    const localPortInput = dom.elementsById.get('ai-local-port')!;
    const providerSelect = dom.elementsById.get('ai-provider-select')!;

    // Disclosure summaries stay on the toggles; key inputs link directly to their error alerts without repeating disclosures
    expect(aiEnableToggle.getAttribute('aria-describedby')).toBe('ai-disclosure-summary');
    expect(illustrationsEnableToggle.getAttribute('aria-describedby')).toBe('ai-illustrations-disclosure');
    expect(aiKeyInput.getAttribute('aria-describedby')).toBe('ai-key-error');
    expect(illustrationsKeyInput.getAttribute('aria-describedby')).toBe('ai-illustrations-key-error');
    expect(localPortInput.getAttribute('aria-describedby')).toBe('ai-local-port-error ai-local-help');

    // #ai-illustrations-heading button is wrapped in an <h3 class="ai-subsection-title"> inside #ai-illustrations-section
    const headingWrapper = illustrationsSection.children[0];
    expect(headingWrapper?.tagName).toBe('H3');
    expect(headingWrapper?.className).toBe('ai-subsection-title');
    expect(headingWrapper?.children).toContain(illustrationsHeading);
    expect(illustrationsHeading.tagName).toBe('BUTTON');

    // Anthropic key: empty submit sets error with "an Anthropic", aria-invalid + aria-errormessage; whitespace keeps it; non-empty clears it
    panel.setActiveTab('ai');
    aiKeyInput.value = '';
    aiKeyForm.dispatch('submit', { preventDefault: vi.fn() });
    expect(aiKeyError.hidden).toBe(false);
    expect(aiKeyError.textContent).toBe('Enter an Anthropic API key before saving.');
    expect(aiKeyInput.getAttribute('aria-invalid')).toBe('true');
    expect(aiKeyInput.getAttribute('aria-errormessage')).toBe('ai-key-error');

    // OpenAI uses "an"; Google Gemini uses "a"
    providerSelect.value = 'openai';
    providerSelect.dispatch('change');
    aiKeyForm.dispatch('submit', { preventDefault: vi.fn() });
    expect(aiKeyError.textContent).toBe('Enter an OpenAI API key before saving.');

    providerSelect.value = 'google';
    providerSelect.dispatch('change');
    aiKeyForm.dispatch('submit', { preventDefault: vi.fn() });
    expect(aiKeyError.textContent).toBe('Enter a Google Gemini API key before saving.');

    providerSelect.value = 'anthropic';
    providerSelect.dispatch('change');
    aiKeyForm.dispatch('submit', { preventDefault: vi.fn() });
    expect(aiKeyError.textContent).toBe('Enter an Anthropic API key before saving.');

    aiKeyInput.value = '   ';
    aiKeyInput.dispatch('input');
    expect(aiKeyError.hidden).toBe(false);
    expect(aiKeyInput.getAttribute('aria-invalid')).toBe('true');
    expect(aiKeyInput.getAttribute('aria-errormessage')).toBe('ai-key-error');

    aiKeyInput.value = 'example-typed-key';
    aiKeyInput.dispatch('input');
    expect(aiKeyError.hidden).toBe(true);
    expect(aiKeyError.textContent).toBe('');
    expect(aiKeyInput.getAttribute('aria-invalid')).toBeNull();
    expect(aiKeyInput.getAttribute('aria-errormessage')).toBeNull();

    // Illustrations key: empty submit sets error; whitespace-only input keeps it; non-empty input clears it
    illustrationsKeyInput.value = '';
    illustrationsKeyForm.dispatch('submit', { preventDefault: vi.fn() });
    expect(illustrationsKeyError.hidden).toBe(false);
    expect(illustrationsKeyError.textContent).not.toBe('');
    expect(illustrationsKeyInput.getAttribute('aria-invalid')).toBe('true');
    expect(illustrationsKeyInput.getAttribute('aria-errormessage')).toBe('ai-illustrations-key-error');

    illustrationsKeyInput.value = '   ';
    illustrationsKeyInput.dispatch('input');
    expect(illustrationsKeyError.hidden).toBe(false);
    expect(illustrationsKeyInput.getAttribute('aria-invalid')).toBe('true');
    expect(illustrationsKeyInput.getAttribute('aria-errormessage')).toBe('ai-illustrations-key-error');

    illustrationsKeyInput.value = 'example-image-key';
    illustrationsKeyInput.dispatch('input');
    expect(illustrationsKeyError.hidden).toBe(true);
    expect(illustrationsKeyError.textContent).toBe('');
    expect(illustrationsKeyInput.getAttribute('aria-invalid')).toBeNull();
    expect(illustrationsKeyInput.getAttribute('aria-errormessage')).toBeNull();

    // Switching back to Display tab clears stale visible error alerts and aria-invalid
    aiKeyInput.value = '';
    aiKeyForm.dispatch('submit', { preventDefault: vi.fn() });
    illustrationsKeyInput.value = '';
    illustrationsKeyForm.dispatch('submit', { preventDefault: vi.fn() });
    expect(aiKeyError.hidden).toBe(false);
    expect(illustrationsKeyError.hidden).toBe(false);

    panel.setActiveTab('display');
    expect(aiKeyError.hidden).toBe(true);
    expect(aiKeyError.textContent).toBe('');
    expect(aiKeyInput.getAttribute('aria-invalid')).toBeNull();
    expect(illustrationsKeyError.hidden).toBe(true);
    expect(illustrationsKeyError.textContent).toBe('');
    expect(illustrationsKeyInput.getAttribute('aria-invalid')).toBeNull();

    // Hiding the panel also clears stale visible error alerts and aria-invalid
    panel.setActiveTab('ai');
    aiKeyForm.dispatch('submit', { preventDefault: vi.fn() });
    illustrationsKeyForm.dispatch('submit', { preventDefault: vi.fn() });
    expect(aiKeyError.hidden).toBe(false);
    expect(illustrationsKeyError.hidden).toBe(false);

    panel.setHidden(true);
    expect(aiKeyError.hidden).toBe(true);
    expect(aiKeyInput.getAttribute('aria-invalid')).toBeNull();
    expect(illustrationsKeyError.hidden).toBe(true);
    expect(illustrationsKeyInput.getAttribute('aria-invalid')).toBeNull();
  });

  it('defers #ai-custom-url-input validation to change/submit, omits aria-live on #ai-custom-origin-preview, clears #ai-local-port-error on input, and clears errors on provider switch', () => {
    const dom = installStubDocument();
    const onSaveCustomAiUrl = vi.fn();
    const panel = createTypographyPanel(DEFAULT_READING_TYPOGRAPHY, {
      onChange: vi.fn(),
      onThemeChange: vi.fn(),
      onReset: vi.fn(),
      onSaveCustomAiUrl,
    });

    const providerSelect = dom.elementsById.get('ai-provider-select')!;
    const customUrlForm = dom.elementsById.get('ai-custom-url-form')!;
    const customUrlInput = dom.elementsById.get('ai-custom-url-input')!;
    const customOriginPreview = dom.elementsById.get('ai-custom-origin-preview')!;
    const customUrlError = dom.elementsById.get('ai-custom-url-error')!;
    const localPortInput = dom.elementsById.get('ai-local-port')!;
    const localPortError = dom.elementsById.get('ai-local-port-error')!;

    // #ai-custom-origin-preview must not carry aria-live="polite"
    expect(customOriginPreview.getAttribute('aria-live')).toBeNull();

    // Switch to Custom provider and type partial text "h": must not show error or aria-invalid
    providerSelect.value = 'custom';
    providerSelect.dispatch('change');
    customUrlInput.value = 'h';
    customUrlInput.dispatch('input');
    expect(customUrlError.hidden).toBe(true);
    expect(customUrlError.textContent).toBe('');
    expect(customUrlInput.getAttribute('aria-invalid')).toBeNull();
    expect(customOriginPreview.hidden).toBe(true);
    expect(customOriginPreview.getAttribute('aria-live')).toBeNull();

    // Committing invalid URL via change shows error and aria-invalid
    customUrlInput.dispatch('change');
    expect(customUrlError.hidden).toBe(false);
    expect(customUrlError.textContent).not.toBe('');
    expect(customUrlInput.getAttribute('aria-invalid')).toBe('true');

    // Subsequent typing clears the error and aria-invalid without re-validating mid-keystroke
    customUrlInput.value = 'ht';
    customUrlInput.dispatch('input');
    expect(customUrlError.hidden).toBe(true);
    expect(customUrlError.textContent).toBe('');
    expect(customUrlInput.getAttribute('aria-invalid')).toBeNull();

    // Submitting an empty or invalid URL shows error, sets aria-invalid, and focuses input
    customUrlInput.value = '   ';
    customUrlForm.dispatch('submit', { preventDefault: vi.fn() });
    expect(onSaveCustomAiUrl).not.toHaveBeenCalled();
    expect(customUrlError.hidden).toBe(false);
    expect(customUrlInput.getAttribute('aria-invalid')).toBe('true');
    expect(dom.getActiveElement()).toBe(customUrlInput);

    // Switching provider away clears #ai-custom-url-error and aria-invalid
    providerSelect.value = 'local';
    providerSelect.dispatch('change');
    expect(customUrlError.hidden).toBe(true);
    expect(customUrlError.textContent).toBe('');
    expect(customUrlInput.getAttribute('aria-invalid')).toBeNull();

    // Invalid local port on change sets error and aria-invalid; typing clears them
    localPortInput.value = '99999';
    localPortInput.dispatch('change');
    expect(localPortError.hidden).toBe(false);
    expect(localPortError.textContent).toContain('port');
    expect(localPortInput.getAttribute('aria-invalid')).toBe('true');

    localPortInput.value = '11434';
    localPortInput.dispatch('input');
    expect(localPortError.hidden).toBe(true);
    expect(localPortError.textContent).toBe('');
    expect(localPortInput.getAttribute('aria-invalid')).toBeNull();

    // Trigger local port error again, then switch provider via select -> clears error
    localPortInput.value = '0';
    localPortInput.dispatch('change');
    expect(localPortError.hidden).toBe(false);
    expect(localPortInput.getAttribute('aria-invalid')).toBe('true');

    providerSelect.value = 'anthropic';
    providerSelect.dispatch('change');
    expect(localPortError.hidden).toBe(true);
    expect(localPortError.textContent).toBe('');
    expect(localPortInput.getAttribute('aria-invalid')).toBeNull();

    // Trigger errors again and verify setAiSettings with providerChanged clears them
    providerSelect.value = 'local';
    providerSelect.dispatch('change');
    localPortInput.value = '70000';
    localPortInput.dispatch('change');
    expect(localPortError.hidden).toBe(false);

    panel.setAiSettings({
      enabled: false,
      hasKey: false,
      maskedKey: '',
      provider: 'custom',
      customBaseUrl: 'https://saved.example.test/v1',
      customOriginAcknowledged: false,
    });
    expect(localPortError.hidden).toBe(true);
    expect(localPortInput.getAttribute('aria-invalid')).toBeNull();
    expect(customUrlError.hidden).toBe(true);
    expect(customOriginPreview.hidden).toBe(false);
    expect(customOriginPreview.textContent).toContain('Final origin: https://saved.example.test');

    // Returning to Custom after switching away with a saved customBaseUrl still displays saved origin preview cleanly
    customUrlInput.value = 'http://bad.example.test';
    customUrlInput.dispatch('change');
    expect(customUrlError.hidden).toBe(false);

    providerSelect.value = 'anthropic';
    providerSelect.dispatch('change');
    expect(customUrlError.hidden).toBe(true);
    expect(customOriginPreview.hidden).toBe(true);

    providerSelect.value = 'custom';
    providerSelect.dispatch('change');
    expect(customUrlError.hidden).toBe(true);
    expect(customUrlInput.getAttribute('aria-invalid')).toBeNull();
    expect(customUrlInput.value).toBe('https://saved.example.test/v1');
    expect(customOriginPreview.hidden).toBe(false);
    expect(customOriginPreview.textContent).toContain('Final origin: https://saved.example.test');
  });

  it('includes visible button text at the start of font size stepper aria-labels in enabled and fixed-layout disabled states', () => {
    const dom = installStubDocument();
    const panel = createPanel();

    const decreaseButton = dom.elementsById.get('typography-font-size-decrease')!;
    const increaseButton = dom.elementsById.get('typography-font-size-increase')!;

    const assertLabels = () => {
      expect(decreaseButton.textContent).toBe('A-');
      expect(decreaseButton.getAttribute('aria-label')).toBe('A- Decrease font size');
      expect(decreaseButton.getAttribute('aria-label')?.startsWith(decreaseButton.textContent)).toBe(true);

      expect(increaseButton.textContent).toBe('A+');
      expect(increaseButton.getAttribute('aria-label')).toBe('A+ Increase font size');
      expect(increaseButton.getAttribute('aria-label')?.startsWith(increaseButton.textContent)).toBe(true);
    };

    assertLabels();

    panel.setTypographyDisabled(true);
    expect(decreaseButton.disabled).toBe(true);
    expect(increaseButton.disabled).toBe(true);
    assertLabels();

    panel.setTypographyDisabled(false);
    expect(decreaseButton.disabled).toBe(false);
    expect(increaseButton.disabled).toBe(false);
    assertLabels();
  });

  it('rejects oversized AI and illustration API keys above 512 chars, keeps input focused and intact, and accepts 512-char keys', () => {
    const dom = installStubDocument();
    const onSaveAiKey = vi.fn();
    const onSaveIllustrationKey = vi.fn();

    const panel = createTypographyPanel(DEFAULT_READING_TYPOGRAPHY, {
      onChange: vi.fn(),
      onThemeChange: vi.fn(),
      onReset: vi.fn(),
      onSaveAiKey,
      onSaveIllustrationKey,
    });
    panel.setActiveTab('ai');

    const maxLen = AI_SETTINGS_LIMITS.maxApiKeyLength;
    const exactKey = 'a'.repeat(maxLen);
    const oversizedKey = 'b'.repeat(maxLen + 1);
    const stillOversizedKey = 'c'.repeat(maxLen + 2);

    // Text AI key form: 513-char key is rejected without calling callback or clearing input
    const aiKeyForm = dom.elementsById.get('ai-key-form')!;
    const aiKeyInput = dom.elementsById.get('ai-api-key-input')!;
    const aiKeyError = dom.elementsById.get('ai-key-error')!;

    expect(aiKeyInput.getAttribute('maxlength')).toBeNull();
    aiKeyInput.value = oversizedKey;
    aiKeyForm.dispatch('submit', { preventDefault: vi.fn() });
    expect(onSaveAiKey).not.toHaveBeenCalled();
    expect(aiKeyInput.value).toBe(oversizedKey);
    expect(aiKeyError.hidden).toBe(false);
    expect(aiKeyError.textContent).toContain(String(maxLen));
    expect(aiKeyInput.getAttribute('aria-invalid')).toBe('true');
    expect(dom.getActiveElement()).toBe(aiKeyInput);

    // Editing to another oversized value or whitespace-only keeps the error visible
    aiKeyInput.value = stillOversizedKey;
    aiKeyInput.dispatch('input');
    expect(aiKeyError.hidden).toBe(false);
    expect(aiKeyInput.getAttribute('aria-invalid')).toBe('true');

    aiKeyInput.value = '   ';
    aiKeyInput.dispatch('input');
    expect(aiKeyError.hidden).toBe(false);
    expect(aiKeyInput.getAttribute('aria-invalid')).toBe('true');

    // Editing to a valid 512-char key (even with surrounding whitespace) clears the error and submits cleanly
    aiKeyInput.value = `  ${exactKey}  `;
    aiKeyInput.dispatch('input');
    expect(aiKeyError.hidden).toBe(true);
    expect(aiKeyError.textContent).toBe('');
    expect(aiKeyInput.getAttribute('aria-invalid')).toBeNull();

    aiKeyForm.dispatch('submit', { preventDefault: vi.fn() });
    expect(onSaveAiKey).toHaveBeenCalledTimes(1);
    expect(onSaveAiKey).toHaveBeenCalledWith(exactKey);
    expect(aiKeyInput.value).toBe('');
    expect(aiKeyError.hidden).toBe(true);
    expect(aiKeyInput.getAttribute('aria-invalid')).toBeNull();

    // Illustration key form: 513-char key is rejected without calling callback or clearing input
    const illustrationsKeyForm = dom.elementsById.get('ai-illustrations-key-form')!;
    const illustrationsKeyInput = dom.elementsById.get('ai-illustrations-api-key-input')!;
    const illustrationsKeyError = dom.elementsById.get('ai-illustrations-key-error')!;

    expect(illustrationsKeyInput.getAttribute('maxlength')).toBeNull();
    illustrationsKeyInput.value = oversizedKey;
    illustrationsKeyForm.dispatch('submit', { preventDefault: vi.fn() });
    expect(onSaveIllustrationKey).not.toHaveBeenCalled();
    expect(illustrationsKeyInput.value).toBe(oversizedKey);
    expect(illustrationsKeyError.hidden).toBe(false);
    expect(illustrationsKeyError.textContent).toContain(String(maxLen));
    expect(illustrationsKeyInput.getAttribute('aria-invalid')).toBe('true');
    expect(dom.getActiveElement()).toBe(illustrationsKeyInput);

    // Editing to another oversized value or whitespace-only keeps the error visible
    illustrationsKeyInput.value = stillOversizedKey;
    illustrationsKeyInput.dispatch('input');
    expect(illustrationsKeyError.hidden).toBe(false);
    expect(illustrationsKeyInput.getAttribute('aria-invalid')).toBe('true');

    illustrationsKeyInput.value = '   ';
    illustrationsKeyInput.dispatch('input');
    expect(illustrationsKeyError.hidden).toBe(false);
    expect(illustrationsKeyInput.getAttribute('aria-invalid')).toBe('true');

    // Editing to a valid 512-char key (with surrounding whitespace) clears the error and submits cleanly
    illustrationsKeyInput.value = ` ${exactKey} `;
    illustrationsKeyInput.dispatch('input');
    expect(illustrationsKeyError.hidden).toBe(true);
    expect(illustrationsKeyError.textContent).toBe('');
    expect(illustrationsKeyInput.getAttribute('aria-invalid')).toBeNull();

    illustrationsKeyForm.dispatch('submit', { preventDefault: vi.fn() });
    expect(onSaveIllustrationKey).toHaveBeenCalledTimes(1);
    expect(onSaveIllustrationKey).toHaveBeenCalledWith(exactKey);
    expect(illustrationsKeyInput.value).toBe('');
    expect(illustrationsKeyError.hidden).toBe(true);
    expect(illustrationsKeyInput.getAttribute('aria-invalid')).toBeNull();
  });

  it('populates #ai-model-select with fetched models, supports Other model ID input, preserves unknown saved models, and announces loading/errors politely', () => {
    const dom = installStubDocument();
    const onSelectAiModel = vi.fn();
    const panel = createTypographyPanel(DEFAULT_READING_TYPOGRAPHY, {
      onChange: vi.fn(),
      onReset: vi.fn(),
      onSelectAiModel,
    });

    const modelSelect = dom.elementsById.get('ai-model-select')!;
    const modelCustomField = dom.elementsById.get('ai-model-custom-field')!;
    const modelInput = dom.elementsById.get('ai-model-input')!;
    const modelListStatus = dom.elementsById.get('ai-model-list-status')!;
    const modelListError = dom.elementsById.get('ai-model-list-error')!;

    expect(modelSelect.tagName).toBe('SELECT');
    expect(modelCustomField.hidden).toBe(true);
    expect(modelListStatus.hidden).toBe(true);
    expect(modelListStatus.getAttribute('role')).toBe('status');
    expect(modelListStatus.getAttribute('aria-live')).toBe('polite');
    expect(modelListError.hidden).toBe(true);
    expect(modelListError.getAttribute('role')).toBe('alert');

    // Loading state announces politely
    panel.setAiSettings({
      provider: 'openai',
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••1234',
      model: 'gpt-4.1-mini',
      modelListState: { status: 'loading', message: 'Loading models...' },
    });
    expect(modelListStatus.hidden).toBe(false);
    expect(modelListStatus.textContent).toBe('Loading models...');

    // Fetched models populate the dropdown and preserve a saved model not in the fetched list
    panel.setAiSettings({
      provider: 'openai',
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••1234',
      model: 'gpt-legacy-custom',
      modelListState: {
        status: 'loaded',
        models: [
          { id: 'gpt-4.1', label: 'gpt-4.1' },
          { id: 'gpt-4.1-mini', label: 'gpt-4.1-mini' },
        ],
      },
    });
    expect(modelListStatus.hidden).toBe(true);
    const optionValues = modelSelect.children.map((opt) => opt.value);
    expect(optionValues).toEqual([
      'gpt-legacy-custom',
      'gpt-4.1',
      'gpt-4.1-mini',
      '__other__',
    ]);
    expect(modelSelect.value).toBe('gpt-legacy-custom');
    expect(modelCustomField.hidden).toBe(true);

    // Picking a fetched model invokes onSelectAiModel
    modelSelect.value = 'gpt-4.1';
    modelSelect.dispatch('change');
    expect(onSelectAiModel).toHaveBeenCalledWith('gpt-4.1');

    // Picking "Other model ID..." reveals the text input and focuses it
    modelSelect.value = '__other__';
    modelSelect.dispatch('change');
    expect(modelCustomField.hidden).toBe(false);
    expect(dom.getActiveElement()).toBe(modelInput);

    // Typing a custom model ID updates the saved model
    modelInput.value = 'gpt-5-preview';
    modelInput.dispatch('change');
    expect(onSelectAiModel).toHaveBeenCalledWith('gpt-5-preview');

    // Error state keeps built-in catalog defaults and announces via role="alert"
    panel.setAiSettings({
      provider: 'openai',
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••1234',
      model: 'gpt-4.1-mini',
      modelListState: {
        status: 'error',
        message: "Couldn't load the model list from OpenAI; showing Katha's defaults.",
      },
    });
    expect(modelListStatus.hidden).toBe(true);
    expect(modelListStatus.textContent).toBe('');
    expect(modelListError.hidden).toBe(false);
    expect(modelListError.getAttribute('role')).toBe('alert');
    expect(modelListError.textContent).toBe(
      "Couldn't load the model list from OpenAI; showing Katha's defaults.",
    );
    expect(modelSelect.children.some((opt) => opt.value === 'gpt-4.1-mini')).toBe(true);

    // Subsequent loaded state clears stale alert error
    panel.setAiSettings({
      provider: 'openai',
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••1234',
      model: 'gpt-4.1-mini',
      modelListState: {
        status: 'loaded',
        models: [{ id: 'gpt-4.1-mini', label: 'gpt-4.1-mini' }],
      },
    });
    expect(modelListError.hidden).toBe(true);
    expect(modelListError.textContent).toBe('');
  });

  it('supports fetched models and Other model ID input for OpenAI/Google illustrations while keeping Stability static', () => {
    const dom = installStubDocument();
    const onSelectIllustrationModel = vi.fn();
    const panel = createTypographyPanel(DEFAULT_READING_TYPOGRAPHY, {
      onChange: vi.fn(),
      onReset: vi.fn(),
      onSelectIllustrationModel,
    });

    const modelSelect = dom.elementsById.get('ai-illustrations-model')!;
    const customField = dom.elementsById.get('ai-illustrations-model-custom-field')!;
    const customInput = dom.elementsById.get('ai-illustrations-model-input')!;
    const statusEl = dom.elementsById.get('ai-illustrations-model-list-status')!;

    expect(statusEl.getAttribute('role')).toBe('status');
    expect(statusEl.getAttribute('aria-live')).toBe('polite');

    // OpenAI supports fetched models + Other model ID...
    panel.setIllustrationSettings?.({
      provider: 'openai',
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••1234',
      model: 'gpt-image-1.5',
      modelListState: {
        status: 'loaded',
        models: [
          { id: 'dall-e-3', label: 'dall-e-3' },
          { id: 'gpt-image-1.5', label: 'gpt-image-1.5' },
        ],
      },
    });
    expect(modelSelect.children.map((opt) => opt.value)).toEqual([
      'dall-e-3',
      'gpt-image-1.5',
      '__other__',
    ]);
    expect(modelSelect.value).toBe('gpt-image-1.5');
    expect(customField.hidden).toBe(true);

    // Choosing Other model ID... reveals custom input
    modelSelect.value = '__other__';
    modelSelect.dispatch('change');
    expect(customField.hidden).toBe(false);
    expect(dom.getActiveElement()).toBe(customInput);
    customInput.value = 'gpt-image-2';
    customInput.dispatch('change');
    expect(onSelectIllustrationModel).toHaveBeenCalledWith('gpt-image-2');

    // Stability keeps its static list with no Other model ID... option
    panel.setIllustrationSettings?.({
      provider: 'stability',
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••5678',
      model: 'stable-image-core',
      modelListState: { status: 'idle' },
    });
    expect(modelSelect.children.map((opt) => opt.value)).toEqual([
      'stable-image-core',
      'stable-image-ultra',
    ]);
    expect(customField.hidden).toBe(true);
  });

  it('restores focus to #ai-model-select and #ai-illustrations-model on custom input commit and Escape, preserves pointer-blur focus, and resets on setHidden(true)', () => {
    const dom = installStubDocument();
    const onSelectAiModel = vi.fn();
    const onSelectIllustrationModel = vi.fn();
    const panel = createTypographyPanel(DEFAULT_READING_TYPOGRAPHY, {
      onChange: vi.fn(),
      onReset: vi.fn(),
      onSelectAiModel,
      onSelectIllustrationModel,
    });

    const aiModelSelect = dom.elementsById.get('ai-model-select')!;
    const aiModelCustomField = dom.elementsById.get('ai-model-custom-field')!;
    const aiModelInput = dom.elementsById.get('ai-model-input')!;
    const aiKeyInput = dom.elementsById.get('ai-api-key-input')!;

    const illustrationModelSelect = dom.elementsById.get('ai-illustrations-model')!;
    const illustrationCustomField = dom.elementsById.get('ai-illustrations-model-custom-field')!;
    const illustrationCustomInput = dom.elementsById.get('ai-illustrations-model-input')!;

    panel.setAiSettings({
      provider: 'openai',
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••1234',
      model: 'gpt-4.1-mini',
      modelListState: {
        status: 'loaded',
        models: [
          { id: 'gpt-4.1', label: 'gpt-4.1' },
          { id: 'gpt-4.1-mini', label: 'gpt-4.1-mini' },
        ],
      },
    });

    panel.setIllustrationSettings?.({
      provider: 'openai',
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••1234',
      model: 'gpt-image-1.5',
      modelListState: {
        status: 'loaded',
        models: [
          { id: 'dall-e-3', label: 'dall-e-3' },
          { id: 'gpt-image-1.5', label: 'gpt-image-1.5' },
        ],
      },
    });

    // Text AI: committing while focused restores focus to #ai-model-select
    aiModelSelect.value = '__other__';
    aiModelSelect.dispatch('change');
    expect(aiModelCustomField.hidden).toBe(false);
    expect(dom.getActiveElement()).toBe(aiModelInput);

    aiModelInput.value = 'gpt-5-preview';
    aiModelInput.dispatch('change');
    expect(aiModelCustomField.hidden).toBe(true);
    expect(aiModelSelect.value).toBe('gpt-5-preview');
    expect(dom.getActiveElement()).toBe(aiModelSelect);
    expect(onSelectAiModel).toHaveBeenCalledWith('gpt-5-preview');

    // Text AI: committing after focus moved to another control does not pull focus back
    aiModelSelect.value = '__other__';
    aiModelSelect.dispatch('change');
    expect(dom.getActiveElement()).toBe(aiModelInput);
    dom.setActiveElement(aiKeyInput);
    aiModelInput.value = 'gpt-5-mini';
    aiModelInput.dispatch('change');
    expect(aiModelCustomField.hidden).toBe(true);
    expect(dom.getActiveElement()).toBe(aiKeyInput);
    expect(onSelectAiModel).toHaveBeenCalledWith('gpt-5-mini');

    // Text AI: Escape stops propagation, cancels custom entry, restores saved model, and focuses #ai-model-select
    aiModelSelect.value = '__other__';
    aiModelSelect.dispatch('change');
    aiModelInput.value = 'unsaved-draft-model';
    const aiEscPrevent = vi.fn();
    const aiEscStop = vi.fn();
    aiModelInput.dispatch('keydown', {
      key: 'Escape',
      preventDefault: aiEscPrevent,
      stopPropagation: aiEscStop,
    });
    expect(aiEscPrevent).toHaveBeenCalledTimes(1);
    expect(aiEscStop).toHaveBeenCalledTimes(1);
    expect(aiModelCustomField.hidden).toBe(true);
    expect(aiModelSelect.value).toBe('gpt-5-mini');
    expect(aiModelInput.value).toBe('gpt-5-mini');
    expect(dom.getActiveElement()).toBe(aiModelSelect);
    expect(onSelectAiModel).toHaveBeenCalledTimes(2);

    // Illustrations: committing while focused restores focus to #ai-illustrations-model
    illustrationModelSelect.value = '__other__';
    illustrationModelSelect.dispatch('change');
    expect(illustrationCustomField.hidden).toBe(false);
    expect(dom.getActiveElement()).toBe(illustrationCustomInput);

    illustrationCustomInput.value = 'gpt-image-2';
    illustrationCustomInput.dispatch('change');
    expect(illustrationCustomField.hidden).toBe(true);
    expect(illustrationModelSelect.value).toBe('gpt-image-2');
    expect(dom.getActiveElement()).toBe(illustrationModelSelect);
    expect(onSelectIllustrationModel).toHaveBeenCalledWith('gpt-image-2');

    // Illustrations: committing after pointer blur to another control keeps focus on that control
    illustrationModelSelect.value = '__other__';
    illustrationModelSelect.dispatch('change');
    dom.setActiveElement(aiKeyInput);
    illustrationCustomInput.value = 'gpt-image-3';
    illustrationCustomInput.dispatch('change');
    expect(illustrationCustomField.hidden).toBe(true);
    expect(dom.getActiveElement()).toBe(aiKeyInput);
    expect(onSelectIllustrationModel).toHaveBeenCalledWith('gpt-image-3');

    // Illustrations: Escape stops propagation, cancels custom entry, restores saved model, and focuses #ai-illustrations-model
    illustrationModelSelect.value = '__other__';
    illustrationModelSelect.dispatch('change');
    illustrationCustomInput.value = 'unsaved-image-draft';
    const imgEscPrevent = vi.fn();
    const imgEscStop = vi.fn();
    illustrationCustomInput.dispatch('keydown', {
      key: 'Escape',
      preventDefault: imgEscPrevent,
      stopPropagation: imgEscStop,
    });
    expect(imgEscPrevent).toHaveBeenCalledTimes(1);
    expect(imgEscStop).toHaveBeenCalledTimes(1);
    expect(illustrationCustomField.hidden).toBe(true);
    expect(illustrationModelSelect.value).toBe('gpt-image-3');
    expect(illustrationCustomInput.value).toBe('gpt-image-3');
    expect(dom.getActiveElement()).toBe(illustrationModelSelect);
    expect(onSelectIllustrationModel).toHaveBeenCalledTimes(2);

    // Panel hide resets both custom entry flags, hides custom containers, and restores saved model selects
    aiModelSelect.value = '__other__';
    aiModelSelect.dispatch('change');
    aiModelInput.value = 'abandoned-text-model';
    illustrationModelSelect.value = '__other__';
    illustrationModelSelect.dispatch('change');
    illustrationCustomInput.value = 'abandoned-image-model';
    expect(aiModelCustomField.hidden).toBe(false);
    expect(illustrationCustomField.hidden).toBe(false);

    panel.setHidden(true);
    expect(aiModelCustomField.hidden).toBe(true);
    expect(aiModelSelect.value).toBe('gpt-5-mini');
    expect(aiModelInput.value).toBe('gpt-5-mini');
    expect(illustrationCustomField.hidden).toBe(true);
    expect(illustrationModelSelect.value).toBe('gpt-image-3');
    expect(illustrationCustomInput.value).toBe('gpt-image-3');
  });

  it('preserves focused custom model draft text when model list fetches resolve, while still updating options/status and resetting on provider or URL changes', () => {
    const dom = installStubDocument();
    const panel = createTypographyPanel(DEFAULT_READING_TYPOGRAPHY, {
      onChange: vi.fn(),
      onReset: vi.fn(),
    });

    const aiModelSelect = dom.elementsById.get('ai-model-select')!;
    const aiModelDatalist = dom.elementsById.get('ai-model-suggestions')!;
    const aiModelCustomField = dom.elementsById.get('ai-model-custom-field')!;
    const aiModelInput = dom.elementsById.get('ai-model-input')!;
    const aiModelListStatus = dom.elementsById.get('ai-model-list-status')!;

    const illustrationModelSelect = dom.elementsById.get('ai-illustrations-model')!;
    const illustrationCustomField = dom.elementsById.get('ai-illustrations-model-custom-field')!;
    const illustrationCustomInput = dom.elementsById.get('ai-illustrations-model-input')!;
    const illustrationStatus = dom.elementsById.get('ai-illustrations-model-list-status')!;

    // Text AI: start loading, open custom entry, type draft text while focused
    panel.setAiSettings({
      provider: 'openai',
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••1234',
      model: 'gpt-4.1-mini',
      modelListState: { status: 'loading', message: 'Loading models...' },
    });
    expect(aiModelListStatus.hidden).toBe(false);

    aiModelSelect.value = '__other__';
    aiModelSelect.dispatch('change');
    expect(aiModelCustomField.hidden).toBe(false);
    expect(dom.getActiveElement()).toBe(aiModelInput);

    aiModelInput.value = 'gpt-draft-in-progress';

    // Async model list resolves while #ai-model-input has focus: draft text stays intact, options & status update
    panel.setAiSettings({
      provider: 'openai',
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••1234',
      model: 'gpt-4.1-mini',
      modelListState: {
        status: 'loaded',
        models: [
          { id: 'gpt-4.1', label: 'gpt-4.1' },
          { id: 'gpt-4.1-mini', label: 'gpt-4.1-mini' },
          { id: 'gpt-5-preview', label: 'gpt-5-preview' },
        ],
      },
    });
    expect(aiModelInput.value).toBe('gpt-draft-in-progress');
    expect(dom.getActiveElement()).toBe(aiModelInput);
    expect(aiModelCustomField.hidden).toBe(false);
    expect(aiModelSelect.value).toBe('__other__');
    expect(aiModelSelect.children.map((opt) => opt.value)).toEqual([
      'gpt-4.1',
      'gpt-4.1-mini',
      'gpt-5-preview',
      '__other__',
    ]);
    expect(aiModelDatalist.children.map((opt) => opt.value)).toEqual([
      'gpt-4.1',
      'gpt-4.1-mini',
      'gpt-5-preview',
    ]);
    expect(aiModelListStatus.hidden).toBe(true);

    // Changing provider closes custom entry and resets #ai-model-input even if it was focused
    panel.setAiSettings({
      provider: 'custom',
      enabled: false,
      hasKey: false,
      maskedKey: '',
      customBaseUrl: 'https://one.example.test',
      customOriginAcknowledged: true,
      model: 'custom-model-a',
      modelListState: { status: 'idle' },
    });
    expect(aiModelCustomField.hidden).toBe(true);
    expect(aiModelInput.value).toBe('custom-model-a');

    // Re-open custom entry on custom provider, then change customBaseUrl: closes custom entry and resets input
    aiModelSelect.value = '__other__';
    aiModelSelect.dispatch('change');
    expect(dom.getActiveElement()).toBe(aiModelInput);
    aiModelInput.value = 'custom-draft-model';
    panel.setAiSettings({
      provider: 'custom',
      enabled: false,
      hasKey: false,
      maskedKey: '',
      customBaseUrl: 'https://two.example.test',
      customOriginAcknowledged: true,
      model: 'custom-model-b',
      modelListState: { status: 'idle' },
    });
    expect(aiModelCustomField.hidden).toBe(true);
    expect(aiModelInput.value).toBe('custom-model-b');

    // Illustrations: start loading on OpenAI, open custom entry, type draft text while focused
    panel.setIllustrationSettings?.({
      provider: 'openai',
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••1234',
      model: 'gpt-image-1',
      modelListState: { status: 'loading', message: 'Loading models...' },
    });
    expect(illustrationStatus.hidden).toBe(false);

    illustrationModelSelect.value = '__other__';
    illustrationModelSelect.dispatch('change');
    expect(illustrationCustomField.hidden).toBe(false);
    expect(dom.getActiveElement()).toBe(illustrationCustomInput);

    illustrationCustomInput.value = 'gpt-image-draft';

    // Async illustration model list resolves while #ai-illustrations-model-input has focus
    panel.setIllustrationSettings?.({
      provider: 'openai',
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••1234',
      model: 'gpt-image-1',
      modelListState: {
        status: 'loaded',
        models: [
          { id: 'dall-e-3', label: 'dall-e-3' },
          { id: 'gpt-image-1', label: 'gpt-image-1' },
          { id: 'gpt-image-1.5', label: 'gpt-image-1.5' },
        ],
      },
    });
    expect(illustrationCustomInput.value).toBe('gpt-image-draft');
    expect(dom.getActiveElement()).toBe(illustrationCustomInput);
    expect(illustrationCustomField.hidden).toBe(false);
    expect(illustrationModelSelect.value).toBe('__other__');
    expect(illustrationModelSelect.children.map((opt) => opt.value)).toEqual([
      'dall-e-3',
      'gpt-image-1',
      'gpt-image-1.5',
      '__other__',
    ]);
    expect(illustrationStatus.hidden).toBe(true);

    // Switching to stability closes custom entry and resets #ai-illustrations-model-input
    panel.setIllustrationSettings?.({
      provider: 'stability',
      enabled: false,
      hasKey: true,
      maskedKey: '••••••••5678',
      model: 'stable-image-core',
      modelListState: { status: 'idle' },
    });
    expect(illustrationCustomField.hidden).toBe(true);
    expect(illustrationCustomInput.value).toBe('stable-image-core');
    expect(illustrationModelSelect.value).toBe('stable-image-core');
  });

  it('toggles aria-live on all four AI status regions via setPoliteAnnouncementsSuppressed while keeping visual updates and assertive errors intact', () => {
    const dom = installStubDocument();
    const panel = createTypographyPanel(DEFAULT_READING_TYPOGRAPHY, {
      onChange: vi.fn(),
      onReset: vi.fn(),
    });

    const aiModelListStatus = dom.elementsById.get('ai-model-list-status')!;
    const aiModelListError = dom.elementsById.get('ai-model-list-error')!;
    const aiTestStatus = dom.elementsById.get('ai-test-status')!;
    const illustrationsModelListStatus = dom.elementsById.get('ai-illustrations-model-list-status')!;
    const illustrationsModelListError = dom.elementsById.get('ai-illustrations-model-list-error')!;
    const illustrationsTestStatus = dom.elementsById.get('ai-illustrations-test-status')!;
    const aiTestError = dom.elementsById.get('ai-test-error')!;
    const illustrationsTestError = dom.elementsById.get('ai-illustrations-test-error')!;

    for (const el of [aiModelListStatus, aiTestStatus, illustrationsModelListStatus, illustrationsTestStatus]) {
      expect(el.getAttribute('role')).toBe('status');
      expect(el.getAttribute('aria-live')).toBe('polite');
    }

    panel.setPoliteAnnouncementsSuppressed?.(true);

    for (const el of [aiModelListStatus, aiTestStatus, illustrationsModelListStatus, illustrationsTestStatus]) {
      expect(el.getAttribute('role')).toBe('status');
      expect(el.getAttribute('aria-live')).toBe('off');
    }

    // Visual status updates still render while suppressed and do not overwrite aria-live="off"
    panel.setAiSettings({
      provider: 'openai',
      enabled: true,
      hasKey: true,
      maskedKey: '••••••••1234',
      model: 'gpt-4.1-mini',
      modelListState: { status: 'loading' },
      testState: { status: 'success', message: 'Connected to OpenAI.' },
    });
    expect(aiModelListStatus.hidden).toBe(false);
    expect(aiModelListStatus.textContent).toMatch(/loading/i);
    expect(aiModelListStatus.getAttribute('aria-live')).toBe('off');
    expect(aiTestStatus.hidden).toBe(false);
    expect(aiTestStatus.textContent).toBe('Connected to OpenAI.');
    expect(aiTestStatus.getAttribute('aria-live')).toBe('off');

    panel.setIllustrationSettings?.({
      provider: 'openai',
      enabled: true,
      hasKey: true,
      maskedKey: '••••••••5678',
      model: 'gpt-image-1',
      modelListState: { status: 'loading' },
      testState: { status: 'success', message: 'Connected to OpenAI images.' },
    });
    expect(illustrationsModelListStatus.hidden).toBe(false);
    expect(illustrationsModelListStatus.textContent).toMatch(/loading/i);
    expect(illustrationsModelListStatus.getAttribute('aria-live')).toBe('off');
    expect(illustrationsTestStatus.hidden).toBe(false);
    expect(illustrationsTestStatus.textContent).toBe('Connected to OpenAI images.');
    expect(illustrationsTestStatus.getAttribute('aria-live')).toBe('off');

    // Assertive error regions remain role="alert" and unsuppressed
    for (const el of [aiTestError, illustrationsTestError, aiModelListError, illustrationsModelListError]) {
      expect(el.getAttribute('role')).toBe('alert');
      expect(el.getAttribute('aria-live')).not.toBe('off');
    }

    // Model-list errors while suppressed write to unsuppressed alert regions and hide muted status regions
    panel.setAiSettings({
      provider: 'openai',
      enabled: true,
      hasKey: true,
      maskedKey: '••••••••1234',
      model: 'gpt-4.1-mini',
      modelListState: { status: 'error' },
    });
    expect(aiModelListStatus.hidden).toBe(true);
    expect(aiModelListError.hidden).toBe(false);
    expect(aiModelListError.textContent).toContain("Couldn't load the model list from OpenAI");
    expect(aiModelListError.getAttribute('role')).toBe('alert');
    expect(aiModelListError.getAttribute('aria-live')).not.toBe('off');

    panel.setIllustrationSettings?.({
      provider: 'openai',
      enabled: true,
      hasKey: true,
      maskedKey: '••••••••5678',
      model: 'gpt-image-1',
      modelListState: { status: 'error' },
    });
    expect(illustrationsModelListStatus.hidden).toBe(true);
    expect(illustrationsModelListError.hidden).toBe(false);
    expect(illustrationsModelListError.textContent).toContain("Couldn't load the model list from OpenAI");
    expect(illustrationsModelListError.getAttribute('role')).toBe('alert');
    expect(illustrationsModelListError.getAttribute('aria-live')).not.toBe('off');

    // Subsequent loaded state clears both model-list alerts
    panel.setAiSettings({
      provider: 'openai',
      enabled: true,
      hasKey: true,
      maskedKey: '••••••••1234',
      model: 'gpt-4.1-mini',
      modelListState: { status: 'loaded', models: [{ id: 'gpt-4.1-mini', label: 'gpt-4.1-mini' }] },
    });
    expect(aiModelListError.hidden).toBe(true);
    expect(aiModelListError.textContent).toBe('');

    panel.setIllustrationSettings?.({
      provider: 'openai',
      enabled: true,
      hasKey: true,
      maskedKey: '••••••••5678',
      model: 'gpt-image-1',
      modelListState: { status: 'loaded', models: [{ id: 'gpt-image-1', label: 'gpt-image-1' }] },
    });
    expect(illustrationsModelListError.hidden).toBe(true);
    expect(illustrationsModelListError.textContent).toBe('');

    // Restoring suppression returns all four regions to aria-live="polite"
    panel.setPoliteAnnouncementsSuppressed?.(false);
    for (const el of [aiModelListStatus, aiTestStatus, illustrationsModelListStatus, illustrationsTestStatus]) {
      expect(el.getAttribute('role')).toBe('status');
      expect(el.getAttribute('aria-live')).toBe('polite');
    }
  });
});
