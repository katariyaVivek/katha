import {
  DEFAULT_LOCAL_AI_HOST,
  DEFAULT_LOCAL_AI_PORT,
  DEFAULT_TEXT_AI_PROVIDER,
  getTextAiProviderDisplayName,
  normalizeLocalAiHost,
  normalizeLocalAiPort,
  normalizeTextAiModel,
  normalizeTextAiProvider,
  providerRequiresApiKey,
  resolveApiKeyForOrigin,
  validateAndNormalizeCustomBaseUrl,
  type LocalAiHost,
  type TextAiModelSuggestion,
} from '../ai/text-provider-catalog';
import {
  buildAiRelationCorrectionKey,
  EMPTY_AI_BOOK_CORRECTIONS,
  type AiBookCorrections,
} from '../ai/corrections-types';
import type { RecordedAiFixture } from '../ai/fixture-provider';
import {
  DEFAULT_IMAGE_MODEL,
  DEFAULT_IMAGE_PROVIDER,
  DEFAULT_SCENE_ILLUSTRATION_SIZE,
  getImageProviderDisplayName,
  normalizeImageProvider,
  normalizeSelectableImageModel,
  type ImageModelOption,
  type ImageProvider,
  type ImageProviderId,
  type SceneIllustrationMimeType,
  type SelectableImageProviderId,
} from '../ai/image-types';
import type {
  AiProvider,
  AiStoryAnalysisRequest,
  AiStoryAnalysisResponse,
  SelectableAiProviderId,
} from '../ai/types';
import { appTitle } from '../app';
import {
  createStoryAnalysisRunner,
  isStoryAnalysisCancelledError,
  type StoryAnalysisRunResult,
} from '../analysis/analysis-runner';
import type { DetectMatterOptions } from '../analysis/matter';
import type { StoryTimeline } from '../analysis/timeline';
import type { AnalysisQuotationInput, StoryAnalysisResult } from '../analysis/types';
import type {
  CharacterAppearanceLocation,
  WhosWhoCharacter,
  WhosWhoCharacterRelation,
  WhosWhoFamilyLink,
  WhosWhoFamilyTree,
} from '../analysis/whos-who';
import {
  createBookRenderer,
  DEFAULT_READING_TYPOGRAPHY,
  EPUB_ARCHIVE_LIMITS,
  MalformedXhtmlError,
  parseAllowedExternalAnchorUri,
  UnsafeEpubArchiveError,
  type BookHeading,
  type BookPosition,
  type BookSentence,
  type BookSession,
  type CharacterNameActivation,
  type ExternalLinkActivation,
  type HighlightSelection,
  type HighlightSentenceStep,
  type PageListItem,
  type ReadAloudHighlightStyle,
  type ReadingLayout,
  type ReadingTheme,
  type ReadingTypography,
  type SearchMatch,
  type TocItem,
} from '../renderer';
import {
  AI_CORRECTIONS_LIMITS,
  ANALYSIS_CACHE_VERSION,
  buildAnnotationsFilename,
  createIndexedDbLibraryStore,
  createReadingPositionStore,
  DEFAULT_READ_ALOUD_ANNOUNCE_IMAGES,
  DEFAULT_READ_ALOUD_HIGHLIGHT_STYLE,
  DEFAULT_READ_ALOUD_RATE,
  downloadMarkdownFile,
  extractHrefFragment,
  formatAnnotationsMarkdown,
  LibraryStorageError,
  loadExplicitLayoutPreference,
  loadMediaOverlayFragment as loadStoredMediaOverlayFragment,
  loadReadingPreferences,
  maskApiKey,
  MAX_ANALYSIS_CACHE_ENTRIES_PER_BOOK,
  normalizeMediaOverlayFragment,
  removeMediaOverlayFragment,
  saveMediaOverlayFragment as saveStoredMediaOverlayFragment,
  saveReadingPreferences,
  type LibraryStore,
  type ReadingPositionStore,
  type StoredAiSettings,
  type StoredBookmark,
  type StoredBookMetadata,
  type StoredBookRecord,
  type StoredHighlight,
  type StoredIllustrationSettings,
  type StoredReadingPosition,
  type StoredSceneIllustration,
} from '../storage';
import { createReadAloudMediaSession } from '../speech/media-session';
import { createReadAloudController } from '../speech/read-aloud';
import { APP_UPDATED_MESSAGE, isAppUpdatedError, lazyImport, redactSecret } from './lazy-import';
import { createLibraryView } from './library-view';
import { createReaderView, isPaginatedNavigation } from './reader-view';
import { createStatusRegion, type StatusAnnouncementOptions } from './status-region';
import { findPageListItem } from './toc-panel';
import type { AiKeyTestViewState } from './typography-panel';
import type { AppearanceKind, WhosWhoAiFallbackReason } from './whos-who-panel';

function getRequiredElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required element #${id}`);
  }
  return el as T;
}

export interface AppControllerOptions {
  readonly store?: LibraryStore;
  readonly positionStore?: ReadingPositionStore;
  readonly imageProvider?: ImageProvider;
  readonly aiProviderFactory?: (settings: StoredAiSettings) => AiProvider | null;
}

interface GlobalWithAiTestFixtures {
  __KATHA_AI_TEST_FIXTURES__?:
    | readonly RecordedAiFixture[]
    | ((request: AiStoryAnalysisRequest, requestKey: string) => readonly RecordedAiFixture[]);
}

export type PageTurnDirection = 'next' | 'previous';

const THEME_LABELS: Readonly<Record<ReadingTheme, string>> = {
  light: 'Light',
  sepia: 'Sepia',
  dark: 'Dark',
  'high-contrast': 'High contrast',
};

export function resolveEffectiveTheme(explicitTheme?: ReadingTheme): ReadingTheme {
  if (explicitTheme !== undefined) {
    return explicitTheme;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const prefersMoreContrast = window.matchMedia('(prefers-contrast: more)').matches;
    if (prefersDark && prefersMoreContrast) {
      return 'high-contrast';
    }
    if (prefersDark) {
      return 'dark';
    }
  }
  return 'light';
}

function applyShellTheme(theme: ReadingTheme | undefined): void {
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  if (!root) {
    return;
  }
  if (theme !== undefined) {
    root.setAttribute('data-theme', theme);
  } else {
    root.removeAttribute('data-theme');
  }
}

export function formatSectionAnnouncement(
  session: Pick<BookSession, 'sections'>,
  position: BookPosition,
): string {
  const total = session.sections.length;
  const current = position.sectionIndex + 1;
  const rawTitle = session.sections[position.sectionIndex]?.title;
  const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
  return title.length > 0 ? `Section ${current} of ${total}: ${title}` : `Section ${current} of ${total}`;
}

export function formatPageTurnAnnouncement(
  session: Pick<BookSession, 'sections'>,
  position: BookPosition,
  direction?: PageTurnDirection,
): string {
  const total = session.sections.length;
  const current = position.sectionIndex + 1;
  const sectionLabel = `Section ${current} of ${total}`;
  const fraction = position.sectionFraction;
  const base =
    typeof fraction === 'number' && Number.isFinite(fraction)
      ? (() => {
          const percent = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
          return percent === 0 ? `${sectionLabel}, start of section` : `${sectionLabel}, ${percent}%`;
        })()
      : sectionLabel;
  if (direction === 'next') {
    return `Next page, ${base}`;
  }
  if (direction === 'previous') {
    return `Previous page, ${base}`;
  }
  return base;
}

