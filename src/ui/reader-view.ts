import type { SelectableImageProviderId } from '../ai/image-types';
import type { LocalAiHost } from '../ai/text-provider-catalog';
import type { SelectableAiProviderId } from '../ai/types';
import {
  DEFAULT_FIXED_LAYOUT_ZOOM,
  DEFAULT_READING_TYPOGRAPHY,
  type BookHeading,
  type BookPosition,
  type BookSession,
  type ContentTapZoneAction,
  type ExternalLinkActivation,
  type FixedLayoutZoom,
  type FootnoteContent,
  type HighlightSelection,
  type HighlightSentenceStep,
  type PageListItem,
  type ReadAloudHighlightStyle,
  type ReadingLayout,
  type ReadingTheme,
  type ReadingTypography,
  type RenditionOrientation,
  type SearchMatch,
  type TocItem,
} from '../renderer/contract';
import type {
  CharacterAppearanceLocation,
  WhosWhoCharacter,
  WhosWhoCharacterRelation,
  WhosWhoFamilyLink,
} from '../analysis/whos-who';
import type { ReadAloudState, ReadAloudVoiceOption } from '../speech/read-aloud';
import {
  DEFAULT_READ_ALOUD_ANNOUNCE_IMAGES,
  DEFAULT_READ_ALOUD_HIGHLIGHT_STYLE,
  DEFAULT_READ_ALOUD_RATE,
  READ_ALOUD_RATE_PRESETS,
  type StoredBookmark,
  type StoredHighlight,
  type StoredSceneIllustration,
} from '../storage';
import { createBookmarksPanel, type BookmarksPanel } from './bookmarks-panel';
import { createBottomSheet, type BottomSheet } from './bottom-sheet';
import { createExternalLinkDialog, type ExternalLinkDialog } from './external-link-dialog';
import { bindVisualViewportSync } from './visual-viewport';
import { createFootnoteDialog, type FootnoteDialog } from './footnote-dialog';
import { createHighlightsPanel, type HighlightsPanel } from './highlights-panel';
import { isAppUpdatedError, lazyImport } from './lazy-import';
import { createNotesPanel, type NotesPanel, type NotesPanelTab } from './notes-panel';
import type {
  IllustrationDialog,
  IllustrationDialogCallbacks,
  SceneIllustrationDialogPayload,
} from './illustration-dialog';
import { createReaderToolbar, type ReaderToolbar } from './reader-toolbar';
import {
  createMobileChromeController,
  hasNonCollapsedSelection,
  POST_REVEAL_HIDE_SUPPRESSION_MS,
} from './mobile-chrome-controller';
import { createReaderViewport, type ReaderViewport } from './reader-viewport';
import { createSearchPanel, type SearchPanel } from './search-panel';
import { createTocPanel, findActiveTocHref, renderTocList, syncActiveTocItem, type TocPanel } from './toc-panel';
import {
  createTypographyPanel,
  type AiSettingsViewState,
  type IllustrationSettingsViewState,
  type TypographyPanel,
} from './typography-panel';
import type {
  AppearanceKind,
  WhosWhoAiStatusState,
  WhosWhoPanel,
  WhosWhoPanelCallbacks,
  WhosWhoViewTab,
} from './whos-who-panel';
import type { StoryTimeline } from '../analysis/timeline';
import type { WhosWhoFamilyTree } from '../analysis/whos-who';

function replacePlaceholderElement(placeholder: HTMLElement, replacement: HTMLElement): void {
  const parent = placeholder.parentNode;
  if (!parent) {
    return;
  }
  if (typeof placeholder.replaceWith === 'function') {
    placeholder.replaceWith(replacement);
    return;
  }
  if (typeof parent.replaceChild === 'function') {
    parent.replaceChild(replacement, placeholder);
  }
}

function createLazyWhosWhoPanel(
  callbacks: WhosWhoPanelCallbacks,
  onAppUpdated?: () => void,
): WhosWhoPanel {
  const placeholder = document.createElement('aside');
  placeholder.id = 'whos-who-panel';
  placeholder.className = 'whos-who-panel';
  placeholder.setAttribute('aria-label', "Who's who");
  placeholder.hidden = true;

  let real: WhosWhoPanel | null = null;
  let loadPromise: Promise<WhosWhoPanel> | null = null;
  let bufferedHidden = true;
  let bufferedLoading = false;
  let bufferedPoliteAnnouncementsSuppressed = false;
  let bufferedAiStatus: WhosWhoAiStatusState | null = null;
  let bufferedCharacters: {
    readonly characters: readonly WhosWhoCharacter[];
    readonly activeCharacterId: string | null | undefined;
  } | null = null;
  let bufferedIllustrations: readonly StoredSceneIllustration[] | null = null;
  let bufferedFamilyTree: WhosWhoFamilyTree | null = null;
  let bufferedTimeline: StoryTimeline | null = null;
  let bufferedActiveCharacterId: string | null | undefined;
  let bufferedTab: { readonly tab: WhosWhoViewTab; readonly focusTab: boolean | undefined } | null = null;
  let pendingFocusHeading = false;
  let pendingFocusCharacterId: string | null = null;

  const ensureLoaded = (): Promise<WhosWhoPanel> => {
    if (real) {
      return Promise.resolve(real);
    }
    if (!loadPromise) {
      loadPromise = lazyImport(() => import('./whos-who-panel'))
        .then(({ createWhosWhoPanel }) => {
          const panel = createWhosWhoPanel(callbacks);
          real = panel;
          panel.setPoliteAnnouncementsSuppressed?.(bufferedPoliteAnnouncementsSuppressed);
          replacePlaceholderElement(placeholder, panel.root);
          if (bufferedAiStatus) {
            panel.setAiStatus?.(bufferedAiStatus);
          }
          if (bufferedCharacters) {
            panel.setCharacters(
              bufferedCharacters.characters,
              bufferedCharacters.activeCharacterId,
              bufferedFamilyTree ? { deferFamilyTree: true } : undefined,
            );
          }
          if (bufferedIllustrations) {
            panel.setIllustrations?.(bufferedIllustrations);
          }
          if (bufferedFamilyTree) {
            panel.setFamilyTree?.(bufferedFamilyTree);
          }
          if (bufferedTimeline) {
            panel.setTimeline?.(bufferedTimeline);
          }
          if (bufferedActiveCharacterId !== undefined) {
            panel.setActiveCharacter(bufferedActiveCharacterId);
          }
          if (bufferedTab) {
            panel.setActiveTab(
              bufferedTab.tab,
              bufferedTab.focusTab !== undefined ? { focusTab: bufferedTab.focusTab } : undefined,
            );
          }
          panel.setLoading(bufferedLoading);
          panel.setHidden(bufferedHidden);
          if (!bufferedHidden) {
            if (pendingFocusCharacterId) {
              panel.focusCharacter(pendingFocusCharacterId);
            } else if (pendingFocusHeading) {
              panel.focusHeading();
            }
          }
          pendingFocusHeading = false;
          pendingFocusCharacterId = null;
          return panel;
        })
        .catch((err) => {
          loadPromise = null;
          if (isAppUpdatedError(err)) {
            onAppUpdated?.();
          }
          throw err;
        });
    }
    return loadPromise;
  };

  return {
    get root() {
      return real ? real.root : placeholder;
    },
    get heading() {
      return (real ? real.heading : placeholder) as HTMLHeadingElement;
    },
    get count() {
      return (real ? real.count : placeholder) as HTMLParagraphElement;
    },
    get loadingState() {
      return (real ? real.loadingState : placeholder) as HTMLParagraphElement;
    },
    get emptyState() {
      return (real ? real.emptyState : placeholder) as HTMLParagraphElement;
    },
    get list() {
      return (real ? real.list : placeholder) as HTMLOListElement;
    },
    get mapSvg() {
      return (real ? real.mapSvg : placeholder) as unknown as SVGSVGElement;
    },
    get mapList() {
      return (real ? real.mapList : placeholder) as HTMLOListElement;
    },
    get familySvg() {
      return (real ? real.familySvg : placeholder) as unknown as SVGSVGElement;
    },
    get familyList() {
      return (real ? real.familyList : placeholder) as HTMLOListElement;
    },
    get timelineList() {
      return (real ? real.timelineList : placeholder) as HTMLOListElement;
    },
    get illustrationsList() {
      return (real?.illustrationsList ?? placeholder) as HTMLOListElement;
    },
    getActiveTab() {
      return real ? real.getActiveTab() : (bufferedTab?.tab ?? 'list');
    },
    setActiveTab(tab, options) {
      bufferedTab = { tab, focusTab: options?.focusTab };
      if (real) {
        real.setActiveTab(tab, options);
      }
    },
    setHidden(hidden) {
      bufferedHidden = hidden;
      if (real) {
        real.setHidden(hidden);
        return;
      }
      placeholder.hidden = hidden;
      if (!hidden) {
        void ensureLoaded().catch(() => undefined);
      }
    },
    setLoading(loading) {
      bufferedLoading = loading;
      real?.setLoading(loading);
    },
    setAiStatus(state) {
      bufferedAiStatus = state;
      real?.setAiStatus?.(state);
    },
    setPoliteAnnouncementsSuppressed(suppressed) {
      bufferedPoliteAnnouncementsSuppressed = suppressed;
      real?.setPoliteAnnouncementsSuppressed?.(suppressed);
    },
    setCharacters(characters, activeCharacterId, options) {
      bufferedCharacters = { characters, activeCharacterId };
      real?.setCharacters(characters, activeCharacterId, options);
    },
    setIllustrations(illustrations) {
      bufferedIllustrations = illustrations;
      real?.setIllustrations?.(illustrations);
    },
    setFamilyTree(tree) {
      bufferedFamilyTree = tree;
      real?.setFamilyTree?.(tree);
    },
    setTimeline(timeline) {
      bufferedTimeline = timeline;
      real?.setTimeline?.(timeline);
    },
    setActiveCharacter(characterId) {
      bufferedActiveCharacterId = characterId;
      if (real) {
        real.setActiveCharacter(characterId);
      } else {
        callbacks.onActiveCharacterChange?.(characterId);
      }
    },
    isEditing() {
      return real ? real.isEditing() : false;
    },
    cancelEditing(options) {
      return real ? real.cancelEditing(options) : false;
    },
    focusHeading() {
      if (real) {
        real.focusHeading();
      } else {
        pendingFocusHeading = true;
        void ensureLoaded();
      }
    },
    focusCharacter(characterId) {
      if (real) {
        return real.focusCharacter(characterId);
      }
      pendingFocusCharacterId = characterId;
      callbacks.onActiveCharacterChange?.(characterId);
      void ensureLoaded();
      return true;
    },
    focusIllustration(illustrationId) {
      if (real) {
        return real.focusIllustration?.(illustrationId) ?? false;
      }
      return false;
    },
    clear() {
      bufferedLoading = false;
      bufferedCharacters = null;
      bufferedIllustrations = null;
      bufferedFamilyTree = null;
      bufferedTimeline = null;
      bufferedActiveCharacterId = undefined;
      pendingFocusHeading = false;
      pendingFocusCharacterId = null;
      if (real) {
        real.clear();
      } else {
        callbacks.onActiveCharacterChange?.(null);
      }
    },
    containsTarget(target) {
      if (real) {
        return real.containsTarget(target);
      }
      return target !== null && typeof Node !== 'undefined' && target instanceof Node
        ? placeholder.contains(target)
        : false;
    },
  };
}

function createLazyIllustrationDialog(
  callbacks: IllustrationDialogCallbacks,
  onAppUpdated?: () => void,
): IllustrationDialog {
  const placeholder = document.createElement('div');
  placeholder.id = 'illustration-dialog';
  placeholder.hidden = true;

  let real: IllustrationDialog | null = null;
  let loadPromise: Promise<IllustrationDialog> | null = null;
  let pendingPayload: SceneIllustrationDialogPayload | null = null;
  let pendingFocus = false;

  const ensureLoaded = (): Promise<IllustrationDialog> => {
    if (real) {
      return Promise.resolve(real);
    }
    if (!loadPromise) {
      loadPromise = lazyImport(() => import('./illustration-dialog'))
        .then(({ createIllustrationDialog }) => {
          const dialog = createIllustrationDialog(callbacks);
          real = dialog;
          replacePlaceholderElement(placeholder, dialog.root);
          if (pendingPayload) {
            dialog.show(pendingPayload);
            if (pendingFocus) {
              dialog.focus();
            }
          }
          pendingPayload = null;
          pendingFocus = false;
          return dialog;
        })
        .catch((err) => {
          loadPromise = null;
          if (isAppUpdatedError(err)) {
            onAppUpdated?.();
          }
          throw err;
        });
    }
    return loadPromise;
  };

  return {
    get root() {
      return real ? real.root : placeholder;
    },
    get heading() {
      return (real ? real.heading : placeholder) as HTMLHeadingElement;
    },
    get aiBadge() {
      return (real ? real.aiBadge : placeholder) as HTMLSpanElement;
    },
    get image() {
      return (real ? real.image : placeholder) as HTMLImageElement;
    },
    get altInput() {
      return (real ? real.altInput : placeholder) as HTMLTextAreaElement;
    },
    get passageText() {
      return real ? real.passageText : placeholder;
    },
    get saveButton() {
      return (real ? real.saveButton : placeholder) as HTMLButtonElement;
    },
    get discardButton() {
      return (real ? real.discardButton : placeholder) as HTMLButtonElement;
    },
    get deleteButton() {
      return (real ? real.deleteButton : placeholder) as HTMLButtonElement;
    },
    show(payload) {
      if (real) {
        real.show(payload);
        return;
      }
      pendingPayload = payload;
      void ensureLoaded().catch(() => undefined);
    },
    hide() {
      pendingPayload = null;
      pendingFocus = false;
      real?.hide();
    },
    isHidden() {
      return real ? real.isHidden() : pendingPayload === null;
    },
    focus() {
      if (real) {
        real.focus();
      } else {
        pendingFocus = true;
      }
    },
    getAltText() {
      return real ? real.getAltText() : (pendingPayload?.altText ?? '');
    },
    containsTarget(target) {
      if (real) {
        return real.containsTarget(target);
      }
      return target !== null && typeof Node !== 'undefined' && target instanceof Node
        ? placeholder.contains(target)
        : false;
    },
  };
}

