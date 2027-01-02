import {
  DEFAULT_IMAGE_MODEL,
  DEFAULT_IMAGE_PROVIDER,
  IMAGE_PROVIDER_OPTIONS,
  getImageModelsForProvider,
  getImageProviderDisplayName,
  getImageProviderOption,
  normalizeImageProvider,
  normalizeSelectableImageModel,
  type SelectableImageProviderId,
} from '../ai/image-types';
import {
  DEFAULT_LOCAL_AI_HOST,
  DEFAULT_LOCAL_AI_PORT,
  DEFAULT_TEXT_AI_PROVIDER,
  LM_STUDIO_DEFAULT_PORT,
  MAX_LOCAL_AI_PORT,
  MIN_LOCAL_AI_PORT,
  TEXT_AI_PROVIDER_OPTIONS,
  getTextAiHostLabel,
  getTextAiProviderDisplayName,
  getTextAiProviderOption,
  normalizeLocalAiHost,
  normalizeLocalAiPort,
  normalizeTextAiModel,
  normalizeTextAiProvider,
  providerRequiresApiKey,
  validateAndNormalizeCustomBaseUrl,
  type LocalAiHost,
} from '../ai/text-provider-catalog';
import type { SelectableAiProviderId } from '../ai/types';
import {
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  FONT_SIZE_STEP,
  type ReadingFontFamily,
  type ReadingLineHeight,
  type ReadingMargins,
  type ReadingTheme,
  type ReadingTypography,
} from '../renderer/contract';
import { AI_SETTINGS_LIMITS } from '../storage/library-db';

export type SettingsPanelTab = 'display' | 'ai';

export interface AiKeyTestViewState {
  readonly status: 'idle' | 'testing' | 'success' | 'error' | 'reload-required';
  readonly message: string;
}

export interface AiModelListViewState {
  readonly status: 'idle' | 'loading' | 'loaded' | 'error';
  readonly models?: readonly { readonly id: string; readonly label: string }[];
  readonly message?: string;
}

export interface AiSettingsViewState {
  readonly enabled: boolean;
  readonly hasKey: boolean;
  readonly maskedKey: string;
  readonly provider?: SelectableAiProviderId;
  readonly model?: string;
  readonly localHost?: LocalAiHost;
  readonly localPort?: number;
  readonly customBaseUrl?: string;
  readonly customOriginAcknowledged?: boolean;
  readonly testState?: AiKeyTestViewState;
  readonly modelListState?: AiModelListViewState;
  readonly requestCount?: number;
}

export interface IllustrationSettingsViewState {
  readonly enabled: boolean;
  readonly hasKey: boolean;
  readonly maskedKey: string;
  readonly provider?: SelectableImageProviderId;
  readonly model?: string;
  readonly testState?: AiKeyTestViewState;
  readonly modelListState?: AiModelListViewState;
}

export interface TypographyPanelCallbacks {
  readonly onChange: (update: Partial<ReadingTypography>) => void;
  readonly onThemeChange?: (theme: ReadingTheme) => void;
  readonly onReset: () => void;
  readonly onSaveAiKey?: (apiKey: string) => void;
  readonly onRemoveAiKey?: () => void;
  readonly onToggleAiEnabled?: (enabled: boolean) => void;
  readonly onSelectAiProvider?: (provider: SelectableAiProviderId) => void;
  readonly onSelectAiModel?: (model: string) => void;
  readonly onChangeLocalAiConfig?: (config: { readonly host: LocalAiHost; readonly port: number }) => void;
  readonly onSaveCustomAiUrl?: (baseUrl: string) => void;
  readonly onAcknowledgeCustomAiOrigin?: (origin: string, acknowledged: boolean) => void;
  readonly onTestAiKey?: () => void;
  readonly onSaveIllustrationKey?: (apiKey: string) => void;
  readonly onRemoveIllustrationKey?: () => void;
  readonly onToggleIllustrationsEnabled?: (enabled: boolean) => void;
  readonly onSelectIllustrationProvider?: (provider: SelectableImageProviderId) => void;
  readonly onSelectIllustrationModel?: (model: string) => void;
  readonly onTestIllustrationKey?: () => void;
  readonly onReloadApp?: () => void;
}