export function initKathaApp(options?: AppControllerOptions): void {
  const store = options?.store ?? createIndexedDbLibraryStore();
  const positionStore = options?.positionStore ?? createReadingPositionStore(store);

  const mainEl = getRequiredElement<HTMLElement>('app');
  const skipLink = getRequiredElement<HTMLAnchorElement>('skip-link');

  let activeSession: BookSession | null = null;
  let activeBookId: string | null = null;
  let lastNavigatedFragment: { sectionIndex: number; fragment: string } | null = null;
  const bookmarkMediaOverlayFragments = new Map<string, string>();
  let lastSectionIndex: number | null = null;
  let lastSectionFraction: number | null = null;
  let lastCharacterOffset: number | null = null;
  let lastPositionSnapshot: BookPosition | null = null;
  let navigationHistory: BookPosition[] = [];
  let isRestoringHistory = false;
  let isExplicitJump = false;
  let isSequentialNavigation = false;
  let lastStatusMessage = '';
  let openRequestToken = 0;
  let pendingBookSave: Promise<void> | null = null;
  let searchRequestToken = 0;
  let readAloudRequestToken = 0;
  let readAloudNavigatingSection = false;
  let unsubscribeMediaOverlay: (() => void) | null = null;
  let lastMediaOverlayFragment: { bookId: string | null; sectionIndex: number; fragment: string } | null = null;
  let activeSearchAbort: AbortController | null = null;
  const initialPrefs = loadReadingPreferences();
  let preferredLayout: ReadingLayout = initialPrefs.layout;
  let explicitLayoutPreference: ReadingLayout | undefined = loadExplicitLayoutPreference();
  let preferredTypography: ReadingTypography = {
    fontFamily: initialPrefs.fontFamily,
    fontSize: initialPrefs.fontSize,
    lineHeight: initialPrefs.lineHeight,
    margins: initialPrefs.margins,
    ...(initialPrefs.keepJustified ? { keepJustified: true } : {}),
  };
  let preferredTheme: ReadingTheme | undefined = initialPrefs.theme;
  let preferredReadAloudRate: number = initialPrefs.readAloudRate ?? DEFAULT_READ_ALOUD_RATE;
  let preferredReadAloudVoiceURI: string | undefined = initialPrefs.readAloudVoiceURI;
  let currentAiSettings: StoredAiSettings | null = null;
  let selectedAiProvider: SelectableAiProviderId = DEFAULT_TEXT_AI_PROVIDER;
  let selectedAiModel: string = normalizeTextAiModel(DEFAULT_TEXT_AI_PROVIDER, undefined);
  let selectedLocalAiHost: LocalAiHost = DEFAULT_LOCAL_AI_HOST;
  let selectedLocalAiPort: number = DEFAULT_LOCAL_AI_PORT;
  let selectedCustomAiBaseUrl: string = '';
  let currentIllustrationSettings: StoredIllustrationSettings | null = null;
  let selectedImageProvider: SelectableImageProviderId = DEFAULT_IMAGE_PROVIDER;
  let selectedImageModel: string = DEFAULT_IMAGE_MODEL;
  let currentIllustrations: StoredSceneIllustration[] = [];
  let lastRenderedIllustrations: readonly StoredSceneIllustration[] | null = null;
  let activeIllustrationDraft: {
    readonly savedId?: string;
    readonly bookId: string;
    readonly sectionIndex: number;
    readonly sectionTitle: string;
    readonly characterOffset: number;
    readonly cfi?: string;
    readonly passage: string;
    readonly promptUsed: string;
    readonly provider: ImageProviderId;
    readonly model: string;
    readonly mimeType: SceneIllustrationMimeType;
    readonly imageBytes: Uint8Array;
    readonly createdAt?: number;
  } | null = null;
  let illustrationRequestToken = 0;
  let preferredReadAloudAnnounceImages: boolean =
    initialPrefs.readAloudAnnounceImages ?? DEFAULT_READ_ALOUD_ANNOUNCE_IMAGES;
  let preferredReadAloudHighlightStyle: ReadAloudHighlightStyle =
    initialPrefs.readAloudHighlightStyle ?? DEFAULT_READ_ALOUD_HIGHLIGHT_STYLE;
  applyShellTheme(preferredTheme);
  let currentBooks: StoredBookMetadata[] = [];
  let currentBookmarks: StoredBookmark[] = [];
  let bookmarkMutationInFlight = false;
  let currentHighlights: StoredHighlight[] = [];
  let pendingHighlightSelection: HighlightSelection | null = null;
  let highlightMutationInFlight = false;
  const analysisRunner = createStoryAnalysisRunner();
  const analysisResultCache = new Map<string, StoryAnalysisRunResult>();
  let currentWhosWhoCharacters: WhosWhoCharacter[] = [];
  let activeWhosWhoCharacterId: string | null = null;
  let lastWhosWhoPositionKey: string | null = null;
  let whosWhoRequestToken = 0;
  let whosWhoIdleCancel: (() => void) | null = null;
  let inFlightWhosWhoPromise: Promise<readonly WhosWhoCharacter[]> | null = null;
  let inFlightWhosWhoKey: string | null = null;
  let aiRequestCount = 0;
  let aiFallbackReason: WhosWhoAiFallbackReason = 'none';
  let aiHasEarlierNotes = false;
  let aiAnalysisAbortController: AbortController | null = null;
  const aiChapterMemoryCache = new Map<string, { requestKey: string; response: AiStoryAnalysisResponse }>();
  const setAiChapterMemoryCacheEntry = (
    cacheKey: string,
    entry: { requestKey: string; response: AiStoryAnalysisResponse },
  ): void => {
    if (aiChapterMemoryCache.has(cacheKey)) {
      aiChapterMemoryCache.delete(cacheKey);
    } else if (aiChapterMemoryCache.size >= MAX_ANALYSIS_CACHE_ENTRIES_PER_BOOK) {
      const oldestKey = aiChapterMemoryCache.keys().next().value;
      if (oldestKey !== undefined) {
        aiChapterMemoryCache.delete(oldestKey);
      }
    }
    aiChapterMemoryCache.set(cacheKey, entry);
  };
  let currentBookCorrectionsBookId: string | null = null;
  let currentBookCorrections: AiBookCorrections = EMPTY_AI_BOOK_CORRECTIONS;
  let lastWhosWhoRuleResult: StoryAnalysisResult | null = null;
  let lastWhosWhoAiResponses: readonly AiStoryAnalysisResponse[] = [];
  let lastWhosWhoPrefixText = '';
  let lastWhosWhoPrefixSections: readonly string[] = [];
  let lastWhosWhoMatterOptions: DetectMatterOptions | undefined;
  let lastWhosWhoQuotations: readonly AnalysisQuotationInput[] = [];
  let pendingUndo: {
    readonly record: StoredBookRecord;
    readonly savedPosition: StoredReadingPosition | null;
    readonly savedBookmarks: readonly StoredBookmark[];
    readonly savedHighlights: readonly StoredHighlight[];
  } | null = null;

  const status = createStatusRegion({
    onUndo: () => {
      void undoLastRemoval();
    },
  });

  const clearPendingUndo = (): void => {
    pendingUndo = null;
    status.hideUndoAction();
  };

  const markOpenStart = (): void => {
    if (typeof performance === 'undefined' || typeof performance.mark !== 'function') {
      return;
    }
    try {
      performance.clearMarks('katha:open-start');
      performance.clearMarks('katha:first-page-rendered');
      performance.clearMeasures('katha:open-to-first-page');
      performance.mark('katha:open-start');
    } catch {
      // Ignore performance API errors in restricted environments
    }
  };

  const markFirstPageRendered = (requestToken: number): void => {
    if (typeof performance === 'undefined' || typeof performance.mark !== 'function') {
      return;
    }
    const emit = (): void => {
      if (requestToken !== openRequestToken) {
        return;
      }
      try {
        performance.mark('katha:first-page-rendered');
        if (typeof performance.measure === 'function') {
          performance.measure('katha:open-to-first-page', 'katha:open-start', 'katha:first-page-rendered');
        }
      } catch {
        // Ignore if start mark was cleared
      }
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        emit();
      });
    } else {
      emit();
    }
  };

  const announceStatus = (message: string, options?: StatusAnnouncementOptions): void => {
    pendingUndo = null;
    lastStatusMessage = message;
    status.announceStatus(message, undefined, options);
  };

  const announceError = (message: string): void => {
    pendingUndo = null;
    lastStatusMessage = '';
    status.announceError(message);
  };

  const reloadApp = (): void => {
    if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
      window.location.reload();
    }
  };

  const announceAppUpdated = (): void => {
    pendingUndo = null;
    lastStatusMessage = APP_UPDATED_MESSAGE;
    status.announceStatus(
      APP_UPDATED_MESSAGE,
      {
        label: 'Reload',
        ariaLabel: 'Reload Katha to finish updating',
        onClick: reloadApp,
      },
      { userAction: true },
    );
  };

  const syncTrackedPosition = (position: BookPosition): void => {
    lastSectionIndex = position.sectionIndex;
    lastSectionFraction =
      typeof position.sectionFraction === 'number' && Number.isFinite(position.sectionFraction)
        ? position.sectionFraction
        : null;
    lastCharacterOffset = position.characterOffset;
    lastPositionSnapshot = { ...position };
  };

  const resetTrackedPosition = (): void => {
    lastSectionIndex = null;
    lastSectionFraction = null;
    lastCharacterOffset = null;
    lastPositionSnapshot = null;
  };

  const MAX_NAVIGATION_HISTORY = 50;

  const isSameHistoryPosition = (a: BookPosition, b: BookPosition): boolean =>
    a.sectionIndex === b.sectionIndex &&
    a.characterOffset === b.characterOffset &&
    (a.cfi ?? '') === (b.cfi ?? '');

  const pushNavigationHistory = (position: BookPosition | null | undefined): void => {
    if (!position || isRestoringHistory) {
      return;
    }
    const prev = navigationHistory[navigationHistory.length - 1];
    if (prev && isSameHistoryPosition(prev, position)) {
      return;
    }
    navigationHistory.push({ ...position });
    if (navigationHistory.length > MAX_NAVIGATION_HISTORY) {
      navigationHistory.shift();
    }
    readerView.setHistoryBackVisible?.(navigationHistory.length > 0);
  };

  const clearNavigationHistory = (): void => {
    navigationHistory = [];
    readerView.setHistoryBackVisible?.(false);
  };

  const saveMediaOverlayFragment = (bookId: string | null, sectionIndex: number, fragment: string): void => {
    const safeFragment = normalizeMediaOverlayFragment(fragment);
    if (!safeFragment) {
      return;
    }
    lastMediaOverlayFragment = { bookId, sectionIndex, fragment: safeFragment };
    saveStoredMediaOverlayFragment(bookId, sectionIndex, safeFragment);
  };

  const loadMediaOverlayFragment = (
    bookId: string | null,
    sectionIndex: number,
  ): string | undefined => {
    if (
      lastMediaOverlayFragment &&
      lastMediaOverlayFragment.bookId === bookId &&
      lastMediaOverlayFragment.sectionIndex === sectionIndex
    ) {
      return lastMediaOverlayFragment.fragment;
    }
    return loadStoredMediaOverlayFragment(bookId, sectionIndex);
  };

  const libraryView = createLibraryView({
    onFileSelected: (file) => {
      void handleIncomingFile(file);
    },
    onReadBook: (bookId) => {
      void openStoredBook(bookId);
    },
    onRemoveBook: (book) => {
      void removeStoredBook(book);
    },
  });

  const applyTypographyUpdate = (update: Partial<ReadingTypography>, announcement: string): void => {
    const saved = saveReadingPreferences(update);
    preferredTypography = {
      fontFamily: saved.fontFamily,
      fontSize: saved.fontSize,
      lineHeight: saved.lineHeight,
      margins: saved.margins,
      ...(saved.keepJustified ? { keepJustified: true } : {}),
    };
    readerView.setTypographyValues(preferredTypography);
    if (!activeSession || !activeSession.supportsTypography) {
      return;
    }
    activeSession.setTypography(preferredTypography);
    announceStatus(announcement);
  };

  const formatTypographyAnnouncement = (update: Partial<ReadingTypography>): string => {
    if (update.fontFamily !== undefined) {
      const labels: Record<ReadingTypography['fontFamily'], string> = {
        publisher: 'Publisher',
        serif: 'Serif',
        'sans-serif': 'Sans-serif',
        monospace: 'Monospace',
      };
      return `Font set to ${labels[update.fontFamily]}.`;
    }
    if (update.fontSize !== undefined) {
      return `Font size set to ${update.fontSize}%.`;
    }
    if (update.lineHeight !== undefined) {
      const labels: Record<ReadingTypography['lineHeight'], string> = {
        compact: 'Compact',
        normal: 'Normal',
        relaxed: 'Relaxed',
        wide: 'Wide',
      };
      return `Line spacing set to ${labels[update.lineHeight]}.`;
    }
    if (update.margins !== undefined) {
      const labels: Record<ReadingTypography['margins'], string> = {
        narrow: 'Narrow',
        normal: 'Normal',
        wide: 'Wide',
      };
      return `Margins set to ${labels[update.margins]}.`;
    }
    if (update.keepJustified !== undefined) {
      return update.keepJustified
        ? 'Justified text kept on small screens.'
        : 'Left-aligned text enabled on small screens.';
    }
    return 'Updated reading settings.';
  };

  const applyThemeUpdate = (theme: ReadingTheme): void => {
    const saved = saveReadingPreferences({ theme });
    preferredTheme = saved.theme;
    applyShellTheme(preferredTheme);
    readerView.setThemeValue(resolveEffectiveTheme(preferredTheme));
    activeSession?.setTheme(preferredTheme);
    announceStatus(`Theme set to ${THEME_LABELS[theme]}.`);
  };

  const resetReadingSettings = (): void => {
    const saved = saveReadingPreferences({
      ...DEFAULT_READING_TYPOGRAPHY,
      keepJustified: false,
      theme: undefined,
    });
    preferredTypography = {
      fontFamily: saved.fontFamily,
      fontSize: saved.fontSize,
      lineHeight: saved.lineHeight,
      margins: saved.margins,
      ...(saved.keepJustified ? { keepJustified: true } : {}),
    };
    preferredTheme = saved.theme;
    applyShellTheme(preferredTheme);
    readerView.setTypographyValues(preferredTypography);
    readerView.setThemeValue(resolveEffectiveTheme(preferredTheme));
    if (activeSession) {
      if (activeSession.supportsTypography) {
        activeSession.setTypography(preferredTypography);
      }
      activeSession.setTheme(preferredTheme);
      announceStatus('Reset reading settings to defaults.');
    }
  };

  const readerView = createReaderView(
    mainEl,
    preferredLayout,
    {
      onBackToLibrary: () => {
        stopReadAloud();
        const previousId = activeBookId ?? undefined;
        const flushTime = Date.now();
        const savePromise = flushActivePosition(flushTime);
        activeBookId = null;
        lastNavigatedFragment = null;
        // Synchronously clear activeBookId in localStorage, then persist to IDB after position flush
        void savePromise.then(() => positionStore.setActiveBook(null, Math.max(Date.now(), flushTime + 1)));
        void positionStore.setActiveBook(null, Math.max(Date.now(), flushTime + 1));
        void showLibraryView(previousId).then((shown) => {
          if (shown) {
            announceStatus('Returned to library.');
          }
        });
      },
      onHistoryBack: () => {
        void handleHistoryBack();
      },
      onLayoutChange: (nextLayout) => {
        stopReadAloud();
        preferredLayout = saveReadingPreferences({ layout: nextLayout }).layout;
        explicitLayoutPreference = preferredLayout;
        if (!activeSession || !activeSession.supportsLayoutSwitching) {
          return;
        }
        activeSession.setLayout(preferredLayout);
        const position = activeSession.currentPosition();
        readerView.updateSectionControls(activeSession, position);
        syncTrackedPosition(position);
        announceStatus(preferredLayout === 'paginated' ? 'Switched to paginated mode.' : 'Switched to scrolled mode.');
      },
      onZoomChange: (nextZoom) => {
        if (!activeSession || activeSession.supportsLayoutSwitching || activeSession.currentLayout() !== 'paginated') {
          return;
        }
        activeSession.setZoom(nextZoom);
        const appliedZoom = activeSession.getZoom();
        readerView.setZoomValue(appliedZoom);
        const announcement =
          appliedZoom === 'fit-page'
            ? 'Page zoom reset to fit page.'
            : appliedZoom === 'fit-width'
              ? 'Page zoom set to fit width.'
              : `Page zoom set to ${Math.round(appliedZoom * 100)}%.`;
        announceStatus(announcement);
      },
      onTypographyChange: (update) => {
        applyTypographyUpdate(update, formatTypographyAnnouncement(update));
      },
      onThemeChange: (theme) => {
        applyThemeUpdate(theme);
      },
      onTypographyReset: () => {
        resetReadingSettings();
      },
      onChromeVisibilityChange: (hidden) => {
        announceStatus(
          hidden
            ? 'Reader controls hidden. Activate Show controls or press Escape to show them.'
            : 'Reader controls shown.',
        );
      },
      onSaveAiKey: (apiKey) => {
        void handleSaveAiKey(apiKey);
      },
      onRemoveAiKey: () => {
        void handleRemoveAiKey();
      },
      onToggleAiEnabled: (enabled) => {
        void handleToggleAiEnabled(enabled);
      },
      onSelectAiProvider: (provider) => {
        void handleSelectAiProvider(provider);
      },
      onSelectAiModel: (model) => {
        void handleSelectAiModel(model);
      },
      onChangeLocalAiConfig: (config) => {
        void handleChangeLocalAiConfig(config);
      },
      onSaveCustomAiUrl: (baseUrl) => {
        void handleSaveCustomAiUrl(baseUrl);
      },
      onAcknowledgeCustomAiOrigin: (origin, acknowledged) => {
        void handleAcknowledgeCustomAiOrigin(origin, acknowledged);
      },
      onTestAiKey: () => {
        void handleTestAiKey();
      },
      onSaveIllustrationKey: (apiKey) => {
        void handleSaveIllustrationKey(apiKey);
      },
      onRemoveIllustrationKey: () => {
        void handleRemoveIllustrationKey();
      },
      onToggleIllustrationsEnabled: (enabled) => {
        void handleToggleIllustrationsEnabled(enabled);
      },
      onSelectIllustrationProvider: (provider) => {
        void handleSelectIllustrationProvider(provider);
      },
      onSelectIllustrationModel: (model) => {
        void handleSelectIllustrationModel(model);
      },
      onTestIllustrationKey: () => {
        void handleTestIllustrationKey();
      },
      onAppUpdated: () => {
        announceAppUpdated();
      },
      onReloadApp: () => {
        reloadApp();
      },
      onIllustrateScene: () => {
        void handleIllustrateScene();
      },
      onIllustrateSceneDisabled: (message) => {
        announceStatus(message, { userAction: true });
      },
      onSaveIllustration: (altText) => {
        void handleSaveIllustration(altText);
      },
      onDiscardIllustration: () => {
        handleDiscardIllustration();
      },
      onDeleteIllustration: () => {
        void handleDeleteActiveIllustration();
      },
      onSelectSavedIllustration: (illustration) => {
        handleSelectSavedIllustration(illustration);
      },
      onRemoveSavedIllustration: (illustration) => {
        void handleRemoveSavedIllustration(illustration);
      },
      onNavigatePrevious: () => {
        navigatePrevious();
      },
      onNavigateNext: () => {
        navigateNext();
      },
      onSelectTocItem: (item) => {
        void handleSelectTocItem(item);
      },
      onSelectHeading: (heading) => {
        void handleSelectHeading(heading);
      },
      onNavigateHeading: (direction) => {
        void handleNavigateHeading(direction);
      },
      onSelectPageListItem: (item) => {
        void handleSelectPageListItem(item);
      },
      onJumpToPageQuery: (query) => {
        void handleJumpToPageQuery(query);
      },
      onOpenPageJumpShortcut: () => {
        handleOpenPageJumpShortcut();
      },
      onGoToFootnote: (href) => {
        void handleGoToFootnote(href);
      },
      onConfirmExternalLink: (link) => {
        handleConfirmExternalLink(link);
      },
      onSearchSubmit: (query) => {
        void handleSearchSubmit(query);
      },
      onSearchClear: () => {
        cancelInFlightSearch();
        activeSession?.clearSearchHighlights();
      },
      onSearchClose: () => {
        cancelInFlightSearch();
        activeSession?.clearSearchHighlights();
      },
      onSelectSearchMatch: (match) => {
        void handleSelectSearchMatch(match);
      },
      onToggleBookmark: () => {
        void handleToggleBookmark();
      },
      onSelectBookmark: (bookmark) => {
        void handleSelectBookmark(bookmark);
      },
      onRemoveBookmark: (bookmark) => {
        void handleRemoveBookmark(bookmark);
      },
      onQuickHighlight: () => {
        void handleQuickHighlight();
      },
      onOpenHighlightNoteComposer: () => {
        handleOpenHighlightNoteComposer();
      },
      onSelectHighlightSentence: (step, extend) => {
        handleSelectHighlightSentence(step, extend);
      },
      onClearHighlightSelection: () => {
        handleClearHighlightSelection();
      },
      onSaveNewHighlight: (note) => {
        void handleSaveNewHighlight(note);
      },
      onSelectHighlight: (highlight) => {
        void handleSelectHighlight(highlight);
      },
      onSaveHighlightNote: (highlight, note) => {
        void handleSaveHighlightNote(highlight, note);
      },
      onRemoveHighlight: (highlight) => {
        void handleRemoveHighlight(highlight);
      },
      onExportNotes: () => {
        handleExportNotes();
      },
      onWhosWhoOpen: () => {
        handleWhosWhoOpen();
      },
      onWhosWhoClose: () => {
        handleWhosWhoClose();
      },
      onWhosWhoActiveCharacterChange: (characterId) => {
        activeWhosWhoCharacterId = characterId;
        syncActiveCharacterName();
      },
      onSelectCharacterAppearance: (character, kind, location) => {
        void handleSelectCharacterAppearance(character, kind, location);
      },
      onSelectCharacterRelation: (character, relation) => {
        void handleSelectCharacterRelation(character, relation);
      },
      onCorrectAiDescription: (character, description) => {
        void handleCorrectAiDescription(character, description);
      },
      onRemoveAiDescription: (character) => {
        void handleRemoveAiDescription(character);
      },
      onRenameAiCharacter: (character, newName) => {
        void handleRenameAiCharacter(character, newName);
      },
      onRemoveAiCharacter: (character) => {
        void handleRemoveAiCharacter(character);
      },
      onUndoAiMerge: (character) => {
        void handleUndoAiMerge(character);
      },
      onEditAiRelation: (character, relation, nextLabel) => {
        void handleEditAiRelation(character, relation, nextLabel);
      },
      onRemoveAiRelation: (character, relation) => {
        void handleRemoveAiRelation(character, relation);
      },
      onEditAiFamilyLink: (link, nextLabel) => {
        void handleEditAiFamilyLink(link, nextLabel);
      },
      onRemoveAiFamilyLink: (link) => {
        void handleRemoveAiFamilyLink(link);
      },
      onSelectWhosWhoPassage: (description, location, characterId) => {
        void handleSelectWhosWhoPassage(description, location, characterId);
      },
      onToggleReadAloud: () => {
        void handleToggleReadAloud();
      },
      onStopReadAloud: () => {
        handleStopReadAloud();
      },
      onReadAloudPreviousSentence: () => {
        void handleReadAloudPreviousSentence();
      },
      onReadAloudNextSentence: () => {
        void handleReadAloudNextSentence();
      },
      onReadAloudRateChange: (rate) => {
        handleReadAloudRateChange(rate);
      },
      onReadAloudVoiceChange: (voiceURI) => {
        handleReadAloudVoiceChange(voiceURI);
      },
      onReadAloudAnnounceImagesChange: (announceImages) => {
        handleReadAloudAnnounceImagesChange(announceImages);
      },
      onReadAloudHighlightStyleChange: (style) => {
        handleReadAloudHighlightStyleChange(style);
      },
    },
    preferredTypography,
    resolveEffectiveTheme(preferredTheme),
  );

  mainEl.replaceChildren(...status.elements, libraryView.root, readerView.root);

  const syncReadAloudMediaMetadata = (session: BookSession | null, sectionIndex?: number): void => {
    if (!session) {
      readAloudMediaSession.setMetadata(null);
      return;
    }
    const idx = sectionIndex ?? session.currentPosition().sectionIndex;
    const sectionTitle = session.sections[idx]?.title?.trim();
    const artist = session.metadata.authors.filter((a) => a.trim().length > 0).join(', ');
    readAloudMediaSession.setMetadata({
      title: sectionTitle && sectionTitle.length > 0 ? sectionTitle : session.metadata.title,
      ...(artist.length > 0 ? { artist } : {}),
      album: session.metadata.title,
    });
  };

  const isMediaOverlaySession = (session: BookSession | null): boolean =>
    Boolean(session?.hasMediaOverlays && session.mediaOverlay);

  const isMediaOverlayPlaying = (session: BookSession | null): boolean =>
    Boolean(isMediaOverlaySession(session) && session!.mediaOverlay!.getSnapshot().state === 'playing');

  const getActiveReadAloudState = (): 'idle' | 'playing' | 'paused' => {
    if (isMediaOverlaySession(activeSession)) {
      return activeSession!.mediaOverlay!.getSnapshot().state;
    }
    return readAloud.getState();
  };

  const readAloudMediaSession = createReadAloudMediaSession({
    onPlay: () => {
      if (!activeSession) {
        return;
      }
      const state = getActiveReadAloudState();
      if (state === 'paused') {
        if (isMediaOverlaySession(activeSession)) {
          activeSession.mediaOverlay!.resume();
        } else {
          readAloud.resume();
        }
      } else if (state === 'idle') {
        void handleToggleReadAloud();
      }
    },
    onPause: () => {
      if (getActiveReadAloudState() === 'playing') {
        if (isMediaOverlaySession(activeSession)) {
          activeSession!.mediaOverlay!.pause();
        } else {
          readAloud.pause();
        }
        announceStatus('Read aloud paused.');
      }
    },
    onPreviousSentence: () => {
      void handleReadAloudPreviousSentence();
    },
    onNextSentence: () => {
      void handleReadAloudNextSentence();
    },
    onStop: () => {
      handleStopReadAloud();
    },
  });

  const navigateReadAloudToSection = async (
    session: BookSession,
    targetSectionIndex: number,
    token: number,
  ): Promise<boolean> => {
    readAloudNavigatingSection = true;
    try {
      const nextPosition = await session.goToSection(targetSectionIndex);
      if (activeSession !== session || token !== readAloudRequestToken) {
        return false;
      }
      readerView.closeExternalLink();
      readerView.closeFootnote();
      setPendingHighlightSelection(null);
      readerView.updateSectionControls(session, nextPosition);
      syncTrackedPosition(nextPosition);
      if (activeBookId) {
        void positionStore.savePosition(activeBookId, nextPosition);
      }
      return true;
    } finally {
      readAloudNavigatingSection = false;
    }
  };

  type ReadAloudChapterContinuation = 'continued' | 'superseded' | 'exhausted';

  const continueReadAloudToNextChapter = async (
    fromSectionIndex?: number,
    options?: { readonly onlyWhilePlaying?: boolean },
  ): Promise<ReadAloudChapterContinuation> => {
    const session = activeSession;
    if (!session) {
      return 'superseded';
    }
    const onlyWhilePlaying = options?.onlyWhilePlaying === true;
    const token = ++readAloudRequestToken;
    const currentIdx =
      fromSectionIndex ??
      readAloud.getSnapshot().currentSentence?.sectionIndex ??
      session.currentPosition().sectionIndex;

    for (let nextIdx = currentIdx + 1; nextIdx < session.sections.length; nextIdx += 1) {
      const sectionInfo = session.sections[nextIdx];
      if (!sectionInfo || !sectionInfo.linear) {
        continue;
      }
      let nextSentences;
      try {
        nextSentences = await session.readSectionSentences(
          {
            sectionIndex: nextIdx,
            characterOffset: 0,
          },
          { announceImages: preferredReadAloudAnnounceImages },
        );
      } catch {
        if (activeSession !== session || token !== readAloudRequestToken) {
          return 'superseded';
        }
        continue;
      }
      if (activeSession !== session || token !== readAloudRequestToken) {
        return 'superseded';
      }
      const speakable = nextSentences.filter((s) => s.text.trim().length > 0);
      if (speakable.length === 0) {
        continue;
      }
      if (onlyWhilePlaying && readAloud.getState() !== 'playing') {
        return 'continued';
      }
      const navigated = await navigateReadAloudToSection(session, nextIdx, token);
      if (!navigated || activeSession !== session || token !== readAloudRequestToken) {
        return 'superseded';
      }
      if (onlyWhilePlaying && readAloud.getState() !== 'playing') {
        return 'continued';
      }
      return readAloud.play(speakable) ? 'continued' : 'exhausted';
    }

    return 'exhausted';
  };

  const stepReadAloudToPreviousChapter = async (): Promise<boolean> => {
    const session = activeSession;
    if (!session) {
      return false;
    }
    const token = ++readAloudRequestToken;
    const currentIdx =
      readAloud.getSnapshot().currentSentence?.sectionIndex ?? session.currentPosition().sectionIndex;

    for (let prevIdx = currentIdx - 1; prevIdx >= 0; prevIdx -= 1) {
      const sectionInfo = session.sections[prevIdx];
      if (!sectionInfo || !sectionInfo.linear) {
        continue;
      }
      let prevSentences;
      try {
        prevSentences = await session.readSectionSentences(
          {
            sectionIndex: prevIdx,
            characterOffset: 0,
          },
          { announceImages: preferredReadAloudAnnounceImages },
        );
      } catch {
        continue;
      }
      if (activeSession !== session || token !== readAloudRequestToken) {
        return false;
      }
      const speakable = prevSentences.filter((s) => s.text.trim().length > 0);
      if (speakable.length === 0) {
        continue;
      }
      const navigated = await navigateReadAloudToSection(session, prevIdx, token);
      if (!navigated || activeSession !== session || token !== readAloudRequestToken) {
        return false;
      }
      return readAloud.play(speakable, { startIndex: speakable.length - 1 });
    }

    return false;
  };

  const setPoliteAnnouncementsSuppressed = (suppressed: boolean): void => {
    status.setPoliteAnnouncementsSuppressed(suppressed);
    readerView.setPoliteAnnouncementsSuppressed?.(suppressed);
  };

  const readAloud = createReadAloudController({
    initialRate: preferredReadAloudRate,
    initialVoiceURI: preferredReadAloudVoiceURI,
    onStateChange: (snapshot) => {
      readerView.setReadAloudState(snapshot.state);
      setPoliteAnnouncementsSuppressed(snapshot.state === 'playing');
      readAloudMediaSession.setPlaybackState(
        snapshot.state === 'playing' ? 'playing' : snapshot.state === 'paused' ? 'paused' : 'none',
      );
      if (snapshot.state === 'playing' && snapshot.currentSentence !== null) {
        syncReadAloudMediaMetadata(activeSession, snapshot.currentSentence.sectionIndex);
        void activeSession?.highlightReadAloudSentence?.(snapshot.currentSentence)?.catch(() => {});
      } else {
        activeSession?.clearReadAloudHighlight?.();
      }
    },
    onWordBoundary: (sentence, boundary) => {
      activeSession?.highlightReadAloudWord?.(sentence, boundary);
    },
    onVoicesChange: (voices) => {
      readerView.setReadAloudVoices?.(voices, preferredReadAloudVoiceURI);
    },
    onSectionComplete: async (completedSectionIndex) =>
      (await continueReadAloudToNextChapter(completedSectionIndex, { onlyWhilePlaying: true })) !== 'exhausted',
    onComplete: () => {
      activeSession?.clearReadAloudHighlight?.();
      readAloudMediaSession.setPlaybackState('none');
      setPoliteAnnouncementsSuppressed(false);
      announceStatus('Finished reading book.');
    },
    onError: (message) => {
      activeSession?.clearReadAloudHighlight?.();
      readAloudMediaSession.setPlaybackState('none');
      setPoliteAnnouncementsSuppressed(false);
      announceError(message);
    },
  });

  readerView.setReadAloudRate?.(preferredReadAloudRate);
  readerView.setReadAloudVoices?.(readAloud.getVoices(), preferredReadAloudVoiceURI);
  readerView.setReadAloudAnnounceImages?.(preferredReadAloudAnnounceImages);
  readerView.setReadAloudHighlightStyle?.(preferredReadAloudHighlightStyle);

  const stopReadAloud = (): void => {
    readAloudRequestToken += 1;
    readAloud.stop();
    activeSession?.mediaOverlay?.stop();
    setPoliteAnnouncementsSuppressed(false);
  };

  const handleStopReadAloud = (): void => {
    if (getActiveReadAloudState() === 'idle') {
      return;
    }
    stopReadAloud();
    announceStatus('Read aloud stopped.');
  };

  const handleReadAloudNextSentence = async (): Promise<void> => {
    if (!activeSession || getActiveReadAloudState() === 'idle') {
      return;
    }
    if (isMediaOverlaySession(activeSession)) {
      activeSession.mediaOverlay!.nextPhrase();
      return;
    }
    if (readAloud.nextSentence()) {
      return;
    }
    const outcome = await continueReadAloudToNextChapter();
    if (outcome === 'exhausted' && readAloud.getState() !== 'idle') {
      stopReadAloud();
      announceStatus('Finished reading book.');
    }
  };

  const handleReadAloudPreviousSentence = async (): Promise<void> => {
    if (!activeSession || getActiveReadAloudState() === 'idle') {
      return;
    }
    if (isMediaOverlaySession(activeSession)) {
      activeSession.mediaOverlay!.previousPhrase();
      return;
    }
    if (readAloud.previousSentence()) {
      return;
    }
    await stepReadAloudToPreviousChapter();
  };

  const handleReadAloudRateChange = (nextRate: number): void => {
    const saved = saveReadingPreferences({ readAloudRate: nextRate });
    const applied = readAloud.setRate(saved.readAloudRate ?? DEFAULT_READ_ALOUD_RATE);
    preferredReadAloudRate = applied;
    activeSession?.mediaOverlay?.setRate(applied);
    readerView.setReadAloudRate?.(applied);
    announceStatus(`Read aloud speed set to ${applied}×.`);
  };

  const handleReadAloudVoiceChange = (nextVoiceURI: string | undefined): void => {
    const saved = saveReadingPreferences({ readAloudVoiceURI: nextVoiceURI });
    const applied = readAloud.setVoiceURI(saved.readAloudVoiceURI);
    preferredReadAloudVoiceURI = applied;
    activeSession?.mediaOverlay?.setVoiceURI?.(applied);
    const voices = readAloud.getVoices();
    readerView.setReadAloudVoices?.(voices, applied);
    if (applied) {
      const matched = voices.find((v) => v.voiceURI === applied);
      announceStatus(`Read aloud voice set to ${matched ? matched.name : applied}.`);
    } else {
      announceStatus('Read aloud voice set to automatic.');
    }
  };

  const handleReadAloudAnnounceImagesChange = (announceImages: boolean): void => {
    const saved = saveReadingPreferences({ readAloudAnnounceImages: announceImages });
    preferredReadAloudAnnounceImages =
      saved.readAloudAnnounceImages ?? DEFAULT_READ_ALOUD_ANNOUNCE_IMAGES;
    readerView.setReadAloudAnnounceImages?.(preferredReadAloudAnnounceImages);
    announceStatus(
      preferredReadAloudAnnounceImages
        ? 'Image descriptions will be read aloud.'
        : 'Image descriptions will be skipped during read aloud.',
    );
  };

  const handleReadAloudHighlightStyleChange = (style: ReadAloudHighlightStyle): void => {
    const saved = saveReadingPreferences({ readAloudHighlightStyle: style });
    preferredReadAloudHighlightStyle =
      saved.readAloudHighlightStyle ?? DEFAULT_READ_ALOUD_HIGHLIGHT_STYLE;
    readerView.setReadAloudHighlightStyle?.(preferredReadAloudHighlightStyle);
    activeSession?.setReadAloudHighlightStyle?.(preferredReadAloudHighlightStyle);
    const label =
      preferredReadAloudHighlightStyle === 'none'
        ? 'off'
        : preferredReadAloudHighlightStyle;
    announceStatus(`Read aloud highlight set to ${label}.`);
  };

  const resolveReadAloudStartIndex = (
    sentences: readonly BookSentence[],
    fromOffset: number,
  ): number => {
    if (sentences.length === 0) {
      return 0;
    }
    const from = Number.isFinite(fromOffset) ? Math.max(0, fromOffset) : 0;
    const matched = sentences.findIndex((sentence) =>
      sentence.kind === 'image' ? sentence.startOffset >= from : sentence.endOffset > from,
    );
    return matched === -1 ? sentences.length - 1 : matched;
  };

  const handleToggleReadAloud = async (): Promise<void> => {
    if (!activeSession) {
      return;
    }
    if (isMediaOverlaySession(activeSession)) {
      const overlay = activeSession.mediaOverlay!;
      const moState = overlay.getSnapshot().state;
      if (moState === 'playing') {
        overlay.pause();
        announceStatus('Read aloud paused.');
        return;
      }
      if (moState === 'paused') {
        overlay.resume();
        return;
      }
      const pos = activeSession.currentPosition();
      const targetFragment =
        lastNavigatedFragment && lastNavigatedFragment.sectionIndex === pos.sectionIndex
          ? lastNavigatedFragment.fragment
          : loadMediaOverlayFragment(activeBookId, pos.sectionIndex);
      lastNavigatedFragment = null;
      overlay.setRate(preferredReadAloudRate);
      overlay.setVoiceURI?.(preferredReadAloudVoiceURI);
      const started = await overlay.start(pos.sectionIndex, targetFragment);
      if (!started) {
        announceError('Could not start media overlay playback for this section.');
      }
      return;
    }

    const currentState = readAloud.getState();
    if (currentState === 'playing') {
      readAloud.pause();
      announceStatus('Read aloud paused.');
      return;
    }
    if (currentState === 'paused') {
      readAloud.resume();
      return;
    }
    if (!readAloud.isSupported) {
      announceError('Read aloud is not supported in this browser.');
      return;
    }

    const session = activeSession;
    const token = ++readAloudRequestToken;
    try {
      const startPosition = session.currentPosition();
      const sentences = await session.readSectionSentences(
        {
          sectionIndex: startPosition.sectionIndex,
          characterOffset: 0,
        },
        {
          announceImages: preferredReadAloudAnnounceImages,
        },
      );
      if (activeSession !== session || token !== readAloudRequestToken) {
        return;
      }
      const speakable = sentences.filter((sentence) => sentence.text.trim().length > 0);
      if (speakable.length === 0) {
        readAloud.play(speakable);
        return;
      }
      const startIndex = resolveReadAloudStartIndex(speakable, startPosition.characterOffset);
      readAloud.play(speakable, { startIndex });
    } catch {
      if (activeSession === session && token === readAloudRequestToken) {
        announceError('Could not start read aloud for this section.');
      }
    }
  };

  const flushActivePosition = (updatedAt?: number): Promise<void> => {
    if (!activeSession || !activeBookId) {
      return Promise.resolve();
    }
    try {
      return positionStore.savePosition(activeBookId, activeSession.currentPosition(), updatedAt);
    } catch {
      return Promise.resolve();
    }
  };

  const findBookmarkAtPosition = (
    bookmarks: readonly StoredBookmark[],
    position: BookPosition | null | undefined,
  ): StoredBookmark | null => {
    if (!position || bookmarks.length === 0) {
      return null;
    }
    const trimmedCfi = typeof position.cfi === 'string' ? position.cfi.trim() : '';
    if (trimmedCfi.length > 0) {
      const byCfi = bookmarks.find((bookmark) => bookmark.cfi === trimmedCfi);
      if (byCfi) {
        return byCfi;
      }
    }
    return (
      bookmarks.find(
        (bookmark) =>
          bookmark.sectionIndex === position.sectionIndex &&
          bookmark.characterOffset === position.characterOffset,
      ) ?? null
    );
  };

  const syncActiveBookmarkState = (position?: BookPosition | null): void => {
    const matched = findBookmarkAtPosition(currentBookmarks, position);
    readerView.setBookmarked(matched !== null);
    readerView.bookmarksPanel.setActiveBookmark(matched?.id ?? null);
  };

  const syncAnnotationsExportState = (): void => {
    const hasAnnotations = currentBookmarks.length > 0 || currentHighlights.length > 0;
    readerView.notesPanel?.setCanExport(hasAnnotations);
    readerView.bookmarksPanel.setCanExport?.(hasAnnotations);
    readerView.highlightsPanel?.setCanExport?.(hasAnnotations);
  };

  const renderBookmarksList = (position?: BookPosition | null): void => {
    const matched = findBookmarkAtPosition(currentBookmarks, position);
    readerView.setBookmarked(matched !== null);
    readerView.bookmarksPanel.setBookmarks(currentBookmarks, matched?.id ?? null);
    syncAnnotationsExportState();
  };

  const syncSessionHighlights = (session: BookSession): void => {
    session.setHighlights?.(
      currentHighlights.map((item) => ({
        id: item.id,
        cfi: item.cfi,
        sectionIndex: item.sectionIndex,
        hasNote: item.note.length > 0,
      })),
    );
  };

  const renderHighlightsList = (): void => {
    readerView.highlightsPanel?.setHighlights(currentHighlights);
    syncAnnotationsExportState();
    if (activeSession) {
      syncSessionHighlights(activeSession);
    }
  };

  const setPendingHighlightSelection = (selection: HighlightSelection | null): void => {
    pendingHighlightSelection = selection;
    readerView.setHighlightSelection?.(selection);
  };

  const cancelPendingWhosWhoIdle = (): void => {
    if (whosWhoIdleCancel) {
      whosWhoIdleCancel();
      whosWhoIdleCancel = null;
    }
  };

  const getWhosWhoCutoffOffset = (position: BookPosition): number => {
    if (
      typeof position.visibleEndOffset === 'number' &&
      Number.isFinite(position.visibleEndOffset) &&
      position.visibleEndOffset >= position.characterOffset
    ) {
      return Math.floor(position.visibleEndOffset);
    }
    return Math.max(0, Math.floor(position.characterOffset));
  };

  const isIllustrationAtOrBeforePosition = (
    target: { readonly sectionIndex: number; readonly characterOffset: number },
    position: BookPosition,
  ): boolean => {
    if (target.sectionIndex < position.sectionIndex) {
      return true;
    }
    if (target.sectionIndex > position.sectionIndex) {
      return false;
    }
    return target.characterOffset <= getWhosWhoCutoffOffset(position);
  };

  const areIllustrationListsEqual = (
    a: readonly StoredSceneIllustration[] | null,
    b: readonly StoredSceneIllustration[],
  ): boolean => {
    if (a === null || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) {
        return false;
      }
    }
    return true;
  };

  const syncSavedIllustrations = (
    position: BookPosition,
    syncOptions?: { readonly force?: boolean },
  ): void => {
    const visibleIllustrations = currentIllustrations.filter((illustration) =>
      isIllustrationAtOrBeforePosition(illustration, position),
    );
    if (!syncOptions?.force && areIllustrationListsEqual(lastRenderedIllustrations, visibleIllustrations)) {
      return;
    }
    lastRenderedIllustrations = visibleIllustrations;
    readerView.setSavedIllustrations?.(visibleIllustrations);
  };

  const isCustomOriginAcknowledged = (
    settings: StoredAiSettings | null,
    baseUrl: string,
  ): boolean => {
    const validated = validateAndNormalizeCustomBaseUrl(baseUrl);
    if (!validated.ok) {
      return false;
    }
    return settings?.customAcknowledgedOrigins?.includes(validated.origin) === true;
  };

  const getStoredAiKeyForProvider = (
    settings: StoredAiSettings | null,
    provider: SelectableAiProviderId,
    customBaseUrlOverride?: string,
  ): string | null => {
    if (!settings) {
      return null;
    }
    if (provider === 'custom') {
      const targetUrl = customBaseUrlOverride ?? settings.customBaseUrl ?? selectedCustomAiBaseUrl;
      return resolveApiKeyForOrigin(settings.customApiKeys, targetUrl);
    }
    const fromMap = settings.apiKeys?.[provider];
    if (typeof fromMap === 'string' && fromMap.trim().length > 0) {
      return fromMap.trim();
    }
    if (
      settings.provider === provider &&
      typeof settings.apiKey === 'string' &&
      settings.apiKey.trim().length > 0
    ) {
      return settings.apiKey.trim();
    }
    return null;
  };

  const getStoredAiModelForProvider = (
    settings: StoredAiSettings | null,
    provider: SelectableAiProviderId,
  ): string => {
    const fromMap = settings?.models?.[provider];
    if (typeof fromMap === 'string' && fromMap.trim().length > 0) {
      return normalizeTextAiModel(provider, fromMap);
    }
    if (
      settings?.provider === provider &&
      typeof settings.model === 'string' &&
      settings.model.trim().length > 0
    ) {
      return normalizeTextAiModel(provider, settings.model);
    }
    return normalizeTextAiModel(provider, undefined);
  };

  const isAiAssistanceActive = (): boolean => {
    if (currentAiSettings?.enabled !== true) {
      return false;
    }
    const provider = normalizeTextAiProvider(currentAiSettings.provider);
    if (provider === 'custom') {
      const customUrl = currentAiSettings.customBaseUrl ?? selectedCustomAiBaseUrl;
      return isCustomOriginAcknowledged(currentAiSettings, customUrl);
    }
    if (!providerRequiresApiKey(provider)) {
      return true;
    }
    return getStoredAiKeyForProvider(currentAiSettings, provider) !== null;
  };

  const getActiveAiPositionTag = (): string => {
    if (!isAiAssistanceActive() || !currentAiSettings) {
      return 'off';
    }
    const provider = normalizeTextAiProvider(currentAiSettings.provider);
    const model = getStoredAiModelForProvider(currentAiSettings, provider);
    if (provider === 'local') {
      const host = normalizeLocalAiHost(currentAiSettings.localHost ?? selectedLocalAiHost);
      const port = normalizeLocalAiPort(currentAiSettings.localPort ?? selectedLocalAiPort);
      return `${provider}:${host}:${port}:${model}`;
    }
    if (provider === 'custom') {
      const customUrl = currentAiSettings.customBaseUrl ?? selectedCustomAiBaseUrl;
      const validated = validateAndNormalizeCustomBaseUrl(customUrl);
      const customTag = validated.ok ? validated.normalizedBaseUrl : 'invalid';
      return `${provider}:${customTag}:${model}`;
    }
    return `${provider}:${model}`;
  };

  const cancelInFlightAiAnalysis = (): void => {
    if (aiAnalysisAbortController) {
      aiAnalysisAbortController.abort();
      aiAnalysisAbortController = null;
    }
  };

  const invalidateInFlightAiAnalysis = (): void => {
    cancelInFlightAiAnalysis();
    whosWhoRequestToken += 1;
    inFlightWhosWhoPromise = null;
    inFlightWhosWhoKey = null;
    lastWhosWhoPositionKey = null;
    aiFallbackReason = 'none';
    aiHasEarlierNotes = false;
  };

  let whosWhoAnalysisPromise:
    | Promise<
        [
          typeof import('../analysis/whos-who'),
          typeof import('../analysis/timeline'),
          typeof import('../analysis/chapters'),
        ]
      >
    | null = null;
  const loadWhosWhoAnalysis = () => {
    if (!whosWhoAnalysisPromise) {
      whosWhoAnalysisPromise = Promise.all([
        lazyImport(() => import('../analysis/whos-who')),
        lazyImport(() => import('../analysis/timeline')),
        lazyImport(() => import('../analysis/chapters')),
      ]).catch((err) => {
        whosWhoAnalysisPromise = null;
        throw err;
      });
    }
    return whosWhoAnalysisPromise;
  };

  let aiStoryModulesPromise:
    | Promise<
        [
          typeof import('../ai/text-providers'),
          typeof import('../ai/fixture-provider'),
          typeof import('../ai/story-refinement'),
          typeof import('../analysis/quotations'),
          typeof import('../analysis/matter'),
        ]
      >
    | null = null;
  const loadAiStoryModules = () => {
    if (!aiStoryModulesPromise) {
      aiStoryModulesPromise = Promise.all([
        lazyImport(() => import('../ai/text-providers')),
        lazyImport(() => import('../ai/fixture-provider')),
        lazyImport(() => import('../ai/story-refinement')),
        lazyImport(() => import('../analysis/quotations')),
        lazyImport(() => import('../analysis/matter')),
      ]).catch((err) => {
        aiStoryModulesPromise = null;
        throw err;
      });
    }
    return aiStoryModulesPromise;
  };

  let imageModulesPromise:
    | Promise<[typeof import('../ai/image-providers'), typeof import('../ai/scene-description')]>
    | null = null;
  const loadImageModules = () => {
    if (!imageModulesPromise) {
      imageModulesPromise = Promise.all([
        lazyImport(() => import('../ai/image-providers')),
        lazyImport(() => import('../ai/scene-description')),
      ]).catch((err) => {
        imageModulesPromise = null;
        throw err;
      });
    }
    return imageModulesPromise;
  };

  const resolveAiProvider = async (): Promise<{
    readonly provider: AiProvider | null;
    readonly fallback: WhosWhoAiFallbackReason;
  }> => {
    if (!isAiAssistanceActive() || !currentAiSettings) {
      return { provider: null, fallback: 'none' };
    }
    const provider = normalizeTextAiProvider(currentAiSettings.provider);
    const customBaseUrl = currentAiSettings.customBaseUrl ?? selectedCustomAiBaseUrl;
    const customValidated =
      provider === 'custom' ? validateAndNormalizeCustomBaseUrl(customBaseUrl) : null;
    const isLoopbackTarget =
      provider === 'local' || (provider === 'custom' && customValidated?.ok === true && customValidated.isLoopback);
    if (!isLoopbackTarget && typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { provider: null, fallback: 'offline' };
    }
    if (typeof options?.aiProviderFactory === 'function') {
      return { provider: options.aiProviderFactory(currentAiSettings), fallback: 'none' };
    }
    const [textProvidersMod, fixtureMod] = await loadAiStoryModules();
    const testFixtures = (globalThis as GlobalWithAiTestFixtures).__KATHA_AI_TEST_FIXTURES__;
    if (Array.isArray(testFixtures)) {
      return { provider: fixtureMod.createFixtureAiProvider(testFixtures), fallback: 'none' };
    }
    if (typeof testFixtures === 'function') {
      return {
        provider: {
          id: 'fixture',
          displayName: 'Recorded test fixture',
          suggestStoryAnalysis(request, requestOptions) {
            const requestKey = fixtureMod.computeAiRequestKey(request);
            const resolved = testFixtures(request, requestKey);
            return fixtureMod.createFixtureAiProvider(resolved).suggestStoryAnalysis(request, requestOptions);
          },
        },
        fallback: 'none',
      };
    }
    if (provider === 'custom') {
      if (!customValidated || !customValidated.ok) {
        return { provider: null, fallback: 'none' };
      }
      if (!isCustomOriginAcknowledged(currentAiSettings, customValidated.normalizedBaseUrl)) {
        return { provider: null, fallback: 'none' };
      }
    }
    const apiKey = getStoredAiKeyForProvider(currentAiSettings, provider, customBaseUrl);
    const model = getStoredAiModelForProvider(currentAiSettings, provider);
    const localHost = normalizeLocalAiHost(currentAiSettings.localHost ?? selectedLocalAiHost);
    const localPort = normalizeLocalAiPort(currentAiSettings.localPort ?? selectedLocalAiPort);
    return {
      provider: textProvidersMod.createTextAiProvider({
        provider,
        enabled: true,
        apiKey,
        model,
        localHost,
        localPort,
        ...(provider === 'custom' && customValidated?.ok
          ? {
              customBaseUrl: customValidated.normalizedBaseUrl,
              apiKeyOrigin: apiKey !== null ? customValidated.origin : null,
            }
          : {}),
      }),
      fallback: 'none',
    };
  };

  const loadBookCorrections = async (bookId: string | null): Promise<AiBookCorrections> => {
    if (!bookId) {
      currentBookCorrectionsBookId = null;
      currentBookCorrections = EMPTY_AI_BOOK_CORRECTIONS;
      return currentBookCorrections;
    }
    if (currentBookCorrectionsBookId === bookId) {
      return currentBookCorrections;
    }
    if (typeof store.getAiCorrections !== 'function') {
      currentBookCorrectionsBookId = bookId;
      currentBookCorrections = EMPTY_AI_BOOK_CORRECTIONS;
      return currentBookCorrections;
    }
    const stored = await store.getAiCorrections(bookId).catch(() => null);
    currentBookCorrectionsBookId = bookId;
    currentBookCorrections = stored
      ? {
          descriptions: stored.descriptions,
          removedCharacterIds: stored.removedCharacterIds,
          renamedCharacters: stored.renamedCharacters,
          undoneMergeIds: stored.undoneMergeIds,
          relations: stored.relations,
        }
      : EMPTY_AI_BOOK_CORRECTIONS;
    return currentBookCorrections;
  };

  const computeWhosWhoForPosition = (
    session: BookSession,
    bookId: string | null,
    position: BookPosition,
    computeOptions?: { readonly allowAi?: boolean },
  ): Promise<readonly WhosWhoCharacter[]> => {
    const cutoffOffset = getWhosWhoCutoffOffset(position);
    const allowAi = computeOptions?.allowAi ?? true;
    const aiEnabled = allowAi && isAiAssistanceActive();
    const aiModelTag = aiEnabled ? getActiveAiPositionTag() : 'off';
    const positionKey = `${bookId ?? 'ephemeral'}:${position.sectionIndex}:${cutoffOffset}:ai=${aiModelTag}`;

    if (lastWhosWhoPositionKey === positionKey && inFlightWhosWhoPromise === null) {
      session.setCharacterNames?.(currentWhosWhoCharacters);
      return Promise.resolve(currentWhosWhoCharacters);
    }
    if (inFlightWhosWhoPromise !== null && inFlightWhosWhoKey === positionKey) {
      return inFlightWhosWhoPromise;
    }

    const token = ++whosWhoRequestToken;
    cancelInFlightAiAnalysis();
    if (readerView.isWhosWhoOpen?.() && currentWhosWhoCharacters.length === 0) {
      readerView.whosWhoPanel?.setLoading(true);
    }

    let run: Promise<readonly WhosWhoCharacter[]> | null = null;
    run = (async (): Promise<readonly WhosWhoCharacter[]> => {
      if (typeof session.readPrefixText !== 'function') {
        return [];
      }
      try {
        const prefix = await session.readPrefixText({
          sectionIndex: position.sectionIndex,
          characterOffset: cutoffOffset,
        });
        if (activeSession !== session || token !== whosWhoRequestToken) {
          return currentWhosWhoCharacters;
        }

        let characters: readonly WhosWhoCharacter[] | null = null;
        let prebuiltFamilyTree: WhosWhoFamilyTree | null = null;
        let prebuiltTimeline: StoryTimeline | null = null;
        let ruleResult: StoryAnalysisRunResult | null = analysisResultCache.get(positionKey) ?? null;
        let mergedResult: StoryAnalysisResult | null = null;
        const validatedAiResponses: AiStoryAnalysisResponse[] = [];
        let allPrefixQuotations: readonly AnalysisQuotationInput[] = [];

        if (!aiEnabled && bookId && typeof store.getStoryAnalysis === 'function') {
          const cached = await store
            .getStoryAnalysis(bookId, position.sectionIndex, cutoffOffset)
            .catch(() => null);
          if (activeSession !== session || token !== whosWhoRequestToken) {
            return currentWhosWhoCharacters;
          }
          if (
            cached &&
            cached.analysisVersion === ANALYSIS_CACHE_VERSION &&
            cached.textLength === prefix.text.length &&
            cached.timeline !== undefined &&
            Array.isArray(cached.timeline.chapters)
          ) {
            characters = cached.characters;
            prebuiltTimeline = cached.timeline;
          }
        }

        const [whosWhoMod, timelineMod, chaptersMod] = await loadWhosWhoAnalysis();
        if (activeSession !== session || token !== whosWhoRequestToken) {
          return currentWhosWhoCharacters;
        }

        const matterOptions = {
          ...(session.metadata.authors.length > 0 ? { authors: session.metadata.authors } : {}),
          ...(session.metadata.title ? { bookTitle: session.metadata.title } : {}),
          ...(prefix.excludedRanges && prefix.excludedRanges.length > 0
            ? { excludedRanges: prefix.excludedRanges }
            : {}),
        };

        if (!characters) {
          if (!ruleResult) {
            ruleResult = await analysisRunner.analyze(prefix.text, {
              ...matterOptions,
              prefixSections: prefix.sections,
              sectionInfos: session.sections,
            });
            if (activeSession !== session || token !== whosWhoRequestToken) {
              return currentWhosWhoCharacters;
            }
            if (analysisResultCache.size >= 24) {
              const oldestKey = analysisResultCache.keys().next().value;
              if (oldestKey !== undefined) {
                analysisResultCache.delete(oldestKey);
              }
            }
            analysisResultCache.set(positionKey, ruleResult);
          }

          let ruleCharacters = ruleResult.whosWhoCharacters;
          let ruleFamilyTree = ruleResult.familyTree ?? null;
          let ruleTimeline = ruleResult.timeline ?? null;
          if (!ruleCharacters || !ruleFamilyTree || !ruleTimeline) {
            const chapterSpans = chaptersMod.splitPrefixIntoChapters(
              prefix.sections,
              session.sections,
              matterOptions,
            );
            const sectionPrefixStarts = whosWhoMod.computeSectionPrefixStarts(prefix.sections);
            const precomputed = { chapterSpans, sectionPrefixStarts };
            if (!ruleCharacters) {
              ruleCharacters = whosWhoMod.buildWhosWhoCharacters(
                ruleResult,
                prefix.sections,
                session.sections,
                matterOptions,
                precomputed,
              );
            }
            if (!ruleFamilyTree) {
              ruleFamilyTree = whosWhoMod.buildWhosWhoFamilyTree(
                ruleResult,
                prefix.sections,
                session.sections,
                matterOptions,
                precomputed,
              );
            }
            if (!ruleTimeline) {
              ruleTimeline = timelineMod.buildStoryTimeline({
                prefixSections: prefix.sections,
                sectionInfos: session.sections,
                analysisResult: ruleResult,
                ...matterOptions,
                chapterSpans,
                sectionPrefixStarts,
              });
            }
          }

          if (bookId && typeof store.saveStoryAnalysis === 'function') {
            void store
              .saveStoryAnalysis({
                bookId,
                sectionIndex: position.sectionIndex,
                characterOffset: cutoffOffset,
                textLength: prefix.text.length,
                analysisVersion: ANALYSIS_CACHE_VERSION,
                characters: ruleCharacters,
                ...(ruleTimeline ? { timeline: ruleTimeline } : {}),
              })
              .catch(() => {});
          }

          if (aiEnabled) {
            const corrections = await loadBookCorrections(bookId);
            if (activeSession !== session || token !== whosWhoRequestToken) {
              return currentWhosWhoCharacters;
            }

            const lastSectionIndex = Math.min(position.sectionIndex, prefix.sections.length - 1);
            if (lastSectionIndex >= 0) {
              const [textProvidersMod, fixtureMod, refinementMod, quotationsMod, matterMod] =
                await loadAiStoryModules();
              if (activeSession !== session || token !== whosWhoRequestToken) {
                return currentWhosWhoCharacters;
              }

              allPrefixQuotations =
                ruleResult.extractedQuotations ??
                quotationsMod.extractQuotations(
                  matterMod.maskNonStoryMatter(prefix.text, matterOptions).maskedText,
                );
              const activeConfigTag = getActiveAiPositionTag();
              const activeProvider = normalizeTextAiProvider(currentAiSettings?.provider);
              const activeModel = getStoredAiModelForProvider(currentAiSettings, activeProvider);
              const hasCustomTestProvider =
                (globalThis as GlobalWithAiTestFixtures).__KATHA_AI_TEST_FIXTURES__ !== undefined ||
                typeof options?.aiProviderFactory === 'function';
              const matchesActiveAiConfig = (resp: AiStoryAnalysisResponse): boolean =>
                hasCustomTestProvider ||
                (resp.provider === activeProvider && resp.model === activeModel);

              let nextFallbackReason: WhosWhoAiFallbackReason = 'none';
              let priorChapterAiCount = 0;
              let chapterStartInPrefix = 0;

              for (let sectionIdx = 0; sectionIdx <= lastSectionIndex; sectionIdx += 1) {
                const chapterText = prefix.sections[sectionIdx] ?? '';
                const chapterEndInPrefix = chapterStartInPrefix + chapterText.length;
                const nextChapterStart = chapterEndInPrefix + 1;
                const isCurrentChapter = sectionIdx === position.sectionIndex;

                if (chapterText.trim().length === 0) {
                  chapterStartInPrefix = nextChapterStart;
                  continue;
                }

                const chapterQuotations: AnalysisQuotationInput[] = [];
                const chapterQuoteIds = new Set<string>();
                for (const q of allPrefixQuotations) {
                  if (q.spans.length === 0) {
                    continue;
                  }
                  const firstStart = q.spans[0]!.start;
                  const lastEnd = q.spans[q.spans.length - 1]!.end;
                  if (firstStart >= chapterStartInPrefix && lastEnd <= chapterEndInPrefix) {
                    chapterQuotations.push({
                      id: q.id,
                      text: q.text,
                      spans: q.spans.map((span) => ({
                        start: span.start - chapterStartInPrefix,
                        end: span.end - chapterStartInPrefix,
                      })),
                    });
                    chapterQuoteIds.add(q.id);
                  }
                }
                chapterStartInPrefix = nextChapterStart;

                const chapterAttributions = ruleResult.quotations.filter((attr) =>
                  chapterQuoteIds.has(attr.quoteId),
                );

                const request = refinementMod.buildChapterAiAnalysisRequest({
                  chapterText,
                  positionOffset: chapterText.length,
                  prefixText: prefix.text,
                  quotations: chapterQuotations,
                  ruleBasedCharacters: ruleResult.characters,
                  ruleBasedAttributions: chapterAttributions,
                });
                const requestKey = fixtureMod.computeAiRequestKey(request);
                const cacheKey = `${bookId ?? 'ephemeral'}:${sectionIdx}:${activeConfigTag}`;

                let chapterValidatedResponse: AiStoryAnalysisResponse | null = null;
                const memCached = aiChapterMemoryCache.get(cacheKey);
                if (
                  memCached &&
                  (!isCurrentChapter || memCached.requestKey === requestKey) &&
                  matchesActiveAiConfig(memCached.response)
                ) {
                  chapterValidatedResponse = refinementMod.validateAndFilterAiResponse(
                    request,
                    memCached.response,
                    {
                      prefixText: prefix.text,
                    },
                  );
                } else if (bookId && typeof store.getAiChapterCache === 'function') {
                  const dbCached = await store
                    .getAiChapterCache(bookId, sectionIdx, activeConfigTag)
                    .catch(() => null);
                  if (activeSession !== session || token !== whosWhoRequestToken) {
                    return currentWhosWhoCharacters;
                  }
                  if (
                    dbCached &&
                    (!isCurrentChapter || dbCached.requestKey === requestKey) &&
                    matchesActiveAiConfig(dbCached.response)
                  ) {
                    chapterValidatedResponse = refinementMod.validateAndFilterAiResponse(
                      request,
                      dbCached.response,
                      {
                        prefixText: prefix.text,
                      },
                    );
                    setAiChapterMemoryCacheEntry(cacheKey, {
                      requestKey: dbCached.requestKey,
                      response: chapterValidatedResponse,
                    });
                  }
                }

                if (!chapterValidatedResponse && isCurrentChapter) {
                  const resolved = await resolveAiProvider();
                  if (activeSession !== session || token !== whosWhoRequestToken) {
                    return currentWhosWhoCharacters;
                  }
                  if (resolved.fallback !== 'none') {
                    nextFallbackReason = resolved.fallback;
                  } else if (resolved.provider) {
                    const controller = new AbortController();
                    aiAnalysisAbortController = controller;
                    try {
                      const response = await resolved.provider.suggestStoryAnalysis(request, {
                        signal: controller.signal,
                      });
                      if (aiAnalysisAbortController === controller) {
                        aiAnalysisAbortController = null;
                      }
                      if (activeSession !== session || token !== whosWhoRequestToken) {
                        return currentWhosWhoCharacters;
                      }
                      aiRequestCount += 1;
                      const filteredResponse = refinementMod.validateAndFilterAiResponse(
                        request,
                        response,
                        {
                          prefixText: prefix.text,
                        },
                      );
                      chapterValidatedResponse = filteredResponse;
                      setAiChapterMemoryCacheEntry(cacheKey, { requestKey, response: filteredResponse });
                      if (bookId && typeof store.saveAiChapterCache === 'function') {
                        void store
                          .saveAiChapterCache({
                            bookId,
                            sectionIndex: sectionIdx,
                            configTag: activeConfigTag,
                            requestKey,
                            response: filteredResponse,
                          })
                          .catch(() => {});
                      }
                    } catch (err) {
                      if (aiAnalysisAbortController === controller) {
                        aiAnalysisAbortController = null;
                      }
                      const isProviderError = err instanceof textProvidersMod.TextAiProviderError;
                      const isAbortError =
                        controller.signal.aborted ||
                        (isProviderError && err.code === 'ABORTED') ||
                        (err instanceof Error && err.name === 'AbortError') ||
                        (typeof err === 'object' &&
                          err !== null &&
                          'name' in err &&
                          (err as { name?: unknown }).name === 'AbortError');
                      if (
                        isAbortError ||
                        activeSession !== session ||
                        token !== whosWhoRequestToken
                      ) {
                        return currentWhosWhoCharacters;
                      }
                      if (isProviderError) {
                        if (err.code === 'OFFLINE') {
                          nextFallbackReason = 'offline';
                        } else if (err.code === 'BAD_KEY') {
                          nextFallbackReason = 'bad_key';
                        } else if (err.code === 'RATE_LIMIT') {
                          nextFallbackReason = 'rate_limit';
                        } else {
                          nextFallbackReason = 'error';
                        }
                      } else {
                        nextFallbackReason = 'error';
                      }
                      chapterValidatedResponse = null;
                    }
                  }
                }

                if (chapterValidatedResponse) {
                  validatedAiResponses.push(chapterValidatedResponse);
                  if (!isCurrentChapter) {
                    priorChapterAiCount += 1;
                  }
                }
              }

              aiFallbackReason = nextFallbackReason;
              aiHasEarlierNotes = nextFallbackReason !== 'none' && priorChapterAiCount > 0;
              syncAiSettingsView();

              if (validatedAiResponses.length > 0) {
                let accumulated: StoryAnalysisResult = ruleResult;
                for (const aiResponse of validatedAiResponses) {
                  accumulated = refinementMod.mergeAiAnalysisWithRules(accumulated, aiResponse, {
                    prefixText: prefix.text,
                    quotations: allPrefixQuotations,
                    corrections,
                  });
                }
                mergedResult = accumulated;
                const chapterSpans = chaptersMod.splitPrefixIntoChapters(
                  prefix.sections,
                  session.sections,
                  matterOptions,
                );
                const sectionPrefixStarts = whosWhoMod.computeSectionPrefixStarts(prefix.sections);
                const precomputed = { chapterSpans, sectionPrefixStarts };
                characters = whosWhoMod.buildWhosWhoCharacters(
                  mergedResult,
                  prefix.sections,
                  session.sections,
                  matterOptions,
                  precomputed,
                );
                prebuiltFamilyTree = whosWhoMod.buildWhosWhoFamilyTree(
                  mergedResult,
                  prefix.sections,
                  session.sections,
                  matterOptions,
                  precomputed,
                );
                prebuiltTimeline = timelineMod.buildStoryTimeline({
                  prefixSections: prefix.sections,
                  sectionInfos: session.sections,
                  analysisResult: mergedResult,
                  ...matterOptions,
                  chapterSpans,
                  sectionPrefixStarts,
                });
              }
            }
          }

          if (!characters) {
            characters = ruleCharacters;
            prebuiltFamilyTree = ruleFamilyTree;
            prebuiltTimeline = ruleTimeline;
          }
        }

        if (activeSession !== session || token !== whosWhoRequestToken) {
          return currentWhosWhoCharacters;
        }
        lastWhosWhoRuleResult = ruleResult;
        lastWhosWhoAiResponses = validatedAiResponses;
        lastWhosWhoPrefixText = prefix.text;
        lastWhosWhoPrefixSections = prefix.sections;
        lastWhosWhoMatterOptions = matterOptions;
        lastWhosWhoQuotations = allPrefixQuotations;
        currentWhosWhoCharacters = [...characters];
        lastWhosWhoPositionKey = positionKey;
        session.setCharacterNames?.(currentWhosWhoCharacters);
        if (typeof readerView.whosWhoPanel?.setFamilyTree === 'function') {
          readerView.whosWhoPanel.setCharacters(currentWhosWhoCharacters, undefined, {
            deferFamilyTree: true,
          });
        } else {
          readerView.whosWhoPanel?.setCharacters(currentWhosWhoCharacters);
        }
        const familyTree =
          prebuiltFamilyTree ??
          whosWhoMod.buildWhosWhoFamilyTreeFromCharacters(currentWhosWhoCharacters);
        readerView.whosWhoPanel?.setFamilyTree?.(familyTree);
        readerView.whosWhoPanel?.setTimeline?.(prebuiltTimeline ?? { chapters: [] });
        return currentWhosWhoCharacters;
      } catch (err) {
        if (isStoryAnalysisCancelledError(err)) {
          return currentWhosWhoCharacters;
        }
        if (activeSession === session && token === whosWhoRequestToken) {
          readerView.whosWhoPanel?.setLoading(false);
          if (isAppUpdatedError(err)) {
            announceAppUpdated();
          }
        }
        return currentWhosWhoCharacters;
      } finally {
        if (inFlightWhosWhoPromise === run) {
          inFlightWhosWhoPromise = null;
          inFlightWhosWhoKey = null;
        }
      }
    })();

    inFlightWhosWhoKey = positionKey;
    inFlightWhosWhoPromise = run;
    return run;
  };

  const clampCorrectionText = (value: string, maxLength: number): string => {
    const trimmed = value.trim();
    if (trimmed.length <= maxLength) {
      return trimmed;
    }
    let end = maxLength;
    const lastCodeUnit = trimmed.charCodeAt(end - 1);
    if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) {
      end -= 1;
    }
    return trimmed.slice(0, end).trimEnd();
  };

  const applyAiCorrectionAndRerender = async (
    updater: (prev: AiBookCorrections) => AiBookCorrections,
    announcement: string,
  ): Promise<void> => {
    const targetBookId = activeBookId;
    const targetSession = activeSession;
    const token = whosWhoRequestToken;
    const prev = currentBookCorrections;
    const prevBookId = currentBookCorrectionsBookId;
    const next = updater(prev);
    let persisted: AiBookCorrections = next;
    if (targetBookId && typeof store.saveAiCorrections === 'function') {
      try {
        const saved = await store.saveAiCorrections({
          bookId: targetBookId,
          ...next,
        });
        persisted = {
          descriptions: saved.descriptions,
          removedCharacterIds: saved.removedCharacterIds,
          renamedCharacters: saved.renamedCharacters,
          undoneMergeIds: saved.undoneMergeIds,
          relations: saved.relations,
        };
      } catch (err) {
        if (activeBookId === targetBookId && activeSession === targetSession) {
          currentBookCorrections = prev;
          currentBookCorrectionsBookId = prevBookId;
          announceError(describeError(err));
        }
        return;
      }
    }
    if (activeBookId !== targetBookId || activeSession !== targetSession) {
      return;
    }
    currentBookCorrections = persisted;
    currentBookCorrectionsBookId = targetBookId;
    if (
      activeSession &&
      token === whosWhoRequestToken &&
      lastWhosWhoRuleResult &&
      lastWhosWhoAiResponses.length > 0
    ) {
      let whosWhoMod: typeof import('../analysis/whos-who');
      let timelineMod: typeof import('../analysis/timeline');
      let chaptersMod: typeof import('../analysis/chapters');
      let refinementMod: typeof import('../ai/story-refinement');
      try {
        [[whosWhoMod, timelineMod, chaptersMod], [, , refinementMod]] = await Promise.all([
          loadWhosWhoAnalysis(),
          loadAiStoryModules(),
        ]);
      } catch (err) {
        if (isAppUpdatedError(err)) {
          announceAppUpdated();
          return;
        }
        throw err;
      }
      if (
        activeBookId !== targetBookId ||
        activeSession !== targetSession ||
        token !== whosWhoRequestToken ||
        !lastWhosWhoRuleResult ||
        lastWhosWhoAiResponses.length === 0
      ) {
        return;
      }
      let merged: StoryAnalysisResult = lastWhosWhoRuleResult;
      for (const aiResponse of lastWhosWhoAiResponses) {
        merged = refinementMod.mergeAiAnalysisWithRules(merged, aiResponse, {
          prefixText: lastWhosWhoPrefixText,
          quotations: lastWhosWhoQuotations,
          corrections: persisted,
        });
      }
      const chapterSpans = chaptersMod.splitPrefixIntoChapters(
        lastWhosWhoPrefixSections,
        activeSession.sections,
        lastWhosWhoMatterOptions,
      );
      const sectionPrefixStarts = whosWhoMod.computeSectionPrefixStarts(lastWhosWhoPrefixSections);
      const precomputed = { chapterSpans, sectionPrefixStarts };
      currentWhosWhoCharacters = whosWhoMod.buildWhosWhoCharacters(
        merged,
        lastWhosWhoPrefixSections,
        activeSession.sections,
        lastWhosWhoMatterOptions,
        precomputed,
      );
      activeSession.setCharacterNames?.(currentWhosWhoCharacters);
      if (typeof readerView.whosWhoPanel?.setFamilyTree === 'function') {
        readerView.whosWhoPanel.setCharacters(currentWhosWhoCharacters, undefined, {
          deferFamilyTree: true,
        });
      } else {
        readerView.whosWhoPanel?.setCharacters(currentWhosWhoCharacters);
      }
      const familyTree = whosWhoMod.buildWhosWhoFamilyTree(
        merged,
        lastWhosWhoPrefixSections,
        activeSession.sections,
        lastWhosWhoMatterOptions,
        precomputed,
      );
      readerView.whosWhoPanel?.setFamilyTree?.(familyTree);
      const timeline = timelineMod.buildStoryTimeline({
        prefixSections: lastWhosWhoPrefixSections,
        sectionInfos: activeSession.sections,
        analysisResult: merged,
        ...lastWhosWhoMatterOptions,
        chapterSpans,
        sectionPrefixStarts,
      });
      readerView.whosWhoPanel?.setTimeline?.(timeline);
    }
    announceStatus(announcement);
  };

  const handleCorrectAiDescription = async (
    character: WhosWhoCharacter,
    description: string,
  ): Promise<void> => {
    const trimmed = clampCorrectionText(description, AI_CORRECTIONS_LIMITS.maxDescriptionLength);
    if (trimmed.length === 0) {
      await handleRemoveAiDescription(character);
      return;
    }
    await applyAiCorrectionAndRerender(
      (prev) => ({
        ...prev,
        descriptions: {
          ...prev.descriptions,
          [character.id]: { action: 'edit', text: trimmed },
        },
      }),
      `Saved updated description for ${character.mainName}.`,
    );
  };

  const handleRemoveAiDescription = async (character: WhosWhoCharacter): Promise<void> => {
    await applyAiCorrectionAndRerender(
      (prev) => ({
        ...prev,
        descriptions: {
          ...prev.descriptions,
          [character.id]: { action: 'remove' },
        },
      }),
      `Removed AI description for ${character.mainName}.`,
    );
  };

  const handleRenameAiCharacter = async (
    character: WhosWhoCharacter,
    newName: string,
  ): Promise<void> => {
    const trimmed = clampCorrectionText(newName, AI_CORRECTIONS_LIMITS.maxCharacterNameLength);
    if (trimmed.length === 0) {
      return;
    }
    await applyAiCorrectionAndRerender(
      (prev) => ({
        ...prev,
        renamedCharacters: {
          ...prev.renamedCharacters,
          [character.id]: trimmed,
        },
      }),
      `Renamed ${character.mainName} to ${trimmed}.`,
    );
  };

  const handleRemoveAiCharacter = async (character: WhosWhoCharacter): Promise<void> => {
    await applyAiCorrectionAndRerender(
      (prev) => ({
        ...prev,
        removedCharacterIds: prev.removedCharacterIds.includes(character.id)
          ? prev.removedCharacterIds
          : [...prev.removedCharacterIds, character.id],
      }),
      `Removed AI-added character ${character.mainName}.`,
    );
  };

  const handleUndoAiMerge = async (character: WhosWhoCharacter): Promise<void> => {
    await applyAiCorrectionAndRerender(
      (prev) => ({
        ...prev,
        undoneMergeIds: prev.undoneMergeIds.includes(character.id)
          ? prev.undoneMergeIds
          : [...prev.undoneMergeIds, character.id],
      }),
      `Undid AI merge for ${character.mainName}.`,
    );
  };

  const persistAiRelationEdit = async (
    sourceId: string,
    targetId: string,
    nextLabel: string,
    statusMessage: string,
  ): Promise<void> => {
    const trimmed = clampCorrectionText(nextLabel, AI_CORRECTIONS_LIMITS.maxRelationLabelLength);
    if (trimmed.length === 0) {
      return;
    }
    const key = buildAiRelationCorrectionKey(sourceId, targetId);
    await applyAiCorrectionAndRerender(
      (prev) => ({
        ...prev,
        relations: {
          ...prev.relations,
          [key]: { action: 'edit', label: trimmed },
        },
      }),
      statusMessage,
    );
  };

  const persistAiRelationRemove = async (
    sourceId: string,
    targetId: string,
    statusMessage: string,
  ): Promise<void> => {
    const key = buildAiRelationCorrectionKey(sourceId, targetId);
    await applyAiCorrectionAndRerender(
      (prev) => ({
        ...prev,
        relations: {
          ...prev.relations,
          [key]: { action: 'remove' },
        },
      }),
      statusMessage,
    );
  };

  const handleEditAiRelation = async (
    character: WhosWhoCharacter,
    relation: WhosWhoCharacterRelation,
    nextLabel: string,
  ): Promise<void> => {
    await persistAiRelationEdit(
      character.id,
      relation.targetCharacterId,
      nextLabel,
      `Saved updated connection between ${character.mainName} and ${relation.targetName}.`,
    );
  };

  const handleRemoveAiRelation = async (
    character: WhosWhoCharacter,
    relation: WhosWhoCharacterRelation,
  ): Promise<void> => {
    await persistAiRelationRemove(
      character.id,
      relation.targetCharacterId,
      `Removed AI connection between ${character.mainName} and ${relation.targetName}.`,
    );
  };

  const handleEditAiFamilyLink = async (
    link: WhosWhoFamilyLink,
    nextLabel: string,
  ): Promise<void> => {
    await persistAiRelationEdit(
      link.sourceId,
      link.targetId,
      nextLabel,
      `Saved updated family link between ${link.sourceName} and ${link.targetName}.`,
    );
  };

  const handleRemoveAiFamilyLink = async (link: WhosWhoFamilyLink): Promise<void> => {
    await persistAiRelationRemove(
      link.sourceId,
      link.targetId,
      `Removed AI family link between ${link.sourceName} and ${link.targetName}.`,
    );
  };

  const scheduleWhosWhoRefresh = (
    session: BookSession,
    bookId: string | null,
    position: BookPosition,
    immediate = false,
  ): void => {
    cancelPendingWhosWhoIdle();
    const allowAi = immediate || Boolean(readerView.isWhosWhoOpen?.());
    if (immediate) {
      void computeWhosWhoForPosition(session, bookId, position, { allowAi: true });
      return;
    }

    const cutoffOffset = getWhosWhoCutoffOffset(position);
    const aiModelTag = allowAi && isAiAssistanceActive() ? getActiveAiPositionTag() : 'off';
    const positionKey = `${bookId ?? 'ephemeral'}:${position.sectionIndex}:${cutoffOffset}:ai=${aiModelTag}`;
    if (lastWhosWhoPositionKey === positionKey && inFlightWhosWhoPromise === null) {
      session.setCharacterNames?.(currentWhosWhoCharacters);
      return;
    }

    const trigger = (): void => {
      whosWhoIdleCancel = null;
      if (activeSession !== session || activeBookId !== bookId) {
        return;
      }
      void computeWhosWhoForPosition(session, bookId, position, {
        allowAi: Boolean(readerView.isWhosWhoOpen?.()),
      });
    };

    const g = globalThis as typeof globalThis & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof g.requestIdleCallback === 'function') {
      const id = g.requestIdleCallback(trigger, { timeout: 250 });
      whosWhoIdleCancel = () => {
        g.cancelIdleCallback?.(id);
      };
    } else {
      const id = setTimeout(trigger, 50);
      whosWhoIdleCancel = () => {
        clearTimeout(id);
      };
    }
  };

  const syncActiveCharacterName = (): void => {
    const effectiveId = readerView.isWhosWhoOpen?.() ? activeWhosWhoCharacterId : null;
    activeSession?.setActiveCharacterName?.(effectiveId);
  };

  const handleWhosWhoOpen = (): void => {
    if (!activeSession) {
      return;
    }
    syncActiveCharacterName();
    scheduleWhosWhoRefresh(activeSession, activeBookId, activeSession.currentPosition(), true);
  };

  const handleWhosWhoClose = (): void => {
    syncActiveCharacterName();
  };

  const handleSelectCharacterAppearance = async (
    character: WhosWhoCharacter,
    kind: AppearanceKind,
    location: CharacterAppearanceLocation,
  ): Promise<void> => {
    if (!activeSession) {
      return;
    }
    stopReadAloud();
    const session = activeSession;
    let nextPosition: BookPosition | null;
    try {
      if (typeof session.goToCharacterOffset === 'function') {
        nextPosition = await session.goToCharacterOffset(location.sectionIndex, location.characterOffset);
      } else {
        nextPosition = await session.goToSection(location.sectionIndex);
      }
    } catch (err) {
      if (activeSession === session) {
        announceError(describeError(err));
      }
      return;
    }
    if (activeSession !== session) {
      return;
    }

    if (nextPosition) {
      readerView.closeExternalLink();
      readerView.closeFootnote();
      readerView.updateSectionControls(session, nextPosition);
      syncTrackedPosition(nextPosition);
      readerView.whosWhoPanel?.setActiveCharacter(character.id);
      if (activeBookId) {
        void positionStore.savePosition(activeBookId, nextPosition);
      }
      scheduleWhosWhoRefresh(session, activeBookId, nextPosition, false);
      readerView.closeWhosWhoIfNarrow?.();
      readerView.viewport.focus();
      const total = session.sections.length;
      const current = nextPosition.sectionIndex + 1;
      const appearanceLabel = kind === 'first' ? 'first appearance' : 'last appearance so far';
      announceStatus(
        `Moved to ${appearanceLabel} of ${character.mainName} in ${location.sectionTitle}, Section ${current} of ${total}.`,
      );
    } else {
      announceError(`Could not navigate to ${character.mainName} in ${location.sectionTitle}.`);
    }
  };

  const handleSelectCharacterRelation = async (
    character: WhosWhoCharacter,
    relation: WhosWhoCharacterRelation,
  ): Promise<void> => {
    if (!activeSession) {
      return;
    }
    stopReadAloud();
    const session = activeSession;
    const location = relation.passage;
    let nextPosition: BookPosition | null;
    try {
      if (typeof session.goToCharacterOffset === 'function') {
        nextPosition = await session.goToCharacterOffset(location.sectionIndex, location.characterOffset);
      } else {
        nextPosition = await session.goToSection(location.sectionIndex);
      }
    } catch (err) {
      if (activeSession === session) {
        announceError(describeError(err));
      }
      return;
    }
    if (activeSession !== session) {
      return;
    }

    if (nextPosition) {
      readerView.closeExternalLink();
      readerView.closeFootnote();
      readerView.updateSectionControls(session, nextPosition);
      syncTrackedPosition(nextPosition);
      readerView.whosWhoPanel?.setActiveCharacter(character.id);
      if (activeBookId) {
        void positionStore.savePosition(activeBookId, nextPosition);
      }
      scheduleWhosWhoRefresh(session, activeBookId, nextPosition, false);
      readerView.closeWhosWhoIfNarrow?.();
      readerView.viewport.focus();
      const total = session.sections.length;
      const current = nextPosition.sectionIndex + 1;
      announceStatus(
        `Moved to passage for ${character.mainName} (${relation.label} ${relation.targetName}) in ${location.sectionTitle}, Section ${current} of ${total}.`,
      );
    } else {
      announceError(`Could not navigate to passage for ${character.mainName} in ${location.sectionTitle}.`);
    }
  };

  const handleSelectWhosWhoPassage = async (
    description: string,
    location: CharacterAppearanceLocation,
    characterId?: string | null,
  ): Promise<void> => {
    if (!activeSession) {
      return;
    }
    stopReadAloud();
    const session = activeSession;
    let nextPosition: BookPosition | null;
    try {
      if (typeof session.goToCharacterOffset === 'function') {
        nextPosition = await session.goToCharacterOffset(location.sectionIndex, location.characterOffset);
      } else {
        nextPosition = await session.goToSection(location.sectionIndex);
      }
    } catch (err) {
      if (activeSession === session) {
        announceError(describeError(err));
      }
      return;
    }
    if (activeSession !== session) {
      return;
    }

    if (nextPosition) {
      readerView.closeExternalLink();
      readerView.closeFootnote();
      readerView.updateSectionControls(session, nextPosition);
      syncTrackedPosition(nextPosition);
      if (characterId) {
        readerView.whosWhoPanel?.setActiveCharacter(characterId);
      }
      if (activeBookId) {
        void positionStore.savePosition(activeBookId, nextPosition);
      }
      scheduleWhosWhoRefresh(session, activeBookId, nextPosition, false);
      readerView.closeWhosWhoIfNarrow?.();
      readerView.viewport.focus();
      const total = session.sections.length;
      const current = nextPosition.sectionIndex + 1;
      announceStatus(
        `Moved to passage (${description}) in ${location.sectionTitle}, Section ${current} of ${total}.`,
      );
    } else {
      announceError(`Could not navigate to passage in ${location.sectionTitle}.`);
    }
  };

  const handleCharacterNameActivate = async (
    activation: CharacterNameActivation,
  ): Promise<void> => {
    if (!activeSession) {
      return;
    }
    const session = activeSession;
    const bookId = activeBookId;
    const position = session.currentPosition();
    const characters = await computeWhosWhoForPosition(session, bookId, position);
    if (activeSession !== session) {
      return;
    }
    let matched = characters.find((ch) => ch.id === activation.characterId) ?? null;
    if (!matched && activation.surfaceText.trim().length > 0) {
      try {
        const [whosWhoMod] = await loadWhosWhoAnalysis();
        if (activeSession !== session) {
          return;
        }
        matched = whosWhoMod.findCharacterBySelectedName(characters, activation.surfaceText);
      } catch (err) {
        if (isAppUpdatedError(err)) {
          announceAppUpdated();
          return;
        }
        throw err;
      }
    }
    if (!matched) {
      return;
    }
    activeWhosWhoCharacterId = matched.id;
    readerView.setWhosWhoOpen?.(true, { returnFocus: activation.restoreFocus });
    readerView.whosWhoPanel?.focusCharacter(matched.id);
    syncActiveCharacterName();
    announceStatus(`Opened Who's who for ${matched.mainName}.`);
  };

  const handleSelectionForWhosWho = async (selection: HighlightSelection | null): Promise<void> => {
    if (!selection || !activeSession) {
      return;
    }
    const trimmed = selection.text.trim();
    if (trimmed.length === 0 || trimmed.length > 80) {
      return;
    }
    const session = activeSession;
    const bookId = activeBookId;
    const position = session.currentPosition();
    const characters = await computeWhosWhoForPosition(session, bookId, position);
    if (activeSession !== session) {
      return;
    }
    let matched: WhosWhoCharacter | null = null;
    try {
      const [whosWhoMod] = await loadWhosWhoAnalysis();
      matched = whosWhoMod.findCharacterBySelectedName(characters, trimmed);
    } catch (err) {
      if (isAppUpdatedError(err)) {
        announceAppUpdated();
        return;
      }
      throw err;
    }
    if (!matched) {
      return;
    }
    activeWhosWhoCharacterId = matched.id;
    readerView.setWhosWhoOpen?.(true);
    readerView.whosWhoPanel?.focusCharacter(matched.id);
    syncActiveCharacterName();
    announceStatus(`Opened Who's who for ${matched.mainName}.`);
  };

  const updateSectionControls = (session: BookSession, position: BookPosition): void => {
    readerView.updateSectionControls(session, position);
    syncActiveBookmarkState(position);
    const nextFraction =
      typeof position.sectionFraction === 'number' && Number.isFinite(position.sectionFraction)
        ? position.sectionFraction
        : null;

    if (lastSectionIndex !== null && lastSectionIndex !== position.sectionIndex) {
      if (!readAloudNavigatingSection && !isExplicitJump && !isSequentialNavigation && !isRestoringHistory) {
        pushNavigationHistory(lastPositionSnapshot);
      }
      if (!readAloudNavigatingSection) {
        if (!isMediaOverlayPlaying(session)) {
          stopReadAloud();
        }
      }
      readerView.closeExternalLink();
      readerView.closeFootnote();
      setPendingHighlightSelection(null);
      if (!readAloudNavigatingSection) {
        announceStatus(formatSectionAnnouncement(session, position));
      }
    } else if (lastSectionIndex !== null && isPaginatedNavigation(session)) {
      const fractionChanged =
        nextFraction !== null &&
        (lastSectionFraction !== null
          ? Math.abs(nextFraction - lastSectionFraction) > 1e-6
          : nextFraction > 1e-6);
      const offsetChanged =
        lastCharacterOffset !== null && position.characterOffset !== lastCharacterOffset;

      if (fractionChanged || offsetChanged) {
        let announcement = formatPageTurnAnnouncement(session, position);
        if (announcement === lastStatusMessage) {
          const direction: PageTurnDirection =
            (nextFraction !== null && lastSectionFraction !== null && nextFraction < lastSectionFraction) ||
            (lastCharacterOffset !== null && position.characterOffset < lastCharacterOffset)
              ? 'previous'
              : 'next';
          announcement = formatPageTurnAnnouncement(session, position, direction);
        }
        announceStatus(announcement, { visual: false });
      }
    }

    syncSavedIllustrations(position);
    if (activeIllustrationDraft && !isIllustrationAtOrBeforePosition(activeIllustrationDraft, position)) {
      activeIllustrationDraft = null;
      readerView.closeIllustration?.({ restoreFocus: true });
      announceStatus('Closed scene illustration from a later part of the book.');
    }
    if (
      illustrationGenAbortController !== null &&
      illustrationGenTargetPosition !== null &&
      !isIllustrationAtOrBeforePosition(illustrationGenTargetPosition, position)
    ) {
      illustrationRequestToken += 1;
      cancelInFlightIllustrationGeneration();
      announceStatus('Canceled scene illustration because you moved to an earlier part of the book.');
    }

    syncTrackedPosition(position);
    scheduleWhosWhoRefresh(session, activeBookId, position, false);
  };

  const renderer = createBookRenderer({
    container: readerView.viewport.root,
    onPositionChange: (position) => {
      if (activeSession) {
        updateSectionControls(activeSession, position);
        if (activeBookId) {
          void positionStore.savePosition(activeBookId, position);
        }
      }
    },
    onContentKeydown: (event) => {
      if (activeSession) {
        readerView.handleContentKeydown(event);
      }
    },
    onFootnoteActivate: (footnote) => {
      if (activeSession) {
        readerView.showFootnote(footnote);
      }
    },
    onExternalLinkActivate: (link) => {
      if (activeSession) {
        readerView.showExternalLink(link);
      }
    },
    onTextSelectionChange: (selection) => {
      if (activeSession) {
        setPendingHighlightSelection(selection);
        void handleSelectionForWhosWho(selection);
      }
    },
    onContentTapZone: (action) => {
      if (activeSession) {
        readerView.handleContentTapZone?.(action);
      }
    },
    onCharacterNameActivate: (activation) => {
      if (activeSession) {
        void handleCharacterNameActivate(activation);
      }
    },
  });

  const handleConfirmExternalLink = (link: ExternalLinkActivation): void => {
    const validated = parseAllowedExternalAnchorUri(link.url);
    if (!validated) {
      return;
    }
    if (validated.kind === 'web') {
      if (typeof window !== 'undefined' && typeof window.open === 'function') {
        window.open(validated.url, '_blank', 'noopener,noreferrer');
      }
      return;
    }
    const anchor = document.createElement('a');
    anchor.href = validated.url;
    anchor.rel = 'noopener noreferrer';
    anchor.click();
  };

  const cancelInFlightSearch = (): void => {
    searchRequestToken += 1;
    if (activeSearchAbort) {
      activeSearchAbort.abort();
      activeSearchAbort = null;
    }
  };

  const closeActiveSession = async (): Promise<void> => {
    stopReadAloud();
    if (unsubscribeMediaOverlay) {
      unsubscribeMediaOverlay();
      unsubscribeMediaOverlay = null;
    }
    lastMediaOverlayFragment = null;
    clearNavigationHistory();
    readAloud.setBookLanguage(undefined);
    readAloudMediaSession.clear();
    cancelInFlightSearch();
    resetTrackedPosition();
    currentBookmarks = [];
    bookmarkMutationInFlight = false;
    currentHighlights = [];
    pendingHighlightSelection = null;
    highlightMutationInFlight = false;
    syncAnnotationsExportState();
    cancelPendingWhosWhoIdle();
    cancelInFlightAiAnalysis();
    whosWhoRequestToken += 1;
    inFlightWhosWhoPromise = null;
    inFlightWhosWhoKey = null;
    currentWhosWhoCharacters = [];
    activeWhosWhoCharacterId = null;
    lastWhosWhoPositionKey = null;
    currentIllustrations = [];
    lastRenderedIllustrations = null;
    activeIllustrationDraft = null;
    illustrationRequestToken += 1;
    illustrationGenTargetPosition = null;
    cancelInFlightIllustrationGeneration();
    currentBookCorrectionsBookId = null;
    currentBookCorrections = EMPTY_AI_BOOK_CORRECTIONS;
    lastWhosWhoRuleResult = null;
    lastWhosWhoAiResponses = [];
    aiFallbackReason = 'none';
    aiHasEarlierNotes = false;
    lastWhosWhoPrefixText = '';
    lastWhosWhoPrefixSections = [];
    lastWhosWhoMatterOptions = undefined;
    lastWhosWhoQuotations = [];
    analysisResultCache.clear();
    aiChapterMemoryCache.clear();
    readerView.whosWhoPanel?.clear();
    readerView.setHighlightSelection?.(null);
    readerView.closeIllustration?.();
    readerView.closeExternalLink();
    readerView.closeFootnote();
    if (activeSession) {
      const session = activeSession;
      activeSession = null;
      session.clearReadAloudHighlight?.();
      session.clearSearchHighlights();
      session.clearHighlightSelection?.();
      session.setHighlights?.([]);
      await session.close().catch(() => {});
    }
    readerView.viewport.clear();
  };

  const refreshLibraryList = async (): Promise<StoredBookMetadata[]> => {
    try {
      const books = await store.listBooks();
      currentBooks = books;
      libraryView.renderBooks(books);
      return books;
    } catch (err) {
      currentBooks = [];
      libraryView.renderBooks([]);
      announceError(describeError(err));
      return [];
    }
  };

  const showLibraryView = async (focusBookId?: string): Promise<boolean> => {
    const requestToken = ++openRequestToken;
    clearPendingUndo();
    await closeActiveSession();
    if (pendingBookSave !== null) {
      await pendingBookSave.catch(() => {});
    }
    if (requestToken !== openRequestToken) {
      return false;
    }
    readerView.resetForLibrary();
    skipLink.setAttribute('href', '#app');
    libraryView.setHidden(false);
    status.setHeading(appTitle());
    document.title = appTitle();

    await refreshLibraryList();
    if (requestToken !== openRequestToken) {
      return false;
    }
    libraryView.focusBookOrOpenButton(focusBookId);
    return true;
  };

  const handleHistoryBack = async (): Promise<void> => {
    if (!activeSession || navigationHistory.length === 0) {
      return;
    }
    const target = navigationHistory.pop();
    readerView.setHistoryBackVisible?.(navigationHistory.length > 0);
    if (!target) {
      return;
    }
    const session = activeSession;
    const wasMoPlaying = isMediaOverlayPlaying(session);
    stopReadAloud();
    isRestoringHistory = true;
    try {
      let nextPosition: BookPosition | null = null;
      if (typeof target.cfi === 'string' && target.cfi.trim().length > 0) {
        nextPosition = await session.goToCfi(target.cfi, target.sectionIndex);
      } else if (target.characterOffset > 0 && typeof session.goToCharacterOffset === 'function') {
        nextPosition = await session.goToCharacterOffset(target.sectionIndex, target.characterOffset);
      } else {
        nextPosition = await session.goToSection(target.sectionIndex);
      }
      if (activeSession !== session) {
        return;
      }
      const resolved = nextPosition ?? session.currentPosition();
      readerView.closeExternalLink();
      readerView.closeFootnote();
      readerView.updateSectionControls(session, resolved);
      syncTrackedPosition(resolved);
      if (activeBookId) {
        void positionStore.savePosition(activeBookId, resolved);
      }
      scheduleWhosWhoRefresh(session, activeBookId, resolved, false);
      readerView.viewport.focus();
      announceStatus('Returned to previous reading location.');
      if (wasMoPlaying && isMediaOverlaySession(session)) {
        void session.mediaOverlay!.start(resolved.sectionIndex);
      }
    } catch (err) {
      if (activeSession === session) {
        announceError(describeError(err));
      }
    } finally {
      isRestoringHistory = false;
    }
  };

  const handleSelectTocItem = async (item: TocItem): Promise<void> => {
    if (!activeSession || item.href === null) {
      return;
    }
    const session = activeSession;
    const wasMoPlaying = isMediaOverlayPlaying(session);
    pushNavigationHistory(session.currentPosition());
    stopReadAloud();
    readerView.setSelectedTocHref(item.href);
    let nextPosition: BookPosition | null;
    isExplicitJump = true;
    try {
      nextPosition = await session.goToHref(item.href);
    } catch (err) {
      if (activeSession === session) {
        readerView.setSelectedTocHref(null);
        readerView.syncTocLocation(session, session.currentPosition());
        announceError(describeError(err));
      }
      return;
    } finally {
      isExplicitJump = false;
    }
    if (activeSession !== session) {
      return;
    }

    if (nextPosition) {
      readerView.closeExternalLink();
      readerView.closeFootnote();
      readerView.updateSectionControls(session, nextPosition);
      syncTrackedPosition(nextPosition);
      if (activeBookId) {
        void positionStore.savePosition(activeBookId, nextPosition);
      }
      scheduleWhosWhoRefresh(session, activeBookId, nextPosition, false);
      readerView.closeTocIfNarrow();
      readerView.viewport.focus();
      const total = session.sections.length;
      const current = nextPosition.sectionIndex + 1;
      announceStatus(`Moved to "${item.label}", Section ${current} of ${total}.`);
      const tocFragment = extractHrefFragment(item.href);
      lastNavigatedFragment = tocFragment
        ? { sectionIndex: nextPosition.sectionIndex, fragment: tocFragment }
        : null;
      if (wasMoPlaying && isMediaOverlaySession(session)) {
        lastNavigatedFragment = null;
        void session.mediaOverlay!.start(nextPosition.sectionIndex, tocFragment);
      }
    } else {
      readerView.setSelectedTocHref(null);
      readerView.syncTocLocation(session, session.currentPosition());
      announceError(`Could not navigate to "${item.label}".`);
    }
  };

  const handleGoToFootnote = async (href: string): Promise<void> => {
    if (!activeSession) {
      return;
    }
    const session = activeSession;
    const wasMoPlaying = isMediaOverlayPlaying(session);
    pushNavigationHistory(session.currentPosition());
    stopReadAloud();
    let nextPosition: BookPosition | null;
    isExplicitJump = true;
    try {
      nextPosition = await session.goToHref(href);
    } catch (err) {
      if (activeSession === session) {
        announceError(describeError(err));
      }
      return;
    } finally {
      isExplicitJump = false;
    }
    if (activeSession !== session) {
      return;
    }

    if (nextPosition) {
      readerView.closeExternalLink();
      readerView.closeFootnote();
      readerView.updateSectionControls(session, nextPosition);
      syncTrackedPosition(nextPosition);
      if (activeBookId) {
        void positionStore.savePosition(activeBookId, nextPosition);
      }
      scheduleWhosWhoRefresh(session, activeBookId, nextPosition, false);
      readerView.viewport.focus();
      announceStatus(formatSectionAnnouncement(session, nextPosition));
      const noteFragment = extractHrefFragment(href);
      lastNavigatedFragment = noteFragment
        ? { sectionIndex: nextPosition.sectionIndex, fragment: noteFragment }
        : null;
      if (wasMoPlaying && isMediaOverlaySession(session)) {
        lastNavigatedFragment = null;
        void session.mediaOverlay!.start(nextPosition.sectionIndex, noteFragment);
      }
    } else {
      announceError('Could not navigate to that note.');
    }
  };

  const handleSearchSubmit = async (rawQuery: string): Promise<void> => {
    if (!activeSession) {
      return;
    }
    const session = activeSession;
    cancelInFlightSearch();
    const trimmed = rawQuery.trim();
    if (trimmed.length === 0) {
      session.clearSearchHighlights();
      readerView.searchPanel.setResults({ query: '', matches: [], truncated: false });
      return;
    }

    const requestToken = ++searchRequestToken;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    activeSearchAbort = controller;
    readerView.searchPanel.setSearching(trimmed);

    try {
      const result = await session.search(trimmed, {
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (activeSession !== session || requestToken !== searchRequestToken) {
        return;
      }
      if (activeSearchAbort === controller) {
        activeSearchAbort = null;
      }
      readerView.searchPanel.setResults(result);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return;
      }
      if (activeSession === session && requestToken === searchRequestToken) {
        if (activeSearchAbort === controller) {
          activeSearchAbort = null;
        }
        readerView.searchPanel.setError(describeError(err));
      }
    }
  };

  const ensureFocusInsideViewport = (): void => {
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (!active || !readerView.viewport.root.contains(active)) {
      readerView.viewport.focus();
    }
  };

  const handleSelectHeading = async (heading: BookHeading): Promise<void> => {
    const session = activeSession;
    if (!session || !session.goToHeading) {
      return;
    }
    const wasMoPlaying = isMediaOverlayPlaying(session);
    pushNavigationHistory(session.currentPosition());
    stopReadAloud();
    isExplicitJump = true;
    try {
      const moved = await session.goToHeading(heading);
      if (activeSession !== session) {
        return;
      }
      if (moved) {
        const position = session.currentPosition();
        readerView.closeExternalLink();
        readerView.closeFootnote();
        readerView.updateSectionControls(session, position);
        readerView.syncHeadings?.(session, moved.indexInSection);
        syncTrackedPosition(position);
        if (activeBookId) {
          void positionStore.savePosition(activeBookId, position);
        }
        scheduleWhosWhoRefresh(session, activeBookId, position, false);
        readerView.closeTocIfNarrow();
        ensureFocusInsideViewport();
        announceStatus(`Moved to heading level ${moved.level}: "${moved.text}".`);
        if (wasMoPlaying && isMediaOverlaySession(session)) {
          void session.mediaOverlay!.start(position.sectionIndex, moved.id ?? undefined);
        }
      } else {
        announceError(`Could not navigate to heading "${heading.text}".`);
      }
    } catch (err) {
      if (activeSession === session) {
        announceError(describeError(err));
      }
    } finally {
      isExplicitJump = false;
    }
  };

  const handleNavigateHeading = async (direction: 'next' | 'previous'): Promise<void> => {
    const session = activeSession;
    if (!session || !session.navigateHeading) {
      return;
    }
    const wasMoPlaying = isMediaOverlayPlaying(session);
    pushNavigationHistory(session.currentPosition());
    isExplicitJump = true;
    try {
      const moved = await session.navigateHeading(direction);
      if (activeSession !== session) {
        return;
      }
      stopReadAloud();
      if (moved) {
        const position = session.currentPosition();
        readerView.closeExternalLink();
        readerView.closeFootnote();
        readerView.updateSectionControls(session, position);
        readerView.syncHeadings?.(session, moved.indexInSection);
        syncTrackedPosition(position);
        if (activeBookId) {
          void positionStore.savePosition(activeBookId, position);
        }
        scheduleWhosWhoRefresh(session, activeBookId, position, false);
        ensureFocusInsideViewport();
        announceStatus(`Moved to heading level ${moved.level}: "${moved.text}".`);
        if (wasMoPlaying && isMediaOverlaySession(session)) {
          void session.mediaOverlay!.start(position.sectionIndex, moved.id ?? undefined);
        }
      } else {
        announceStatus(direction === 'next' ? 'No next heading.' : 'No previous heading.');
      }
    } catch (err) {
      if (activeSession === session) {
        announceError(describeError(err));
      }
    } finally {
      isExplicitJump = false;
    }
  };

  const handleSelectPageListItem = async (item: PageListItem): Promise<void> => {
    if (!activeSession) {
      return;
    }
    const session = activeSession;
    const wasMoPlaying = isMediaOverlayPlaying(session);
    pushNavigationHistory(session.currentPosition());
    stopReadAloud();
    isExplicitJump = true;
    try {
      const nextPosition = session.goToPageListItem
        ? await session.goToPageListItem(item)
        : await session.goToHref(item.href);
      if (activeSession !== session) {
        return;
      }
      if (nextPosition) {
        readerView.closeExternalLink();
        readerView.closeFootnote();
        readerView.tocPanel.setActivePageHref(item.href);
        readerView.updateSectionControls(session, nextPosition);
        syncTrackedPosition(nextPosition);
        if (activeBookId) {
          void positionStore.savePosition(activeBookId, nextPosition);
        }
        scheduleWhosWhoRefresh(session, activeBookId, nextPosition, false);
        readerView.closeTocIfNarrow();
        ensureFocusInsideViewport();
        announceStatus(`Moved to print page "${item.label}".`);
        const pageFragment = extractHrefFragment(item.href);
        lastNavigatedFragment = pageFragment
          ? { sectionIndex: nextPosition.sectionIndex, fragment: pageFragment }
          : null;
        if (wasMoPlaying && isMediaOverlaySession(session)) {
          lastNavigatedFragment = null;
          void session.mediaOverlay!.start(nextPosition.sectionIndex, pageFragment);
        }
      } else {
        announceError(`Could not navigate to print page "${item.label}".`);
      }
    } catch (err) {
      if (activeSession === session) {
        announceError(describeError(err));
      }
    } finally {
      isExplicitJump = false;
    }
  };

  const handleJumpToPageQuery = async (query: string): Promise<void> => {
    if (!activeSession) {
      return;
    }
    const pageList = activeSession.pageList ?? [];
    const trimmed = query.trim();
    if (trimmed.length === 0) {
      const message = 'Enter a print page number or label.';
      readerView.tocPanel.setPageJumpError(message);
      announceStatus(message, { userAction: true });
      readerView.tocPanel.focusPageJumpInput();
      return;
    }
    const match = findPageListItem(pageList, trimmed);
    if (!match) {
      const message = `Print page "${trimmed}" not found.`;
      readerView.tocPanel.setPageJumpError(message);
      announceStatus(message, { userAction: true });
      readerView.tocPanel.focusPageJumpInput();
      return;
    }
    readerView.tocPanel.setPageJumpError(null);
    await handleSelectPageListItem(match);
  };

  const handleOpenPageJumpShortcut = (): void => {
    if (!activeSession) {
      return;
    }
    if ((activeSession.pageList?.length ?? 0) === 0) {
      announceStatus('This book does not have a print page list.', { userAction: true });
      return;
    }
    readerView.openPagesTab?.();
  };

  const handleSelectSearchMatch = async (match: SearchMatch): Promise<void> => {
    if (!activeSession) {
      return;
    }
    const session = activeSession;
    const wasMoPlaying = isMediaOverlayPlaying(session);
    pushNavigationHistory(session.currentPosition());
    stopReadAloud();
    let nextPosition: BookPosition | null;
    isExplicitJump = true;
    try {
      nextPosition = await session.goToSearchMatch(match);
    } catch (err) {
      if (activeSession === session) {
        announceError(describeError(err));
      }
      return;
    } finally {
      isExplicitJump = false;
    }
    if (activeSession !== session) {
      return;
    }

    if (nextPosition) {
      readerView.closeExternalLink();
      readerView.closeFootnote();
      readerView.searchPanel.setActiveMatch(match.cfi);
      readerView.updateSectionControls(session, nextPosition);
      syncTrackedPosition(nextPosition);
      if (activeBookId) {
        void positionStore.savePosition(activeBookId, nextPosition);
      }
      scheduleWhosWhoRefresh(session, activeBookId, nextPosition, false);
      readerView.closeSearchIfNarrow();
      readerView.viewport.focus();
      const total = session.sections.length;
      const current = nextPosition.sectionIndex + 1;
      announceStatus(`Moved to match in ${match.sectionTitle}, Section ${current} of ${total}.`);
      if (wasMoPlaying && isMediaOverlaySession(session)) {
        void session.mediaOverlay!.start(nextPosition.sectionIndex);
      }
    } else {
      announceError('Could not navigate to that search match.');
    }
  };

  const resolveBookmarkSectionTitle = (session: BookSession, sectionIndex: number): string => {
    const rawTitle = session.sections[sectionIndex]?.title;
    if (typeof rawTitle === 'string') {
      const trimmed = rawTitle.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
    return `Section ${sectionIndex + 1}`;
  };

  const sortBookBookmarks = (bookmarks: readonly StoredBookmark[]): StoredBookmark[] =>
    [...bookmarks].sort(
      (a, b) =>
        a.sectionIndex - b.sectionIndex ||
        a.characterOffset - b.characterOffset ||
        a.createdAt - b.createdAt ||
        a.id.localeCompare(b.id),
    );

  const handleToggleBookmark = async (): Promise<void> => {
    if (!activeSession || bookmarkMutationInFlight) {
      return;
    }
    const session = activeSession;
    if (!activeBookId && pendingBookSave !== null) {
      await pendingBookSave.catch(() => {});
      if (activeSession !== session) {
        return;
      }
    }
    if (!activeBookId) {
      announceError('Bookmarks are unavailable because this book could not be saved to your library.');
      return;
    }
    const bookId = activeBookId;
    const position = session.currentPosition();
    bookmarkMutationInFlight = true;
    try {
      const existing = findBookmarkAtPosition(currentBookmarks, position);
      if (existing) {
        await store.deleteBookmark(existing.id);
        if (activeSession !== session || activeBookId !== bookId) {
          return;
        }
        currentBookmarks = currentBookmarks.filter((item) => item.id !== existing.id);
        renderBookmarksList(session.currentPosition());
        announceStatus(`Removed bookmark in ${existing.sectionTitle}.`);
        return;
      }

      const rawCfi = typeof position.cfi === 'string' ? position.cfi.trim() : '';
      if (rawCfi.length === 0) {
        announceError('Could not save bookmark for this location.');
        return;
      }
      const sectionTitle = resolveBookmarkSectionTitle(session, position.sectionIndex);
      const snippet =
        typeof session.readSnippetAt === 'function'
          ? await session.readSnippetAt(position).catch(() => '')
          : '';
      if (activeSession !== session || activeBookId !== bookId) {
        return;
      }

      const saved = await store.saveBookmark({
        bookId,
        cfi: rawCfi,
        sectionIndex: position.sectionIndex,
        characterOffset: position.characterOffset,
        sectionTitle,
        snippet,
      });
      if (isMediaOverlaySession(session)) {
        const moFragment = extractHrefFragment(session.mediaOverlay!.getSnapshot().activeHref);
        if (moFragment) {
          bookmarkMediaOverlayFragments.set(saved.id, moFragment);
        }
      }
      if (activeSession !== session || activeBookId !== bookId) {
        return;
      }
      currentBookmarks = sortBookBookmarks([...currentBookmarks.filter((item) => item.id !== saved.id), saved]);
      renderBookmarksList(session.currentPosition());
      announceStatus(`Bookmarked ${saved.sectionTitle}.`);
    } catch (err) {
      if (activeSession === session) {
        announceError(describeError(err));
      }
    } finally {
      bookmarkMutationInFlight = false;
    }
  };

  const handleSelectBookmark = async (bookmark: StoredBookmark): Promise<void> => {
    if (!activeSession) {
      return;
    }
    const session = activeSession;
    const wasMoPlaying = isMediaOverlayPlaying(session);
    pushNavigationHistory(session.currentPosition());
    stopReadAloud();
    let nextPosition: BookPosition | null;
    isExplicitJump = true;
    try {
      nextPosition = await session.goToCfi(bookmark.cfi, bookmark.sectionIndex);
    } catch (err) {
      if (activeSession === session) {
        announceError(describeError(err));
      }
      return;
    } finally {
      isExplicitJump = false;
    }
    if (activeSession !== session) {
      return;
    }

    if (nextPosition) {
      readerView.closeExternalLink();
      readerView.closeFootnote();
      readerView.updateSectionControls(session, nextPosition);
      syncTrackedPosition(nextPosition);
      readerView.setBookmarked(true);
      readerView.bookmarksPanel.setActiveBookmark(bookmark.id);
      if (activeBookId) {
        void positionStore.savePosition(activeBookId, nextPosition);
      }
      scheduleWhosWhoRefresh(session, activeBookId, nextPosition, false);
      readerView.closeBookmarksIfNarrow();
      readerView.viewport.focus();
      const total = session.sections.length;
      const current = nextPosition.sectionIndex + 1;
      announceStatus(`Moved to bookmark in ${bookmark.sectionTitle}, Section ${current} of ${total}.`);
      const bookmarkFragment = bookmarkMediaOverlayFragments.get(bookmark.id);
      lastNavigatedFragment = bookmarkFragment
        ? { sectionIndex: nextPosition.sectionIndex, fragment: bookmarkFragment }
        : null;
      if (wasMoPlaying && isMediaOverlaySession(session)) {
        lastNavigatedFragment = null;
        void session.mediaOverlay!.start(nextPosition.sectionIndex, bookmarkFragment);
      }
    } else {
      announceError(`Could not navigate to bookmark in ${bookmark.sectionTitle}.`);
    }
  };

  const handleRemoveBookmark = async (bookmark: StoredBookmark): Promise<void> => {
    if (!activeSession || bookmarkMutationInFlight) {
      return;
    }
    const session = activeSession;
    const bookId = activeBookId;
    const removedIndex = currentBookmarks.findIndex((item) => item.id === bookmark.id);
    bookmarkMutationInFlight = true;
    try {
      await store.deleteBookmark(bookmark.id);
      if (activeSession !== session || activeBookId !== bookId) {
        return;
      }
      currentBookmarks = currentBookmarks.filter((item) => item.id !== bookmark.id);
      renderBookmarksList(session.currentPosition());
      if (readerView.isBookmarksOpen()) {
        readerView.bookmarksPanel.focusBookmarkAt(removedIndex >= 0 ? removedIndex : 0);
      }
      announceStatus(`Removed bookmark in ${bookmark.sectionTitle}.`);
    } catch (err) {
      if (activeSession === session) {
        announceError(describeError(err));
      }
    } finally {
      bookmarkMutationInFlight = false;
    }
  };

  const sortBookHighlights = (highlights: readonly StoredHighlight[]): StoredHighlight[] =>
    [...highlights].sort(
      (a, b) =>
        a.sectionIndex - b.sectionIndex ||
        a.characterOffset - b.characterOffset ||
        a.createdAt - b.createdAt ||
        a.id.localeCompare(b.id),
    );

  const saveHighlightFromSelection = async (
    selection: HighlightSelection,
    rawNote: string,
  ): Promise<void> => {
    if (!activeSession || highlightMutationInFlight) {
      return;
    }
    const session = activeSession;
    if (!activeBookId && pendingBookSave !== null) {
      await pendingBookSave.catch(() => {});
      if (activeSession !== session) {
        return;
      }
    }
    if (!activeBookId) {
      announceError('Highlights are unavailable because this book could not be saved to your library.');
      return;
    }
    if (typeof store.saveHighlight !== 'function') {
      announceError('Highlights are unavailable in this storage backend.');
      return;
    }
    const bookId = activeBookId;
    const sectionTitle = resolveBookmarkSectionTitle(session, selection.sectionIndex);
    highlightMutationInFlight = true;
    try {
      const saved = await store.saveHighlight({
        bookId,
        cfi: selection.cfi,
        sectionIndex: selection.sectionIndex,
        characterOffset: selection.characterOffset,
        sectionTitle,
        text: selection.text,
        note: rawNote,
      });
      if (activeSession !== session || activeBookId !== bookId) {
        return;
      }
      currentHighlights = sortBookHighlights([
        ...currentHighlights.filter((item) => item.id !== saved.id),
        saved,
      ]);
      const focusWasInHighlightsPanel =
        typeof document !== 'undefined' &&
        (readerView.highlightsPanel?.containsTarget(document.activeElement) ?? false);
      session.clearHighlightSelection?.();
      setPendingHighlightSelection(null);
      if (readerView.highlightsPanel?.noteInput) {
        readerView.highlightsPanel.noteInput.value = '';
      }
      renderHighlightsList();
      readerView.highlightsPanel?.setActiveHighlight(saved.id);
      if (focusWasInHighlightsPanel && readerView.isHighlightsOpen?.()) {
        const focused = readerView.highlightsPanel?.focusHighlightById(saved.id) ?? false;
        if (!focused) {
          readerView.highlightsPanel?.focusSelectCurrent();
        }
      }
      announceStatus(
        saved.note.length > 0
          ? `Added highlight with note in ${saved.sectionTitle}.`
          : `Added highlight in ${saved.sectionTitle}.`,
      );
    } catch (err) {
      if (activeSession === session) {
        announceError(describeError(err));
      }
    } finally {
      highlightMutationInFlight = false;
    }
  };

  const handleQuickHighlight = async (): Promise<void> => {
    if (!activeSession) {
      return;
    }
    let selection = pendingHighlightSelection ?? activeSession.getSelectedTextRange?.() ?? null;
    if (!selection) {
      selection = activeSession.selectSentenceForHighlight?.('current', false) ?? null;
    }
    if (!selection) {
      announceError('Select text or open Highlights to choose a sentence to highlight.');
      return;
    }
    await saveHighlightFromSelection(selection, '');
  };

  const handleOpenHighlightNoteComposer = (): void => {
    if (!activeSession) {
      return;
    }
    let selection = pendingHighlightSelection ?? activeSession.getSelectedTextRange?.() ?? null;
    if (!selection) {
      selection = activeSession.selectSentenceForHighlight?.('current', false) ?? null;
    }
    if (selection) {
      setPendingHighlightSelection(selection);
    }
    readerView.setHighlightsOpen?.(true);
    if (selection !== null) {
      readerView.highlightsPanel?.focusNoteInput();
    }
  };

  const handleSelectHighlightSentence = (step: HighlightSentenceStep, extend: boolean): void => {
    if (!activeSession) {
      return;
    }
    const selection = activeSession.selectSentenceForHighlight?.(step, extend) ?? null;
    if (!selection) {
      announceError('No text available to select in this section.');
      return;
    }
    setPendingHighlightSelection(selection);
    const preview = selection.text.length > 80 ? `${selection.text.slice(0, 77)}...` : selection.text;
    announceStatus(extend ? `Extended selection: "${preview}"` : `Selected sentence: "${preview}"`);
  };

  const handleClearHighlightSelection = (): void => {
    activeSession?.clearHighlightSelection?.();
    setPendingHighlightSelection(null);
    announceStatus('Cleared highlight selection.');
  };

  const handleSaveNewHighlight = async (note: string): Promise<void> => {
    if (!activeSession) {
      return;
    }
    const selection = pendingHighlightSelection ?? activeSession.getSelectedTextRange?.() ?? null;
    if (!selection) {
      announceError('Select a sentence or passage before saving a highlight.');
      return;
    }
    await saveHighlightFromSelection(selection, note);
  };

  const handleSelectHighlight = async (highlight: StoredHighlight): Promise<void> => {
    if (!activeSession) {
      return;
    }
    stopReadAloud();
    const session = activeSession;
    let nextPosition: BookPosition | null;
    try {
      nextPosition = await session.goToCfi(highlight.cfi, highlight.sectionIndex);
    } catch (err) {
      if (activeSession === session) {
        announceError(describeError(err));
      }
      return;
    }
    if (activeSession !== session) {
      return;
    }

    if (nextPosition) {
      readerView.closeExternalLink();
      readerView.closeFootnote();
      readerView.updateSectionControls(session, nextPosition);
      syncTrackedPosition(nextPosition);
      readerView.highlightsPanel?.setActiveHighlight(highlight.id);
      if (activeBookId) {
        void positionStore.savePosition(activeBookId, nextPosition);
      }
      scheduleWhosWhoRefresh(session, activeBookId, nextPosition, false);
      readerView.closeHighlightsIfNarrow?.();
      readerView.viewport.focus();
      const total = session.sections.length;
      const current = nextPosition.sectionIndex + 1;
      announceStatus(`Moved to highlight in ${highlight.sectionTitle}, Section ${current} of ${total}.`);
    } else {
      announceError(`Could not navigate to highlight in ${highlight.sectionTitle}.`);
    }
  };

  const handleSaveHighlightNote = async (highlight: StoredHighlight, rawNote: string): Promise<void> => {
    if (!activeSession || highlightMutationInFlight || typeof store.saveHighlight !== 'function') {
      return;
    }
    const session = activeSession;
    const bookId = activeBookId;
    if (!bookId) {
      return;
    }
    highlightMutationInFlight = true;
    try {
      const saved = await store.saveHighlight({
        id: highlight.id,
        bookId,
        cfi: highlight.cfi,
        sectionIndex: highlight.sectionIndex,
        characterOffset: highlight.characterOffset,
        sectionTitle: highlight.sectionTitle,
        text: highlight.text,
        note: rawNote,
        createdAt: highlight.createdAt,
      });
      if (activeSession !== session || activeBookId !== bookId) {
        return;
      }
      currentHighlights = sortBookHighlights([
        ...currentHighlights.filter((item) => item.id !== saved.id),
        saved,
      ]);
      renderHighlightsList();
      readerView.highlightsPanel?.setActiveHighlight(saved.id);
      if (readerView.isHighlightsOpen?.()) {
        const focused = readerView.highlightsPanel?.focusEditButton(saved.id) ?? false;
        if (!focused) {
          readerView.highlightsPanel?.focusHeading();
        }
      }
      announceStatus(
        saved.note.length > 0
          ? `Saved note on highlight in ${saved.sectionTitle}.`
          : `Cleared note on highlight in ${saved.sectionTitle}.`,
      );
    } catch (err) {
      if (activeSession === session) {
        announceError(describeError(err));
      }
    } finally {
      highlightMutationInFlight = false;
    }
  };

  const handleRemoveHighlight = async (highlight: StoredHighlight): Promise<void> => {
    if (!activeSession || highlightMutationInFlight || typeof store.deleteHighlight !== 'function') {
      return;
    }
    const session = activeSession;
    const bookId = activeBookId;
    const removedIndex = currentHighlights.findIndex((item) => item.id === highlight.id);
    highlightMutationInFlight = true;
    try {
      await store.deleteHighlight(highlight.id);
      if (activeSession !== session || activeBookId !== bookId) {
        return;
      }
      currentHighlights = currentHighlights.filter((item) => item.id !== highlight.id);
      renderHighlightsList();
      if (readerView.isHighlightsOpen?.()) {
        readerView.highlightsPanel?.focusHighlightAt(removedIndex >= 0 ? removedIndex : 0);
      }
      announceStatus(`Removed highlight in ${highlight.sectionTitle}.`);
    } catch (err) {
      if (activeSession === session) {
        announceError(describeError(err));
      }
    } finally {
      highlightMutationInFlight = false;
    }
  };

  const handleExportNotes = (): void => {
    if (!activeSession) {
      return;
    }
    const bookmarkCount = currentBookmarks.length;
    const highlightCount = currentHighlights.length;
    if (bookmarkCount === 0 && highlightCount === 0) {
      return;
    }
    try {
      const filename = buildAnnotationsFilename(activeSession.metadata.title);
      const markdown = formatAnnotationsMarkdown({
        title: activeSession.metadata.title,
        authors: activeSession.metadata.authors,
        bookmarks: currentBookmarks,
        highlights: currentHighlights,
      });
      downloadMarkdownFile(filename, markdown);
      const parts: string[] = [];
      if (bookmarkCount > 0) {
        parts.push(bookmarkCount === 1 ? '1 bookmark' : `${bookmarkCount} bookmarks`);
      }
      if (highlightCount > 0) {
        parts.push(highlightCount === 1 ? '1 highlight' : `${highlightCount} highlights`);
      }
      announceStatus(`Exported ${parts.join(' and ')} to ${filename}.`, { userAction: true });
    } catch (err) {
      announceError(`Could not export notes: ${describeError(err)}`);
    }
  };

  const showReaderView = (session: BookSession): void => {
    clearNavigationHistory();
    syncTrackedPosition(session.currentPosition());
    readAloud.setBookLanguage(session.metadata.language);
    if (unsubscribeMediaOverlay) {
      unsubscribeMediaOverlay();
      unsubscribeMediaOverlay = null;
      setPoliteAnnouncementsSuppressed(false);
    }
    if (session.hasMediaOverlays && session.mediaOverlay) {
      session.mediaOverlay.setRate(preferredReadAloudRate);
      session.mediaOverlay.setVoiceURI?.(preferredReadAloudVoiceURI);
      unsubscribeMediaOverlay = session.mediaOverlay.subscribe((snapshot) => {
        if (activeSession !== session) {
          return;
        }
        readerView.setReadAloudState(snapshot.state);
        setPoliteAnnouncementsSuppressed(snapshot.state === 'playing');
        readAloudMediaSession.setPlaybackState(
          snapshot.state === 'playing' ? 'playing' : snapshot.state === 'paused' ? 'paused' : 'none',
        );
        if (snapshot.sectionIndex >= 0) {
          syncReadAloudMediaMetadata(session, snapshot.sectionIndex);
          const frag = extractHrefFragment(snapshot.activeHref);
          if (frag) {
            saveMediaOverlayFragment(activeBookId, snapshot.sectionIndex, frag);
          }
        }
      });
    }
    libraryView.setHidden(true);
    skipLink.setAttribute('href', '#reader-viewport');
    const title = session.metadata.title;
    status.setHeading(title, session.metadata.titleDir);
    document.title = `${title} — ${appTitle()}`;
    readerView.showSession(session);
    readerView.setReadAloudRate?.(preferredReadAloudRate);
    readerView.setReadAloudVoices?.(readAloud.getVoices(), preferredReadAloudVoiceURI);
    readerView.setReadAloudAnnounceImages?.(preferredReadAloudAnnounceImages);
    readerView.setReadAloudHighlightStyle?.(preferredReadAloudHighlightStyle);
  };

  const openStoredBook = async (id: string, isStartupRestore = false): Promise<void> => {
    const requestToken = ++openRequestToken;
    markOpenStart();
    clearPendingUndo();
    try {
      const [record, savedPosition, bookmarks, highlights, illustrations] = await Promise.all([
        store.getBook(id),
        positionStore.getPosition(id).catch(() => null),
        typeof store.listBookmarks === 'function' ? store.listBookmarks(id).catch(() => []) : Promise.resolve([]),
        typeof store.listHighlights === 'function' ? store.listHighlights(id).catch(() => []) : Promise.resolve([]),
        typeof store.listIllustrations === 'function'
          ? store.listIllustrations(id).catch(() => [])
          : Promise.resolve([]),
      ]);
      if (requestToken !== openRequestToken) {
        return;
      }
      if (!record) {
        removeMediaOverlayFragment(id);
        await positionStore.removeBookPosition(id).catch(() => {});
        if (requestToken !== openRequestToken) {
          return;
        }
        if (!isStartupRestore) {
          announceError('Could not find that book in your local library.');
        }
        await refreshLibraryList();
        return;
      }

      const initialPosition: BookPosition | undefined = savedPosition
        ? {
            sectionIndex: savedPosition.sectionIndex,
            characterOffset: savedPosition.characterOffset,
            ...(savedPosition.cfi !== undefined ? { cfi: savedPosition.cfi } : {}),
          }
        : undefined;

      await closeActiveSession();
      if (requestToken !== openRequestToken) {
        return;
      }
      analysisRunner.warmup?.();
      void loadWhosWhoAnalysis().catch(() => undefined);
      const session = await renderer.open(record.data, {
        ...(explicitLayoutPreference !== undefined ? { layout: explicitLayoutPreference } : {}),
        typography: preferredTypography,
        ...(preferredTheme !== undefined ? { theme: preferredTheme } : {}),
        readAloudHighlightStyle: preferredReadAloudHighlightStyle,
        ...(initialPosition !== undefined ? { initialPosition } : {}),
      });
      if (requestToken !== openRequestToken) {
        await session.close().catch(() => {});
        return;
      }
      activeSession = session;
      activeBookId = id;
      currentBookmarks = bookmarks;
      currentHighlights = sortBookHighlights(highlights);
      currentIllustrations = illustrations;
      showReaderView(session);
      markFirstPageRendered(requestToken);
      void store.touchBook(id).catch(() => {});
      void positionStore.savePosition(id, session.currentPosition());
      renderBookmarksList(session.currentPosition());
      renderHighlightsList();
      syncSavedIllustrations(session.currentPosition(), { force: true });
      scheduleWhosWhoRefresh(session, id, session.currentPosition(), false);
      const layoutNote = session.supportsLayoutSwitching
        ? ''
        : session.currentLayout() === 'paginated'
          ? ' Fixed-layout book: layout switching is unavailable. Typography settings are unavailable.'
          : ' Roll-layout book: layout switching is unavailable. Typography settings are unavailable.';
      const mediaOverlayNote = session.hasMediaOverlays ? ' Media overlays available.' : '';
      announceStatus(`Opened "${session.metadata.title}".${layoutNote}${mediaOverlayNote}`);
    } catch (err) {
      if (requestToken !== openRequestToken) {
        return;
      }
      await closeActiveSession();
      if (isAppUpdatedError(err)) {
        announceAppUpdated();
      } else {
        announceError(describeError(err));
      }
    }
  };

  const removeStoredBook = async (book: StoredBookMetadata): Promise<void> => {
    clearPendingUndo();
    const removedIndex = currentBooks.findIndex((item) => item.id === book.id);
    try {
      const [record, savedPosition, savedBookmarks, savedHighlights] = await Promise.all([
        store.getBook(book.id).catch(() => null),
        positionStore.getPosition(book.id).catch(() => null),
        typeof store.listBookmarks === 'function' ? store.listBookmarks(book.id).catch(() => []) : Promise.resolve([]),
        typeof store.listHighlights === 'function'
          ? store.listHighlights(book.id).catch(() => [])
          : Promise.resolve([]),
      ]);
      await store.deleteBook(book.id);
      for (const key of aiChapterMemoryCache.keys()) {
        if (key.startsWith(`${book.id}:`)) {
          aiChapterMemoryCache.delete(key);
        }
      }
      if (currentBookCorrectionsBookId === book.id) {
        currentBookCorrectionsBookId = null;
        currentBookCorrections = EMPTY_AI_BOOK_CORRECTIONS;
      }
      if (lastMediaOverlayFragment?.bookId === book.id) {
        lastMediaOverlayFragment = null;
      }
      for (const bm of savedBookmarks) {
        bookmarkMediaOverlayFragments.delete(bm.id);
      }
      removeMediaOverlayFragment(book.id);
      await positionStore.removeBookPosition(book.id).catch(() => {});
      const remaining = await refreshLibraryList();
      if (record) {
        pendingUndo = { record, savedPosition, savedBookmarks, savedHighlights };
        status.announceStatus(`Removed "${book.title}" from your library.`, {
          ariaLabel: `Undo removing ${book.title}`,
        });
      } else {
        announceStatus(`Removed "${book.title}" from your library.`);
      }
      if (remaining.length > 0) {
        const targetIndex = Math.min(Math.max(0, removedIndex), remaining.length - 1);
        libraryView.focusBookOrOpenButton(remaining[targetIndex]?.id);
      } else {
        libraryView.focusBookOrOpenButton();
      }
    } catch (err) {
      announceError(describeError(err));
    }
  };

  const undoLastRemoval = async (): Promise<void> => {
    const item = pendingUndo;
    if (!item) {
      status.hideUndoAction();
      return;
    }
    clearPendingUndo();
    try {
      const { metadata, data } = item.record;
      const restored = await store.saveBook({
        id: metadata.id,
        title: metadata.title,
        ...(metadata.titleDir !== undefined ? { titleDir: metadata.titleDir } : {}),
        authors: metadata.authors,
        ...(metadata.authorDirs !== undefined ? { authorDirs: metadata.authorDirs } : {}),
        ...(metadata.language !== undefined ? { language: metadata.language } : {}),
        fileName: metadata.fileName,
        data,
      });
      if (item.savedPosition) {
        await store.saveReadingPosition(item.savedPosition).catch(() => {});
      }
      for (const bookmark of item.savedBookmarks) {
        await store
          .saveBookmark({
            id: bookmark.id,
            bookId: restored.id,
            cfi: bookmark.cfi,
            sectionIndex: bookmark.sectionIndex,
            characterOffset: bookmark.characterOffset,
            sectionTitle: bookmark.sectionTitle,
            snippet: bookmark.snippet,
            createdAt: bookmark.createdAt,
          })
          .catch(() => {});
      }
      if (typeof store.saveHighlight === 'function') {
        for (const highlight of item.savedHighlights) {
          await store
            .saveHighlight({
              id: highlight.id,
              bookId: restored.id,
              cfi: highlight.cfi,
              sectionIndex: highlight.sectionIndex,
              characterOffset: highlight.characterOffset,
              sectionTitle: highlight.sectionTitle,
              text: highlight.text,
              note: highlight.note,
              createdAt: highlight.createdAt,
              updatedAt: highlight.updatedAt,
            })
            .catch(() => {});
        }
      }
      await refreshLibraryList();
      libraryView.focusBookOrOpenButton(restored.id);
      announceStatus(`Restored "${restored.title}" to your library.`);
    } catch (err) {
      announceError(describeError(err));
    }
  };

  const handleIncomingFile = async (file: File): Promise<void> => {
    const requestToken = ++openRequestToken;
    markOpenStart();
    clearPendingUndo();
    try {
      if (file.size > EPUB_ARCHIVE_LIMITS.maxCompressedBytes) {
        throw new UnsafeEpubArchiveError([
          {
            code: 'MAX_COMPRESSED_BYTES_EXCEEDED',
            message: `Archive compressed size (${file.size} bytes) exceeds limit (${EPUB_ARCHIVE_LIMITS.maxCompressedBytes} bytes).`,
          },
        ]);
      }
      const buffer = await file.arrayBuffer();
      if (requestToken !== openRequestToken) {
        return;
      }
      await closeActiveSession();
      if (requestToken !== openRequestToken) {
        return;
      }

      // Open through the concrete foliate-js adapter (runs Layer 1 ZIP pre-validation,
      // Layer 2 DOM/CSS sanitization, and Layer 3 per-document CSP injection).
      analysisRunner.warmup?.();
      void loadWhosWhoAnalysis().catch(() => undefined);
      const session = await renderer.open(buffer, {
        ...(explicitLayoutPreference !== undefined ? { layout: explicitLayoutPreference } : {}),
        typography: preferredTypography,
        ...(preferredTheme !== undefined ? { theme: preferredTheme } : {}),
        readAloudHighlightStyle: preferredReadAloudHighlightStyle,
      });
      if (requestToken !== openRequestToken) {
        await session.close().catch(() => {});
        return;
      }

      const layoutNote = session.supportsLayoutSwitching
        ? ''
        : session.currentLayout() === 'paginated'
          ? ' Fixed-layout book: layout switching is unavailable. Typography settings are unavailable.'
          : ' Roll-layout book: layout switching is unavailable. Typography settings are unavailable.';
      const mediaOverlayNote = session.hasMediaOverlays ? ' Media overlays available.' : '';

      // Show the first page immediately without blocking on IndexedDB hashing/persistence
      activeSession = session;
      activeBookId = null;
      currentBookmarks = [];
      currentHighlights = [];
      currentIllustrations = [];
      showReaderView(session);
      announceStatus(`Opened "${session.metadata.title}" — saving to your library.${layoutNote}${mediaOverlayNote}`);
      markFirstPageRendered(requestToken);
      renderBookmarksList(session.currentPosition());
      renderHighlightsList();
      syncSavedIllustrations(session.currentPosition(), { force: true });

      // Persist the EPUB to IndexedDB off the first-page critical path
      const saveTask = (async () => {
        await new Promise<void>((resolve) => {
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => setTimeout(resolve, 0));
          } else {
            setTimeout(resolve, 0);
          }
        });
        let savedId: string | null = null;
        let storageWarning: string | null = null;
        try {
          const saved = await store.saveBook({
            title: session.metadata.title,
            ...(session.metadata.titleDir !== undefined ? { titleDir: session.metadata.titleDir } : {}),
            authors: session.metadata.authors,
            ...(session.metadata.authorDirs !== undefined ? { authorDirs: session.metadata.authorDirs } : {}),
            ...(session.metadata.language !== undefined ? { language: session.metadata.language } : {}),
            fileName: file.name || `${session.metadata.title}.epub`,
            data: buffer,
          });
          savedId = saved.id;
        } catch (storageErr) {
          storageWarning = describeError(storageErr);
        }

        if (requestToken !== openRequestToken || activeSession !== session) {
          return;
        }

        const [bookmarks, highlights, illustrations] = await Promise.all([
          savedId && typeof store.listBookmarks === 'function'
            ? store.listBookmarks(savedId).catch(() => [])
            : Promise.resolve([]),
          savedId && typeof store.listHighlights === 'function'
            ? store.listHighlights(savedId).catch(() => [])
            : Promise.resolve([]),
          savedId && typeof store.listIllustrations === 'function'
            ? store.listIllustrations(savedId).catch(() => [])
            : Promise.resolve([]),
        ]);
        if (requestToken !== openRequestToken || activeSession !== session) {
          return;
        }

        activeBookId = savedId;
        currentBookmarks = bookmarks;
        currentHighlights = sortBookHighlights(highlights);
        currentIllustrations = illustrations;
        if (savedId) {
          void positionStore.savePosition(savedId, session.currentPosition());
        }
        renderBookmarksList(session.currentPosition());
        renderHighlightsList();
        syncSavedIllustrations(session.currentPosition(), { force: true });
        scheduleWhosWhoRefresh(session, savedId, session.currentPosition(), false);
        if (storageWarning) {
          announceError(`Opened "${session.metadata.title}", but could not save to library: ${storageWarning}`);
        } else {
          announceStatus(
            `Opened "${session.metadata.title}" and saved to your library.${layoutNote}${mediaOverlayNote}`,
          );
        }
      })();

      pendingBookSave = saveTask;
      void saveTask.finally(() => {
        if (pendingBookSave === saveTask) {
          pendingBookSave = null;
        }
      });
    } catch (err) {
      if (requestToken !== openRequestToken) {
        return;
      }
      await closeActiveSession();
      if (isAppUpdatedError(err)) {
        announceAppUpdated();
      } else {
        announceError(describeError(err));
      }
    }
  };

  const navigatePrevious = (): void => {
    if (!activeSession) return;
    const session = activeSession;
    const wasMoPlaying = isMediaOverlayPlaying(session);
    if (wasMoPlaying && isMediaOverlaySession(session)) {
      session.mediaOverlay!.pause();
    } else {
      stopReadAloud();
    }
    isSequentialNavigation = true;
    const action = isPaginatedNavigation(session) ? session.previousPage() : session.previousSection();
    void action
      .then((pos) => {
        if (pos && activeSession === session) {
          updateSectionControls(session, pos);
          if (
            wasMoPlaying &&
            isMediaOverlaySession(session) &&
            session.mediaOverlay!.getSnapshot().state === 'paused'
          ) {
            void session.mediaOverlay!.start(pos.sectionIndex);
          }
        } else if (
          wasMoPlaying &&
          activeSession === session &&
          isMediaOverlaySession(session) &&
          session.mediaOverlay!.getSnapshot().state === 'paused'
        ) {
          session.mediaOverlay!.resume();
        }
      })
      .catch((err: unknown) => {
        if (activeSession === session) {
          if (wasMoPlaying && isMediaOverlaySession(session)) {
            stopReadAloud();
          }
          announceError(describeError(err));
        }
      })
      .finally(() => {
        isSequentialNavigation = false;
      });
  };

  const navigateNext = (): void => {
    if (!activeSession) return;
    const session = activeSession;
    const wasMoPlaying = isMediaOverlayPlaying(session);
    if (wasMoPlaying && isMediaOverlaySession(session)) {
      session.mediaOverlay!.pause();
    } else {
      stopReadAloud();
    }
    isSequentialNavigation = true;
    const action = isPaginatedNavigation(session) ? session.nextPage() : session.nextSection();
    void action
      .then((pos) => {
        if (pos && activeSession === session) {
          updateSectionControls(session, pos);
          if (
            wasMoPlaying &&
            isMediaOverlaySession(session) &&
            session.mediaOverlay!.getSnapshot().state === 'paused'
          ) {
            void session.mediaOverlay!.start(pos.sectionIndex);
          }
        } else if (
          wasMoPlaying &&
          activeSession === session &&
          isMediaOverlaySession(session) &&
          session.mediaOverlay!.getSnapshot().state === 'paused'
        ) {
          session.mediaOverlay!.resume();
        }
      })
      .catch((err: unknown) => {
        if (activeSession === session) {
          if (wasMoPlaying && isMediaOverlaySession(session)) {
            stopReadAloud();
          }
          announceError(describeError(err));
        }
      })
      .finally(() => {
        isSequentialNavigation = false;
      });
  };

  readerView.bindKeyboardShortcuts(() => activeSession);

  // Flush reading position and stop active speech on pagehide and tab backgrounding
  window.addEventListener('pagehide', (event) => {
    stopReadAloud();
    void flushActivePosition();
    if (!event.persisted) {
      analysisRunner.destroy();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      void flushActivePosition();
    }
  });

  let aiTestState: AiKeyTestViewState = {
    status: 'idle',
    message: '',
  };
  let aiTestAbortController: AbortController | null = null;

  type ModelListState = {
    readonly status: 'idle' | 'loading' | 'loaded' | 'error';
    readonly models?: readonly { readonly id: string; readonly label: string }[];
    readonly message?: string;
  };

  // In-memory-only per-provider model list cache (never persisted to storage).
  const textAiModelsCache = new Map<string, readonly TextAiModelSuggestion[]>();
  let aiModelListState: ModelListState = { status: 'idle' };
  let aiModelsAbortController: AbortController | null = null;

  const getTextAiModelsCacheKey = (
    provider: SelectableAiProviderId = selectedAiProvider,
    localHost: LocalAiHost = selectedLocalAiHost,
    localPort: number = selectedLocalAiPort,
    customBaseUrl: string = selectedCustomAiBaseUrl,
  ): string => {
    if (provider === 'local') {
      return `local:${localHost}:${localPort}`;
    }
    if (provider === 'custom') {
      const validated = validateAndNormalizeCustomBaseUrl(customBaseUrl);
      return validated.ok ? `custom:${validated.normalizedBaseUrl}` : 'custom:';
    }
    return provider;
  };

  const cancelInFlightAiModelFetch = (): void => {
    if (aiModelsAbortController) {
      aiModelsAbortController.abort();
      aiModelsAbortController = null;
    }
  };

  const syncAiModelListStateFromCache = (): void => {
    const cached = textAiModelsCache.get(getTextAiModelsCacheKey());
    aiModelListState = cached ? { status: 'loaded', models: cached } : { status: 'idle' };
  };

  const cancelInFlightAiTest = (): void => {
    if (aiTestAbortController) {
      aiTestAbortController.abort();
      aiTestAbortController = null;
    }
  };

  const refreshAiModelList = async (options?: { readonly force?: boolean }): Promise<void> => {
    const provider = selectedAiProvider;
    const localHost = selectedLocalAiHost;
    const localPort = selectedLocalAiPort;
    const customBaseUrl = selectedCustomAiBaseUrl;
    const cacheKey = getTextAiModelsCacheKey(provider, localHost, localPort, customBaseUrl);

    if (!options?.force && textAiModelsCache.has(cacheKey)) {
      aiModelListState = { status: 'loaded', models: textAiModelsCache.get(cacheKey)! };
      syncAiSettingsView();
      return;
    }

    const apiKey = getStoredAiKeyForProvider(currentAiSettings, provider, customBaseUrl);
    const customValidated =
      provider === 'custom' ? validateAndNormalizeCustomBaseUrl(customBaseUrl) : null;

    if (provider === 'custom') {
      if (!customValidated || !customValidated.ok) {
        return;
      }
      if (!isCustomOriginAcknowledged(currentAiSettings, customValidated.normalizedBaseUrl)) {
        return;
      }
    } else if (providerRequiresApiKey(provider) && !apiKey) {
      return;
    }

    cancelInFlightAiModelFetch();
    const controller = new AbortController();
    aiModelsAbortController = controller;
    const cachedModels = textAiModelsCache.get(cacheKey);
    aiModelListState = {
      status: 'loading',
      ...(cachedModels ? { models: cachedModels } : {}),
      message: 'Loading models...',
    };
    syncAiSettingsView();

    const providerLabel = getTextAiProviderDisplayName(provider);
    let textProvidersMod: typeof import('../ai/text-providers') | null = null;
    try {
      textProvidersMod = await lazyImport(() => import('../ai/text-providers'));
      if (aiModelsAbortController !== controller) {
        return;
      }
      const models = await textProvidersMod.listTextAiModels({
        provider,
        apiKey,
        localHost,
        localPort,
        ...(provider === 'custom' && customValidated?.ok
          ? {
              customBaseUrl: customValidated.normalizedBaseUrl,
              apiKeyOrigin: apiKey !== null ? customValidated.origin : null,
            }
          : {}),
        signal: controller.signal,
      });
      if (
        aiModelsAbortController !== controller ||
        getTextAiModelsCacheKey() !== cacheKey
      ) {
        return;
      }
      aiModelsAbortController = null;
      textAiModelsCache.set(cacheKey, models);
      aiModelListState = { status: 'loaded', models };
      syncAiSettingsView();
    } catch (err) {
      if (aiModelsAbortController !== controller) {
        return;
      }
      aiModelsAbortController = null;
      if (
        textProvidersMod &&
        err instanceof textProvidersMod.TextAiProviderError &&
        err.code === 'ABORTED'
      ) {
        syncAiModelListStateFromCache();
        syncAiSettingsView();
        return;
      }
      textAiModelsCache.delete(cacheKey);
      if (getTextAiModelsCacheKey() !== cacheKey) {
        return;
      }
      aiModelListState = {
        status: 'error',
        message: `Couldn't load the model list from ${providerLabel}; showing Katha's defaults.`,
      };
      syncAiSettingsView();
    }
  };

  const syncAiSettingsView = (): void => {
    const activeKey = getStoredAiKeyForProvider(
      currentAiSettings,
      selectedAiProvider,
      selectedCustomAiBaseUrl,
    );
    const hasKey = activeKey !== null;
    const customAck =
      selectedAiProvider === 'custom' &&
      isCustomOriginAcknowledged(currentAiSettings, selectedCustomAiBaseUrl);
    const canEnable =
      selectedAiProvider === 'custom'
        ? customAck
        : !providerRequiresApiKey(selectedAiProvider) || hasKey;
    const enabled =
      canEnable &&
      currentAiSettings?.enabled === true &&
      normalizeTextAiProvider(currentAiSettings.provider) === selectedAiProvider;
    readerView.setAiSettings?.({
      enabled,
      hasKey,
      maskedKey: hasKey ? maskApiKey(activeKey) : '',
      provider: selectedAiProvider,
      model: selectedAiModel,
      localHost: selectedLocalAiHost,
      localPort: selectedLocalAiPort,
      customBaseUrl: selectedCustomAiBaseUrl,
      customOriginAcknowledged: customAck,
      testState: canEnable ? aiTestState : { status: 'idle', message: '' },
      modelListState: aiModelListState,
      requestCount: aiRequestCount,
    });
    const aiActive = isAiAssistanceActive();
    readerView.whosWhoPanel?.setAiStatus?.({
      enabled: aiActive,
      requestCount: aiRequestCount,
      fallback: aiActive ? aiFallbackReason : 'none',
      hasEarlierAiNotes: aiActive && aiHasEarlierNotes,
    });
  };

  const loadAiSettingsFromStorage = async (): Promise<void> => {
    if (typeof store.getAiSettings !== 'function') {
      currentAiSettings = null;
      selectedAiProvider = DEFAULT_TEXT_AI_PROVIDER;
      selectedAiModel = normalizeTextAiModel(DEFAULT_TEXT_AI_PROVIDER, undefined);
      selectedLocalAiHost = DEFAULT_LOCAL_AI_HOST;
      selectedLocalAiPort = DEFAULT_LOCAL_AI_PORT;
      selectedCustomAiBaseUrl = '';
      syncAiSettingsView();
      return;
    }
    try {
      currentAiSettings = await store.getAiSettings();
      selectedAiProvider = normalizeTextAiProvider(currentAiSettings?.provider);
      selectedAiModel = getStoredAiModelForProvider(currentAiSettings, selectedAiProvider);
      selectedLocalAiHost = normalizeLocalAiHost(currentAiSettings?.localHost);
      selectedLocalAiPort = normalizeLocalAiPort(currentAiSettings?.localPort);
      selectedCustomAiBaseUrl = currentAiSettings?.customBaseUrl ?? '';
    } catch {
      currentAiSettings = null;
      selectedAiProvider = DEFAULT_TEXT_AI_PROVIDER;
      selectedAiModel = normalizeTextAiModel(DEFAULT_TEXT_AI_PROVIDER, undefined);
      selectedLocalAiHost = DEFAULT_LOCAL_AI_HOST;
      selectedLocalAiPort = DEFAULT_LOCAL_AI_PORT;
      selectedCustomAiBaseUrl = '';
    }
    syncAiSettingsView();
  };

  let aiSettingsWritePending = false;
  const aiSettingsWriteWaiters: Array<() => void> = [];
  const runSerializedAiSettingsWrite = async (task: () => Promise<void>): Promise<void> => {
    if (aiSettingsWritePending) {
      await new Promise<void>((resolve) => {
        aiSettingsWriteWaiters.push(resolve);
      });
    }
    aiSettingsWritePending = true;
    try {
      await task();
    } finally {
      const next = aiSettingsWriteWaiters.shift();
      if (next) {
        next();
      } else {
        aiSettingsWritePending = false;
      }
    }
  };

  const handleSelectAiProvider = async (provider: SelectableAiProviderId): Promise<void> => {
    const nextProvider = normalizeTextAiProvider(provider);
    const providerLabel = getTextAiProviderDisplayName(nextProvider);
    cancelInFlightAiTest();
    cancelInFlightAiModelFetch();
    aiTestState = { status: 'idle', message: '' };
    selectedAiProvider = nextProvider;
    selectedAiModel = getStoredAiModelForProvider(currentAiSettings, nextProvider);
    syncAiModelListStateFromCache();

    await runSerializedAiSettingsWrite(async () => {
      if (currentAiSettings && typeof store.saveAiSettings === 'function') {
        const nextKey = getStoredAiKeyForProvider(
          currentAiSettings,
          nextProvider,
          selectedCustomAiBaseUrl,
        );
        const canKeepEnabled =
          currentAiSettings.enabled === true &&
          (nextProvider === 'custom'
            ? isCustomOriginAcknowledged(currentAiSettings, selectedCustomAiBaseUrl)
            : !providerRequiresApiKey(nextProvider) || nextKey !== null);
        const modelForProvider = getStoredAiModelForProvider(currentAiSettings, nextProvider);
        try {
          currentAiSettings = await store.saveAiSettings({
            enabled: canKeepEnabled,
            provider: nextProvider,
            model: modelForProvider,
            localHost: selectedLocalAiHost,
            localPort: selectedLocalAiPort,
            ...(selectedCustomAiBaseUrl ? { customBaseUrl: selectedCustomAiBaseUrl } : {}),
          });
        } catch {
          // Keep in-memory selection even if persistence fails.
        }
      }

      invalidateInFlightAiAnalysis();
      syncAiSettingsView();
      if (activeSession && readerView.isWhosWhoOpen?.()) {
        scheduleWhosWhoRefresh(activeSession, activeBookId, activeSession.currentPosition(), true);
      }
      announceStatus(`Selected ${providerLabel} as AI provider.`);
    });
  };

  const handleSaveCustomAiUrl = async (rawBaseUrl: string): Promise<void> => {
    const validated = validateAndNormalizeCustomBaseUrl(rawBaseUrl);
    if (!validated.ok) {
      announceError(validated.message);
      return;
    }
    cancelInFlightAiTest();
    cancelInFlightAiModelFetch();
    aiTestState = { status: 'idle', message: '' };
    selectedCustomAiBaseUrl = validated.normalizedBaseUrl;
    syncAiModelListStateFromCache();
    if (typeof store.saveAiSettings !== 'function') {
      syncAiSettingsView();
      announceError('Could not save custom endpoint URL because browser storage is unavailable.');
      return;
    }
    const saveAiSettings = store.saveAiSettings;
    await runSerializedAiSettingsWrite(async () => {
      try {
        const originAcknowledged = isCustomOriginAcknowledged(
          currentAiSettings,
          validated.normalizedBaseUrl,
        );
        const nextEnabled =
          currentAiSettings?.enabled === true &&
          normalizeTextAiProvider(currentAiSettings.provider) === 'custom' &&
          originAcknowledged;
        currentAiSettings = await saveAiSettings({
          enabled: nextEnabled,
          provider: 'custom',
          model: selectedAiModel,
          localHost: selectedLocalAiHost,
          localPort: selectedLocalAiPort,
          customBaseUrl: validated.normalizedBaseUrl,
        });
        selectedCustomAiBaseUrl = currentAiSettings.customBaseUrl ?? validated.normalizedBaseUrl;
        invalidateInFlightAiAnalysis();
        syncAiSettingsView();
        if (activeSession && readerView.isWhosWhoOpen?.()) {
          scheduleWhosWhoRefresh(activeSession, activeBookId, activeSession.currentPosition(), true);
        }
        announceStatus(`Saved custom endpoint origin ${validated.origin}. No network call was made.`);
      } catch {
        syncAiSettingsView();
        announceError('Could not save custom endpoint URL to browser storage.');
      }
    });
  };

  const handleAcknowledgeCustomAiOrigin = async (
    origin: string,
    acknowledged: boolean,
  ): Promise<void> => {
    const validated = validateAndNormalizeCustomBaseUrl(origin);
    if (!validated.ok || validated.origin !== origin) {
      return;
    }
    if (typeof store.saveAiSettings !== 'function') {
      announceError('Could not save custom endpoint confirmation because browser storage is unavailable.');
      syncAiSettingsView();
      return;
    }
    if (!acknowledged) {
      cancelInFlightAiTest();
      cancelInFlightAiModelFetch();
    }
    const saveAiSettings = store.saveAiSettings;
    await runSerializedAiSettingsWrite(async () => {
      const existingOrigins = new Set(currentAiSettings?.customAcknowledgedOrigins ?? []);
      if (acknowledged) {
        existingOrigins.add(validated.origin);
      } else {
        existingOrigins.delete(validated.origin);
      }
      try {
        const nextEnabled =
          acknowledged &&
          currentAiSettings?.enabled === true &&
          normalizeTextAiProvider(currentAiSettings.provider) === 'custom';
        currentAiSettings = await saveAiSettings({
          enabled: nextEnabled,
          provider: selectedAiProvider,
          model: selectedAiModel,
          localHost: selectedLocalAiHost,
          localPort: selectedLocalAiPort,
          ...(selectedCustomAiBaseUrl ? { customBaseUrl: selectedCustomAiBaseUrl } : {}),
          customAcknowledgedOrigins: Array.from(existingOrigins),
        });
        invalidateInFlightAiAnalysis();
        if (!acknowledged) {
          cancelInFlightAiTest();
          cancelInFlightAiModelFetch();
          const originCacheKey = `custom:${validated.origin}`;
          const originCachePrefix = `${originCacheKey}/`;
          for (const key of Array.from(textAiModelsCache.keys())) {
            if (key === originCacheKey || key.startsWith(originCachePrefix)) {
              textAiModelsCache.delete(key);
            }
          }
          aiModelListState = { status: 'idle' };
          aiTestState = { status: 'idle', message: '' };
        }
        syncAiSettingsView();
        if (activeSession && readerView.isWhosWhoOpen?.()) {
          scheduleWhosWhoRefresh(activeSession, activeBookId, activeSession.currentPosition(), true);
        }
        announceStatus(
          acknowledged
            ? `Confirmed custom endpoint ${validated.origin}.`
            : `Revoked confirmation for ${validated.origin}.`,
        );
        if (
          acknowledged &&
          selectedAiProvider === 'custom' &&
          getStoredAiKeyForProvider(currentAiSettings, 'custom', selectedCustomAiBaseUrl) !== null
        ) {
          void refreshAiModelList({ force: true });
        }
      } catch {
        syncAiSettingsView();
        announceError('Could not update custom endpoint confirmation in browser storage.');
      }
    });
  };

  const handleSaveAiKey = async (apiKey: string): Promise<void> => {
    const trimmed = apiKey.trim();
    if (trimmed.length === 0) {
      return;
    }
    const targetProvider = selectedAiProvider;
    const targetCustomBaseUrl = selectedCustomAiBaseUrl;
    const providerLabel = getTextAiProviderDisplayName(targetProvider);
    if (targetProvider === 'custom') {
      const validated = validateAndNormalizeCustomBaseUrl(targetCustomBaseUrl);
      if (!validated.ok) {
        announceError('Save a valid custom base URL before saving an API key for it.');
        return;
      }
    }
    cancelInFlightAiTest();
    cancelInFlightAiModelFetch();
    aiTestState = { status: 'idle', message: '' };
    if (typeof store.saveAiSettings !== 'function') {
      announceError(`Could not save ${providerLabel} API key because browser storage is unavailable.`);
      return;
    }
    const saveAiSettings = store.saveAiSettings;
    await runSerializedAiSettingsWrite(async () => {
      try {
        const nextEnabled =
          currentAiSettings?.enabled === true &&
          normalizeTextAiProvider(currentAiSettings.provider) === targetProvider;
        currentAiSettings = await saveAiSettings({
          enabled: nextEnabled,
          provider: targetProvider,
          apiKey: trimmed,
          model: selectedAiModel,
          localHost: selectedLocalAiHost,
          localPort: selectedLocalAiPort,
          ...(targetCustomBaseUrl ? { customBaseUrl: targetCustomBaseUrl } : {}),
        });
        invalidateInFlightAiAnalysis();
        cancelInFlightAiModelFetch();
        textAiModelsCache.delete(
          getTextAiModelsCacheKey(
            targetProvider,
            selectedLocalAiHost,
            selectedLocalAiPort,
            targetCustomBaseUrl,
          ),
        );
        syncAiModelListStateFromCache();
        syncAiSettingsView();
        if (activeSession && readerView.isWhosWhoOpen?.()) {
          scheduleWhosWhoRefresh(activeSession, activeBookId, activeSession.currentPosition(), true);
        }
        announceStatus(`Saved ${providerLabel} API key in this browser.`);
        void refreshAiModelList({ force: true });
      } catch {
        syncAiModelListStateFromCache();
        syncAiSettingsView();
        announceError(`Could not save ${providerLabel} API key to browser storage.`);
      }
    });
  };

  const handleToggleAiEnabled = async (enabled: boolean): Promise<void> => {
    await runSerializedAiSettingsWrite(async () => {
      const activeKey = getStoredAiKeyForProvider(
        currentAiSettings,
        selectedAiProvider,
        selectedCustomAiBaseUrl,
      );
      if (selectedAiProvider === 'custom') {
        if (!isCustomOriginAcknowledged(currentAiSettings, selectedCustomAiBaseUrl)) {
          syncAiSettingsView();
          return;
        }
      } else if (providerRequiresApiKey(selectedAiProvider) && !activeKey) {
        syncAiSettingsView();
        return;
      }
      if (typeof store.saveAiSettings !== 'function') {
        announceError('Could not update AI settings because browser storage is unavailable.');
        syncAiSettingsView();
        return;
      }
      if (!enabled) {
        cancelInFlightAiAnalysis();
        whosWhoRequestToken += 1;
        inFlightWhosWhoPromise = null;
        inFlightWhosWhoKey = null;
      }
      try {
        currentAiSettings = await store.saveAiSettings({
          enabled,
          provider: selectedAiProvider,
          model: selectedAiModel,
          localHost: selectedLocalAiHost,
          localPort: selectedLocalAiPort,
          ...(selectedCustomAiBaseUrl ? { customBaseUrl: selectedCustomAiBaseUrl } : {}),
        });
        if (!currentAiSettings.enabled) {
          cancelInFlightAiAnalysis();
          whosWhoRequestToken += 1;
          inFlightWhosWhoPromise = null;
          inFlightWhosWhoKey = null;
        }
        aiFallbackReason = 'none';
        aiHasEarlierNotes = false;
        syncAiSettingsView();
        if (activeSession) {
          lastWhosWhoPositionKey = null;
          if (readerView.isWhosWhoOpen?.()) {
            scheduleWhosWhoRefresh(activeSession, activeBookId, activeSession.currentPosition(), true);
          }
        }
        announceStatus(currentAiSettings.enabled ? 'AI assistance enabled.' : 'AI assistance turned off.');
      } catch {
        syncAiSettingsView();
        announceError('Could not update AI settings in browser storage.');
      }
    });
  };

  const handleSelectAiModel = async (model: string): Promise<void> => {
    const targetProvider = selectedAiProvider;
    const normalized = normalizeTextAiModel(targetProvider, model);
    const providerLabel = getTextAiProviderDisplayName(targetProvider);
    cancelInFlightAiTest();
    aiTestState = { status: 'idle', message: '' };
    selectedAiModel = normalized;
    syncAiSettingsView();
    await runSerializedAiSettingsWrite(async () => {
      const activeKey = getStoredAiKeyForProvider(
        currentAiSettings,
        targetProvider,
        selectedCustomAiBaseUrl,
      );
      if (!currentAiSettings && providerRequiresApiKey(targetProvider)) {
        syncAiSettingsView();
        return;
      }
      if (typeof store.saveAiSettings !== 'function') {
        syncAiSettingsView();
        announceError('Could not save AI model choice because browser storage is unavailable.');
        return;
      }
      try {
        const nextEnabled =
          currentAiSettings?.enabled === true &&
          normalizeTextAiProvider(currentAiSettings.provider) === targetProvider &&
          (targetProvider === 'custom'
            ? isCustomOriginAcknowledged(currentAiSettings, selectedCustomAiBaseUrl)
            : !providerRequiresApiKey(targetProvider) || activeKey !== null);
        currentAiSettings = await store.saveAiSettings({
          enabled: nextEnabled,
          provider: targetProvider,
          model: normalized,
          localHost: selectedLocalAiHost,
          localPort: selectedLocalAiPort,
          ...(selectedCustomAiBaseUrl ? { customBaseUrl: selectedCustomAiBaseUrl } : {}),
        });
        invalidateInFlightAiAnalysis();
        syncAiSettingsView();
        if (activeSession && isAiAssistanceActive() && readerView.isWhosWhoOpen?.()) {
          scheduleWhosWhoRefresh(activeSession, activeBookId, activeSession.currentPosition(), true);
        }
        announceStatus(`Selected ${providerLabel} model ${normalized}.`);
      } catch {
        syncAiSettingsView();
        announceError('Could not save AI model choice to browser storage.');
      }
    });
  };

  const handleChangeLocalAiConfig = async (config: {
    readonly host: LocalAiHost;
    readonly port: number;
  }): Promise<void> => {
    const host = normalizeLocalAiHost(config.host);
    const port = normalizeLocalAiPort(config.port);
    cancelInFlightAiTest();
    cancelInFlightAiModelFetch();
    aiTestState = { status: 'idle', message: '' };
    selectedLocalAiHost = host;
    selectedLocalAiPort = port;
    syncAiModelListStateFromCache();
    await runSerializedAiSettingsWrite(async () => {
      if (typeof store.saveAiSettings === 'function' && (currentAiSettings || selectedAiProvider === 'local')) {
        const activeKey = getStoredAiKeyForProvider(currentAiSettings, selectedAiProvider);
        const nextEnabled =
          currentAiSettings?.enabled === true &&
          normalizeTextAiProvider(currentAiSettings.provider) === selectedAiProvider &&
          (!providerRequiresApiKey(selectedAiProvider) || activeKey !== null);
        try {
          currentAiSettings = await store.saveAiSettings({
            enabled: nextEnabled,
            provider: selectedAiProvider,
            model: selectedAiModel,
            localHost: host,
            localPort: port,
          });
        } catch {
          // Keep in-memory local host/port selection.
        }
      }
      invalidateInFlightAiAnalysis();
      syncAiSettingsView();
      if (
        activeSession &&
        isAiAssistanceActive() &&
        selectedAiProvider === 'local' &&
        readerView.isWhosWhoOpen?.()
      ) {
        scheduleWhosWhoRefresh(activeSession, activeBookId, activeSession.currentPosition(), true);
      }
      announceStatus(`Updated local AI endpoint to http://${host}:${port}.`);
    });
  };

  const handleTestAiKey = async (): Promise<void> => {
    const provider = selectedAiProvider;
    const providerLabel = getTextAiProviderDisplayName(provider);
    const apiKey = getStoredAiKeyForProvider(
      currentAiSettings,
      provider,
      selectedCustomAiBaseUrl,
    );
    const customValidated =
      provider === 'custom' ? validateAndNormalizeCustomBaseUrl(selectedCustomAiBaseUrl) : null;
    if (provider === 'custom') {
      if (!customValidated || !customValidated.ok) {
        aiTestState = {
          status: 'error',
          message: customValidated?.message ?? 'Save a valid custom base URL before testing.',
        };
        syncAiSettingsView();
        return;
      }
      if (!isCustomOriginAcknowledged(currentAiSettings, customValidated.normalizedBaseUrl)) {
        aiTestState = {
          status: 'error',
          message: `Confirm the notice for ${customValidated.origin} before sending a request.`,
        };
        syncAiSettingsView();
        return;
      }
    } else if (providerRequiresApiKey(provider) && !apiKey) {
      aiTestState = {
        status: 'error',
        message: `Save a ${providerLabel} API key before testing the connection.`,
      };
      syncAiSettingsView();
      return;
    }

    cancelInFlightAiTest();
    const controller = new AbortController();
    aiTestAbortController = controller;
    const modelToTest = selectedAiModel;

    aiTestState = {
      status: 'testing',
      message:
        provider === 'local'
          ? `Testing local server at http://${selectedLocalAiHost}:${selectedLocalAiPort} with ${modelToTest}…`
          : provider === 'custom' && customValidated?.ok
            ? `Testing custom endpoint at ${customValidated.origin} with ${modelToTest}…`
            : `Testing ${providerLabel} API key with ${modelToTest}…`,
    };
    syncAiSettingsView();

    let textProvidersMod: typeof import('../ai/text-providers') | null = null;
    try {
      textProvidersMod = await lazyImport(() => import('../ai/text-providers'));
      const result = await textProvidersMod.testTextAiProviderConnection({
        provider,
        apiKey,
        model: modelToTest,
        localHost: selectedLocalAiHost,
        localPort: selectedLocalAiPort,
        ...(provider === 'custom' && customValidated?.ok
          ? {
              customBaseUrl: customValidated.normalizedBaseUrl,
              apiKeyOrigin: apiKey !== null ? customValidated.origin : null,
            }
          : {}),
        signal: controller.signal,
      });
      if (aiTestAbortController !== controller) {
        return;
      }
      aiTestAbortController = null;
      aiTestState = {
        status: 'success',
        message: `Connection succeeded with ${result.model}.`,
      };
      syncAiSettingsView();
      void refreshAiModelList({ force: true });
    } catch (err) {
      if (aiTestAbortController !== controller) {
        return;
      }
      aiTestAbortController = null;
      if (isAppUpdatedError(err)) {
        aiTestState = {
          status: 'reload-required',
          message: APP_UPDATED_MESSAGE,
        };
        syncAiSettingsView();
        return;
      }
      if (
        textProvidersMod &&
        err instanceof textProvidersMod.TextAiProviderError &&
        err.code === 'ABORTED'
      ) {
        aiTestState = { status: 'idle', message: '' };
        syncAiSettingsView();
        return;
      }
      const fallbackMsg =
        provider === 'local'
          ? `Could not reach your local AI server at http://${selectedLocalAiHost}:${selectedLocalAiPort}.`
          : `Could not verify your ${providerLabel} API key. Please try again.`;
      const message =
        textProvidersMod && err instanceof textProvidersMod.TextAiProviderError
          ? textProvidersMod.redactApiKey(err.message, apiKey)
          : textProvidersMod
            ? textProvidersMod.redactApiKey(fallbackMsg, apiKey)
            : redactSecret(
                `Could not load the ${providerLabel} connection module. Reload and try again.`,
                apiKey,
              );
      aiTestState = {
        status: 'error',
        message,
      };
      syncAiSettingsView();
    }
  };

  const handleRemoveAiKey = async (): Promise<void> => {
    const targetProvider = selectedAiProvider;
    const targetCustomBaseUrl = selectedCustomAiBaseUrl;
    const providerLabel = getTextAiProviderDisplayName(targetProvider);
    cancelInFlightAiTest();
    cancelInFlightAiModelFetch();
    textAiModelsCache.delete(getTextAiModelsCacheKey());
    aiModelListState = { status: 'idle' };
    aiTestState = { status: 'idle', message: '' };
    await runSerializedAiSettingsWrite(async () => {
      const otherSavedKeys = Object.entries(currentAiSettings?.apiKeys ?? {}).filter(
        ([keyProvider, val]) =>
          keyProvider !== targetProvider && typeof val === 'string' && val.trim().length > 0,
      );
      const activeCustomOrigin =
        targetProvider === 'custom'
          ? (() => {
              const v = validateAndNormalizeCustomBaseUrl(targetCustomBaseUrl);
              return v.ok ? v.origin : '';
            })()
          : '';
      const otherCustomKeys = Object.entries(currentAiSettings?.customApiKeys ?? {}).filter(
        ([origin, val]) =>
          origin !== activeCustomOrigin && typeof val === 'string' && val.trim().length > 0,
      );
      const shouldPreserveOtherProviders =
        (otherSavedKeys.length > 0 || otherCustomKeys.length > 0 || targetProvider === 'custom') &&
        typeof store.saveAiSettings === 'function';

      if (!shouldPreserveOtherProviders && typeof store.clearAiSettings !== 'function') {
        currentAiSettings = null;
        cancelInFlightAiAnalysis();
        whosWhoRequestToken += 1;
        inFlightWhosWhoPromise = null;
        inFlightWhosWhoKey = null;
        aiFallbackReason = 'none';
        aiHasEarlierNotes = false;
        syncAiSettingsView();
        return;
      }
      cancelInFlightAiAnalysis();
      whosWhoRequestToken += 1;
      inFlightWhosWhoPromise = null;
      inFlightWhosWhoKey = null;
      try {
        if (shouldPreserveOtherProviders) {
          currentAiSettings = await store.saveAiSettings!({
            enabled: false,
            provider: targetProvider,
            apiKey: null,
            model: selectedAiModel,
            localHost: selectedLocalAiHost,
            localPort: selectedLocalAiPort,
            ...(targetCustomBaseUrl ? { customBaseUrl: targetCustomBaseUrl } : {}),
          });
        } else {
          await store.clearAiSettings!();
          currentAiSettings = null;
        }
        cancelInFlightAiAnalysis();
        whosWhoRequestToken += 1;
        inFlightWhosWhoPromise = null;
        inFlightWhosWhoKey = null;
        aiFallbackReason = 'none';
        aiHasEarlierNotes = false;
        syncAiSettingsView();
        if (activeSession) {
          lastWhosWhoPositionKey = null;
          if (readerView.isWhosWhoOpen?.()) {
            scheduleWhosWhoRefresh(activeSession, activeBookId, activeSession.currentPosition(), true);
          }
        }
        announceStatus(`Removed ${providerLabel} API key from this browser. AI assistance is off.`);
      } catch {
        announceError(`Could not remove ${providerLabel} API key from browser storage.`);
      }
    });
  };

  let illustrationTestState: AiKeyTestViewState = {
    status: 'idle',
    message: '',
  };
  let illustrationTestAbortController: AbortController | null = null;
  let illustrationGenAbortController: AbortController | null = null;
  let illustrationGenTargetPosition: { readonly sectionIndex: number; readonly characterOffset: number } | null = null;
  // In-memory-only per-provider illustration model list cache (never persisted to storage).
  const imageModelsCache = new Map<SelectableImageProviderId, readonly ImageModelOption[]>();
  let illustrationModelListState: ModelListState = { status: 'idle' };
  let illustrationModelsAbortController: AbortController | null = null;

  const cancelInFlightIllustrationModelFetch = (): void => {
    if (illustrationModelsAbortController) {
      illustrationModelsAbortController.abort();
      illustrationModelsAbortController = null;
    }
  };

  const syncIllustrationModelListStateFromCache = (): void => {
    if (selectedImageProvider === 'stability') {
      illustrationModelListState = { status: 'idle' };
      return;
    }
    const cached = imageModelsCache.get(selectedImageProvider);
    illustrationModelListState = cached ? { status: 'loaded', models: cached } : { status: 'idle' };
  };

  const refreshIllustrationModelList = async (options?: { readonly force?: boolean }): Promise<void> => {
    const provider = selectedImageProvider;
    if (provider === 'stability') {
      illustrationModelListState = { status: 'idle' };
      syncIllustrationSettingsView();
      return;
    }
    if (!options?.force && imageModelsCache.has(provider)) {
      illustrationModelListState = { status: 'loaded', models: imageModelsCache.get(provider)! };
      syncIllustrationSettingsView();
      return;
    }
    const apiKey = getActiveIllustrationApiKey(provider);
    if (!apiKey) {
      return;
    }

    cancelInFlightIllustrationModelFetch();
    const controller = new AbortController();
    illustrationModelsAbortController = controller;
    const cachedModels = imageModelsCache.get(provider);
    illustrationModelListState = {
      status: 'loading',
      ...(cachedModels ? { models: cachedModels } : {}),
      message: 'Loading models...',
    };
    syncIllustrationSettingsView();

    const providerName = getImageProviderDisplayName(provider);
    let imageMod: typeof import('../ai/image-providers') | null = null;
    try {
      [imageMod] = await loadImageModules();
      if (illustrationModelsAbortController !== controller || selectedImageProvider !== provider) {
        return;
      }
      const models = await imageMod.listImageProviderModels({
        provider,
        apiKey,
        signal: controller.signal,
      });
      if (illustrationModelsAbortController !== controller || selectedImageProvider !== provider) {
        return;
      }
      illustrationModelsAbortController = null;
      imageModelsCache.set(provider, models);
      illustrationModelListState = { status: 'loaded', models };
      syncIllustrationSettingsView();
    } catch (err) {
      if (illustrationModelsAbortController !== controller) {
        return;
      }
      illustrationModelsAbortController = null;
      if (imageMod && err instanceof imageMod.ImageProviderError && err.code === 'ABORTED') {
        syncIllustrationModelListStateFromCache();
        syncIllustrationSettingsView();
        return;
      }
      imageModelsCache.delete(provider);
      if (selectedImageProvider !== provider) {
        return;
      }
      illustrationModelListState = {
        status: 'error',
        message: `Couldn't load the model list from ${providerName}; showing Katha's defaults.`,
      };
      syncIllustrationSettingsView();
    }
  };

  const cancelInFlightIllustrationTest = (): void => {
    if (illustrationTestAbortController) {
      illustrationTestAbortController.abort();
      illustrationTestAbortController = null;
    }
  };

  const cancelInFlightIllustrationGeneration = (): void => {
    if (illustrationGenAbortController) {
      illustrationGenAbortController.abort();
      illustrationGenAbortController = null;
    }
    illustrationGenTargetPosition = null;
    readerView.setIllustrateSceneBusy?.(false);
  };

  const getIllustrationApiKeys = (): Partial<Record<SelectableImageProviderId, string>> => {
    const map: Partial<Record<SelectableImageProviderId, string>> = {};
    if (!currentIllustrationSettings) {
      return map;
    }
    if (currentIllustrationSettings.apiKeys) {
      for (const providerId of ['openai', 'google', 'stability'] as const) {
        const key = currentIllustrationSettings.apiKeys[providerId];
        if (typeof key === 'string' && key.trim().length > 0) {
          map[providerId] = key.trim();
        }
      }
      return map;
    }
    if (currentIllustrationSettings.apiKey) {
      const storedProvider = normalizeImageProvider(currentIllustrationSettings.provider);
      map[storedProvider] = currentIllustrationSettings.apiKey;
    }
    return map;
  };

  const getActiveIllustrationApiKey = (
    provider: SelectableImageProviderId = selectedImageProvider,
  ): string | null => getIllustrationApiKeys()[provider] ?? null;

  const isIllustrationsEnabled = (): boolean =>
    Boolean(getActiveIllustrationApiKey() && currentIllustrationSettings?.enabled === true);

  const syncIllustrationSettingsView = (): void => {
    const activeKey = getActiveIllustrationApiKey();
    const hasKey = activeKey !== null;
    const enabled = hasKey && currentIllustrationSettings?.enabled === true;
    readerView.setIllustrationSettings?.({
      enabled,
      hasKey,
      maskedKey: hasKey ? maskApiKey(activeKey) : '',
      provider: selectedImageProvider,
      model: selectedImageModel,
      testState: hasKey ? illustrationTestState : { status: 'idle', message: '' },
      modelListState: illustrationModelListState,
    });
    readerView.setIllustrateSceneEnabled?.(enabled);
  };

  const loadIllustrationSettingsFromStorage = async (): Promise<void> => {
    if (typeof store.getIllustrationSettings !== 'function') {
      currentIllustrationSettings = null;
      selectedImageProvider = DEFAULT_IMAGE_PROVIDER;
      selectedImageModel = DEFAULT_IMAGE_MODEL;
      syncIllustrationSettingsView();
      return;
    }
    try {
      currentIllustrationSettings = await store.getIllustrationSettings();
      selectedImageProvider = normalizeImageProvider(currentIllustrationSettings?.provider);
      selectedImageModel = normalizeSelectableImageModel(
        selectedImageProvider,
        currentIllustrationSettings?.model,
      );
    } catch {
      currentIllustrationSettings = null;
      selectedImageProvider = DEFAULT_IMAGE_PROVIDER;
      selectedImageModel = DEFAULT_IMAGE_MODEL;
    }
    syncIllustrationSettingsView();
  };

  let illustrationSettingsWritePending = false;
  const illustrationSettingsWriteWaiters: Array<() => void> = [];
  const runSerializedIllustrationSettingsWrite = async (
    task: () => Promise<void>,
  ): Promise<void> => {
    if (illustrationSettingsWritePending) {
      await new Promise<void>((resolve) => {
        illustrationSettingsWriteWaiters.push(resolve);
      });
    }
    illustrationSettingsWritePending = true;
    try {
      await task();
    } finally {
      const next = illustrationSettingsWriteWaiters.shift();
      if (next) {
        next();
      } else {
        illustrationSettingsWritePending = false;
      }
    }
  };

  const handleSaveIllustrationKey = async (apiKey: string): Promise<void> => {
    const trimmed = apiKey.trim();
    if (trimmed.length === 0) {
      return;
    }
    if (typeof store.saveIllustrationSettings !== 'function') {
      announceError('Could not save illustration API key because browser storage is unavailable.');
      return;
    }
    const saveIllustrationSettings = store.saveIllustrationSettings;
    const targetProvider = selectedImageProvider;
    const targetModel = selectedImageModel;
    cancelInFlightIllustrationTest();
    cancelInFlightIllustrationModelFetch();
    illustrationRequestToken += 1;
    cancelInFlightIllustrationGeneration();
    illustrationTestState = { status: 'idle', message: '' };
    await runSerializedIllustrationSettingsWrite(async () => {
      try {
        const nextApiKeys = {
          ...getIllustrationApiKeys(),
          [targetProvider]: trimmed,
        };
        const nextEnabled = currentIllustrationSettings?.enabled === true;
        currentIllustrationSettings = await saveIllustrationSettings({
          enabled: nextEnabled,
          provider: targetProvider,
          model: targetModel,
          apiKey: trimmed,
          apiKeys: nextApiKeys,
        });
        illustrationRequestToken += 1;
        cancelInFlightIllustrationGeneration();
        cancelInFlightIllustrationModelFetch();
        imageModelsCache.delete(targetProvider);
        syncIllustrationModelListStateFromCache();
        syncIllustrationSettingsView();
        const providerName = getImageProviderDisplayName(targetProvider);
        announceStatus(`Saved ${providerName} illustration key in this browser.`);
        void refreshIllustrationModelList({ force: true });
      } catch {
        syncIllustrationModelListStateFromCache();
        syncIllustrationSettingsView();
        announceError('Could not save illustration API key to browser storage.');
      }
    });
  };

  const handleToggleIllustrationsEnabled = async (enabled: boolean): Promise<void> => {
    await runSerializedIllustrationSettingsWrite(async () => {
      const activeKey = getActiveIllustrationApiKey();
      if (!activeKey) {
        syncIllustrationSettingsView();
        return;
      }
      if (typeof store.saveIllustrationSettings !== 'function') {
        announceError('Could not update illustration settings because browser storage is unavailable.');
        syncIllustrationSettingsView();
        return;
      }
      if (!enabled) {
        illustrationRequestToken += 1;
        cancelInFlightIllustrationGeneration();
      }
      try {
        currentIllustrationSettings = await store.saveIllustrationSettings({
          enabled,
          provider: selectedImageProvider,
          model: selectedImageModel,
          apiKey: activeKey,
          apiKeys: getIllustrationApiKeys(),
        });
        syncIllustrationSettingsView();
        announceStatus(
          currentIllustrationSettings.enabled
            ? 'Scene illustrations enabled.'
            : 'Scene illustrations turned off.',
        );
      } catch {
        syncIllustrationSettingsView();
        announceError('Could not update illustration settings in browser storage.');
      }
    });
  };

  const handleSelectIllustrationProvider = async (provider: SelectableImageProviderId): Promise<void> => {
    const normalizedProvider = normalizeImageProvider(provider);
    const normalizedModel = normalizeSelectableImageModel(normalizedProvider, undefined);
    selectedImageProvider = normalizedProvider;
    selectedImageModel = normalizedModel;
    cancelInFlightIllustrationTest();
    cancelInFlightIllustrationModelFetch();
    illustrationRequestToken += 1;
    cancelInFlightIllustrationGeneration();
    illustrationTestState = { status: 'idle', message: '' };
    syncIllustrationModelListStateFromCache();
    syncIllustrationSettingsView();

    await runSerializedIllustrationSettingsWrite(async () => {
      const apiKeys = getIllustrationApiKeys();
      const nextProviderKey = apiKeys[normalizedProvider] ?? null;
      const nextEnabled = nextProviderKey !== null && currentIllustrationSettings?.enabled === true;
      const hasAnySavedKey = Object.keys(apiKeys).length > 0;

      if (!hasAnySavedKey) {
        return;
      }
      if (typeof store.saveIllustrationSettings !== 'function') {
        announceError('Could not save image provider choice because browser storage is unavailable.');
        return;
      }
      try {
        currentIllustrationSettings = await store.saveIllustrationSettings({
          enabled: nextEnabled,
          provider: normalizedProvider,
          model: normalizedModel,
          apiKey: nextProviderKey,
          apiKeys,
        });
        syncIllustrationSettingsView();
        announceStatus(
          `Selected image provider ${getImageProviderDisplayName(normalizedProvider)} (${normalizedModel}).`,
        );
      } catch {
        syncIllustrationSettingsView();
        announceError('Could not save image provider choice to browser storage.');
      }
    });
  };

  const handleSelectIllustrationModel = async (model: string): Promise<void> => {
    const targetProvider = selectedImageProvider;
    const normalizedModel = normalizeSelectableImageModel(targetProvider, model);
    selectedImageModel = normalizedModel;
    await runSerializedIllustrationSettingsWrite(async () => {
      const activeKey = getActiveIllustrationApiKey(targetProvider);
      if (!activeKey) {
        syncIllustrationSettingsView();
        return;
      }
      if (typeof store.saveIllustrationSettings !== 'function') {
        syncIllustrationSettingsView();
        announceError('Could not save image model choice because browser storage is unavailable.');
        return;
      }
      try {
        currentIllustrationSettings = await store.saveIllustrationSettings({
          enabled: currentIllustrationSettings?.enabled === true,
          provider: targetProvider,
          model: normalizedModel,
          apiKey: activeKey,
          apiKeys: getIllustrationApiKeys(),
        });
        syncIllustrationSettingsView();
        announceStatus(`Selected image model ${normalizedModel}.`);
      } catch {
        syncIllustrationSettingsView();
        announceError('Could not save image model choice to browser storage.');
      }
    });
  };

  const handleTestIllustrationKey = async (): Promise<void> => {
    const provider = selectedImageProvider;
    const apiKey = getActiveIllustrationApiKey(provider);
    const modelToTest = selectedImageModel;
    const providerName = getImageProviderDisplayName(provider);
    if (!apiKey) {
      illustrationTestState = {
        status: 'error',
        message: `Save a ${providerName} API key before testing the connection.`,
      };
      syncIllustrationSettingsView();
      return;
    }

    cancelInFlightIllustrationTest();
    const controller = new AbortController();
    illustrationTestAbortController = controller;

    illustrationTestState = {
      status: 'testing',
      message: `Testing ${providerName} API key…`,
    };
    syncIllustrationSettingsView();

    let imageMod: typeof import('../ai/image-providers') | null = null;
    try {
      [imageMod] = await loadImageModules();
      if (illustrationTestAbortController !== controller || selectedImageProvider !== provider) {
        return;
      }
      const result = await imageMod.testImageProviderApiKey({
        provider,
        apiKey,
        model: modelToTest,
        signal: controller.signal,
      });
      if (illustrationTestAbortController !== controller || selectedImageProvider !== provider) {
        return;
      }
      illustrationTestAbortController = null;
      illustrationTestState = {
        status: 'success',
        message: `Connection succeeded with ${getImageProviderDisplayName(result.provider)} (${result.model}).`,
      };
      syncIllustrationSettingsView();
      void refreshIllustrationModelList();
    } catch (err) {
      if (illustrationTestAbortController !== controller) {
        return;
      }
      illustrationTestAbortController = null;
      if (isAppUpdatedError(err)) {
        illustrationTestState = {
          status: 'reload-required',
          message: APP_UPDATED_MESSAGE,
        };
        syncIllustrationSettingsView();
        return;
      }
      if (imageMod && err instanceof imageMod.ImageProviderError && err.code === 'ABORTED') {
        illustrationTestState = { status: 'idle', message: '' };
        syncIllustrationSettingsView();
        return;
      }
      const message =
        imageMod && err instanceof imageMod.ImageProviderError
          ? imageMod.redactImageApiKey(err.message, apiKey)
          : imageMod
            ? imageMod.redactImageApiKey(`Could not verify your ${providerName} API key. Please try again.`, apiKey)
            : redactSecret(
                `Could not load the ${providerName} illustration module. Reload and try again.`,
                apiKey,
              );
      illustrationTestState = {
        status: 'error',
        message,
      };
      syncIllustrationSettingsView();
    }
  };

  const handleRemoveIllustrationKey = async (): Promise<void> => {
    const targetProvider = selectedImageProvider;
    cancelInFlightIllustrationTest();
    cancelInFlightIllustrationModelFetch();
    imageModelsCache.delete(targetProvider);
    illustrationModelListState = { status: 'idle' };
    illustrationRequestToken += 1;
    cancelInFlightIllustrationGeneration();
    illustrationTestState = { status: 'idle', message: '' };
    const providerName = getImageProviderDisplayName(targetProvider);

    await runSerializedIllustrationSettingsWrite(async () => {
      const remainingApiKeys = getIllustrationApiKeys();
      delete remainingApiKeys[targetProvider];
      const hasRemainingKeys = Object.keys(remainingApiKeys).length > 0;

      if (hasRemainingKeys) {
        if (typeof store.saveIllustrationSettings !== 'function') {
          currentIllustrationSettings = currentIllustrationSettings
            ? {
                ...currentIllustrationSettings,
                enabled: false,
                provider: targetProvider,
                model: selectedImageModel,
                apiKey: null,
                apiKeys: remainingApiKeys,
              }
            : null;
          syncIllustrationSettingsView();
          return;
        }
        try {
          currentIllustrationSettings = await store.saveIllustrationSettings({
            enabled: false,
            provider: targetProvider,
            model: selectedImageModel,
            apiKey: null,
            apiKeys: remainingApiKeys,
          });
          syncIllustrationSettingsView();
          announceStatus(`Removed ${providerName} illustration API key from this browser. Scene illustrations are off.`);
        } catch {
          announceError('Could not remove illustration API key from browser storage.');
        }
        return;
      }

      if (typeof store.clearIllustrationSettings !== 'function') {
        currentIllustrationSettings = null;
        syncIllustrationSettingsView();
        return;
      }
      try {
        await store.clearIllustrationSettings();
        currentIllustrationSettings = null;
        syncIllustrationSettingsView();
        announceStatus('Removed illustration API key from this browser. Scene illustrations are off.');
      } catch {
        announceError('Could not remove illustration API key from browser storage.');
      }
    });
  };

  const refreshSavedIllustrations = async (bookId: string): Promise<void> => {
    if (typeof store.listIllustrations !== 'function') {
      currentIllustrations = [];
      lastRenderedIllustrations = [];
      readerView.setSavedIllustrations?.([]);
      return;
    }
    try {
      currentIllustrations = await store.listIllustrations(bookId);
    } catch {
      currentIllustrations = [];
    }
    if (activeBookId === bookId) {
      if (activeSession) {
        syncSavedIllustrations(activeSession.currentPosition(), { force: true });
      } else {
        lastRenderedIllustrations = [];
        readerView.setSavedIllustrations?.([]);
      }
    }
  };

  const handleIllustrateScene = async (): Promise<void> => {
    if (illustrationGenAbortController !== null) {
      return;
    }
    const session = activeSession;
    const bookId = activeBookId;
    const providerId = selectedImageProvider;
    const modelId = selectedImageModel;
    const apiKey = getActiveIllustrationApiKey(providerId);
    if (!session || !bookId || !isIllustrationsEnabled() || !apiKey) {
      return;
    }
    const token = ++illustrationRequestToken;
    const abortController = new AbortController();
    illustrationGenAbortController = abortController;
    readerView.setIllustrateSceneBusy?.(true);
    announceStatus('Generating scene illustration…', { userAction: true });

    let imageMod: typeof import('../ai/image-providers') | null = null;
    try {
      const position = session.currentPosition();
      const section = session.sections[position.sectionIndex];
      const sectionTitle = section?.title?.trim() || `Section ${position.sectionIndex + 1}`;
      const safeOffset = Math.max(0, getWhosWhoCutoffOffset(position));
      const anchorOffset = Math.max(0, Math.floor(position.characterOffset));
      const targetPosition = {
        sectionIndex: position.sectionIndex,
        characterOffset: anchorOffset,
      };
      illustrationGenTargetPosition = targetPosition;

      const prefix =
        typeof session.readPrefixText === 'function'
          ? await session.readPrefixText({
              sectionIndex: position.sectionIndex,
              characterOffset: safeOffset,
            })
          : { position, sections: [], text: '' };
      if (activeSession !== session || token !== illustrationRequestToken || selectedImageProvider !== providerId) {
        return;
      }

      const [loadedImageMod, sceneDescMod] = await loadImageModules();
      imageMod = loadedImageMod;
      if (
        activeSession !== session ||
        token !== illustrationRequestToken ||
        selectedImageProvider !== providerId ||
        !isIllustrationsEnabled() ||
        getActiveIllustrationApiKey(providerId) !== apiKey
      ) {
        return;
      }

      const { sceneDescription, passage } = sceneDescMod.buildSceneDescription({
        prefixText: prefix.text,
        chapterTitle: sectionTitle,
      });

      const provider =
        options?.imageProvider ??
        loadedImageMod.createBrowserImageProvider({
          provider: providerId,
          enabled: isIllustrationsEnabled(),
          apiKey,
          model: modelId,
        });

      const response = await provider.generateSceneIllustration(
        {
          sceneDescription,
          styleHint: 'book-illustration',
          size: DEFAULT_SCENE_ILLUSTRATION_SIZE,
        },
        { signal: abortController.signal },
      );
      if (activeSession !== session || token !== illustrationRequestToken) {
        return;
      }
      if (!isIllustrationAtOrBeforePosition(targetPosition, session.currentPosition())) {
        return;
      }

      activeIllustrationDraft = {
        bookId,
        sectionIndex: position.sectionIndex,
        sectionTitle,
        characterOffset: anchorOffset,
        ...(position.cfi ? { cfi: position.cfi } : {}),
        passage,
        promptUsed: response.promptUsed,
        provider: response.provider,
        model: response.model,
        mimeType: response.mimeType,
        imageBytes: response.imageBytes,
      };

      readerView.showIllustration?.({
        sectionTitle,
        altText: sceneDescription,
        passage,
        provider: response.provider,
        model: response.model,
        mimeType: response.mimeType,
        imageBytes: response.imageBytes,
      });
      announceStatus(`Generated AI-made scene illustration for ${sectionTitle}.`);
    } catch (err) {
      if (activeSession !== session || token !== illustrationRequestToken) {
        return;
      }
      if (isAppUpdatedError(err)) {
        announceAppUpdated();
        return;
      }
      if (imageMod && err instanceof imageMod.ImageProviderError && err.code === 'ABORTED') {
        return;
      }
      const message =
        imageMod && err instanceof imageMod.ImageProviderError
          ? imageMod.redactImageApiKey(err.message, apiKey)
          : imageMod
            ? imageMod.redactImageApiKey('Could not generate a scene illustration right now.', apiKey)
            : redactSecret('Could not generate a scene illustration right now.', apiKey);
      announceError(message);
    } finally {
      if (illustrationGenAbortController === abortController) {
        illustrationGenAbortController = null;
        illustrationGenTargetPosition = null;
      }
      if (illustrationGenAbortController === null) {
        readerView.setIllustrateSceneBusy?.(false);
      }
    }
  };

  const handleSaveIllustration = async (altText: string): Promise<void> => {
    const draft = activeIllustrationDraft;
    if (!draft) {
      return;
    }
    if (typeof store.saveIllustration !== 'function') {
      announceError('Could not save scene illustration because browser storage is unavailable.');
      return;
    }
    try {
      await store.saveIllustration({
        ...(draft.savedId ? { id: draft.savedId } : {}),
        bookId: draft.bookId,
        sectionIndex: draft.sectionIndex,
        sectionTitle: draft.sectionTitle,
        characterOffset: draft.characterOffset,
        ...(draft.cfi ? { cfi: draft.cfi } : {}),
        altText,
        passage: draft.passage,
        promptUsed: draft.promptUsed,
        provider: draft.provider,
        model: draft.model,
        source: 'ai',
        mimeType: draft.mimeType,
        imageData: draft.imageBytes,
        ...(draft.createdAt !== undefined ? { createdAt: draft.createdAt } : {}),
      });
      activeIllustrationDraft = null;
      await refreshSavedIllustrations(draft.bookId);
      if (draft.savedId) {
        readerView.closeIllustration?.({ restoreFocus: false });
        if (!readerView.focusSavedIllustration?.(draft.savedId)) {
          readerView.toolbar?.focusIllustrateSceneButton?.();
        }
      } else {
        readerView.closeIllustration?.({ restoreFocus: true });
      }
      announceStatus(
        draft.savedId
          ? `Updated scene illustration in ${draft.sectionTitle}.`
          : `Saved AI-made scene illustration to ${draft.sectionTitle}.`,
      );
    } catch (err) {
      announceError(describeError(err));
    }
  };

  const handleDiscardIllustration = (): void => {
    const wasDraft = activeIllustrationDraft !== null && !activeIllustrationDraft.savedId;
    activeIllustrationDraft = null;
    if (wasDraft) {
      announceStatus('Discarded scene illustration.');
    }
  };

  const handleDeleteActiveIllustration = async (): Promise<void> => {
    const draft = activeIllustrationDraft;
    if (!draft?.savedId || typeof store.deleteIllustration !== 'function') {
      return;
    }
    try {
      await store.deleteIllustration(draft.savedId);
      activeIllustrationDraft = null;
      await refreshSavedIllustrations(draft.bookId);
      readerView.closeIllustration?.({ restoreFocus: false });
      if (!readerView.focusSavedIllustration?.()) {
        readerView.toolbar?.focusIllustrateSceneButton?.();
      }
      announceStatus(`Removed scene illustration from ${draft.sectionTitle}.`);
    } catch {
      announceError('Could not remove scene illustration from browser storage.');
    }
  };

  const handleSelectSavedIllustration = (illustration: StoredSceneIllustration): void => {
    activeIllustrationDraft = {
      savedId: illustration.id,
      bookId: illustration.bookId,
      sectionIndex: illustration.sectionIndex,
      sectionTitle: illustration.sectionTitle,
      characterOffset: illustration.characterOffset,
      ...(illustration.cfi ? { cfi: illustration.cfi } : {}),
      passage: illustration.passage,
      promptUsed: illustration.promptUsed,
      provider: illustration.provider,
      model: illustration.model,
      mimeType: illustration.mimeType,
      imageBytes: new Uint8Array(illustration.imageData),
      createdAt: illustration.createdAt,
    };
    readerView.showIllustration?.({
      savedId: illustration.id,
      sectionTitle: illustration.sectionTitle,
      altText: illustration.altText,
      passage: illustration.passage,
      provider: illustration.provider,
      model: illustration.model,
      mimeType: illustration.mimeType,
      imageBytes: new Uint8Array(illustration.imageData),
    });
  };

  const handleRemoveSavedIllustration = async (illustration: StoredSceneIllustration): Promise<void> => {
    if (typeof store.deleteIllustration !== 'function') {
      return;
    }
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const focusWasInList =
      activeEl !== null &&
      typeof readerView.whosWhoPanel.illustrationsList?.contains === 'function' &&
      readerView.whosWhoPanel.illustrationsList.contains(activeEl);
    try {
      await store.deleteIllustration(illustration.id);
      let closedMatchingDialog = false;
      if (activeIllustrationDraft?.savedId === illustration.id) {
        activeIllustrationDraft = null;
        readerView.closeIllustration?.({ restoreFocus: false });
        closedMatchingDialog = true;
      }
      await refreshSavedIllustrations(illustration.bookId);
      if (focusWasInList || closedMatchingDialog) {
        if (!readerView.focusSavedIllustration?.()) {
          readerView.toolbar?.focusIllustrateSceneButton?.();
        }
      }
      announceStatus(`Removed scene illustration from ${illustration.sectionTitle}.`);
    } catch {
      announceError('Could not remove scene illustration from browser storage.');
    }
  };

  // Initialize title, reconcile persisted reading state, and restore active book if present
  const initializeApp = async (): Promise<void> => {
    const [reconciled] = await Promise.all([
      positionStore.reconcileOnStartup().catch(() => ({ activeBookId: null, positions: new Map() })),
      refreshLibraryList(),
      loadAiSettingsFromStorage(),
      loadIllustrationSettingsFromStorage(),
    ]);
    if (reconciled.activeBookId && openRequestToken === 0) {
      await openStoredBook(reconciled.activeBookId, true);
    }
  };

  document.title = appTitle();
  void initializeApp();
}