function isNarrowViewport(): boolean {
  return typeof window.matchMedia === 'function'
    ? window.matchMedia('(max-width: 699.98px), (max-height: 30rem)').matches
    : window.innerWidth < 700 || window.innerHeight <= 480;
}

function isFormControlTarget(target: EventTarget | null): boolean {
  if (
    target === null ||
    typeof target !== 'object' ||
    !('nodeType' in target) ||
    (target as { nodeType?: unknown }).nodeType !== 1
  ) {
    return false;
  }
  const element = target as { isContentEditable?: unknown; tagName?: unknown };
  if (element.isContentEditable === true) {
    return true;
  }
  const tag = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
}

function isOrientationMismatch(orientation: RenditionOrientation): boolean {
  if (orientation === 'auto' || typeof window === 'undefined') {
    return false;
  }
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (typeof width !== 'number' || typeof height !== 'number' || width <= 0 || height <= 0) {
    return false;
  }
  if (orientation === 'landscape') {
    return height > width;
  }
  return width > height;
}

export function isPaginatedNavigation(session: BookSession): boolean {
  return session.currentLayout() === 'paginated';
}

export interface ReaderViewCallbacks {
  readonly onBackToLibrary: () => void;
  readonly onHistoryBack?: () => void;
  readonly onLayoutChange: (layout: ReadingLayout) => void;
  readonly onZoomChange?: (zoom: FixedLayoutZoom) => void;
  readonly onTypographyChange?: (update: Partial<ReadingTypography>) => void;
  readonly onThemeChange?: (theme: ReadingTheme) => void;
  readonly onTypographyReset?: () => void;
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
  readonly onAppUpdated?: () => void;
  readonly onReloadApp?: () => void;
  readonly onIllustrateScene?: () => void;
  readonly onIllustrateSceneDisabled?: (message: string) => void;
  readonly onSaveIllustration?: (altText: string) => void;
  readonly onDiscardIllustration?: () => void;
  readonly onDeleteIllustration?: () => void;
  readonly onSelectSavedIllustration?: (illustration: StoredSceneIllustration) => void;
  readonly onRemoveSavedIllustration?: (illustration: StoredSceneIllustration) => void;
  readonly onNavigatePrevious: () => void;
  readonly onNavigateNext: () => void;
  readonly onSelectTocItem: (item: TocItem) => void;
  readonly onSelectHeading?: (heading: BookHeading) => void;
  readonly onNavigateHeading?: (direction: 'next' | 'previous') => void;
  readonly onSelectPageListItem?: (item: PageListItem) => void;
  readonly onJumpToPageQuery?: (query: string) => void;
  readonly onOpenPageJumpShortcut?: () => void;
  readonly onGoToFootnote?: (href: string) => void;
  readonly onConfirmExternalLink?: (link: ExternalLinkActivation) => void;
  readonly onSearchSubmit?: (query: string) => void;
  readonly onSearchClear?: () => void;
  readonly onSelectSearchMatch?: (match: SearchMatch) => void;
  readonly onSearchClose?: () => void;
  readonly onToggleBookmark?: () => void;
  readonly onSelectBookmark?: (bookmark: StoredBookmark) => void;
  readonly onRemoveBookmark?: (bookmark: StoredBookmark) => void;
  readonly onQuickHighlight?: () => void;
  readonly onOpenHighlightNoteComposer?: () => void;
  readonly onSelectHighlightSentence?: (step: HighlightSentenceStep, extend: boolean) => void;
  readonly onClearHighlightSelection?: () => void;
  readonly onSaveNewHighlight?: (note: string) => void;
  readonly onSelectHighlight?: (highlight: StoredHighlight) => void;
  readonly onSaveHighlightNote?: (highlight: StoredHighlight, note: string) => void;
  readonly onRemoveHighlight?: (highlight: StoredHighlight) => void;
  readonly onExportNotes?: () => void;
  readonly onWhosWhoOpen?: () => void;
  readonly onWhosWhoClose?: () => void;
  readonly onWhosWhoActiveCharacterChange?: (characterId: string | null) => void;
  readonly onSelectCharacterAppearance?: (
    character: WhosWhoCharacter,
    kind: AppearanceKind,
    location: CharacterAppearanceLocation,
  ) => void;
  readonly onSelectCharacterRelation?: (
    character: WhosWhoCharacter,
    relation: WhosWhoCharacterRelation,
  ) => void;
  readonly onCorrectAiDescription?: (character: WhosWhoCharacter, nextDescription: string) => void;
  readonly onRemoveAiDescription?: (character: WhosWhoCharacter) => void;
  readonly onRenameAiCharacter?: (character: WhosWhoCharacter, nextName: string) => void;
  readonly onRemoveAiCharacter?: (character: WhosWhoCharacter) => void;
  readonly onUndoAiMerge?: (character: WhosWhoCharacter) => void;
  readonly onEditAiRelation?: (
    character: WhosWhoCharacter,
    relation: WhosWhoCharacterRelation,
    nextLabel: string,
  ) => void;
  readonly onRemoveAiRelation?: (character: WhosWhoCharacter, relation: WhosWhoCharacterRelation) => void;
  readonly onEditAiFamilyLink?: (link: WhosWhoFamilyLink, nextLabel: string) => void;
  readonly onRemoveAiFamilyLink?: (link: WhosWhoFamilyLink) => void;
  readonly onSelectWhosWhoPassage?: (
    description: string,
    location: CharacterAppearanceLocation,
    characterId?: string | null,
  ) => void;
  readonly onToggleReadAloud?: () => void;
  readonly onStopReadAloud?: () => void;
  readonly onReadAloudPreviousSentence?: () => void;
  readonly onReadAloudNextSentence?: () => void;
  readonly onReadAloudRateChange?: (rate: number) => void;
  readonly onReadAloudVoiceChange?: (voiceURI: string | undefined) => void;
  readonly onReadAloudAnnounceImagesChange?: (announceImages: boolean) => void;
  readonly onReadAloudHighlightStyleChange?: (style: ReadAloudHighlightStyle) => void;
  readonly onChromeVisibilityChange?: (hidden: boolean) => void;
}

export interface ReaderView {
  readonly root: HTMLElement;
  readonly toolbar: ReaderToolbar;
  readonly tocPanel: TocPanel;
  readonly typographyPanel: TypographyPanel;
  readonly searchPanel: SearchPanel;
  readonly notesPanel: NotesPanel;
  readonly bookmarksPanel: BookmarksPanel;
  readonly highlightsPanel: HighlightsPanel;
  readonly whosWhoPanel: WhosWhoPanel;
  readonly viewport: ReaderViewport;
  readonly footnoteDialog: FootnoteDialog;
  readonly externalLinkDialog: ExternalLinkDialog;
  readonly illustrationDialog?: IllustrationDialog;
  readonly bottomSheet?: BottomSheet;
  isHidden(): boolean;
  setHidden(hidden: boolean): void;
  isChromeHidden?(): boolean;
  setChromeHidden?(hidden: boolean): void;
  toggleChrome?(): void;
  handleContentTapZone?(action: ContentTapZoneAction): void;
  isTocOpen(): boolean;
  setTocOpen(open: boolean, options?: { readonly restoreFocus?: boolean }): void;
  toggleToc(): void;
  openPagesTab?(): void;
  syncHeadings?(session: BookSession, activeHeadingIndex?: number | null): void;
  isSettingsOpen(): boolean;
  setSettingsOpen(open: boolean, options?: { readonly restoreFocus?: boolean }): void;
  toggleSettings(): void;
  isSearchOpen(): boolean;
  setSearchOpen(open: boolean, options?: { readonly restoreFocus?: boolean; readonly preserveHighlights?: boolean }): void;
  toggleSearch(): void;
  isNotesOpen(): boolean;
  setNotesOpen(
    open: boolean,
    options?: { readonly tab?: NotesPanelTab; readonly restoreFocus?: boolean; readonly focusHeading?: boolean },
  ): void;
  toggleNotes(): void;
  isBookmarksOpen(): boolean;
  setBookmarksOpen(open: boolean, options?: { readonly restoreFocus?: boolean }): void;
  toggleBookmarks(): void;
  setBookmarked(bookmarked: boolean): void;
  isHighlightsOpen(): boolean;
  setHighlightsOpen(open: boolean, options?: { readonly restoreFocus?: boolean }): void;
  toggleHighlights(): void;
  isWhosWhoOpen(): boolean;
  setWhosWhoOpen(
    open: boolean,
    options?: { readonly restoreFocus?: boolean; readonly returnFocus?: (() => boolean) | null },
  ): void;
  toggleWhosWho(): void;
  setHighlightSelection(selection: HighlightSelection | null, options?: { readonly focusNote?: boolean }): void;
  isFootnoteOpen(): boolean;
  showFootnote(footnote: FootnoteContent): void;
  closeFootnote(options?: { readonly restoreFocus?: boolean }): void;
  isExternalLinkOpen(): boolean;
  showExternalLink(link: ExternalLinkActivation): void;
  closeExternalLink(options?: { readonly restoreFocus?: boolean }): void;
  isIllustrationOpen?(): boolean;
  showIllustration?(payload: SceneIllustrationDialogPayload): void;
  closeIllustration?(options?: { readonly restoreFocus?: boolean }): void;
  setTypographyValues(typography: ReadingTypography): void;
  setThemeValue(theme: ReadingTheme): void;
  setAiSettings?(state: AiSettingsViewState): void;
  setIllustrationSettings?(state: IllustrationSettingsViewState): void;
  setIllustrateSceneEnabled?(enabled: boolean): void;
  setIllustrateSceneBusy?(busy: boolean): void;
  setSavedIllustrations?(illustrations: readonly StoredSceneIllustration[]): void;
  focusSavedIllustration?(illustrationId?: string): boolean;
  setZoomValue(zoom: FixedLayoutZoom): void;
  setReadAloudState(state: ReadAloudState): void;
  setReadAloudRate?(rate: number): void;
  setReadAloudVoices?(voices: readonly ReadAloudVoiceOption[], selectedVoiceURI?: string): void;
  setReadAloudAnnounceImages?(announceImages: boolean): void;
  setReadAloudHighlightStyle?(style: ReadAloudHighlightStyle): void;
  setPoliteAnnouncementsSuppressed?(suppressed: boolean): void;
  setHistoryBackVisible?(visible: boolean): void;
  setSelectedTocHref(href: string | null): void;
  syncTocLocation(session: BookSession, position: BookPosition): void;
  updateSectionControls(session: BookSession, position: BookPosition): void;
  showSession(session: BookSession): void;
  resetForLibrary(): void;
  closeTocIfNarrow(): void;
  closeSearchIfNarrow(): void;
  closeBookmarksIfNarrow(): void;
  closeHighlightsIfNarrow(): void;
  closeWhosWhoIfNarrow(): void;
  handleContentKeydown(event: KeyboardEvent): void;
  bindKeyboardShortcuts(getActiveSession: () => BookSession | null): void;
}

/**
 * Composes the reader section (`<section id="reader-view">`) from the toolbar,
 * TOC panel, Reading settings panel, and viewport.
 */
