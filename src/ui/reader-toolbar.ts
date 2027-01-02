import {
  DEFAULT_FIXED_LAYOUT_ZOOM,
  FIXED_LAYOUT_ZOOM_MAX,
  FIXED_LAYOUT_ZOOM_MIN,
  FIXED_LAYOUT_ZOOM_STEP,
  type FixedLayoutZoom,
  type ReadingLayout,
} from '../renderer/contract';
import type { ReadAloudState } from '../speech/read-aloud';
import { createToolbarIcon, type ToolbarIconName } from './icons';
import { MOBILE_CHROME_MEDIA_QUERY } from './mobile-chrome-controller';

export interface ReaderToolbarCallbacks {
  readonly onBackToLibrary: () => void;
  readonly onHistoryBack?: () => void;
  readonly onToggleToc: () => void;
  readonly onToggleSettings?: () => void;
  readonly onToggleSearch?: () => void;
  readonly onToggleBookmark?: () => void;
  readonly onToggleNotes?: () => void;
  readonly onToggleBookmarks?: () => void;
  readonly onToggleHighlights?: () => void;
  readonly onToggleWhosWho?: () => void;
  readonly onIllustrateScene?: () => void;
  readonly onIllustrateSceneDisabled?: (message: string) => void;
  readonly onToggleReadAloud?: () => void;
  readonly onToggleReadAloudControls?: () => void;
  readonly onLayoutChange: (layout: ReadingLayout) => void;
  readonly onZoomChange?: (zoom: FixedLayoutZoom) => void;
  readonly onNavigatePrevious: () => void;
  readonly onNavigateNext: () => void;
  readonly onNavigationFocusFallback?: () => void;
  readonly onMobileModeChange?: (mobile: boolean) => void;
}

export interface ToolbarNavigationState {
  readonly currentSection: number;
  readonly totalSections: number;
  readonly paginated: boolean;
  readonly atFirstSection: boolean;
  readonly atLastSection: boolean;
  readonly atStart?: boolean;
  readonly atEnd?: boolean;
}

export interface ReaderToolbar {
  readonly root: HTMLElement;
  readonly floatingBar: HTMLElement;
  readonly footer: HTMLElement;
  readonly moreMenuButton: HTMLButtonElement;
  readonly moreMenu: HTMLElement;
  isMobileMode(): boolean;
  containsTarget(target: EventTarget | null): boolean;
  attachTitleElement?(el: HTMLElement): void;
  isMoreMenuOpen(): boolean;
  closeMoreMenu(options?: { readonly restoreFocus?: boolean }): void;
  setLayoutValue(layout: ReadingLayout): void;
  setLayoutDisabled(disabled: boolean): void;
  setZoomVisible(visible: boolean): void;
  setZoomValue(zoom: FixedLayoutZoom): void;
  setTocExpanded(expanded: boolean): void;
  focusTocToggle(): void;
  setSettingsExpanded(expanded: boolean): void;
  setSettingsDisabled(disabled: boolean): void;
  focusSettingsToggle(): void;
  setSearchExpanded(expanded: boolean): void;
  focusSearchToggle(): void;
  setBookmarked(bookmarked: boolean): void;
  focusBookmarkToggle(): void;
  setNotesExpanded(expanded: boolean): void;
  focusNotesToggle(): void;
  setBookmarksExpanded(expanded: boolean): void;
  focusBookmarksToggle(): void;
  setHighlightsExpanded(expanded: boolean): void;
  focusHighlightsToggle(): void;
  setWhosWhoExpanded(expanded: boolean): void;
  focusWhosWhoToggle(): void;
  setIllustrateSceneEnabled?(enabled: boolean): void;
  setIllustrateSceneBusy?(busy: boolean): void;
  focusIllustrateSceneButton?(): void;
  setReadAloudState(state: ReadAloudState): void;
  focusReadAloudToggle(): void;
  setReadAloudControlsExpanded?(expanded: boolean): void;
  focusReadAloudControlsToggle?(): void;
  setHistoryBackVisible?(visible: boolean): void;
  updateNavigationState(state: ToolbarNavigationState): void;
}

const NARROW_TOOLBAR_MEDIA_QUERY = '(max-width: 60rem)';
const ILLUSTRATE_DEFAULT_LABEL = 'Illustrate this scene';
const ILLUSTRATE_BUSY_LABEL = 'Illustrating…';
const ILLUSTRATE_DISABLED_HINT = 'Add an image API key in Reading settings, AI tab.';

function createIconLabelButton(options: {
  readonly id: string;
  readonly icon: ToolbarIconName;
  readonly label: string;
  readonly title?: string;
  readonly className?: string;
  readonly iconAfter?: boolean;
}): { readonly button: HTMLButtonElement; readonly labelEl: HTMLSpanElement } {
  const button = document.createElement('button');
  button.id = options.id;
  button.type = 'button';
  button.className = options.className ?? 'button reader-toolbar-button';
  button.setAttribute('title', options.title ?? options.label);

  const iconEl = createToolbarIcon(options.icon);
  const labelEl = document.createElement('span');
  labelEl.className = 'toolbar-label';
  labelEl.textContent = options.label;

  if (options.iconAfter) {
    button.append(labelEl, iconEl);
  } else {
    button.append(iconEl, labelEl);
  }

  return { button, labelEl };
}

function createMenuItemButton(options: {
  readonly id: string;
  readonly role: 'menuitem' | 'menuitemradio' | 'menuitemcheckbox';
  readonly label: string;
  readonly icon?: ToolbarIconName;
}): { readonly button: HTMLButtonElement; readonly labelEl: HTMLSpanElement } {
  const button = document.createElement('button');
  button.id = options.id;
  button.type = 'button';
  button.className = 'reader-menu-item';
  button.setAttribute('role', options.role);
  button.tabIndex = -1;

  if (options.icon) {
    const iconEl = createToolbarIcon(options.icon, 'reader-menu-icon');
    button.append(iconEl);
  }

  const labelEl = document.createElement('span');
  labelEl.className = 'reader-menu-item-label';
  labelEl.textContent = options.label;
  button.append(labelEl);

  return { button, labelEl };
}

function isElementEffectivelyHidden(el: HTMLElement): boolean {
  if (el.hidden) {
    return true;
  }
  if (typeof el.closest === 'function') {
    const hiddenAncestor = el.closest('[hidden]');
    if (hiddenAncestor && hiddenAncestor !== el && hiddenAncestor.id !== 'reader-more-menu') {
      return true;
    }
  }
  return false;
}

