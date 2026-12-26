import {
  ANTHROPIC_MODEL_OPTIONS,
  DEFAULT_ANTHROPIC_MODEL,
  normalizeAnthropicModel,
} from '../ai';
import {
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  FONT_SIZE_STEP,
  type ReadingFontFamily,
  type ReadingLineHeight,
  type ReadingMargins,
  type ReadingTheme,
  type ReadingTypography,
} from '../renderer';

export type SettingsPanelTab = 'display' | 'ai';

export interface AiKeyTestViewState {
  readonly status: 'idle' | 'testing' | 'success' | 'error';
  readonly message: string;
}

export interface AiSettingsViewState {
  readonly enabled: boolean;
  readonly hasKey: boolean;
  readonly maskedKey: string;
  readonly model?: string;
  readonly testState?: AiKeyTestViewState;
  readonly requestCount?: number;
}

export interface TypographyPanelCallbacks {
  readonly onChange: (update: Partial<ReadingTypography>) => void;
  readonly onThemeChange?: (theme: ReadingTheme) => void;
  readonly onReset: () => void;
  readonly onSaveAiKey?: (apiKey: string) => void;
  readonly onRemoveAiKey?: () => void;
  readonly onToggleAiEnabled?: (enabled: boolean) => void;
  readonly onSelectAiModel?: (model: string) => void;
  readonly onTestAiKey?: () => void;
}

export interface TypographyPanel {
  readonly root: HTMLElement;
  setHidden(hidden: boolean): void;
  getActiveTab(): SettingsPanelTab;
  setActiveTab(tab: SettingsPanelTab, options?: { readonly focusTab?: boolean }): void;
  setValues(typography: ReadingTypography): void;
  setThemeValue(theme: ReadingTheme): void;
  setAiSettings(state: AiSettingsViewState): void;
  setTypographyDisabled(disabled: boolean): void;
  setDisabled(disabled: boolean): void;
  containsTarget(target: EventTarget | null): boolean;
}

const THEME_OPTIONS: ReadonlyArray<{ readonly value: ReadingTheme; readonly label: string }> = [
  { value: 'light', label: 'Light' },
  { value: 'sepia', label: 'Sepia' },
  { value: 'dark', label: 'Dark' },
  { value: 'high-contrast', label: 'High contrast' },
];

const FONT_OPTIONS: ReadonlyArray<{ readonly value: ReadingFontFamily; readonly label: string }> = [
  { value: 'publisher', label: 'Publisher' },
  { value: 'serif', label: 'Serif' },
  { value: 'sans-serif', label: 'Sans-serif' },
  { value: 'monospace', label: 'Monospace' },
];

const LINE_HEIGHT_OPTIONS: ReadonlyArray<{ readonly value: ReadingLineHeight; readonly label: string }> = [
  { value: 'compact', label: 'Compact' },
  { value: 'normal', label: 'Normal' },
  { value: 'relaxed', label: 'Relaxed' },
  { value: 'wide', label: 'Wide' },
];

const MARGIN_OPTIONS: ReadonlyArray<{ readonly value: ReadingMargins; readonly label: string }> = [
  { value: 'narrow', label: 'Narrow' },
  { value: 'normal', label: 'Normal' },
  { value: 'wide', label: 'Wide' },
];

const FIXED_LAYOUT_TYPOGRAPHY_HINT = 'Fixed-layout book: typography settings are unavailable. Theme still applies.';

function createSelectField<T extends string>(
  id: string,
  labelText: string,
  options: ReadonlyArray<{ readonly value: T; readonly label: string }>,
  initialValue: T,
  onSelect: (value: T) => void,
): { readonly group: HTMLDivElement; readonly select: HTMLSelectElement } {
  const group = document.createElement('div');
  group.className = 'typography-field';

  const label = document.createElement('label');
  label.htmlFor = id;
  label.className = 'typography-label';
  label.textContent = labelText;

  const select = document.createElement('select');
  select.id = id;
  select.className = 'select-control typography-select';

  for (const optionDef of options) {
    const option = document.createElement('option');
    option.value = optionDef.value;
    option.textContent = optionDef.label;
    select.append(option);
  }
  select.value = initialValue;

  select.addEventListener('change', () => {
    onSelect(select.value as T);
  });

  group.append(label, select);
  return { group, select };
}