export function createReaderView(
  mainEl: HTMLElement,
  initialLayout: ReadingLayout,
  callbacks: ReaderViewCallbacks,
  initialTypography: ReadingTypography = DEFAULT_READING_TYPOGRAPHY,
  initialTheme: ReadingTheme = 'light',
): ReaderView {
  let tocOpen = false;
  let currentSession: BookSession | null = null;
  let headingsDirty = false;
  let settingsOpen = false;
  let searchOpen = false;
  let notesOpen = false;
  let activeHighlightSelection: HighlightSelection | null = null;
  let reparentedHeading: { readonly el: HTMLElement; readonly originalParent: Node; readonly nextSibling: Node | null } | null = null;
  let whosWhoOpen = false;
  let whosWhoReturnFocus: (() => boolean) | null = null;
  let footnoteOpen = false;
  let activeFootnote: FootnoteContent | null = null;
  let externalLinkOpen = false;
  let activeExternalLink: ExternalLinkActivation | null = null;
  let illustrationOpen = false;
  let illustrationReturnFocusEl: HTMLElement | null = null;
  let selectedTocHref: string | null = null;
  let tocDirty = false;
  let sessionShowToken = 0;
  let deferredRenderTimer: ReturnType<typeof setTimeout> | null = null;
  let deferredTocTimer: ReturnType<typeof setTimeout> | null = null;
  let deferredRenderHiddenEl: { readonly el: HTMLElement; readonly prevDisplay: string } | null = null;
  let activeIsFixedLayout = false;
  let activeRenditionOrientation: RenditionOrientation = 'auto';
  let orientationHintDismissed = false;
  let orientationLockRequested: 'landscape' | 'portrait' | null = null;
  let readAloudState: ReadAloudState = 'idle';
  let readAloudControlsDismissed = false;
  let readAloudRateValue: number = DEFAULT_READ_ALOUD_RATE;
  let readAloudSelectedVoiceURI: string | undefined;
  let historyBackVisible = false;
  let chromeHidden = false;
  type PanelKey = 'toc' | 'settings' | 'search' | 'notes' | 'whosWho';
  let activeSheetPanel: PanelKey | null = null;
  let illustrationClosedSheetPanel: PanelKey | null = null;

  const root = document.createElement('section');
  root.id = 'reader-view';
  root.setAttribute('aria-label', 'Book reader');
  root.hidden = true;

  const tocPanel = createTocPanel({
    onSelectHeading: (item) => {
      callbacks.onSelectHeading?.(item);
    },
    onPreviousHeading: () => {
      callbacks.onNavigateHeading?.('previous');
    },
    onNextHeading: () => {
      callbacks.onNavigateHeading?.('next');
    },
    onSelectPage: (item) => {
      callbacks.onSelectPageListItem?.(item);
    },
    onJumpToPageQuery: (query) => {
      callbacks.onJumpToPageQuery?.(query);
    },
  });
  const typographyPanel = createTypographyPanel(
    initialTypography,
    {
      onChange: (update) => {
        callbacks.onTypographyChange?.(update);
      },
      onThemeChange: (theme) => {
        callbacks.onThemeChange?.(theme);
      },
      onReset: () => {
        callbacks.onTypographyReset?.();
      },
      onSaveAiKey: (apiKey) => {
        callbacks.onSaveAiKey?.(apiKey);
      },
      onRemoveAiKey: () => {
        callbacks.onRemoveAiKey?.();
      },
      onToggleAiEnabled: (enabled) => {
        callbacks.onToggleAiEnabled?.(enabled);
      },
      onSelectAiProvider: (provider) => {
        callbacks.onSelectAiProvider?.(provider);
      },
      onSelectAiModel: (model) => {
        callbacks.onSelectAiModel?.(model);
      },
      onChangeLocalAiConfig: (config) => {
        callbacks.onChangeLocalAiConfig?.(config);
      },
      onSaveCustomAiUrl: (baseUrl) => {
        callbacks.onSaveCustomAiUrl?.(baseUrl);
      },
      onAcknowledgeCustomAiOrigin: (origin, acknowledged) => {
        callbacks.onAcknowledgeCustomAiOrigin?.(origin, acknowledged);
      },
      onTestAiKey: () => {
        callbacks.onTestAiKey?.();
      },
      onSaveIllustrationKey: (apiKey) => {
        callbacks.onSaveIllustrationKey?.(apiKey);
      },
      onRemoveIllustrationKey: () => {
        callbacks.onRemoveIllustrationKey?.();
      },
      onToggleIllustrationsEnabled: (enabled) => {
        callbacks.onToggleIllustrationsEnabled?.(enabled);
      },
      onSelectIllustrationProvider: (provider) => {
        callbacks.onSelectIllustrationProvider?.(provider);
      },
      onSelectIllustrationModel: (model) => {
        callbacks.onSelectIllustrationModel?.(model);
      },
      onTestIllustrationKey: () => {
        callbacks.onTestIllustrationKey?.();
      },
      ...(callbacks.onReloadApp ? { onReloadApp: callbacks.onReloadApp } : {}),
    },
    initialTheme,
  );
  const searchPanel = createSearchPanel({
    onSubmit: (query) => {
      callbacks.onSearchSubmit?.(query);
    },
    onClear: () => {
      callbacks.onSearchClear?.();
    },
    onSelectMatch: (match) => {
      callbacks.onSelectSearchMatch?.(match);
    },
  });
  const bookmarksPanel = createBookmarksPanel(
    {
      onSelectBookmark: (bookmark) => {
        callbacks.onSelectBookmark?.(bookmark);
      },
      onRemoveBookmark: (bookmark) => {
        callbacks.onRemoveBookmark?.(bookmark);
      },
      onExportNotes: () => {
        callbacks.onExportNotes?.();
      },
    },
    { embedded: true },
  );
  const highlightsPanel = createHighlightsPanel(
    {
      onSelectSentence: (step, extend) => {
        callbacks.onSelectHighlightSentence?.(step, extend);
      },
      onClearSelection: () => {
        callbacks.onClearHighlightSelection?.();
      },
      onSaveNewHighlight: (note) => {
        callbacks.onSaveNewHighlight?.(note);
      },
      onSelectHighlight: (highlight) => {
        callbacks.onSelectHighlight?.(highlight);
      },
      onSaveHighlightNote: (highlight, note) => {
        callbacks.onSaveHighlightNote?.(highlight, note);
      },
      onRemoveHighlight: (highlight) => {
        callbacks.onRemoveHighlight?.(highlight);
      },
      onExportNotes: () => {
        callbacks.onExportNotes?.();
      },
    },
    { embedded: true },
  );
  const notesPanel = createNotesPanel(bookmarksPanel, highlightsPanel, {
    onTabChange: () => {
      syncHighlightSelectionBar();
    },
    onExportNotes: () => {
      callbacks.onExportNotes?.();
    },
  });
  const whosWhoPanel = createLazyWhosWhoPanel(
    {
      onSelectAppearance: (character, kind, location) => {
        callbacks.onSelectCharacterAppearance?.(character, kind, location);
      },
      onSelectRelation: (character, relation) => {
        callbacks.onSelectCharacterRelation?.(character, relation);
      },
      onSelectIllustration: (illustration) => {
        callbacks.onSelectSavedIllustration?.(illustration);
      },
      onRemoveIllustration: (illustration) => {
        callbacks.onRemoveSavedIllustration?.(illustration);
      },
      onCorrectAiDescription: (character, nextDescription) => {
        callbacks.onCorrectAiDescription?.(character, nextDescription);
      },
      onRemoveAiDescription: (character) => {
        callbacks.onRemoveAiDescription?.(character);
      },
      onRenameAiCharacter: (character, nextName) => {
        callbacks.onRenameAiCharacter?.(character, nextName);
      },
      onRemoveAiCharacter: (character) => {
        callbacks.onRemoveAiCharacter?.(character);
      },
      onUndoAiMerge: (character) => {
        callbacks.onUndoAiMerge?.(character);
      },
      onEditAiRelation: (character, relation, nextLabel) => {
        callbacks.onEditAiRelation?.(character, relation, nextLabel);
      },
      onRemoveAiRelation: (character, relation) => {
        callbacks.onRemoveAiRelation?.(character, relation);
      },
      onEditAiFamilyLink: (link, nextLabel) => {
        callbacks.onEditAiFamilyLink?.(link, nextLabel);
      },
      onRemoveAiFamilyLink: (link) => {
        callbacks.onRemoveAiFamilyLink?.(link);
      },
      onSelectPassage: (description, location, characterId) => {
        callbacks.onSelectWhosWhoPassage?.(description, location, characterId);
      },
      onActiveCharacterChange: (characterId) => {
        callbacks.onWhosWhoActiveCharacterChange?.(characterId);
      },
    },
    callbacks.onAppUpdated,
  );
  const viewport = createReaderViewport();

  const readerBody = document.createElement('div');
  readerBody.id = 'reader-body';
  readerBody.className = 'reader-body';
  readerBody.append(
    tocPanel.root,
    typographyPanel.root,
    searchPanel.root,
    notesPanel.root,
    whosWhoPanel.root,
    viewport.root,
  );

  const chromeToggleButton = document.createElement('button');
  chromeToggleButton.id = 'reader-chrome-toggle';
  chromeToggleButton.type = 'button';
  chromeToggleButton.className = 'button reader-chrome-toggle';
  chromeToggleButton.setAttribute('aria-pressed', 'false');
  chromeToggleButton.textContent = 'Hide controls';
  chromeToggleButton.hidden = true;

  let mobileChrome: ReturnType<typeof createMobileChromeController> | null = null;
  let suppressRelocateAutoHideUntil = 0;
  let suppressSessionRestoreAutoHideUntil = 0;

  const isChromeCurrentlyHidden = (): boolean => chromeHidden || (mobileChrome?.isChromeHidden() ?? false);

  const syncChromeVisibility = (): void => {
    const isPaginated = currentSession !== null && isPaginatedNavigation(currentSession);
    if (!isPaginated && chromeHidden) {
      chromeHidden = false;
    }
    const mobileHidden = mobileChrome?.isChromeHidden() ?? false;
    const effectiveHidden = chromeHidden || mobileHidden;
    const wasMainChromeHidden =
      typeof mainEl.classList?.contains === 'function' && mainEl.classList.contains('is-chrome-hidden');
    root.classList.toggle('is-chrome-hidden', effectiveHidden);
    mainEl.classList.toggle('is-chrome-hidden', chromeHidden);
    if (chromeHidden) {
      restoreHeadingToMain();
    } else if (currentSession !== null) {
      attachHeadingToToolbar();
    }
    if (wasMainChromeHidden && !chromeHidden) {
      suppressRelocateAutoHideUntil = Date.now() + POST_REVEAL_HIDE_SUPPRESSION_MS;
    }
    const hasOpenModalDialog = footnoteOpen || externalLinkOpen || illustrationOpen;
    chromeToggleButton.hidden = root.hidden || hasOpenModalDialog || (!chromeHidden && !isPaginated);
    chromeToggleButton.setAttribute('aria-pressed', String(effectiveHidden));
    chromeToggleButton.textContent = effectiveHidden ? 'Show controls' : 'Hide controls';
  };

  const setChromeHidden = (hidden: boolean, announce = true): void => {
    const isPaginated = currentSession !== null && isPaginatedNavigation(currentSession);
    const nextHidden = hidden && isPaginated;
    if (!nextHidden) {
      if (isPaginated && isChromeCurrentlyHidden()) {
        suppressRelocateAutoHideUntil = Date.now() + POST_REVEAL_HIDE_SUPPRESSION_MS;
      }
      mobileChrome?.showChrome();
    }
    if (chromeHidden === nextHidden) {
      syncChromeVisibility();
      return;
    }
    chromeHidden = nextHidden;
    syncChromeVisibility();
    if (announce) {
      callbacks.onChromeVisibilityChange?.(chromeHidden);
    }
  };

  const toggleChrome = (): void => {
    if (isChromeCurrentlyHidden()) {
      setChromeHidden(false, true);
    } else {
      setChromeHidden(true, true);
    }
  };

  chromeToggleButton.addEventListener('click', () => {
    toggleChrome();
  });

  const isBookmarksOpen = (): boolean => notesOpen && notesPanel.getActiveTab() === 'bookmarks';
  const isHighlightsOpen = (): boolean => notesOpen && notesPanel.getActiveTab() === 'highlights';

  const getOpenPanelKey = (): PanelKey | null => {
    if (tocOpen) return 'toc';
    if (settingsOpen) return 'settings';
    if (searchOpen) return 'search';
    if (notesOpen) return 'notes';
    if (whosWhoOpen) return 'whosWho';
    return null;
  };

  const closeActivePanel = (restoreFocus: boolean): void => {
    const openKey = getOpenPanelKey();
    if (openKey === 'toc') setTocOpen(false, { restoreFocus });
    else if (openKey === 'settings') setSettingsOpen(false, { restoreFocus });
    else if (openKey === 'search') setSearchOpen(false, { restoreFocus });
    else if (openKey === 'notes') setNotesOpen(false, { restoreFocus });
    else if (openKey === 'whosWho') setWhosWhoOpen(false, { restoreFocus });
  };

  const focusPanelToggle = (panelKey: PanelKey): void => {
    if (panelKey === 'toc') toolbar.focusTocToggle();
    else if (panelKey === 'settings') toolbar.focusSettingsToggle();
    else if (panelKey === 'search') toolbar.focusSearchToggle();
    else if (panelKey === 'notes') toolbar.focusNotesToggle();
    else if (panelKey === 'whosWho') toolbar.focusWhosWhoToggle();
  };

  const closeBottomSheetForDialog = (): PanelKey | null => {
    if (!bottomSheet.isOpen() && activeSheetPanel === null) {
      return null;
    }
    const openKey = activeSheetPanel ?? getOpenPanelKey();
    closeActivePanel(false);
    if (bottomSheet.isOpen()) {
      bottomSheet.close();
    }
    activeSheetPanel = null;
    return openKey;
  };

  const isLiveRegionElement = (el: HTMLElement): boolean => {
    if (typeof el.getAttribute !== 'function') {
      return false;
    }
    const role = el.getAttribute('role')?.trim().toLowerCase();
    if (role === 'status' || role === 'alert') {
      return true;
    }
    const ariaLive = el.getAttribute('aria-live')?.trim().toLowerCase();
    return ariaLive === 'polite' || ariaLive === 'assertive';
  };

  const collectModalBackgroundElements = (excludedElements: readonly HTMLElement[]): HTMLElement[] => {
    const elements: HTMLElement[] = [];
    const excludedSet = new Set<HTMLElement>(excludedElements);
    const collectSiblings = (container: HTMLElement | null): void => {
      if (!container) {
        return;
      }
      for (const child of Array.from(container.children ?? [])) {
        const isElement = typeof HTMLElement === 'undefined' ? Boolean(child) : child instanceof HTMLElement;
        const childEl = child as HTMLElement;
        const isTopLevelLiveRegion = childEl.id === 'status-bar' || childEl.id === 'error-region';
        const containsExcluded =
          typeof childEl.contains === 'function' &&
          excludedElements.some((excluded) => childEl.contains(excluded));
        if (
          isElement &&
          !isTopLevelLiveRegion &&
          !isLiveRegionElement(childEl) &&
          !excludedSet.has(childEl) &&
          !containsExcluded
        ) {
          elements.push(childEl);
        }
      }
    };
    if (typeof document !== 'undefined') {
      collectSiblings(document.body);
    }
    collectSiblings(mainEl);
    collectSiblings(root);
    return elements;
  };

  const modalInertEntries: Array<{ readonly el: HTMLElement; readonly prevInert: boolean }> = [];

  const restoreModalBackgroundInert = (): void => {
    for (const entry of modalInertEntries) {
      (entry.el as HTMLElement & { inert?: boolean }).inert = entry.prevInert;
      if (!entry.prevInert) {
        entry.el.removeAttribute('inert');
      }
    }
    modalInertEntries.length = 0;
  };

  const applyModalBackgroundInert = (activeDialogRoot: HTMLElement): void => {
    restoreModalBackgroundInert();
    for (const el of collectModalBackgroundElements([activeDialogRoot])) {
      const prevInert = Boolean(
        (el as HTMLElement & { inert?: boolean }).inert ||
          (typeof el.getAttribute === 'function' && el.getAttribute('inert') !== null),
      );
      modalInertEntries.push({ el, prevInert });
      (el as HTMLElement & { inert?: boolean }).inert = true;
      el.setAttribute('inert', '');
    }
  };

  const bottomSheet = createBottomSheet({
    getBackgroundElements: () => collectModalBackgroundElements([bottomSheet.root, bottomSheet.backdrop]),
    onRequestClose: () => {
      closeActivePanel(true);
    },
  });

  bindVisualViewportSync({
    getActiveContainer: () => (bottomSheet.isOpen() ? bottomSheet.root : null),
  });

  const getPanelSheetMeta = (
    key: PanelKey,
  ): {
    readonly getEl: () => HTMLElement;
    readonly label: string;
    readonly focusInside: () => void;
    readonly focusDocked: () => void;
  } => {
    switch (key) {
      case 'toc':
        return {
          getEl: () => tocPanel.root,
          label: 'Table of contents',
          focusInside: () => bottomSheet.focusFirstControl(),
          focusDocked: () => tocPanel.focusHeading(),
        };
      case 'settings':
        return {
          getEl: () => typographyPanel.root,
          label: 'Reading settings',
          focusInside: () => bottomSheet.focusFirstControl(),
          focusDocked: () => typographyPanel.focusHeading?.(),
        };
      case 'search':
        return {
          getEl: () => searchPanel.root,
          label: 'Search in book',
          focusInside: () => searchPanel.focusInput(),
          focusDocked: () => searchPanel.focusInput(),
        };
      case 'notes':
        return {
          getEl: () => notesPanel.root,
          label: 'Notes',
          focusInside: () => bottomSheet.focusFirstControl(),
          focusDocked: () => notesPanel.focusHeading(),
        };
      case 'whosWho':
        return {
          getEl: () => whosWhoPanel.root,
          label: "Who's who",
          focusInside: () => bottomSheet.focusFirstControl(),
          focusDocked: () => whosWhoPanel.focusHeading(),
        };
    }
  };

  const syncActivePanelSheet = (justOpenedPanel: PanelKey | null = null): void => {
    const openKey = getOpenPanelKey();
    if (openKey && chromeHidden) {
      setChromeHidden(false, false);
    }
    const active =
      typeof document !== 'undefined' && document.activeElement instanceof Object
        ? (document.activeElement as HTMLElement)
        : null;
    if (!openKey || !isNarrowViewport()) {
      if (bottomSheet.isOpen()) {
        const meta = openKey ? getPanelSheetMeta(openKey) : null;
        const panelEl = meta?.getEl() ?? null;
        const wasFocusedInPanel = Boolean(
          active &&
            panelEl &&
            (active === panelEl || (typeof panelEl.contains === 'function' && panelEl.contains(active))),
        );
        const wasFocusedInSheetChrome = Boolean(
          active &&
            !wasFocusedInPanel &&
            (active === bottomSheet.closeButton ||
              active === bottomSheet.expandButton ||
              active === bottomSheet.root),
        );
        bottomSheet.close();
        if (openKey && meta) {
          if (wasFocusedInPanel && active && typeof active.focus === 'function') {
            if (typeof document === 'undefined' || document.activeElement !== active) {
              active.focus({ preventScroll: true });
            }
          } else if (wasFocusedInSheetChrome) {
            meta.focusDocked();
          }
        }
      }
      activeSheetPanel = null;
      return;
    }
    if (activeSheetPanel !== openKey || !bottomSheet.isOpen()) {
      const meta = getPanelSheetMeta(openKey);
      const panelEl = meta.getEl();
      const wasFocusedInPanel = Boolean(
        active &&
          (active === panelEl || (typeof panelEl.contains === 'function' && panelEl.contains(active))),
      );
      activeSheetPanel = openKey;
      bottomSheet.open(panelEl, meta.label, () => {
        const currentEl = meta.getEl();
        if (typeof readerBody.insertBefore === 'function') {
          readerBody.insertBefore(currentEl, viewport.root);
        } else {
          readerBody.append(currentEl);
        }
      });
      if (justOpenedPanel === openKey) {
        meta.focusInside();
      } else if (wasFocusedInPanel && active && typeof active.focus === 'function') {
        if (typeof document === 'undefined' || document.activeElement !== active) {
          active.focus({ preventScroll: true });
        }
      }
    }
  };

  const syncPanelLayoutClasses = (justOpenedPanel: PanelKey | null = null): void => {
    const anyPanelOpen = tocOpen || settingsOpen || searchOpen || notesOpen || whosWhoOpen;
    readerBody.classList.toggle('is-toc-open', anyPanelOpen);
    readerBody.classList.toggle('is-panel-open', anyPanelOpen);
    mainEl.classList.toggle('has-toc-open', anyPanelOpen);
    mainEl.classList.toggle('has-panel-open', anyPanelOpen);
    if (anyPanelOpen) {
      mobileChrome?.showChrome();
    }
    syncActivePanelSheet(justOpenedPanel);
    syncHighlightSelectionBar();
  };

  const setWhosWhoOpen = (
    open: boolean,
    options?: { readonly restoreFocus?: boolean; readonly returnFocus?: (() => boolean) | null },
  ): void => {
    if (open && tocOpen) {
      tocOpen = false;
      tocPanel.setHidden(true);
      toolbar.setTocExpanded(false);
    }
    if (open && settingsOpen) {
      settingsOpen = false;
      typographyPanel.setHidden(true);
      toolbar.setSettingsExpanded(false);
    }
    if (open && searchOpen) {
      searchOpen = false;
      searchPanel.setHidden(true);
      toolbar.setSearchExpanded(false);
      callbacks.onSearchClose?.();
    }
    if (open && notesOpen) {
      notesOpen = false;
      notesPanel.setHidden(true);
      toolbar.setNotesExpanded(false);
    }
    const wasOpen = whosWhoOpen;
    if (open) {
      whosWhoReturnFocus = options?.returnFocus ?? null;
    }
    const pendingReturnFocus = !open ? whosWhoReturnFocus : null;
    if (!open) {
      whosWhoReturnFocus = null;
    }
    whosWhoOpen = open;
    whosWhoPanel.setHidden(!open);
    toolbar.setWhosWhoExpanded(open);
    syncPanelLayoutClasses(open ? 'whosWho' : null);
    if (open && !wasOpen) {
      callbacks.onWhosWhoOpen?.();
    } else if (!open && wasOpen) {
      callbacks.onWhosWhoClose?.();
    }
    if (open && !bottomSheet.isOpen()) {
      whosWhoPanel.focusHeading();
    }
    if (!open && options?.restoreFocus) {
      const restored = pendingReturnFocus?.() ?? false;
      if (!restored) {
        toolbar.focusWhosWhoToggle();
      }
    }
  };

  const setNotesOpen = (
    open: boolean,
    options?: { readonly tab?: NotesPanelTab; readonly restoreFocus?: boolean; readonly focusHeading?: boolean },
  ): void => {
    if (open && tocOpen) {
      tocOpen = false;
      tocPanel.setHidden(true);
      toolbar.setTocExpanded(false);
    }
    if (open && settingsOpen) {
      settingsOpen = false;
      typographyPanel.setHidden(true);
      toolbar.setSettingsExpanded(false);
    }
    if (open && searchOpen) {
      searchOpen = false;
      searchPanel.setHidden(true);
      toolbar.setSearchExpanded(false);
      callbacks.onSearchClose?.();
    }
    if (open && whosWhoOpen) {
      whosWhoOpen = false;
      whosWhoPanel.setHidden(true);
      toolbar.setWhosWhoExpanded(false);
      callbacks.onWhosWhoClose?.();
    }
    if (open && options?.tab) {
      notesPanel.setActiveTab(options.tab);
    }
    notesOpen = open;
    notesPanel.setHidden(!open);
    toolbar.setNotesExpanded(open);
    syncPanelLayoutClasses(open ? 'notes' : null);
    if (open && options?.focusHeading && !bottomSheet.isOpen()) {
      notesPanel.focusHeading();
    }
    if (!open && options?.restoreFocus) {
      toolbar.focusNotesToggle();
    }
  };

  const setHighlightsOpen = (open: boolean, options?: { readonly restoreFocus?: boolean }): void => {
    if (open) {
      setNotesOpen(true, { tab: 'highlights', ...options });
    } else if (isHighlightsOpen()) {
      setNotesOpen(false, options);
    }
  };

  const setBookmarksOpen = (open: boolean, options?: { readonly restoreFocus?: boolean }): void => {
    if (open) {
      setNotesOpen(true, { tab: 'bookmarks', ...options });
    } else if (isBookmarksOpen()) {
      setNotesOpen(false, options);
    }
  };

  const setSearchOpen = (
    open: boolean,
    options?: { readonly restoreFocus?: boolean; readonly preserveHighlights?: boolean },
  ): void => {
    const wasOpen = searchOpen;
    if (open && tocOpen) {
      tocOpen = false;
      tocPanel.setHidden(true);
      toolbar.setTocExpanded(false);
    }
    if (open && settingsOpen) {
      settingsOpen = false;
      typographyPanel.setHidden(true);
      toolbar.setSettingsExpanded(false);
    }
    if (open && notesOpen) {
      notesOpen = false;
      notesPanel.setHidden(true);
      toolbar.setNotesExpanded(false);
    }
    if (open && whosWhoOpen) {
      whosWhoOpen = false;
      whosWhoPanel.setHidden(true);
      toolbar.setWhosWhoExpanded(false);
      callbacks.onWhosWhoClose?.();
    }
    searchOpen = open;
    searchPanel.setHidden(!open);
    toolbar.setSearchExpanded(open);
    syncPanelLayoutClasses(open ? 'search' : null);
    if (open) {
      searchPanel.focusInput();
    } else if (wasOpen && !options?.preserveHighlights) {
      callbacks.onSearchClose?.();
    }
    if (!open && options?.restoreFocus) {
      toolbar.focusSearchToggle();
    }
  };

  const setSettingsOpen = (open: boolean, options?: { readonly restoreFocus?: boolean }): void => {
    if (open && tocOpen) {
      tocOpen = false;
      tocPanel.setHidden(true);
      toolbar.setTocExpanded(false);
    }
    if (open && searchOpen) {
      searchOpen = false;
      searchPanel.setHidden(true);
      toolbar.setSearchExpanded(false);
      callbacks.onSearchClose?.();
    }
    if (open && notesOpen) {
      notesOpen = false;
      notesPanel.setHidden(true);
      toolbar.setNotesExpanded(false);
    }
    if (open && whosWhoOpen) {
      whosWhoOpen = false;
      whosWhoPanel.setHidden(true);
      toolbar.setWhosWhoExpanded(false);
      callbacks.onWhosWhoClose?.();
    }
    settingsOpen = open;
    typographyPanel.setHidden(!open);
    toolbar.setSettingsExpanded(open);
    syncPanelLayoutClasses(open ? 'settings' : null);
    if (open && !bottomSheet.isOpen()) {
      typographyPanel.focusHeading?.();
    }
    if (!open && options?.restoreFocus) {
      toolbar.focusSettingsToggle();
    }
  };

  const setTocOpen = (open: boolean, options?: { readonly restoreFocus?: boolean }): void => {
    if (open && settingsOpen) {
      settingsOpen = false;
      typographyPanel.setHidden(true);
      toolbar.setSettingsExpanded(false);
    }
    if (open && searchOpen) {
      searchOpen = false;
      searchPanel.setHidden(true);
      toolbar.setSearchExpanded(false);
      callbacks.onSearchClose?.();
    }
    if (open && notesOpen) {
      notesOpen = false;
      notesPanel.setHidden(true);
      toolbar.setNotesExpanded(false);
    }
    if (open && whosWhoOpen) {
      whosWhoOpen = false;
      whosWhoPanel.setHidden(true);
      toolbar.setWhosWhoExpanded(false);
      callbacks.onWhosWhoClose?.();
    }
    tocOpen = open;
    if (open && tocDirty && currentSession) {
      ensureTocRendered(currentSession);
    }
    if (open && headingsDirty && currentSession) {
      syncHeadings(currentSession);
    }
    tocPanel.setHidden(!open);
    toolbar.setTocExpanded(open);
    syncPanelLayoutClasses(open ? 'toc' : null);
    if (open && !bottomSheet.isOpen()) {
      tocPanel.focusHeading();
    }
    if (!open && options?.restoreFocus) {
      toolbar.focusTocToggle();
    }
  };

  const toolbar = createReaderToolbar(initialLayout, {
    onBackToLibrary: callbacks.onBackToLibrary,
    onHistoryBack: () => {
      if (root.hidden) {
        return;
      }
      callbacks.onHistoryBack?.();
    },
    onToggleToc: () => {
      if (root.hidden) {
        return;
      }
      setTocOpen(!tocOpen, { restoreFocus: tocOpen });
    },
    onToggleSettings: () => {
      if (root.hidden) {
        return;
      }
      setSettingsOpen(!settingsOpen, { restoreFocus: settingsOpen });
    },
    onToggleSearch: () => {
      if (root.hidden) {
        return;
      }
      setSearchOpen(!searchOpen, { restoreFocus: searchOpen });
    },
    onToggleBookmark: () => {
      if (root.hidden) {
        return;
      }
      callbacks.onToggleBookmark?.();
    },
    onToggleNotes: () => {
      if (root.hidden) {
        return;
      }
      setNotesOpen(!notesOpen, { focusHeading: !notesOpen, restoreFocus: notesOpen });
    },
    onToggleBookmarks: () => {
      if (root.hidden) {
        return;
      }
      const nextOpen = !isBookmarksOpen();
      setBookmarksOpen(nextOpen, { restoreFocus: !nextOpen });
    },
    onToggleHighlights: () => {
      if (root.hidden) {
        return;
      }
      const nextOpen = !isHighlightsOpen();
      setHighlightsOpen(nextOpen, { restoreFocus: !nextOpen });
    },
    onToggleWhosWho: () => {
      if (root.hidden) {
        return;
      }
      setWhosWhoOpen(!whosWhoOpen, { restoreFocus: whosWhoOpen });
    },
    onIllustrateScene: () => {
      if (root.hidden) {
        return;
      }
      callbacks.onIllustrateScene?.();
    },
    onIllustrateSceneDisabled: (message) => {
      if (root.hidden) {
        return;
      }
      callbacks.onIllustrateSceneDisabled?.(message);
    },
    onToggleReadAloud: () => {
      if (root.hidden) {
        return;
      }
      callbacks.onToggleReadAloud?.();
    },
    onToggleReadAloudControls: () => {
      if (root.hidden) {
        return;
      }
      readAloudControlsDismissed = !readAloudControlsBar.hidden;
      syncReadAloudControlsVisibility(false);
    },
    onLayoutChange: callbacks.onLayoutChange,
    onZoomChange: (zoom) => {
      callbacks.onZoomChange?.(zoom);
    },
    onNavigatePrevious: callbacks.onNavigatePrevious,
    onNavigateNext: callbacks.onNavigateNext,
    onNavigationFocusFallback: () => {
      viewport.focus();
    },
    onMobileModeChange: () => {
      mobileChrome?.syncMobileMode();
    },
  });

  mobileChrome = createMobileChromeController({
    isMobileMode: () => toolbar.isMobileMode(),
    isReaderHidden: () => root.hidden,
    hasOpenOverlay: () =>
      tocOpen ||
      settingsOpen ||
      searchOpen ||
      notesOpen ||
      whosWhoOpen ||
      footnoteOpen ||
      externalLinkOpen ||
      illustrationOpen ||
      toolbar.isMoreMenuOpen() ||
      activeHighlightSelection !== null ||
      !readAloudControlsBar.hidden,
    isFocusInsideChrome: () => {
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      return activeEl === chromeToggleButton || toolbar.containsTarget(activeEl);
    },
    isFocusInsideFloatingBar: () => {
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      return (
        typeof Node !== 'undefined' &&
        activeEl instanceof Node &&
        typeof toolbar.floatingBar.contains === 'function' &&
        toolbar.floatingBar.contains(activeEl)
      );
    },
    onChromeHiddenChange: () => {
      syncChromeVisibility();
    },
    onKeyboardStateChange: ({ open, insetPx }) => {
      root.classList?.toggle('is-keyboard-open', open);
      if (typeof root.style?.setProperty === 'function') {
        root.style.setProperty('--reader-keyboard-inset', `${insetPx}px`);
      }
    },
  });

  const handleChromeFocusIn = (): void => {
    mobileChrome.handleFocusInChrome();
  };
  toolbar.root.addEventListener('focusin', handleChromeFocusIn);
  toolbar.floatingBar.addEventListener('focusin', handleChromeFocusIn);
  toolbar.footer.addEventListener('focusin', handleChromeFocusIn);

  const syncVisualViewport = (): void => {
    if (typeof window === 'undefined' || !window.visualViewport) {
      return;
    }
    mobileChrome.handleVisualViewportChange({
      layoutHeight: window.innerHeight,
      visualHeight: window.visualViewport.height,
      visualOffsetTop: window.visualViewport.offsetTop,
    });
  };
  if (typeof window !== 'undefined' && window.visualViewport && typeof window.visualViewport.addEventListener === 'function') {
    window.visualViewport.addEventListener('resize', syncVisualViewport);
    window.visualViewport.addEventListener('scroll', syncVisualViewport);
  }

  let attachedRendererEl: Element | null = null;
  let detachRendererListeners: (() => void) | null = null;
  let lastTrackedPosition: {
    readonly sectionIndex: number;
    readonly fraction: number;
    readonly paginated: boolean;
  } | null = null;
  const tapBoundDocs = new WeakSet<Document>();

  const bindChapterDocMiddleTap = (doc: Document): void => {
    if (tapBoundDocs.has(doc) || typeof doc.addEventListener !== 'function') {
      return;
    }
    tapBoundDocs.add(doc);
    doc.addEventListener('click', (event: MouseEvent) => {
      if (typeof window === 'undefined' || (currentSession !== null && isPaginatedNavigation(currentSession))) {
        return;
      }
      const frameEl = doc.defaultView?.frameElement;
      const frameOffsetX =
        frameEl && typeof frameEl.getBoundingClientRect === 'function'
          ? frameEl.getBoundingClientRect().left
          : 0;
      mobileChrome?.handleMiddleTap({
        defaultPrevented: event.defaultPrevented,
        target: event.target,
        clientX: event.clientX,
        frameOffsetX,
        viewportWidth: window.innerWidth,
        hasActiveSelection: hasNonCollapsedSelection(doc),
      });
    });
  };

  const attachActiveRendererChromeListeners = (skipInitialScrollRead = false): void => {
    const rendererEl =
      'firstElementChild' in viewport.root ? (viewport.root.firstElementChild as Element | null) : null;
    if (rendererEl === attachedRendererEl) {
      return;
    }
    detachRendererListeners?.();
    detachRendererListeners = null;
    attachedRendererEl = rendererEl;
    if (!rendererEl || typeof rendererEl.addEventListener !== 'function') {
      return;
    }

    const readRendererScrollOffset = (): number => {
      const startProp = (rendererEl as { start?: unknown }).start;
      return typeof startProp === 'number' && Number.isFinite(startProp)
        ? startProp
        : typeof (rendererEl as HTMLElement).scrollTop === 'number'
          ? (rendererEl as HTMLElement).scrollTop
          : 0;
    };

    const handleRendererScroll = (event?: Event): void => {
      const offset = readRendererScrollOffset();
      const userInitiated =
        (event as CustomEvent<{ userInitiated?: boolean }> | undefined)?.detail?.userInitiated === true;
      if (userInitiated) {
        suppressSessionRestoreAutoHideUntil = 0;
      }
      const now = Date.now();
      const suppressSessionRestore = !userInitiated && now < suppressSessionRestoreAutoHideUntil;
      const suppressPaginatedReveal =
        currentSession !== null &&
        isPaginatedNavigation(currentSession) &&
        now < suppressRelocateAutoHideUntil;
      if (currentSession !== null && (suppressSessionRestore || suppressPaginatedReveal)) {
        mobileChrome.setInitialScrollOffset(offset);
        return;
      }
      mobileChrome.handleScrollOffset(offset);
    };

    mobileChrome.setInitialScrollOffset(skipInitialScrollRead ? 0 : readRendererScrollOffset());

    const handleRendererLoad = (event: Event): void => {
      const detail = (event as CustomEvent<{ doc?: Document }>).detail;
      if (detail?.doc) {
        bindChapterDocMiddleTap(detail.doc);
      }
    };

    rendererEl.addEventListener('scroll', handleRendererScroll);
    rendererEl.addEventListener('load', handleRendererLoad);

    const getContents = (rendererEl as { getContents?: () => Array<{ doc?: Document }> }).getContents;
    if (typeof getContents === 'function') {
      try {
        for (const entry of getContents.call(rendererEl)) {
          if (entry?.doc) {
            bindChapterDocMiddleTap(entry.doc);
          }
        }
      } catch {
        // Ignore if renderer contents are not initialized yet.
      }
    }

    detachRendererListeners = () => {
      if (typeof rendererEl.removeEventListener === 'function') {
        rendererEl.removeEventListener('scroll', handleRendererScroll);
        rendererEl.removeEventListener('load', handleRendererLoad);
      }
    };
  };

  viewport.root.addEventListener('click', (event) => {
    if (
      typeof window === 'undefined' ||
      typeof document === 'undefined' ||
      (currentSession !== null && isPaginatedNavigation(currentSession))
    ) {
      return;
    }
    const mouseEvent = event as MouseEvent;
    mobileChrome?.handleMiddleTap({
      defaultPrevented: mouseEvent.defaultPrevented,
      target: mouseEvent.target,
      clientX: mouseEvent.clientX,
      frameOffsetX: 0,
      viewportWidth: window.innerWidth,
      hasActiveSelection: hasNonCollapsedSelection(document),
    });
  });

  const closeExternalLink = (options?: { readonly restoreFocus?: boolean }): void => {
    if (!externalLinkOpen) {
      return;
    }
    const previous = activeExternalLink;
    activeExternalLink = null;
    externalLinkOpen = false;
    externalLinkDialog.hide();
    restoreModalBackgroundInert();
    root.classList.remove('has-external-link-open');
    syncChromeVisibility();
    if (options?.restoreFocus) {
      const restored = previous?.restoreFocus() ?? false;
      if (!restored) {
        viewport.focus();
      }
    }
  };

  const showExternalLink = (link: ExternalLinkActivation): void => {
    if (root.hidden) {
      return;
    }
    closeBottomSheetForDialog();
    closeFootnote({ restoreFocus: false });
    if (illustrationOpen) {
      closeIllustration({ restoreFocus: false });
      callbacks.onDiscardIllustration?.();
    }
    activeExternalLink = link;
    externalLinkOpen = true;
    externalLinkDialog.show(link);
    applyModalBackgroundInert(externalLinkDialog.root);
    root.classList.add('has-external-link-open');
    mobileChrome.showChrome();
    syncChromeVisibility();
    externalLinkDialog.focus();
  };

  const externalLinkDialog = createExternalLinkDialog({
    onConfirm: () => {
      const link = activeExternalLink;
      closeExternalLink({ restoreFocus: true });
      if (link) {
        callbacks.onConfirmExternalLink?.(link);
      }
    },
    onCancel: () => {
      closeExternalLink({ restoreFocus: true });
    },
  });

  const closeFootnote = (options?: { readonly restoreFocus?: boolean }): void => {
    if (!footnoteOpen) {
      return;
    }
    const previous = activeFootnote;
    activeFootnote = null;
    footnoteOpen = false;
    footnoteDialog.hide();
    restoreModalBackgroundInert();
    root.classList.remove('has-footnote-open');
    syncChromeVisibility();
    if (options?.restoreFocus) {
      const restored = previous?.restoreFocus() ?? false;
      if (!restored) {
        viewport.focus();
      }
    }
  };

  const showFootnote = (footnote: FootnoteContent): void => {
    if (root.hidden) {
      return;
    }
    closeBottomSheetForDialog();
    closeExternalLink({ restoreFocus: false });
    if (illustrationOpen) {
      closeIllustration({ restoreFocus: false });
      callbacks.onDiscardIllustration?.();
    }
    activeFootnote = footnote;
    footnoteOpen = true;
    footnoteDialog.show(footnote);
    applyModalBackgroundInert(footnoteDialog.root);
    root.classList.add('has-footnote-open');
    mobileChrome.showChrome();
    syncChromeVisibility();
    footnoteDialog.focus();
  };

  const footnoteDialog = createFootnoteDialog({
    onClose: () => {
      closeFootnote({ restoreFocus: true });
    },
    onGoToNote: () => {
      const targetHref = activeFootnote?.targetHref;
      closeFootnote({ restoreFocus: false });
      if (targetHref) {
        callbacks.onGoToFootnote?.(targetHref);
      }
    },
  });

  const closeIllustration = (options?: { readonly restoreFocus?: boolean }): void => {
    if (!illustrationOpen) {
      return;
    }
    const previousFocus = illustrationReturnFocusEl;
    const closedSheetPanel = illustrationClosedSheetPanel;
    illustrationReturnFocusEl = null;
    illustrationClosedSheetPanel = null;
    illustrationOpen = false;
    illustrationDialog.hide();
    restoreModalBackgroundInert();
    root.classList.remove('has-illustration-open');
    syncChromeVisibility();
    if (options?.restoreFocus) {
      const canFocusPrevious =
        previousFocus &&
        typeof previousFocus.focus === 'function' &&
        !previousFocus.hidden &&
        (typeof previousFocus.closest !== 'function' || !previousFocus.closest('[hidden]')) &&
        (typeof document === 'undefined' ||
          (previousFocus !== document.body &&
            previousFocus !== document.documentElement &&
            document.contains(previousFocus)));
      if (canFocusPrevious) {
        previousFocus.focus();
      } else if (closedSheetPanel) {
        focusPanelToggle(closedSheetPanel);
      } else {
        toolbar.focusIllustrateSceneButton?.();
      }
    }
  };

  const showIllustration = (payload: SceneIllustrationDialogPayload): void => {
    if (root.hidden) {
      return;
    }
    closeExternalLink({ restoreFocus: false });
    closeFootnote({ restoreFocus: false });
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    illustrationReturnFocusEl =
      typeof HTMLElement === 'undefined'
        ? (activeEl as HTMLElement | null)
        : activeEl instanceof HTMLElement
          ? activeEl
          : null;
    illustrationClosedSheetPanel = closeBottomSheetForDialog();
    illustrationOpen = true;
    illustrationDialog.show(payload);
    applyModalBackgroundInert(illustrationDialog.root);
    root.classList.add('has-illustration-open');
    mobileChrome.showChrome();
    syncChromeVisibility();
    illustrationDialog.focus();
  };

  const illustrationDialog = createLazyIllustrationDialog(
    {
      onSave: (altText) => {
        callbacks.onSaveIllustration?.(altText);
      },
      onDiscard: () => {
        closeIllustration({ restoreFocus: true });
        callbacks.onDiscardIllustration?.();
      },
      onDelete: () => {
        callbacks.onDeleteIllustration?.();
      },
    },
    callbacks.onAppUpdated,
  );

  const orientationBanner = document.createElement('div');
  orientationBanner.id = 'orientation-hint-banner';
  orientationBanner.className = 'orientation-banner';
  orientationBanner.setAttribute('role', 'status');
  orientationBanner.setAttribute('aria-live', 'polite');
  orientationBanner.hidden = true;

  const orientationMessage = document.createElement('p');
  orientationMessage.id = 'orientation-hint-message';
  orientationMessage.className = 'orientation-banner-message';

  const orientationDismissButton = document.createElement('button');
  orientationDismissButton.id = 'orientation-hint-dismiss';
  orientationDismissButton.type = 'button';
  orientationDismissButton.className = 'button orientation-banner-dismiss';
  orientationDismissButton.setAttribute('aria-label', 'Dismiss orientation hint');
  orientationDismissButton.textContent = 'Dismiss';

  orientationBanner.append(orientationMessage, orientationDismissButton);

  const clearRotatedViewportStage = (): void => {
    viewport.root.removeAttribute('data-orientation-rotated');
    viewport.root.removeAttribute('data-enforced-orientation');
    if (typeof viewport.root.style?.removeProperty === 'function') {
      viewport.root.style.removeProperty('--fxl-rotated-width');
      viewport.root.style.removeProperty('--fxl-rotated-height');
    }
  };

  const syncRotatedViewportDimensions = (): void => {
    if (
      root.hidden ||
      !activeIsFixedLayout ||
      !isOrientationMismatch(activeRenditionOrientation)
    ) {
      clearRotatedViewportStage();
      return;
    }

    let stageWidth = typeof viewport.root.clientWidth === 'number' ? viewport.root.clientWidth : 0;
    let stageHeight = typeof viewport.root.clientHeight === 'number' ? viewport.root.clientHeight : 0;
    if ((stageWidth <= 0 || stageHeight <= 0) && typeof viewport.root.getBoundingClientRect === 'function') {
      const rect = viewport.root.getBoundingClientRect();
      stageWidth = rect.width;
      stageHeight = rect.height;
    }

    viewport.root.setAttribute('data-orientation-rotated', 'true');
    viewport.root.setAttribute('data-enforced-orientation', activeRenditionOrientation);
    if (stageWidth > 0 && stageHeight > 0 && typeof viewport.root.style?.setProperty === 'function') {
      // Swap width and height so the 90deg-rotated stage fits inside #reader-viewport without clipping.
      viewport.root.style.setProperty('--fxl-rotated-width', `${stageHeight}px`);
      viewport.root.style.setProperty('--fxl-rotated-height', `${stageWidth}px`);
    }
  };

  const syncScreenOrientationLock = (): void => {
    const orientationApi =
      typeof screen !== 'undefined' && screen !== null && typeof screen === 'object'
        ? (screen as { orientation?: { lock?: (orientation: string) => Promise<void> | void; unlock?: () => void } })
            .orientation
        : undefined;
    if (!orientationApi) {
      return;
    }

    const desiredLock: 'landscape' | 'portrait' | null =
      !root.hidden && activeIsFixedLayout && activeRenditionOrientation !== 'auto'
        ? activeRenditionOrientation
        : null;

    if (desiredLock === null) {
      if (orientationLockRequested !== null) {
        orientationLockRequested = null;
        try {
          orientationApi.unlock?.();
        } catch {
          // Ignore unsupported orientation unlock errors.
        }
      }
      return;
    }

    if (orientationLockRequested !== desiredLock && typeof orientationApi.lock === 'function') {
      orientationLockRequested = desiredLock;
      try {
        void Promise.resolve(orientationApi.lock(desiredLock)).catch(() => undefined);
      } catch {
        // Fall back to CSS rotation when screen.orientation.lock is unsupported.
      }
    }
  };

  const syncOrientationHint = (): void => {
    syncScreenOrientationLock();
    syncRotatedViewportDimensions();
    if (
      root.hidden ||
      !activeIsFixedLayout ||
      orientationHintDismissed ||
      !isOrientationMismatch(activeRenditionOrientation)
    ) {
      orientationBanner.hidden = true;
      return;
    }
    orientationMessage.textContent =
      activeRenditionOrientation === 'landscape'
        ? 'This fixed-layout book is intended for landscape orientation. Rotate your device or widen the window for the best view.'
        : 'This fixed-layout book is intended for portrait orientation. Rotate your device or narrow the window for the best view.';
    orientationBanner.hidden = false;
  };

  orientationDismissButton.addEventListener('click', () => {
    orientationHintDismissed = true;
    orientationBanner.hidden = true;
    syncRotatedViewportDimensions();
    viewport.focus();
  });

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', () => {
      syncOrientationHint();
      syncActivePanelSheet();
    });
  }
  if (typeof ResizeObserver === 'function') {
    const viewportResizeObserver = new ResizeObserver(() => {
      syncRotatedViewportDimensions();
    });
    viewportResizeObserver.observe(viewport.root);
  }

  const selectionBar = document.createElement('div');
  selectionBar.id = 'highlight-selection-bar';
  selectionBar.className = 'highlight-selection-bar';
  selectionBar.setAttribute('role', 'region');
  selectionBar.setAttribute('aria-label', 'Highlight selection');
  selectionBar.hidden = true;

  const selectionBarText = document.createElement('p');
  selectionBarText.id = 'highlight-selection-bar-text';
  selectionBarText.className = 'highlight-selection-bar-text';

  const selectionBarActions = document.createElement('div');
  selectionBarActions.className = 'highlight-selection-bar-actions';

  const selectionSaveBtn = document.createElement('button');
  selectionSaveBtn.id = 'highlight-selection-save';
  selectionSaveBtn.type = 'button';
  selectionSaveBtn.className = 'button highlight-selection-bar-button';
  selectionSaveBtn.textContent = 'Highlight';

  const selectionNoteBtn = document.createElement('button');
  selectionNoteBtn.id = 'highlight-selection-note';
  selectionNoteBtn.type = 'button';
  selectionNoteBtn.className = 'button highlight-selection-bar-button';
  selectionNoteBtn.textContent = 'Add note';

  const selectionDismissBtn = document.createElement('button');
  selectionDismissBtn.id = 'highlight-selection-dismiss';
  selectionDismissBtn.type = 'button';
  selectionDismissBtn.className = 'button highlight-selection-bar-button';
  selectionDismissBtn.textContent = 'Dismiss';

  selectionSaveBtn.addEventListener('click', () => {
    callbacks.onQuickHighlight?.();
  });
  selectionNoteBtn.addEventListener('click', () => {
    callbacks.onOpenHighlightNoteComposer?.();
  });
  selectionDismissBtn.addEventListener('click', () => {
    callbacks.onClearHighlightSelection?.();
  });

  selectionBarActions.append(selectionSaveBtn, selectionNoteBtn, selectionDismissBtn);
  selectionBar.append(selectionBarText, selectionBarActions);

  const readAloudControlsBar = document.createElement('div');
  readAloudControlsBar.id = 'read-aloud-controls';
  readAloudControlsBar.className = 'read-aloud-bar';
  readAloudControlsBar.setAttribute('role', 'region');
  readAloudControlsBar.setAttribute('aria-label', 'Read aloud controls');
  readAloudControlsBar.hidden = true;

  const readAloudPlaybackGroup = document.createElement('div');
  readAloudPlaybackGroup.className = 'read-aloud-bar-group';
  readAloudPlaybackGroup.setAttribute('role', 'group');
  readAloudPlaybackGroup.setAttribute('aria-label', 'Sentence playback');

  const readAloudPrevBtn = document.createElement('button');
  readAloudPrevBtn.id = 'read-aloud-prev';
  readAloudPrevBtn.type = 'button';
  readAloudPrevBtn.className = 'button read-aloud-bar-button';
  readAloudPrevBtn.textContent = 'Previous sentence';
  readAloudPrevBtn.disabled = true;

  const readAloudNextBtn = document.createElement('button');
  readAloudNextBtn.id = 'read-aloud-next';
  readAloudNextBtn.type = 'button';
  readAloudNextBtn.className = 'button read-aloud-bar-button';
  readAloudNextBtn.textContent = 'Next sentence';
  readAloudNextBtn.disabled = true;

  const readAloudStopBtn = document.createElement('button');
  readAloudStopBtn.id = 'read-aloud-stop';
  readAloudStopBtn.type = 'button';
  readAloudStopBtn.className = 'button read-aloud-bar-button';
  readAloudStopBtn.textContent = 'Stop';
  readAloudStopBtn.disabled = true;

  readAloudPlaybackGroup.append(readAloudPrevBtn, readAloudNextBtn, readAloudStopBtn);

  const readAloudRateGroup = document.createElement('div');
  readAloudRateGroup.className = 'read-aloud-bar-field';

  const readAloudRateLabel = document.createElement('label');
  readAloudRateLabel.htmlFor = 'read-aloud-rate';
  readAloudRateLabel.className = 'read-aloud-bar-label';
  readAloudRateLabel.textContent = 'Speed';

  const readAloudRateSelect = document.createElement('select');
  readAloudRateSelect.id = 'read-aloud-rate';
  readAloudRateSelect.className = 'select-control read-aloud-bar-select';

  for (const preset of READ_ALOUD_RATE_PRESETS) {
    const option = document.createElement('option');
    option.value = String(preset);
    option.textContent = `${preset}×`;
    readAloudRateSelect.append(option);
  }
  readAloudRateSelect.value = String(readAloudRateValue);
  readAloudRateGroup.append(readAloudRateLabel, readAloudRateSelect);

  const readAloudVoiceGroup = document.createElement('div');
  readAloudVoiceGroup.className = 'read-aloud-bar-field';

  const readAloudVoiceLabel = document.createElement('label');
  readAloudVoiceLabel.htmlFor = 'read-aloud-voice';
  readAloudVoiceLabel.className = 'read-aloud-bar-label';
  readAloudVoiceLabel.textContent = 'Voice';

  const readAloudVoiceSelect = document.createElement('select');
  readAloudVoiceSelect.id = 'read-aloud-voice';
  readAloudVoiceSelect.className = 'select-control read-aloud-bar-select';

  const renderVoiceOptions = (
    voices: readonly ReadAloudVoiceOption[],
    selectedVoiceURI?: string,
  ): void => {
    readAloudSelectedVoiceURI = selectedVoiceURI;
    readAloudVoiceSelect.replaceChildren();
    const autoOption = document.createElement('option');
    autoOption.value = '';
    autoOption.textContent = 'Automatic (book language)';
    readAloudVoiceSelect.append(autoOption);

    let hasSelected = false;
    for (const voice of voices) {
      const option = document.createElement('option');
      option.value = voice.voiceURI;
      option.textContent = voice.lang ? `${voice.name} (${voice.lang})` : voice.name;
      readAloudVoiceSelect.append(option);
      if (selectedVoiceURI && voice.voiceURI === selectedVoiceURI) {
        hasSelected = true;
      }
    }
    readAloudVoiceSelect.value = hasSelected && selectedVoiceURI ? selectedVoiceURI : '';
  };

  renderVoiceOptions([], undefined);
  readAloudVoiceGroup.append(readAloudVoiceLabel, readAloudVoiceSelect);

  const readAloudHighlightGroup = document.createElement('div');
  readAloudHighlightGroup.className = 'read-aloud-bar-field';

  const readAloudHighlightLabel = document.createElement('label');
  readAloudHighlightLabel.htmlFor = 'read-aloud-highlight-style';
  readAloudHighlightLabel.className = 'read-aloud-bar-label';
  readAloudHighlightLabel.textContent = 'Highlight';

  const readAloudHighlightSelect = document.createElement('select');
  readAloudHighlightSelect.id = 'read-aloud-highlight-style';
  readAloudHighlightSelect.className = 'select-control read-aloud-bar-select';

  const highlightStyleOptions: ReadonlyArray<{ readonly value: ReadAloudHighlightStyle; readonly label: string }> = [
    { value: 'default', label: 'Default' },
    { value: 'blue', label: 'Blue' },
    { value: 'green', label: 'Green' },
    { value: 'none', label: 'Off' },
  ];
  for (const opt of highlightStyleOptions) {
    const option = document.createElement('option');
    option.value = opt.value;
    option.textContent = opt.label;
    readAloudHighlightSelect.append(option);
  }
  readAloudHighlightSelect.value = DEFAULT_READ_ALOUD_HIGHLIGHT_STYLE;
  readAloudHighlightGroup.append(readAloudHighlightLabel, readAloudHighlightSelect);

  const readAloudImagesGroup = document.createElement('label');
  readAloudImagesGroup.className = 'read-aloud-bar-field read-aloud-bar-checkbox';
  readAloudImagesGroup.htmlFor = 'read-aloud-announce-images';

  const readAloudImagesCheckbox = document.createElement('input');
  readAloudImagesCheckbox.id = 'read-aloud-announce-images';
  readAloudImagesCheckbox.type = 'checkbox';
  readAloudImagesCheckbox.checked = DEFAULT_READ_ALOUD_ANNOUNCE_IMAGES;

  const readAloudImagesLabelText = document.createElement('span');
  readAloudImagesLabelText.className = 'read-aloud-bar-label';
  readAloudImagesLabelText.textContent = 'Read image descriptions';

  readAloudImagesGroup.append(readAloudImagesCheckbox, readAloudImagesLabelText);

  readAloudControlsBar.append(
    readAloudPlaybackGroup,
    readAloudRateGroup,
    readAloudVoiceGroup,
    readAloudHighlightGroup,
    readAloudImagesGroup,
  );

  readAloudControlsBar.addEventListener('focusin', (event) => {
    const target = event.target as HTMLElement | null;
    if (target && target !== readAloudControlsBar && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  });

  const isTargetInsideReadAloudBar = (target: EventTarget | null): boolean =>
    typeof Node !== 'undefined' && target instanceof Node && readAloudControlsBar.contains(target);

  const syncReadAloudControlsVisibility = (restoreFocusIfHidingFocused: boolean): void => {
    const shouldShow = !root.hidden && readAloudState !== 'idle' && !readAloudControlsDismissed;
    const wasVisible = !readAloudControlsBar.hidden;
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const focusWasInside = activeEl !== null && isTargetInsideReadAloudBar(activeEl);

    readAloudControlsBar.hidden = !shouldShow;
    toolbar.setReadAloudControlsExpanded?.(shouldShow);
    if (shouldShow) {
      mobileChrome.showChrome();
    }

    const isIdle = readAloudState === 'idle';
    if (isIdle && focusWasInside && (activeEl === readAloudPrevBtn || activeEl === readAloudNextBtn || activeEl === readAloudStopBtn)) {
      toolbar.focusReadAloudToggle();
    }
    readAloudPrevBtn.disabled = isIdle;
    readAloudNextBtn.disabled = isIdle;
    readAloudStopBtn.disabled = isIdle;

    if (wasVisible && !shouldShow && focusWasInside && restoreFocusIfHidingFocused) {
      toolbar.focusReadAloudToggle();
    }
  };

  readAloudPrevBtn.addEventListener('click', () => {
    callbacks.onReadAloudPreviousSentence?.();
  });
  readAloudNextBtn.addEventListener('click', () => {
    callbacks.onReadAloudNextSentence?.();
  });
  readAloudStopBtn.addEventListener('click', () => {
    callbacks.onStopReadAloud?.();
  });
  readAloudRateSelect.addEventListener('change', () => {
    const parsed = Number.parseFloat(readAloudRateSelect.value);
    if (Number.isFinite(parsed)) {
      readAloudRateValue = parsed;
      callbacks.onReadAloudRateChange?.(parsed);
    }
  });
  readAloudVoiceSelect.addEventListener('change', () => {
    const nextURI = readAloudVoiceSelect.value.trim();
    readAloudSelectedVoiceURI = nextURI.length > 0 ? nextURI : undefined;
    callbacks.onReadAloudVoiceChange?.(readAloudSelectedVoiceURI);
  });
  readAloudHighlightSelect.addEventListener('change', () => {
    const value = readAloudHighlightSelect.value;
    const style: ReadAloudHighlightStyle =
      value === 'blue' || value === 'green' || value === 'none' ? value : 'default';
    callbacks.onReadAloudHighlightStyleChange?.(style);
  });
  readAloudImagesCheckbox.addEventListener('change', () => {
    callbacks.onReadAloudAnnounceImagesChange?.(readAloudImagesCheckbox.checked);
  });

  const isTargetInsideSelectionBar = (target: EventTarget | null): boolean => {
    if (target === null || typeof target !== 'object') {
      return false;
    }
    if (typeof Node !== 'undefined') {
      return target instanceof Node && selectionBar.contains(target);
    }
    return selectionBar.contains(target as Node);
  };

  const syncHighlightSelectionBar = (): void => {
    const wasVisible = !selectionBar.hidden;
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const focusWasInSelectionBar = isTargetInsideSelectionBar(activeEl);
    if (!activeHighlightSelection || root.hidden || isHighlightsOpen()) {
      selectionBar.hidden = true;
      if (!activeHighlightSelection || root.hidden) {
        selectionBarText.textContent = '';
      }
      if (wasVisible && focusWasInSelectionBar && !root.hidden) {
        viewport.focus();
      }
      return;
    }
    const preview =
      activeHighlightSelection.text.length > 100
        ? `${activeHighlightSelection.text.slice(0, 97).trimEnd()}…`
        : activeHighlightSelection.text;
    selectionBarText.textContent = `Selected: “${preview}”`;
    selectionBar.hidden = false;
    mobileChrome.showChrome();
  };

  const setHighlightSelection = (
    selection: HighlightSelection | null,
    options?: { readonly focusNote?: boolean },
  ): void => {
    activeHighlightSelection = selection;
    highlightsPanel.setSelection(selection, options);
    syncHighlightSelectionBar();
  };

  const handleContentTapZone = (action: ContentTapZoneAction): void => {
    if (
      root.hidden ||
      !currentSession ||
      !isPaginatedNavigation(currentSession) ||
      bottomSheet.isOpen() ||
      footnoteOpen ||
      externalLinkOpen ||
      illustrationOpen
    ) {
      return;
    }
    if (action === 'previous') {
      callbacks.onNavigatePrevious();
    } else if (action === 'next') {
      callbacks.onNavigateNext();
    } else if (action === 'toggle-chrome') {
      toggleChrome();
    }
  };

  // Fallback tap/swipe handler on #reader-viewport for taps outside the iframe content box
  let viewportPointerStart: { readonly x: number; readonly y: number; readonly time: number } | null = null;
  viewport.root.addEventListener('pointerdown', (rawEvent) => {
    const event = rawEvent as PointerEvent;
    if (event.pointerType === 'mouse' && event.button !== 0) {
      return;
    }
    viewportPointerStart = { x: event.clientX, y: event.clientY, time: Date.now() };
  });
  viewport.root.addEventListener('pointerup', (rawEvent) => {
    const event = rawEvent as PointerEvent;
    if (!viewportPointerStart) {
      return;
    }
    const start = viewportPointerStart;
    viewportPointerStart = null;
    if (
      root.hidden ||
      !currentSession ||
      !isPaginatedNavigation(currentSession) ||
      bottomSheet.isOpen() ||
      footnoteOpen ||
      externalLinkOpen ||
      illustrationOpen
    ) {
      return;
    }
    const target = event.target as Element | null;
    if (
      target &&
      typeof target.closest === 'function' &&
      target.closest('a, button, input, select, textarea, summary, details, [role="button"], [role="link"]')
    ) {
      return;
    }
    const sel = typeof window !== 'undefined' ? window.getSelection?.() : null;
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
      return;
    }
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);
    const isRtl = currentSession.pageProgressionDirection === 'rtl';

    if (absDx >= 48 && absDx > absDy * 1.5 && Date.now() - start.time <= 1000) {
      if (dx < 0) {
        handleContentTapZone(isRtl ? 'previous' : 'next');
      } else {
        handleContentTapZone(isRtl ? 'next' : 'previous');
      }
      return;
    }
    if (absDx <= 12 && absDy <= 12 && Date.now() - start.time <= 500) {
      const rect = viewport.root.getBoundingClientRect();
      if (rect.width <= 0) {
        return;
      }
      const ratio = (event.clientX - rect.left) / rect.width;
      if (ratio < 1 / 3) {
        handleContentTapZone(isRtl ? 'next' : 'previous');
      } else if (ratio > 2 / 3) {
        handleContentTapZone(isRtl ? 'previous' : 'next');
      } else {
        handleContentTapZone('toggle-chrome');
      }
    }
  });

  root.append(
    toolbar.root,
    orientationBanner,
    chromeToggleButton,
    readAloudControlsBar,
    selectionBar,
    readerBody,
    toolbar.footer,
    toolbar.floatingBar,
    footnoteDialog.root,
    externalLinkDialog.root,
    illustrationDialog.root,
    bottomSheet.backdrop,
    bottomSheet.root,
  );

  const clearDeferredSessionTasks = (): void => {
    if (deferredRenderTimer !== null) {
      clearTimeout(deferredRenderTimer);
      deferredRenderTimer = null;
    }
    if (deferredTocTimer !== null) {
      clearTimeout(deferredTocTimer);
      deferredTocTimer = null;
    }
    if (deferredRenderHiddenEl) {
      deferredRenderHiddenEl.el.style.display = deferredRenderHiddenEl.prevDisplay;
      deferredRenderHiddenEl = null;
    }
  };

  const syncTocLocation = (session: BookSession, position: BookPosition): void => {
    const activeHref = findActiveTocHref(session.toc, session.sections, position, selectedTocHref);
    if (selectedTocHref !== null && activeHref !== selectedTocHref) {
      selectedTocHref = null;
    }
    if (tocDirty) {
      return;
    }
    syncActiveTocItem(tocPanel.list, activeHref);
  };

  const ensureTocRendered = (session: BookSession): void => {
    if (!tocDirty) {
      return;
    }
    tocDirty = false;
    if (deferredTocTimer !== null) {
      clearTimeout(deferredTocTimer);
      deferredTocTimer = null;
    }
    renderTocList(tocPanel.list, session.toc, (item) => {
      callbacks.onSelectTocItem(item);
    });
    syncTocLocation(session, session.currentPosition());
  };

  const syncHeadings = (session: BookSession, activeHeadingIndex: number | null = null): void => {
    headingsDirty = false;
    const headings = session.getHeadings?.() ?? [];
    tocPanel.setHeadings(headings, activeHeadingIndex);
  };

  const openPagesTab = (): void => {
    if (root.hidden) {
      return;
    }
    setTocOpen(true);
    tocPanel.setActiveTab('pages');
    tocPanel.focusPageJumpInput();
  };

  const updateSectionControls = (session: BookSession, position: BookPosition): void => {
    attachActiveRendererChromeListeners();
    const paginated = isPaginatedNavigation(session);
    if (lastTrackedPosition && lastTrackedPosition.paginated !== paginated) {
      suppressSessionRestoreAutoHideUntil = 0;
    }
    const currFraction =
      typeof position.sectionFraction === 'number' && Number.isFinite(position.sectionFraction)
        ? position.sectionFraction
        : 0;
    const now = Date.now();
    const suppressAutoHide =
      now < suppressRelocateAutoHideUntil || now < suppressSessionRestoreAutoHideUntil;
    if (!suppressAutoHide && lastTrackedPosition && paginated && lastTrackedPosition.paginated) {
      if (
        position.sectionIndex > lastTrackedPosition.sectionIndex ||
        (position.sectionIndex === lastTrackedPosition.sectionIndex &&
          currFraction > lastTrackedPosition.fraction + 0.005)
      ) {
        mobileChrome.handlePaginatedAdvance('forward');
      } else if (
        position.sectionIndex < lastTrackedPosition.sectionIndex ||
        (position.sectionIndex === lastTrackedPosition.sectionIndex &&
          currFraction < lastTrackedPosition.fraction - 0.005)
      ) {
        mobileChrome.handlePaginatedAdvance('backward');
      }
    }
    lastTrackedPosition = {
      sectionIndex: position.sectionIndex,
      fraction: currFraction,
      paginated,
    };

    const total = session.sections.length;
    const current = position.sectionIndex + 1;
    toolbar.updateNavigationState({
      currentSection: current,
      totalSections: total,
      paginated,
      atFirstSection: position.sectionIndex <= 0,
      atLastSection: position.sectionIndex >= total - 1,
      ...(position.atStart !== undefined ? { atStart: position.atStart } : {}),
      ...(position.atEnd !== undefined ? { atEnd: position.atEnd } : {}),
    });
    syncTocLocation(session, position);
    syncChromeVisibility();
    if (tocOpen) {
      syncHeadings(session);
    } else {
      headingsDirty = true;
    }
  };

  const attachHeadingToToolbar = (): void => {
    if (reparentedHeading) {
      return;
    }
    const headingEl =
      typeof document !== 'undefined' && typeof document.getElementById === 'function'
        ? document.getElementById('page-heading')
        : null;
    if (headingEl && headingEl.parentNode === mainEl) {
      reparentedHeading = {
        el: headingEl,
        originalParent: mainEl,
        nextSibling: headingEl.nextSibling ?? null,
      };
      toolbar.attachTitleElement?.(headingEl);
    }
  };

  const restoreHeadingToMain = (): void => {
    if (!reparentedHeading) {
      return;
    }
    const { el, originalParent, nextSibling } = reparentedHeading;
    reparentedHeading = null;
    if (typeof originalParent.insertBefore === 'function' && nextSibling && nextSibling.parentNode === originalParent) {
      originalParent.insertBefore(el, nextSibling);
    } else if (typeof originalParent.insertBefore === 'function' && originalParent.firstChild) {
      originalParent.insertBefore(el, originalParent.firstChild);
    } else if (typeof (originalParent as HTMLElement).append === 'function') {
      (originalParent as HTMLElement).append(el);
    }
  };

  const showSession = (session: BookSession): void => {
    const showToken = ++sessionShowToken;
    clearDeferredSessionTasks();
    currentSession = session;
    headingsDirty = true;
    tocDirty = true;
    selectedTocHref = null;
    toolbar.closeMoreMenu();
    closeExternalLink();
    closeFootnote();
    closeIllustration();
    restoreModalBackgroundInert();
    setTocOpen(false);
    setSettingsOpen(false);
    setSearchOpen(false);
    setNotesOpen(false);
    setWhosWhoOpen(false);
    setHighlightSelection(null);
    searchPanel.clear();
    whosWhoPanel.clear();
    attachHeadingToToolbar();
    mainEl.classList.add('is-reading');
    root.hidden = false;
    chromeHidden = false;
    syncChromeVisibility();
    activeIsFixedLayout = !session.supportsLayoutSwitching && session.currentLayout() === 'paginated';
    activeRenditionOrientation = session.renditionOrientation;
    orientationHintDismissed = false;
    toolbar.setLayoutValue(session.currentLayout());
    toolbar.setLayoutDisabled(!session.supportsLayoutSwitching);
    toolbar.setZoomVisible(activeIsFixedLayout);
    toolbar.setZoomValue(activeIsFixedLayout ? session.getZoom() : DEFAULT_FIXED_LAYOUT_ZOOM);
    toolbar.setSettingsDisabled(false);
    readAloudState = 'idle';
    readAloudControlsDismissed = false;
    toolbar.setReadAloudState('idle');
    syncReadAloudControlsVisibility(false);
    syncOrientationHint();
    typographyPanel.setTypographyDisabled(!session.supportsTypography);
    typographyPanel.setValues(session.currentTypography());
    tocPanel.setPageList(session.pageList ?? []);
    tocPanel.setActiveTab('contents');
    lastTrackedPosition = null;
    suppressRelocateAutoHideUntil = 0;
    suppressSessionRestoreAutoHideUntil = Date.now() + POST_REVEAL_HIDE_SUPPRESSION_MS;
    mobileChrome.resetForSession();
    attachActiveRendererChromeListeners(true);
    updateSectionControls(session, session.currentPosition());
    const activeRendererEl =
      'firstElementChild' in viewport.root
        ? (viewport.root.firstElementChild as (HTMLElement & { render?: () => void }) | null)
        : null;
    if (typeof activeRendererEl?.render === 'function') {
      if (typeof setTimeout === 'function') {
        const prevDisplay = activeRendererEl.style ? activeRendererEl.style.display : '';
        if (activeRendererEl.style) {
          activeRendererEl.style.display = 'none';
          deferredRenderHiddenEl = { el: activeRendererEl, prevDisplay };
        }
        deferredRenderTimer = setTimeout(() => {
          deferredRenderTimer = null;
          if (deferredRenderHiddenEl?.el === activeRendererEl) {
            deferredRenderHiddenEl = null;
          }
          if (activeRendererEl.style) {
            activeRendererEl.style.display = prevDisplay;
          }
          if (showToken === sessionShowToken && currentSession === session && !root.hidden) {
            activeRendererEl.render?.();
          }
        }, 0);
      } else {
        activeRendererEl.render();
      }
    }
    if (typeof setTimeout === 'function') {
      deferredTocTimer = setTimeout(() => {
        deferredTocTimer = null;
        if (showToken === sessionShowToken && currentSession === session && !root.hidden) {
          ensureTocRendered(session);
        }
      }, 0);
    } else {
      ensureTocRendered(session);
    }
    viewport.focus();
  };

  const resetForLibrary = (): void => {
    sessionShowToken += 1;
    clearDeferredSessionTasks();
    currentSession = null;
    headingsDirty = false;
    tocDirty = false;
    selectedTocHref = null;
    activeIsFixedLayout = false;
    activeRenditionOrientation = 'auto';
    orientationHintDismissed = false;
    orientationBanner.hidden = true;
    orientationMessage.textContent = '';
    clearRotatedViewportStage();
    syncScreenOrientationLock();
    toolbar.closeMoreMenu();
    restoreHeadingToMain();
    closeExternalLink();
    closeFootnote();
    closeIllustration();
    restoreModalBackgroundInert();
    setTocOpen(false);
    setSettingsOpen(false);
    setSearchOpen(false);
    setNotesOpen(false);
    setWhosWhoOpen(false);
    setHighlightSelection(null);
    searchPanel.clear();
    notesPanel.clear();
    whosWhoPanel.clear();
    toolbar.setBookmarked(false);
    historyBackVisible = false;
    toolbar.setHistoryBackVisible?.(false);
    toolbar.setZoomVisible(false);
    toolbar.setZoomValue(DEFAULT_FIXED_LAYOUT_ZOOM);
    tocPanel.clear();
    readAloudState = 'idle';
    readAloudControlsDismissed = false;
    toolbar.setReadAloudState('idle');
    readAloudControlsBar.hidden = true;
    toolbar.setReadAloudControlsExpanded?.(false);
    mainEl.classList.remove('is-reading');
    detachRendererListeners?.();
    detachRendererListeners = null;
    attachedRendererEl = null;
    lastTrackedPosition = null;
    suppressRelocateAutoHideUntil = 0;
    suppressSessionRestoreAutoHideUntil = 0;
    mobileChrome.resetForSession();
    chromeHidden = false;
    syncChromeVisibility();
    root.hidden = true;
  };

  let getActiveSession: (() => BookSession | null) | null = null;

  const handleContentKeydown = (event: KeyboardEvent): void => {
    const activeSession = getActiveSession?.() ?? null;
    if (!activeSession || root.hidden || event.defaultPrevented) {
      return;
    }
    if (toolbar.isMoreMenuOpen() && event.key === 'Escape') {
      event.preventDefault();
      toolbar.closeMoreMenu({ restoreFocus: true });
      return;
    }
    if (illustrationOpen && event.key === 'Escape') {
      event.preventDefault();
      closeIllustration({ restoreFocus: true });
      callbacks.onDiscardIllustration?.();
      return;
    }
    if (externalLinkOpen && event.key === 'Escape') {
      event.preventDefault();
      closeExternalLink({ restoreFocus: true });
      return;
    }
    if (footnoteOpen && event.key === 'Escape') {
      event.preventDefault();
      closeFootnote({ restoreFocus: true });
      return;
    }
    if (footnoteOpen || externalLinkOpen || illustrationOpen) {
      return;
    }
    if (isHighlightsOpen() && highlightsPanel.isEditingNote() && event.key === 'Escape') {
      event.preventDefault();
      highlightsPanel.cancelEditing({ restoreFocus: true });
      return;
    }
    if (whosWhoOpen && whosWhoPanel.isEditing() && event.key === 'Escape') {
      event.preventDefault();
      whosWhoPanel.cancelEditing({ restoreFocus: true });
      return;
    }
    if (!readAloudControlsBar.hidden && event.key === 'Escape' && isTargetInsideReadAloudBar(event.target)) {
      event.preventDefault();
      readAloudControlsDismissed = true;
      readAloudControlsBar.hidden = true;
      toolbar.setReadAloudControlsExpanded?.(false);
      toolbar.focusReadAloudControlsToggle?.();
      return;
    }
    const isFocusInSelectionBar =
      !selectionBar.hidden &&
      !bottomSheet.isOpen() &&
      (isTargetInsideSelectionBar(event.target) ||
        isTargetInsideSelectionBar(typeof document !== 'undefined' ? document.activeElement : null));
    if (
      activeHighlightSelection !== null &&
      event.key === 'Escape' &&
      (isHighlightsOpen() || isFocusInSelectionBar)
    ) {
      event.preventDefault();
      callbacks.onClearHighlightSelection?.();
      return;
    }
    if (whosWhoOpen && event.key === 'Escape') {
      event.preventDefault();
      setWhosWhoOpen(false, { restoreFocus: true });
      return;
    }
    if (notesOpen && event.key === 'Escape') {
      event.preventDefault();
      setNotesOpen(false, { restoreFocus: true });
      return;
    }
    if (searchOpen && event.key === 'Escape') {
      event.preventDefault();
      setSearchOpen(false, { restoreFocus: true });
      return;
    }
    if (settingsOpen && event.key === 'Escape') {
      event.preventDefault();
      setSettingsOpen(false, { restoreFocus: true });
      return;
    }
    if (tocOpen && event.key === 'Escape') {
      event.preventDefault();
      setTocOpen(false, { restoreFocus: true });
      return;
    }
    if (activeHighlightSelection !== null && event.key === 'Escape') {
      event.preventDefault();
      callbacks.onClearHighlightSelection?.();
      return;
    }
    if (isChromeCurrentlyHidden() && event.key === 'Escape') {
      event.preventDefault();
      setChromeHidden(false, true);
      if (!chromeToggleButton.hidden) {
        chromeToggleButton.focus();
      } else {
        toolbar.focusTocToggle();
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      setSearchOpen(true);
      return;
    }
    if (
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      event.code === 'KeyB' &&
      !isFormControlTarget(event.target)
    ) {
      event.preventDefault();
      if (event.shiftKey) {
        if (isBookmarksOpen()) {
          setNotesOpen(false, { restoreFocus: true });
        } else {
          setNotesOpen(true, { tab: 'bookmarks', focusHeading: true });
        }
      } else {
        callbacks.onToggleBookmark?.();
      }
      return;
    }
    if (
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      event.code === 'KeyH' &&
      !isFormControlTarget(event.target)
    ) {
      event.preventDefault();
      if (event.shiftKey) {
        if (isHighlightsOpen()) {
          setNotesOpen(false, { restoreFocus: true });
        } else {
          setNotesOpen(true, { tab: 'highlights', focusHeading: true });
        }
      } else {
        callbacks.onQuickHighlight?.();
      }
      return;
    }
    if (
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      (event.code === 'BracketRight' || event.code === 'BracketLeft') &&
      !isFormControlTarget(event.target)
    ) {
      event.preventDefault();
      callbacks.onNavigateHeading?.(event.code === 'BracketRight' ? 'next' : 'previous');
      return;
    }
    if (
      historyBackVisible &&
      callbacks.onHistoryBack &&
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      event.key === 'ArrowLeft' &&
      !isFormControlTarget(event.target)
    ) {
      event.preventDefault();
      callbacks.onHistoryBack();
      return;
    }
    if (
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      event.code === 'KeyG' &&
      !isFormControlTarget(event.target)
    ) {
      event.preventDefault();
      callbacks.onOpenPageJumpShortcut?.();
      return;
    }
    if (
      event.altKey &&
      event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      event.code === 'KeyW' &&
      !isFormControlTarget(event.target)
    ) {
      event.preventDefault();
      const nextOpen = !whosWhoOpen;
      setWhosWhoOpen(nextOpen, { restoreFocus: !nextOpen });
      return;
    }
    if (!isPaginatedNavigation(activeSession)) {
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    if (
      isFormControlTarget(event.target) ||
      isTargetInsideReadAloudBar(event.target) ||
      toolbar.isMoreMenuOpen() ||
      toolbar.containsTarget(event.target) ||
      tocPanel.containsTarget(event.target) ||
      typographyPanel.containsTarget(event.target) ||
      searchPanel.containsTarget(event.target) ||
      notesPanel.containsTarget(event.target) ||
      whosWhoPanel.containsTarget(event.target) ||
      footnoteDialog.containsTarget(event.target) ||
      externalLinkDialog.containsTarget(event.target) ||
      illustrationDialog.containsTarget(event.target) ||
      bottomSheet.isOpen()
    ) {
      return;
    }

    const isRtl = activeSession.pageProgressionDirection === 'rtl';
    if (event.key === 'PageDown' || event.key === (isRtl ? 'ArrowLeft' : 'ArrowRight')) {
      event.preventDefault();
      callbacks.onNavigateNext();
    } else if (event.key === 'PageUp' || event.key === (isRtl ? 'ArrowRight' : 'ArrowLeft')) {
      event.preventDefault();
      callbacks.onNavigatePrevious();
    }
  };

  const bindKeyboardShortcuts = (resolveActiveSession: () => BookSession | null): void => {
    getActiveSession = resolveActiveSession;
    document.addEventListener('keydown', handleContentKeydown);
  };

  return {
    root,
    toolbar,
    tocPanel,
    typographyPanel,
    searchPanel,
    notesPanel,
    bookmarksPanel,
    highlightsPanel,
    whosWhoPanel,
    viewport,
    footnoteDialog,
    externalLinkDialog,
    illustrationDialog,
    bottomSheet,
    isHidden: () => root.hidden,
    setHidden(hidden: boolean): void {
      root.hidden = hidden;
      syncChromeVisibility();
      syncHighlightSelectionBar();
    },
    isChromeHidden: () => chromeHidden,
    setChromeHidden: (hidden: boolean) => setChromeHidden(hidden, true),
    toggleChrome,
    handleContentTapZone,
    isTocOpen: () => tocOpen,
    setTocOpen,
    toggleToc(): void {
      setTocOpen(!tocOpen);
    },
    openPagesTab,
    syncHeadings,
    isSettingsOpen: () => settingsOpen,
    setSettingsOpen,
    toggleSettings(): void {
      setSettingsOpen(!settingsOpen);
    },
    isSearchOpen: () => searchOpen,
    setSearchOpen,
    toggleSearch(): void {
      setSearchOpen(!searchOpen);
    },
    isNotesOpen: () => notesOpen,
    setNotesOpen,
    toggleNotes(): void {
      setNotesOpen(!notesOpen);
    },
    isBookmarksOpen,
    setBookmarksOpen,
    toggleBookmarks(): void {
      setBookmarksOpen(!isBookmarksOpen());
    },
    setBookmarked(bookmarked: boolean): void {
      toolbar.setBookmarked(bookmarked);
    },
    isHighlightsOpen,
    setHighlightsOpen,
    toggleHighlights(): void {
      setHighlightsOpen(!isHighlightsOpen());
    },
    isWhosWhoOpen: () => whosWhoOpen,
    setWhosWhoOpen,
    toggleWhosWho(): void {
      setWhosWhoOpen(!whosWhoOpen);
    },
    setHighlightSelection,
    isFootnoteOpen: () => footnoteOpen,
    showFootnote,
    closeFootnote,
    isExternalLinkOpen: () => externalLinkOpen,
    showExternalLink,
    closeExternalLink,
    isIllustrationOpen: () => illustrationOpen,
    showIllustration,
    closeIllustration,
    setTypographyValues(typography: ReadingTypography): void {
      typographyPanel.setValues(typography);
    },
    setThemeValue(theme: ReadingTheme): void {
      typographyPanel.setThemeValue(theme);
    },
    setAiSettings(state: AiSettingsViewState): void {
      typographyPanel.setAiSettings(state);
    },
    setIllustrationSettings(state: IllustrationSettingsViewState): void {
      typographyPanel.setIllustrationSettings?.(state);
    },
    setIllustrateSceneEnabled(enabled: boolean): void {
      toolbar.setIllustrateSceneEnabled?.(enabled);
    },
    setIllustrateSceneBusy(busy: boolean): void {
      toolbar.setIllustrateSceneBusy?.(busy);
    },
    setSavedIllustrations(illustrations: readonly StoredSceneIllustration[]): void {
      whosWhoPanel.setIllustrations?.(illustrations);
    },
    focusSavedIllustration(illustrationId?: string): boolean {
      if (!whosWhoOpen) {
        return false;
      }
      return whosWhoPanel.focusIllustration?.(illustrationId) ?? false;
    },
    setZoomValue(zoom: FixedLayoutZoom): void {
      toolbar.setZoomValue(zoom);
    },
    setReadAloudState(state: ReadAloudState): void {
      readAloudState = state;
      if (state === 'idle') {
        readAloudControlsDismissed = false;
      }
      toolbar.setReadAloudState(state);
      syncReadAloudControlsVisibility(true);
    },
    setReadAloudRate(rate: number): void {
      readAloudRateValue = rate;
      readAloudRateSelect.value = String(rate);
    },
    setReadAloudVoices(voices: readonly ReadAloudVoiceOption[], selectedVoiceURI?: string): void {
      renderVoiceOptions(voices, selectedVoiceURI ?? readAloudSelectedVoiceURI);
    },
    setReadAloudAnnounceImages(announceImages: boolean): void {
      readAloudImagesCheckbox.checked = announceImages;
    },
    setReadAloudHighlightStyle(style: ReadAloudHighlightStyle): void {
      readAloudHighlightSelect.value = style;
    },
    setPoliteAnnouncementsSuppressed(suppressed: boolean): void {
      orientationBanner.setAttribute('aria-live', suppressed ? 'off' : 'polite');
      searchPanel.setPoliteAnnouncementsSuppressed?.(suppressed);
      typographyPanel.setPoliteAnnouncementsSuppressed?.(suppressed);
      whosWhoPanel.setPoliteAnnouncementsSuppressed?.(suppressed);
    },
    setHistoryBackVisible(visible: boolean): void {
      historyBackVisible = visible;
      toolbar.setHistoryBackVisible?.(visible);
    },
    setSelectedTocHref(href: string | null): void {
      selectedTocHref = href;
    },
    syncTocLocation,
    updateSectionControls,
    showSession,
    resetForLibrary,
    closeTocIfNarrow(): void {
      if (isNarrowViewport()) {
        setTocOpen(false);
      }
    },
    closeSearchIfNarrow(): void {
      if (isNarrowViewport()) {
        setSearchOpen(false, { preserveHighlights: true });
      }
    },
    closeBookmarksIfNarrow(): void {
      if (isNarrowViewport()) {
        setBookmarksOpen(false);
      }
    },
    closeHighlightsIfNarrow(): void {
      if (isNarrowViewport()) {
        setHighlightsOpen(false);
      }
    },
    closeWhosWhoIfNarrow(): void {
      if (isNarrowViewport()) {
        setWhosWhoOpen(false);
      }
    },
    handleContentKeydown,
    bindKeyboardShortcuts,
  };
}