export function describeError(err: unknown): string {
  if (err instanceof UnsafeEpubArchiveError) {
    const primary = err.violations[0];
    if (
      primary?.code === 'MALFORMED_ARCHIVE' &&
      (primary.message.includes('too small to contain a ZIP End of Central Directory') ||
        primary.message.includes('Missing ZIP End of Central Directory signature'))
    ) {
      return 'This file does not appear to be a valid EPUB book. Please choose a valid, DRM-free .epub file.';
    }

    switch (primary?.code) {
      case 'MAX_COMPRESSED_BYTES_EXCEEDED':
        return 'Unsafe EPUB archive rejected: this file is too large to open safely.';
      case 'MAX_UNCOMPRESSED_BYTES_EXCEEDED':
        return 'Unsafe EPUB archive rejected: this book expands to more data than is safe to open.';
      case 'MAX_ENTRY_UNCOMPRESSED_BYTES_EXCEEDED':
        return 'Unsafe EPUB archive rejected: a file inside this book is too large to open safely.';
      case 'MAX_COMPRESSION_RATIO_EXCEEDED':
        return 'Unsafe EPUB archive rejected: this file uses an unsafe level of compression.';
      case 'MAX_ENTRY_COUNT_EXCEEDED':
        return 'Unsafe EPUB archive rejected: this file contains too many internal items to open safely.';
      case 'PATH_TRAVERSAL':
      case 'ABSOLUTE_PATH':
      case 'INVALID_ENTRY_NAME':
        return 'Unsafe EPUB archive rejected: this file contains unsafe internal file paths.';
      case 'DUPLICATE_ENTRY':
        return 'Unsafe EPUB archive rejected: this file contains conflicting duplicate entries.';
      case 'FORGED_UNCOMPRESSED_SIZE':
        return 'Unsafe EPUB archive rejected: this file has mismatched internal file sizes.';
      case 'CRC32_MISMATCH':
        return 'Unsafe EPUB archive rejected: this file appears damaged or tampered with.';
      case 'UNSUPPORTED_COMPRESSION_METHOD':
        return 'Unsafe EPUB archive rejected: this file uses an unsupported compression format.';
      case 'MALFORMED_ARCHIVE':
        return 'Unsafe EPUB archive rejected: this file is damaged or not structured like a valid EPUB archive.';
      default:
        return 'Unsafe EPUB archive rejected: this file could not pass safety checks.';
    }
  }
  if (err instanceof LibraryStorageError) {
    return err.message;
  }
  if (err instanceof MalformedXhtmlError || (err instanceof Error && err.name === 'MalformedXhtmlError')) {
    return 'Could not display this chapter because it contains malformed XHTML.';
  }
  return 'Could not open this book. Please choose a valid, DRM-free .epub file.';
}