/**
 * Renders the compact reader controls toolbar (`<nav class="reader-toolbar">`)
 * and slim navigation footer (`<nav class="reader-footer">`).
 */
export function createReaderToolbar(
  initialLayout: ReadingLayout,
  callbacks: ReaderToolbarCallbacks,
): ReaderToolbar {
  let currentLayout: ReadingLayout = initialLayout;
  let layoutDisabled = false;
  let illustrateEnabled = false;
  let illustrateBusy = false;
  let readAloudActive = false;
  let moreMenuOpen = false;
  let narrowMode = false;
  let mobileMode = false;

  const root = document.createElement('nav');
  root.className = 'reader-toolbar';
  root.setAttribute('aria-label', 'Reader controls');

  // Left group: Back to library + optional Go back + Book title slot
  const leftGroup = document.createElement('div');
  leftGroup.className = 'reader-toolbar-left';

  const { button: backToLibraryButton } = createIconLabelButton({
    id: 'back-to-library',
    icon: 'arrow-left',
    label: 'Back to library',
    className: 'button reader-toolbar-button reader-back-button',
  });

  const { button: historyBackButton } = createIconLabelButton({
    id: 'history-back',
    icon: 'history-back',
    label: 'Go back',
    title: 'Go back to previous reading location',
    className: 'button reader-toolbar-button reader-history-back-button',
  });
  historyBackButton.setAttribute('aria-label', 'Go back to previous reading location');

  const titleSlot = document.createElement('div');
  titleSlot.className = 'reader-toolbar-title-slot';

  leftGroup.append(backToLibraryButton, titleSlot);

  // Primary actions group
  const actionsGroup = document.createElement('div');
  actionsGroup.className = 'reader-toolbar-actions';

  const { button: tocToggleButton } = createIconLabelButton({
    id: 'toc-toggle',
    icon: 'toc',
    label: 'Table of contents',
  });
  tocToggleButton.setAttribute('aria-expanded', 'false');
  tocToggleButton.setAttribute('aria-controls', 'toc-panel');

  const { button: searchToggleButton } = createIconLabelButton({
    id: 'search-toggle',
    icon: 'search',
    label: 'Search',
  });
  searchToggleButton.setAttribute('aria-expanded', 'false');
  searchToggleButton.setAttribute('aria-controls', 'search-panel');

  const { button: readAloudButton, labelEl: readAloudLabel } = createIconLabelButton({
    id: 'read-aloud-toggle',
    icon: 'read-aloud',
    label: 'Read aloud',
  });
  readAloudButton.setAttribute('aria-pressed', 'false');

  const { button: readAloudControlsToggle } = createIconLabelButton({
    id: 'read-aloud-settings-toggle',
    icon: 'audio-controls',
    label: 'Audio',
    title: 'Audio controls',
  });
  readAloudControlsToggle.setAttribute('aria-expanded', 'false');
  readAloudControlsToggle.setAttribute('aria-controls', 'read-aloud-controls');
  readAloudControlsToggle.setAttribute('aria-label', 'Audio controls');

  const { button: whosWhoToggleButton } = createIconLabelButton({
    id: 'whos-who-toggle',
    icon: 'whos-who',
    label: "Who's who",
  });
  whosWhoToggleButton.setAttribute('aria-expanded', 'false');
  whosWhoToggleButton.setAttribute('aria-controls', 'whos-who-panel');

  const { button: bookmarkToggleButton } = createIconLabelButton({
    id: 'bookmark-toggle',
    icon: 'bookmark',
    label: 'Bookmark',
    className: 'button reader-toolbar-button bookmark-toggle-button',
  });
  bookmarkToggleButton.setAttribute('aria-pressed', 'false');

  const { button: notesToggleButton } = createIconLabelButton({
    id: 'notes-toggle',
    icon: 'notes',
    label: 'Notes',
  });
  notesToggleButton.setAttribute('aria-expanded', 'false');
  notesToggleButton.setAttribute('aria-controls', 'notes-panel');

  // More menu (WAI-ARIA Menu Button pattern)
  const moreContainer = document.createElement('div');
  moreContainer.className = 'reader-more-container';

  const { button: moreMenuButton } = createIconLabelButton({
    id: 'more-menu-button',
    icon: 'more',
    label: 'More',
    className: 'button reader-toolbar-button reader-more-button',
  });
  moreMenuButton.setAttribute('aria-haspopup', 'menu');
  moreMenuButton.setAttribute('aria-expanded', 'false');
  moreMenuButton.setAttribute('aria-controls', 'reader-more-menu');

  const moreMenu = document.createElement('div');
  moreMenu.id = 'reader-more-menu';
  moreMenu.className = 'reader-more-menu';
  moreMenu.setAttribute('role', 'menu');
  moreMenu.setAttribute('aria-labelledby', moreMenuButton.id);
  moreMenu.hidden = true;

  // Narrow-viewport overflow items inside More menu (hidden on desktop)
  const { button: menuSearchItem } = createMenuItemButton({
    id: 'menu-search-toggle',
    role: 'menuitem',
    label: 'Search',
    icon: 'search',
  });
  menuSearchItem.hidden = true;

  const { button: menuReadAloudItem, labelEl: menuReadAloudLabel } = createMenuItemButton({
    id: 'menu-read-aloud-toggle',
    role: 'menuitem',
    label: 'Read aloud',
    icon: 'read-aloud',
  });
  menuReadAloudItem.hidden = true;

  const { button: menuAudioControlsItem } = createMenuItemButton({
    id: 'menu-read-aloud-settings-toggle',
    role: 'menuitem',
    label: 'Audio controls',
    icon: 'audio-controls',
  });
  menuAudioControlsItem.hidden = true;

  const { button: menuWhosWhoItem } = createMenuItemButton({
    id: 'menu-whos-who-toggle',
    role: 'menuitem',
    label: "Who's who",
    icon: 'whos-who',
  });
  menuWhosWhoItem.hidden = true;

  const { button: menuNotesItem } = createMenuItemButton({
    id: 'menu-notes-toggle',
    role: 'menuitem',
    label: 'Notes',
    icon: 'notes',
  });
  menuNotesItem.hidden = true;

  const overflowSeparator = document.createElement('div');
  overflowSeparator.className = 'reader-menu-separator';
  overflowSeparator.setAttribute('role', 'separator');
  overflowSeparator.hidden = true;

  // Always-in-More items: Reading settings, Layout (menuitemradio group), Illustrate this scene
  const { button: settingsToggleButton } = createMenuItemButton({
    id: 'typography-toggle',
    role: 'menuitem',
    label: 'Reading settings',
    icon: 'settings',
  });

  const layoutSeparator = document.createElement('div');
  layoutSeparator.className = 'reader-menu-separator';
  layoutSeparator.setAttribute('role', 'separator');

  const layoutGroup = document.createElement('div');
  layoutGroup.className = 'reader-menu-group';
  layoutGroup.setAttribute('role', 'group');
  layoutGroup.setAttribute('aria-label', 'Layout');

  const layoutGroupLabel = document.createElement('span');
  layoutGroupLabel.className = 'reader-menu-group-label';
  layoutGroupLabel.setAttribute('aria-hidden', 'true');
  layoutGroupLabel.textContent = 'Layout';

  const { button: layoutScrolledItem } = createMenuItemButton({
    id: 'layout-scrolled',
    role: 'menuitemradio',
    label: 'Scrolled',
    icon: 'check',
  });
  layoutScrolledItem.setAttribute('aria-checked', initialLayout === 'scrolled' ? 'true' : 'false');

  const { button: layoutPaginatedItem } = createMenuItemButton({
    id: 'layout-paginated',
    role: 'menuitemradio',
    label: 'Paginated',
    icon: 'check',
  });
  layoutPaginatedItem.setAttribute('aria-checked', initialLayout === 'paginated' ? 'true' : 'false');

  const modeHint = document.createElement('span');
  modeHint.id = 'reading-mode-hint';
  modeHint.className = 'reader-menu-hint';
  modeHint.setAttribute('aria-hidden', 'true');
  modeHint.textContent = 'Fixed layout';
  modeHint.hidden = true;

  layoutGroup.append(layoutGroupLabel, layoutScrolledItem, layoutPaginatedItem, modeHint);

  const illustrateSeparator = document.createElement('div');
  illustrateSeparator.className = 'reader-menu-separator';
  illustrateSeparator.setAttribute('role', 'separator');

  const illustrateGroup = document.createElement('div');
  illustrateGroup.className = 'reader-menu-group';
  illustrateGroup.setAttribute('role', 'group');
  illustrateGroup.setAttribute('aria-label', 'Scene illustration');

  const { button: illustrateSceneButton, labelEl: illustrateSceneLabel } = createMenuItemButton({
    id: 'illustrate-scene-button',
    role: 'menuitem',
    label: ILLUSTRATE_DEFAULT_LABEL,
    icon: 'illustrate',
  });

  const illustrateSceneHint = document.createElement('span');
  illustrateSceneHint.id = 'illustrate-scene-hint';
  illustrateSceneHint.className = 'visually-hidden';
  illustrateSceneHint.hidden = true;
  illustrateSceneHint.textContent = ILLUSTRATE_DISABLED_HINT;

  const illustrateInlineHint = document.createElement('span');
  illustrateInlineHint.id = 'illustrate-scene-disabled-hint';
  illustrateInlineHint.className = 'reader-menu-hint';
  illustrateInlineHint.setAttribute('aria-hidden', 'true');
  illustrateInlineHint.textContent = ILLUSTRATE_DISABLED_HINT;

  illustrateGroup.append(illustrateSceneButton, illustrateInlineHint);

  const syncIllustrateSceneButton = (): void => {
    if (illustrateBusy) {
      illustrateSceneButton.setAttribute('aria-busy', 'true');
      illustrateSceneButton.setAttribute('aria-disabled', 'true');
      illustrateSceneButton.removeAttribute('title');
      illustrateSceneButton.removeAttribute('aria-describedby');
      illustrateSceneHint.hidden = true;
      illustrateInlineHint.hidden = true;
      illustrateSceneLabel.textContent = ILLUSTRATE_BUSY_LABEL;
      return;
    }

    illustrateSceneButton.removeAttribute('aria-busy');
    illustrateSceneLabel.textContent = ILLUSTRATE_DEFAULT_LABEL;

    if (illustrateEnabled) {
      illustrateSceneButton.removeAttribute('aria-disabled');
      illustrateSceneButton.removeAttribute('title');
      illustrateSceneButton.removeAttribute('aria-describedby');
      illustrateSceneHint.hidden = true;
      illustrateInlineHint.hidden = true;
    } else {
      illustrateSceneButton.setAttribute('aria-disabled', 'true');
      illustrateSceneButton.setAttribute('title', ILLUSTRATE_DISABLED_HINT);
      illustrateSceneButton.setAttribute('aria-describedby', illustrateSceneHint.id);
      illustrateSceneHint.hidden = true;
      illustrateInlineHint.hidden = false;
    }
  };
  syncIllustrateSceneButton();

  moreMenu.append(
    menuSearchItem,
    menuReadAloudItem,
    menuAudioControlsItem,
    menuWhosWhoItem,
    menuNotesItem,
    overflowSeparator,
    settingsToggleButton,
    layoutSeparator,
    layoutGroup,
    illustrateSeparator,
    illustrateGroup,
  );
  moreContainer.append(moreMenuButton, moreMenu);

  actionsGroup.append(
    tocToggleButton,
    searchToggleButton,
    readAloudButton,
    whosWhoToggleButton,
    bookmarkToggleButton,
    notesToggleButton,
    moreContainer,
  );

  root.append(leftGroup, actionsGroup, illustrateSceneHint);

  // Floating bottom action bar for narrow phones (< 700px) and short landscape (<= 480px)
  const floatingBar = document.createElement('div');
  floatingBar.id = 'reader-floating-bar';
  floatingBar.className = 'reader-floating-bar';
  floatingBar.setAttribute('role', 'toolbar');
  floatingBar.setAttribute('aria-label', 'Reader actions');
  floatingBar.hidden = true;

  const floatingBarButtons: readonly HTMLButtonElement[] = [
    tocToggleButton,
    searchToggleButton,
    whosWhoToggleButton,
    readAloudButton,
    moreMenuButton,
  ];
  let activeFloatingButton: HTMLButtonElement = tocToggleButton;

  const syncFloatingBarRovingTabIndex = (preferred?: HTMLButtonElement): void => {
    if (!mobileMode) {
      for (const btn of floatingBarButtons) {
        btn.tabIndex = 0;
      }
      return;
    }
    if (preferred && floatingBarButtons.includes(preferred) && !preferred.hidden && !preferred.disabled) {
      activeFloatingButton = preferred;
    }
    if (activeFloatingButton.hidden || activeFloatingButton.disabled) {
      activeFloatingButton =
        floatingBarButtons.find((btn) => !btn.hidden && !btn.disabled) ?? tocToggleButton;
    }
    for (const btn of floatingBarButtons) {
      btn.tabIndex = btn === activeFloatingButton ? 0 : -1;
    }
  };

  floatingBar.addEventListener('focusin', (event) => {
    if (!mobileMode) {
      return;
    }
    const target = event.target as HTMLButtonElement | null;
    if (target && floatingBarButtons.includes(target)) {
      syncFloatingBarRovingTabIndex(target);
    }
  });

  floatingBar.addEventListener('keydown', (event) => {
    if (!mobileMode) {
      return;
    }
    const target = event.target;
    if (
      typeof Node !== 'undefined' &&
      target instanceof Node &&
      typeof moreMenu.contains === 'function' &&
      moreMenu.contains(target)
    ) {
      return;
    }
    const visibleButtons = floatingBarButtons.filter((btn) => !btn.hidden && !btn.disabled);
    if (visibleButtons.length === 0) {
      return;
    }
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const currentIndex = visibleButtons.findIndex((btn) => btn === activeEl);
    if (currentIndex < 0) {
      return;
    }

    let nextButton: HTMLButtonElement | undefined;
    if (event.key === 'ArrowRight') {
      nextButton = visibleButtons[(currentIndex + 1) % visibleButtons.length];
    } else if (event.key === 'ArrowLeft') {
      nextButton = visibleButtons[(currentIndex - 1 + visibleButtons.length) % visibleButtons.length];
    } else if (event.key === 'Home') {
      nextButton = visibleButtons[0];
    } else if (event.key === 'End') {
      nextButton = visibleButtons[visibleButtons.length - 1];
    } else {
      return;
    }

    if (nextButton) {
      event.preventDefault();
      event.stopPropagation();
      syncFloatingBarRovingTabIndex(nextButton);
      nextButton.focus();
    }
  });

  // Slim footer bar for section/page navigation and optional fixed-layout zoom
  const footer = document.createElement('nav');
  footer.className = 'reader-footer';
  footer.setAttribute('aria-label', 'Reading navigation');

  let zoomVisible = false;
  let currentZoom: FixedLayoutZoom = DEFAULT_FIXED_LAYOUT_ZOOM;

  const zoomGroup = document.createElement('div');
  zoomGroup.id = 'fxl-zoom-group';
  zoomGroup.className = 'reader-zoom-group';
  zoomGroup.setAttribute('role', 'group');
  zoomGroup.setAttribute('aria-label', 'Page zoom');
  zoomGroup.hidden = true;

  const zoomOutButton = document.createElement('button');
  zoomOutButton.id = 'fxl-zoom-out';
  zoomOutButton.type = 'button';
  zoomOutButton.className = 'button reader-zoom-button';
  zoomOutButton.textContent = 'Zoom out';

  const zoomResetButton = document.createElement('button');
  zoomResetButton.id = 'fxl-zoom-reset';
  zoomResetButton.type = 'button';
  zoomResetButton.className = 'button reader-zoom-button';
  zoomResetButton.setAttribute('aria-pressed', 'true');
  zoomResetButton.textContent = 'Fit page';

  const zoomFitWidthButton = document.createElement('button');
  zoomFitWidthButton.id = 'fxl-zoom-fit-width';
  zoomFitWidthButton.type = 'button';
  zoomFitWidthButton.className = 'button reader-zoom-button';
  zoomFitWidthButton.setAttribute('aria-pressed', 'false');
  zoomFitWidthButton.textContent = 'Fit width';

  const zoomInButton = document.createElement('button');
  zoomInButton.id = 'fxl-zoom-in';
  zoomInButton.type = 'button';
  zoomInButton.className = 'button reader-zoom-button';
  zoomInButton.textContent = 'Zoom in';

  const zoomValue = document.createElement('span');
  zoomValue.id = 'fxl-zoom-value';
  zoomValue.className = 'reader-zoom-value';
  zoomValue.textContent = 'Fit page';

  zoomGroup.append(zoomOutButton, zoomResetButton, zoomFitWidthButton, zoomInButton, zoomValue);

  const navGroup = document.createElement('div');
  navGroup.className = 'reader-nav-group';

  const { button: prevSectionButton, labelEl: prevSectionLabel } = createIconLabelButton({
    id: 'prev-section',
    icon: 'arrow-left',
    label: 'Previous section',
    className: 'button reader-footer-button',
  });

  const sectionIndicator = document.createElement('span');
  sectionIndicator.id = 'section-indicator';
  sectionIndicator.className = 'section-indicator';
  sectionIndicator.textContent = 'Section 1 of 1';

  const { button: nextSectionButton, labelEl: nextSectionLabel } = createIconLabelButton({
    id: 'next-section',
    icon: 'arrow-right',
    label: 'Next section',
    className: 'button reader-footer-button',
    iconAfter: true,
  });

  navGroup.append(prevSectionButton, sectionIndicator, nextSectionButton);
  footer.append(navGroup);

  const allMenuItems: readonly HTMLButtonElement[] = [
    menuSearchItem,
    menuReadAloudItem,
    menuAudioControlsItem,
    menuWhosWhoItem,
    menuNotesItem,
    settingsToggleButton,
    layoutScrolledItem,
    layoutPaginatedItem,
    illustrateSceneButton,
  ];

  const getVisibleMenuItems = (): HTMLButtonElement[] =>
    allMenuItems.filter((item) => !isElementEffectivelyHidden(item));

  const isInsideContainer = (container: HTMLElement, el: HTMLElement | null): boolean =>
    Boolean(el && (el === container || (typeof container.contains === 'function' && container.contains(el))));

  const isManagedControlVisible = (el: HTMLElement): boolean => {
    if (el.hidden || (el as HTMLButtonElement).disabled) {
      return false;
    }
    const inActions = isInsideContainer(actionsGroup, el);
    const inFloating = !floatingBar.hidden && isInsideContainer(floatingBar, el);
    if (!inActions && !inFloating) {
      return false;
    }
    if (isInsideContainer(moreMenu, el) && moreMenu.hidden) {
      return false;
    }
    return true;
  };

  const syncNarrowCollapse = (): void => {
    const activeEl =
      typeof document !== 'undefined' && document.activeElement instanceof Object
        ? (document.activeElement as HTMLElement)
        : null;
    const wasFocusedInManagedControls = Boolean(
      activeEl && (isInsideContainer(actionsGroup, activeEl) || isInsideContainer(floatingBar, activeEl)),
    );

    const restoreFocusAfterSync = (): void => {
      if (!wasFocusedInManagedControls || !activeEl) {
        return;
      }
      if (isManagedControlVisible(activeEl)) {
        if (mobileMode && floatingBarButtons.includes(activeEl as HTMLButtonElement)) {
          syncFloatingBarRovingTabIndex(activeEl as HTMLButtonElement);
        }
        if (typeof document === 'undefined' || document.activeElement !== activeEl) {
          activeEl.focus({ preventScroll: true });
        }
        return;
      }
      if (mobileMode) {
        syncFloatingBarRovingTabIndex(moreMenuButton);
      }
      moreMenuButton.focus({ preventScroll: true });
    };

    floatingBar.hidden = !mobileMode;

    if (mobileMode) {
      // Reparent main actions into the floating bottom bar in calm mobile order.
      if (
        tocToggleButton.parentNode !== floatingBar ||
        searchToggleButton.parentNode !== floatingBar ||
        whosWhoToggleButton.parentNode !== floatingBar ||
        readAloudButton.parentNode !== floatingBar ||
        moreContainer.parentNode !== floatingBar
      ) {
        floatingBar.append(
          tocToggleButton,
          searchToggleButton,
          whosWhoToggleButton,
          readAloudButton,
          moreContainer,
        );
      }

      tocToggleButton.hidden = false;
      searchToggleButton.hidden = false;
      whosWhoToggleButton.hidden = false;
      readAloudButton.hidden = false;
      notesToggleButton.hidden = true;

      if (
        readAloudControlsToggle.parentNode === actionsGroup &&
        typeof readAloudControlsToggle.remove === 'function'
      ) {
        readAloudControlsToggle.remove();
      }

      // Main actions live in the floating bar; only Notes and active Audio controls overflow into More.
      menuSearchItem.hidden = true;
      menuReadAloudItem.hidden = true;
      menuWhosWhoItem.hidden = true;
      menuNotesItem.hidden = false;
      menuAudioControlsItem.hidden = !readAloudActive;
      overflowSeparator.hidden = false;
      syncFloatingBarRovingTabIndex();
      restoreFocusAfterSync();
      return;
    }

    // Restore controls to the desktop/tablet top bar in canonical order.
    if (tocToggleButton.parentNode !== actionsGroup || moreContainer.parentNode !== actionsGroup) {
      if (readAloudActive && !narrowMode) {
        actionsGroup.append(
          tocToggleButton,
          searchToggleButton,
          readAloudButton,
          readAloudControlsToggle,
          whosWhoToggleButton,
          bookmarkToggleButton,
          notesToggleButton,
          moreContainer,
        );
      } else {
        actionsGroup.append(
          tocToggleButton,
          searchToggleButton,
          readAloudButton,
          whosWhoToggleButton,
          bookmarkToggleButton,
          notesToggleButton,
          moreContainer,
        );
      }
    }

    tocToggleButton.hidden = false;
    searchToggleButton.hidden = narrowMode;
    readAloudButton.hidden = narrowMode;
    whosWhoToggleButton.hidden = narrowMode;
    notesToggleButton.hidden = narrowMode;

    if (readAloudActive) {
      if (narrowMode) {
        if (readAloudControlsToggle.parentNode === actionsGroup && typeof readAloudControlsToggle.remove === 'function') {
          readAloudControlsToggle.remove();
        }
      } else if (readAloudControlsToggle.parentNode !== actionsGroup) {
        if (typeof actionsGroup.insertBefore === 'function' && whosWhoToggleButton.parentNode === actionsGroup) {
          actionsGroup.insertBefore(readAloudControlsToggle, whosWhoToggleButton);
        } else {
          actionsGroup.append(readAloudControlsToggle);
        }
      }
    }

    menuSearchItem.hidden = !narrowMode;
    menuReadAloudItem.hidden = !narrowMode;
    menuAudioControlsItem.hidden = !(narrowMode && readAloudActive);
    menuWhosWhoItem.hidden = !narrowMode;
    menuNotesItem.hidden = !narrowMode;
    overflowSeparator.hidden = !narrowMode;
    syncFloatingBarRovingTabIndex();
    restoreFocusAfterSync();
  };

  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const mql = window.matchMedia(NARROW_TOOLBAR_MEDIA_QUERY);
    narrowMode = mql.matches;
    const handleMediaChange = (event: MediaQueryListEvent): void => {
      narrowMode = event.matches;
      syncNarrowCollapse();
    };
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handleMediaChange);
    }

    const mobileMql = window.matchMedia(MOBILE_CHROME_MEDIA_QUERY);
    mobileMode = mobileMql.matches;
    const handleMobileMediaChange = (event: MediaQueryListEvent): void => {
      mobileMode = event.matches;
      syncNarrowCollapse();
      callbacks.onMobileModeChange?.(mobileMode);
    };
    if (typeof mobileMql.addEventListener === 'function') {
      mobileMql.addEventListener('change', handleMobileMediaChange);
    }
  }
  syncNarrowCollapse();

  const focusMenuItem = (target: HTMLButtonElement | undefined): void => {
    if (!target) {
      return;
    }
    for (const item of allMenuItems) {
      item.tabIndex = item === target ? 0 : -1;
    }
    target.focus();
  };

  const openMoreMenu = (focusTarget: 'first' | 'last' | 'none' = 'first'): void => {
    moreMenuOpen = true;
    moreMenu.hidden = false;
    moreMenuButton.setAttribute('aria-expanded', 'true');
    const items = getVisibleMenuItems();
    if (items.length === 0) {
      return;
    }
    const target = focusTarget === 'last' ? items[items.length - 1] : items[0];
    if (focusTarget === 'none') {
      for (const item of allMenuItems) {
        item.tabIndex = item === target ? 0 : -1;
      }
      return;
    }
    focusMenuItem(target);
  };

  const closeMoreMenu = (options?: { readonly restoreFocus?: boolean }): void => {
    if (!moreMenuOpen) {
      return;
    }
    moreMenuOpen = false;
    moreMenu.hidden = true;
    moreMenuButton.setAttribute('aria-expanded', 'false');
    for (const item of allMenuItems) {
      item.tabIndex = -1;
    }
    if (options?.restoreFocus) {
      if (mobileMode) {
        syncFloatingBarRovingTabIndex(moreMenuButton);
      }
      moreMenuButton.focus();
    }
  };

  const syncLayoutRadioStates = (): void => {
    layoutScrolledItem.setAttribute('aria-checked', currentLayout === 'scrolled' ? 'true' : 'false');
    layoutPaginatedItem.setAttribute('aria-checked', currentLayout === 'paginated' ? 'true' : 'false');
  };

  const selectLayout = (nextLayout: ReadingLayout): void => {
    if (layoutDisabled) {
      return;
    }
    currentLayout = nextLayout;
    syncLayoutRadioStates();
    closeMoreMenu({ restoreFocus: true });
    callbacks.onLayoutChange(nextLayout);
  };

  const stepZoom = (delta: number): number => {
    const base = typeof currentZoom === 'number' ? currentZoom : 1;
    const stepped = Math.round((base + delta) * 100) / 100;
    return Math.min(FIXED_LAYOUT_ZOOM_MAX, Math.max(FIXED_LAYOUT_ZOOM_MIN, stepped));
  };

  const syncZoomControls = (): void => {
    zoomGroup.hidden = !zoomVisible;
    if (zoomVisible) {
      if (zoomGroup.parentNode !== footer) {
        if (typeof footer.insertBefore === 'function' && navGroup.parentNode === footer) {
          footer.insertBefore(zoomGroup, navGroup);
        } else {
          footer.append(zoomGroup);
        }
      }
    } else if (zoomGroup.parentNode === footer && typeof zoomGroup.remove === 'function') {
      zoomGroup.remove();
    }
    zoomResetButton.disabled = !zoomVisible;
    zoomFitWidthButton.disabled = !zoomVisible;
    zoomResetButton.setAttribute('aria-pressed', currentZoom === 'fit-page' ? 'true' : 'false');
    zoomFitWidthButton.setAttribute('aria-pressed', currentZoom === 'fit-width' ? 'true' : 'false');
    zoomValue.textContent =
      currentZoom === 'fit-page'
        ? 'Fit page'
        : currentZoom === 'fit-width'
          ? 'Fit width'
          : `${Math.round(currentZoom * 100)}%`;

    const nextOutDisabled = !zoomVisible || (typeof currentZoom === 'number' && currentZoom <= FIXED_LAYOUT_ZOOM_MIN);
    const nextInDisabled = !zoomVisible || (typeof currentZoom === 'number' && currentZoom >= FIXED_LAYOUT_ZOOM_MAX);

    const activeElement = typeof document !== 'undefined' ? document.activeElement : null;
    if (zoomVisible && activeElement === zoomOutButton && nextOutDisabled) {
      zoomInButton.disabled = nextInDisabled;
      if (!nextInDisabled) {
        zoomInButton.focus();
      }
      zoomOutButton.disabled = true;
    } else if (zoomVisible && activeElement === zoomInButton && nextInDisabled) {
      zoomOutButton.disabled = nextOutDisabled;
      if (!nextOutDisabled) {
        zoomOutButton.focus();
      }
      zoomInButton.disabled = true;
    } else {
      zoomOutButton.disabled = nextOutDisabled;
      zoomInButton.disabled = nextInDisabled;
    }
  };
  syncZoomControls();

  // Primary bar button listeners
  backToLibraryButton.addEventListener('click', callbacks.onBackToLibrary);
  historyBackButton.addEventListener('click', () => {
    callbacks.onHistoryBack?.();
  });
  tocToggleButton.addEventListener('click', () => {
    closeMoreMenu();
    callbacks.onToggleToc();
  });
  searchToggleButton.addEventListener('click', () => {
    closeMoreMenu();
    callbacks.onToggleSearch?.();
  });
  readAloudButton.addEventListener('click', () => {
    closeMoreMenu();
    callbacks.onToggleReadAloud?.();
  });
  readAloudControlsToggle.addEventListener('click', () => {
    closeMoreMenu();
    callbacks.onToggleReadAloudControls?.();
  });
  whosWhoToggleButton.addEventListener('click', () => {
    closeMoreMenu();
    callbacks.onToggleWhosWho?.();
  });
  bookmarkToggleButton.addEventListener('click', () => {
    closeMoreMenu();
    callbacks.onToggleBookmark?.();
  });
  const handleToggleNotes = (): void => {
    if (callbacks.onToggleNotes) {
      callbacks.onToggleNotes();
    } else {
      callbacks.onToggleBookmarks?.();
    }
  };
  notesToggleButton.addEventListener('click', () => {
    closeMoreMenu();
    handleToggleNotes();
  });

  // More menu trigger button events (WAI-ARIA Menu Button pattern)
  moreMenuButton.addEventListener('click', () => {
    if (moreMenuOpen) {
      closeMoreMenu();
    } else {
      openMoreMenu('first');
    }
  });
  moreMenuButton.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openMoreMenu('first');
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      openMoreMenu('last');
    }
  });

  // Menu item activation handlers
  menuSearchItem.addEventListener('click', () => {
    closeMoreMenu({ restoreFocus: true });
    callbacks.onToggleSearch?.();
  });
  menuReadAloudItem.addEventListener('click', () => {
    closeMoreMenu({ restoreFocus: true });
    callbacks.onToggleReadAloud?.();
  });
  menuAudioControlsItem.addEventListener('click', () => {
    closeMoreMenu({ restoreFocus: true });
    callbacks.onToggleReadAloudControls?.();
  });
  menuWhosWhoItem.addEventListener('click', () => {
    closeMoreMenu({ restoreFocus: true });
    callbacks.onToggleWhosWho?.();
  });
  menuNotesItem.addEventListener('click', () => {
    closeMoreMenu({ restoreFocus: true });
    handleToggleNotes();
  });
  settingsToggleButton.addEventListener('click', () => {
    if (settingsToggleButton.getAttribute('aria-disabled') === 'true') {
      return;
    }
    closeMoreMenu({ restoreFocus: true });
    callbacks.onToggleSettings?.();
  });
  layoutScrolledItem.addEventListener('click', () => {
    selectLayout('scrolled');
  });
  layoutPaginatedItem.addEventListener('click', () => {
    selectLayout('paginated');
  });
  illustrateSceneButton.addEventListener('click', () => {
    if (illustrateBusy) {
      return;
    }
    if (!illustrateEnabled) {
      callbacks.onIllustrateSceneDisabled?.(ILLUSTRATE_DISABLED_HINT);
      return;
    }
    closeMoreMenu({ restoreFocus: true });
    callbacks.onIllustrateScene?.();
  });

  // Menu keyboard navigation (WAI-ARIA Menu Button pattern)
  moreMenu.addEventListener('keydown', (event) => {
    if (!moreMenuOpen) {
      return;
    }
    const items = getVisibleMenuItems();
    if (items.length === 0) {
      return;
    }
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const currentIndex = items.findIndex((item) => item === activeEl);

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const nextIndex = currentIndex >= 0 ? (currentIndex + 1) % items.length : 0;
      focusMenuItem(items[nextIndex]);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      const prevIndex = currentIndex >= 0 ? (currentIndex - 1 + items.length) % items.length : items.length - 1;
      focusMenuItem(items[prevIndex]);
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      focusMenuItem(items[0]);
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      focusMenuItem(items[items.length - 1]);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeMoreMenu({ restoreFocus: true });
      return;
    }
    if (event.key === 'Tab') {
      closeMoreMenu({ restoreFocus: true });
      if (mobileMode && !event.shiftKey) {
        event.preventDefault();
      }
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      const focusedItem = currentIndex >= 0 ? items[currentIndex] : null;
      if (focusedItem) {
        event.preventDefault();
        if (focusedItem.getAttribute('aria-disabled') !== 'true') {
          focusedItem.click();
        } else if (focusedItem === illustrateSceneButton && !illustrateEnabled && !illustrateBusy) {
          callbacks.onIllustrateSceneDisabled?.(ILLUSTRATE_DISABLED_HINT);
        }
      }
      return;
    }
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const char = event.key.toLowerCase();
      const startIndex = currentIndex >= 0 ? currentIndex + 1 : 0;
      for (let offset = 0; offset < items.length; offset += 1) {
        const candidate = items[(startIndex + offset) % items.length];
        const text = (candidate?.textContent ?? '').trim().toLowerCase();
        if (text.startsWith(char)) {
          event.preventDefault();
          focusMenuItem(candidate);
          return;
        }
      }
    }
  });

  // Close More menu on outside click or focus leaving container
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('pointerdown', (event) => {
      if (!moreMenuOpen) {
        return;
      }
      const target = event.target;
      if (typeof Node !== 'undefined' && target instanceof Node && moreContainer.contains(target)) {
        return;
      }
      closeMoreMenu();
    });
  }
  moreContainer.addEventListener('focusout', (event) => {
    if (!moreMenuOpen) {
      return;
    }
    const related = (event as FocusEvent).relatedTarget;
    if (related && typeof Node !== 'undefined' && related instanceof Node && !moreContainer.contains(related)) {
      closeMoreMenu();
    }
  });

  // Zoom and navigation footer listeners
  zoomOutButton.addEventListener('click', () => {
    const nextZoom = stepZoom(-FIXED_LAYOUT_ZOOM_STEP);
    if (nextZoom !== currentZoom) {
      callbacks.onZoomChange?.(nextZoom);
    }
  });
  zoomResetButton.addEventListener('click', () => {
    callbacks.onZoomChange?.('fit-page');
  });
  zoomFitWidthButton.addEventListener('click', () => {
    callbacks.onZoomChange?.('fit-width');
  });
  zoomInButton.addEventListener('click', () => {
    const nextZoom = stepZoom(FIXED_LAYOUT_ZOOM_STEP);
    if (nextZoom !== currentZoom) {
      callbacks.onZoomChange?.(nextZoom);
    }
  });
  prevSectionButton.addEventListener('click', callbacks.onNavigatePrevious);
  nextSectionButton.addEventListener('click', callbacks.onNavigateNext);

  const focusOrMore = (button: HTMLButtonElement): void => {
    if (!button.hidden && button.parentNode !== null) {
      if (mobileMode && floatingBarButtons.includes(button)) {
        syncFloatingBarRovingTabIndex(button);
      }
      button.focus();
    } else {
      if (mobileMode) {
        syncFloatingBarRovingTabIndex(moreMenuButton);
      }
      moreMenuButton.focus();
    }
  };

  const containsTarget = (target: EventTarget | null): boolean => {
    if (target === null || typeof target !== 'object') {
      return false;
    }
    if (typeof Node !== 'undefined' && !(target instanceof Node)) {
      return false;
    }
    const node = target as Node;
    return (
      (typeof root.contains === 'function' && root.contains(node)) ||
      (typeof floatingBar.contains === 'function' && floatingBar.contains(node)) ||
      (typeof footer.contains === 'function' && footer.contains(node))
    );
  };

  return {
    root,
    floatingBar,
    footer,
    moreMenuButton,
    moreMenu,
    isMobileMode: () => mobileMode,
    containsTarget,
    attachTitleElement(el: HTMLElement): void {
      titleSlot.append(el);
    },
    isMoreMenuOpen: () => moreMenuOpen,
    closeMoreMenu,
    setLayoutValue(layout: ReadingLayout): void {
      currentLayout = layout;
      syncLayoutRadioStates();
    },
    setLayoutDisabled(disabled: boolean): void {
      layoutDisabled = disabled;
      for (const item of [layoutScrolledItem, layoutPaginatedItem]) {
        if (disabled) {
          item.setAttribute('aria-disabled', 'true');
          item.title = 'Fixed-layout book: layout switching is unavailable.';
          item.setAttribute('aria-describedby', modeHint.id);
        } else {
          item.removeAttribute('aria-disabled');
          item.removeAttribute('title');
          item.removeAttribute('aria-describedby');
        }
      }
      modeHint.hidden = !disabled;
    },
    setZoomVisible(visible: boolean): void {
      zoomVisible = visible;
      syncZoomControls();
    },
    setZoomValue(zoom: FixedLayoutZoom): void {
      currentZoom = zoom;
      syncZoomControls();
    },
    setTocExpanded(expanded: boolean): void {
      tocToggleButton.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    },
    focusTocToggle(): void {
      focusOrMore(tocToggleButton);
    },
    setSettingsExpanded(_expanded: boolean): void {
      // Reading settings lives inside the More menu; no aria-expanded on menuitem.
    },
    setSettingsDisabled(disabled: boolean): void {
      if (disabled) {
        settingsToggleButton.setAttribute('aria-disabled', 'true');
      } else {
        settingsToggleButton.removeAttribute('aria-disabled');
        settingsToggleButton.removeAttribute('title');
        settingsToggleButton.removeAttribute('aria-describedby');
      }
    },
    focusSettingsToggle(): void {
      focusOrMore(moreMenuButton);
    },
    setSearchExpanded(expanded: boolean): void {
      searchToggleButton.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    },
    focusSearchToggle(): void {
      focusOrMore(searchToggleButton);
    },
    setBookmarked(bookmarked: boolean): void {
      bookmarkToggleButton.setAttribute('aria-pressed', bookmarked ? 'true' : 'false');
    },
    focusBookmarkToggle(): void {
      bookmarkToggleButton.focus();
    },
    setNotesExpanded(expanded: boolean): void {
      notesToggleButton.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    },
    focusNotesToggle(): void {
      focusOrMore(notesToggleButton);
    },
    setBookmarksExpanded(expanded: boolean): void {
      notesToggleButton.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    },
    focusBookmarksToggle(): void {
      focusOrMore(notesToggleButton);
    },
    setHighlightsExpanded(expanded: boolean): void {
      notesToggleButton.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    },
    focusHighlightsToggle(): void {
      focusOrMore(notesToggleButton);
    },
    setWhosWhoExpanded(expanded: boolean): void {
      whosWhoToggleButton.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    },
    focusWhosWhoToggle(): void {
      focusOrMore(whosWhoToggleButton);
    },
    setIllustrateSceneEnabled(enabled: boolean): void {
      illustrateEnabled = enabled;
      syncIllustrateSceneButton();
    },
    setIllustrateSceneBusy(busy: boolean): void {
      illustrateBusy = busy;
      syncIllustrateSceneButton();
    },
    focusIllustrateSceneButton(): void {
      focusOrMore(moreMenuButton);
    },
    setReadAloudState(state: ReadAloudState): void {
      if (state === 'playing' || state === 'paused') {
        readAloudActive = true;
        readAloudButton.setAttribute('aria-pressed', state === 'playing' ? 'true' : 'mixed');
        const nextText = state === 'playing' ? 'Pause read aloud' : 'Resume read aloud';
        readAloudLabel.textContent = nextText;
        readAloudButton.setAttribute('title', nextText);
        menuReadAloudLabel.textContent = nextText;
        syncNarrowCollapse();
      } else {
        readAloudActive = false;
        readAloudButton.setAttribute('aria-pressed', 'false');
        readAloudLabel.textContent = 'Read aloud';
        readAloudButton.setAttribute('title', 'Read aloud');
        menuReadAloudLabel.textContent = 'Read aloud';
        if (typeof document !== 'undefined' && document.activeElement === readAloudControlsToggle) {
          focusOrMore(readAloudButton);
        }
        if (readAloudControlsToggle.parentNode === actionsGroup && typeof readAloudControlsToggle.remove === 'function') {
          readAloudControlsToggle.remove();
        }
        syncNarrowCollapse();
      }
    },
    focusReadAloudToggle(): void {
      focusOrMore(readAloudButton);
    },
    setReadAloudControlsExpanded(expanded: boolean): void {
      readAloudControlsToggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    },
    focusReadAloudControlsToggle(): void {
      if (!narrowMode && !mobileMode && readAloudControlsToggle.parentNode === actionsGroup) {
        readAloudControlsToggle.focus();
      } else {
        focusOrMore(readAloudButton);
      }
    },
    setHistoryBackVisible(visible: boolean): void {
      if (visible) {
        if (historyBackButton.parentNode !== leftGroup) {
          if (typeof leftGroup.insertBefore === 'function' && titleSlot.parentNode === leftGroup) {
            leftGroup.insertBefore(historyBackButton, titleSlot);
          } else {
            leftGroup.append(historyBackButton);
          }
        }
      } else {
        if (typeof document !== 'undefined' && document.activeElement === historyBackButton) {
          backToLibraryButton.focus();
        }
        if (historyBackButton.parentNode === leftGroup && typeof historyBackButton.remove === 'function') {
          historyBackButton.remove();
        }
      }
    },
    updateNavigationState(state: ToolbarNavigationState): void {
      sectionIndicator.textContent = `Section ${state.currentSection} of ${state.totalSections}`;
      const nextPrevDisabled = state.paginated ? (state.atStart ?? false) : state.atFirstSection;
      const nextNextDisabled = state.paginated ? (state.atEnd ?? false) : state.atLastSection;

      if (state.paginated) {
        prevSectionLabel.textContent = 'Previous page';
        prevSectionButton.setAttribute('title', 'Previous page');
        nextSectionLabel.textContent = 'Next page';
        nextSectionButton.setAttribute('title', 'Next page');
      } else {
        prevSectionLabel.textContent = 'Previous section';
        prevSectionButton.setAttribute('title', 'Previous section');
        nextSectionLabel.textContent = 'Next section';
        nextSectionButton.setAttribute('title', 'Next section');
      }

      const activeElement = typeof document !== 'undefined' ? document.activeElement : null;
      if (activeElement === prevSectionButton && nextPrevDisabled) {
        nextSectionButton.disabled = nextNextDisabled;
        if (!nextNextDisabled) {
          nextSectionButton.focus();
        } else {
          callbacks.onNavigationFocusFallback?.();
        }
        prevSectionButton.disabled = true;
      } else if (activeElement === nextSectionButton && nextNextDisabled) {
        prevSectionButton.disabled = nextPrevDisabled;
        if (!nextPrevDisabled) {
          prevSectionButton.focus();
        } else {
          callbacks.onNavigationFocusFallback?.();
        }
        nextSectionButton.disabled = true;
      } else {
        prevSectionButton.disabled = nextPrevDisabled;
        nextSectionButton.disabled = nextNextDisabled;
      }
    },
  };
}