export interface TypographyPanel {
  readonly root: HTMLElement;
  setHidden(hidden: boolean): void;
  getActiveTab(): SettingsPanelTab;
  setActiveTab(tab: SettingsPanelTab, options?: { readonly focusTab?: boolean }): void;
  setValues(typography: ReadingTypography): void;
  setThemeValue(theme: ReadingTheme): void;
  setAiSettings(state: AiSettingsViewState): void;
  setIllustrationSettings?(state: IllustrationSettingsViewState): void;
  setTypographyDisabled(disabled: boolean): void;
  setDisabled(disabled: boolean): void;
  setPoliteAnnouncementsSuppressed?(suppressed: boolean): void;
  focusHeading?(): void;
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
const OTHER_MODEL_OPTION_VALUE = '__other__';
const OTHER_MODEL_OPTION_LABEL = 'Other model ID...';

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
    provider: SelectableAiProviderId;
    model: string;
    localHost: LocalAiHost;
    localPort: number;
    customBaseUrl: string;
    customOriginAcknowledged: boolean;
    testState: AiKeyTestViewState;
    modelListState: AiModelListViewState;
    requestCount: number;
  } = {
    enabled: false,
    hasKey: false,
    maskedKey: '',
    provider: DEFAULT_TEXT_AI_PROVIDER,
    model: getTextAiProviderOption(DEFAULT_TEXT_AI_PROVIDER).defaultModel,
    localHost: DEFAULT_LOCAL_AI_HOST,
    localPort: DEFAULT_LOCAL_AI_PORT,
    customBaseUrl: '',
    customOriginAcknowledged: false,
    testState: { status: 'idle', message: '' },
    modelListState: { status: 'idle' },
    requestCount: 0,
  };
  let aiCustomModelEntryOpen = false;
  let illustrationState: {
    enabled: boolean;
    hasKey: boolean;
    maskedKey: string;
    provider: SelectableImageProviderId;
    model: string;
    testState: AiKeyTestViewState;
    modelListState: AiModelListViewState;
  } = {
    enabled: false,
    hasKey: false,
    maskedKey: '',
    provider: DEFAULT_IMAGE_PROVIDER,
    model: DEFAULT_IMAGE_MODEL,
    testState: { status: 'idle', message: '' },
    modelListState: { status: 'idle' },
  };
  let illustrationCustomModelEntryOpen = false;

  const root = document.createElement('aside');
  root.id = 'typography-panel';
  root.className = 'typography-panel';
  root.setAttribute('aria-label', 'Reading settings');
  root.hidden = true;

  const header = document.createElement('div');
  header.className = 'typography-header';

  const heading = document.createElement('h2');
  heading.id = 'typography-heading';
  heading.className = 'typography-heading';
  heading.tabIndex = -1;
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
  decreaseButton.setAttribute('aria-label', 'A- Decrease font size');
  decreaseButton.textContent = 'A-';

  const fontSizeReadout = document.createElement('span');
  fontSizeReadout.id = 'typography-font-size-value';
  fontSizeReadout.className = 'typography-stepper-value';
  fontSizeReadout.textContent = `${current.fontSize}%`;

  const increaseButton = document.createElement('button');
  increaseButton.id = 'typography-font-size-increase';
  increaseButton.type = 'button';
  increaseButton.className = 'button typography-stepper-button';
  increaseButton.setAttribute('aria-label', 'A+ Increase font size');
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

  const keepJustifiedField = document.createElement('label');
  keepJustifiedField.className = 'typography-field typography-checkbox-field';

  const keepJustifiedCheckbox = document.createElement('input');
  keepJustifiedCheckbox.id = 'typography-keep-justified';
  keepJustifiedCheckbox.type = 'checkbox';
  keepJustifiedCheckbox.className = 'typography-checkbox';
  keepJustifiedCheckbox.checked = Boolean(current.keepJustified);
  keepJustifiedField.htmlFor = keepJustifiedCheckbox.id;

  const keepJustifiedLabel = document.createElement('span');
  keepJustifiedLabel.className = 'typography-checkbox-label';
  keepJustifiedLabel.textContent = 'Keep justified text on small screens';

  keepJustifiedCheckbox.addEventListener('change', () => {
    callbacks.onChange({ keepJustified: keepJustifiedCheckbox.checked });
  });

  keepJustifiedField.append(keepJustifiedCheckbox, keepJustifiedLabel);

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
    keepJustifiedField,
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

  const getAiDisclosureTitle = (provider: SelectableAiProviderId): string =>
    providerRequiresApiKey(provider) ? 'Before you save a key:' : 'Before you connect:';

  const getAiTestButtonLabel = (provider: SelectableAiProviderId, hasKey: boolean): string =>
    (provider === 'local' || provider === 'custom') && !hasKey ? 'Test connection' : 'Test key';

  const aiDisclosureTitle = document.createElement('p');
  aiDisclosureTitle.className = 'ai-disclosure-title';
  aiDisclosureTitle.textContent = getAiDisclosureTitle(aiState.provider);

  const aiDisclosureList = document.createElement('ul');
  aiDisclosureList.className = 'ai-disclosure-list';

  const aiDisclosureRecipient = document.createElement('span');
  aiDisclosureRecipient.id = 'ai-disclosure-recipient';

  const aiDisclosureCost = document.createElement('span');
  aiDisclosureCost.id = 'ai-disclosure-cost';

  const disclosureItems: ReadonlyArray<{
    readonly lead: string;
    readonly detail?: string;
    readonly detailEl?: HTMLSpanElement;
  }> = [
    {
      lead: 'What is sent: ',
      detail: 'Only chapter text up to your reading position and characters found so far — never unread pages.',
    },
    {
      lead: 'To whom: ',
      detailEl: aiDisclosureRecipient,
    },
    {
      lead: 'Cost: ',
      detailEl: aiDisclosureCost,
    },
    {
      lead: 'Stored locally: ',
      detail: 'Your key stays only in this browser (IndexedDB). Saving fetches available models from the provider.',
    },
  ];

  for (const item of disclosureItems) {
    const li = document.createElement('li');
    const strong = document.createElement('strong');
    strong.textContent = item.lead;
    const textSpan = item.detailEl ?? document.createElement('span');
    if (item.detail !== undefined) {
      textSpan.textContent = item.detail;
    }
    li.append(strong, textSpan);
    aiDisclosureList.append(li);
  }

  aiDisclosure.append(aiDisclosureTitle, aiDisclosureList);

  const aiSelfHostedNote = document.createElement('p');
  aiSelfHostedNote.id = 'ai-self-hosted-note';
  aiSelfHostedNote.className = 'ai-self-hosted-note';
  aiSelfHostedNote.textContent =
    'Presets and Local model are shortcuts. Choose Custom (OpenAI-compatible) for any HTTPS OpenAI-compatible server (or http://localhost / http://127.0.0.1).';

  const aiProviderField = createSelectField(
    'ai-provider-select',
    'AI provider',
    TEXT_AI_PROVIDER_OPTIONS.map((option) => ({ value: option.id, label: option.label })),
    DEFAULT_TEXT_AI_PROVIDER,
    (provider) => {
      const normalizedProvider = normalizeTextAiProvider(provider);
      const nextModel = getTextAiProviderOption(normalizedProvider).defaultModel;
      const providerChanged = normalizedProvider !== aiState.provider;
      aiState = {
        ...aiState,
        provider: normalizedProvider,
        model: nextModel,
        ...(providerChanged
          ? {
              enabled: false,
              hasKey: false,
              maskedKey: '',
              testState: { status: 'idle', message: '' },
              modelListState: { status: 'idle' },
            }
          : {}),
      };
      clearAiKeyError();
      clearAiLocalPortError();
      clearAiCustomUrlError();
      if (providerChanged) {
        aiCustomModelEntryOpen = false;
        aiCustomOriginPreview.textContent = '';
        aiCustomOriginPreview.hidden = true;
        aiCustomUrlInput.value = aiState.customBaseUrl;
      }
      syncAiStates();
      callbacks.onSelectAiProvider?.(normalizedProvider);
    },
  );

  // Local model host/port configuration and setup help (shown only when provider === 'local')
  const aiLocalConfig = document.createElement('div');
  aiLocalConfig.id = 'ai-local-config';
  aiLocalConfig.className = 'ai-local-config';
  aiLocalConfig.hidden = true;

  const aiLocalRow = document.createElement('div');
  aiLocalRow.className = 'ai-local-row';

  const aiLocalHostField = createSelectField<LocalAiHost>(
    'ai-local-host',
    'Local host',
    [
      { value: 'localhost', label: 'http://localhost' },
      { value: '127.0.0.1', label: 'http://127.0.0.1' },
    ],
    DEFAULT_LOCAL_AI_HOST,
    (host) => {
      const normalizedHost = normalizeLocalAiHost(host);
      aiState = { ...aiState, localHost: normalizedHost };
      syncAiStates();
      callbacks.onChangeLocalAiConfig?.({ host: normalizedHost, port: aiState.localPort });
    },
  );

  const aiLocalPortGroup = document.createElement('div');
  aiLocalPortGroup.className = 'typography-field';

  const aiLocalPortLabel = document.createElement('label');
  aiLocalPortLabel.htmlFor = 'ai-local-port';
  aiLocalPortLabel.className = 'typography-label';
  aiLocalPortLabel.textContent = 'Local port';

  const aiLocalPortInput = document.createElement('input');
  aiLocalPortInput.id = 'ai-local-port';
  aiLocalPortInput.type = 'number';
  aiLocalPortInput.className = 'ai-key-input ai-local-port-input';
  aiLocalPortInput.min = String(MIN_LOCAL_AI_PORT);
  aiLocalPortInput.max = String(MAX_LOCAL_AI_PORT);
  aiLocalPortInput.step = '1';
  aiLocalPortInput.value = String(DEFAULT_LOCAL_AI_PORT);
  aiLocalPortInput.setAttribute('aria-describedby', 'ai-local-port-error ai-local-help');

  const aiLocalPortError = document.createElement('p');
  aiLocalPortError.id = 'ai-local-port-error';
  aiLocalPortError.className = 'ai-key-error';
  aiLocalPortError.setAttribute('role', 'alert');
  aiLocalPortError.hidden = true;

  aiLocalPortGroup.append(aiLocalPortLabel, aiLocalPortInput);
  aiLocalRow.append(aiLocalHostField.group, aiLocalPortGroup);

  const aiLocalHelp = document.createElement('div');
  aiLocalHelp.id = 'ai-local-help';
  aiLocalHelp.className = 'ai-local-help';

  const kathaOrigin =
    typeof window !== 'undefined' && typeof window.location?.origin === 'string' && window.location.origin !== 'null'
      ? window.location.origin
      : 'https://your-katha-origin';

  const aiLocalHelpTitle = document.createElement('p');
  aiLocalHelpTitle.className = 'ai-disclosure-title';
  aiLocalHelpTitle.textContent = 'Local model setup (Ollama or LM Studio):';

  const aiLocalHelpList = document.createElement('ul');
  aiLocalHelpList.className = 'ai-disclosure-list';

  const ollamaHelpItem = document.createElement('li');
  const ollamaLead = document.createElement('strong');
  ollamaLead.textContent = `Ollama (default port ${DEFAULT_LOCAL_AI_PORT}): `;
  const ollamaDetail = document.createElement('span');
  ollamaDetail.textContent = `Allow browser requests from Katha by starting Ollama with `;
  const ollamaCmd = document.createElement('code');
  ollamaCmd.className = 'ai-local-code';
  ollamaCmd.textContent = `OLLAMA_ORIGINS="${kathaOrigin}" ollama serve`;
  ollamaHelpItem.append(ollamaLead, ollamaDetail, ollamaCmd);

  const lmStudioHelpItem = document.createElement('li');
  const lmStudioLead = document.createElement('strong');
  lmStudioLead.textContent = `LM Studio (default port ${LM_STUDIO_DEFAULT_PORT}): `;
  const lmStudioDetail = document.createElement('span');
  lmStudioDetail.textContent =
    'Start the Local Server with CORS enabled, then enter the loaded model name below.';
  lmStudioHelpItem.append(lmStudioLead, lmStudioDetail);

  aiLocalHelpList.append(ollamaHelpItem, lmStudioHelpItem);
  aiLocalHelp.append(aiLocalHelpTitle, aiLocalHelpList);
  aiLocalConfig.append(aiLocalRow, aiLocalPortError, aiLocalHelp);

  // Custom OpenAI-compatible endpoint configuration (shown only when provider === 'custom')
  const aiCustomConfig = document.createElement('div');
  aiCustomConfig.id = 'ai-custom-config';
  aiCustomConfig.className = 'ai-custom-config';
  aiCustomConfig.hidden = true;

  const aiCustomUrlForm = document.createElement('form');
  aiCustomUrlForm.id = 'ai-custom-url-form';
  aiCustomUrlForm.className = 'ai-key-form';
  aiCustomUrlForm.setAttribute('novalidate', '');

  const aiCustomUrlLabel = document.createElement('label');
  aiCustomUrlLabel.htmlFor = 'ai-custom-url-input';
  aiCustomUrlLabel.className = 'typography-label';
  aiCustomUrlLabel.textContent = 'Custom base URL';

  const aiCustomUrlInput = document.createElement('input');
  aiCustomUrlInput.id = 'ai-custom-url-input';
  aiCustomUrlInput.type = 'url';
  aiCustomUrlInput.className = 'ai-key-input';
  aiCustomUrlInput.setAttribute('autocomplete', 'off');
  aiCustomUrlInput.setAttribute('spellcheck', 'false');
  aiCustomUrlInput.setAttribute('autocapitalize', 'off');
  aiCustomUrlInput.setAttribute('placeholder', 'https://api.example.com/v1');
  aiCustomUrlInput.setAttribute('aria-describedby', 'ai-custom-url-error ai-custom-origin-preview');

  const aiCustomOriginPreview = document.createElement('p');
  aiCustomOriginPreview.id = 'ai-custom-origin-preview';
  aiCustomOriginPreview.className = 'ai-custom-origin-preview';
  aiCustomOriginPreview.hidden = true;

  const aiCustomUrlError = document.createElement('p');
  aiCustomUrlError.id = 'ai-custom-url-error';
  aiCustomUrlError.className = 'ai-key-error';
  aiCustomUrlError.setAttribute('role', 'alert');
  aiCustomUrlError.hidden = true;

  const aiCustomUrlActions = document.createElement('div');
  aiCustomUrlActions.className = 'ai-key-actions';

  const aiSaveCustomUrlButton = document.createElement('button');
  aiSaveCustomUrlButton.id = 'ai-save-custom-url';
  aiSaveCustomUrlButton.type = 'submit';
  aiSaveCustomUrlButton.className = 'button primary-button';
  aiSaveCustomUrlButton.textContent = 'Save URL';

  aiCustomUrlActions.append(aiSaveCustomUrlButton);
  aiCustomUrlForm.append(
    aiCustomUrlLabel,
    aiCustomUrlInput,
    aiCustomOriginPreview,
    aiCustomUrlError,
    aiCustomUrlActions,
  );

  const aiCustomNotice = document.createElement('div');
  aiCustomNotice.id = 'ai-custom-first-request-notice';
  aiCustomNotice.className = 'ai-custom-notice';
  aiCustomNotice.hidden = true;

  const aiCustomNoticeText = document.createElement('p');
  aiCustomNoticeText.id = 'ai-custom-notice-text';
  aiCustomNoticeText.className = 'ai-custom-notice-text';

  const aiCustomConsentField = document.createElement('div');
  aiCustomConsentField.className = 'ai-enable-field';

  const aiCustomConsentCheckbox = document.createElement('input');
  aiCustomConsentCheckbox.id = 'ai-custom-consent-checkbox';
  aiCustomConsentCheckbox.type = 'checkbox';
  aiCustomConsentCheckbox.className = 'ai-enable-checkbox';
  aiCustomConsentCheckbox.checked = false;
  aiCustomConsentCheckbox.setAttribute('aria-describedby', aiCustomNoticeText.id);

  const aiCustomConsentLabel = document.createElement('label');
  aiCustomConsentLabel.htmlFor = aiCustomConsentCheckbox.id;
  aiCustomConsentLabel.className = 'ai-enable-label';
  aiCustomConsentLabel.textContent = 'I understand the text read so far will be sent to this server';

  aiCustomConsentField.append(aiCustomConsentCheckbox, aiCustomConsentLabel);
  aiCustomNotice.append(aiCustomNoticeText, aiCustomConsentField);
  aiCustomConfig.append(aiCustomUrlForm, aiCustomNotice);

  const updateCustomUrlPreview = (rawValue: string): void => {
    const trimmed = rawValue.trim();
    if (trimmed.length === 0) {
      aiCustomOriginPreview.textContent = '';
      aiCustomOriginPreview.hidden = true;
      clearAiCustomUrlError();
      return;
    }
    const validated = validateAndNormalizeCustomBaseUrl(trimmed);
    if (validated.ok) {
      clearAiCustomUrlError();
      aiCustomOriginPreview.textContent = `Final origin: ${validated.origin} (requests go to ${validated.endpointUrl})`;
      aiCustomOriginPreview.hidden = false;
    } else {
      aiCustomOriginPreview.textContent = '';
      aiCustomOriginPreview.hidden = true;
      aiCustomUrlError.textContent = validated.message;
      aiCustomUrlError.hidden = false;
      aiCustomUrlInput.setAttribute('aria-invalid', 'true');
      aiCustomUrlInput.setAttribute('aria-errormessage', 'ai-custom-url-error');
    }
  };

  aiCustomUrlInput.addEventListener('input', () => {
    clearAiCustomUrlError();
  });

  aiCustomUrlInput.addEventListener('change', () => {
    updateCustomUrlPreview(aiCustomUrlInput.value);
  });

  aiSaveCustomUrlButton.addEventListener('mousedown', (event) => {
    event.preventDefault();
  });

  aiCustomUrlForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const validated = validateAndNormalizeCustomBaseUrl(aiCustomUrlInput.value);
    if (!validated.ok) {
      aiCustomOriginPreview.textContent = '';
      aiCustomOriginPreview.hidden = true;
      aiCustomUrlError.textContent = validated.message;
      aiCustomUrlError.hidden = false;
      aiCustomUrlInput.setAttribute('aria-invalid', 'true');
      aiCustomUrlInput.setAttribute('aria-errormessage', 'ai-custom-url-error');
      aiCustomUrlInput.focus();
      return;
    }
    clearAiCustomUrlError();
    aiCustomUrlInput.value = validated.normalizedBaseUrl;
    aiCustomOriginPreview.textContent = `Final origin: ${validated.origin} (requests go to ${validated.endpointUrl})`;
    aiCustomOriginPreview.hidden = false;
    callbacks.onSaveCustomAiUrl?.(validated.normalizedBaseUrl);
  });

  aiCustomConsentCheckbox.addEventListener('change', () => {
    const validated = validateAndNormalizeCustomBaseUrl(aiState.customBaseUrl);
    if (!validated.ok) {
      aiCustomConsentCheckbox.checked = false;
      return;
    }
    callbacks.onAcknowledgeCustomAiOrigin?.(validated.origin, aiCustomConsentCheckbox.checked);
  });

  // Model picker (<select> of fetched or default models + "Other model ID..." text input)
  const aiModelGroup = document.createElement('div');
  aiModelGroup.className = 'typography-field';

  const aiModelLabel = document.createElement('label');
  aiModelLabel.htmlFor = 'ai-model-select';
  aiModelLabel.className = 'typography-label';
  aiModelLabel.textContent = 'Model';

  const aiModelSelect = document.createElement('select');
  aiModelSelect.id = 'ai-model-select';
  aiModelSelect.className = 'select-control typography-select';

  const aiModelListStatus = document.createElement('p');
  aiModelListStatus.id = 'ai-model-list-status';
  aiModelListStatus.className = 'ai-model-status';
  aiModelListStatus.setAttribute('role', 'status');
  aiModelListStatus.setAttribute('aria-live', 'polite');
  aiModelListStatus.setAttribute('aria-atomic', 'true');
  aiModelListStatus.hidden = true;

  const aiModelListError = document.createElement('p');
  aiModelListError.id = 'ai-model-list-error';
  aiModelListError.className = 'ai-key-error ai-model-error';
  aiModelListError.setAttribute('role', 'alert');
  aiModelListError.setAttribute('aria-atomic', 'true');
  aiModelListError.hidden = true;

  const aiModelCustomField = document.createElement('div');
  aiModelCustomField.id = 'ai-model-custom-field';
  aiModelCustomField.className = 'ai-model-custom-field';
  aiModelCustomField.hidden = true;

  const aiModelCustomLabel = document.createElement('label');
  aiModelCustomLabel.htmlFor = 'ai-model-input';
  aiModelCustomLabel.className = 'typography-label';
  aiModelCustomLabel.textContent = 'Custom model ID';

  const aiModelInput = document.createElement('input');
  aiModelInput.id = 'ai-model-input';
  aiModelInput.type = 'text';
  aiModelInput.className = 'ai-key-input ai-model-input';
  aiModelInput.setAttribute('list', 'ai-model-suggestions');
  aiModelInput.setAttribute('autocomplete', 'off');
  aiModelInput.setAttribute('spellcheck', 'false');
  aiModelInput.setAttribute('autocapitalize', 'off');
  aiModelInput.value = getTextAiProviderOption(DEFAULT_TEXT_AI_PROVIDER).defaultModel;

  const aiModelDatalist = document.createElement('datalist');
  aiModelDatalist.id = 'ai-model-suggestions';

  const replaceElementChildren = (parent: HTMLElement, children: HTMLElement[]): void => {
    if (typeof parent.replaceChildren === 'function') {
      parent.replaceChildren(...children);
    } else {
      const stubChildren = (parent as unknown as { children?: unknown[] }).children;
      if (Array.isArray(stubChildren)) {
        stubChildren.length = 0;
      }
      parent.append(...children);
    }
  };

  const populateAiModelControl = (
    provider: SelectableAiProviderId,
    selectedModel: string,
    modelListState: AiModelListViewState,
  ): void => {
    const providerOption = getTextAiProviderOption(provider);
    const hasFetchedModels =
      Array.isArray(modelListState.models) && modelListState.models.length > 0;
    const baseModels = hasFetchedModels ? modelListState.models! : providerOption.suggestedModels;
    const normalizedModel = normalizeTextAiModel(provider, selectedModel);

    const datalistNodes = baseModels.map((m) => {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.label;
      return opt;
    });
    replaceElementChildren(aiModelDatalist, datalistNodes);
    aiModelInput.setAttribute('placeholder', providerOption.defaultModel);

    const selectNodes: HTMLOptionElement[] = [];
    const inBaseList = baseModels.some((m) => m.id === normalizedModel);
    if (!inBaseList && normalizedModel.length > 0) {
      const currentOpt = document.createElement('option');
      currentOpt.value = normalizedModel;
      currentOpt.textContent = normalizedModel;
      selectNodes.push(currentOpt);
    }
    for (const m of baseModels) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.label;
      selectNodes.push(opt);
    }
    const otherOpt = document.createElement('option');
    otherOpt.value = OTHER_MODEL_OPTION_VALUE;
    otherOpt.textContent = OTHER_MODEL_OPTION_LABEL;
    selectNodes.push(otherOpt);

    replaceElementChildren(aiModelSelect, selectNodes);
    aiModelSelect.value = aiCustomModelEntryOpen ? OTHER_MODEL_OPTION_VALUE : normalizedModel;
    aiModelCustomField.hidden = !aiCustomModelEntryOpen;
    if (!(aiCustomModelEntryOpen && document.activeElement === aiModelInput)) {
      aiModelInput.value = normalizedModel;
    }

    if (modelListState.status === 'loading') {
      aiModelListStatus.textContent = modelListState.message || 'Loading models...';
      aiModelListStatus.hidden = false;
      aiModelListError.textContent = '';
      aiModelListError.hidden = true;
    } else if (modelListState.status === 'error') {
      const providerName = getTextAiProviderDisplayName(provider);
      aiModelListStatus.textContent = '';
      aiModelListStatus.hidden = true;
      aiModelListError.textContent =
        modelListState.message ||
        `Couldn't load the model list from ${providerName}; showing Katha's defaults.`;
      aiModelListError.hidden = false;
    } else {
      aiModelListStatus.textContent = '';
      aiModelListStatus.hidden = true;
      aiModelListError.textContent = '';
      aiModelListError.hidden = true;
    }
  };

  aiModelSelect.addEventListener('change', () => {
    if (aiModelSelect.value === OTHER_MODEL_OPTION_VALUE) {
      aiCustomModelEntryOpen = true;
      aiModelCustomField.hidden = false;
      aiModelInput.value = normalizeTextAiModel(aiState.provider, aiState.model);
      aiModelInput.focus();
      return;
    }
    aiCustomModelEntryOpen = false;
    aiModelCustomField.hidden = true;
    const normalizedModel = normalizeTextAiModel(aiState.provider, aiModelSelect.value);
    aiState = { ...aiState, model: normalizedModel };
    aiModelInput.value = normalizedModel;
    callbacks.onSelectAiModel?.(normalizedModel);
  });

  aiModelInput.addEventListener('change', () => {
    const shouldRestoreFocus = document.activeElement === aiModelInput;
    const normalizedModel = normalizeTextAiModel(aiState.provider, aiModelInput.value);
    aiState = { ...aiState, model: normalizedModel };
    aiModelInput.value = normalizedModel;
    aiCustomModelEntryOpen = false;
    populateAiModelControl(aiState.provider, normalizedModel, aiState.modelListState);
    if (shouldRestoreFocus) {
      aiModelSelect.focus();
    }
    callbacks.onSelectAiModel?.(normalizedModel);
  });

  aiModelInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const shouldRestoreFocus = document.activeElement === aiModelInput;
    aiCustomModelEntryOpen = false;
    populateAiModelControl(aiState.provider, aiState.model, aiState.modelListState);
    if (shouldRestoreFocus) {
      aiModelSelect.focus();
    }
  });

  aiLocalPortInput.addEventListener('input', () => {
    clearAiLocalPortError();
  });

  aiLocalPortInput.addEventListener('change', () => {
    const raw = aiLocalPortInput.value.trim();
    const parsed = Number.parseInt(raw, 10);
    if (!/^\d{1,5}$/.test(raw) || parsed < MIN_LOCAL_AI_PORT || parsed > MAX_LOCAL_AI_PORT) {
      aiLocalPortError.textContent = `Enter a port number between ${MIN_LOCAL_AI_PORT} and ${MAX_LOCAL_AI_PORT}.`;
      aiLocalPortError.hidden = false;
      aiLocalPortInput.setAttribute('aria-invalid', 'true');
      aiLocalPortInput.setAttribute('aria-errormessage', 'ai-local-port-error');
      return;
    }
    clearAiLocalPortError();
    aiState = { ...aiState, localPort: parsed };
    aiLocalPortInput.value = String(parsed);
    syncAiStates();
    callbacks.onChangeLocalAiConfig?.({ host: aiState.localHost, port: parsed });
  });

  aiModelCustomField.append(aiModelCustomLabel, aiModelInput, aiModelDatalist);
  aiModelGroup.append(aiModelLabel, aiModelSelect, aiModelCustomField, aiModelListStatus, aiModelListError);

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
  aiTestButton.textContent = getAiTestButtonLabel(aiState.provider, aiState.hasKey);
  aiTestButton.setAttribute('aria-describedby', aiTestKeyNote.id);
  aiTestButton.disabled = true;

  aiTestActions.append(aiTestButton);

  const triggerReload = (): void => {
    if (callbacks.onReloadApp) {
      callbacks.onReloadApp();
    } else if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
      window.location.reload();
    }
  };

  const aiTestStatus = document.createElement('p');
  aiTestStatus.id = 'ai-test-status';
  aiTestStatus.className = 'ai-test-status';
  aiTestStatus.setAttribute('role', 'status');
  aiTestStatus.setAttribute('aria-live', 'polite');
  aiTestStatus.setAttribute('aria-atomic', 'true');
  aiTestStatus.hidden = true;

  const aiTestReloadButton = document.createElement('button');
  aiTestReloadButton.id = 'ai-test-reload';
  aiTestReloadButton.type = 'button';
  aiTestReloadButton.className = 'button ai-test-reload-button';
  aiTestReloadButton.textContent = 'Reload';
  aiTestReloadButton.hidden = true;
  aiTestReloadButton.addEventListener('click', triggerReload);

  const aiTestError = document.createElement('p');
  aiTestError.id = 'ai-test-error';
  aiTestError.className = 'ai-key-error ai-test-error';
  aiTestError.setAttribute('role', 'alert');
  aiTestError.setAttribute('aria-atomic', 'true');
  aiTestError.hidden = true;

  aiSavedKeyBox.append(
    aiSavedKeyMask,
    aiTestKeyNote,
    aiTestActions,
    aiTestStatus,
    aiTestReloadButton,
    aiTestError,
  );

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
  aiKeyInput.setAttribute('aria-describedby', 'ai-key-error');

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

  aiSettings.append(
    aiEnableField,
    aiDisclosure,
    aiProviderField.group,
    aiLocalConfig,
    aiCustomConfig,
    aiModelGroup,
    aiSavedKeyBox,
    aiKeyForm,
    aiSelfHostedNote,
  );

  // Illustrations subsection inside Settings › AI (off by default, reader chooses provider & model + BYO key)
  const illustrationsSection = document.createElement('section');
  illustrationsSection.id = 'ai-illustrations-section';
  illustrationsSection.className = 'ai-illustrations-section';
  illustrationsSection.setAttribute('aria-labelledby', 'ai-illustrations-heading');

  const illustrationsHeadingWrapper = document.createElement('h3');
  illustrationsHeadingWrapper.className = 'ai-subsection-title';

  let illustrationsExpanded = false;
  const illustrationsHeading = document.createElement('button');
  illustrationsHeading.id = 'ai-illustrations-heading';
  illustrationsHeading.type = 'button';
  illustrationsHeading.className = 'button ai-subsection-heading';
  illustrationsHeading.textContent = 'Illustrations';
  illustrationsHeading.setAttribute('aria-expanded', 'false');
  illustrationsHeading.setAttribute('aria-controls', 'ai-illustrations-content');
  illustrationsHeadingWrapper.append(illustrationsHeading);

  const illustrationsContent = document.createElement('div');
  illustrationsContent.id = 'ai-illustrations-content';
  illustrationsContent.className = 'ai-illustrations-content';
  illustrationsContent.hidden = true;

  illustrationsHeading.addEventListener('click', () => {
    illustrationsExpanded = !illustrationsExpanded;
    illustrationsHeading.setAttribute('aria-expanded', illustrationsExpanded ? 'true' : 'false');
    illustrationsContent.hidden = !illustrationsExpanded;
  });

  const illustrationsStatus = document.createElement('p');
  illustrationsStatus.id = 'ai-illustrations-status';
  illustrationsStatus.className = 'ai-status';

  const illustrationsEnableField = document.createElement('div');
  illustrationsEnableField.className = 'ai-enable-field';

  const illustrationsEnableCheckbox = document.createElement('input');
  illustrationsEnableCheckbox.id = 'ai-illustrations-enabled-toggle';
  illustrationsEnableCheckbox.type = 'checkbox';
  illustrationsEnableCheckbox.className = 'ai-enable-checkbox';
  illustrationsEnableCheckbox.checked = false;
  illustrationsEnableCheckbox.disabled = true;
  illustrationsEnableCheckbox.setAttribute('aria-describedby', 'ai-illustrations-disclosure');

  const illustrationsEnableLabel = document.createElement('label');
  illustrationsEnableLabel.htmlFor = illustrationsEnableCheckbox.id;
  illustrationsEnableLabel.className = 'ai-enable-label';
  illustrationsEnableLabel.textContent = 'Enable scene illustrations';

  illustrationsEnableField.append(illustrationsEnableCheckbox, illustrationsEnableLabel);

  const illustrationsDisclosure = document.createElement('div');
  illustrationsDisclosure.id = 'ai-illustrations-disclosure';
  illustrationsDisclosure.className = 'ai-disclosure';

  const illustrationsDisclosureTitle = document.createElement('p');
  illustrationsDisclosureTitle.className = 'ai-disclosure-title';
  illustrationsDisclosureTitle.textContent = 'Before you save an illustration key:';

  const illustrationsDisclosureList = document.createElement('ul');
  illustrationsDisclosureList.className = 'ai-disclosure-list';

  const illustrationsRecipientDetail = document.createElement('span');
  illustrationsRecipientDetail.id = 'ai-illustrations-recipient';

  const illustrationDisclosureItems: ReadonlyArray<{
    readonly lead: string;
    readonly detail?: string;
    readonly detailEl?: HTMLSpanElement;
  }> = [
    {
      lead: 'What is sent: ',
      detail:
        'Only a short scene description built from the book text up to your reading position (plus style and size) — never unread pages.',
    },
    {
      lead: 'To whom: ',
      detailEl: illustrationsRecipientDetail,
    },
    {
      lead: 'Cost: ',
      detail: 'Generating images bills your own account with the image provider you chose and costs you money.',
    },
    {
      lead: 'Stored locally: ',
      detail: 'Your key stays only in this browser (IndexedDB). Saving fetches available models from the provider when supported.',
    },
  ];

  for (const item of illustrationDisclosureItems) {
    const li = document.createElement('li');
    const strong = document.createElement('strong');
    strong.textContent = item.lead;
    const textSpan = item.detailEl ?? document.createElement('span');
    if (item.detail !== undefined) {
      textSpan.textContent = item.detail;
    }
    li.append(strong, textSpan);
    illustrationsDisclosureList.append(li);
  }

  illustrationsDisclosure.append(illustrationsDisclosureTitle, illustrationsDisclosureList);

  const illustrationsModelListStatus = document.createElement('p');
  illustrationsModelListStatus.id = 'ai-illustrations-model-list-status';
  illustrationsModelListStatus.className = 'ai-model-status';
  illustrationsModelListStatus.setAttribute('role', 'status');
  illustrationsModelListStatus.setAttribute('aria-live', 'polite');
  illustrationsModelListStatus.setAttribute('aria-atomic', 'true');
  illustrationsModelListStatus.hidden = true;

  const illustrationsModelListError = document.createElement('p');
  illustrationsModelListError.id = 'ai-illustrations-model-list-error';
  illustrationsModelListError.className = 'ai-key-error ai-model-error';
  illustrationsModelListError.setAttribute('role', 'alert');
  illustrationsModelListError.setAttribute('aria-atomic', 'true');
  illustrationsModelListError.hidden = true;

  const illustrationsModelCustomField = document.createElement('div');
  illustrationsModelCustomField.id = 'ai-illustrations-model-custom-field';
  illustrationsModelCustomField.className = 'ai-model-custom-field';
  illustrationsModelCustomField.hidden = true;

  const illustrationsModelCustomLabel = document.createElement('label');
  illustrationsModelCustomLabel.htmlFor = 'ai-illustrations-model-input';
  illustrationsModelCustomLabel.className = 'typography-label';
  illustrationsModelCustomLabel.textContent = 'Custom image model ID';

  const illustrationsModelInput = document.createElement('input');
  illustrationsModelInput.id = 'ai-illustrations-model-input';
  illustrationsModelInput.type = 'text';
  illustrationsModelInput.className = 'ai-key-input ai-model-input';
  illustrationsModelInput.setAttribute('autocomplete', 'off');
  illustrationsModelInput.setAttribute('spellcheck', 'false');
  illustrationsModelInput.setAttribute('autocapitalize', 'off');
  illustrationsModelInput.value = DEFAULT_IMAGE_MODEL;

  illustrationsModelCustomField.append(illustrationsModelCustomLabel, illustrationsModelInput);

  const populateIllustrationModels = (
    select: HTMLSelectElement,
    provider: SelectableImageProviderId,
    selectedModel: string,
    modelListState: AiModelListViewState,
  ): void => {
    const supportsDynamicList = provider !== 'stability';
    const hasFetchedModels =
      supportsDynamicList &&
      Array.isArray(modelListState.models) &&
      modelListState.models.length > 0;
    const baseModels = hasFetchedModels ? modelListState.models! : getImageModelsForProvider(provider);
    const normalizedModel = normalizeSelectableImageModel(provider, selectedModel);
    const optionNodes: HTMLOptionElement[] = [];

    if (supportsDynamicList && !baseModels.some((m) => m.id === normalizedModel) && normalizedModel.length > 0) {
      const currentOpt = document.createElement('option');
      currentOpt.value = normalizedModel;
      currentOpt.textContent = normalizedModel;
      optionNodes.push(currentOpt);
    }

    for (const m of baseModels) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.label;
      optionNodes.push(opt);
    }

    if (supportsDynamicList) {
      const otherOpt = document.createElement('option');
      otherOpt.value = OTHER_MODEL_OPTION_VALUE;
      otherOpt.textContent = OTHER_MODEL_OPTION_LABEL;
      optionNodes.push(otherOpt);
    } else {
      illustrationCustomModelEntryOpen = false;
    }

    replaceElementChildren(select, optionNodes);
    select.value =
      supportsDynamicList && illustrationCustomModelEntryOpen
        ? OTHER_MODEL_OPTION_VALUE
        : normalizedModel;
    illustrationsModelCustomField.hidden = !(supportsDynamicList && illustrationCustomModelEntryOpen);
    if (
      !(
        supportsDynamicList &&
        illustrationCustomModelEntryOpen &&
        document.activeElement === illustrationsModelInput
      )
    ) {
      illustrationsModelInput.value = normalizedModel;
    }
    illustrationsModelInput.setAttribute('placeholder', getImageProviderOption(provider).defaultModel);

    if (!supportsDynamicList) {
      illustrationsModelListStatus.textContent = '';
      illustrationsModelListStatus.hidden = true;
      illustrationsModelListError.textContent = '';
      illustrationsModelListError.hidden = true;
    } else if (modelListState.status === 'loading') {
      illustrationsModelListStatus.textContent = modelListState.message || 'Loading models...';
      illustrationsModelListStatus.hidden = false;
      illustrationsModelListError.textContent = '';
      illustrationsModelListError.hidden = true;
    } else if (modelListState.status === 'error') {
      const providerName = getImageProviderDisplayName(provider);
      illustrationsModelListStatus.textContent = '';
      illustrationsModelListStatus.hidden = true;
      illustrationsModelListError.textContent =
        modelListState.message ||
        `Couldn't load the model list from ${providerName}; showing Katha's defaults.`;
      illustrationsModelListError.hidden = false;
    } else {
      illustrationsModelListStatus.textContent = '';
      illustrationsModelListStatus.hidden = true;
      illustrationsModelListError.textContent = '';
      illustrationsModelListError.hidden = true;
    }
  };

  const illustrationProviderField = createSelectField(
    'ai-illustrations-provider',
    'Image provider',
    IMAGE_PROVIDER_OPTIONS.map((option) => ({ value: option.id, label: option.label })),
    DEFAULT_IMAGE_PROVIDER,
    (provider) => {
      const normalizedProvider = normalizeImageProvider(provider);
      const nextModel = normalizeSelectableImageModel(normalizedProvider, undefined);
      const providerChanged = normalizedProvider !== illustrationState.provider;
      illustrationState = {
        ...illustrationState,
        provider: normalizedProvider,
        model: nextModel,
        ...(providerChanged
          ? {
              enabled: false,
              hasKey: false,
              maskedKey: '',
              testState: { status: 'idle', message: '' },
              modelListState: { status: 'idle' },
            }
          : {}),
      };
      if (providerChanged) {
        illustrationCustomModelEntryOpen = false;
      }
      syncIllustrationStates();
      callbacks.onSelectIllustrationProvider?.(normalizedProvider);
    },
  );

  const illustrationModelField = createSelectField(
    'ai-illustrations-model',
    'Image model',
    getImageModelsForProvider(DEFAULT_IMAGE_PROVIDER).map((option) => ({
      value: option.id,
      label: option.label,
    })),
    DEFAULT_IMAGE_MODEL,
    (model) => {
      if (illustrationState.provider !== 'stability' && model === OTHER_MODEL_OPTION_VALUE) {
        illustrationCustomModelEntryOpen = true;
        illustrationsModelCustomField.hidden = false;
        illustrationsModelInput.value = normalizeSelectableImageModel(
          illustrationState.provider,
          illustrationState.model,
        );
        illustrationsModelInput.focus();
        return;
      }
      illustrationCustomModelEntryOpen = false;
      illustrationsModelCustomField.hidden = true;
      const normalizedModel = normalizeSelectableImageModel(illustrationState.provider, model);
      illustrationState = {
        ...illustrationState,
        model: normalizedModel,
      };
      illustrationsModelInput.value = normalizedModel;
      callbacks.onSelectIllustrationModel?.(normalizedModel);
    },
  );

  illustrationsModelInput.addEventListener('change', () => {
    const shouldRestoreFocus = document.activeElement === illustrationsModelInput;
    const normalizedModel = normalizeSelectableImageModel(
      illustrationState.provider,
      illustrationsModelInput.value,
    );
    illustrationState = {
      ...illustrationState,
      model: normalizedModel,
    };
    illustrationsModelInput.value = normalizedModel;
    illustrationCustomModelEntryOpen = false;
    populateIllustrationModels(
      illustrationModelField.select,
      illustrationState.provider,
      normalizedModel,
      illustrationState.modelListState,
    );
    if (shouldRestoreFocus) {
      illustrationModelField.select.focus();
    }
    callbacks.onSelectIllustrationModel?.(normalizedModel);
  });

  illustrationsModelInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const shouldRestoreFocus = document.activeElement === illustrationsModelInput;
    illustrationCustomModelEntryOpen = false;
    populateIllustrationModels(
      illustrationModelField.select,
      illustrationState.provider,
      illustrationState.model,
      illustrationState.modelListState,
    );
    if (shouldRestoreFocus) {
      illustrationModelField.select.focus();
    }
  });

  illustrationModelField.group.append(
    illustrationsModelCustomField,
    illustrationsModelListStatus,
    illustrationsModelListError,
  );

  const illustrationsSavedKeyBox = document.createElement('div');
  illustrationsSavedKeyBox.id = 'ai-illustrations-saved-key-box';
  illustrationsSavedKeyBox.className = 'ai-saved-key-box';
  illustrationsSavedKeyBox.hidden = true;

  const illustrationsSavedKeyMask = document.createElement('p');
  illustrationsSavedKeyMask.id = 'ai-illustrations-saved-key-mask';
  illustrationsSavedKeyMask.className = 'ai-saved-key-mask';

  const illustrationsTestKeyNote = document.createElement('p');
  illustrationsTestKeyNote.id = 'ai-illustrations-test-key-note';
  illustrationsTestKeyNote.className = 'ai-test-key-note';

  const illustrationsTestActions = document.createElement('div');
  illustrationsTestActions.className = 'ai-test-actions';

  const illustrationsTestButton = document.createElement('button');
  illustrationsTestButton.id = 'ai-illustrations-test-key';
  illustrationsTestButton.type = 'button';
  illustrationsTestButton.className = 'button ai-test-button';
  illustrationsTestButton.textContent = 'Test key';
  illustrationsTestButton.setAttribute('aria-describedby', illustrationsTestKeyNote.id);
  illustrationsTestButton.disabled = true;

  illustrationsTestActions.append(illustrationsTestButton);

  const illustrationsTestStatus = document.createElement('p');
  illustrationsTestStatus.id = 'ai-illustrations-test-status';
  illustrationsTestStatus.className = 'ai-test-status';
  illustrationsTestStatus.setAttribute('role', 'status');
  illustrationsTestStatus.setAttribute('aria-live', 'polite');
  illustrationsTestStatus.setAttribute('aria-atomic', 'true');
  illustrationsTestStatus.hidden = true;

  const illustrationsTestReloadButton = document.createElement('button');
  illustrationsTestReloadButton.id = 'ai-illustrations-test-reload';
  illustrationsTestReloadButton.type = 'button';
  illustrationsTestReloadButton.className = 'button ai-test-reload-button';
  illustrationsTestReloadButton.textContent = 'Reload';
  illustrationsTestReloadButton.hidden = true;
  illustrationsTestReloadButton.addEventListener('click', triggerReload);

  const illustrationsTestError = document.createElement('p');
  illustrationsTestError.id = 'ai-illustrations-test-error';
  illustrationsTestError.className = 'ai-key-error ai-test-error';
  illustrationsTestError.setAttribute('role', 'alert');
  illustrationsTestError.setAttribute('aria-atomic', 'true');
  illustrationsTestError.hidden = true;

  illustrationsSavedKeyBox.append(
    illustrationsSavedKeyMask,
    illustrationsTestKeyNote,
    illustrationsTestActions,
    illustrationsTestStatus,
    illustrationsTestReloadButton,
    illustrationsTestError,
  );

  const illustrationsKeyForm = document.createElement('form');
  illustrationsKeyForm.id = 'ai-illustrations-key-form';
  illustrationsKeyForm.className = 'ai-key-form';
  illustrationsKeyForm.setAttribute('novalidate', '');

  const illustrationsKeyLabel = document.createElement('label');
  illustrationsKeyLabel.htmlFor = 'ai-illustrations-api-key-input';
  illustrationsKeyLabel.className = 'typography-label';
  illustrationsKeyLabel.textContent = 'Image provider API key';

  const illustrationsKeyInput = document.createElement('input');
  illustrationsKeyInput.id = 'ai-illustrations-api-key-input';
  illustrationsKeyInput.type = 'text';
  illustrationsKeyInput.className = 'ai-key-input';
  illustrationsKeyInput.setAttribute('autocomplete', 'off');
  illustrationsKeyInput.setAttribute('spellcheck', 'false');
  illustrationsKeyInput.setAttribute('autocapitalize', 'off');
  illustrationsKeyInput.setAttribute('placeholder', getImageProviderOption(DEFAULT_IMAGE_PROVIDER).keyPlaceholder);
  illustrationsKeyInput.setAttribute('aria-describedby', 'ai-illustrations-key-error');

  const illustrationsKeyError = document.createElement('p');
  illustrationsKeyError.id = 'ai-illustrations-key-error';
  illustrationsKeyError.className = 'ai-key-error';
  illustrationsKeyError.setAttribute('role', 'alert');
  illustrationsKeyError.hidden = true;

  const illustrationsKeyActions = document.createElement('div');
  illustrationsKeyActions.className = 'ai-key-actions';

  const illustrationsSaveButton = document.createElement('button');
  illustrationsSaveButton.id = 'ai-illustrations-save-key';
  illustrationsSaveButton.type = 'submit';
  illustrationsSaveButton.className = 'button primary-button ai-save-button';
  illustrationsSaveButton.textContent = 'Save illustration key';

  const illustrationsRemoveButton = document.createElement('button');
  illustrationsRemoveButton.id = 'ai-illustrations-remove-key';
  illustrationsRemoveButton.type = 'button';
  illustrationsRemoveButton.className = 'button ai-remove-button';
  illustrationsRemoveButton.textContent = 'Remove illustration key';
  illustrationsRemoveButton.hidden = true;

  illustrationsKeyActions.append(illustrationsSaveButton, illustrationsRemoveButton);
  illustrationsKeyForm.append(
    illustrationsKeyLabel,
    illustrationsKeyInput,
    illustrationsKeyError,
    illustrationsKeyActions,
  );

  illustrationsContent.append(
    illustrationsStatus,
    illustrationsEnableField,
    illustrationsDisclosure,
    illustrationProviderField.group,
    illustrationModelField.group,
    illustrationsSavedKeyBox,
    illustrationsKeyForm,
  );

  illustrationsSection.append(illustrationsHeadingWrapper, illustrationsContent);

  aiSettings.append(illustrationsSection);
  aiPanel.append(aiStatus, aiRequestCount, aiSettings);

  root.append(header, displayPanel, aiPanel);

  const clearAiKeyError = (): void => {
    aiKeyError.textContent = '';
    aiKeyError.hidden = true;
    aiKeyInput.removeAttribute('aria-invalid');
    aiKeyInput.removeAttribute('aria-errormessage');
  };

  const clearAiLocalPortError = (): void => {
    aiLocalPortError.textContent = '';
    aiLocalPortError.hidden = true;
    aiLocalPortInput.removeAttribute('aria-invalid');
    aiLocalPortInput.removeAttribute('aria-errormessage');
  };

  const clearAiCustomUrlError = (): void => {
    aiCustomUrlError.textContent = '';
    aiCustomUrlError.hidden = true;
    aiCustomUrlInput.removeAttribute('aria-invalid');
    aiCustomUrlInput.removeAttribute('aria-errormessage');
  };

  const clearIllustrationsKeyError = (): void => {
    illustrationsKeyError.textContent = '';
    illustrationsKeyError.hidden = true;
    illustrationsKeyInput.removeAttribute('aria-invalid');
    illustrationsKeyInput.removeAttribute('aria-errormessage');
  };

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
      clearAiKeyError();
      clearAiLocalPortError();
      clearAiCustomUrlError();
      illustrationsKeyInput.value = '';
      illustrationsKeyInput.type = 'text';
      clearIllustrationsKeyError();
    } else {
      aiKeyInput.type = 'password';
      illustrationsKeyInput.type = 'password';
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
    const providerOption = getTextAiProviderOption(aiState.provider);
    const providerName = getTextAiProviderDisplayName(aiState.provider);
    const requiresKey = providerRequiresApiKey(aiState.provider);
    const isLocal = aiState.provider === 'local';
    const isCustom = aiState.provider === 'custom';
    const customValidated = isCustom
      ? validateAndNormalizeCustomBaseUrl(aiState.customBaseUrl)
      : null;
    const hasValidCustomUrl = customValidated !== null && customValidated.ok;
    const customOrigin = customValidated && customValidated.ok ? customValidated.origin : '';
    const customReady = hasValidCustomUrl && aiState.customOriginAcknowledged;
    const canEnable = isCustom ? customReady : !requiresKey || aiState.hasKey;
    const effectiveEnabled = canEnable && aiState.enabled;

    aiEnableCheckbox.checked = effectiveEnabled;
    aiEnableCheckbox.disabled = !canEnable;

    aiProviderField.select.value = aiState.provider;
    aiLocalConfig.hidden = !isLocal;
    aiLocalHostField.select.value = aiState.localHost;
    aiLocalPortInput.value = String(aiState.localPort);

    aiCustomConfig.hidden = !isCustom;
    if (isCustom) {
      if (aiCustomUrlInput.value.trim() === '' && aiState.customBaseUrl.length > 0) {
        aiCustomUrlInput.value = aiState.customBaseUrl;
      }
      if (hasValidCustomUrl && aiCustomUrlInput.value.trim() === aiState.customBaseUrl) {
        aiCustomOriginPreview.textContent = `Final origin: ${customOrigin} (requests go to ${customValidated.endpointUrl})`;
        aiCustomOriginPreview.hidden = false;
        clearAiCustomUrlError();
      }
      if (hasValidCustomUrl) {
        aiCustomNotice.hidden = false;
        aiCustomNoticeText.textContent = `Before your first request to ${customOrigin}: the book text you have read so far (never unread pages) will be sent directly to ${customOrigin}.`;
        aiCustomConsentLabel.textContent = `I understand the text read so far will be sent to ${customOrigin}`;
        aiCustomConsentCheckbox.checked = aiState.customOriginAcknowledged;
        aiCustomConsentCheckbox.disabled = false;
      } else {
        aiCustomNotice.hidden = true;
        aiCustomConsentCheckbox.checked = false;
        aiCustomConsentCheckbox.disabled = true;
      }
    }

    populateAiModelControl(aiState.provider, aiState.model, aiState.modelListState);
    aiRequestCount.textContent = `AI requests this session: ${aiState.requestCount}`;

    const hostLabel = getTextAiHostLabel(aiState.provider, {
      host: aiState.localHost,
      port: aiState.localPort,
      customBaseUrl: aiState.customBaseUrl,
    });
    aiDisclosureTitle.textContent = getAiDisclosureTitle(aiState.provider);
    aiDisclosureRecipient.textContent = `Directly from this browser to ${hostLabel}. Katha has no server.`;
    aiDisclosureCost.textContent = isLocal
      ? 'Runs on your own machine using your local model server (no cloud API billing).'
      : isCustom
        ? 'Requests go directly to your custom server and follow its own billing and privacy terms.'
        : `Requests bill your own ${providerName} account and cost you money.`;

    aiKeyLabel.textContent = isLocal
      ? 'Local server API key (optional)'
      : isCustom
        ? hasValidCustomUrl
          ? `API key for ${customOrigin} (optional)`
          : 'Custom endpoint API key (save a base URL first)'
        : `${providerName} API key`;
    aiKeyInput.setAttribute('placeholder', providerOption.keyPlaceholder);
    aiKeyInput.disabled = isCustom && !hasValidCustomUrl;
    aiSaveButton.disabled = isCustom && !hasValidCustomUrl;

    aiTestKeyNote.textContent = isLocal
      ? `Testing sends one small request to ${hostLabel} to verify the connection.`
      : isCustom
        ? hasValidCustomUrl
          ? `Stored only in this browser and sent only to ${customOrigin}. Testing sends one small request to ${customOrigin}.`
          : 'Save a valid custom base URL and acknowledge the notice above before testing.'
        : `Stored only in this browser. Testing sends one small request to ${providerName} and bills your account.`;

    const testButtonLabel = getAiTestButtonLabel(aiState.provider, aiState.hasKey);
    const canTest = isCustom ? customReady : aiState.hasKey || !requiresKey;
    if (!canTest) {
      aiStatus.textContent = isCustom
        ? hasValidCustomUrl
          ? `Status: Off — confirm the notice for ${customOrigin} before sending requests.`
          : 'Status: Off — save a custom base URL first.'
        : 'Status: Off — no API key saved.';
      aiSavedKeyBox.hidden = !(isCustom && aiState.hasKey && hasValidCustomUrl);
      aiSavedKeyMask.textContent =
        isCustom && aiState.hasKey && hasValidCustomUrl
          ? `Saved key for ${customOrigin}: ${aiState.maskedKey}`
          : '';
      aiRemoveButton.hidden = !(isCustom && aiState.hasKey && hasValidCustomUrl);
      aiTestButton.disabled = true;
      aiTestButton.textContent = testButtonLabel;
      aiTestButton.removeAttribute('aria-disabled');
      aiTestButton.removeAttribute('aria-busy');
      aiTestStatus.textContent = '';
      aiTestStatus.hidden = true;
      aiTestReloadButton.hidden = true;
      aiTestError.textContent = '';
      aiTestError.hidden = true;
    } else {
      if (isLocal && !aiState.hasKey) {
        aiStatus.textContent = effectiveEnabled
          ? `Status: On — ${providerName} (${aiState.localHost}:${aiState.localPort}).`
          : `Status: Off — ${providerName} (${aiState.localHost}:${aiState.localPort}).`;
        aiSavedKeyMask.textContent = 'No API key required for local models (optional).';
        aiRemoveButton.hidden = true;
      } else if (isCustom && !aiState.hasKey) {
        aiStatus.textContent = effectiveEnabled
          ? `Status: On — ${providerName} (${customOrigin}).`
          : `Status: Off — ${providerName} (${customOrigin}).`;
        aiSavedKeyMask.textContent = `No API key saved for ${customOrigin} (optional).`;
        aiRemoveButton.hidden = true;
      } else if (isCustom && aiState.hasKey) {
        aiStatus.textContent = effectiveEnabled
          ? `Status: On — ${providerName} (${customOrigin}, ${aiState.maskedKey}).`
          : `Status: Off — ${providerName} (${customOrigin}, ${aiState.maskedKey}).`;
        aiSavedKeyMask.textContent = `Saved key for ${customOrigin}: ${aiState.maskedKey}`;
        aiRemoveButton.hidden = false;
      } else {
        aiStatus.textContent = effectiveEnabled
          ? `Status: On — ${providerName} (${aiState.maskedKey}).`
          : `Status: Off — ${providerName} key saved (${aiState.maskedKey}).`;
        aiSavedKeyMask.textContent = `Saved key: ${aiState.maskedKey}`;
        aiRemoveButton.hidden = false;
      }
      aiSavedKeyBox.hidden = false;

      const { status, message } = aiState.testState;
      if (status === 'testing') {
        aiTestButton.disabled = false;
        aiTestButton.textContent = 'Testing…';
        aiTestButton.setAttribute('aria-disabled', 'true');
        aiTestButton.setAttribute('aria-busy', 'true');
        aiTestError.textContent = '';
        aiTestError.hidden = true;
        aiTestReloadButton.hidden = true;
        aiTestStatus.textContent = message || `Testing ${providerName} connection…`;
        aiTestStatus.hidden = false;
      } else if (status === 'success') {
        aiTestButton.disabled = false;
        aiTestButton.textContent = testButtonLabel;
        aiTestButton.removeAttribute('aria-disabled');
        aiTestButton.removeAttribute('aria-busy');
        aiTestError.textContent = '';
        aiTestError.hidden = true;
        aiTestReloadButton.hidden = true;
        aiTestStatus.textContent = message;
        aiTestStatus.hidden = message.length === 0;
      } else if (status === 'reload-required') {
        aiTestButton.disabled = false;
        aiTestButton.textContent = testButtonLabel;
        aiTestButton.removeAttribute('aria-disabled');
        aiTestButton.removeAttribute('aria-busy');
        aiTestError.textContent = '';
        aiTestError.hidden = true;
        aiTestStatus.textContent = message;
        aiTestStatus.hidden = message.length === 0;
        aiTestReloadButton.hidden = message.length === 0;
      } else if (status === 'error') {
        aiTestButton.disabled = false;
        aiTestButton.textContent = testButtonLabel;
        aiTestButton.removeAttribute('aria-disabled');
        aiTestButton.removeAttribute('aria-busy');
        aiTestStatus.textContent = '';
        aiTestStatus.hidden = true;
        aiTestReloadButton.hidden = true;
        aiTestError.textContent = message;
        aiTestError.hidden = message.length === 0;
      } else {
        aiTestButton.disabled = false;
        aiTestButton.textContent = testButtonLabel;
        aiTestButton.removeAttribute('aria-disabled');
        aiTestButton.removeAttribute('aria-busy');
        aiTestStatus.textContent = '';
        aiTestStatus.hidden = true;
        aiTestReloadButton.hidden = true;
        aiTestError.textContent = '';
        aiTestError.hidden = true;
      }
    }
  };

  const syncIllustrationStates = (): void => {
    const providerOption = getImageProviderOption(illustrationState.provider);
    const normalizedModel = normalizeSelectableImageModel(illustrationState.provider, illustrationState.model);
    illustrationState = { ...illustrationState, model: normalizedModel };

    const effectiveEnabled = illustrationState.hasKey && illustrationState.enabled;
    illustrationsEnableCheckbox.checked = effectiveEnabled;
    illustrationsEnableCheckbox.disabled = !illustrationState.hasKey;

    illustrationProviderField.select.value = illustrationState.provider;
    populateIllustrationModels(
      illustrationModelField.select,
      illustrationState.provider,
      normalizedModel,
      illustrationState.modelListState,
    );
    illustrationsKeyInput.setAttribute('placeholder', providerOption.keyPlaceholder);
    illustrationsRecipientDetail.textContent = `Directly from this browser to ${providerOption.hostLabel}. Katha has no server.`;

    const providerName = getImageProviderDisplayName(illustrationState.provider);
    illustrationsTestKeyNote.textContent = `Stored only in this browser. Testing verifies your key with ${providerName} without generating an image.`;
    if (!illustrationState.hasKey) {
      illustrationsStatus.textContent = 'Status: Off — no illustration key saved.';
      illustrationsSavedKeyBox.hidden = true;
      illustrationsSavedKeyMask.textContent = '';
      illustrationsRemoveButton.hidden = true;
      illustrationsTestButton.disabled = true;
      illustrationsTestButton.textContent = 'Test key';
      illustrationsTestButton.removeAttribute('aria-disabled');
      illustrationsTestButton.removeAttribute('aria-busy');
      illustrationsTestStatus.textContent = '';
      illustrationsTestStatus.hidden = true;
      illustrationsTestReloadButton.hidden = true;
      illustrationsTestError.textContent = '';
      illustrationsTestError.hidden = true;
    } else {
      illustrationsStatus.textContent = effectiveEnabled
        ? `Status: On — ${providerName} (${illustrationState.maskedKey}).`
        : `Status: Off — ${providerName} key saved (${illustrationState.maskedKey}).`;
      illustrationsSavedKeyMask.textContent = `Saved illustration key: ${illustrationState.maskedKey}`;
      illustrationsSavedKeyBox.hidden = false;
      illustrationsRemoveButton.hidden = false;

      const { status, message } = illustrationState.testState;
      if (status === 'testing') {
        illustrationsTestButton.disabled = false;
        illustrationsTestButton.textContent = 'Testing…';
        illustrationsTestButton.setAttribute('aria-disabled', 'true');
        illustrationsTestButton.setAttribute('aria-busy', 'true');
        illustrationsTestError.textContent = '';
        illustrationsTestError.hidden = true;
        illustrationsTestReloadButton.hidden = true;
        illustrationsTestStatus.textContent = message || `Testing ${providerName} API key…`;
        illustrationsTestStatus.hidden = false;
      } else if (status === 'success') {
        illustrationsTestButton.disabled = false;
        illustrationsTestButton.textContent = 'Test key';
        illustrationsTestButton.removeAttribute('aria-disabled');
        illustrationsTestButton.removeAttribute('aria-busy');
        illustrationsTestError.textContent = '';
        illustrationsTestError.hidden = true;
        illustrationsTestReloadButton.hidden = true;
        illustrationsTestStatus.textContent = message;
        illustrationsTestStatus.hidden = message.length === 0;
      } else if (status === 'reload-required') {
        illustrationsTestButton.disabled = false;
        illustrationsTestButton.textContent = 'Test key';
        illustrationsTestButton.removeAttribute('aria-disabled');
        illustrationsTestButton.removeAttribute('aria-busy');
        illustrationsTestError.textContent = '';
        illustrationsTestError.hidden = true;
        illustrationsTestStatus.textContent = message;
        illustrationsTestStatus.hidden = message.length === 0;
        illustrationsTestReloadButton.hidden = message.length === 0;
      } else if (status === 'error') {
        illustrationsTestButton.disabled = false;
        illustrationsTestButton.textContent = 'Test key';
        illustrationsTestButton.removeAttribute('aria-disabled');
        illustrationsTestButton.removeAttribute('aria-busy');
        illustrationsTestStatus.textContent = '';
        illustrationsTestStatus.hidden = true;
        illustrationsTestReloadButton.hidden = true;
        illustrationsTestError.textContent = message;
        illustrationsTestError.hidden = message.length === 0;
      } else {
        illustrationsTestButton.disabled = false;
        illustrationsTestButton.textContent = 'Test key';
        illustrationsTestButton.removeAttribute('aria-disabled');
        illustrationsTestButton.removeAttribute('aria-busy');
        illustrationsTestStatus.textContent = '';
        illustrationsTestStatus.hidden = true;
        illustrationsTestReloadButton.hidden = true;
        illustrationsTestError.textContent = '';
        illustrationsTestError.hidden = true;
      }
    }
  };

  illustrationsTestButton.addEventListener('click', () => {
    if (!illustrationState.hasKey || illustrationState.testState.status === 'testing') {
      return;
    }
    callbacks.onTestIllustrationKey?.();
  });

  illustrationsEnableCheckbox.addEventListener('change', () => {
    if (!illustrationState.hasKey) {
      illustrationsEnableCheckbox.checked = false;
      return;
    }
    callbacks.onToggleIllustrationsEnabled?.(illustrationsEnableCheckbox.checked);
  });

  illustrationsKeyInput.addEventListener('input', () => {
    const trimmedLength = illustrationsKeyInput.value.trim().length;
    if (
      trimmedLength > 0 &&
      trimmedLength <= AI_SETTINGS_LIMITS.maxApiKeyLength &&
      (!illustrationsKeyError.hidden || illustrationsKeyInput.getAttribute('aria-invalid') !== null)
    ) {
      clearIllustrationsKeyError();
    }
  });

  illustrationsKeyForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const trimmed = illustrationsKeyInput.value.trim();
    if (trimmed.length === 0) {
      illustrationsKeyError.textContent = 'Enter an image provider API key before saving.';
      illustrationsKeyError.hidden = false;
      illustrationsKeyInput.setAttribute('aria-invalid', 'true');
      illustrationsKeyInput.setAttribute('aria-errormessage', 'ai-illustrations-key-error');
      illustrationsKeyInput.focus();
      return;
    }
    if (trimmed.length > AI_SETTINGS_LIMITS.maxApiKeyLength) {
      illustrationsKeyError.textContent = `API key must be ${AI_SETTINGS_LIMITS.maxApiKeyLength} characters or fewer.`;
      illustrationsKeyError.hidden = false;
      illustrationsKeyInput.setAttribute('aria-invalid', 'true');
      illustrationsKeyInput.setAttribute('aria-errormessage', 'ai-illustrations-key-error');
      illustrationsKeyInput.focus();
      return;
    }
    clearIllustrationsKeyError();
    illustrationsKeyInput.value = '';
    callbacks.onSaveIllustrationKey?.(trimmed);
  });

  illustrationsRemoveButton.addEventListener('click', () => {
    clearIllustrationsKeyError();
    illustrationsKeyInput.value = '';
    callbacks.onRemoveIllustrationKey?.();
    illustrationsKeyInput.focus();
  });

  aiTestButton.addEventListener('click', () => {
    const customValidated =
      aiState.provider === 'custom'
        ? validateAndNormalizeCustomBaseUrl(aiState.customBaseUrl)
        : null;
    const canTest =
      aiState.provider === 'custom'
        ? customValidated !== null && customValidated.ok && aiState.customOriginAcknowledged
        : aiState.hasKey || !providerRequiresApiKey(aiState.provider);
    if (!canTest || aiState.testState.status === 'testing') {
      return;
    }
    callbacks.onTestAiKey?.();
  });

  aiEnableCheckbox.addEventListener('change', () => {
    const customValidated =
      aiState.provider === 'custom'
        ? validateAndNormalizeCustomBaseUrl(aiState.customBaseUrl)
        : null;
    const canEnable =
      aiState.provider === 'custom'
        ? customValidated !== null && customValidated.ok && aiState.customOriginAcknowledged
        : aiState.hasKey || !providerRequiresApiKey(aiState.provider);
    if (!canEnable) {
      aiEnableCheckbox.checked = false;
      return;
    }
    callbacks.onToggleAiEnabled?.(aiEnableCheckbox.checked);
  });

  aiKeyInput.addEventListener('input', () => {
    const trimmedLength = aiKeyInput.value.trim().length;
    if (
      trimmedLength > 0 &&
      trimmedLength <= AI_SETTINGS_LIMITS.maxApiKeyLength &&
      (!aiKeyError.hidden || aiKeyInput.getAttribute('aria-invalid') !== null)
    ) {
      clearAiKeyError();
    }
  });

  const indefiniteArticleFor = (noun: string): 'a' | 'an' =>
    /^[aeiou]/i.test(noun.trim()) ? 'an' : 'a';

  aiKeyForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const trimmed = aiKeyInput.value.trim();
    if (trimmed.length === 0) {
      const providerName = getTextAiProviderDisplayName(aiState.provider);
      aiKeyError.textContent = `Enter ${indefiniteArticleFor(providerName)} ${providerName} API key before saving.`;
      aiKeyError.hidden = false;
      aiKeyInput.setAttribute('aria-invalid', 'true');
      aiKeyInput.setAttribute('aria-errormessage', 'ai-key-error');
      aiKeyInput.focus();
      return;
    }
    if (trimmed.length > AI_SETTINGS_LIMITS.maxApiKeyLength) {
      aiKeyError.textContent = `API key must be ${AI_SETTINGS_LIMITS.maxApiKeyLength} characters or fewer.`;
      aiKeyError.hidden = false;
      aiKeyInput.setAttribute('aria-invalid', 'true');
      aiKeyInput.setAttribute('aria-errormessage', 'ai-key-error');
      aiKeyInput.focus();
      return;
    }
    clearAiKeyError();
    aiKeyInput.value = '';
    callbacks.onSaveAiKey?.(trimmed);
  });

  aiRemoveButton.addEventListener('click', () => {
    clearAiKeyError();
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
    keepJustifiedCheckbox,
  ];

  const syncControlStates = (): void => {
    themeField.select.value = currentTheme;
    fontField.select.value = current.fontFamily;
    lineHeightField.select.value = current.lineHeight;
    marginsField.select.value = current.margins;
    keepJustifiedCheckbox.checked = Boolean(current.keepJustified);
    fontSizeReadout.textContent = `${current.fontSize}%`;

    themeField.select.disabled = false;
    fontField.select.disabled = typographyDisabled;
    lineHeightField.select.disabled = typographyDisabled;
    marginsField.select.disabled = typographyDisabled;
    keepJustifiedCheckbox.disabled = typographyDisabled;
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
  syncIllustrationStates();

  return {
    root,
    setHidden(hidden: boolean): void {
      root.hidden = hidden;
      if (hidden) {
        aiKeyInput.value = '';
        aiKeyInput.type = 'text';
        clearAiKeyError();
        clearAiLocalPortError();
        clearAiCustomUrlError();
        illustrationsKeyInput.value = '';
        illustrationsKeyInput.type = 'text';
        clearIllustrationsKeyError();
        if (aiCustomModelEntryOpen) {
          aiCustomModelEntryOpen = false;
          populateAiModelControl(aiState.provider, aiState.model, aiState.modelListState);
        } else {
          aiModelCustomField.hidden = true;
        }
        if (illustrationCustomModelEntryOpen) {
          illustrationCustomModelEntryOpen = false;
          populateIllustrationModels(
            illustrationModelField.select,
            illustrationState.provider,
            illustrationState.model,
            illustrationState.modelListState,
          );
        } else {
          illustrationsModelCustomField.hidden = true;
        }
      } else {
        aiKeyInput.type = activeTab === 'ai' ? 'password' : 'text';
        illustrationsKeyInput.type = activeTab === 'ai' ? 'password' : 'text';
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
      const provider = normalizeTextAiProvider(state.provider ?? aiState.provider);
      const model = normalizeTextAiModel(provider, state.model ?? aiState.model);
      const localHost = normalizeLocalAiHost(state.localHost ?? aiState.localHost);
      const localPort = normalizeLocalAiPort(state.localPort ?? aiState.localPort);
      const customBaseUrl =
        state.customBaseUrl !== undefined ? state.customBaseUrl : aiState.customBaseUrl;
      const customOriginAcknowledged =
        state.customOriginAcknowledged !== undefined
          ? state.customOriginAcknowledged
          : aiState.customOriginAcknowledged;
      const customValidated =
        provider === 'custom' ? validateAndNormalizeCustomBaseUrl(customBaseUrl) : null;
      const canEnable =
        provider === 'custom'
          ? customValidated !== null && customValidated.ok && customOriginAcknowledged
          : state.hasKey || !providerRequiresApiKey(provider);
      const providerChanged = provider !== aiState.provider;
      const customUrlChanged = customBaseUrl !== aiState.customBaseUrl;
      aiState = {
        enabled: canEnable && state.enabled,
        hasKey: state.hasKey,
        maskedKey: state.hasKey ? state.maskedKey : '',
        provider,
        model,
        localHost,
        localPort,
        customBaseUrl,
        customOriginAcknowledged,
        testState:
          state.testState ??
          (canEnable && !providerChanged && !customUrlChanged
            ? aiState.testState
            : { status: 'idle', message: '' }),
        modelListState:
          state.modelListState ??
          (!providerChanged && !customUrlChanged ? aiState.modelListState : { status: 'idle' }),
        requestCount:
          typeof state.requestCount === 'number' && Number.isFinite(state.requestCount) && state.requestCount >= 0
            ? Math.floor(state.requestCount)
            : aiState.requestCount,
      };
      if (providerChanged) {
        aiCustomModelEntryOpen = false;
        clearAiKeyError();
        clearAiLocalPortError();
        clearAiCustomUrlError();
        aiCustomOriginPreview.textContent = '';
        aiCustomOriginPreview.hidden = true;
        aiCustomUrlInput.value = customBaseUrl;
      } else if (customUrlChanged) {
        aiCustomModelEntryOpen = false;
        aiCustomUrlInput.value = customBaseUrl;
      }
      syncAiStates();
    },
    setIllustrationSettings(state: IllustrationSettingsViewState): void {
      const provider = normalizeImageProvider(state.provider ?? illustrationState.provider);
      const model = normalizeSelectableImageModel(provider, state.model ?? illustrationState.model);
      const providerChanged = provider !== illustrationState.provider;
      illustrationState = {
        enabled: state.hasKey && state.enabled,
        hasKey: state.hasKey,
        maskedKey: state.hasKey ? state.maskedKey : '',
        provider,
        model,
        testState:
          state.testState ??
          (state.hasKey && !providerChanged ? illustrationState.testState : { status: 'idle', message: '' }),
        modelListState:
          state.modelListState ??
          (!providerChanged ? illustrationState.modelListState : { status: 'idle' }),
      };
      if (providerChanged) {
        illustrationCustomModelEntryOpen = false;
      }
      syncIllustrationStates();
    },
    setTypographyDisabled(disabled: boolean): void {
      typographyDisabled = disabled;
      syncControlStates();
    },
    setDisabled(disabled: boolean): void {
      typographyDisabled = disabled;
      syncControlStates();
    },
    setPoliteAnnouncementsSuppressed(suppressed: boolean): void {
      const liveValue = suppressed ? 'off' : 'polite';
      aiModelListStatus.setAttribute('aria-live', liveValue);
      aiTestStatus.setAttribute('aria-live', liveValue);
      illustrationsModelListStatus.setAttribute('aria-live', liveValue);
      illustrationsTestStatus.setAttribute('aria-live', liveValue);
    },
    focusHeading(): void {
      heading.focus();
    },
    containsTarget(target: EventTarget | null): boolean {
      return typeof Node !== 'undefined' && target instanceof Node && root.contains(target);
    },
  };
}
