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

export interface TypographyPanelCallbacks {
  readonly onChange: (update: Partial<ReadingTypography>) => void;
  readonly onThemeChange?: (theme: ReadingTheme) => void;
  readonly onReset: () => void;
}

export interface TypographyPanel {
  readonly root: HTMLElement;
  setHidden(hidden: boolean): void;
  setValues(typography: ReadingTypography): void;
  setThemeValue(theme: ReadingTheme): void;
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

  const root = document.createElement('aside');
  root.id = 'typography-panel';
  root.className = 'typography-panel';
  root.setAttribute('aria-label', 'Reading settings');
  root.hidden = true;

  const heading = document.createElement('h2');
  heading.className = 'typography-heading';
  heading.textContent = 'Reading settings';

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
    disabledHint,
    themeField.group,
    fontField.group,
    fontSizeField,
    lineHeightField.group,
    marginsField.group,
    footer,
  );
  root.append(heading, controls);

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

  syncControlStates();

  return {
    root,
    setHidden(hidden: boolean): void {
      root.hidden = hidden;
    },
    setValues(typography: ReadingTypography): void {
      current = { ...typography };
      syncControlStates();
    },
    setThemeValue(theme: ReadingTheme): void {
      currentTheme = theme;
      syncControlStates();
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