/**
 * Renders the collapsible Reading settings disclosure panel (`<aside id="typography-panel">`).
 */
export function createTypographyPanel(
  initialTypography: ReadingTypography,
  callbacks: TypographyPanelCallbacks,
  initialTheme: ReadingTheme = 'light',
): TypographyPanel {
  let current: ReadingTypography = { ...initialTypography };
  let currentTheme: ReadingTheme = initialTheme;
  let typographyDisabled = false;
  let activeTab: SettingsPanelTab = 'display';
  let aiState: {
    enabled: boolean;
    hasKey: boolean;
    maskedKey: string;
    model: string;
    testState: AiKeyTestViewState;
    requestCount: number;
  } = {
    enabled: false,
    hasKey: false,
    maskedKey: '',
    model: DEFAULT_ANTHROPIC_MODEL,
    testState: { status: 'idle', message: '' },
    requestCount: 0,
  };

  const root = document.createElement('aside');
  root.id = 'typography-panel';
  root.className = 'typography-panel';
  root.setAttribute('aria-label', 'Reading settings');
  root.hidden = true;

  const header = document.createElement('div');
  header.className = 'typography-header';

  const heading = document.createElement('h2');
  heading.className = 'typography-heading';
  heading.textContent = 'Reading settings';

  const tablist = document.createElement('div');
  tablist.className = 'settings-tabs';
  tablist.setAttribute('role', 'tablist');
  tablist.setAttribute('aria-label', 'Settings sections');

  const displayTab = document.createElement('button');
  displayTab.id = 'settings-tab-display';
  displayTab.type = 'button';
  displayTab.className = 'settings-tab';
  displayTab.setAttribute('role', 'tab');
  displayTab.setAttribute('aria-selected', 'true');
  displayTab.setAttribute('aria-controls', 'settings-tabpanel-display');
  displayTab.tabIndex = 0;
  displayTab.textContent = 'Display';

  const aiTab = document.createElement('button');
  aiTab.id = 'settings-tab-ai';
  aiTab.type = 'button';
  aiTab.className = 'settings-tab';
  aiTab.setAttribute('role', 'tab');
  aiTab.setAttribute('aria-selected', 'false');
  aiTab.setAttribute('aria-controls', 'settings-tabpanel-ai');
  aiTab.tabIndex = -1;
  aiTab.textContent = 'AI';

  tablist.append(displayTab, aiTab);
  header.append(heading, tablist);

  // Tabpanel 1: Display (Theme & Typography)
  const displayPanel = document.createElement('div');
  displayPanel.id = 'settings-tabpanel-display';
  displayPanel.className = 'settings-tabpanel';
  displayPanel.setAttribute('role', 'tabpanel');
  displayPanel.setAttribute('aria-labelledby', displayTab.id);

  const controls = document.createElement('div');
  controls.className = 'typography-controls';

  const disabledHint = document.createElement('p');
  disabledHint.id = 'typography-disabled-hint';
  disabledHint.className = 'typography-hint';
  disabledHint.textContent = FIXED_LAYOUT_TYPOGRAPHY_HINT;
  disabledHint.hidden = true;

  const themeField = createSelectField('typography-theme', 'Theme', THEME_OPTIONS, currentTheme, (theme) => {
    currentTheme = theme;
    callbacks.onThemeChange?.(theme);
  });

  const fontField = createSelectField('typography-font', 'Font', FONT_OPTIONS, current.fontFamily, (fontFamily) => {
    callbacks.onChange({ fontFamily });
  });

  // Font size stepper
  const fontSizeField = document.createElement('div');
  fontSizeField.className = 'typography-field';

  const fontSizeLabel = document.createElement('span');
  fontSizeLabel.id = 'typography-font-size-label';
  fontSizeLabel.className = 'typography-label';
  fontSizeLabel.textContent = 'Font size';

  const fontSizeStepper = document.createElement('div');
  fontSizeStepper.className = 'typography-stepper';
  fontSizeStepper.setAttribute('role', 'group');
  fontSizeStepper.setAttribute('aria-labelledby', fontSizeLabel.id);

  const decreaseButton = document.createElement('button');
  decreaseButton.id = 'typography-font-size-decrease';
  decreaseButton.type = 'button';
  decreaseButton.className = 'button typography-stepper-button';
  decreaseButton.setAttribute('aria-label', 'Decrease font size');
  decreaseButton.textContent = 'A-';

  const fontSizeReadout = document.createElement('span');
  fontSizeReadout.id = 'typography-font-size-value';
  fontSizeReadout.className = 'typography-stepper-value';
  fontSizeReadout.textContent = `${current.fontSize}%`;

  const increaseButton = document.createElement('button');
  increaseButton.id = 'typography-font-size-increase';
  increaseButton.type = 'button';
  increaseButton.className = 'button typography-stepper-button';
  increaseButton.setAttribute('aria-label', 'Increase font size');
  increaseButton.textContent = 'A+';

  fontSizeStepper.append(decreaseButton, fontSizeReadout, increaseButton);
  fontSizeField.append(fontSizeLabel, fontSizeStepper);

  const lineHeightField = createSelectField(
    'typography-line-height',
    'Line spacing',
    LINE_HEIGHT_OPTIONS,
    current.lineHeight,
    (lineHeight) => {
      callbacks.onChange({ lineHeight });
    },
  );

  const marginsField = createSelectField(
    'typography-margins',
    'Margins',
    MARGIN_OPTIONS,
    current.margins,
    (margins) => {
      callbacks.onChange({ margins });
    },
  );

  const footer = document.createElement('div');
  footer.className = 'typography-footer';

  const resetButton = document.createElement('button');
  resetButton.id = 'typography-reset';
  resetButton.type = 'button';
  resetButton.className = 'button typography-reset-button';
  resetButton.textContent = 'Reset defaults';

  footer.append(resetButton);

  controls.append(
    themeField.group,
    fontField.group,
    fontSizeField,
    lineHeightField.group,
    marginsField.group,
    footer,
  );
  displayPanel.append(disabledHint, controls);

  // Tabpanel 2: AI (optional, off by default)
  const aiPanel = document.createElement('div');
  aiPanel.id = 'settings-tabpanel-ai';
  aiPanel.className = 'settings-tabpanel';
  aiPanel.setAttribute('role', 'tabpanel');
  aiPanel.setAttribute('aria-labelledby', aiTab.id);
  aiPanel.hidden = true;

  const aiSettings = document.createElement('div');
  aiSettings.className = 'ai-settings';

  const aiStatus = document.createElement('p');
  aiStatus.id = 'ai-settings-status';
  aiStatus.className = 'ai-status';

  const aiRequestCount = document.createElement('p');
  aiRequestCount.id = 'ai-request-count';
  aiRequestCount.className = 'ai-request-count';
  aiRequestCount.textContent = 'AI requests this session: 0';

  const aiEnableField = document.createElement('div');
  aiEnableField.className = 'ai-enable-field';

  const aiEnableCheckbox = document.createElement('input');
  aiEnableCheckbox.id = 'ai-enabled-toggle';
  aiEnableCheckbox.type = 'checkbox';
  aiEnableCheckbox.className = 'ai-enable-checkbox';
  aiEnableCheckbox.checked = false;
  aiEnableCheckbox.disabled = true;
  aiEnableCheckbox.setAttribute('aria-describedby', 'ai-disclosure-summary');

  const aiEnableLabel = document.createElement('label');
  aiEnableLabel.htmlFor = aiEnableCheckbox.id;
  aiEnableLabel.className = 'ai-enable-label';
  aiEnableLabel.textContent = 'Enable AI assistance';

  aiEnableField.append(aiEnableCheckbox, aiEnableLabel);

  const aiDisclosure = document.createElement('div');
  aiDisclosure.id = 'ai-disclosure-summary';
  aiDisclosure.className = 'ai-disclosure';

  const aiDisclosureTitle = document.createElement('p');
  aiDisclosureTitle.className = 'ai-disclosure-title';
  aiDisclosureTitle.textContent = 'Before you save a key:';

  const aiDisclosureList = document.createElement('ul');
  aiDisclosureList.className = 'ai-disclosure-list';

  const disclosureItems: ReadonlyArray<{ readonly lead: string; readonly detail: string }> = [
    {
      lead: 'What is sent: ',
      detail: 'Only chapter text up to your reading position and characters found so far — never unread pages.',
    },
    {
      lead: 'To whom: ',
      detail: 'Directly from this browser to Anthropic (api.anthropic.com). Katha has no server.',
    },
    {
      lead: 'Cost: ',
      detail: 'Requests bill your own Anthropic account and cost you money.',
    },
    {
      lead: 'Stored locally: ',
      detail: 'Your key stays only in this browser (IndexedDB). Saving makes no network request.',
    },
  ];

  for (const item of disclosureItems) {
    const li = document.createElement('li');
    const strong = document.createElement('strong');
    strong.textContent = item.lead;
    const textSpan = document.createElement('span');
    textSpan.textContent = item.detail;
    li.append(strong, textSpan);
    aiDisclosureList.append(li);
  }

  aiDisclosure.append(aiDisclosureTitle, aiDisclosureList);

  const aiModelField = createSelectField(
    'ai-model-select',
    'Model',
    ANTHROPIC_MODEL_OPTIONS.map((option) => ({ value: option.id, label: option.label })),
    DEFAULT_ANTHROPIC_MODEL,
    (model) => {
      aiState = { ...aiState, model: normalizeAnthropicModel(model) };
      callbacks.onSelectAiModel?.(aiState.model);
    },
  );

  const aiSavedKeyBox = document.createElement('div');
  aiSavedKeyBox.id = 'ai-saved-key-box';
  aiSavedKeyBox.className = 'ai-saved-key-box';
  aiSavedKeyBox.hidden = true;

  const aiSavedKeyMask = document.createElement('p');
  aiSavedKeyMask.id = 'ai-saved-key-mask';
  aiSavedKeyMask.className = 'ai-saved-key-mask';

  const aiTestKeyNote = document.createElement('p');
  aiTestKeyNote.id = 'ai-test-key-note';
  aiTestKeyNote.className = 'ai-test-key-note';
  aiTestKeyNote.textContent =
    'Stored only in this browser. Testing sends one small request to Anthropic and bills your account.';

  const aiTestActions = document.createElement('div');
  aiTestActions.className = 'ai-test-actions';

  const aiTestButton = document.createElement('button');
  aiTestButton.id = 'ai-test-key';
  aiTestButton.type = 'button';
  aiTestButton.className = 'button ai-test-button';
  aiTestButton.textContent = 'Test key';
  aiTestButton.setAttribute('aria-describedby', aiTestKeyNote.id);
  aiTestButton.disabled = true;

  aiTestActions.append(aiTestButton);

  const aiTestStatus = document.createElement('p');
  aiTestStatus.id = 'ai-test-status';
  aiTestStatus.className = 'ai-test-status';
  aiTestStatus.setAttribute('role', 'status');
  aiTestStatus.setAttribute('aria-live', 'polite');
  aiTestStatus.setAttribute('aria-atomic', 'true');
  aiTestStatus.hidden = true;

  const aiTestError = document.createElement('p');
  aiTestError.id = 'ai-test-error';
  aiTestError.className = 'ai-key-error ai-test-error';
  aiTestError.setAttribute('role', 'alert');
  aiTestError.setAttribute('aria-atomic', 'true');
  aiTestError.hidden = true;

  aiSavedKeyBox.append(aiSavedKeyMask, aiTestKeyNote, aiTestActions, aiTestStatus, aiTestError);

  const aiKeyForm = document.createElement('form');
  aiKeyForm.id = 'ai-key-form';
  aiKeyForm.className = 'ai-key-form';
  aiKeyForm.setAttribute('novalidate', '');

  const aiKeyLabel = document.createElement('label');
  aiKeyLabel.htmlFor = 'ai-api-key-input';
  aiKeyLabel.className = 'typography-label';
  aiKeyLabel.textContent = 'Anthropic API key';

  const aiKeyInput = document.createElement('input');
  aiKeyInput.id = 'ai-api-key-input';
  aiKeyInput.type = 'text';
  aiKeyInput.className = 'ai-key-input';
  aiKeyInput.setAttribute('autocomplete', 'off');
  aiKeyInput.setAttribute('spellcheck', 'false');
  aiKeyInput.setAttribute('autocapitalize', 'off');
  aiKeyInput.setAttribute('placeholder', 'sk-ant-...');
  aiKeyInput.setAttribute('aria-describedby', 'ai-disclosure-summary');

  const aiKeyError = document.createElement('p');
  aiKeyError.id = 'ai-key-error';
  aiKeyError.className = 'ai-key-error';
  aiKeyError.setAttribute('role', 'alert');
  aiKeyError.hidden = true;

  const aiKeyActions = document.createElement('div');
  aiKeyActions.className = 'ai-key-actions';

  const aiSaveButton = document.createElement('button');
  aiSaveButton.id = 'ai-save-key';
  aiSaveButton.type = 'submit';
  aiSaveButton.className = 'button primary-button ai-save-button';
  aiSaveButton.textContent = 'Save key';

  const aiRemoveButton = document.createElement('button');
  aiRemoveButton.id = 'ai-remove-key';
  aiRemoveButton.type = 'button';
  aiRemoveButton.className = 'button ai-remove-button';
  aiRemoveButton.textContent = 'Remove key';
  aiRemoveButton.hidden = true;

  aiKeyActions.append(aiSaveButton, aiRemoveButton);
  aiKeyForm.append(aiKeyLabel, aiKeyInput, aiKeyError, aiKeyActions);

  aiSettings.append(aiEnableField, aiDisclosure, aiSavedKeyBox, aiKeyForm, aiModelField.group);
  aiPanel.append(aiStatus, aiRequestCount, aiSettings);

  root.append(header, displayPanel, aiPanel);

  const syncTabs = (focusTab = false): void => {
    const isDisplay = activeTab === 'display';
    displayTab.setAttribute('aria-selected', isDisplay ? 'true' : 'false');
    displayTab.tabIndex = isDisplay ? 0 : -1;
    displayPanel.hidden = !isDisplay;

    aiTab.setAttribute('aria-selected', isDisplay ? 'false' : 'true');
    aiTab.tabIndex = isDisplay ? -1 : 0;
    aiPanel.hidden = isDisplay;

    if (isDisplay) {
      aiKeyInput.value = '';
      aiKeyInput.type = 'text';
    } else {
      aiKeyInput.type = 'password';
    }

    if (focusTab) {
      if (isDisplay) {
        displayTab.focus();
      } else {
        aiTab.focus();
      }
    }
  };

  const setActiveTab = (tab: SettingsPanelTab, options?: { readonly focusTab?: boolean }): void => {
    activeTab = tab;
    syncTabs(options?.focusTab === true);
  };

  const handleTabKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      setActiveTab(activeTab === 'display' ? 'ai' : 'display', { focusTab: true });
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveTab('display', { focusTab: true });
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveTab('ai', { focusTab: true });
    }
  };

  displayTab.addEventListener('click', () => {
    setActiveTab('display');
  });
  aiTab.addEventListener('click', () => {
    setActiveTab('ai');
  });
  displayTab.addEventListener('keydown', handleTabKeydown);
  aiTab.addEventListener('keydown', handleTabKeydown);

  const syncAiStates = (): void => {
    const effectiveEnabled = aiState.hasKey && aiState.enabled;
    aiEnableCheckbox.checked = effectiveEnabled;
    aiEnableCheckbox.disabled = !aiState.hasKey;
    aiModelField.select.value = normalizeAnthropicModel(aiState.model);
    aiRequestCount.textContent = `AI requests this session: ${aiState.requestCount}`;

    if (!aiState.hasKey) {
      aiStatus.textContent = 'Status: Off — no API key saved.';
      aiSavedKeyBox.hidden = true;
      aiSavedKeyMask.textContent = '';
      aiRemoveButton.hidden = true;
      aiTestButton.disabled = true;
      aiTestButton.textContent = 'Test key';
      aiTestButton.removeAttribute('aria-busy');
      aiTestStatus.textContent = '';
      aiTestStatus.hidden = true;
      aiTestError.textContent = '';
      aiTestError.hidden = true;
    } else {
      aiStatus.textContent = effectiveEnabled
        ? `Status: On — Anthropic (${aiState.maskedKey}).`
        : `Status: Off — Anthropic key saved (${aiState.maskedKey}).`;
      aiSavedKeyMask.textContent = `Saved key: ${aiState.maskedKey}`;
      aiSavedKeyBox.hidden = false;
      aiRemoveButton.hidden = false;

      const { status, message } = aiState.testState;
      if (status === 'testing') {
        aiTestButton.disabled = true;
        aiTestButton.textContent = 'Testing…';
        aiTestButton.setAttribute('aria-busy', 'true');
        aiTestError.textContent = '';
        aiTestError.hidden = true;
        aiTestStatus.textContent = message || 'Testing Anthropic API key…';
        aiTestStatus.hidden = false;
      } else if (status === 'success') {
        aiTestButton.disabled = false;
        aiTestButton.textContent = 'Test key';
        aiTestButton.removeAttribute('aria-busy');
        aiTestError.textContent = '';
        aiTestError.hidden = true;
        aiTestStatus.textContent = message;
        aiTestStatus.hidden = message.length === 0;
      } else if (status === 'error') {
        aiTestButton.disabled = false;
        aiTestButton.textContent = 'Test key';
        aiTestButton.removeAttribute('aria-busy');
        aiTestStatus.textContent = '';
        aiTestStatus.hidden = true;
        aiTestError.textContent = message;
        aiTestError.hidden = message.length === 0;
      } else {
        aiTestButton.disabled = false;
        aiTestButton.textContent = 'Test key';
        aiTestButton.removeAttribute('aria-busy');
        aiTestStatus.textContent = '';
        aiTestStatus.hidden = true;
        aiTestError.textContent = '';
        aiTestError.hidden = true;
      }
    }
  };

  aiTestButton.addEventListener('click', () => {
    if (!aiState.hasKey || aiState.testState.status === 'testing') {
      return;
    }
    callbacks.onTestAiKey?.();
  });

  aiEnableCheckbox.addEventListener('change', () => {
    if (!aiState.hasKey) {
      aiEnableCheckbox.checked = false;
      return;
    }
    callbacks.onToggleAiEnabled?.(aiEnableCheckbox.checked);
  });

  aiKeyForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const trimmed = aiKeyInput.value.trim();
    if (trimmed.length === 0) {
      aiKeyError.textContent = 'Enter an Anthropic API key before saving.';
      aiKeyError.hidden = false;
      aiKeyInput.setAttribute('aria-invalid', 'true');
      aiKeyInput.focus();
      return;
    }
    aiKeyError.textContent = '';
    aiKeyError.hidden = true;
    aiKeyInput.removeAttribute('aria-invalid');
    aiKeyInput.value = '';
    callbacks.onSaveAiKey?.(trimmed);
  });

  aiRemoveButton.addEventListener('click', () => {
    aiKeyError.textContent = '';
    aiKeyError.hidden = true;
    aiKeyInput.removeAttribute('aria-invalid');
    aiKeyInput.value = '';
    callbacks.onRemoveAiKey?.();
    aiKeyInput.focus();
  });

  const typographyControls: readonly HTMLElement[] = [
    fontField.select,
    decreaseButton,
    increaseButton,
    lineHeightField.select,
    marginsField.select,
  ];

  const syncControlStates = (): void => {
    themeField.select.value = currentTheme;
    fontField.select.value = current.fontFamily;
    lineHeightField.select.value = current.lineHeight;
    marginsField.select.value = current.margins;
    fontSizeReadout.textContent = `${current.fontSize}%`;

    themeField.select.disabled = false;
    fontField.select.disabled = typographyDisabled;
    lineHeightField.select.disabled = typographyDisabled;
    marginsField.select.disabled = typographyDisabled;
    resetButton.disabled = false;

    disabledHint.hidden = !typographyDisabled;
    for (const control of typographyControls) {
      if (typographyDisabled) {
        control.title = FIXED_LAYOUT_TYPOGRAPHY_HINT;
        control.setAttribute('aria-describedby', disabledHint.id);
      } else {
        control.removeAttribute('title');
        control.removeAttribute('aria-describedby');
      }
    }

    const nextDecreaseDisabled = typographyDisabled || current.fontSize <= FONT_SIZE_MIN;
    const nextIncreaseDisabled = typographyDisabled || current.fontSize >= FONT_SIZE_MAX;

    const activeElement = typeof document !== 'undefined' ? document.activeElement : null;
    if (!typographyDisabled && activeElement === decreaseButton && nextDecreaseDisabled) {
      increaseButton.disabled = nextIncreaseDisabled;
      if (!nextIncreaseDisabled) {
        increaseButton.focus();
      }
      decreaseButton.disabled = true;
    } else if (!typographyDisabled && activeElement === increaseButton && nextIncreaseDisabled) {
      decreaseButton.disabled = nextDecreaseDisabled;
      if (!nextDecreaseDisabled) {
        decreaseButton.focus();
      }
      increaseButton.disabled = true;
    } else {
      decreaseButton.disabled = nextDecreaseDisabled;
      increaseButton.disabled = nextIncreaseDisabled;
    }
  };

  decreaseButton.addEventListener('click', () => {
    const nextSize = Math.max(FONT_SIZE_MIN, current.fontSize - FONT_SIZE_STEP);
    if (nextSize !== current.fontSize) {
      callbacks.onChange({ fontSize: nextSize });
    }
  });

  increaseButton.addEventListener('click', () => {
    const nextSize = Math.min(FONT_SIZE_MAX, current.fontSize + FONT_SIZE_STEP);
    if (nextSize !== current.fontSize) {
      callbacks.onChange({ fontSize: nextSize });
    }
  });

  resetButton.addEventListener('click', () => {
    callbacks.onReset();
  });

  syncTabs(false);
  syncControlStates();
  syncAiStates();

  return {
    root,
    setHidden(hidden: boolean): void {
      root.hidden = hidden;
      if (hidden) {
        aiKeyInput.value = '';
        aiKeyInput.type = 'text';
      } else {
        aiKeyInput.type = activeTab === 'ai' ? 'password' : 'text';
      }
    },
    getActiveTab(): SettingsPanelTab {
      return activeTab;
    },
    setActiveTab,
    setValues(typography: ReadingTypography): void {
      current = { ...typography };
      syncControlStates();
    },
    setThemeValue(theme: ReadingTheme): void {
      currentTheme = theme;
      syncControlStates();
    },
    setAiSettings(state: AiSettingsViewState): void {
      aiState = {
        enabled: state.hasKey && state.enabled,
        hasKey: state.hasKey,
        maskedKey: state.hasKey ? state.maskedKey : '',
        model: normalizeAnthropicModel(state.model ?? aiState.model),
        testState: state.hasKey
          ? (state.testState ?? { status: 'idle', message: '' })
          : { status: 'idle', message: '' },
        requestCount:
          typeof state.requestCount === 'number' && Number.isFinite(state.requestCount) && state.requestCount >= 0
            ? Math.floor(state.requestCount)
            : aiState.requestCount,
      };
      syncAiStates();
    },
    setTypographyDisabled(disabled: boolean): void {
      typographyDisabled = disabled;
      syncControlStates();
    },
    setDisabled(disabled: boolean): void {
      typographyDisabled = disabled;
      syncControlStates();
    },
    containsTarget(target: EventTarget | null): boolean {
      return typeof Node !== 'undefined' && target instanceof Node && root.contains(target);
    },
  };
}
