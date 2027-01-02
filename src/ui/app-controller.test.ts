import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_READING_TYPOGRAPHY,
  type BookPosition,
  type BookRenderer,
  type BookSession,
} from '../renderer/contract';
import { MalformedXhtmlError } from '../renderer/sanitizer';
import { UnsafeEpubArchiveError, type ZipViolationCode } from '../renderer/zip-validator';
import type { AiProviderRequestOptions, AiStoryAnalysisRequest, AiStoryAnalysisResponse } from '../ai/types';
import { buildAiRelationCorrectionKey } from '../ai/corrections-types';
import { TextAiProviderError } from '../ai/story-prompt';
import {
  AI_CORRECTIONS_LIMITS,
  ANALYSIS_CACHE_VERSION,
  LibraryStorageError,
} from '../storage/library-db';
import {
  getMediaOverlayStorageKey,
  MAX_MEDIA_OVERLAY_FRAGMENT_LENGTH,
  type LibraryStore,
  type ReadingPositionStore,
  type StoredAiSettings,
  type StoredBookRecord,
} from '../storage';

const { createBookRendererMock } = vi.hoisted(() => ({
  createBookRendererMock: vi.fn(),
}));

let capturedLibraryHandlers:
  | {
      onFileSelected: (file: File) => void;
      onReadBook: (bookId: string) => void;
      onRemoveBook: (book: unknown) => void;
    }
  | undefined;
let capturedReaderHandlers:
  | {
      onBackToLibrary: () => void;
      onLayoutChange: (layout: 'paginated' | 'scrolled') => void;
      onSelectTocItem: (item: { label: string; href: string | null; subitems: readonly [] }) => void;
      onSelectHeading?: (heading: {
        id: string;
        sectionIndex: number;
        level: 1 | 2 | 3 | 4 | 5 | 6;
        text: string;
        indexInSection: number;
      }) => void;
      onNavigateHeading?: (direction: 'next' | 'previous') => void;
      onSelectPageListItem?: (item: { label: string; href: string }) => void;
      onJumpToPageQuery?: (query: string) => void;
      onOpenPageJumpShortcut?: () => void;
      onExportNotes?: () => void;
      onGoToFootnote?: (href: string) => void;
      onConfirmExternalLink?: (link: { url: string; kind: 'web' | 'email'; restoreFocus: () => boolean }) => void;
      onSearchSubmit?: (query: string) => void;
      onSearchClear?: () => void;
      onSearchClose?: () => void;
      onSelectSearchMatch?: (match: {
        cfi: string;
        sectionIndex: number;
        sectionTitle: string;
        snippet: { before: string; match: string; after: string };
      }) => void;
      onToggleBookmark?: () => void;
      onSelectBookmark?: (bookmark: {
        id: string;
        bookId: string;
        cfi: string;
        sectionIndex: number;
        characterOffset: number;
        sectionTitle: string;
        snippet: string;
        createdAt: number;
      }) => void;
      onRemoveBookmark?: (bookmark: {
        id: string;
        bookId: string;
        cfi: string;
        sectionIndex: number;
        characterOffset: number;
        sectionTitle: string;
        snippet: string;
        createdAt: number;
      }) => void;
      onToggleReadAloud?: () => void;
      onStopReadAloud?: () => void;
      onReadAloudPreviousSentence?: () => void;
      onReadAloudNextSentence?: () => void;
      onToggleIllustrationsEnabled?: (enabled: boolean) => void;
      onSaveIllustrationKey?: (apiKey: string) => Promise<void> | void;
      onRemoveIllustrationKey?: () => Promise<void> | void;
      onSelectIllustrationProvider?: (provider: 'openai' | 'google' | 'stability') => Promise<void> | void;
      onTestIllustrationKey?: () => Promise<void> | void;
      onIllustrateScene?: () => void;
      onSaveIllustration?: (altText: string) => void;
      onDiscardIllustration?: () => void;
      onDeleteIllustration?: () => void;
      onSelectSavedIllustration?: (illustration: unknown) => void;
      onRemoveSavedIllustration?: (illustration: unknown) => void;
      onWhosWhoOpen?: () => void;
      onCorrectAiDescription?: (character: unknown, description: string) => void;
      onRenameAiCharacter?: (character: unknown, newName: string) => void;
      onEditAiRelation?: (character: unknown, relation: unknown, nextLabel: string) => void;
      onRemoveAiRelation?: (character: unknown, relation: unknown) => void;
      onEditAiFamilyLink?: (link: unknown, nextLabel: string) => void;
      onRemoveAiFamilyLink?: (link: unknown) => void;
      onSaveAiKey?: (apiKey: string) => Promise<void> | void;
      onTestAiKey?: () => Promise<void> | void;
      onToggleAiEnabled?: (enabled: boolean) => Promise<void> | void;
      onSelectAiProvider?: (provider: 'anthropic' | 'openai' | 'gemini' | 'local' | 'custom') => Promise<void> | void;
      onSelectAiModel?: (model: string) => Promise<void> | void;
      onChangeLocalAiConfig?: (config: { readonly host: 'localhost' | '127.0.0.1'; readonly port: number }) => Promise<void> | void;
      onRemoveAiKey?: () => Promise<void> | void;
      onSaveCustomAiUrl?: (baseUrl: string) => Promise<void> | void;
      onAcknowledgeCustomAiOrigin?: (origin: string, acknowledged: boolean) => Promise<void> | void;
      onNavigatePrevious?: () => void;
      onNavigateNext?: () => void;
    }
  | undefined;
let capturedRendererOptions:
  | {
      onPositionChange?: (position: {
        sectionIndex: number;
        characterOffset: number;
        cfi?: string;
        atStart?: boolean;
        atEnd?: boolean;
        sectionFraction?: number;
      }) => void;
      onFootnoteActivate?: (footnote: unknown) => void;
      onExternalLinkActivate?: (link: unknown) => void;
    }
  | undefined;
let showFootnoteCalls: unknown[] = [];
let closeFootnoteCalls = 0;
let showExternalLinkCalls: unknown[] = [];
let closeExternalLinkCalls = 0;
let searchPanelMock = {
  setSearching: vi.fn(),
  setResults: vi.fn(),
  setError: vi.fn(),
  setActiveMatch: vi.fn(),
  clear: vi.fn(),
};
let bookmarksPanelMock = {
  setBookmarks: vi.fn(),
  setActiveBookmark: vi.fn(),
  focusBookmarkAt: vi.fn(),
  clear: vi.fn(),
};
let tocPanelMock = {
  setActivePageHref: vi.fn(),
  setPageJumpError: vi.fn(),
  focusPageJumpInput: vi.fn(),
};
let whosWhoPanelMock = {
  setCharacters: vi.fn(),
  setFamilyTree: vi.fn(),
  setTimeline: vi.fn(),
  setAiStatus: vi.fn(),
  setLoading: vi.fn(),
  setPoliteAnnouncementsSuppressed: vi.fn(),
  setActiveCharacter: vi.fn(),
  focusCharacter: vi.fn(),
  clear: vi.fn(),
  illustrationsList: {
    contains: vi.fn(() => false),
  },
};
let toolbarMock = {
  focusIllustrateSceneButton: vi.fn(),
};
let showIllustrationMock = vi.fn();
let closeIllustrationMock = vi.fn();
let setIllustrateSceneEnabledMock = vi.fn();
let setIllustrateSceneBusyMock = vi.fn();
let setSavedIllustrationsMock = vi.fn();
let focusSavedIllustrationMock = vi.fn(() => true);
let setAiSettingsMock = vi.fn();
let setIllustrationSettingsMock = vi.fn();
let setReaderPoliteAnnouncementsSuppressedMock = vi.fn();
let setBookmarkedCalls: boolean[] = [];
let bookmarksOpenState = false;
let whosWhoOpenState = false;
let statusCalls: string[] = [];
let statusOptionCalls: Array<{
  message: string;
  options?: { userAction?: boolean; visual?: boolean } | undefined;
}> = [];
let errorCalls: string[] = [];
let readAloudStates: string[] = [];
let suppressionStates: boolean[] = [];
let shownSessions: BookSession[] = [];
let libraryHiddenStates: boolean[] = [];

vi.mock('../renderer', async () => {
  const { DEFAULT_READING_TYPOGRAPHY: DefaultTypography } = await import('../renderer/contract');
  const { EPUB_ARCHIVE_LIMITS, UnsafeEpubArchiveError: ZipUnsafeError } = await import('../renderer/zip-validator');
  const {
    MalformedXhtmlError: SanitizerMalformedXhtmlError,
    parseAllowedExternalAnchorUri: SanitizerParseAllowedExternalAnchorUri,
  } = await import('../renderer/sanitizer');
  return {
    createBookRenderer: createBookRendererMock,
    DEFAULT_READING_TYPOGRAPHY: DefaultTypography,
    EPUB_ARCHIVE_LIMITS,
    MalformedXhtmlError: SanitizerMalformedXhtmlError,
    parseAllowedExternalAnchorUri: SanitizerParseAllowedExternalAnchorUri,
    UnsafeEpubArchiveError: ZipUnsafeError,
  };
});

vi.mock('./library-view', () => ({
  createLibraryView: (handlers: {
    onFileSelected: (file: File) => void;
    onReadBook: (bookId: string) => void;
    onRemoveBook: (book: unknown) => void;
  }) => {
    capturedLibraryHandlers = handlers;
    return {
      root: {} as HTMLElement,
      renderBooks: vi.fn(),
      setHidden: (hidden: boolean) => {
        libraryHiddenStates.push(hidden);
      },
      focusBookOrOpenButton: vi.fn(),
    };
  },
}));

vi.mock('./reader-view', () => ({
  isPaginatedNavigation: (session: BookSession) => session.currentLayout() === 'paginated',
  createReaderView: (
    _mainEl: unknown,
    _layout: unknown,
    handlers: {
      onBackToLibrary: () => void;
      onLayoutChange: (layout: 'paginated' | 'scrolled') => void;
      onSelectTocItem: (item: { label: string; href: string | null; subitems: readonly [] }) => void;
      onSelectHeading?: (heading: {
        id: string;
        sectionIndex: number;
        level: 1 | 2 | 3 | 4 | 5 | 6;
        text: string;
        indexInSection: number;
      }) => void;
      onNavigateHeading?: (direction: 'next' | 'previous') => void;
      onSelectPageListItem?: (item: { label: string; href: string }) => void;
      onJumpToPageQuery?: (query: string) => void;
      onOpenPageJumpShortcut?: () => void;
      onExportNotes?: () => void;
      onGoToFootnote?: (href: string) => void;
      onConfirmExternalLink?: (link: { url: string; kind: 'web' | 'email'; restoreFocus: () => boolean }) => void;
      onSearchSubmit?: (query: string) => void;
      onSearchClear?: () => void;
      onSearchClose?: () => void;
      onSelectSearchMatch?: (match: {
        cfi: string;
        sectionIndex: number;
        sectionTitle: string;
        snippet: { before: string; match: string; after: string };
      }) => void;
      onToggleBookmark?: () => void;
      onSelectBookmark?: (bookmark: {
        id: string;
        bookId: string;
        cfi: string;
        sectionIndex: number;
        characterOffset: number;
        sectionTitle: string;
        snippet: string;
        createdAt: number;
      }) => void;
      onRemoveBookmark?: (bookmark: {
        id: string;
        bookId: string;
        cfi: string;
        sectionIndex: number;
        characterOffset: number;
        sectionTitle: string;
        snippet: string;
        createdAt: number;
      }) => void;
      onToggleReadAloud?: () => void;
      onStopReadAloud?: () => void;
      onReadAloudPreviousSentence?: () => void;
      onReadAloudNextSentence?: () => void;
      onToggleIllustrationsEnabled?: (enabled: boolean) => void;
      onSaveIllustrationKey?: (apiKey: string) => Promise<void> | void;
      onRemoveIllustrationKey?: () => Promise<void> | void;
      onSelectIllustrationProvider?: (provider: 'openai' | 'google' | 'stability') => Promise<void> | void;
      onTestIllustrationKey?: () => Promise<void> | void;
      onIllustrateScene?: () => void;
      onSaveIllustration?: (altText: string) => void;
      onDiscardIllustration?: () => void;
      onDeleteIllustration?: () => void;
      onSelectSavedIllustration?: (illustration: unknown) => void;
      onRemoveSavedIllustration?: (illustration: unknown) => void;
    },
  ) => {
    capturedReaderHandlers = handlers;
    return {
      root: {} as HTMLElement,
      toolbar: toolbarMock,
      searchPanel: searchPanelMock,
      bookmarksPanel: bookmarksPanelMock,
      tocPanel: tocPanelMock,
      whosWhoPanel: whosWhoPanelMock,
      isWhosWhoOpen: () => whosWhoOpenState,
      showIllustration: showIllustrationMock,
      closeIllustration: closeIllustrationMock,
      setIllustrateSceneEnabled: setIllustrateSceneEnabledMock,
      setIllustrateSceneBusy: setIllustrateSceneBusyMock,
      setSavedIllustrations: setSavedIllustrationsMock,
      focusSavedIllustration: focusSavedIllustrationMock,
      setAiSettings: setAiSettingsMock,
      setIllustrationSettings: setIllustrationSettingsMock,
      viewport: {
        root: {} as HTMLElement,
        clear: vi.fn(),
        focus: vi.fn(),
      },
      showSession: (session: BookSession) => {
        shownSessions.push(session);
      },
      showFootnote: (footnote: unknown) => {
        showFootnoteCalls.push(footnote);
      },
      closeFootnote: () => {
        closeFootnoteCalls += 1;
      },
      showExternalLink: (link: unknown) => {
        showExternalLinkCalls.push(link);
      },
      closeExternalLink: () => {
        closeExternalLinkCalls += 1;
      },
      isBookmarksOpen: () => bookmarksOpenState,
      setBookmarked: (bookmarked: boolean) => {
        setBookmarkedCalls.push(bookmarked);
      },
      closeBookmarksIfNarrow: vi.fn(),
      resetForLibrary: vi.fn(),
      updateSectionControls: vi.fn(),
      setTypographyValues: vi.fn(),
      setThemeValue: vi.fn(),
      setReadAloudState: (state: string) => {
        readAloudStates.push(state);
      },
      setPoliteAnnouncementsSuppressed: setReaderPoliteAnnouncementsSuppressedMock,
      setSelectedTocHref: vi.fn(),
      syncTocLocation: vi.fn(),
      closeTocIfNarrow: vi.fn(),
      closeSearchIfNarrow: vi.fn(),
      handleContentKeydown: vi.fn(),
      bindKeyboardShortcuts: vi.fn(),
    };
  },
}));

vi.mock('./status-region', () => ({
  createStatusRegion: () => {
    let suppressed = false;
    return {
      elements: [],
      setHeading: vi.fn(),
      hideUndoAction: vi.fn(),
      setPoliteAnnouncementsSuppressed: (next: boolean) => {
        suppressed = next;
        suppressionStates.push(next);
      },
      isPoliteAnnouncementsSuppressed: () => suppressed,
      announceStatus: (
        message: string,
        _undoAction?: unknown,
        options?: { userAction?: boolean; visual?: boolean },
      ) => {
        if (!suppressed || options?.userAction) {
          statusCalls.push(message);
          statusOptionCalls.push({ message, options });
        }
      },
      announceError: (message: string) => {
        errorCalls.push(message);
      },
    };
  },
}));

import {
  describeError,
  formatPageTurnAnnouncement,
  formatSectionAnnouncement,
  initKathaApp,
  resolveEffectiveTheme,
} from './app-controller';

describe('describeError', () => {
  it('translates undersized non-ZIP End of Central Directory errors to plain reader guidance', () => {
    const err = new UnsafeEpubArchiveError([
      {
        code: 'MALFORMED_ARCHIVE',
        message: 'Archive is too small to contain a ZIP End of Central Directory record.',
      },
    ]);

    const message = describeError(err);
    expect(message).toContain('.epub');
    expect(message).toContain('DRM-free');
    expect(message).not.toContain('End of Central Directory');
    expect(message).not.toContain('Unsafe EPUB archive rejected');
  });

  it('translates missing ZIP End of Central Directory signature errors to plain reader guidance', () => {
    const err = new UnsafeEpubArchiveError([
      {
        code: 'MALFORMED_ARCHIVE',
        message: 'Missing ZIP End of Central Directory signature.',
      },
    ]);

    const message = describeError(err);
    expect(message).toContain('.epub');
    expect(message).not.toContain('End of Central Directory');
    expect(message).not.toContain('Unsafe EPUB archive rejected');
  });

  it('keeps local-header mismatch MALFORMED_ARCHIVE errors under Unsafe EPUB archive rejected', () => {
    const err = new UnsafeEpubArchiveError([
      {
        code: 'MALFORMED_ARCHIVE',
        message: 'Local file header filename "evil.xhtml" does not match Central Directory filename "ch1.xhtml".',
      },
    ]);

    const message = describeError(err);
    expect(message).toMatch(/^Unsafe EPUB archive rejected:/);
    expect(message).not.toContain('Central Directory');
  });

  it('maps every SEC-03 and SEC-04 violation code to a plain explanation with Unsafe EPUB archive rejected prefix', () => {
    const codes: readonly ZipViolationCode[] = [
      'MALFORMED_ARCHIVE',
      'MAX_COMPRESSED_BYTES_EXCEEDED',
      'MAX_ENTRY_COUNT_EXCEEDED',
      'PATH_TRAVERSAL',
      'ABSOLUTE_PATH',
      'INVALID_ENTRY_NAME',
      'DUPLICATE_ENTRY',
      'MAX_ENTRY_UNCOMPRESSED_BYTES_EXCEEDED',
      'MAX_UNCOMPRESSED_BYTES_EXCEEDED',
      'MAX_COMPRESSION_RATIO_EXCEEDED',
      'FORGED_UNCOMPRESSED_SIZE',
      'CRC32_MISMATCH',
      'UNSUPPORTED_COMPRESSION_METHOD',
    ];

    for (const code of codes) {
      const err = new UnsafeEpubArchiveError([
        {
          code,
          message: `Raw technical message for ${code}`,
        },
      ]);
      const message = describeError(err);
      expect(message, `Expected prefix for ${code}`).toMatch(/^Unsafe EPUB archive rejected:/);
      expect(message, `Expected raw technical message to be translated for ${code}`).not.toContain(
        `Raw technical message for ${code}`,
      );
    }
  });

  it('preserves LibraryStorageError messages', () => {
    const err = new LibraryStorageError(
      'QUOTA_EXCEEDED',
      'Not enough browser storage space to save this book. Try removing an existing book first.',
    );
    expect(describeError(err)).toBe(err.message);
  });

  it('maps generic EPUB parser errors to plain reader guidance without forwarding raw jargon', () => {
    const err = new Error('TypeError: Cannot read properties of undefined (reading "rootfiles")');
    const message = describeError(err);
    expect(message).toContain('.epub');
    expect(message).not.toContain('rootfiles');
    expect(message).not.toContain('TypeError');
  });

  it('maps MalformedXhtmlError and foliate malformed XHTML errors to plain malformed XHTML guidance', () => {
    const sanitizerErr = new MalformedXhtmlError('Opening and ending tag mismatch: p line 5 and div');
    const sanitizerMessage = describeError(sanitizerErr);
    expect(sanitizerMessage).toBe('Could not display this chapter because it contains malformed XHTML.');
    expect(sanitizerMessage).not.toContain('line 5');

    const loaderErr = new Error('Malformed XHTML in OEBPS/ch2.xhtml: Opening and ending tag mismatch');
    loaderErr.name = 'MalformedXhtmlError';
    expect(describeError(loaderErr)).toBe('Could not display this chapter because it contains malformed XHTML.');
  });
});

describe('formatSectionAnnouncement', () => {
  it('formats section number with trimmed chapter title when present', () => {
    const session = {
      sections: [
        { index: 0, id: 'ch1', href: 'ch1.xhtml', title: '  Chapter 1: Fog at the Pier  ', linear: true },
        { index: 1, id: 'ch2', href: 'ch2.xhtml', title: 'Chapter 2: The Bell Tower', linear: true },
      ],
    };

    expect(formatSectionAnnouncement(session, { sectionIndex: 0, characterOffset: 0 })).toBe(
      'Section 1 of 2: Chapter 1: Fog at the Pier',
    );
    expect(formatSectionAnnouncement(session, { sectionIndex: 1, characterOffset: 0 })).toBe(
      'Section 2 of 2: Chapter 2: The Bell Tower',
    );
  });

  it('omits the colon when a section has no title or only whitespace', () => {
    const session = {
      sections: [
        { index: 0, id: 's1', href: 's1.xhtml', linear: true },
        { index: 1, id: 's2', href: 's2.xhtml', title: '   ', linear: true },
      ],
    };

    expect(formatSectionAnnouncement(session, { sectionIndex: 0, characterOffset: 0 })).toBe('Section 1 of 2');
    expect(formatSectionAnnouncement(session, { sectionIndex: 1, characterOffset: 0 })).toBe('Section 2 of 2');
  });
});

describe('formatPageTurnAnnouncement', () => {
  const session = {
    sections: [
      { index: 0, id: 'ch1', href: 'ch1.xhtml', title: 'Chapter 1', linear: true },
      { index: 1, id: 'ch2', href: 'ch2.xhtml', title: 'Chapter 2', linear: true },
    ],
  };

  it('formats rounded percentages and start of section at 0%', () => {
    expect(
      formatPageTurnAnnouncement(session, {
        sectionIndex: 0,
        characterOffset: 120,
        sectionFraction: 0.1111,
      }),
    ).toBe('Section 1 of 2, 11%');
    expect(
      formatPageTurnAnnouncement(session, {
        sectionIndex: 0,
        characterOffset: 0,
        sectionFraction: 0,
      }),
    ).toBe('Section 1 of 2, start of section');
    expect(
      formatPageTurnAnnouncement(session, {
        sectionIndex: 1,
        characterOffset: 900,
        sectionFraction: 1,
      }),
    ).toBe('Section 2 of 2, 100%');
  });

  it('clamps out-of-range fractions, handles missing or non-finite fractions, and supports directional cues', () => {
    expect(
      formatPageTurnAnnouncement(session, {
        sectionIndex: 0,
        characterOffset: 10,
        sectionFraction: 1.5,
      }),
    ).toBe('Section 1 of 2, 100%');
    expect(
      formatPageTurnAnnouncement(session, {
        sectionIndex: 0,
        characterOffset: 10,
        sectionFraction: Number.NaN,
      }),
    ).toBe('Section 1 of 2');
    expect(
      formatPageTurnAnnouncement(
        session,
        { sectionIndex: 0, characterOffset: 120, sectionFraction: 0.1111 },
        'next',
      ),
    ).toBe('Next page, Section 1 of 2, 11%');
    expect(
      formatPageTurnAnnouncement(
        session,
        { sectionIndex: 0, characterOffset: 80, sectionFraction: 0.1111 },
        'previous',
      ),
    ).toBe('Previous page, Section 1 of 2, 11%');
    expect(
      formatPageTurnAnnouncement(session, { sectionIndex: 0, characterOffset: 50 }, 'next'),
    ).toBe('Next page, Section 1 of 2');
  });
});

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakeSession(title: string): BookSession & { closeSpy: ReturnType<typeof vi.fn> } {
  const closeSpy = vi.fn(async () => {});
  return {
    metadata: { title, authors: ['Mira Solis'], language: 'en' },
    sections: [{ index: 0, id: 'ch1', href: 'ch1.xhtml', title: 'Chapter 1', linear: true }],
    toc: [],
    pageProgressionDirection: 'ltr',
    renditionOrientation: 'auto',
    supportsLayoutSwitching: true,
    supportsTypography: true,
    getZoom: () => 'fit-page',
    setZoom: vi.fn(),
    currentLayout: () => 'scrolled',
    setLayout: vi.fn(),
    currentTypography: () => ({ ...DEFAULT_READING_TYPOGRAPHY }),
    setTypography: vi.fn(),
    currentTheme: () => undefined,
    setTheme: vi.fn(),
    currentPosition: () => ({ sectionIndex: 0, characterOffset: 0 }),
    goToSection: vi.fn(async () => ({ sectionIndex: 0, characterOffset: 0 })),
    goToHref: vi.fn(async () => ({ sectionIndex: 0, characterOffset: 0 })),
    goToCfi: vi.fn(async () => ({ sectionIndex: 0, characterOffset: 0 })),
    nextSection: vi.fn(async () => null),
    previousSection: vi.fn(async () => null),
    nextPage: vi.fn(async () => null),
    previousPage: vi.fn(async () => null),
    scrollBy: vi.fn(() => false),
    scrollPage: vi.fn(() => false),
    scrollToEdge: vi.fn(() => false),
    readPrefixText: vi.fn(async () => ({ text: '', position: { sectionIndex: 0, characterOffset: 0 }, sections: [] })),
    readSectionSentences: vi.fn(async () => []),
    search: vi.fn(async (query: string) => ({ query, matches: [], truncated: false })),
    goToSearchMatch: vi.fn(async () => ({ sectionIndex: 0, characterOffset: 0 })),
    clearSearchHighlights: vi.fn(),
    close: closeSpy,
    closeSpy,
  };
}

function setupControllerDom(): void {
  const mainEl = { replaceChildren: vi.fn() };
  const skipLink = { setAttribute: vi.fn() };
  vi.stubGlobal('document', {
    title: '',
    visibilityState: 'visible',
    getElementById: (id: string) => {
      if (id === 'app') return mainEl;
      if (id === 'skip-link') return skipLink;
      return null;
    },
    addEventListener: vi.fn(),
  });
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    localStorage: {
      getItem: () => null,
      setItem: vi.fn(),
    },
  });
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
  }
}

describe('initKathaApp open sequence concurrency guards', () => {
  afterEach(() => {
    createBookRendererMock.mockReset();
    capturedLibraryHandlers = undefined;
    capturedReaderHandlers = undefined;
    capturedRendererOptions = undefined;
    statusCalls = [];
    errorCalls = [];
    shownSessions = [];
    libraryHiddenStates = [];
    vi.unstubAllGlobals();
  });

  it('closes a superseded session when a newer openStoredBook request finishes first', async () => {
    setupControllerDom();

    const deferredOpenA = createDeferred<BookSession>();
    const deferredOpenB = createDeferred<BookSession>();
    let openCall = 0;

    const renderer: BookRenderer = {
      engineName: 'mock',
      open: vi.fn(() => {
        openCall += 1;
        return openCall === 1 ? deferredOpenA.promise : deferredOpenB.promise;
      }),
    };
    createBookRendererMock.mockReturnValue(renderer);

    const makeRecord = (id: string, title: string): StoredBookRecord => ({
      metadata: {
        id,
        title,
        authors: ['Mira Solis'],
        fileName: `${id}.epub`,
        addedAt: 1,
        lastOpenedAt: 1,
        byteSize: 4,
      },
      data: new ArrayBuffer(4),
    });

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async (id: string) => makeRecord(id, id === 'book-a' ? 'Book A' : 'Book B')),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(async () => {}),
      getReadingPosition: vi.fn(async () => null),
      saveReadingPosition: vi.fn(async () => {}),
      deleteReadingPosition: vi.fn(async () => {}),
      getActiveBookId: vi.fn(async () => null),
      setActiveBookId: vi.fn(async () => {}),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    await flushMicrotasks();

    // Trigger overlapping opens: Book A starts, then Book B supersedes it before A resolves
    capturedLibraryHandlers!.onReadBook('book-a');
    await flushMicrotasks();
    capturedLibraryHandlers!.onReadBook('book-b');
    await flushMicrotasks();

    const sessionA = createFakeSession('Book A');
    const sessionB = createFakeSession('Book B');

    // Book B finishes first
    deferredOpenB.resolve(sessionB);
    await flushMicrotasks();
    expect(shownSessions).toEqual([sessionB]);
    expect(sessionB.closeSpy).not.toHaveBeenCalled();

    // Stale Book A resolves afterwards and must close immediately without replacing Book B
    deferredOpenA.resolve(sessionA);
    await flushMicrotasks();
    expect(sessionA.closeSpy).toHaveBeenCalledTimes(1);
    expect(sessionB.closeSpy).not.toHaveBeenCalled();
    expect(shownSessions).toEqual([sessionB]);
    expect(statusCalls).toEqual(['Opened "Book B".']);
  });

  it('closes an in-flight handleIncomingFile session when the user returns to library before open resolves', async () => {
    setupControllerDom();

    const deferredOpen = createDeferred<BookSession>();
    const renderer: BookRenderer = {
      engineName: 'mock',
      open: vi.fn(() => deferredOpen.promise),
    };
    createBookRendererMock.mockReturnValue(renderer);

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => null),
      saveBook: vi.fn(async () => ({
        id: 'saved-1',
        title: 'Slow Book',
        authors: ['Mira Solis'],
        fileName: 'slow.epub',
        addedAt: 1,
        lastOpenedAt: 1,
        byteSize: 4,
      })),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(async () => {}),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    await flushMicrotasks();

    const fakeFile = {
      name: 'slow.epub',
      size: 4,
      arrayBuffer: async () => new ArrayBuffer(4),
    } as unknown as File;

    capturedLibraryHandlers!.onFileSelected(fakeFile);
    await flushMicrotasks();

    // User clicks Back to library while the open is still in flight
    capturedReaderHandlers!.onBackToLibrary();
    await flushMicrotasks();

    const lateSession = createFakeSession('Slow Book');
    deferredOpen.resolve(lateSession);
    await flushMicrotasks();

    expect(lateSession.closeSpy).toHaveBeenCalledTimes(1);
    expect(shownSessions).toEqual([]);
    expect(libraryHiddenStates).toEqual([false]);
    expect(statusCalls).toEqual(['Returned to library.']);
  });

  it('ignores errors from stale open requests so they do not close the newer session or announce stale errors', async () => {
    setupControllerDom();

    const deferredOpenA = createDeferred<BookSession>();
    const deferredOpenB = createDeferred<BookSession>();
    let openCall = 0;

    const renderer: BookRenderer = {
      engineName: 'mock',
      open: vi.fn(() => {
        openCall += 1;
        return openCall === 1 ? deferredOpenA.promise : deferredOpenB.promise;
      }),
    };
    createBookRendererMock.mockReturnValue(renderer);

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async (id: string) => ({
        metadata: {
          id,
          title: id,
          authors: [],
          fileName: `${id}.epub`,
          addedAt: 1,
          lastOpenedAt: 1,
          byteSize: 4,
        },
        data: new ArrayBuffer(4),
      })),
      touchBook: vi.fn(async () => {}),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    await flushMicrotasks();

    capturedLibraryHandlers!.onReadBook('book-a');
    await flushMicrotasks();
    capturedLibraryHandlers!.onReadBook('book-b');
    await flushMicrotasks();

    const sessionB = createFakeSession('Book B');
    deferredOpenB.resolve(sessionB);
    await flushMicrotasks();

    // Now the stale Book A open rejects
    deferredOpenA.reject(new Error('Stale open failed'));
    await flushMicrotasks();

    expect(sessionB.closeSpy).not.toHaveBeenCalled();
    expect(errorCalls).toEqual([]);
    expect(shownSessions).toEqual([sessionB]);
  });

  it('announces intra-chapter paginated turns without duplicate announcements on mode switch or TOC jump', async () => {
    setupControllerDom();

    let currentLayout: 'scrolled' | 'paginated' = 'scrolled';
    let currentPos: {
      sectionIndex: number;
      characterOffset: number;
      sectionFraction?: number;
      atStart?: boolean;
      atEnd?: boolean;
    } = {
      sectionIndex: 0,
      characterOffset: 0,
      sectionFraction: 0,
      atStart: true,
      atEnd: false,
    };

    const session: BookSession = {
      metadata: { title: 'The Lantern Harbor', authors: ['Mira Solis'], language: 'en' },
      sections: [
        { index: 0, id: 'ch1', href: 'ch1.xhtml', title: 'Chapter 1', linear: true },
        { index: 1, id: 'ch2', href: 'ch2.xhtml', title: 'Chapter 2', linear: true },
      ],
      toc: [{ label: 'Chapter 1', href: 'ch1.xhtml', subitems: [] }],
      pageProgressionDirection: 'ltr',
      renditionOrientation: 'auto',
      supportsLayoutSwitching: true,
      supportsTypography: true,
      getZoom: () => 'fit-page',
      setZoom: vi.fn(),
      currentLayout: () => currentLayout,
      setLayout: vi.fn((layout) => {
        currentLayout = layout;
      }),
      currentTypography: () => ({ ...DEFAULT_READING_TYPOGRAPHY }),
      setTypography: vi.fn(),
      currentTheme: () => undefined,
      setTheme: vi.fn(),
      currentPosition: () => currentPos,
      goToSection: vi.fn(async () => currentPos),
      goToHref: vi.fn(async () => {
        currentPos = {
          sectionIndex: 0,
          characterOffset: 300,
          sectionFraction: 0.5,
          atStart: false,
          atEnd: false,
        };
        return currentPos;
      }),
      goToCfi: vi.fn(async () => currentPos),
      nextSection: vi.fn(async () => null),
      previousSection: vi.fn(async () => null),
      nextPage: vi.fn(async () => null),
      previousPage: vi.fn(async () => null),
      scrollBy: vi.fn(() => false),
      scrollPage: vi.fn(() => false),
      scrollToEdge: vi.fn(() => false),
      readPrefixText: vi.fn(async () => ({ text: '', position: currentPos, sections: [] })),
      readSectionSentences: vi.fn(async () => []),
      search: vi.fn(async (query: string) => ({ query, matches: [], truncated: false })),
      goToSearchMatch: vi.fn(async () => currentPos),
      clearSearchHighlights: vi.fn(),
      close: vi.fn(async () => {}),
    };

    const renderer: BookRenderer = {
      engineName: 'mock',
      open: vi.fn(async () => session),
    };
    createBookRendererMock.mockImplementation((opts) => {
      capturedRendererOptions = opts;
      return renderer;
    });

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'book-1',
          title: 'The Lantern Harbor',
          authors: ['Mira Solis'],
          fileName: 'lantern.epub',
          addedAt: 1,
          lastOpenedAt: 1,
          byteSize: 4,
        },
        data: new ArrayBuffer(4),
      })),
      touchBook: vi.fn(async () => {}),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    await flushMicrotasks();

    capturedLibraryHandlers!.onReadBook('book-1');
    await flushMicrotasks();
    expect(statusCalls).toEqual(['Opened "The Lantern Harbor".']);

    // In scrolled mode, intra-section fraction change does not announce a page turn
    currentPos = { sectionIndex: 0, characterOffset: 50, sectionFraction: 0.1 };
    capturedRendererOptions!.onPositionChange?.(currentPos);
    expect(statusCalls).toEqual(['Opened "The Lantern Harbor".']);

    // Switching to paginated mode announces only the mode switch (no duplicate page-turn announcement)
    capturedReaderHandlers!.onLayoutChange('paginated');
    expect(statusCalls).toEqual(['Opened "The Lantern Harbor".', 'Switched to paginated mode.']);

    // Re-emitting the same position after mode switch does not overwrite the mode-switch status
    capturedRendererOptions!.onPositionChange?.(currentPos);
    expect(statusCalls).toEqual(['Opened "The Lantern Harbor".', 'Switched to paginated mode.']);

    // Turning forward inside Chapter 1 announces rounded percentage
    currentPos = { sectionIndex: 0, characterOffset: 120, sectionFraction: 0.251 };
    capturedRendererOptions!.onPositionChange?.(currentPos);
    expect(statusCalls.at(-1)).toBe('Section 1 of 2, 25%');

    // Adjacent turn with same rounded percentage appends directional cue
    currentPos = { sectionIndex: 0, characterOffset: 160, sectionFraction: 0.254 };
    capturedRendererOptions!.onPositionChange?.(currentPos);
    expect(statusCalls.at(-1)).toBe('Next page, Section 1 of 2, 25%');

    // Turning backward to 0% announces start of section
    currentPos = { sectionIndex: 0, characterOffset: 0, sectionFraction: 0 };
    capturedRendererOptions!.onPositionChange?.(currentPos);
    expect(statusCalls.at(-1)).toBe('Section 1 of 2, start of section');

    // TOC jump syncs tracked position so subsequent identical relocate does not overwrite TOC announcement
    capturedReaderHandlers!.onSelectTocItem({ label: 'Chapter 1', href: 'ch1.xhtml', subitems: [] });
    await flushMicrotasks();
    expect(statusCalls.at(-1)).toBe('Moved to "Chapter 1", Section 1 of 2.');
    capturedRendererOptions!.onPositionChange?.(currentPos);
    expect(statusCalls.at(-1)).toBe('Moved to "Chapter 1", Section 1 of 2.');

    // Footnote activation forwards to readerView.showFootnote and section change auto-closes it
    showFootnoteCalls = [];
    closeFootnoteCalls = 0;
    const sampleFootnote = {
      label: 'Footnote 1',
      paragraphs: [[{ type: 'text', text: 'Harbor note.' }]],
      isCrossChapter: true,
      targetHref: 'ch2.xhtml#en1',
      restoreFocus: () => true,
    };
    capturedRendererOptions!.onFootnoteActivate?.(sampleFootnote);
    expect(showFootnoteCalls).toEqual([sampleFootnote]);

    // Same-section relocate does NOT auto-close footnote
    capturedRendererOptions!.onPositionChange?.({ sectionIndex: 0, characterOffset: 10, sectionFraction: 0.05 });
    expect(closeFootnoteCalls).toBe(0);

    // Changing section auto-closes footnote and external link dialog
    closeExternalLinkCalls = 0;
    showExternalLinkCalls = [];
    const sampleExternalLink = {
      url: 'https://www.w3.org/TR/epub-rs-33/#sec-epub-rs-external-links',
      kind: 'web' as const,
      restoreFocus: () => true,
    };
    capturedRendererOptions!.onExternalLinkActivate?.(sampleExternalLink);
    expect(showExternalLinkCalls).toEqual([sampleExternalLink]);

    capturedRendererOptions!.onPositionChange?.({ sectionIndex: 1, characterOffset: 0, sectionFraction: 0 });
    expect(closeFootnoteCalls).toBe(1);
    expect(closeExternalLinkCalls).toBe(1);

    // Confirming a web link calls window.open with noopener,noreferrer; confirming mailto: clicks a detached anchor
    const openSpy = vi.fn();
    vi.stubGlobal('window', { ...(globalThis.window ?? {}), open: openSpy });
    capturedReaderHandlers!.onConfirmExternalLink?.(sampleExternalLink);
    expect(openSpy).toHaveBeenCalledWith(
      'https://www.w3.org/TR/epub-rs-33/#sec-epub-rs-external-links',
      '_blank',
      'noopener,noreferrer',
    );

    const createdAnchors: Array<{ href: string; rel: string; clicked: boolean }> = [];
    const docRecord = document as unknown as Record<string, unknown>;
    const previousCreateElement = docRecord['createElement'];
    docRecord['createElement'] = (tag: string) => {
      if (tag.toLowerCase() === 'a') {
        const record = { href: '', rel: '', clicked: false };
        createdAnchors.push(record);
        return {
          set href(value: string) {
            record.href = value;
          },
          get href() {
            return record.href;
          },
          set rel(value: string) {
            record.rel = value;
          },
          get rel() {
            return record.rel;
          },
          click() {
            record.clicked = true;
          },
        } as unknown as HTMLAnchorElement;
      }
      return {};
    };
    try {
      capturedReaderHandlers!.onConfirmExternalLink?.({
        url: 'mailto:public-epub-wg@w3.org',
        kind: 'email',
        restoreFocus: () => true,
      });
      expect(createdAnchors).toEqual([
        { href: 'mailto:public-epub-wg@w3.org', rel: 'noopener noreferrer', clicked: true },
      ]);

      // Disallowed URLs passed to onConfirmExternalLink are ignored by defense-in-depth re-validation
      openSpy.mockClear();
      createdAnchors.length = 0;
      capturedReaderHandlers!.onConfirmExternalLink?.({
        url: 'javascript:alert(1)',
        kind: 'web',
        restoreFocus: () => true,
      });
      expect(openSpy).not.toHaveBeenCalled();
      expect(createdAnchors).toHaveLength(0);
    } finally {
      docRecord['createElement'] = previousCreateElement;
    }
  });
});

describe('resolveEffectiveTheme', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubMatchMedia(queries: Readonly<Record<string, boolean>>): void {
    vi.stubGlobal('window', {
      matchMedia: (query: string) => ({ matches: queries[query] ?? false }),
    });
  }

  it('returns explicit theme overrides regardless of OS media queries', () => {
    stubMatchMedia({
      '(prefers-color-scheme: dark)': true,
      '(prefers-contrast: more)': true,
    });

    expect(resolveEffectiveTheme('light')).toBe('light');
    expect(resolveEffectiveTheme('sepia')).toBe('sepia');
    expect(resolveEffectiveTheme('dark')).toBe('dark');
    expect(resolveEffectiveTheme('high-contrast')).toBe('high-contrast');
  });

  it('returns high-contrast when both prefers-color-scheme: dark and prefers-contrast: more match', () => {
    stubMatchMedia({
      '(prefers-color-scheme: dark)': true,
      '(prefers-contrast: more)': true,
    });

    expect(resolveEffectiveTheme()).toBe('high-contrast');
  });

  it('returns dark when prefers-color-scheme: dark matches without prefers-contrast: more', () => {
    stubMatchMedia({
      '(prefers-color-scheme: dark)': true,
      '(prefers-contrast: more)': false,
    });

    expect(resolveEffectiveTheme()).toBe('dark');
  });

  it('returns light when prefers-contrast: more matches under light OS color scheme', () => {
    stubMatchMedia({
      '(prefers-color-scheme: dark)': false,
      '(prefers-contrast: more)': true,
    });

    expect(resolveEffectiveTheme()).toBe('light');
  });

  it('returns light when neither dark mode nor high contrast matches', () => {
    stubMatchMedia({
      '(prefers-color-scheme: dark)': false,
      '(prefers-contrast: more)': false,
    });

    expect(resolveEffectiveTheme()).toBe('light');
  });

  it('falls back to light when window or window.matchMedia is unavailable', () => {
    vi.stubGlobal('window', undefined);
    expect(resolveEffectiveTheme()).toBe('light');

    vi.stubGlobal('window', {});
    expect(resolveEffectiveTheme()).toBe('light');
  });
});

describe('initKathaApp search coordination', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    createBookRendererMock.mockReset();
    capturedLibraryHandlers = undefined;
    capturedReaderHandlers = undefined;
    capturedRendererOptions = undefined;
    showFootnoteCalls = [];
    closeFootnoteCalls = 0;
    statusCalls = [];
    errorCalls = [];
    shownSessions = [];
    libraryHiddenStates = [];
    setAiSettingsMock.mockReset();
    setIllustrationSettingsMock.mockReset();
    whosWhoOpenState = false;
    searchPanelMock = {
      setSearching: vi.fn(),
      setResults: vi.fn(),
      setError: vi.fn(),
      setActiveMatch: vi.fn(),
      clear: vi.fn(),
    };
  });

  it('wires search submission, match navigation, and highlight cleanup on panel/book close', async () => {
    setupControllerDom();

    const match = {
      cfi: 'epubcfi(/6/4!/4/2/1:0,/4/2/1:5)',
      sectionIndex: 0,
      sectionTitle: 'Chapter 1',
      snippet: { before: 'The great ', match: 'whale', after: ' himself.' },
    };
    const session = createFakeSession('Moby-Dick');
    session.search = vi.fn(async (query: string) => ({
      query,
      matches: [match],
      truncated: false,
    }));
    session.goToSearchMatch = vi.fn(async () => ({
      sectionIndex: 0,
      characterOffset: 10,
      cfi: match.cfi,
    }));

    const renderer: BookRenderer = {
      engineName: 'mock',
      open: vi.fn(async () => session),
    };
    createBookRendererMock.mockReturnValue(renderer);

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'moby-1',
          title: 'Moby-Dick',
          authors: ['Herman Melville'],
          fileName: 'moby.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(8),
      })),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(),
      getReadingPosition: vi.fn(async () => null),
      saveReadingPosition: vi.fn(async () => {}),
      deleteReadingPosition: vi.fn(async () => {}),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    capturedLibraryHandlers!.onReadBook('moby-1');
    await vi.waitFor(() => {
      expect(shownSessions).toHaveLength(1);
    });

    capturedReaderHandlers!.onSearchSubmit?.('whale');
    await vi.waitFor(() => {
      expect(searchPanelMock.setResults).toHaveBeenCalledWith({
        query: 'whale',
        matches: [match],
        truncated: false,
      });
    });

    capturedReaderHandlers!.onSelectSearchMatch?.(match);
    await vi.waitFor(() => {
      expect(session.goToSearchMatch).toHaveBeenCalledWith(match);
      expect(searchPanelMock.setActiveMatch).toHaveBeenCalledWith(match.cfi);
      expect(statusCalls.some((msg) => msg.includes('Moved to match in Chapter 1'))).toBe(true);
    });

    capturedReaderHandlers!.onSearchClose?.();
    expect(session.clearSearchHighlights).toHaveBeenCalledTimes(1);

    capturedReaderHandlers!.onBackToLibrary();
    await vi.waitFor(() => {
      expect(session.closeSpy).toHaveBeenCalledTimes(1);
    });
    expect(session.clearSearchHighlights).toHaveBeenCalledTimes(2);
  });

  it('toggles, jumps to, removes bookmarks and restores book bookmarks on Undo', async () => {
    setupControllerDom();
    bookmarksPanelMock = {
      setBookmarks: vi.fn(),
      setActiveBookmark: vi.fn(),
      focusBookmarkAt: vi.fn(),
      clear: vi.fn(),
    };
    setBookmarkedCalls = [];
    bookmarksOpenState = true;

    const currentPos = {
      sectionIndex: 0,
      characterOffset: 12,
      cfi: 'epubcfi(/6/2!/4/2/1:12)',
    };
    const session = createFakeSession('Moby-Dick');
    session.currentPosition = () => currentPos;
    session.readSnippetAt = vi.fn(async () => 'Call me Ishmael.');
    session.goToCfi = vi.fn(async () => currentPos);

    createBookRendererMock.mockReturnValue({
      engineName: 'mock',
      open: vi.fn(async () => session),
    });

    const savedBookmarks: Array<{
      id: string;
      bookId: string;
      cfi: string;
      sectionIndex: number;
      characterOffset: number;
      sectionTitle: string;
      snippet: string;
      createdAt: number;
    }> = [];

    const bookMeta = {
      id: 'moby-1',
      title: 'Moby-Dick',
      authors: ['Herman Melville'],
      fileName: 'moby.epub',
      byteSize: 100,
      addedAt: 1,
      lastOpenedAt: 1,
    };

    const store = {
      listBooks: vi.fn(async () => [bookMeta]),
      getBook: vi.fn(async () => ({ metadata: bookMeta, data: new ArrayBuffer(8) })),
      saveBook: vi.fn(async () => bookMeta),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(async () => {
        savedBookmarks.length = 0;
      }),
      getReadingPosition: vi.fn(async () => null),
      saveReadingPosition: vi.fn(async () => {}),
      deleteReadingPosition: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => [...savedBookmarks]),
      saveBookmark: vi.fn(async (input) => {
        const record = {
          id: input.id ?? 'bm-1',
          bookId: input.bookId,
          cfi: input.cfi,
          sectionIndex: input.sectionIndex,
          characterOffset: input.characterOffset,
          sectionTitle: input.sectionTitle,
          snippet: input.snippet,
          createdAt: input.createdAt ?? 100,
        };
        savedBookmarks.push(record);
        return record;
      }),
      deleteBookmark: vi.fn(async (id: string) => {
        const idx = savedBookmarks.findIndex((b) => b.id === id);
        if (idx >= 0) savedBookmarks.splice(idx, 1);
      }),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    capturedLibraryHandlers!.onReadBook('moby-1');
    await vi.waitFor(() => {
      expect(shownSessions).toHaveLength(1);
    });

    // Toggle adds bookmark
    capturedReaderHandlers!.onToggleBookmark?.();
    await vi.waitFor(() => {
      expect(store.saveBookmark).toHaveBeenCalledTimes(1);
      expect(setBookmarkedCalls.at(-1)).toBe(true);
      expect(statusCalls.at(-1)).toContain('Bookmarked Chapter 1');
    });

    // Jump to bookmark calls goToCfi
    const bm = savedBookmarks[0]!;
    capturedReaderHandlers!.onSelectBookmark?.(bm);
    await vi.waitFor(() => {
      expect(session.goToCfi).toHaveBeenCalledWith(bm.cfi, bm.sectionIndex);
      expect(statusCalls.at(-1)).toContain('Moved to bookmark in Chapter 1');
    });

    // Remove bookmark from panel focuses next item / heading
    capturedReaderHandlers!.onRemoveBookmark?.(bm);
    await vi.waitFor(() => {
      expect(store.deleteBookmark).toHaveBeenCalledWith(bm.id);
      expect(bookmarksPanelMock.focusBookmarkAt).toHaveBeenCalledWith(0);
      expect(setBookmarkedCalls.at(-1)).toBe(false);
    });
  });

  it('wires read-aloud play, pause, resume, speech suppression, and stops on layout switch or library return', async () => {
    setupControllerDom();
    readAloudStates = [];
    suppressionStates = [];
    statusCalls = [];
    errorCalls = [];
    shownSessions = [];

    const spoken: Array<{ text: string; lang: string; onend: (() => void) | null; onerror: (() => void) | null }> = [];
    const synthesisMock = {
      speak: vi.fn((u: { text: string; lang: string; onend: (() => void) | null; onerror: (() => void) | null }) => {
        spoken.push(u);
      }),
      cancel: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    };
    class FakeUtterance {
      text: string;
      lang = '';
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      speechSynthesis: synthesisMock,
      SpeechSynthesisUtterance: FakeUtterance,
    });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);

    const session = createFakeSession('The Spoken Sea');
    session.readSectionSentences = vi.fn(async () => [
      { sectionIndex: 0, startOffset: 0, endOffset: 12, text: 'Hello ocean.', language: 'en' },
      { sectionIndex: 0, startOffset: 13, endOffset: 24, text: 'Calm tides.', language: 'en' },
    ]);

    const renderer: BookRenderer = {
      engineName: 'mock',
      open: vi.fn(async () => session),
    };
    createBookRendererMock.mockReturnValue(renderer);

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'sea-1',
          title: 'The Spoken Sea',
          authors: ['Mira Solis'],
          fileName: 'sea.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(8),
      })),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(),
      getReadingPosition: vi.fn(async () => null),
      saveReadingPosition: vi.fn(async () => {}),
      deleteReadingPosition: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      saveBookmark: vi.fn(),
      deleteBookmark: vi.fn(async () => {}),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    capturedLibraryHandlers!.onReadBook('sea-1');
    await vi.waitFor(() => {
      expect(shownSessions).toHaveLength(1);
    });

    // Start read aloud -> suppresses polite announcements and speaks first sentence
    capturedReaderHandlers!.onToggleReadAloud?.();
    await vi.waitFor(() => {
      expect(spoken).toHaveLength(1);
    });
    expect(spoken[0]?.text).toBe('Hello ocean.');
    expect(readAloudStates.at(-1)).toBe('playing');
    expect(suppressionStates.at(-1)).toBe(true);

    // Pause -> unsuppresses polite announcements and announces pause
    capturedReaderHandlers!.onToggleReadAloud?.();
    expect(synthesisMock.pause).toHaveBeenCalledTimes(1);
    expect(readAloudStates.at(-1)).toBe('paused');
    expect(suppressionStates.at(-1)).toBe(false);
    expect(statusCalls).toContain('Read aloud paused.');

    // Resume -> suppresses polite announcements again
    capturedReaderHandlers!.onToggleReadAloud?.();
    expect(synthesisMock.resume).toHaveBeenCalledTimes(1);
    expect(readAloudStates.at(-1)).toBe('playing');
    expect(suppressionStates.at(-1)).toBe(true);

    // Switching layout stops playback and restores polite announcements
    capturedReaderHandlers!.onLayoutChange('paginated');
    expect(synthesisMock.cancel).toHaveBeenCalled();
    expect(readAloudStates.at(-1)).toBe('idle');
    expect(suppressionStates.at(-1)).toBe(false);
    expect(statusCalls).toContain('Switched to paginated mode.');
  });

  it('keeps read aloud paused when toggled during async chapter loading and resumes into chapter two', async () => {
    setupControllerDom();
    readAloudStates = [];
    suppressionStates = [];
    statusCalls = [];
    errorCalls = [];
    shownSessions = [];

    const spoken: Array<{ text: string; lang: string; onend: (() => void) | null; onerror: (() => void) | null }> = [];
    const synthesisMock = {
      speak: vi.fn((u: { text: string; lang: string; onend: (() => void) | null; onerror: (() => void) | null }) => {
        spoken.push(u);
      }),
      cancel: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    };
    class FakeUtterance {
      text: string;
      lang = '';
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      speechSynthesis: synthesisMock,
      SpeechSynthesisUtterance: FakeUtterance,
    });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);

    const session = createFakeSession('The Spoken Sea');
    (session as { sections: BookSession['sections'] }).sections = [
      { index: 0, id: 'ch1', href: 'ch1.xhtml', title: 'Chapter 1', linear: true },
      { index: 1, id: 'ch2', href: 'ch2.xhtml', title: 'Chapter 2', linear: true },
    ];
    let currentPos: BookPosition = { sectionIndex: 0, characterOffset: 0 };
    session.currentPosition = vi.fn(() => currentPos);
    const goToSectionMock = vi.fn(async (index: number) => {
      currentPos = { sectionIndex: index, characterOffset: 0 };
      return currentPos;
    });
    session.goToSection = goToSectionMock;

    const firstChapterTwoLoad = createDeferred<
      Array<{ sectionIndex: number; startOffset: number; endOffset: number; text: string; language: string }>
    >();
    let chapterTwoLoadCount = 0;
    session.readSectionSentences = vi.fn(async (from?: BookPosition) => {
      const targetIndex = from?.sectionIndex ?? currentPos.sectionIndex;
      if (targetIndex === 0) {
        return [{ sectionIndex: 0, startOffset: 0, endOffset: 12, text: 'Chapter one.', language: 'en' }];
      }
      chapterTwoLoadCount += 1;
      if (chapterTwoLoadCount === 1) {
        return firstChapterTwoLoad.promise;
      }
      return [{ sectionIndex: 1, startOffset: 0, endOffset: 12, text: 'Chapter two.', language: 'en' }];
    });

    const renderer: BookRenderer = {
      engineName: 'mock',
      open: vi.fn(async () => session),
    };
    createBookRendererMock.mockReturnValue(renderer);

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'sea-async-pause',
          title: 'The Spoken Sea',
          authors: ['Mira Solis'],
          fileName: 'sea.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(8),
      })),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(),
      getReadingPosition: vi.fn(async () => null),
      saveReadingPosition: vi.fn(async () => {}),
      deleteReadingPosition: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      saveBookmark: vi.fn(),
      deleteBookmark: vi.fn(async () => {}),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    capturedLibraryHandlers!.onReadBook('sea-async-pause');
    await vi.waitFor(() => {
      expect(shownSessions).toHaveLength(1);
    });

    // Start chapter one
    capturedReaderHandlers!.onToggleReadAloud?.();
    await vi.waitFor(() => {
      expect(spoken).toHaveLength(1);
    });
    expect(spoken[0]?.text).toBe('Chapter one.');

    // End chapter one -> begins loading chapter two asynchronously
    spoken[0]?.onend?.();
    await vi.waitFor(() => {
      expect(chapterTwoLoadCount).toBe(1);
    });

    // Pause while chapter two is still loading
    capturedReaderHandlers!.onToggleReadAloud?.();
    expect(readAloudStates.at(-1)).toBe('paused');
    expect(statusCalls).toContain('Read aloud paused.');

    // Resolve chapter two load while paused -> must NOT navigate or start speaking
    firstChapterTwoLoad.resolve([
      { sectionIndex: 1, startOffset: 0, endOffset: 12, text: 'Chapter two.', language: 'en' },
    ]);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(goToSectionMock).not.toHaveBeenCalled();
    expect(spoken).toHaveLength(1);
    expect(readAloudStates.at(-1)).toBe('paused');
    expect(statusCalls).not.toContain('Finished reading book.');

    // Resume -> navigates to chapter two and speaks it
    capturedReaderHandlers!.onToggleReadAloud?.();
    await vi.waitFor(() => {
      expect(spoken).toHaveLength(2);
    });
    expect(goToSectionMock).toHaveBeenCalledWith(1);
    expect(spoken[1]?.text).toBe('Chapter two.');
    expect(readAloudStates.at(-1)).toBe('playing');
    expect(synthesisMock.resume).not.toHaveBeenCalled();
  });

  it('reuses in-flight chapter load when Next sentence is pressed during async chapter transition', async () => {
    setupControllerDom();
    readAloudStates = [];
    suppressionStates = [];
    statusCalls = [];
    errorCalls = [];
    shownSessions = [];

    const spoken: Array<{ text: string; lang: string; onend: (() => void) | null; onerror: (() => void) | null }> = [];
    const synthesisMock = {
      speak: vi.fn((u: { text: string; lang: string; onend: (() => void) | null; onerror: (() => void) | null }) => {
        spoken.push(u);
      }),
      cancel: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    };
    class FakeUtterance {
      text: string;
      lang = '';
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      speechSynthesis: synthesisMock,
      SpeechSynthesisUtterance: FakeUtterance,
    });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);

    const session = createFakeSession('The Spoken Sea');
    (session as { sections: BookSession['sections'] }).sections = [
      { index: 0, id: 'ch1', href: 'ch1.xhtml', title: 'Chapter 1', linear: true },
      { index: 1, id: 'ch2', href: 'ch2.xhtml', title: 'Chapter 2', linear: true },
    ];
    let currentPos: BookPosition = { sectionIndex: 0, characterOffset: 0 };
    session.currentPosition = vi.fn(() => currentPos);
    const goToSectionMock = vi.fn(async (index: number) => {
      currentPos = { sectionIndex: index, characterOffset: 0 };
      return currentPos;
    });
    session.goToSection = goToSectionMock;

    const chapterTwoLoad = createDeferred<
      Array<{ sectionIndex: number; startOffset: number; endOffset: number; text: string; language: string }>
    >();
    let chapterTwoLoadCount = 0;
    session.readSectionSentences = vi.fn(async (from?: BookPosition) => {
      const targetIndex = from?.sectionIndex ?? currentPos.sectionIndex;
      if (targetIndex === 0) {
        return [{ sectionIndex: 0, startOffset: 0, endOffset: 12, text: 'Chapter one.', language: 'en' }];
      }
      chapterTwoLoadCount += 1;
      return chapterTwoLoad.promise;
    });

    const renderer: BookRenderer = {
      engineName: 'mock',
      open: vi.fn(async () => session),
    };
    createBookRendererMock.mockReturnValue(renderer);

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'sea-next-inflight',
          title: 'The Spoken Sea',
          authors: ['Mira Solis'],
          fileName: 'sea.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(8),
      })),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(),
      getReadingPosition: vi.fn(async () => null),
      saveReadingPosition: vi.fn(async () => {}),
      deleteReadingPosition: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      saveBookmark: vi.fn(),
      deleteBookmark: vi.fn(async () => {}),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    capturedLibraryHandlers!.onReadBook('sea-next-inflight');
    await vi.waitFor(() => {
      expect(shownSessions).toHaveLength(1);
    });

    // Start chapter one and finish it -> begins async chapter two load
    capturedReaderHandlers!.onToggleReadAloud?.();
    await vi.waitFor(() => {
      expect(spoken).toHaveLength(1);
    });
    spoken[0]?.onend?.();
    await vi.waitFor(() => {
      expect(chapterTwoLoadCount).toBe(1);
    });

    // Press Next sentence while chapter two is still loading -> must reuse the in-flight load
    capturedReaderHandlers!.onReadAloudNextSentence?.();
    await Promise.resolve();
    expect(chapterTwoLoadCount).toBe(1);
    expect(statusCalls).not.toContain('Finished reading book.');

    // Resolve chapter two load -> navigates and speaks chapter two cleanly
    chapterTwoLoad.resolve([
      { sectionIndex: 1, startOffset: 0, endOffset: 12, text: 'Chapter two.', language: 'en' },
    ]);
    await vi.waitFor(() => {
      expect(spoken).toHaveLength(2);
    });
    expect(goToSectionMock).toHaveBeenCalledTimes(1);
    expect(goToSectionMock).toHaveBeenCalledWith(1);
    expect(spoken[1]?.text).toBe('Chapter two.');
    expect(readAloudStates.at(-1)).toBe('playing');
    expect(statusCalls).not.toContain('Finished reading book.');
  });

  it('handles rapid double Next sentence presses at chapter end without falsely announcing book completion', async () => {
    setupControllerDom();
    readAloudStates = [];
    suppressionStates = [];
    statusCalls = [];
    errorCalls = [];
    shownSessions = [];

    const spoken: Array<{ text: string; lang: string; onend: (() => void) | null; onerror: (() => void) | null }> = [];
    const synthesisMock = {
      speak: vi.fn((u: { text: string; lang: string; onend: (() => void) | null; onerror: (() => void) | null }) => {
        spoken.push(u);
      }),
      cancel: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    };
    class FakeUtterance {
      text: string;
      lang = '';
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      speechSynthesis: synthesisMock,
      SpeechSynthesisUtterance: FakeUtterance,
    });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);

    const session = createFakeSession('The Spoken Sea');
    (session as { sections: BookSession['sections'] }).sections = [
      { index: 0, id: 'ch1', href: 'ch1.xhtml', title: 'Chapter 1', linear: true },
      { index: 1, id: 'ch2', href: 'ch2.xhtml', title: 'Chapter 2', linear: true },
    ];
    let currentPos: BookPosition = { sectionIndex: 0, characterOffset: 0 };
    session.currentPosition = vi.fn(() => currentPos);
    const goToSectionMock = vi.fn(async (index: number) => {
      currentPos = { sectionIndex: index, characterOffset: 0 };
      return currentPos;
    });
    session.goToSection = goToSectionMock;

    const firstLoad = createDeferred<
      Array<{ sectionIndex: number; startOffset: number; endOffset: number; text: string; language: string }>
    >();
    const secondLoad = createDeferred<
      Array<{ sectionIndex: number; startOffset: number; endOffset: number; text: string; language: string }>
    >();
    let chapterTwoLoadCount = 0;
    session.readSectionSentences = vi.fn(async (from?: BookPosition) => {
      const targetIndex = from?.sectionIndex ?? currentPos.sectionIndex;
      if (targetIndex === 0) {
        return [{ sectionIndex: 0, startOffset: 0, endOffset: 12, text: 'Chapter one.', language: 'en' }];
      }
      chapterTwoLoadCount += 1;
      return chapterTwoLoadCount === 1 ? firstLoad.promise : secondLoad.promise;
    });

    const renderer: BookRenderer = {
      engineName: 'mock',
      open: vi.fn(async () => session),
    };
    createBookRendererMock.mockReturnValue(renderer);

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'sea-double-next',
          title: 'The Spoken Sea',
          authors: ['Mira Solis'],
          fileName: 'sea.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(8),
      })),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(),
      getReadingPosition: vi.fn(async () => null),
      saveReadingPosition: vi.fn(async () => {}),
      deleteReadingPosition: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      saveBookmark: vi.fn(),
      deleteBookmark: vi.fn(async () => {}),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    capturedLibraryHandlers!.onReadBook('sea-double-next');
    await vi.waitFor(() => {
      expect(shownSessions).toHaveLength(1);
    });

    // Start chapter one (single sentence)
    capturedReaderHandlers!.onToggleReadAloud?.();
    await vi.waitFor(() => {
      expect(spoken).toHaveLength(1);
    });

    // Press Next sentence twice rapidly -> second request supersedes first
    capturedReaderHandlers!.onReadAloudNextSentence?.();
    capturedReaderHandlers!.onReadAloudNextSentence?.();
    await vi.waitFor(() => {
      expect(chapterTwoLoadCount).toBe(2);
    });

    // Resolving the superseded first request must NOT stop playback or announce book completion
    firstLoad.resolve([
      { sectionIndex: 1, startOffset: 0, endOffset: 12, text: 'Chapter two.', language: 'en' },
    ]);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(statusCalls).not.toContain('Finished reading book.');
    expect(readAloudStates.at(-1)).toBe('playing');

    // Resolving the active second request plays chapter two cleanly
    secondLoad.resolve([
      { sectionIndex: 1, startOffset: 0, endOffset: 12, text: 'Chapter two.', language: 'en' },
    ]);
    await vi.waitFor(() => {
      expect(spoken).toHaveLength(2);
    });
    expect(goToSectionMock).toHaveBeenCalledTimes(1);
    expect(goToSectionMock).toHaveBeenCalledWith(1);
    expect(spoken[1]?.text).toBe('Chapter two.');
    expect(readAloudStates.at(-1)).toBe('playing');
    expect(statusCalls).not.toContain('Finished reading book.');
  });

  it('resumes into chapter two without skipping when Next sentence is pressed after pausing during section navigation', async () => {
    setupControllerDom();
    readAloudStates = [];
    suppressionStates = [];
    statusCalls = [];
    errorCalls = [];
    shownSessions = [];

    const spoken: Array<{ text: string; lang: string; onend: (() => void) | null; onerror: (() => void) | null }> = [];
    const synthesisMock = {
      speak: vi.fn((u: { text: string; lang: string; onend: (() => void) | null; onerror: (() => void) | null }) => {
        spoken.push(u);
      }),
      cancel: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    };
    class FakeUtterance {
      text: string;
      lang = '';
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      speechSynthesis: synthesisMock,
      SpeechSynthesisUtterance: FakeUtterance,
    });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);

    const session = createFakeSession('The Spoken Sea');
    (session as { sections: BookSession['sections'] }).sections = [
      { index: 0, id: 'ch1', href: 'ch1.xhtml', title: 'Chapter 1', linear: true },
      { index: 1, id: 'ch2', href: 'ch2.xhtml', title: 'Chapter 2', linear: true },
      { index: 2, id: 'ch3', href: 'ch3.xhtml', title: 'Chapter 3', linear: true },
    ];
    let currentPos: BookPosition = { sectionIndex: 0, characterOffset: 0 };
    session.currentPosition = vi.fn(() => currentPos);

    const firstNavigation = createDeferred<BookPosition>();
    let navCallCount = 0;
    const goToSectionMock = vi.fn(async (index: number) => {
      navCallCount += 1;
      if (navCallCount === 1) {
        const nextPos = await firstNavigation.promise;
        currentPos = nextPos;
        return nextPos;
      }
      currentPos = { sectionIndex: index, characterOffset: 0 };
      return currentPos;
    });
    session.goToSection = goToSectionMock;

    session.readSectionSentences = vi.fn(async (from?: BookPosition) => {
      const targetIndex = from?.sectionIndex ?? currentPos.sectionIndex;
      if (targetIndex === 0) {
        return [{ sectionIndex: 0, startOffset: 0, endOffset: 12, text: 'Chapter one.', language: 'en' }];
      }
      if (targetIndex === 1) {
        return [{ sectionIndex: 1, startOffset: 0, endOffset: 12, text: 'Chapter two.', language: 'en' }];
      }
      return [{ sectionIndex: 2, startOffset: 0, endOffset: 14, text: 'Chapter three.', language: 'en' }];
    });

    const renderer: BookRenderer = {
      engineName: 'mock',
      open: vi.fn(async () => session),
    };
    createBookRendererMock.mockReturnValue(renderer);

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'sea-pause-nav-next',
          title: 'The Spoken Sea',
          authors: ['Mira Solis'],
          fileName: 'sea.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(8),
      })),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(),
      getReadingPosition: vi.fn(async () => null),
      saveReadingPosition: vi.fn(async () => {}),
      deleteReadingPosition: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      saveBookmark: vi.fn(),
      deleteBookmark: vi.fn(async () => {}),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    capturedLibraryHandlers!.onReadBook('sea-pause-nav-next');
    await vi.waitFor(() => {
      expect(shownSessions).toHaveLength(1);
    });

    // Start chapter one and finish it -> loads chapter two sentences and starts goToSection(1)
    capturedReaderHandlers!.onToggleReadAloud?.();
    await vi.waitFor(() => {
      expect(spoken).toHaveLength(1);
    });
    spoken[0]?.onend?.();
    await vi.waitFor(() => {
      expect(navCallCount).toBe(1);
    });

    // Pause while navigateReadAloudToSection is in flight
    capturedReaderHandlers!.onToggleReadAloud?.();
    expect(readAloudStates.at(-1)).toBe('paused');

    // Finish goToSection(1) -> session.currentPosition() is now section 1 while readAloud defers section 0
    firstNavigation.resolve({ sectionIndex: 1, characterOffset: 0 });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(session.currentPosition().sectionIndex).toBe(1);
    expect(readAloudStates.at(-1)).toBe('paused');
    expect(spoken).toHaveLength(1);
    expect(statusCalls).not.toContain('Finished reading book.');

    // Press Next sentence -> must resume into chapter two (section 1), NOT skip to chapter three (section 2)
    capturedReaderHandlers!.onReadAloudNextSentence?.();
    await vi.waitFor(() => {
      expect(spoken).toHaveLength(2);
    });
    expect(spoken[1]?.text).toBe('Chapter two.');
    expect(session.currentPosition().sectionIndex).toBe(1);
    expect(readAloudStates.at(-1)).toBe('playing');
    expect(statusCalls).not.toContain('Finished reading book.');
  });

  it('starts read-aloud from session.currentPosition() after stop and same-chapter navigation', async () => {
    setupControllerDom();

    const spoken: Array<{ text: string }> = [];
    const synthesisMock = {
      speaking: false,
      paused: false,
      pending: false,
      speak: vi.fn((utterance: { text: string; onstart?: () => void }) => {
        synthesisMock.speaking = true;
        spoken.push(utterance);
        utterance.onstart?.();
      }),
      cancel: vi.fn(() => {
        synthesisMock.speaking = false;
        synthesisMock.paused = false;
      }),
      pause: vi.fn(),
      resume: vi.fn(),
      getVoices: vi.fn(() => []),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    class FakeUtterance {
      text: string;
      rate = 1;
      lang = '';
      voice: unknown = null;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: ((ev: { error: string }) => void) | null = null;
      onboundary: ((ev: { name?: string; charIndex: number; charLength?: number }) => void) | null =
        null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      speechSynthesis: synthesisMock,
      SpeechSynthesisUtterance: FakeUtterance,
    });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);

    const session = createFakeSession('The Spoken Sea');
    let currentPos: BookPosition = { sectionIndex: 0, characterOffset: 0 };
    session.currentPosition = vi.fn(() => currentPos);
    const fullSectionSentences = [
      { sectionIndex: 0, startOffset: 0, endOffset: 12, text: 'Hello ocean.', language: 'en' },
      { sectionIndex: 0, startOffset: 13, endOffset: 24, text: 'Calm tides.', language: 'en' },
      {
        sectionIndex: 0,
        startOffset: 120,
        endOffset: 137,
        text: 'Second page line.',
        language: 'en',
      },
    ];
    const readSectionSentencesMock = vi.fn(async () => fullSectionSentences);
    session.readSectionSentences = readSectionSentencesMock;

    const renderer: BookRenderer = {
      engineName: 'mock',
      open: vi.fn(async () => session),
    };
    createBookRendererMock.mockReturnValue(renderer);

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'sea-2',
          title: 'The Spoken Sea',
          authors: ['Mira Solis'],
          fileName: 'sea.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(8),
      })),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(),
      getReadingPosition: vi.fn(async () => null),
      saveReadingPosition: vi.fn(async () => {}),
      deleteReadingPosition: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      saveBookmark: vi.fn(),
      deleteBookmark: vi.fn(async () => {}),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    capturedLibraryHandlers!.onReadBook('sea-2');
    await vi.waitFor(() => {
      expect(shownSessions).toHaveLength(1);
    });

    // Start read-aloud at the beginning of section 0
    capturedReaderHandlers!.onToggleReadAloud?.();
    await vi.waitFor(() => {
      expect(spoken).toHaveLength(1);
    });
    expect(spoken[0]?.text).toBe('Hello ocean.');
    expect(readSectionSentencesMock).toHaveBeenNthCalledWith(
      1,
      { sectionIndex: 0, characterOffset: 0 },
      { announceImages: true },
    );

    // Stop read-aloud and move to a later position within the same chapter
    capturedReaderHandlers!.onStopReadAloud?.();
    currentPos = { sectionIndex: 0, characterOffset: 120 };

    // Restart read-aloud -> loads full section from offset 0 and starts at the sentence matching characterOffset 120
    capturedReaderHandlers!.onToggleReadAloud?.();
    await vi.waitFor(() => {
      expect(spoken).toHaveLength(2);
    });
    expect(readSectionSentencesMock).toHaveBeenNthCalledWith(
      2,
      { sectionIndex: 0, characterOffset: 0 },
      { announceImages: true },
    );
    expect(spoken[1]?.text).toBe('Second page line.');
  });

  it('steps back within chapter 2 and chapter 1 via Previous sentence and Media Session previoustrack when starting mid-chapter, and steps to chapter 1 from sentence 0 of chapter 2', async () => {
    setupControllerDom();
    const spoken: Array<{ text: string }> = [];
    const synthesisMock = {
      speaking: false,
      paused: false,
      pending: false,
      speak: vi.fn((utterance: { text: string; onstart?: () => void }) => {
        synthesisMock.speaking = true;
        spoken.push(utterance);
        utterance.onstart?.();
      }),
      cancel: vi.fn(() => {
        synthesisMock.speaking = false;
        synthesisMock.paused = false;
      }),
      pause: vi.fn(),
      resume: vi.fn(),
      getVoices: vi.fn(() => []),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    class FakeUtterance {
      text: string;
      rate = 1;
      lang = '';
      voice: unknown = null;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: ((ev: { error: string }) => void) | null = null;
      onboundary: ((ev: { name?: string; charIndex: number; charLength?: number }) => void) | null =
        null;
      constructor(text: string) {
        this.text = text;
      }
    }
    const mediaSessionHandlers = new Map<string, (() => void) | null>();
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      speechSynthesis: synthesisMock,
      SpeechSynthesisUtterance: FakeUtterance,
    });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    vi.stubGlobal('navigator', {
      mediaSession: {
        metadata: null,
        playbackState: 'none',
        setActionHandler: vi.fn((action: string, handler: (() => void) | null) => {
          mediaSessionHandlers.set(action, handler);
        }),
      },
    });

    const session = createFakeSession('The Spoken Sea');
    (session as { sections: BookSession['sections'] }).sections = [
      { index: 0, id: 'ch1', href: 'ch1.xhtml', title: 'Chapter 1', linear: true },
      { index: 1, id: 'ch2', href: 'ch2.xhtml', title: 'Chapter 2', linear: true },
    ];
    let currentPos: BookPosition = { sectionIndex: 1, characterOffset: 50 };
    session.currentPosition = vi.fn(() => currentPos);
    const goToSectionMock = vi.fn(async (sectionIndex: number) => {
      currentPos = { sectionIndex, characterOffset: 0 };
      return currentPos;
    });
    session.goToSection = goToSectionMock;

    const chapter1Sentences = [
      { sectionIndex: 0, startOffset: 0, endOffset: 20, text: 'Ch1 first sentence.', language: 'en' },
      { sectionIndex: 0, startOffset: 21, endOffset: 42, text: 'Ch1 second sentence.', language: 'en' },
      { sectionIndex: 0, startOffset: 43, endOffset: 63, text: 'Ch1 third sentence.', language: 'en' },
    ];
    const chapter2Sentences = [
      { sectionIndex: 1, startOffset: 0, endOffset: 20, text: 'Ch2 first sentence.', language: 'en' },
      { sectionIndex: 1, startOffset: 21, endOffset: 42, text: 'Ch2 second sentence.', language: 'en' },
      { sectionIndex: 1, startOffset: 43, endOffset: 63, text: 'Ch2 third sentence.', language: 'en' },
    ];
    const readSectionSentencesMock = vi.fn(async (from?: BookPosition) => {
      const targetIndex = from?.sectionIndex ?? currentPos.sectionIndex;
      return targetIndex === 0 ? chapter1Sentences : chapter2Sentences;
    });
    session.readSectionSentences = readSectionSentencesMock;

    const renderer: BookRenderer = {
      engineName: 'mock',
      open: vi.fn(async () => session),
    };
    createBookRendererMock.mockReturnValue(renderer);

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'sea-mid-prev',
          title: 'The Spoken Sea',
          authors: ['Mira Solis'],
          fileName: 'sea.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(8),
      })),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(),
      getReadingPosition: vi.fn(async () => null),
      saveReadingPosition: vi.fn(async () => {}),
      deleteReadingPosition: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      saveBookmark: vi.fn(),
      deleteBookmark: vi.fn(async () => {}),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    capturedLibraryHandlers!.onReadBook('sea-mid-prev');
    await vi.waitFor(() => {
      expect(shownSessions).toHaveLength(1);
    });

    // 1. Start read-aloud mid-chapter in Chapter 2 (offset 50 -> Ch2 third sentence)
    capturedReaderHandlers!.onToggleReadAloud?.();
    await vi.waitFor(() => {
      expect(spoken.map((u) => u.text)).toEqual(['Ch2 third sentence.']);
    });
    expect(readSectionSentencesMock).toHaveBeenLastCalledWith(
      { sectionIndex: 1, characterOffset: 0 },
      { announceImages: true },
    );

    // Previous sentence button steps to Ch2 second sentence without leaving Chapter 2
    capturedReaderHandlers!.onReadAloudPreviousSentence?.();
    await vi.waitFor(() => {
      expect(spoken.map((u) => u.text)).toEqual(['Ch2 third sentence.', 'Ch2 second sentence.']);
    });
    expect(goToSectionMock).not.toHaveBeenCalled();

    // Media Session previoustrack steps to Ch2 first sentence without leaving Chapter 2
    mediaSessionHandlers.get('previoustrack')?.();
    await vi.waitFor(() => {
      expect(spoken.map((u) => u.text)).toEqual([
        'Ch2 third sentence.',
        'Ch2 second sentence.',
        'Ch2 first sentence.',
      ]);
    });
    expect(goToSectionMock).not.toHaveBeenCalled();

    // Previous sentence from index 0 of Chapter 2 steps back to the last sentence of Chapter 1
    capturedReaderHandlers!.onReadAloudPreviousSentence?.();
    await vi.waitFor(() => {
      expect(spoken.map((u) => u.text)).toEqual([
        'Ch2 third sentence.',
        'Ch2 second sentence.',
        'Ch2 first sentence.',
        'Ch1 third sentence.',
      ]);
    });
    expect(goToSectionMock).toHaveBeenCalledWith(0);

    // 2. Stop and start read-aloud mid-chapter in Chapter 1 (offset 50 -> Ch1 third sentence)
    capturedReaderHandlers!.onStopReadAloud?.();
    currentPos = { sectionIndex: 0, characterOffset: 50 };
    capturedReaderHandlers!.onToggleReadAloud?.();
    await vi.waitFor(() => {
      expect(spoken.at(-1)?.text).toBe('Ch1 third sentence.');
    });

    // Previous sentence button steps to Ch1 second sentence
    capturedReaderHandlers!.onReadAloudPreviousSentence?.();
    await vi.waitFor(() => {
      expect(spoken.at(-1)?.text).toBe('Ch1 second sentence.');
    });

    // Media Session previoustrack steps to Ch1 first sentence
    mediaSessionHandlers.get('previoustrack')?.();
    await vi.waitFor(() => {
      expect(spoken.at(-1)?.text).toBe('Ch1 first sentence.');
    });
  });

  it('matches image sentences at the starting offset and handles whitespace-only items, negative offsets, past-end offsets, and empty sections', async () => {
    setupControllerDom();
    const spoken: Array<{ text: string }> = [];
    const synthesisMock = {
      speaking: false,
      paused: false,
      pending: false,
      speak: vi.fn((utterance: { text: string; onstart?: () => void }) => {
        synthesisMock.speaking = true;
        spoken.push(utterance);
        utterance.onstart?.();
      }),
      cancel: vi.fn(() => {
        synthesisMock.speaking = false;
        synthesisMock.paused = false;
      }),
      pause: vi.fn(),
      resume: vi.fn(),
      getVoices: vi.fn(() => []),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    class FakeUtterance {
      text: string;
      rate = 1;
      lang = '';
      voice: unknown = null;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: ((ev: { error: string }) => void) | null = null;
      onboundary: ((ev: { name?: string; charIndex: number; charLength?: number }) => void) | null =
        null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      speechSynthesis: synthesisMock,
      SpeechSynthesisUtterance: FakeUtterance,
    });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);

    const session = createFakeSession('The Illustrated Sea');
    let currentPos: BookPosition = { sectionIndex: 0, characterOffset: 25 };
    session.currentPosition = vi.fn(() => currentPos);
    let activeSentences: Array<{
      sectionIndex: number;
      startOffset: number;
      endOffset: number;
      text: string;
      language?: string;
      kind?: 'text' | 'image';
    }> = [
      { sectionIndex: 0, startOffset: 0, endOffset: 3, text: '   ', language: 'en' },
      { sectionIndex: 0, startOffset: 4, endOffset: 24, text: 'Before the chart.', language: 'en' },
      {
        sectionIndex: 0,
        startOffset: 25,
        endOffset: 25,
        text: 'Image: Harbor lighthouse map.',
        language: 'en',
        kind: 'image',
      },
      { sectionIndex: 0, startOffset: 26, endOffset: 48, text: 'After the chart.', language: 'en' },
    ];
    session.readSectionSentences = vi.fn(async () => activeSentences);

    const renderer: BookRenderer = {
      engineName: 'mock',
      open: vi.fn(async () => session),
    };
    createBookRendererMock.mockReturnValue(renderer);

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'sea-image-edge',
          title: 'The Illustrated Sea',
          authors: ['Mira Solis'],
          fileName: 'sea-img.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(8),
      })),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(),
      getReadingPosition: vi.fn(async () => null),
      saveReadingPosition: vi.fn(async () => {}),
      deleteReadingPosition: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      saveBookmark: vi.fn(),
      deleteBookmark: vi.fn(async () => {}),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    capturedLibraryHandlers!.onReadBook('sea-image-edge');
    await vi.waitFor(() => {
      expect(shownSessions).toHaveLength(1);
    });

    // Starting at offset 25 matches the zero-width image item (startOffset >= 25) despite leading whitespace entry
    capturedReaderHandlers!.onToggleReadAloud?.();
    await vi.waitFor(() => {
      expect(spoken.at(-1)?.text).toBe('Image: Harbor lighthouse map.');
    });

    // Stepping back from the image reaches 'Before the chart.'
    capturedReaderHandlers!.onReadAloudPreviousSentence?.();
    await vi.waitFor(() => {
      expect(spoken.at(-1)?.text).toBe('Before the chart.');
    });

    // Negative offset clamps to 0 -> starts at first speakable sentence
    capturedReaderHandlers!.onStopReadAloud?.();
    currentPos = { sectionIndex: 0, characterOffset: -10 };
    capturedReaderHandlers!.onToggleReadAloud?.();
    await vi.waitFor(() => {
      expect(spoken).toHaveLength(3);
    });
    expect(spoken[2]?.text).toBe('Before the chart.');

    // Offset past the final sentence falls back to the last speakable sentence
    capturedReaderHandlers!.onStopReadAloud?.();
    currentPos = { sectionIndex: 0, characterOffset: 999 };
    capturedReaderHandlers!.onToggleReadAloud?.();
    await vi.waitFor(() => {
      expect(spoken).toHaveLength(4);
    });
    expect(spoken[3]?.text).toBe('After the chart.');

    // Whitespace-only / empty section still triggers the empty-section error
    capturedReaderHandlers!.onStopReadAloud?.();
    activeSentences = [{ sectionIndex: 0, startOffset: 0, endOffset: 2, text: '  ', language: 'en' }];
    currentPos = { sectionIndex: 0, characterOffset: 0 };
    capturedReaderHandlers!.onToggleReadAloud?.();
    await vi.waitFor(() => {
      expect(errorCalls).toContain('There is no readable text in this section.');
    });
  });

  it('omits layout from renderer.open when no explicit layout preference is stored, and passes it after user switches layout', async () => {
    setupControllerDom();
    const storageData = new Map<string, string>();
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      localStorage: {
        getItem: (key: string) => storageData.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storageData.set(key, value);
        },
      },
      matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    });

    const openSpy = vi.fn(async () => createFakeSession('Flow Test Book'));
    const renderer: BookRenderer = {
      engineName: 'mock',
      open: openSpy,
    };
    createBookRendererMock.mockReturnValue(renderer);

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'flow-1',
          title: 'Flow Test Book',
          authors: ['Author'],
          fileName: 'flow.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(8),
      })),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(),
      getReadingPosition: vi.fn(async () => null),
      saveReadingPosition: vi.fn(async () => {}),
      deleteReadingPosition: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      saveBookmark: vi.fn(),
      deleteBookmark: vi.fn(),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    capturedLibraryHandlers!.onReadBook('flow-1');
    await vi.waitFor(() => {
      expect(openSpy).toHaveBeenCalledTimes(1);
    });
    const firstCallOptions = (openSpy.mock.calls[0] as unknown[] | undefined)?.[1] as { layout?: string } | undefined;
    expect(firstCallOptions?.layout).toBeUndefined();

    // Explicit layout switch persists the preference and passes it on subsequent opens
    capturedReaderHandlers!.onLayoutChange('paginated');
    capturedLibraryHandlers!.onReadBook('flow-1');
    await vi.waitFor(() => {
      expect(openSpy).toHaveBeenCalledTimes(2);
    });
    const secondCallOptions = (openSpy.mock.calls[1] as unknown[] | undefined)?.[1] as { layout?: string } | undefined;
    expect(secondCallOptions?.layout).toBe('paginated');
  });

  it("refreshes Who's who on heading selection, next/previous heading, page-list selection, and go-to-page jump", async () => {
    setupControllerDom();
    whosWhoOpenState = true;
    whosWhoPanelMock.setCharacters.mockClear();
    tocPanelMock.setActivePageHref.mockClear();

    let currentPos = { sectionIndex: 0, characterOffset: 0 };
    const readPrefixTextSpy = vi.fn(async (upTo?: { sectionIndex: number; characterOffset: number }) => {
      const target = upTo ?? currentPos;
      const text =
        target.sectionIndex === 0
          ? 'Jim Hawkins met Billy Bones at the Benbow Inn. "Rum," said Billy Bones.'
          : 'Jim Hawkins met Billy Bones at the Benbow Inn. Long John Silver greeted Squire Trelawney.';
      return {
        text,
        sections: [
          {
            sectionIndex: 0,
            startOffset: 0,
            endOffset: text.length,
          },
        ],
      };
    });

    const baseSession = createFakeSession('Treasure Island Semantics');
    const session = {
      ...baseSession,
      sections: [
        { index: 0, id: 'ch1', href: 'chapter1.xhtml', title: 'Chapter 1', linear: true },
        { index: 1, id: 'ch2', href: 'chapter2.xhtml', title: 'Chapter 2', linear: true },
      ],
      pageList: [
        { label: '1', href: 'chapter1.xhtml#p1' },
        { label: '2', href: 'chapter2.xhtml#p2' },
      ],
      currentPosition: () => currentPos,
      readPrefixText: readPrefixTextSpy,
      goToHeading: vi.fn(async (heading: { id: string; sectionIndex: number; level: 1 | 2 | 3 | 4 | 5 | 6; text: string; indexInSection: number }) => {
        currentPos = { sectionIndex: heading.sectionIndex, characterOffset: heading.indexInSection * 100 };
        return heading;
      }),
      navigateHeading: vi.fn(async (direction: 'next' | 'previous') => {
        currentPos =
          direction === 'next'
            ? { sectionIndex: 1, characterOffset: 0 }
            : { sectionIndex: 0, characterOffset: 0 };
        return {
          id: direction === 'next' ? 'h-ch2' : 'h-ch1',
          sectionIndex: currentPos.sectionIndex,
          level: 1 as const,
          text: direction === 'next' ? 'Chapter 2' : 'Chapter 1',
          indexInSection: 0,
        };
      }),
      goToPageListItem: vi.fn(async (item: { label: string; href: string }) => {
        currentPos = item.label === '2' ? { sectionIndex: 1, characterOffset: 50 } : { sectionIndex: 0, characterOffset: 10 };
        return currentPos;
      }),
    } as unknown as BookSession;

    const renderer: BookRenderer = {
      engineName: 'mock',
      open: vi.fn(async () => session),
    };
    createBookRendererMock.mockReturnValue(renderer);

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'ti-sem-1',
          title: 'Treasure Island Semantics',
          authors: ['Robert Louis Stevenson'],
          fileName: 'ti-sem.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(8),
      })),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(),
      getReadingPosition: vi.fn(async () => null),
      saveReadingPosition: vi.fn(async () => {}),
      deleteReadingPosition: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      saveBookmark: vi.fn(),
      deleteBookmark: vi.fn(),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    try {
      initKathaApp({ store, positionStore });
      capturedLibraryHandlers!.onReadBook('ti-sem-1');
      await vi.waitFor(() => {
        expect(readPrefixTextSpy).toHaveBeenCalledWith({ sectionIndex: 0, characterOffset: 0 });
      });

      // 1. Select a heading -> refreshes Who's who to the heading's position
      readPrefixTextSpy.mockClear();
      capturedReaderHandlers!.onSelectHeading?.({
        id: 'h2',
        sectionIndex: 0,
        level: 2,
        text: 'Heading 2',
        indexInSection: 1,
      });
      await vi.waitFor(() => {
        expect(readPrefixTextSpy).toHaveBeenCalledWith({ sectionIndex: 0, characterOffset: 100 });
      });

      // 2. Next heading -> refreshes Who's who to Chapter 2; previous heading -> refreshes back to Chapter 1
      readPrefixTextSpy.mockClear();
      capturedReaderHandlers!.onNavigateHeading?.('next');
      await vi.waitFor(() => {
        expect(readPrefixTextSpy).toHaveBeenCalledWith({ sectionIndex: 1, characterOffset: 0 });
      });

      readPrefixTextSpy.mockClear();
      capturedReaderHandlers!.onNavigateHeading?.('previous');
      await vi.waitFor(() => {
        expect(readPrefixTextSpy).toHaveBeenCalledWith({ sectionIndex: 0, characterOffset: 0 });
      });

      // 3. Go to page-list page -> refreshes Who's who to Page 2
      readPrefixTextSpy.mockClear();
      capturedReaderHandlers!.onSelectPageListItem?.({ label: '2', href: 'chapter2.xhtml#p2' });
      await vi.waitFor(() => {
        expect(readPrefixTextSpy).toHaveBeenCalledWith({ sectionIndex: 1, characterOffset: 50 });
      });

      // 4. Go to page N -> clears any inline page-jump error and refreshes Who's who back to Page 1
      readPrefixTextSpy.mockClear();
      tocPanelMock.setPageJumpError.mockClear();
      capturedReaderHandlers!.onJumpToPageQuery?.('1');
      expect(tocPanelMock.setPageJumpError).toHaveBeenCalledWith(null);
      await vi.waitFor(() => {
        expect(readPrefixTextSpy).toHaveBeenCalledWith({ sectionIndex: 0, characterOffset: 10 });
      });
    } finally {
      whosWhoOpenState = false;
    }
  });

  it('refreshes saved illustrations before closing and restores focus on save, delete, and remove', async () => {
    setupControllerDom();
    const callOrder: string[] = [];
    toolbarMock.focusIllustrateSceneButton.mockReset();
    showIllustrationMock.mockReset();
    closeIllustrationMock.mockReset().mockImplementation((opts?: { restoreFocus?: boolean }) => {
      callOrder.push(`close:${String(opts?.restoreFocus)}`);
    });
    setSavedIllustrationsMock.mockReset().mockImplementation(() => {
      callOrder.push('setSavedIllustrations');
    });
    focusSavedIllustrationMock.mockReset().mockImplementation((id?: string) => {
      callOrder.push(`focusSaved:${id ?? ''}`);
      return true;
    });
    whosWhoPanelMock.illustrationsList.contains.mockReset().mockReturnValue(false);

    const savedIllustration = {
      id: 'ill-saved-1',
      bookId: 'ill-book-1',
      sectionIndex: 0,
      sectionTitle: 'Chapter 1',
      characterOffset: 10,
      altText: 'Original scene description',
      passage: 'A lantern glowed over the pier.',
      promptUsed: 'Book illustration: lantern',
      provider: 'openai' as const,
      model: 'gpt-image-1',
      source: 'ai' as const,
      mimeType: 'image/png' as const,
      imageData: new Uint8Array([1, 2, 3, 4]).buffer,
      createdAt: 1000,
    };

    const session = {
      bookId: 'ill-book-1',
      metadata: { title: 'Harbor Watch', authors: ['Mira Solis'], language: 'en' },
      toc: [{ label: 'Chapter 1', href: 'ch1.xhtml', subitems: [] }],
      sectionCount: () => 1,
      currentLayout: () => 'paginated' as const,
      currentPosition: () => ({ sectionIndex: 0, characterOffset: 10, atStart: true, atEnd: true }),
      readPrefixText: vi.fn(async () => 'A lantern glowed over the pier.'),
      destroy: vi.fn(),
    } as unknown as BookSession;

    createBookRendererMock.mockReturnValue({
      engineName: 'mock',
      open: vi.fn(async () => session),
    } as BookRenderer);

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'ill-book-1',
          title: 'Harbor Watch',
          authors: ['Mira Solis'],
          fileName: 'harbor.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(8),
      })),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(),
      getReadingPosition: vi.fn(async () => null),
      saveReadingPosition: vi.fn(async () => {}),
      deleteReadingPosition: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      saveBookmark: vi.fn(),
      deleteBookmark: vi.fn(),
      listIllustrations: vi.fn(async () => [savedIllustration]),
      saveIllustration: vi.fn(async () => savedIllustration),
      deleteIllustration: vi.fn(async () => {}),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    capturedLibraryHandlers!.onReadBook('ill-book-1');
    await vi.waitFor(() => {
      expect(shownSessions.length).toBeGreaterThan(0);
    });

    // 1. Editing an existing saved illustration refreshes BEFORE closing and focuses the saved item
    callOrder.length = 0;
    capturedReaderHandlers!.onSelectSavedIllustration?.(savedIllustration);
    capturedReaderHandlers!.onSaveIllustration?.('Updated alt text');
    await vi.waitFor(() => {
      expect(callOrder).toEqual(['setSavedIllustrations', 'close:false', 'focusSaved:ill-saved-1']);
    });
    expect(toolbarMock.focusIllustrateSceneButton).not.toHaveBeenCalled();

    // 2. When Who's Who is hidden (focusSavedIllustration returns false), falls back to toolbar focus
    callOrder.length = 0;
    focusSavedIllustrationMock.mockImplementationOnce((id?: string) => {
      callOrder.push(`focusSaved:${id ?? ''}`);
      return false;
    });
    capturedReaderHandlers!.onSelectSavedIllustration?.(savedIllustration);
    capturedReaderHandlers!.onSaveIllustration?.('Updated while panel hidden');
    await vi.waitFor(() => {
      expect(toolbarMock.focusIllustrateSceneButton).toHaveBeenCalledTimes(1);
    });
    expect(callOrder).toEqual(['setSavedIllustrations', 'close:false', 'focusSaved:ill-saved-1']);

    // 3. Deleting an active saved illustration refreshes BEFORE closing and focuses remaining/heading
    callOrder.length = 0;
    capturedReaderHandlers!.onSelectSavedIllustration?.(savedIllustration);
    capturedReaderHandlers!.onDeleteIllustration?.();
    await vi.waitFor(() => {
      expect(callOrder).toEqual(['setSavedIllustrations', 'close:false', 'focusSaved:']);
    });

    // 4. Deleting when Who's Who is hidden falls back to toolbar focus
    callOrder.length = 0;
    focusSavedIllustrationMock.mockImplementationOnce((id?: string) => {
      callOrder.push(`focusSaved:${id ?? ''}`);
      return false;
    });
    capturedReaderHandlers!.onSelectSavedIllustration?.(savedIllustration);
    capturedReaderHandlers!.onDeleteIllustration?.();
    await vi.waitFor(() => {
      expect(toolbarMock.focusIllustrateSceneButton).toHaveBeenCalledTimes(2);
    });
    expect(callOrder).toEqual(['setSavedIllustrations', 'close:false', 'focusSaved:']);

    // 5. Removing via inline Remove button restores focus when focus was inside the list
    callOrder.length = 0;
    whosWhoPanelMock.illustrationsList.contains.mockReturnValueOnce(true);
    const originalDocument = globalThis.document;
    const fakeRemoveBtn = {};
    Object.defineProperty(globalThis, 'document', {
      value: { ...originalDocument, activeElement: fakeRemoveBtn },
      configurable: true,
    });
    try {
      capturedReaderHandlers!.onRemoveSavedIllustration?.(savedIllustration);
      await vi.waitFor(() => {
        expect(callOrder).toEqual(['setSavedIllustrations', 'focusSaved:']);
      });
    } finally {
      Object.defineProperty(globalThis, 'document', {
        value: originalDocument,
        configurable: true,
      });
    }
  });

  it('delivers print-page validation and notes export feedback during active media-overlay Read aloud playback', async () => {
    setupControllerDom();
    statusCalls.length = 0;
    errorCalls.length = 0;
    suppressionStates.length = 0;

    let mediaOverlayListener: ((snapshot: { state: 'idle' | 'playing' | 'paused'; sectionIndex: number; activeHref: string | null }) => void) | null =
      null;
    const savedBookmark = {
      id: 'bm-play-1',
      bookId: 'mo-feedback-1',
      cfi: 'epubcfi(/6/2!/4/2)',
      sectionIndex: 0,
      characterOffset: 0,
      sectionTitle: 'Chapter 1',
      snippet: 'Opening sentence.',
      createdAt: 1700000000000,
    };

    const pageList = [{ label: '1', href: 'chapter1.xhtml#p1' }];
    const session = {
      metadata: { title: 'The Harbor Chronicles', authors: ['Mira Solis'], language: 'en' },
      sections: [{ index: 0, title: 'Chapter 1', href: 'chapter1.xhtml' }],
      toc: [{ label: 'Chapter 1', href: 'chapter1.xhtml', subitems: [] }],
      pageList,
      supportsLayoutSwitching: true,
      hasMediaOverlays: true,
      mediaOverlay: {
        setRate: vi.fn(),
        setVoiceURI: vi.fn(),
        subscribe: vi.fn((cb: (snapshot: { state: 'idle' | 'playing' | 'paused'; sectionIndex: number; activeHref: string | null }) => void) => {
          mediaOverlayListener = cb;
          return () => {
            mediaOverlayListener = null;
          };
        }),
        start: vi.fn(async () => true),
        pause: vi.fn(),
        resume: vi.fn(),
        stop: vi.fn(),
      },
      sectionCount: 1,
      currentLayout: () => 'scrolled' as const,
      currentPosition: () => ({
        sectionIndex: 0,
        sectionCount: 1,
        sectionTitle: 'Chapter 1',
        characterOffset: 0,
      }),
      goToSection: vi.fn(async () => null),
      goToHref: vi.fn(async () => null),
      nextSection: vi.fn(async () => null),
      prevSection: vi.fn(async () => null),
      nextPage: vi.fn(async () => null),
      prevPage: vi.fn(async () => null),
      setLayout: vi.fn(async () => {}),
      setTypography: vi.fn(),
      onPositionChange: vi.fn(() => () => {}),
      onContentKeydown: vi.fn(() => () => {}),
      readPrefixText: vi.fn(async () => ''),
      destroy: vi.fn(),
    } as unknown as BookSession;

    createBookRendererMock.mockReturnValue({
      engineName: 'mock',
      open: vi.fn(async () => session),
    } as BookRenderer);

    const store = {
      listBooks: vi.fn(async () => [
        {
          id: 'mo-feedback-1',
          title: 'The Harbor Chronicles',
          authors: ['Mira Solis'],
          fileName: 'harbor.epub',
          byteSize: 1024,
          addedAt: 1,
          lastOpenedAt: 1,
        },
      ]),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'mo-feedback-1',
          title: 'The Harbor Chronicles',
          authors: ['Mira Solis'],
          fileName: 'harbor.epub',
          byteSize: 1024,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(16),
      })),
      touchBook: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => [savedBookmark]),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => []),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    const originalCreateElement = document.createElement;
    URL.createObjectURL = vi.fn(() => 'blob:mock-export');
    URL.revokeObjectURL = vi.fn();
    (document as unknown as { createElement: (tag: string) => unknown }).createElement = vi.fn(() => ({
      href: '',
      download: '',
      rel: '',
      style: { display: '' },
      click: vi.fn(),
      remove: vi.fn(),
    }));

    try {
      initKathaApp({ store, positionStore });
      capturedLibraryHandlers!.onReadBook('mo-feedback-1');
      await vi.waitFor(() => {
        expect(mediaOverlayListener).not.toBeNull();
      });

      // Simulate active media-overlay playback suppressing polite announcements
      statusCalls.length = 0;
      mediaOverlayListener!({ state: 'playing', sectionIndex: 0, activeHref: 'chapter1.xhtml#s1' });
      expect(suppressionStates.at(-1)).toBe(true);

      // 1. Empty print page query announces validation error and sets inline page-jump error even while playing
      tocPanelMock.setPageJumpError.mockClear();
      tocPanelMock.focusPageJumpInput.mockClear();
      capturedReaderHandlers!.onJumpToPageQuery?.('   ');
      expect(statusCalls).toContain('Enter a print page number or label.');
      expect(tocPanelMock.setPageJumpError).toHaveBeenCalledWith('Enter a print page number or label.');
      expect(tocPanelMock.focusPageJumpInput).toHaveBeenCalledTimes(1);

      // 2. Unknown print page announces not-found error and sets inline page-jump error even while playing
      capturedReaderHandlers!.onJumpToPageQuery?.('999');
      expect(statusCalls).toContain('Print page "999" not found.');
      expect(tocPanelMock.setPageJumpError).toHaveBeenCalledWith('Print page "999" not found.');
      expect(tocPanelMock.focusPageJumpInput).toHaveBeenCalledTimes(2);

      // 3. Export notes announces confirmation even while playing
      capturedReaderHandlers!.onExportNotes?.();
      expect(statusCalls).toContain('Exported 1 bookmark to the-harbor-chronicles-notes.md.');

      // 4. Missing page list shortcut announces guidance even while playing
      pageList.length = 0;
      capturedReaderHandlers!.onOpenPageJumpShortcut?.();
      expect(statusCalls).toContain('This book does not have a print page list.');

      // 5. Next/Previous page turns pause Media Overlay instead of stopping to idle mid-turn
      let moState: 'idle' | 'playing' | 'paused' = 'playing';
      const mo = session.mediaOverlay!;
      session.currentLayout = () => 'paginated';
      session.nextPage = vi.fn(async () => ({ sectionIndex: 0, characterOffset: 120 }));
      session.previousPage = vi.fn(async () => ({ sectionIndex: 0, characterOffset: 40 }));
      mo.getSnapshot = vi.fn(() => ({
        state: moState,
        sectionIndex: 0,
        activeHref: 'chapter1.xhtml#s1',
        rate: 1,
      }));
      mo.pause = vi.fn(() => {
        moState = 'paused';
        return true;
      });
      mo.stop = vi.fn(() => {
        moState = 'idle';
      });
      mo.start = vi.fn(async () => {
        moState = 'playing';
        return true;
      });

      capturedReaderHandlers!.onNavigateNext?.();
      await vi.waitFor(() => {
        expect(mo.start).toHaveBeenCalledTimes(1);
      });
      expect(mo.pause).toHaveBeenCalledTimes(1);
      expect(mo.stop).not.toHaveBeenCalled();
      expect(mo.start).toHaveBeenLastCalledWith(0);

      capturedReaderHandlers!.onNavigatePrevious?.();
      await vi.waitFor(() => {
        expect(mo.start).toHaveBeenCalledTimes(2);
      });
      expect(mo.pause).toHaveBeenCalledTimes(2);
      expect(mo.stop).not.toHaveBeenCalled();
    } finally {
      URL.createObjectURL = originalCreateObjectURL;
      URL.revokeObjectURL = originalRevokeObjectURL;
      (document as unknown as { createElement: typeof originalCreateElement }).createElement = originalCreateElement;
    }
  });

  it('filters AI provider responses before caching and clamps/synchronizes AI corrections on quota errors', async () => {
    setupControllerDom();
    whosWhoOpenState = true;

    const chapterText = 'Nadia Kestrel stood by the lantern. "Hold the rope," Nadia Kestrel called to Tomas Orlov.';
    const session = {
      metadata: {
        title: 'Lantern Coast',
        authors: ['Mira Solis'],
      },
      sections: [{ index: 0, title: 'Chapter 1', href: 'chapter1.xhtml' }],
      toc: [],
      sectionCount: 1,
      supportsLayoutSwitching: true,
      currentLayout: () => 'paginated' as const,
      typography: DEFAULT_READING_TYPOGRAPHY,
      currentPosition: () => ({
        sectionIndex: 0,
        sectionCount: 1,
        sectionTitle: 'Chapter 1',
        characterOffset: chapterText.length,
      }),
      goToSection: vi.fn(async () => ({
        sectionIndex: 0,
        sectionCount: 1,
        sectionTitle: 'Chapter 1',
        characterOffset: chapterText.length,
      })),
      goToHref: vi.fn(async () => null),
      nextSection: vi.fn(async () => null),
      prevSection: vi.fn(async () => null),
      nextPage: vi.fn(async () => null),
      prevPage: vi.fn(async () => null),
      setLayout: vi.fn(async () => {}),
      setTypography: vi.fn(),
      clearSearchHighlights: vi.fn(),
      onPositionChange: vi.fn(() => () => {}),
      onContentKeydown: vi.fn(() => () => {}),
      readPrefixText: vi.fn(async () => ({
        text: chapterText,
        sections: [chapterText],
      })),
      destroy: vi.fn(),
    } as unknown as BookSession;

    createBookRendererMock.mockReturnValue({
      engineName: 'mock',
      open: vi.fn(async () => session),
    } as BookRenderer);

    const savedAiChapters: Array<{ response: { speakerSuggestions: readonly unknown[]; characterSuggestions: readonly unknown[] } }> = [];
    const savedCorrectionPayloads: Array<{
      descriptions: Record<string, { action: string; text?: string }>;
      renamedCharacters: Record<string, string>;
      relations: Record<string, { action: string; label?: string }>;
    }> = [];
    let rejectNextCorrectionSave = false;

    const store = {
      listBooks: vi.fn(async () => [
        {
          id: 'book-ai-ctrl',
          title: 'Lantern Coast',
          authors: ['Mira Solis'],
          fileName: 'lantern.epub',
          byteSize: 1024,
          addedAt: 1,
          lastOpenedAt: 1,
        },
      ]),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'book-ai-ctrl',
          title: 'Lantern Coast',
          authors: ['Mira Solis'],
          fileName: 'lantern.epub',
          byteSize: 1024,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(16),
      })),
      touchBook: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => []),
      getAiSettings: vi.fn(async () => ({
        key: 'ai' as const,
        enabled: true,
        provider: 'anthropic' as const,
        apiKey: 'test-key-1234',
        model: 'claude-3-5-haiku-latest',
        updatedAt: 1,
      })),
      getAiChapterCache: vi.fn(async () => null),
      saveAiChapterCache: vi.fn(async (input) => {
        savedAiChapters.push(input);
        return {
          key: `ai-chapter:${input.bookId}:${input.sectionIndex}`,
          recordKind: 'ai-chapter' as const,
          ...input,
          updatedAt: 1,
        };
      }),
      getAiCorrections: vi.fn(async () => null),
      saveAiCorrections: vi.fn(async (input) => {
        if (rejectNextCorrectionSave) {
          throw new LibraryStorageError('QUOTA_EXCEEDED', 'Saved AI corrections have reached the browser storage limit.');
        }
        savedCorrectionPayloads.push({
          descriptions: { ...input.descriptions },
          renamedCharacters: { ...input.renamedCharacters },
          relations: { ...input.relations },
        });
        return {
          key: `ai-corrections:${input.bookId}`,
          recordKind: 'ai-corrections' as const,
          ...input,
          updatedAt: 1,
        };
      }),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    const aiProviderFactory = vi.fn(() => ({
      id: 'anthropic' as const,
      displayName: 'Mock AI',
      suggestStoryAnalysis: vi.fn(async () => ({
        provider: 'anthropic' as const,
        model: 'claude-3-5-haiku-latest',
        source: 'ai' as const,
        speakerSuggestions: [
          {
            quoteId: 'nonexistent-quote-id',
            speaker: 'Invented Ghost',
            characterId: 'ghost-char-id',
            confidence: 'high' as const,
          },
        ],
        characterSuggestions: [
          {
            characterId: 'ghost-char-id',
            mainName: 'Invented Ghost',
            descriptionSoFar: 'Secret villain from a future chapter.',
          },
        ],
      })),
    }));

    initKathaApp({ store, positionStore, aiProviderFactory });
    await vi.waitFor(() => {
      expect(capturedLibraryHandlers).toBeDefined();
    });

    capturedLibraryHandlers!.onReadBook('book-ai-ctrl');
    await vi.waitFor(() => {
      expect(shownSessions.length).toBeGreaterThan(0);
    });
    capturedReaderHandlers!.onWhosWhoOpen?.();
    await vi.waitFor(() => {
      expect(savedAiChapters.length).toBe(1);
    });

    // Unvalidated/ungrounded suggestions must be filtered out before saveAiChapterCache is called
    expect(savedAiChapters[0]!.response.speakerSuggestions).toEqual([]);
    expect(savedAiChapters[0]!.response.characterSuggestions).toEqual([]);

    // Oversized description and rename strings are clamped before persisting
    const targetCharacter = {
      id: 'char-nadia',
      mainName: 'Nadia Kestrel',
      aliases: [],
      firstAppearanceOffset: 0,
      lastAppearanceOffset: 10,
      mentionCount: 2,
      firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
      lastAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1' },
    };
    const longDescription = 'd'.repeat(AI_CORRECTIONS_LIMITS.maxDescriptionLength + 40);
    capturedReaderHandlers!.onCorrectAiDescription?.(targetCharacter, longDescription);
    await vi.waitFor(() => {
      expect(savedCorrectionPayloads.length).toBe(1);
    });
    expect(savedCorrectionPayloads[0]!.descriptions['char-nadia']?.text?.length).toBe(
      AI_CORRECTIONS_LIMITS.maxDescriptionLength,
    );

    // When saveAiCorrections rejects with QUOTA_EXCEEDED, report error and keep in-memory state synced with persisted state
    rejectNextCorrectionSave = true;
    errorCalls.length = 0;
    const longRename = 'r'.repeat(AI_CORRECTIONS_LIMITS.maxCharacterNameLength + 30);
    capturedReaderHandlers!.onRenameAiCharacter?.(targetCharacter, longRename);
    await vi.waitFor(() => {
      expect(errorCalls.length).toBeGreaterThan(0);
    });
    expect(errorCalls[0]).toContain('storage limit');

    // A subsequent valid edit must NOT contain the failed rename from the rejected write
    rejectNextCorrectionSave = false;
    capturedReaderHandlers!.onCorrectAiDescription?.(targetCharacter, 'Lantern keeper.');
    await vi.waitFor(() => {
      expect(savedCorrectionPayloads.length).toBe(2);
    });
    expect(savedCorrectionPayloads[1]!.descriptions['char-nadia']).toEqual({
      action: 'edit',
      text: 'Lantern keeper.',
    });
    expect(savedCorrectionPayloads[1]!.renamedCharacters).toEqual({});

    // Relation and family link edit/remove handlers clamp labels and persist under buildAiRelationCorrectionKey
    const relation = {
      targetCharacterId: 'char-tomas',
      targetName: 'Tomas',
      kind: 'explicit',
      label: 'sister of',
      source: 'ai',
      count: 1,
      evidenceOffset: 5,
      passage: { sectionIndex: 0, characterOffset: 5, sectionTitle: 'Chapter 1' },
    };
    const pairKey = buildAiRelationCorrectionKey('char-nadia', 'char-tomas');
    const longRelLabel = 'x'.repeat(AI_CORRECTIONS_LIMITS.maxRelationLabelLength + 25);

    // Empty/whitespace relation edit is ignored
    capturedReaderHandlers!.onEditAiRelation?.(targetCharacter, relation, '   ');
    capturedReaderHandlers!.onEditAiRelation?.(targetCharacter, relation, longRelLabel);
    await vi.waitFor(() => {
      expect(savedCorrectionPayloads.length).toBe(3);
    });
    expect(savedCorrectionPayloads[2]!.relations[pairKey]).toEqual({
      action: 'edit',
      label: 'x'.repeat(AI_CORRECTIONS_LIMITS.maxRelationLabelLength),
    });

    const familyLink = {
      id: 'fam-link-1',
      sourceId: 'char-tomas',
      targetId: 'char-nadia',
      sourceName: 'Tomas',
      targetName: 'Nadia Kestrel',
      label: 'brother of',
      strength: 'strong',
      source: 'ai',
      evidenceOffset: 5,
      sourceX: 0,
      sourceY: 0,
      targetX: 10,
      targetY: 10,
      labelX: 5,
      labelY: 5,
      passage: { sectionIndex: 0, characterOffset: 5, sectionTitle: 'Chapter 1' },
    };
    const longFamilyLabel = 'f'.repeat(AI_CORRECTIONS_LIMITS.maxRelationLabelLength + 15);
    capturedReaderHandlers!.onEditAiFamilyLink?.(familyLink, longFamilyLabel);
    await vi.waitFor(() => {
      expect(savedCorrectionPayloads.length).toBe(4);
    });
    expect(savedCorrectionPayloads[3]!.relations[pairKey]).toEqual({
      action: 'edit',
      label: 'f'.repeat(AI_CORRECTIONS_LIMITS.maxRelationLabelLength),
    });

    capturedReaderHandlers!.onRemoveAiFamilyLink?.(familyLink);
    await vi.waitFor(() => {
      expect(savedCorrectionPayloads.length).toBe(5);
    });
    expect(savedCorrectionPayloads[4]!.relations[pairKey]).toEqual({
      action: 'remove',
    });
  });

  it('sets busy state, announces generation start, guards duplicate clicks, and clears busy on error or cancellation', async () => {
    setupControllerDom();
    statusCalls.length = 0;
    errorCalls.length = 0;
    showIllustrationMock.mockReset();
    setIllustrateSceneEnabledMock.mockReset();
    setIllustrateSceneBusyMock.mockReset();

    let resolvePrefix: ((value: { position: BookPosition; sections: []; text: string }) => void) | null = null;
    const readPrefixText = vi.fn(
      () =>
        new Promise<{ position: BookPosition; sections: []; text: string }>((resolve) => {
          resolvePrefix = resolve;
        }),
    );

    const session = {
      bookId: 'ill-busy-1',
      metadata: { title: 'Harbor Watch', authors: ['Mira Solis'], language: 'en' },
      sections: [{ index: 0, id: 'ch1', href: 'chapter1.xhtml', title: 'Chapter 1', linear: true }],
      toc: [{ label: 'Chapter 1', href: 'chapter1.xhtml', subitems: [] }],
      sectionCount: () => 1,
      currentLayout: () => 'paginated' as const,
      currentPosition: () => ({ sectionIndex: 0, characterOffset: 25, atStart: true, atEnd: true }),
      readPrefixText,
      clearReadAloudHighlight: vi.fn(),
      clearSearchHighlights: vi.fn(),
      clearHighlightSelection: vi.fn(),
      setHighlights: vi.fn(),
      close: vi.fn(async () => {}),
    } as unknown as BookSession;

    createBookRendererMock.mockReturnValue({
      engineName: 'mock',
      open: vi.fn(async () => session),
    } as BookRenderer);

    let storedIllustrationSettings = {
      enabled: true,
      provider: 'openai' as const,
      model: 'gpt-image-1',
      apiKey: 'img-test-key-4321',
      apiKeys: { openai: 'img-test-key-4321' },
      updatedAt: 1,
    };

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'ill-busy-1',
          title: 'Harbor Watch',
          authors: ['Mira Solis'],
          fileName: 'harbor.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(8),
      })),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(),
      getReadingPosition: vi.fn(async () => null),
      saveReadingPosition: vi.fn(async () => {}),
      deleteReadingPosition: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      saveBookmark: vi.fn(),
      deleteBookmark: vi.fn(),
      listIllustrations: vi.fn(async () => []),
      getIllustrationSettings: vi.fn(async () => storedIllustrationSettings),
      saveIllustrationSettings: vi.fn(async (next: typeof storedIllustrationSettings) => {
        storedIllustrationSettings = { ...next, updatedAt: Date.now() };
        return storedIllustrationSettings;
      }),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    let capturedSignal: AbortSignal | undefined;
    let resolveGeneration:
      | ((value: {
          imageBytes: Uint8Array;
          mimeType: 'image/png';
          promptUsed: string;
          provider: 'openai';
          model: string;
          source: 'ai';
        }) => void)
      | null = null;
    let rejectGeneration: ((reason?: unknown) => void) | null = null;

    const imageProvider = {
      id: 'openai' as const,
      displayName: 'OpenAI',
      generateSceneIllustration: vi.fn(
        (_req: unknown, opts?: { signal?: AbortSignal }) =>
          new Promise<{
            imageBytes: Uint8Array;
            mimeType: 'image/png';
            promptUsed: string;
            provider: 'openai';
            model: string;
            source: 'ai';
          }>((resolve, reject) => {
            capturedSignal = opts?.signal;
            resolveGeneration = resolve;
            rejectGeneration = reject;
          }),
      ),
    };

    initKathaApp({ store, positionStore, imageProvider });
    capturedLibraryHandlers!.onReadBook('ill-busy-1');
    await vi.waitFor(() => {
      expect(setIllustrateSceneEnabledMock).toHaveBeenLastCalledWith(true);
    });

    // 1. Trigger generation -> immediately sets busy and announces start before readPrefixText resolves
    statusCalls.length = 0;
    setIllustrateSceneBusyMock.mockClear();
    capturedReaderHandlers!.onIllustrateScene?.();

    expect(setIllustrateSceneBusyMock).toHaveBeenCalledWith(true);
    expect(statusCalls).toEqual(['Generating scene illustration…']);
    expect(readPrefixText).toHaveBeenCalledTimes(1);

    // 2. Duplicate click while in flight is ignored (no second readPrefixText or abort)
    capturedReaderHandlers!.onIllustrateScene?.();
    expect(readPrefixText).toHaveBeenCalledTimes(1);
    expect(statusCalls).toEqual(['Generating scene illustration…']);

    // Resolve prefix and verify provider is called once and duplicate click does not abort it
    resolvePrefix!({
      position: { sectionIndex: 0, characterOffset: 25 },
      sections: [],
      text: 'Captain Rowan stood beside the lantern on the pier.',
    });
    await vi.waitFor(() => {
      expect(imageProvider.generateSceneIllustration).toHaveBeenCalledTimes(1);
    });
    expect(capturedSignal?.aborted).toBe(false);

    capturedReaderHandlers!.onIllustrateScene?.();
    expect(imageProvider.generateSceneIllustration).toHaveBeenCalledTimes(1);
    expect(capturedSignal?.aborted).toBe(false);

    // 3. Successful resolution clears busy state and shows illustration
    resolveGeneration!({
      imageBytes: new Uint8Array([1, 2, 3, 4]),
      mimeType: 'image/png',
      promptUsed: 'prompt',
      provider: 'openai',
      model: 'gpt-image-1',
      source: 'ai',
    });
    await vi.waitFor(() => {
      expect(showIllustrationMock).toHaveBeenCalledTimes(1);
      expect(setIllustrateSceneBusyMock).toHaveBeenLastCalledWith(false);
    });

    // 4. Provider error clears busy state so button never gets stuck
    setIllustrateSceneBusyMock.mockClear();
    errorCalls.length = 0;
    readPrefixText.mockResolvedValueOnce({
      position: { sectionIndex: 0, characterOffset: 25 },
      sections: [],
      text: 'Captain Rowan stood beside the lantern on the pier.',
    });
    capturedReaderHandlers!.onIllustrateScene?.();
    await vi.waitFor(() => {
      expect(imageProvider.generateSceneIllustration).toHaveBeenCalledTimes(2);
    });
    rejectGeneration!(new Error('boom'));
    await vi.waitFor(() => {
      expect(errorCalls.length).toBeGreaterThan(0);
      expect(setIllustrateSceneBusyMock).toHaveBeenLastCalledWith(false);
    });

    // 5. Disabling illustrations mid-flight aborts pending request, clears busy, and disables button
    setIllustrateSceneBusyMock.mockClear();
    setIllustrateSceneEnabledMock.mockClear();
    readPrefixText.mockResolvedValueOnce({
      position: { sectionIndex: 0, characterOffset: 25 },
      sections: [],
      text: 'Captain Rowan stood beside the lantern on the pier.',
    });
    capturedReaderHandlers!.onIllustrateScene?.();
    await vi.waitFor(() => {
      expect(imageProvider.generateSceneIllustration).toHaveBeenCalledTimes(3);
    });
    const inFlightSignal = capturedSignal!;
    expect(inFlightSignal.aborted).toBe(false);

    capturedReaderHandlers!.onToggleIllustrationsEnabled?.(false);
    expect(inFlightSignal.aborted).toBe(true);
    await vi.waitFor(() => {
      expect(setIllustrateSceneBusyMock).toHaveBeenLastCalledWith(false);
      expect(setIllustrateSceneEnabledMock).toHaveBeenLastCalledWith(false);
    });
  });

  it('persists Chapter 0 AI descriptions, merges, and aliases across Chapter 1 without re-fetching Chapter 0, blocks spoilers, and updates Family Tree and Timeline on corrections', async () => {
    setupControllerDom();
    whosWhoOpenState = true;
    whosWhoPanelMock.setCharacters.mockClear();
    whosWhoPanelMock.setFamilyTree.mockClear();
    whosWhoPanelMock.setTimeline.mockClear();
    whosWhoPanelMock.setAiStatus.mockClear();

    const ch0Text =
      'Clara Vance stood beside her brother Captain Rowan at the lantern pier. "Watch the tide," said Clara Vance. Later, Miss Vance checked the beacon.';
    const ch1Text =
      'The next morning, Inspector Hale arrived at the harbor dock. "Who lit the lantern?" asked Inspector Hale.';
    const ch2SpoilerText = 'In Chapter 3, Baron Malcor revealed the secret map.';

    let currentSectionIndex = 0;

    const getPositionForSection = (sectionIndex: number): BookPosition => ({
      sectionIndex,
      characterOffset: sectionIndex === 0 ? ch0Text.length : ch1Text.length,
    });

    const session = {
      metadata: {
        title: 'Harbor Watch',
        authors: ['Mira Solis'],
      },
      sections: [
        { index: 0, title: 'Chapter 1', href: 'ch1.xhtml' },
        { index: 1, title: 'Chapter 2', href: 'ch2.xhtml' },
        { index: 2, title: 'Chapter 3', href: 'ch3.xhtml' },
      ],
      toc: [],
      sectionCount: 3,
      supportsLayoutSwitching: true,
      currentLayout: () => 'paginated' as const,
      typography: DEFAULT_READING_TYPOGRAPHY,
      currentPosition: () => getPositionForSection(currentSectionIndex),
      goToSection: vi.fn(async (idx: number) => {
        currentSectionIndex = idx;
        return getPositionForSection(idx);
      }),
      goToHref: vi.fn(async () => null),
      nextSection: vi.fn(async () => null),
      prevSection: vi.fn(async () => null),
      nextPage: vi.fn(async () => null),
      prevPage: vi.fn(async () => null),
      setLayout: vi.fn(async () => {}),
      setTypography: vi.fn(),
      clearSearchHighlights: vi.fn(),
      setCharacterNames: vi.fn(),
      onPositionChange: vi.fn(() => () => {}),
      onContentKeydown: vi.fn(() => () => {}),
      readPrefixText: vi.fn(async (pos: { sectionIndex: number }) => {
        if (pos.sectionIndex === 0) {
          return { text: ch0Text, sections: [ch0Text] };
        }
        return { text: `${ch0Text}\n${ch1Text}`, sections: [ch0Text, ch1Text] };
      }),
      close: vi.fn(async () => {}),
    } as unknown as BookSession;

    createBookRendererMock.mockImplementation((opts) => {
      capturedRendererOptions = opts;
      return {
        engineName: 'mock',
        open: vi.fn(async () => session),
      } as BookRenderer;
    });

    const aiChapterDb = new Map<string, { key: string; recordKind: 'ai-chapter'; bookId: string; sectionIndex: number; configTag?: string; requestKey: string; response: unknown; updatedAt: number }>();

    const store = {
      listBooks: vi.fn(async () => [
        {
          id: 'book-multi-ch',
          title: 'Harbor Watch',
          authors: ['Mira Solis'],
          fileName: 'harbor.epub',
          byteSize: 1024,
          addedAt: 1,
          lastOpenedAt: 1,
        },
      ]),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'book-multi-ch',
          title: 'Harbor Watch',
          authors: ['Mira Solis'],
          fileName: 'harbor.epub',
          byteSize: 1024,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(16),
      })),
      touchBook: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => []),
      getAiSettings: vi.fn(async () => ({
        key: 'ai' as const,
        enabled: true,
        provider: 'anthropic' as const,
        apiKey: 'test-key-multi',
        model: 'claude-3-5-haiku-latest',
        updatedAt: 1,
      })),
      getAiChapterCache: vi.fn(async (bookId: string, sectionIndex: number, configTag?: string) => {
        return aiChapterDb.get(`${bookId}:${sectionIndex}:${configTag ?? ''}`) ?? null;
      }),
      saveAiChapterCache: vi.fn(async (input) => {
        const entry = {
          key: `ai-chapter:${input.bookId}:${input.sectionIndex}:${input.configTag ?? ''}`,
          recordKind: 'ai-chapter' as const,
          ...input,
          updatedAt: 1,
        };
        aiChapterDb.set(`${input.bookId}:${input.sectionIndex}:${input.configTag ?? ''}`, entry);
        return entry;
      }),
      getAiCorrections: vi.fn(async () => null),
      saveAiCorrections: vi.fn(async (input) => ({
        key: `ai-corrections:${input.bookId}`,
        recordKind: 'ai-corrections' as const,
        ...input,
        updatedAt: 2,
      })),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    const suggestStoryAnalysis = vi.fn(async (request: AiStoryAnalysisRequest) => {
      const clara = request.ruleBasedCharacters.find((c) => c.mainName.includes('Clara'));
      const missVance = request.ruleBasedCharacters.find((c) => c.mainName === 'Miss Vance');
      const hale = request.ruleBasedCharacters.find((c) => c.mainName.includes('Hale'));

      if (request.chapterTextUpToPosition.includes('lantern pier')) {
        return {
          provider: 'anthropic' as const,
          model: 'claude-3-5-haiku-latest',
          source: 'ai' as const,
          speakerSuggestions: [],
          characterSuggestions: [
            ...(clara
              ? [
                  {
                    characterId: clara.id,
                    mainName: clara.mainName,
                    aliases: ['Miss Vance'],
                    descriptionSoFar: 'Watches the tide at the lantern pier.',
                  },
                ]
              : []),
            ...(clara && missVance
              ? [
                  {
                    characterId: missVance.id,
                    mainName: missVance.mainName,
                    mergeWithCharacterId: clara.id,
                  },
                ]
              : []),
          ],
        };
      }
      return {
        provider: 'anthropic' as const,
        model: 'claude-3-5-haiku-latest',
        source: 'ai' as const,
        speakerSuggestions: [],
        characterSuggestions: [
          ...(hale
            ? [
                {
                  characterId: hale.id,
                  mainName: hale.mainName,
                  descriptionSoFar: 'Arrived at the harbor dock investigating the lantern.',
                },
              ]
            : []),
          // Spoiler character from Chapter 3 must be filtered out
          {
            characterId: 'spoiler-baron',
            mainName: 'Baron Malcor',
            descriptionSoFar: ch2SpoilerText,
          },
        ],
      };
    });

    initKathaApp({
      store,
      positionStore,
      aiProviderFactory: () => ({
        id: 'anthropic',
        displayName: 'Mock Anthropic',
        suggestStoryAnalysis,
      }),
    });
    await vi.waitFor(() => {
      expect(capturedLibraryHandlers).toBeDefined();
    });

    capturedLibraryHandlers!.onReadBook('book-multi-ch');
    await vi.waitFor(() => {
      expect(shownSessions.length).toBeGreaterThan(0);
    });
    capturedReaderHandlers!.onWhosWhoOpen?.();

    // Wait for Chapter 0 AI call
    await vi.waitFor(() => {
      expect(suggestStoryAnalysis).toHaveBeenCalledTimes(1);
    });
    expect(store.saveAiChapterCache).toHaveBeenCalledWith(
      expect.objectContaining({
        bookId: 'book-multi-ch',
        sectionIndex: 0,
        configTag: 'anthropic:claude-3-5-haiku-latest',
      }),
    );

    // Advance to Chapter 1: Chapter 0 must NOT be re-fetched; only Chapter 1 is fetched
    currentSectionIndex = 1;
    capturedRendererOptions?.onPositionChange?.({
      sectionIndex: 1,
      characterOffset: ch1Text.length,
    });

    await vi.waitFor(() => {
      expect(suggestStoryAnalysis).toHaveBeenCalledTimes(2);
    });

    // Latest characters must retain Chapter 0 AI description, alias, and merge AND include Chapter 1 AI description while blocking Chapter 3 spoiler
    const lastChars = whosWhoPanelMock.setCharacters.mock.calls.at(-1)?.[0] as Array<{
      id: string;
      mainName: string;
      aliases: readonly string[];
      descriptionSoFar?: string;
    }>;
    const claraChar = lastChars.find((c) => c.mainName.includes('Clara'));
    const haleChar = lastChars.find((c) => c.mainName.includes('Hale'));
    expect(claraChar?.descriptionSoFar).toBe('Watches the tide at the lantern pier.');
    expect(claraChar?.aliases).toContain('Miss Vance');
    expect(lastChars.some((c) => c.mainName === 'Miss Vance')).toBe(false);
    expect(haleChar?.descriptionSoFar).toBe('Arrived at the harbor dock investigating the lantern.');
    expect(lastChars.some((c) => c.mainName.includes('Malcor'))).toBe(false);

    // Apply a reader correction -> must re-merge across chapters and call setCharacters, setFamilyTree, and setTimeline
    whosWhoPanelMock.setCharacters.mockClear();
    whosWhoPanelMock.setFamilyTree.mockClear();
    whosWhoPanelMock.setTimeline.mockClear();

    capturedReaderHandlers!.onRenameAiCharacter?.(claraChar as never, 'Clara Vance-Rowan');

    await vi.waitFor(() => {
      expect(whosWhoPanelMock.setCharacters).toHaveBeenCalledTimes(1);
      expect(whosWhoPanelMock.setFamilyTree).toHaveBeenCalledTimes(1);
      expect(whosWhoPanelMock.setTimeline).toHaveBeenCalledTimes(1);
    });
    const updatedChars = whosWhoPanelMock.setCharacters.mock.calls[0]?.[0] as Array<{
      mainName: string;
      descriptionSoFar?: string;
    }>;
    expect(updatedChars.some((c) => c.mainName === 'Clara Vance-Rowan')).toBe(true);
    expect(updatedChars.find((c) => c.mainName.includes('Hale'))?.descriptionSoFar).toBe(
      'Arrived at the harbor dock investigating the lantern.',
    );
  });

  it('announces offline and provider error fallbacks in #whos-who-ai-status and refreshes open Who’s who on handleSaveAiKey and handleAcknowledgeCustomAiOrigin', async () => {
    setupControllerDom();
    whosWhoOpenState = true;
    whosWhoPanelMock.setAiStatus.mockClear();

    const ch0Text = 'Clara Vance waited by the harbor pier. "Stay alert," said Clara Vance.';
    const ch1Text = 'Inspector Hale stepped onto the dock. "Good evening," said Inspector Hale.';
    let currentSectionIndex = 0;
    const getPos = (idx: number): BookPosition => ({
      sectionIndex: idx,
      characterOffset: idx === 0 ? ch0Text.length : ch1Text.length,
    });

    const session = {
      metadata: { title: 'Harbor Watch', authors: ['Mira Solis'] },
      sections: [
        { index: 0, title: 'Chapter 1', href: 'ch1.xhtml' },
        { index: 1, title: 'Chapter 2', href: 'ch2.xhtml' },
      ],
      toc: [],
      sectionCount: 2,
      supportsLayoutSwitching: true,
      currentLayout: () => 'paginated' as const,
      typography: DEFAULT_READING_TYPOGRAPHY,
      currentPosition: () => getPos(currentSectionIndex),
      goToSection: vi.fn(async (idx: number) => getPos(idx)),
      goToHref: vi.fn(async () => null),
      nextSection: vi.fn(async () => null),
      prevSection: vi.fn(async () => null),
      nextPage: vi.fn(async () => null),
      prevPage: vi.fn(async () => null),
      setLayout: vi.fn(async () => {}),
      setTypography: vi.fn(),
      clearSearchHighlights: vi.fn(),
      setCharacterNames: vi.fn(),
      onPositionChange: vi.fn(() => () => {}),
      onContentKeydown: vi.fn(() => () => {}),
      readPrefixText: vi.fn(async (pos: { sectionIndex: number }) =>
        pos.sectionIndex === 0
          ? { text: ch0Text, sections: [ch0Text] }
          : { text: `${ch0Text}\n${ch1Text}`, sections: [ch0Text, ch1Text] },
      ),
      close: vi.fn(async () => {}),
    } as unknown as BookSession;

    createBookRendererMock.mockImplementation((opts) => {
      capturedRendererOptions = opts;
      return {
        engineName: 'mock',
        open: vi.fn(async () => session),
      } as BookRenderer;
    });

    let savedAiSettings: StoredAiSettings = {
      key: 'ai',
      enabled: true,
      provider: 'anthropic',
      apiKey: 'initial-key',
      model: 'claude-3-5-haiku-latest',
      updatedAt: 1,
    };

    const store = {
      listBooks: vi.fn(async () => [
        {
          id: 'book-fallback',
          title: 'Harbor Watch',
          authors: ['Mira Solis'],
          fileName: 'harbor.epub',
          byteSize: 1024,
          addedAt: 1,
          lastOpenedAt: 1,
        },
      ]),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'book-fallback',
          title: 'Harbor Watch',
          authors: ['Mira Solis'],
          fileName: 'harbor.epub',
          byteSize: 1024,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(16),
      })),
      touchBook: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => []),
      getAiSettings: vi.fn(async () => savedAiSettings),
      saveAiSettings: vi.fn(async (input) => {
        savedAiSettings = {
          ...savedAiSettings,
          enabled: input.enabled,
          provider: input.provider,
          apiKey: input.apiKey ?? savedAiSettings.apiKey,
          model: input.model ?? savedAiSettings.model,
          ...(input.customBaseUrl ? { customBaseUrl: input.customBaseUrl } : {}),
          ...(input.customAcknowledgedOrigins
            ? { customAcknowledgedOrigins: input.customAcknowledgedOrigins }
            : {}),
          updatedAt: Date.now(),
        };
        return savedAiSettings;
      }),
      getAiChapterCache: vi.fn(async () => null),
      saveAiChapterCache: vi.fn(async (input) => ({
        key: `ai-chapter:${input.bookId}:${input.sectionIndex}:${input.configTag ?? ''}`,
        recordKind: 'ai-chapter' as const,
        ...input,
        updatedAt: 1,
      })),
      getAiCorrections: vi.fn(async () => null),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    let failNextAiCall = false;
    const suggestStoryAnalysis = vi.fn(async (request: AiStoryAnalysisRequest) => {
      if (failNextAiCall) {
        throw new Error('503 Service Unavailable');
      }
      const clara = request.ruleBasedCharacters.find((c) => c.mainName.includes('Clara'));
      return {
        provider: savedAiSettings.provider,
        model: savedAiSettings.model ?? 'claude-3-5-haiku-latest',
        source: 'ai' as const,
        speakerSuggestions: [],
        characterSuggestions: clara
          ? [{ characterId: clara.id, mainName: clara.mainName, descriptionSoFar: 'Waited by the harbor pier.' }]
          : [],
      };
    });

    const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: true },
    });

    try {
      initKathaApp({
        store,
        positionStore,
        aiProviderFactory: () => ({
          id: savedAiSettings.provider,
          displayName: 'Mock AI',
          suggestStoryAnalysis,
        }),
      });
      await vi.waitFor(() => {
        expect(capturedLibraryHandlers).toBeDefined();
      });

      capturedLibraryHandlers!.onReadBook('book-fallback');
      await vi.waitFor(() => {
        expect(shownSessions.length).toBeGreaterThan(0);
      });
      capturedReaderHandlers!.onWhosWhoOpen?.();
      await vi.waitFor(() => {
        expect(suggestStoryAnalysis).toHaveBeenCalledTimes(1);
      });

      // 1. Go offline and advance to Chapter 1 -> offline fallback with hasEarlierAiNotes: true
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { onLine: false },
      });
      currentSectionIndex = 1;
      capturedRendererOptions?.onPositionChange?.({
        sectionIndex: 1,
        characterOffset: ch1Text.length,
      });

      await vi.waitFor(() => {
        expect(whosWhoPanelMock.setAiStatus).toHaveBeenLastCalledWith({
          enabled: true,
          requestCount: 1,
          fallback: 'offline',
          hasEarlierAiNotes: true,
        });
      });

      // 2. Come back online, simulate provider error, and call handleSaveAiKey -> triggers refresh on open panel and surfaces error fallback
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { onLine: true },
      });
      failNextAiCall = true;
      await capturedReaderHandlers!.onSaveAiKey?.('rotated-api-key-5678');

      await vi.waitFor(() => {
        expect(suggestStoryAnalysis).toHaveBeenCalledTimes(2);
        expect(whosWhoPanelMock.setAiStatus).toHaveBeenLastCalledWith({
          enabled: true,
          requestCount: 1,
          fallback: 'error',
          hasEarlierAiNotes: true,
        });
      });

      // 3. Switch to custom provider (disabled until acknowledged -> zero network calls), then enable and revoke/re-confirm origin
      failNextAiCall = false;
      capturedReaderHandlers!.onSelectAiProvider?.('custom');
      await vi.waitFor(() => {
        expect(store.saveAiSettings).toHaveBeenLastCalledWith(
          expect.objectContaining({ provider: 'custom', enabled: false }),
        );
      });
      capturedReaderHandlers!.onSaveCustomAiUrl?.('https://custom-ai.example/v1');
      await vi.waitFor(() => {
        expect(store.saveAiSettings).toHaveBeenLastCalledWith(
          expect.objectContaining({ customBaseUrl: 'https://custom-ai.example/v1' }),
        );
      });
      // Acknowledging while AI is disabled must NOT trigger a network call (privacy default)
      capturedReaderHandlers!.onAcknowledgeCustomAiOrigin?.('https://custom-ai.example', true);
      await vi.waitFor(() => {
        expect(store.saveAiSettings).toHaveBeenLastCalledWith(
          expect.objectContaining({ customAcknowledgedOrigins: ['https://custom-ai.example'] }),
        );
      });
      expect(suggestStoryAnalysis).toHaveBeenCalledTimes(2);

      // Enable custom AI, then revoke confirmation -> refreshes open Who's who panel back to AI off
      capturedReaderHandlers!.onToggleAiEnabled?.(true);
      await vi.waitFor(() => {
        expect(suggestStoryAnalysis).toHaveBeenCalledTimes(3);
      });
      whosWhoPanelMock.setCharacters.mockClear();
      capturedReaderHandlers!.onAcknowledgeCustomAiOrigin?.('https://custom-ai.example', false);
      await vi.waitFor(() => {
        expect(whosWhoPanelMock.setCharacters).toHaveBeenCalledTimes(1);
        expect(whosWhoPanelMock.setAiStatus).toHaveBeenLastCalledWith({
          enabled: false,
          requestCount: 2,
          fallback: 'none',
          hasEarlierAiNotes: false,
        });
      });
    } finally {
      if (originalNavigatorDescriptor) {
        Object.defineProperty(globalThis, 'navigator', originalNavigatorDescriptor);
      } else {
        delete (globalThis as { navigator?: unknown }).navigator;
      }
    }
  });

  it('honors IndexedDB Who’s who cache hits without re-running worker analysis and terminates the worker on non-persisted pagehide', async () => {
    setupControllerDom();
    const originalWorker = globalThis.Worker;
    const workerPostMessage = vi.fn();
    const workerTerminate = vi.fn();
    class FakeWorker {
      addEventListener = vi.fn();
      postMessage = workerPostMessage;
      terminate = workerTerminate;
    }
    globalThis.Worker = FakeWorker as unknown as typeof Worker;

    try {
      const ch0Text = 'Mira Solis greeted her brother Rowan Solis at the harbor pier.';
      const cachedCharacters = [
        {
          id: 'char-mira',
          mainName: 'Mira Solis',
          aliases: ['Mira'],
          firstAppearanceOffset: 0,
          lastAppearanceOffset: 10,
          mentionCount: 2,
          speakingLineCount: 1,
          totalRelationCount: 1,
          firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
          lastAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1' },
          relations: [
            {
              targetCharacterId: 'char-rowan',
              targetName: 'Rowan Solis',
              kind: 'explicit' as const,
              label: 'brother',
              count: 1,
              evidenceOffset: 24,
              passage: { sectionIndex: 0, characterOffset: 24, sectionTitle: 'Chapter 1' },
              source: 'rules' as const,
            },
          ],
        },
        {
          id: 'char-rowan',
          mainName: 'Rowan Solis',
          aliases: ['Rowan'],
          firstAppearanceOffset: 24,
          lastAppearanceOffset: 35,
          mentionCount: 1,
          speakingLineCount: 0,
          totalRelationCount: 1,
          firstAppearance: { sectionIndex: 0, characterOffset: 24, sectionTitle: 'Chapter 1' },
          lastAppearance: { sectionIndex: 0, characterOffset: 35, sectionTitle: 'Chapter 1' },
        },
      ];
      const cachedTimeline = {
        chapters: [
          {
            sectionIndex: 0,
            sectionTitle: 'Chapter 1',
            firstAppearances: [
              {
                characterId: 'char-mira',
                name: 'Mira Solis',
                passage: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
              },
            ],
            mainSpeakers: [],
            events: [
              {
                text: ch0Text,
                passage: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
              },
            ],
          },
        ],
      };

      const session = {
        metadata: { title: 'Harbor Watch', authors: ['Mira Solis'] },
        sections: [{ index: 0, title: 'Chapter 1', href: 'ch1.xhtml' }],
        toc: [],
        sectionCount: 1,
        supportsLayoutSwitching: true,
        currentLayout: () => 'paginated' as const,
        typography: DEFAULT_READING_TYPOGRAPHY,
        currentPosition: () => ({
          sectionIndex: 0,
          sectionTitle: 'Chapter 1',
          characterOffset: ch0Text.length,
          sectionFraction: 1,
          atStart: false,
          atEnd: true,
        }),
        goToSection: vi.fn(async () => ({
          sectionIndex: 0,
          sectionTitle: 'Chapter 1',
          characterOffset: ch0Text.length,
          sectionFraction: 1,
          atStart: false,
          atEnd: true,
        })),
        goToHref: vi.fn(async () => null),
        nextSection: vi.fn(async () => null),
        prevSection: vi.fn(async () => null),
        nextPage: vi.fn(async () => null),
        prevPage: vi.fn(async () => null),
        setLayout: vi.fn(async () => {}),
        setTypography: vi.fn(),
        clearSearchHighlights: vi.fn(),
        setCharacterNames: vi.fn(),
        onPositionChange: vi.fn(() => () => {}),
        onContentKeydown: vi.fn(() => () => {}),
        readPrefixText: vi.fn(async () => ({ text: ch0Text, sections: [ch0Text] })),
        close: vi.fn(async () => {}),
      } as unknown as BookSession;

      const renderer: BookRenderer = {
        engineName: 'foliate-js',
        open: vi.fn(async (_blob: Blob, _opts: unknown) => session),
      };
      createBookRendererMock.mockReturnValue(renderer);

      const getStoryAnalysis = vi.fn(async () => ({
        key: `book-cached:0:${ch0Text.length}`,
        bookId: 'book-cached',
        sectionIndex: 0,
        characterOffset: ch0Text.length,
        textLength: ch0Text.length,
        analysisVersion: ANALYSIS_CACHE_VERSION,
        characters: cachedCharacters,
        timeline: cachedTimeline,
        updatedAt: 1000,
      }));

      const bookMetadata = {
        id: 'book-cached',
        title: 'Harbor Watch',
        authors: ['Mira Solis'],
        fileName: 'harbor.epub',
        byteSize: 1024,
        addedAt: 1000,
        lastOpenedAt: 1000,
      };
      const store = {
        listBooks: vi.fn(async () => [bookMetadata]),
        getBook: vi.fn(async () => ({
          metadata: bookMetadata,
          data: new ArrayBuffer(16),
        })),
        saveBook: vi.fn(),
        deleteBook: vi.fn(),
        touchBook: vi.fn(async () => {}),
        listBookmarks: vi.fn(async () => []),
        listHighlights: vi.fn(async () => []),
        listIllustrations: vi.fn(async () => []),
        getStoryAnalysis,
        saveStoryAnalysis: vi.fn(),
      } as unknown as LibraryStore;

      const positionStore = {
        reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
        getPosition: vi.fn(async () => ({
          bookId: 'book-cached',
          sectionIndex: 0,
          characterOffset: ch0Text.length,
          updatedAt: 1000,
        })),
        savePosition: vi.fn(async () => {}),
        setActiveBook: vi.fn(async () => {}),
        removeBookPosition: vi.fn(async () => {}),
      } as unknown as ReadingPositionStore;

      const { initKathaApp } = await import('./app-controller');
      initKathaApp({ store, positionStore });
      await vi.waitFor(() => {
        expect(capturedLibraryHandlers).toBeDefined();
      });

      capturedLibraryHandlers!.onReadBook('book-cached');
      await vi.waitFor(() => {
        expect(shownSessions.length).toBeGreaterThan(0);
      });

      whosWhoOpenState = true;
      capturedReaderHandlers!.onWhosWhoOpen?.();

      await vi.waitFor(() => {
        expect(whosWhoPanelMock.setCharacters).toHaveBeenCalledWith(
          cachedCharacters,
          undefined,
          { deferFamilyTree: true },
        );
        expect(whosWhoPanelMock.setTimeline).toHaveBeenCalledWith(cachedTimeline);
        expect(whosWhoPanelMock.setFamilyTree).toHaveBeenCalled();
      });

      // Cache hit must NOT post any analysis job to the Web Worker
      expect(getStoryAnalysis).toHaveBeenCalledTimes(1);
      expect(workerPostMessage).not.toHaveBeenCalled();

      // Verify pagehide respects event.persisted (bfcache) before terminating the worker
      const addEventListenerMock = window.addEventListener as unknown as ReturnType<typeof vi.fn>;
      const pagehideCall = addEventListenerMock.mock.calls.find(
        (call: unknown[]) => call[0] === 'pagehide',
      );
      expect(pagehideCall).toBeDefined();
      const pagehideHandler = pagehideCall![1] as (event: { persisted: boolean }) => void;

      pagehideHandler({ persisted: true });
      expect(workerTerminate).not.toHaveBeenCalled();

      pagehideHandler({ persisted: false });
      expect(workerTerminate).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.Worker = originalWorker;
    }
  });

  it('treats IndexedDB cache records without timeline as cache misses, invokes the worker, and syncs the recomputed timeline', async () => {
    setupControllerDom();
    whosWhoPanelMock.setCharacters.mockClear();
    whosWhoPanelMock.setTimeline.mockClear();

    const originalWorker = globalThis.Worker;
    const ch0Text = 'Mira Solis greeted her brother Rowan Solis at the harbor pier.';
    const cachedCharacters = [
      {
        id: 'char-mira',
        mainName: 'Mira Solis',
        aliases: ['Mira'],
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 10,
        mentionCount: 2,
        speakingLineCount: 1,
        totalRelationCount: 0,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1' },
      },
    ];
    const recomputedTimeline = {
      chapters: [
        {
          sectionIndex: 0,
          sectionTitle: 'Chapter 1',
          firstAppearances: [
            {
              characterId: 'char-mira',
              name: 'Mira Solis',
              passage: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
            },
          ],
          mainSpeakers: [],
          events: [
            {
              text: ch0Text,
              passage: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
            },
          ],
        },
      ],
    };

    const workerPostMessage = vi.fn();
    class FakeWorker {
      private listeners = new Map<string, Array<(event: { data: unknown }) => void>>();
      addEventListener = vi.fn((type: string, listener: (event: { data: unknown }) => void) => {
        const list = this.listeners.get(type) ?? [];
        list.push(listener);
        this.listeners.set(type, list);
      });
      postMessage = vi.fn((payload: { requestId: number }) => {
        workerPostMessage(payload);
        const messageListeners = this.listeners.get('message') ?? [];
        for (const listener of messageListeners) {
          listener({
            data: {
              requestId: payload.requestId,
              result: { characters: [], mentions: [], relations: [] },
              characters: cachedCharacters,
              familyTree: { families: [] },
              timeline: recomputedTimeline,
            },
          });
        }
      });
      terminate = vi.fn();
    }
    globalThis.Worker = FakeWorker as unknown as typeof Worker;

    try {
      const session = {
        metadata: { title: 'Harbor Watch', authors: ['Mira Solis'] },
        sections: [{ index: 0, title: 'Chapter 1', href: 'ch1.xhtml' }],
        toc: [],
        sectionCount: 1,
        supportsLayoutSwitching: true,
        currentLayout: () => 'paginated' as const,
        typography: DEFAULT_READING_TYPOGRAPHY,
        currentPosition: () => ({
          sectionIndex: 0,
          sectionTitle: 'Chapter 1',
          characterOffset: ch0Text.length,
          sectionFraction: 1,
          atStart: false,
          atEnd: true,
        }),
        goToSection: vi.fn(async () => ({
          sectionIndex: 0,
          sectionTitle: 'Chapter 1',
          characterOffset: ch0Text.length,
          sectionFraction: 1,
          atStart: false,
          atEnd: true,
        })),
        goToHref: vi.fn(async () => null),
        nextSection: vi.fn(async () => null),
        prevSection: vi.fn(async () => null),
        nextPage: vi.fn(async () => null),
        prevPage: vi.fn(async () => null),
        setLayout: vi.fn(async () => {}),
        setTypography: vi.fn(),
        clearSearchHighlights: vi.fn(),
        setCharacterNames: vi.fn(),
        onPositionChange: vi.fn(() => () => {}),
        onContentKeydown: vi.fn(() => () => {}),
        readPrefixText: vi.fn(async () => ({ text: ch0Text, sections: [ch0Text] })),
        close: vi.fn(async () => {}),
      } as unknown as BookSession;

      const renderer: BookRenderer = {
        engineName: 'foliate-js',
        open: vi.fn(async () => session),
      };
      createBookRendererMock.mockReturnValue(renderer);

      // Cached entry matches version & textLength, but omits timeline (as after 64 KiB overflow)
      const getStoryAnalysis = vi.fn(async () => ({
        key: `book-no-timeline:0:${ch0Text.length}`,
        bookId: 'book-no-timeline',
        sectionIndex: 0,
        characterOffset: ch0Text.length,
        textLength: ch0Text.length,
        analysisVersion: ANALYSIS_CACHE_VERSION,
        characters: cachedCharacters,
        timeline: undefined,
        updatedAt: 1000,
      }));

      const bookMetadata = {
        id: 'book-no-timeline',
        title: 'Harbor Watch',
        authors: ['Mira Solis'],
        fileName: 'harbor.epub',
        byteSize: 1024,
        addedAt: 1000,
        lastOpenedAt: 1000,
      };
      const store = {
        listBooks: vi.fn(async () => [bookMetadata]),
        getBook: vi.fn(async () => ({ metadata: bookMetadata, data: new ArrayBuffer(16) })),
        saveBook: vi.fn(),
        deleteBook: vi.fn(),
        touchBook: vi.fn(async () => {}),
        listBookmarks: vi.fn(async () => []),
        listHighlights: vi.fn(async () => []),
        listIllustrations: vi.fn(async () => []),
        getStoryAnalysis,
        saveStoryAnalysis: vi.fn(async () => {}),
      } as unknown as LibraryStore;

      const positionStore = {
        reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
        getPosition: vi.fn(async () => ({
          bookId: 'book-no-timeline',
          sectionIndex: 0,
          characterOffset: ch0Text.length,
          updatedAt: 1000,
        })),
        savePosition: vi.fn(async () => {}),
        setActiveBook: vi.fn(async () => {}),
        removeBookPosition: vi.fn(async () => {}),
      } as unknown as ReadingPositionStore;

      const { initKathaApp } = await import('./app-controller');
      initKathaApp({ store, positionStore });
      await vi.waitFor(() => {
        expect(capturedLibraryHandlers).toBeDefined();
      });

      capturedLibraryHandlers!.onReadBook('book-no-timeline');
      await vi.waitFor(() => {
        expect(shownSessions.length).toBeGreaterThan(0);
      });

      whosWhoOpenState = true;
      capturedReaderHandlers!.onWhosWhoOpen?.();

      await vi.waitFor(() => {
        expect(workerPostMessage).toHaveBeenCalledTimes(1);
        expect(whosWhoPanelMock.setTimeline).toHaveBeenCalledWith(recomputedTimeline);
      });
    } finally {
      globalThis.Worker = originalWorker;
    }
  });

  it('replaces future timeline chapters when navigating backward to an earlier chapter whose cached record lacks timeline', async () => {
    setupControllerDom();
    whosWhoPanelMock.setCharacters.mockClear();
    whosWhoPanelMock.setTimeline.mockClear();

    const originalWorker = globalThis.Worker;
    const ch0Text = 'Mira Solis arrived at the harbor pier at dawn.';
    const ch1Text = 'Corbin Vane revealed the secret map in Chapter 2.';
    const prefix0Text = ch0Text;
    const prefix1Text = `${ch0Text}\n${ch1Text}`;

    const ch0Characters = [
      {
        id: 'char-mira',
        mainName: 'Mira Solis',
        aliases: [],
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 10,
        mentionCount: 1,
        firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
        lastAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1' },
      },
    ];
    const ch1Characters = [
      ...ch0Characters,
      {
        id: 'char-corbin',
        mainName: 'Corbin Vane',
        aliases: [],
        firstAppearanceOffset: ch0Text.length + 1,
        lastAppearanceOffset: ch0Text.length + 12,
        mentionCount: 1,
        firstAppearance: { sectionIndex: 1, characterOffset: 0, sectionTitle: 'Chapter 2' },
        lastAppearance: { sectionIndex: 1, characterOffset: 11, sectionTitle: 'Chapter 2' },
      },
    ];

    const ch0Timeline = {
      chapters: [
        {
          sectionIndex: 0,
          sectionTitle: 'Chapter 1',
          firstAppearances: [
            {
              characterId: 'char-mira',
              name: 'Mira Solis',
              passage: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
            },
          ],
          mainSpeakers: [],
          events: [
            {
              text: ch0Text,
              passage: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
            },
          ],
        },
      ],
    };
    const ch1Timeline = {
      chapters: [
        ...ch0Timeline.chapters,
        {
          sectionIndex: 1,
          sectionTitle: 'Chapter 2',
          firstAppearances: [
            {
              characterId: 'char-corbin',
              name: 'Corbin Vane',
              passage: { sectionIndex: 1, characterOffset: 0, sectionTitle: 'Chapter 2' },
            },
          ],
          mainSpeakers: [],
          events: [
            {
              text: ch1Text,
              passage: { sectionIndex: 1, characterOffset: 0, sectionTitle: 'Chapter 2' },
            },
          ],
        },
      ],
    };

    const workerPostMessage = vi.fn();
    class FakeWorker {
      private listeners = new Map<string, Array<(event: { data: unknown }) => void>>();
      addEventListener = vi.fn((type: string, listener: (event: { data: unknown }) => void) => {
        const list = this.listeners.get(type) ?? [];
        list.push(listener);
        this.listeners.set(type, list);
      });
      postMessage = vi.fn((payload: { requestId: number; prefixSections?: readonly string[] }) => {
        workerPostMessage(payload);
        const isCh0Only = (payload.prefixSections?.length ?? 0) === 1;
        const messageListeners = this.listeners.get('message') ?? [];
        for (const listener of messageListeners) {
          listener({
            data: {
              requestId: payload.requestId,
              result: { characters: [], mentions: [], relations: [] },
              characters: isCh0Only ? ch0Characters : ch1Characters,
              familyTree: { families: [] },
              timeline: isCh0Only ? ch0Timeline : ch1Timeline,
            },
          });
        }
      });
      terminate = vi.fn();
    }
    globalThis.Worker = FakeWorker as unknown as typeof Worker;

    try {
      let currentPos = {
        sectionIndex: 1,
        sectionTitle: 'Chapter 2',
        characterOffset: ch1Text.length,
        sectionFraction: 1,
        atStart: false,
        atEnd: true,
      };
      const positionListeners: Array<(pos: typeof currentPos) => void> = [];

      const session = {
        metadata: { title: 'Harbor Watch', authors: ['Mira Solis'] },
        sections: [
          { index: 0, title: 'Chapter 1', href: 'ch1.xhtml' },
          { index: 1, title: 'Chapter 2', href: 'ch2.xhtml' },
        ],
        toc: [],
        sectionCount: 2,
        supportsLayoutSwitching: true,
        currentLayout: () => 'paginated' as const,
        typography: DEFAULT_READING_TYPOGRAPHY,
        currentPosition: () => currentPos,
        goToSection: vi.fn(async (idx: number) => {
          currentPos = {
            sectionIndex: idx,
            sectionTitle: idx === 0 ? 'Chapter 1' : 'Chapter 2',
            characterOffset: idx === 0 ? ch0Text.length : ch1Text.length,
            sectionFraction: 1,
            atStart: idx === 0,
            atEnd: idx === 1,
          };
          for (const listener of positionListeners) {
            listener(currentPos);
          }
          return currentPos;
        }),
        goToHref: vi.fn(async () => {
          currentPos = {
            sectionIndex: 0,
            sectionTitle: 'Chapter 1',
            characterOffset: ch0Text.length,
            sectionFraction: 1,
            atStart: true,
            atEnd: false,
          };
          return currentPos;
        }),
        nextSection: vi.fn(async () => null),
        prevSection: vi.fn(async () => null),
        nextPage: vi.fn(async () => null),
        prevPage: vi.fn(async () => null),
        setLayout: vi.fn(async () => {}),
        setTypography: vi.fn(),
        clearSearchHighlights: vi.fn(),
        setCharacterNames: vi.fn(),
        onPositionChange: vi.fn((listener: (pos: typeof currentPos) => void) => {
          positionListeners.push(listener);
          return () => {};
        }),
        onContentKeydown: vi.fn(() => () => {}),
        readPrefixText: vi.fn(async ({ sectionIndex }: { sectionIndex: number }) =>
          sectionIndex === 0
            ? { text: prefix0Text, sections: [ch0Text] }
            : { text: prefix1Text, sections: [ch0Text, ch1Text] },
        ),
        close: vi.fn(async () => {}),
      } as unknown as BookSession;

      const renderer: BookRenderer = {
        engineName: 'foliate-js',
        open: vi.fn(async () => session),
      };
      createBookRendererMock.mockReturnValue(renderer);

      // Chapter 2 has a full cached record with timeline; Chapter 1 has a partial cached record missing timeline
      const getStoryAnalysis = vi.fn(async (_bookId: string, sectionIndex: number, offset: number) => {
        if (sectionIndex === 1) {
          return {
            key: `book-back-nav:1:${offset}`,
            bookId: 'book-back-nav',
            sectionIndex: 1,
            characterOffset: offset,
            textLength: prefix1Text.length,
            analysisVersion: ANALYSIS_CACHE_VERSION,
            characters: ch1Characters,
            timeline: ch1Timeline,
            updatedAt: 2000,
          };
        }
        return {
          key: `book-back-nav:0:${offset}`,
          bookId: 'book-back-nav',
          sectionIndex: 0,
          characterOffset: offset,
          textLength: prefix0Text.length,
          analysisVersion: ANALYSIS_CACHE_VERSION,
          characters: ch0Characters,
          timeline: undefined,
          updatedAt: 1000,
        };
      });

      const bookMetadata = {
        id: 'book-back-nav',
        title: 'Harbor Watch',
        authors: ['Mira Solis'],
        fileName: 'harbor.epub',
        byteSize: 1024,
        addedAt: 1000,
        lastOpenedAt: 1000,
      };
      const store = {
        listBooks: vi.fn(async () => [bookMetadata]),
        getBook: vi.fn(async () => ({ metadata: bookMetadata, data: new ArrayBuffer(16) })),
        saveBook: vi.fn(),
        deleteBook: vi.fn(),
        touchBook: vi.fn(async () => {}),
        listBookmarks: vi.fn(async () => []),
        listHighlights: vi.fn(async () => []),
        listIllustrations: vi.fn(async () => []),
        getStoryAnalysis,
        saveStoryAnalysis: vi.fn(async () => {}),
      } as unknown as LibraryStore;

      const positionStore = {
        reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
        getPosition: vi.fn(async () => ({
          bookId: 'book-back-nav',
          sectionIndex: 1,
          characterOffset: ch1Text.length,
          updatedAt: 2000,
        })),
        savePosition: vi.fn(async () => {}),
        setActiveBook: vi.fn(async () => {}),
        removeBookPosition: vi.fn(async () => {}),
      } as unknown as ReadingPositionStore;

      const { initKathaApp } = await import('./app-controller');
      initKathaApp({ store, positionStore });
      await vi.waitFor(() => {
        expect(capturedLibraryHandlers).toBeDefined();
      });

      capturedLibraryHandlers!.onReadBook('book-back-nav');
      await vi.waitFor(() => {
        expect(shownSessions.length).toBeGreaterThan(0);
      });

      // Open Who's Who at Chapter 2 -> cache hit with both Chapter 1 & Chapter 2
      whosWhoOpenState = true;
      capturedReaderHandlers!.onWhosWhoOpen?.();
      await vi.waitFor(() => {
        expect(whosWhoPanelMock.setTimeline).toHaveBeenCalledWith(ch1Timeline);
      });
      expect(workerPostMessage).not.toHaveBeenCalled();

      // Jump backward to Chapter 1 whose cached entry omits timeline -> must recompute and replace timeline
      whosWhoPanelMock.setTimeline.mockClear();
      capturedReaderHandlers!.onSelectTocItem({ label: 'Chapter 1', href: 'ch1.xhtml', subitems: [] });

      await vi.waitFor(() => {
        expect(workerPostMessage).toHaveBeenCalledTimes(1);
        expect(whosWhoPanelMock.setTimeline).toHaveBeenCalledWith(ch0Timeline);
      });
      const lastTimelineArg = whosWhoPanelMock.setTimeline.mock.calls.at(-1)?.[0] as {
        chapters: readonly { sectionIndex: number }[];
      };
      expect(lastTimelineArg.chapters.map((c) => c.sectionIndex)).toEqual([0]);
    } finally {
      globalThis.Worker = originalWorker;
    }
  });

  it('aborts in-flight AI analysis and blocks stale cache writes on disable or key removal even when Who’s who is closed', async () => {
    setupControllerDom();
    whosWhoOpenState = true;
    whosWhoPanelMock.setAiStatus.mockClear();
    whosWhoPanelMock.setCharacters.mockClear();

    const ch0Text = 'Clara Vance waited by the harbor pier. "Stay alert," said Clara Vance.';
    const session = {
      metadata: { title: 'Harbor Watch', authors: ['Mira Solis'] },
      sections: [{ index: 0, title: 'Chapter 1', href: 'ch1.xhtml' }],
      toc: [],
      sectionCount: 1,
      supportsLayoutSwitching: true,
      currentLayout: () => 'paginated' as const,
      typography: DEFAULT_READING_TYPOGRAPHY,
      currentPosition: () => ({ sectionIndex: 0, characterOffset: ch0Text.length }),
      goToSection: vi.fn(async () => ({ sectionIndex: 0, characterOffset: ch0Text.length })),
      goToHref: vi.fn(async () => null),
      nextSection: vi.fn(async () => null),
      prevSection: vi.fn(async () => null),
      nextPage: vi.fn(async () => null),
      prevPage: vi.fn(async () => null),
      setLayout: vi.fn(async () => {}),
      setTypography: vi.fn(),
      clearSearchHighlights: vi.fn(),
      setCharacterNames: vi.fn(),
      onPositionChange: vi.fn(() => () => {}),
      onContentKeydown: vi.fn(() => () => {}),
      readPrefixText: vi.fn(async () => ({ text: ch0Text, sections: [ch0Text] })),
      close: vi.fn(async () => {}),
    } as unknown as BookSession;

    createBookRendererMock.mockImplementation((opts) => {
      capturedRendererOptions = opts;
      return {
        engineName: 'mock',
        open: vi.fn(async () => session),
      } as BookRenderer;
    });

    let savedAiSettings: StoredAiSettings | null = {
      key: 'ai',
      enabled: true,
      provider: 'anthropic',
      apiKey: 'test-key-abort-1234',
      model: 'claude-3-5-haiku-latest',
      updatedAt: 1,
    };

    const saveAiChapterCache = vi.fn(async (input) => ({
      key: `ai-chapter:${input.bookId}:${input.sectionIndex}:${input.configTag ?? ''}`,
      recordKind: 'ai-chapter' as const,
      ...input,
      updatedAt: 1,
    }));

    const store = {
      listBooks: vi.fn(async () => [
        {
          id: 'book-abort',
          title: 'Harbor Watch',
          authors: ['Mira Solis'],
          fileName: 'harbor.epub',
          byteSize: 1024,
          addedAt: 1,
          lastOpenedAt: 1,
        },
      ]),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'book-abort',
          title: 'Harbor Watch',
          authors: ['Mira Solis'],
          fileName: 'harbor.epub',
          byteSize: 1024,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(16),
      })),
      touchBook: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => []),
      getAiSettings: vi.fn(async () => savedAiSettings),
      saveAiSettings: vi.fn(async (input) => {
        savedAiSettings = {
          key: 'ai',
          enabled: input.enabled,
          provider: input.provider,
          apiKey: input.apiKey ?? savedAiSettings?.apiKey ?? null,
          model: input.model ?? savedAiSettings?.model ?? 'claude-3-5-haiku-latest',
          updatedAt: Date.now(),
        };
        return savedAiSettings;
      }),
      clearAiSettings: vi.fn(async () => {
        savedAiSettings = null;
      }),
      getAiChapterCache: vi.fn(async () => null),
      saveAiChapterCache,
      getAiCorrections: vi.fn(async () => null),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    const deferredCalls: Array<{
      signal: AbortSignal | undefined;
      resolve: (value: AiStoryAnalysisResponse) => void;
      reject: (reason?: unknown) => void;
    }> = [];

    const suggestStoryAnalysis = vi.fn(
      (_request: AiStoryAnalysisRequest, opts?: AiProviderRequestOptions) =>
        new Promise<AiStoryAnalysisResponse>((resolve, reject) => {
          deferredCalls.push({ signal: opts?.signal, resolve, reject });
        }),
    );

    const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: true },
    });

    try {
      initKathaApp({
        store,
        positionStore,
        aiProviderFactory: () => ({
          id: savedAiSettings?.provider ?? 'anthropic',
          displayName: 'Mock AI',
          suggestStoryAnalysis,
        }),
      });
      await vi.waitFor(() => {
        expect(capturedLibraryHandlers).toBeDefined();
      });

      capturedLibraryHandlers!.onReadBook('book-abort');
      await vi.waitFor(() => {
        expect(shownSessions.length).toBeGreaterThan(0);
      });

      // Start AI analysis, then close Who's who before it finishes
      capturedReaderHandlers!.onWhosWhoOpen?.();
      await vi.waitFor(() => {
        expect(deferredCalls.length).toBe(1);
      });
      whosWhoOpenState = false;
      whosWhoPanelMock.setCharacters.mockClear();

      // 1. Turn AI off while panel is closed -> aborts request and invalidates token
      await capturedReaderHandlers!.onToggleAiEnabled?.(false);
      expect(deferredCalls[0]!.signal?.aborted).toBe(true);

      // Even if the stale provider resolves after abort, it must not write cache, increment count, or update characters
      deferredCalls[0]!.resolve({
        provider: 'anthropic',
        model: 'claude-3-5-haiku-latest',
        source: 'ai',
        speakerSuggestions: [],
        characterSuggestions: [
          { characterId: 'ai-stale', mainName: 'Stale AI Character', descriptionSoFar: 'Should not appear.' },
        ],
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(saveAiChapterCache).not.toHaveBeenCalled();
      expect(whosWhoPanelMock.setCharacters).not.toHaveBeenCalled();
      expect(whosWhoPanelMock.setAiStatus).toHaveBeenLastCalledWith({
        enabled: false,
        requestCount: 0,
        fallback: 'none',
        hasEarlierAiNotes: false,
      });

      // 2. Re-enable AI, start another in-flight request, close panel, and remove API key
      await capturedReaderHandlers!.onToggleAiEnabled?.(true);
      whosWhoOpenState = true;
      capturedReaderHandlers!.onWhosWhoOpen?.();
      await vi.waitFor(() => {
        expect(deferredCalls.length).toBe(2);
      });
      whosWhoOpenState = false;
      whosWhoPanelMock.setCharacters.mockClear();

      await capturedReaderHandlers!.onRemoveAiKey?.();
      expect(deferredCalls[1]!.signal?.aborted).toBe(true);

      // Rejecting with TextAiProviderError('ABORTED') must return early without setting fallback
      deferredCalls[1]!.reject(new TextAiProviderError('ABORTED', 'Request cancelled.', { provider: 'anthropic' }));
      await new Promise((r) => setTimeout(r, 20));
      expect(saveAiChapterCache).not.toHaveBeenCalled();
      expect(whosWhoPanelMock.setCharacters).not.toHaveBeenCalled();
      expect(whosWhoPanelMock.setAiStatus).toHaveBeenLastCalledWith({
        enabled: false,
        requestCount: 0,
        fallback: 'none',
        hasEarlierAiNotes: false,
      });
    } finally {
      if (originalNavigatorDescriptor) {
        Object.defineProperty(globalThis, 'navigator', originalNavigatorDescriptor);
      } else {
        delete (globalThis as { navigator?: unknown }).navigator;
      }
    }
  });

  it('maps TextAiProviderError BAD_KEY, RATE_LIMIT, OFFLINE, and ABORTED codes and clears fallback state on settings changes', async () => {
    setupControllerDom();
    whosWhoOpenState = true;
    whosWhoPanelMock.setAiStatus.mockClear();

    const ch0Text = 'Clara Vance waited by the harbor pier. "Stay alert," said Clara Vance.';
    const ch1Text = 'Inspector Hale stepped onto the dock. "Good evening," said Inspector Hale.';
    let currentSectionIndex = 0;
    const getPos = (idx: number): BookPosition => ({
      sectionIndex: idx,
      characterOffset: idx === 0 ? ch0Text.length : ch1Text.length,
    });

    const session = {
      metadata: { title: 'Harbor Watch', authors: ['Mira Solis'] },
      sections: [
        { index: 0, title: 'Chapter 1', href: 'ch1.xhtml' },
        { index: 1, title: 'Chapter 2', href: 'ch2.xhtml' },
      ],
      toc: [],
      sectionCount: 2,
      supportsLayoutSwitching: true,
      currentLayout: () => 'paginated' as const,
      typography: DEFAULT_READING_TYPOGRAPHY,
      currentPosition: () => getPos(currentSectionIndex),
      goToSection: vi.fn(async (idx: number) => getPos(idx)),
      goToHref: vi.fn(async () => null),
      nextSection: vi.fn(async () => null),
      prevSection: vi.fn(async () => null),
      nextPage: vi.fn(async () => null),
      prevPage: vi.fn(async () => null),
      setLayout: vi.fn(async () => {}),
      setTypography: vi.fn(),
      clearSearchHighlights: vi.fn(),
      setCharacterNames: vi.fn(),
      onPositionChange: vi.fn(() => () => {}),
      onContentKeydown: vi.fn(() => () => {}),
      readPrefixText: vi.fn(async (pos: { sectionIndex: number }) =>
        pos.sectionIndex === 0
          ? { text: ch0Text, sections: [ch0Text] }
          : { text: `${ch0Text}\n${ch1Text}`, sections: [ch0Text, ch1Text] },
      ),
      close: vi.fn(async () => {}),
    } as unknown as BookSession;

    createBookRendererMock.mockImplementation((opts) => {
      capturedRendererOptions = opts;
      return {
        engineName: 'mock',
        open: vi.fn(async () => session),
      } as BookRenderer;
    });

    let savedAiSettings: StoredAiSettings | null = {
      key: 'ai',
      enabled: true,
      provider: 'anthropic',
      apiKey: 'test-key-mapping-1234',
      model: 'claude-3-5-haiku-latest',
      updatedAt: 1,
    };

    const store = {
      listBooks: vi.fn(async () => [
        {
          id: 'book-err-map',
          title: 'Harbor Watch',
          authors: ['Mira Solis'],
          fileName: 'harbor.epub',
          byteSize: 1024,
          addedAt: 1,
          lastOpenedAt: 1,
        },
      ]),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'book-err-map',
          title: 'Harbor Watch',
          authors: ['Mira Solis'],
          fileName: 'harbor.epub',
          byteSize: 1024,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(16),
      })),
      touchBook: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => []),
      getAiSettings: vi.fn(async () => savedAiSettings),
      saveAiSettings: vi.fn(async (input) => {
        savedAiSettings = {
          ...(savedAiSettings ?? { key: 'ai' as const }),
          enabled: input.enabled,
          provider: input.provider,
          apiKey: input.apiKey === undefined ? (savedAiSettings?.apiKey ?? null) : input.apiKey,
          model: input.model ?? savedAiSettings?.model ?? 'claude-3-5-haiku-latest',
          ...(input.localHost ? { localHost: input.localHost } : {}),
          ...(input.localPort ? { localPort: input.localPort } : {}),
          ...(input.customBaseUrl ? { customBaseUrl: input.customBaseUrl } : {}),
          updatedAt: Date.now(),
        };
        return savedAiSettings;
      }),
      clearAiSettings: vi.fn(async () => {
        savedAiSettings = null;
      }),
      getAiChapterCache: vi.fn(async () => null),
      saveAiChapterCache: vi.fn(async (input) => ({
        key: `ai-chapter:${input.bookId}:${input.sectionIndex}:${input.configTag ?? ''}`,
        recordKind: 'ai-chapter' as const,
        ...input,
        updatedAt: 1,
      })),
      getAiCorrections: vi.fn(async () => null),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    let nextError: Error | null = null;
    const suggestStoryAnalysis = vi.fn(async (request: AiStoryAnalysisRequest) => {
      if (nextError) {
        throw nextError;
      }
      const clara = request.ruleBasedCharacters.find((c) => c.mainName.includes('Clara'));
      return {
        provider: savedAiSettings?.provider ?? 'anthropic',
        model: savedAiSettings?.model ?? 'claude-3-5-haiku-latest',
        source: 'ai' as const,
        speakerSuggestions: [],
        characterSuggestions: clara
          ? [{ characterId: clara.id, mainName: clara.mainName, descriptionSoFar: 'Waited by the harbor pier.' }]
          : [],
      };
    });

    const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: true },
    });

    try {
      initKathaApp({
        store,
        positionStore,
        aiProviderFactory: () => ({
          id: savedAiSettings?.provider ?? 'anthropic',
          displayName: 'Mock AI',
          suggestStoryAnalysis,
        }),
      });
      await vi.waitFor(() => {
        expect(capturedLibraryHandlers).toBeDefined();
      });

      capturedLibraryHandlers!.onReadBook('book-err-map');
      await vi.waitFor(() => {
        expect(shownSessions.length).toBeGreaterThan(0);
      });

      // Chapter 0 succeeds so earlier chapter notes exist
      capturedReaderHandlers!.onWhosWhoOpen?.();
      await vi.waitFor(() => {
        expect(suggestStoryAnalysis).toHaveBeenCalledTimes(1);
      });

      // 1. BAD_KEY maps to 'bad_key' with hasEarlierAiNotes: true
      nextError = new TextAiProviderError('BAD_KEY', 'Rejected key test-key-mapping-1234', {
        provider: 'anthropic',
        status: 401,
      });
      currentSectionIndex = 1;
      capturedRendererOptions?.onPositionChange?.(getPos(1));
      await vi.waitFor(() => {
        expect(whosWhoPanelMock.setAiStatus).toHaveBeenLastCalledWith({
          enabled: true,
          requestCount: 1,
          fallback: 'bad_key',
          hasEarlierAiNotes: true,
        });
      });

      // 2. Selecting a model clears stale fallback before refresh
      whosWhoOpenState = false;
      whosWhoPanelMock.setAiStatus.mockClear();
      await capturedReaderHandlers!.onSelectAiModel?.('claude-sonnet-4-5-20250929');
      expect(whosWhoPanelMock.setAiStatus).toHaveBeenLastCalledWith({
        enabled: true,
        requestCount: 1,
        fallback: 'none',
        hasEarlierAiNotes: false,
      });

      // 3. RATE_LIMIT maps to 'rate_limit'
      nextError = new TextAiProviderError('RATE_LIMIT', '429 Too Many Requests', {
        provider: 'anthropic',
        status: 429,
      });
      whosWhoOpenState = true;
      capturedReaderHandlers!.onWhosWhoOpen?.();
      await vi.waitFor(() => {
        expect(whosWhoPanelMock.setAiStatus).toHaveBeenLastCalledWith({
          enabled: true,
          requestCount: 1,
          fallback: 'rate_limit',
          hasEarlierAiNotes: false,
        });
      });

      // 4. Changing local AI config, provider, custom URL, toggle, and key removal all clear fallback
      whosWhoOpenState = false;
      await capturedReaderHandlers!.onSelectAiProvider?.('local');
      expect(whosWhoPanelMock.setAiStatus).toHaveBeenLastCalledWith({
        enabled: true,
        requestCount: 1,
        fallback: 'none',
        hasEarlierAiNotes: false,
      });

      // Trigger OFFLINE via TextAiProviderError('OFFLINE') and verify local config change clears it
      nextError = new TextAiProviderError('OFFLINE', 'Connection refused', { provider: 'local' });
      whosWhoOpenState = true;
      capturedReaderHandlers!.onWhosWhoOpen?.();
      await vi.waitFor(() => {
        expect(whosWhoPanelMock.setAiStatus).toHaveBeenLastCalledWith({
          enabled: true,
          requestCount: 1,
          fallback: 'offline',
          hasEarlierAiNotes: false,
        });
      });

      whosWhoOpenState = false;
      await capturedReaderHandlers!.onChangeLocalAiConfig?.({ host: '127.0.0.1', port: 1234 });
      expect(whosWhoPanelMock.setAiStatus).toHaveBeenLastCalledWith({
        enabled: true,
        requestCount: 1,
        fallback: 'none',
        hasEarlierAiNotes: false,
      });

      // Trigger RATE_LIMIT again and verify onSaveCustomAiUrl clears it
      nextError = new TextAiProviderError('RATE_LIMIT', 'Rate limited', { provider: 'local', status: 429 });
      whosWhoOpenState = true;
      capturedReaderHandlers!.onWhosWhoOpen?.();
      await vi.waitFor(() => {
        expect(whosWhoPanelMock.setAiStatus).toHaveBeenLastCalledWith({
          enabled: true,
          requestCount: 1,
          fallback: 'rate_limit',
          hasEarlierAiNotes: false,
        });
      });

      whosWhoOpenState = false;
      await capturedReaderHandlers!.onSaveCustomAiUrl?.('https://custom-ai.example/v1');
      expect(whosWhoPanelMock.setAiStatus).toHaveBeenLastCalledWith({
        enabled: false,
        requestCount: 1,
        fallback: 'none',
        hasEarlierAiNotes: false,
      });
    } finally {
      if (originalNavigatorDescriptor) {
        Object.defineProperty(globalThis, 'navigator', originalNavigatorDescriptor);
      } else {
        delete (globalThis as { navigator?: unknown }).navigator;
      }
    }
  });

  it('keeps coalesced inFlightWhosWhoPromise when an earlier superseded run with the same positionKey finishes', async () => {
    setupControllerDom();
    whosWhoOpenState = true;

    const ch0Text = 'Clara Vance waited by the harbor pier. "Stay alert," said Clara Vance.';
    const session = {
      metadata: { title: 'Harbor Watch', authors: ['Mira Solis'] },
      sections: [{ index: 0, title: 'Chapter 1', href: 'ch1.xhtml' }],
      toc: [],
      sectionCount: 1,
      supportsLayoutSwitching: true,
      currentLayout: () => 'paginated' as const,
      typography: DEFAULT_READING_TYPOGRAPHY,
      currentPosition: () => ({ sectionIndex: 0, characterOffset: ch0Text.length }),
      goToSection: vi.fn(async () => ({ sectionIndex: 0, characterOffset: ch0Text.length })),
      goToHref: vi.fn(async () => null),
      nextSection: vi.fn(async () => null),
      prevSection: vi.fn(async () => null),
      nextPage: vi.fn(async () => null),
      prevPage: vi.fn(async () => null),
      setLayout: vi.fn(async () => {}),
      setTypography: vi.fn(),
      clearSearchHighlights: vi.fn(),
      setCharacterNames: vi.fn(),
      onPositionChange: vi.fn(() => () => {}),
      onContentKeydown: vi.fn(() => () => {}),
      readPrefixText: vi.fn(async () => ({ text: ch0Text, sections: [ch0Text] })),
      close: vi.fn(async () => {}),
    } as unknown as BookSession;

    createBookRendererMock.mockImplementation((opts) => {
      capturedRendererOptions = opts;
      return {
        engineName: 'mock',
        open: vi.fn(async () => session),
      } as BookRenderer;
    });

    let savedAiSettings: StoredAiSettings = {
      key: 'ai',
      enabled: true,
      provider: 'anthropic',
      apiKey: 'test-key-coalesce-1234',
      model: 'claude-3-5-haiku-latest',
      updatedAt: 1,
    };

    const store = {
      listBooks: vi.fn(async () => [
        {
          id: 'book-coalesce',
          title: 'Harbor Watch',
          authors: ['Mira Solis'],
          fileName: 'harbor.epub',
          byteSize: 1024,
          addedAt: 1,
          lastOpenedAt: 1,
        },
      ]),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'book-coalesce',
          title: 'Harbor Watch',
          authors: ['Mira Solis'],
          fileName: 'harbor.epub',
          byteSize: 1024,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(16),
      })),
      touchBook: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => []),
      getAiSettings: vi.fn(async () => savedAiSettings),
      saveAiSettings: vi.fn(async (input) => {
        savedAiSettings = {
          ...savedAiSettings,
          enabled: input.enabled,
          provider: input.provider,
          apiKey: input.apiKey ?? savedAiSettings.apiKey,
          model: input.model ?? savedAiSettings.model,
          updatedAt: Date.now(),
        };
        return savedAiSettings;
      }),
      getAiChapterCache: vi.fn(async () => null),
      saveAiChapterCache: vi.fn(async (input) => ({
        key: `ai-chapter:${input.bookId}:${input.sectionIndex}:${input.configTag ?? ''}`,
        recordKind: 'ai-chapter' as const,
        ...input,
        updatedAt: 1,
      })),
      getAiCorrections: vi.fn(async () => null),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    const deferredCalls: Array<{
      resolve: (value: AiStoryAnalysisResponse) => void;
    }> = [];
    const suggestStoryAnalysis = vi.fn(
      () =>
        new Promise<AiStoryAnalysisResponse>((resolve) => {
          deferredCalls.push({ resolve });
        }),
    );

    const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: true },
    });

    try {
      initKathaApp({
        store,
        positionStore,
        aiProviderFactory: () => ({
          id: savedAiSettings.provider,
          displayName: 'Mock AI',
          suggestStoryAnalysis,
        }),
      });
      await vi.waitFor(() => {
        expect(capturedLibraryHandlers).toBeDefined();
      });

      capturedLibraryHandlers!.onReadBook('book-coalesce');
      await vi.waitFor(() => {
        expect(shownSessions.length).toBeGreaterThan(0);
      });

      // Run 1 starts for positionKey with ai=anthropic:claude-3-5-haiku-latest
      capturedReaderHandlers!.onWhosWhoOpen?.();
      await vi.waitFor(() => {
        expect(deferredCalls.length).toBe(1);
      });

      // Disable AI (panel closed so no off-run starts), then immediately re-enable with panel open -> Run 2 starts for the SAME positionKey
      whosWhoOpenState = false;
      await capturedReaderHandlers!.onToggleAiEnabled?.(false);
      whosWhoOpenState = true;
      await capturedReaderHandlers!.onToggleAiEnabled?.(true);
      await vi.waitFor(() => {
        expect(deferredCalls.length).toBe(2);
      });

      // Now Run 1 resolves and runs its finally block — it must NOT clear Run 2's inFlightWhosWhoPromise
      deferredCalls[0]!.resolve({
        provider: 'anthropic',
        model: 'claude-3-5-haiku-latest',
        source: 'ai',
        speakerSuggestions: [],
        characterSuggestions: [],
      });
      await new Promise((r) => setTimeout(r, 20));

      // Re-opening Who's who for the same position must coalesce onto Run 2 rather than starting Run 3
      capturedReaderHandlers!.onWhosWhoOpen?.();
      await new Promise((r) => setTimeout(r, 20));
      expect(suggestStoryAnalysis).toHaveBeenCalledTimes(2);

      // Clean up Run 2
      deferredCalls[1]!.resolve({
        provider: 'anthropic',
        model: 'claude-3-5-haiku-latest',
        source: 'ai',
        speakerSuggestions: [],
        characterSuggestions: [],
      });
      await vi.waitFor(() => {
        expect(whosWhoPanelMock.setAiStatus).toHaveBeenLastCalledWith({
          enabled: true,
          requestCount: 1,
          fallback: 'none',
          hasEarlierAiNotes: false,
        });
      });
    } finally {
      if (originalNavigatorDescriptor) {
        Object.defineProperty(globalThis, 'navigator', originalNavigatorDescriptor);
      } else {
        delete (globalThis as { navigator?: unknown }).navigator;
      }
    }
  });

  it('clears aiChapterMemoryCache on closeActiveSession and evicts oldest entries beyond MAX_ANALYSIS_CACHE_ENTRIES_PER_BOOK', async () => {
    setupControllerDom();
    whosWhoOpenState = true;
    whosWhoPanelMock.setCharacters.mockClear();
    whosWhoPanelMock.setAiStatus.mockClear();

    const totalChapters = 25;
    let currentSectionIndex = 0;
    const chapterTexts = Array.from(
      { length: totalChapters },
      (_, idx) => `Chapter ${idx + 1}. Clara Vance walked along Pier ${idx + 1} with Captain Hale.`,
    );

    const getPositionForSection = (sectionIndex: number): BookPosition => ({
      sectionIndex,
      characterOffset: chapterTexts[sectionIndex]!.length,
    });

    const session = {
      metadata: {
        title: 'Long Voyage',
        authors: ['Author'],
      },
      sections: chapterTexts.map((_, idx) => ({
        index: idx,
        title: `Chapter ${idx + 1}`,
        href: `ch${idx + 1}.xhtml`,
      })),
      toc: [],
      sectionCount: totalChapters,
      supportsLayoutSwitching: true,
      currentLayout: () => 'paginated' as const,
      typography: DEFAULT_READING_TYPOGRAPHY,
      currentPosition: () => getPositionForSection(currentSectionIndex),
      goToSection: vi.fn(async (idx: number) => {
        currentSectionIndex = idx;
        return getPositionForSection(idx);
      }),
      goToHref: vi.fn(async () => null),
      nextSection: vi.fn(async () => null),
      prevSection: vi.fn(async () => null),
      nextPage: vi.fn(async () => null),
      prevPage: vi.fn(async () => null),
      setLayout: vi.fn(async () => {}),
      setTypography: vi.fn(),
      clearSearchHighlights: vi.fn(),
      setCharacterNames: vi.fn(),
      onPositionChange: vi.fn(() => () => {}),
      onContentKeydown: vi.fn(() => () => {}),
      readPrefixText: vi.fn(async (pos: { sectionIndex: number }) => ({
        text: chapterTexts[pos.sectionIndex]!,
        sections: Array.from({ length: pos.sectionIndex + 1 }, (_, i) =>
          i === pos.sectionIndex ? chapterTexts[i]! : '',
        ),
      })),
      close: vi.fn(async () => {}),
    } as unknown as BookSession;

    createBookRendererMock.mockImplementation((opts) => {
      capturedRendererOptions = opts;
      return {
        engineName: 'mock',
        open: vi.fn(async () => session),
      } as BookRenderer;
    });

    const bookMeta = {
      id: 'book-cache-cap',
      title: 'Long Voyage',
      authors: ['Author'],
      byteSize: 16,
      fileName: 'voyage.epub',
      addedAt: 1,
      lastOpenedAt: 1,
    };

    const store = {
      listBooks: vi.fn(async () => [bookMeta]),
      getBook: vi.fn(async () => ({
        metadata: bookMeta,
        data: new ArrayBuffer(16),
      })),
      touchBook: vi.fn(async () => {}),
      saveBook: vi.fn(async () => bookMeta),
      deleteBook: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => []),
      getAiSettings: vi.fn(async () => ({
        key: 'ai' as const,
        enabled: true,
        provider: 'anthropic' as const,
        apiKey: 'test-key-cap',
        model: 'claude-3-5-haiku-latest',
        updatedAt: 1,
      })),
      // Return null from IDB cache so hits can only come from aiChapterMemoryCache
      getAiChapterCache: vi.fn(async () => null),
      saveAiChapterCache: vi.fn(async (input) => ({
        key: `ai-chapter:${input.bookId}:${input.sectionIndex}:${input.configTag ?? ''}`,
        recordKind: 'ai-chapter' as const,
        ...input,
        updatedAt: 1,
      })),
      getAiCorrections: vi.fn(async () => null),
      saveAiCorrections: vi.fn(async (input) => ({
        key: `ai-corrections:${input.bookId}`,
        recordKind: 'ai-corrections' as const,
        ...input,
        updatedAt: 2,
      })),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    const suggestStoryAnalysis = vi.fn(async () => ({
      provider: 'anthropic' as const,
      model: 'claude-3-5-haiku-latest',
      source: 'ai' as const,
      speakerSuggestions: [],
      characterSuggestions: [],
    }));

    initKathaApp({
      store,
      positionStore,
      aiProviderFactory: () => ({
        id: 'anthropic',
        displayName: 'Mock Anthropic',
        suggestStoryAnalysis,
      }),
    });
    await vi.waitFor(() => {
      expect(capturedLibraryHandlers).toBeDefined();
    });

    capturedLibraryHandlers!.onReadBook('book-cache-cap');
    await vi.waitFor(() => {
      expect(shownSessions.length).toBe(1);
    });
    capturedReaderHandlers!.onWhosWhoOpen?.();

    // Populate 25 distinct chapters (0..24), exceeding MAX_ANALYSIS_CACHE_ENTRIES_PER_BOOK (24)
    for (let idx = 0; idx < totalChapters; idx += 1) {
      if (idx > 0) {
        currentSectionIndex = idx;
        capturedRendererOptions?.onPositionChange?.({
          sectionIndex: idx,
          characterOffset: chapterTexts[idx]!.length,
        });
      }
      await vi.waitFor(() => {
        expect(suggestStoryAnalysis).toHaveBeenCalledTimes(idx + 1);
      });
    }

    // Chapter 0 was evicted as the oldest entry when chapter 24 was inserted -> re-visiting chapter 0 calls AI again
    currentSectionIndex = 0;
    capturedRendererOptions?.onPositionChange?.({
      sectionIndex: 0,
      characterOffset: chapterTexts[0]!.length,
    });
    await vi.waitFor(() => {
      expect(suggestStoryAnalysis).toHaveBeenCalledTimes(totalChapters + 1);
    });

    // Returning to library calls closeActiveSession(), clearing aiChapterMemoryCache
    capturedReaderHandlers!.onBackToLibrary();
    await vi.waitFor(() => {
      expect(session.close).toHaveBeenCalledTimes(1);
    });

    // Re-opening the same book at chapter 0 must not hit stale aiChapterMemoryCache
    currentSectionIndex = 0;
    capturedLibraryHandlers!.onReadBook('book-cache-cap');
    await vi.waitFor(() => {
      expect(shownSessions.length).toBe(2);
    });
    capturedReaderHandlers!.onWhosWhoOpen?.();
    await vi.waitFor(() => {
      expect(suggestStoryAnalysis).toHaveBeenCalledTimes(totalChapters + 2);
    });
  });

  it('filters saved illustrations by reading position on open and navigation without deleting stored records', async () => {
    setupControllerDom();
    setSavedIllustrationsMock.mockReset();

    const makeIllustration = (
      id: string,
      sectionIndex: number,
      sectionTitle: string,
      characterOffset: number,
    ) => ({
      id,
      bookId: 'ill-pos-book',
      sectionIndex,
      sectionTitle,
      characterOffset,
      altText: `Illustration ${id}`,
      passage: `Passage for ${id}`,
      promptUsed: `Prompt for ${id}`,
      provider: 'openai' as const,
      model: 'gpt-image-1',
      source: 'ai' as const,
      mimeType: 'image/png' as const,
      imageData: new Uint8Array([1, 2, 3, 4]).buffer,
      createdAt: 1000,
    });

    const ch1Early = makeIllustration('ill-ch1-early', 0, 'Chapter 1', 40);
    const ch1Late = makeIllustration('ill-ch1-late', 0, 'Chapter 1', 180);
    const ch2Scene = makeIllustration('ill-ch2-scene', 1, 'Chapter 2', 10);
    const allIllustrations = [ch1Early, ch1Late, ch2Scene];

    let currentPosition: BookPosition = {
      sectionIndex: 0,
      characterOffset: 50,
      visibleEndOffset: 100,
    };

    const session = {
      metadata: { title: 'Harbor Watch', authors: ['Mira Solis'], language: 'en' },
      sections: [
        { index: 0, href: 'ch1.xhtml', title: 'Chapter 1' },
        { index: 1, href: 'ch2.xhtml', title: 'Chapter 2' },
      ],
      toc: [
        { label: 'Chapter 1', href: 'ch1.xhtml', subitems: [] },
        { label: 'Chapter 2', href: 'ch2.xhtml', subitems: [] },
      ],
      supportsLayoutSwitching: true,
      currentLayout: () => 'paginated' as const,
      currentPosition: () => currentPosition,
      readPrefixText: vi.fn(async () => ({ position: currentPosition, sections: [], text: 'Harbor text.' })),
      goToSection: vi.fn(async () => {}),
      goToHref: vi.fn(async () => {}),
      next: vi.fn(async () => {}),
      prev: vi.fn(async () => {}),
      setLayout: vi.fn(async () => {}),
      setTypography: vi.fn(),
      setTheme: vi.fn(),
      search: vi.fn(async () => []),
      clearSearchHighlights: vi.fn(),
      close: vi.fn(async () => {}),
    } as unknown as BookSession;

    createBookRendererMock.mockImplementation((opts) => {
      capturedRendererOptions = opts;
      return {
        engineName: 'mock',
        open: vi.fn(async () => session),
      } as BookRenderer;
    });

    const deleteIllustration = vi.fn(async () => {});
    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'ill-pos-book',
          title: 'Harbor Watch',
          authors: ['Mira Solis'],
          fileName: 'harbor.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(8),
      })),
      saveBook: vi.fn(async () => ({
        id: 'ill-pos-book',
        title: 'Harbor Watch',
        authors: ['Mira Solis'],
        fileName: 'harbor.epub',
        byteSize: 100,
        addedAt: 1,
        lastOpenedAt: 1,
      })),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(),
      listBookmarks: vi.fn(async () => []),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => allIllustrations),
      deleteIllustration,
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    await vi.waitFor(() => {
      expect(capturedLibraryHandlers).toBeDefined();
    });

    // 1. Opening stored book at Chapter 1 (cutoff 100) shows only ch1Early
    capturedLibraryHandlers!.onReadBook('ill-pos-book');
    await vi.waitFor(() => {
      expect(setSavedIllustrationsMock).toHaveBeenCalledWith([ch1Early]);
    });

    // 2. Advancing within Chapter 1 to visibleEndOffset 200 reveals ch1Late while keeping ch2Scene hidden
    setSavedIllustrationsMock.mockClear();
    currentPosition = { sectionIndex: 0, characterOffset: 120, visibleEndOffset: 200 };
    capturedRendererOptions?.onPositionChange?.(currentPosition);
    expect(setSavedIllustrationsMock).toHaveBeenLastCalledWith([ch1Early, ch1Late]);

    // 3. Advancing to Chapter 2 reveals ch2Scene
    setSavedIllustrationsMock.mockClear();
    currentPosition = { sectionIndex: 1, characterOffset: 25 };
    capturedRendererOptions?.onPositionChange?.(currentPosition);
    expect(setSavedIllustrationsMock).toHaveBeenLastCalledWith([ch1Early, ch1Late, ch2Scene]);

    // 4. Moving backward to Chapter 1 (cutoff 90) hides ch1Late and ch2Scene without deleting them from storage
    setSavedIllustrationsMock.mockClear();
    currentPosition = { sectionIndex: 0, characterOffset: 45, visibleEndOffset: 90 };
    capturedRendererOptions?.onPositionChange?.(currentPosition);
    expect(setSavedIllustrationsMock).toHaveBeenLastCalledWith([ch1Early]);
    expect(deleteIllustration).not.toHaveBeenCalled();

    // 5. Opening via file picker also filters loaded saved illustrations by current position
    setSavedIllustrationsMock.mockClear();
    currentPosition = { sectionIndex: 0, characterOffset: 50, visibleEndOffset: 100 };
    const fakeFile = {
      name: 'harbor.epub',
      arrayBuffer: vi.fn(async () => new ArrayBuffer(8)),
    } as unknown as File;
    capturedLibraryHandlers!.onFileSelected(fakeFile);
    await vi.waitFor(() => {
      expect(setSavedIllustrationsMock).toHaveBeenLastCalledWith([ch1Early]);
    });
  });

  it('closes open future illustration dialogs on backward navigation after re-filtering and restores focus politely', async () => {
    setupControllerDom();
    const callOrder: string[] = [];
    statusCalls.length = 0;
    closeIllustrationMock.mockReset().mockImplementation((opts?: { restoreFocus?: boolean }) => {
      callOrder.push(`close:${String(opts?.restoreFocus)}`);
    });
    setSavedIllustrationsMock.mockReset().mockImplementation((items: readonly { id: string }[]) => {
      callOrder.push(`setSaved:${items.map((item) => item.id).join(',')}`);
    });

    const ch1Illustration = {
      id: 'ill-ch1',
      bookId: 'ill-dialog-book',
      sectionIndex: 0,
      sectionTitle: 'Chapter 1',
      characterOffset: 20,
      altText: 'Chapter 1 pier scene',
      passage: 'A lantern glowed at the pier.',
      promptUsed: 'prompt 1',
      provider: 'openai' as const,
      model: 'gpt-image-1',
      source: 'ai' as const,
      mimeType: 'image/png' as const,
      imageData: new Uint8Array([1, 2, 3, 4]).buffer,
      createdAt: 1000,
    };
    const ch2Illustration = {
      ...ch1Illustration,
      id: 'ill-ch2',
      sectionIndex: 1,
      sectionTitle: 'Chapter 2',
      characterOffset: 15,
      altText: 'Chapter 2 mountain scene',
      passage: 'A volcano erupted inland.',
      createdAt: 2000,
    };

    let currentPosition: BookPosition = { sectionIndex: 1, characterOffset: 50 };
    const session = {
      metadata: { title: 'Harbor Watch', authors: ['Mira Solis'], language: 'en' },
      sections: [
        { index: 0, href: 'ch1.xhtml', title: 'Chapter 1' },
        { index: 1, href: 'ch2.xhtml', title: 'Chapter 2' },
      ],
      toc: [
        { label: 'Chapter 1', href: 'ch1.xhtml', subitems: [] },
        { label: 'Chapter 2', href: 'ch2.xhtml', subitems: [] },
      ],
      supportsLayoutSwitching: true,
      currentLayout: () => 'paginated' as const,
      currentPosition: () => currentPosition,
      readPrefixText: vi.fn(async () => ({ position: currentPosition, sections: [], text: 'Harbor text.' })),
      goToSection: vi.fn(async () => {}),
      goToHref: vi.fn(async () => {}),
      next: vi.fn(async () => {}),
      prev: vi.fn(async () => {}),
      setLayout: vi.fn(async () => {}),
      setTypography: vi.fn(),
      setTheme: vi.fn(),
      search: vi.fn(async () => []),
      clearSearchHighlights: vi.fn(),
      close: vi.fn(async () => {}),
    } as unknown as BookSession;

    createBookRendererMock.mockImplementation((opts) => {
      capturedRendererOptions = opts;
      return {
        engineName: 'mock',
        open: vi.fn(async () => session),
      } as BookRenderer;
    });

    const saveIllustration = vi.fn(async () => ch2Illustration);
    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'ill-dialog-book',
          title: 'Harbor Watch',
          authors: ['Mira Solis'],
          fileName: 'harbor.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(8),
      })),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(),
      listBookmarks: vi.fn(async () => []),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => [ch1Illustration, ch2Illustration]),
      saveIllustration,
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    await vi.waitFor(() => {
      expect(capturedLibraryHandlers).toBeDefined();
    });

    capturedLibraryHandlers!.onReadBook('ill-dialog-book');
    await vi.waitFor(() => {
      expect(shownSessions.length).toBeGreaterThan(0);
    });

    // Open Chapter 2 illustration, then move backward to Chapter 1
    capturedReaderHandlers!.onSelectSavedIllustration?.(ch2Illustration);
    callOrder.length = 0;
    statusCalls.length = 0;
    currentPosition = { sectionIndex: 0, characterOffset: 40 };
    capturedRendererOptions?.onPositionChange?.(currentPosition);

    // Must re-filter saved illustrations BEFORE closing with restoreFocus: true
    expect(callOrder).toEqual(['setSaved:ill-ch1', 'close:true']);
    expect(statusCalls.some((msg) => /closed scene illustration/i.test(msg))).toBe(true);

    // activeIllustrationDraft was cleared, so a stale save call does nothing
    capturedReaderHandlers!.onSaveIllustration?.('Should not save');
    expect(saveIllustration).not.toHaveBeenCalled();

    // Navigating backward while viewing an earlier-chapter illustration keeps it open
    currentPosition = { sectionIndex: 1, characterOffset: 50 };
    capturedRendererOptions?.onPositionChange?.(currentPosition);
    capturedReaderHandlers!.onSelectSavedIllustration?.(ch1Illustration);
    callOrder.length = 0;
    currentPosition = { sectionIndex: 0, characterOffset: 40 };
    capturedRendererOptions?.onPositionChange?.(currentPosition);
    expect(callOrder).toEqual(['setSaved:ill-ch1']);
  });

  it('aborts in-flight scene illustration on backward navigation and guards against late provider responses', async () => {
    setupControllerDom();
    statusCalls.length = 0;
    errorCalls.length = 0;
    showIllustrationMock.mockReset();
    setIllustrateSceneBusyMock.mockReset();
    setIllustrateSceneEnabledMock.mockReset();

    let currentPosition: BookPosition = { sectionIndex: 1, characterOffset: 60 };
    const readPrefixText = vi.fn(async () => ({
      position: currentPosition,
      sections: [],
      text: 'Far inland, a volcano lit up the midnight clouds.',
    }));

    const session = {
      metadata: { title: 'Harbor Watch', authors: ['Mira Solis'], language: 'en' },
      sections: [
        { index: 0, href: 'ch1.xhtml', title: 'Chapter 1' },
        { index: 1, href: 'ch2.xhtml', title: 'Chapter 2' },
      ],
      toc: [
        { label: 'Chapter 1', href: 'ch1.xhtml', subitems: [] },
        { label: 'Chapter 2', href: 'ch2.xhtml', subitems: [] },
      ],
      supportsLayoutSwitching: true,
      currentLayout: () => 'paginated' as const,
      currentPosition: () => currentPosition,
      readPrefixText,
      goToSection: vi.fn(async () => {}),
      goToHref: vi.fn(async () => {}),
      next: vi.fn(async () => {}),
      prev: vi.fn(async () => {}),
      setLayout: vi.fn(async () => {}),
      setTypography: vi.fn(),
      setTheme: vi.fn(),
      search: vi.fn(async () => []),
      clearSearchHighlights: vi.fn(),
      close: vi.fn(async () => {}),
    } as unknown as BookSession;

    createBookRendererMock.mockImplementation((opts) => {
      capturedRendererOptions = opts;
      return {
        engineName: 'mock',
        open: vi.fn(async () => session),
      } as BookRenderer;
    });

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'ill-abort-book',
          title: 'Harbor Watch',
          authors: ['Mira Solis'],
          fileName: 'harbor.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(8),
      })),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(),
      listBookmarks: vi.fn(async () => []),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => []),
      getIllustrationSettings: vi.fn(async () => ({
        provider: 'openai' as const,
        model: 'gpt-image-1',
        enabled: true,
        apiKeys: { openai: 'img-test-key-9999' },
        updatedAt: 1000,
      })),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    let capturedSignal: AbortSignal | undefined;
    let resolveGeneration:
      | ((value: {
          imageBytes: Uint8Array;
          mimeType: 'image/png';
          promptUsed: string;
          provider: 'openai';
          model: string;
          source: 'ai';
        }) => void)
      | undefined;

    const imageProvider = {
      id: 'openai' as const,
      displayName: 'Mock OpenAI',
      generateSceneIllustration: vi.fn(
        (_req: unknown, opts?: { signal?: AbortSignal }) =>
          new Promise<{
            imageBytes: Uint8Array;
            mimeType: 'image/png';
            promptUsed: string;
            provider: 'openai';
            model: string;
            source: 'ai';
          }>((resolve) => {
            capturedSignal = opts?.signal;
            resolveGeneration = resolve;
          }),
      ),
    };

    initKathaApp({ store, positionStore, imageProvider });
    await vi.waitFor(() => {
      expect(capturedLibraryHandlers).toBeDefined();
    });

    capturedLibraryHandlers!.onReadBook('ill-abort-book');
    await vi.waitFor(() => {
      expect(shownSessions.length).toBeGreaterThan(0);
      expect(setIllustrateSceneEnabledMock).toHaveBeenLastCalledWith(true);
    });

    // 1. Start generation in Chapter 2
    statusCalls.length = 0;
    setIllustrateSceneBusyMock.mockClear();
    capturedReaderHandlers!.onIllustrateScene?.();
    await vi.waitFor(() => {
      expect(imageProvider.generateSceneIllustration).toHaveBeenCalledTimes(1);
    });
    const firstSignal = capturedSignal!;
    expect(firstSignal.aborted).toBe(false);

    // 2. Advancing forward within Chapter 2 does NOT cancel the in-flight request
    currentPosition = { sectionIndex: 1, characterOffset: 90 };
    capturedRendererOptions?.onPositionChange?.(currentPosition);
    expect(firstSignal.aborted).toBe(false);

    // 3. Moving backward to Chapter 1 aborts the request, clears busy state, and announces cancellation
    statusCalls.length = 0;
    currentPosition = { sectionIndex: 0, characterOffset: 30 };
    capturedRendererOptions?.onPositionChange?.(currentPosition);
    expect(firstSignal.aborted).toBe(true);
    expect(setIllustrateSceneBusyMock).toHaveBeenLastCalledWith(false);
    expect(statusCalls.some((msg) => /canceled scene illustration/i.test(msg))).toBe(true);

    // 4. Even if the mocked provider ignores AbortSignal and resolves late, showIllustration is never called
    resolveGeneration!({
      imageBytes: new Uint8Array([9, 8, 7, 6]),
      mimeType: 'image/png',
      promptUsed: 'Chapter 2 volcano',
      provider: 'openai',
      model: 'gpt-image-1',
      source: 'ai',
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(showIllustrationMock).not.toHaveBeenCalled();

    // 5. Final position guard silently discards stale responses even if currentPosition moved earlier without onPositionChange
    currentPosition = { sectionIndex: 1, characterOffset: 60 };
    capturedRendererOptions?.onPositionChange?.(currentPosition);
    statusCalls.length = 0;
    capturedReaderHandlers!.onIllustrateScene?.();
    await vi.waitFor(() => {
      expect(imageProvider.generateSceneIllustration).toHaveBeenCalledTimes(2);
    });
    currentPosition = { sectionIndex: 0, characterOffset: 20 };
    resolveGeneration!({
      imageBytes: new Uint8Array([5, 4, 3, 2]),
      mimeType: 'image/png',
      promptUsed: 'Chapter 2 volcano again',
      provider: 'openai',
      model: 'gpt-image-1',
      source: 'ai',
    });
    await vi.waitFor(() => {
      expect(setIllustrateSceneBusyMock).toHaveBeenLastCalledWith(false);
    });
    expect(showIllustrationMock).not.toHaveBeenCalled();
    expect(statusCalls.some((msg) => /generated ai-made scene illustration/i.test(msg))).toBe(false);
  });

  it('mirrors polite live-region suppression to readerView across read-aloud play, pause, resume, stop, complete, and error', async () => {
    setupControllerDom();
    readAloudStates = [];
    suppressionStates = [];
    statusCalls = [];
    errorCalls = [];
    shownSessions = [];
    setReaderPoliteAnnouncementsSuppressedMock.mockClear();

    const spoken: Array<{
      text: string;
      lang: string;
      onend: (() => void) | null;
      onerror: ((ev: { error: string }) => void) | null;
    }> = [];
    const synthesisMock = {
      speak: vi.fn(
        (u: {
          text: string;
          lang: string;
          onend: (() => void) | null;
          onerror: ((ev: { error: string }) => void) | null;
        }) => {
          spoken.push(u);
        },
      ),
      cancel: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    };
    class FakeUtterance {
      text: string;
      lang = '';
      onend: (() => void) | null = null;
      onerror: ((ev: { error: string }) => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      speechSynthesis: synthesisMock,
      SpeechSynthesisUtterance: FakeUtterance,
    });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);

    const session = createFakeSession('Quiet Harbor');
    session.readSectionSentences = vi.fn(async () => [
      { sectionIndex: 0, startOffset: 0, endOffset: 13, text: 'Calm waters.', language: 'en' },
    ]);

    const renderer: BookRenderer = {
      engineName: 'mock',
      open: vi.fn(async () => session),
    };
    createBookRendererMock.mockReturnValue(renderer);

    const storedRecord = {
      metadata: {
        id: 'quiet-1',
        title: 'Quiet Harbor',
        authors: ['A. Author'],
        fileName: 'quiet.epub',
        byteSize: 10,
        addedAt: 1,
        lastOpenedAt: 1,
      },
      data: new ArrayBuffer(10),
    };
    const store = {
      listBooks: vi.fn(async () => [storedRecord.metadata]),
      getBook: vi.fn(async () => storedRecord),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(),
      listBookmarks: vi.fn(async () => []),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => []),
    } as unknown as LibraryStore;
    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    capturedLibraryHandlers!.onReadBook('quiet-1');
    await vi.waitFor(() => {
      expect(shownSessions).toHaveLength(1);
    });

    // Play -> suppresses both #status-region and readerView
    setReaderPoliteAnnouncementsSuppressedMock.mockClear();
    capturedReaderHandlers!.onToggleReadAloud?.();
    await vi.waitFor(() => {
      expect(spoken).toHaveLength(1);
    });
    expect(suppressionStates.at(-1)).toBe(true);
    expect(setReaderPoliteAnnouncementsSuppressedMock).toHaveBeenLastCalledWith(true);

    // Pause -> unsuppresses both
    capturedReaderHandlers!.onToggleReadAloud?.();
    expect(suppressionStates.at(-1)).toBe(false);
    expect(setReaderPoliteAnnouncementsSuppressedMock).toHaveBeenLastCalledWith(false);

    // Resume -> suppresses both again
    capturedReaderHandlers!.onToggleReadAloud?.();
    expect(suppressionStates.at(-1)).toBe(true);
    expect(setReaderPoliteAnnouncementsSuppressedMock).toHaveBeenLastCalledWith(true);

    // Stop -> unsuppresses both
    capturedReaderHandlers!.onStopReadAloud?.();
    expect(suppressionStates.at(-1)).toBe(false);
    expect(setReaderPoliteAnnouncementsSuppressedMock).toHaveBeenLastCalledWith(false);

    // Play -> Complete -> unsuppresses both
    capturedReaderHandlers!.onToggleReadAloud?.();
    await vi.waitFor(() => {
      expect(spoken).toHaveLength(2);
    });
    expect(setReaderPoliteAnnouncementsSuppressedMock).toHaveBeenLastCalledWith(true);
    spoken[1]!.onend?.();
    await vi.waitFor(() => {
      expect(statusCalls).toContain('Finished reading book.');
    });
    expect(suppressionStates.at(-1)).toBe(false);
    expect(setReaderPoliteAnnouncementsSuppressedMock).toHaveBeenLastCalledWith(false);

    // Play -> Error -> unsuppresses both
    capturedReaderHandlers!.onToggleReadAloud?.();
    await vi.waitFor(() => {
      expect(spoken).toHaveLength(3);
    });
    expect(setReaderPoliteAnnouncementsSuppressedMock).toHaveBeenLastCalledWith(true);
    spoken[2]!.onerror?.({ error: 'synthesis-failed' });
    await vi.waitFor(() => {
      expect(errorCalls.length).toBeGreaterThan(0);
    });
    expect(suppressionStates.at(-1)).toBe(false);
    expect(setReaderPoliteAnnouncementsSuppressedMock).toHaveBeenLastCalledWith(false);
  });

  it('mirrors polite live-region suppression to readerView across media overlay transitions and resets when closing/switching books while playing', async () => {
    setupControllerDom();
    readAloudStates = [];
    suppressionStates = [];
    statusCalls = [];
    errorCalls = [];
    shownSessions = [];
    setReaderPoliteAnnouncementsSuppressedMock.mockClear();

    let mediaOverlayListener:
      | ((snapshot: {
          state: 'idle' | 'playing' | 'paused';
          sectionIndex: number;
          activeHref: string | null;
          rate: number;
        }) => void)
      | null = null;
    const sessionA: BookSession = {
      ...createFakeSession('Narrated Book A'),
      hasMediaOverlays: true,
      mediaOverlay: {
        getState: () => 'idle',
        getSnapshot: () => ({ state: 'idle', sectionIndex: -1, activeHref: null, rate: 1 }),
        subscribe: (
          cb: (snapshot: {
            state: 'idle' | 'playing' | 'paused';
            sectionIndex: number;
            activeHref: string | null;
            rate: number;
          }) => void,
        ) => {
          mediaOverlayListener = cb;
          return () => {
            mediaOverlayListener = null;
          };
        },
        start: vi.fn(async () => true),
        pause: vi.fn(() => true),
        resume: vi.fn(() => true),
        stop: vi.fn(),
        nextPhrase: vi.fn(async () => true),
        previousPhrase: vi.fn(async () => true),
        setRate: vi.fn(),
        destroy: vi.fn(),
      },
    };
    const sessionB = createFakeSession('Plain Book B');

    const renderer: BookRenderer = {
      engineName: 'mock',
      open: vi.fn().mockResolvedValueOnce(sessionA).mockResolvedValueOnce(sessionB),
    };
    createBookRendererMock.mockReturnValue(renderer);

    const recordA = {
      metadata: {
        id: 'mo-a',
        title: 'Narrated Book A',
        authors: ['A. Author'],
        fileName: 'a.epub',
        byteSize: 10,
        addedAt: 1,
        lastOpenedAt: 1,
      },
      data: new ArrayBuffer(10),
    };
    const recordB = {
      metadata: {
        id: 'plain-b',
        title: 'Plain Book B',
        authors: ['B. Author'],
        fileName: 'b.epub',
        byteSize: 10,
        addedAt: 2,
        lastOpenedAt: 2,
      },
      data: new ArrayBuffer(10),
    };
    const store = {
      listBooks: vi.fn(async () => [recordA.metadata, recordB.metadata]),
      getBook: vi.fn(async (id: string) => (id === 'mo-a' ? recordA : recordB)),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(),
      listBookmarks: vi.fn(async () => []),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => []),
    } as unknown as LibraryStore;
    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    capturedLibraryHandlers!.onReadBook('mo-a');
    await vi.waitFor(() => {
      expect(mediaOverlayListener).not.toBeNull();
    });

    // Media overlay playing -> suppresses both
    setReaderPoliteAnnouncementsSuppressedMock.mockClear();
    mediaOverlayListener!({ state: 'playing', sectionIndex: 0, activeHref: 'ch1.xhtml#s1', rate: 1 });
    expect(suppressionStates.at(-1)).toBe(true);
    expect(setReaderPoliteAnnouncementsSuppressedMock).toHaveBeenLastCalledWith(true);

    // Media overlay paused -> unsuppresses both
    mediaOverlayListener!({ state: 'paused', sectionIndex: 0, activeHref: 'ch1.xhtml#s1', rate: 1 });
    expect(suppressionStates.at(-1)).toBe(false);
    expect(setReaderPoliteAnnouncementsSuppressedMock).toHaveBeenLastCalledWith(false);

    // Media overlay playing again -> suppresses both
    mediaOverlayListener!({ state: 'playing', sectionIndex: 0, activeHref: 'ch1.xhtml#s2', rate: 1 });
    expect(suppressionStates.at(-1)).toBe(true);
    expect(setReaderPoliteAnnouncementsSuppressedMock).toHaveBeenLastCalledWith(true);

    // Media overlay idle -> unsuppresses both
    mediaOverlayListener!({ state: 'idle', sectionIndex: -1, activeHref: null, rate: 1 });
    expect(suppressionStates.at(-1)).toBe(false);
    expect(setReaderPoliteAnnouncementsSuppressedMock).toHaveBeenLastCalledWith(false);

    // Play again, then switch books while playing (note: mock stop() does NOT emit idle)
    mediaOverlayListener!({ state: 'playing', sectionIndex: 0, activeHref: 'ch1.xhtml#s3', rate: 1 });
    expect(setReaderPoliteAnnouncementsSuppressedMock).toHaveBeenLastCalledWith(true);

    capturedLibraryHandlers!.onReadBook('plain-b');
    await vi.waitFor(() => {
      expect(shownSessions).toHaveLength(2);
    });
    expect(suppressionStates.at(-1)).toBe(false);
    expect(setReaderPoliteAnnouncementsSuppressedMock).toHaveBeenLastCalledWith(false);
  });

  it('drops oversized SMIL fragments, persists and resumes valid fragments, and cleans up media overlay storage on book deletion', async () => {
    setupControllerDom();

    const backing = new Map<string, string>();
    const fakeLocalStorage = {
      get length() {
        return backing.size;
      },
      key(index: number) {
        return Array.from(backing.keys())[index] ?? null;
      },
      getItem(key: string) {
        return backing.get(key) ?? null;
      },
      setItem(key: string, value: string) {
        backing.set(key, value);
      },
      removeItem(key: string) {
        backing.delete(key);
      },
    };
    const originalLocalStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      value: fakeLocalStorage,
      configurable: true,
      writable: true,
    });

    try {
      let mediaOverlayListener:
        | ((snapshot: { state: 'idle' | 'playing' | 'paused'; sectionIndex: number; activeHref: string | null }) => void)
        | null = null;
      let moState: 'idle' | 'playing' | 'paused' = 'idle';
      const startMock = vi.fn(async () => true);

      const session = {
        metadata: { title: 'Audio Book', authors: ['Author'], language: 'en' },
        sections: [{ index: 0, title: 'Chapter 1', href: 'ch1.xhtml' }],
        toc: [{ label: 'Chapter 1', href: 'ch1.xhtml', subitems: [] }],
        pageList: [],
        supportsLayoutSwitching: true,
        hasMediaOverlays: true,
        mediaOverlay: {
          setRate: vi.fn(),
          setVoiceURI: vi.fn(),
          getSnapshot: () => ({ state: moState, sectionIndex: 0, activeHref: null }),
          subscribe: vi.fn(
            (
              cb: (snapshot: {
                state: 'idle' | 'playing' | 'paused';
                sectionIndex: number;
                activeHref: string | null;
              }) => void,
            ) => {
              mediaOverlayListener = cb;
              return () => {
                mediaOverlayListener = null;
              };
            },
          ),
          start: startMock,
          pause: vi.fn(),
          resume: vi.fn(),
          stop: vi.fn(),
        },
        sectionCount: 1,
        currentLayout: () => 'scrolled' as const,
        currentPosition: () => ({
          sectionIndex: 0,
          sectionCount: 1,
          sectionTitle: 'Chapter 1',
          characterOffset: 0,
        }),
        goToSection: vi.fn(async () => null),
        goToHref: vi.fn(async () => null),
        nextSection: vi.fn(async () => null),
        prevSection: vi.fn(async () => null),
        nextPage: vi.fn(async () => null),
        prevPage: vi.fn(async () => null),
        setLayout: vi.fn(async () => {}),
        setTypography: vi.fn(),
        onPositionChange: vi.fn(() => () => {}),
        onContentKeydown: vi.fn(() => () => {}),
        readPrefixText: vi.fn(async () => ''),
        close: vi.fn(async () => {}),
        destroy: vi.fn(),
      } as unknown as BookSession;

      createBookRendererMock.mockReturnValue({
        engineName: 'mock',
        open: vi.fn(async () => session),
      } as BookRenderer);

      const bookMeta = {
        id: 'mo-bound-book',
        title: 'Audio Book',
        authors: ['Author'],
        fileName: 'audio.epub',
        byteSize: 1024,
        addedAt: 1,
        lastOpenedAt: 1,
      };
      const bookRecord: StoredBookRecord = { metadata: bookMeta, data: new ArrayBuffer(16) };
      let storedBooks = [bookMeta];

      const store = {
        listBooks: vi.fn(async () => [...storedBooks]),
        getBook: vi.fn(async (id: string) => (id === bookMeta.id ? bookRecord : null)),
        saveBook: vi.fn(),
        touchBook: vi.fn(async () => {}),
        deleteBook: vi.fn(async (id: string) => {
          storedBooks = storedBooks.filter((b) => b.id !== id);
        }),
        listBookmarks: vi.fn(async () => []),
        listHighlights: vi.fn(async () => []),
        listIllustrations: vi.fn(async () => []),
      } as unknown as LibraryStore;

      const positionStore = {
        reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
        getPosition: vi.fn(async () => null),
        savePosition: vi.fn(async () => {}),
        setActiveBook: vi.fn(async () => {}),
        removeBookPosition: vi.fn(async () => {}),
      } as unknown as ReadingPositionStore;

      initKathaApp({ store, positionStore });
      capturedLibraryHandlers!.onReadBook(bookMeta.id);
      await vi.waitFor(() => {
        expect(mediaOverlayListener).not.toBeNull();
      });

      // Oversized SMIL fragment must be dropped and not written to localStorage
      const oversizedHref = `ch1.xhtml#${'x'.repeat(MAX_MEDIA_OVERLAY_FRAGMENT_LENGTH + 100)}`;
      mediaOverlayListener!({ state: 'playing', sectionIndex: 0, activeHref: oversizedHref });
      expect(backing.get(getMediaOverlayStorageKey(bookMeta.id))).toBeUndefined();

      // Valid SMIL fragment is persisted and used to resume playback
      mediaOverlayListener!({ state: 'playing', sectionIndex: 0, activeHref: 'ch1.xhtml#s12' });
      const storedRaw = backing.get(getMediaOverlayStorageKey(bookMeta.id));
      expect(storedRaw).toBeDefined();
      expect(JSON.parse(storedRaw!)).toMatchObject({ sectionIndex: 0, fragment: 's12' });

      moState = 'idle';
      capturedReaderHandlers!.onToggleReadAloud?.();
      await vi.waitFor(() => {
        expect(startMock).toHaveBeenCalledWith(0, 's12');
      });

      // Deleting the book removes katha:media-overlay:${bookId} and clears in-memory lastMediaOverlayFragment
      capturedLibraryHandlers!.onRemoveBook(bookMeta);
      await vi.waitFor(() => {
        expect(store.deleteBook).toHaveBeenCalledWith(bookMeta.id);
        expect(positionStore.removeBookPosition).toHaveBeenCalledWith(bookMeta.id);
      });
      expect(backing.get(getMediaOverlayStorageKey(bookMeta.id))).toBeUndefined();

      // Starting playback again does not reuse the cleared in-memory fragment
      startMock.mockClear();
      capturedReaderHandlers!.onToggleReadAloud?.();
      await vi.waitFor(() => {
        expect(startMock).toHaveBeenCalledWith(0, undefined);
      });
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        value: originalLocalStorage,
        configurable: true,
        writable: true,
      });
    }
  });

  it('serializes concurrent AI provider switch, key save, and model selection without clobbering the saved key or model', async () => {
    setupControllerDom();
    const apiKeysByProvider: Record<string, string> = { google: 'test-key-google-1111' };
    const modelsByProvider: Record<string, string> = { google: 'gemini-2.5-flash' };
    let persistedSettings: StoredAiSettings = {
      key: 'ai',
      enabled: false,
      provider: 'google',
      apiKey: 'test-key-google-1111',
      apiKeys: { ...apiKeysByProvider },
      model: 'gemini-2.5-flash',
      models: { ...modelsByProvider },
      updatedAt: Date.now(),
    };
    let inFlightSaves = 0;
    let maxConcurrentSaves = 0;

    type SaveAiInput = Parameters<NonNullable<LibraryStore['saveAiSettings']>>[0];
    const saveAiSettingsMock = vi.fn(async (input: SaveAiInput): Promise<StoredAiSettings> => {
      inFlightSaves += 1;
      maxConcurrentSaves = Math.max(maxConcurrentSaves, inFlightSaves);
      await new Promise((resolve) => setTimeout(resolve, 25));
      const provider = input.provider ?? persistedSettings.provider;
      if (input.apiKey !== undefined) {
        if (input.apiKey === null) {
          delete apiKeysByProvider[provider];
        } else {
          apiKeysByProvider[provider] = input.apiKey;
        }
      }
      if (input.model !== undefined) {
        modelsByProvider[provider] = input.model;
      }
      const nextModel = modelsByProvider[provider];
      persistedSettings = {
        key: 'ai',
        enabled: input.enabled,
        provider,
        apiKey: apiKeysByProvider[provider] ?? null,
        apiKeys: { ...apiKeysByProvider },
        ...(nextModel !== undefined ? { model: nextModel } : {}),
        models: { ...modelsByProvider },
        updatedAt: Date.now(),
      };
      inFlightSaves -= 1;
      return persistedSettings;
    });

    const store = {
      listBooks: vi.fn(async () => []),
      saveBook: vi.fn(async () => {}),
      deleteBook: vi.fn(async () => {}),
      getBookBlob: vi.fn(async () => null),
      touchBook: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => []),
      getAiSettings: vi.fn(async () => persistedSettings),
      saveAiSettings: saveAiSettingsMock,
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    await vi.waitFor(() => {
      expect(store.getAiSettings).toHaveBeenCalledTimes(1);
    });

    // Fire provider switch, key save, and model selection concurrently before storage writes finish
    capturedReaderHandlers!.onSelectAiProvider?.('anthropic');
    capturedReaderHandlers!.onSaveAiKey?.('test-key-anthropic-2222');
    capturedReaderHandlers!.onSelectAiModel?.('claude-opus-4-6');

    await vi.waitFor(() => {
      expect(saveAiSettingsMock).toHaveBeenCalledTimes(3);
    });

    expect(maxConcurrentSaves).toBe(1);
    expect(saveAiSettingsMock.mock.calls[0]?.[0]).not.toHaveProperty('apiKey');
    expect(saveAiSettingsMock.mock.calls[1]?.[0]).toMatchObject({
      provider: 'anthropic',
      apiKey: 'test-key-anthropic-2222',
    });
    expect(saveAiSettingsMock.mock.calls[2]?.[0]).not.toHaveProperty('apiKey');
    expect(persistedSettings.apiKeys?.anthropic).toBe('test-key-anthropic-2222');
    expect(persistedSettings.models?.anthropic).toBe('claude-opus-4-6');
  });

  it('aborts in-flight BAD_KEY AI analysis when saving a new key while Who’s who is closed so reopening retries', async () => {
    setupControllerDom();
    const ch0Text = 'Clara Vance waited by the harbor pier for Thomas Reed.';

    const session: BookSession = {
      ...createFakeSession('Harbor Mist'),
      sections: [{ index: 0, id: 'ch1', title: 'Chapter 1', href: 'ch1.xhtml', linear: true }],
      currentPosition: () => ({ sectionIndex: 0, characterOffset: ch0Text.length }),
      readPrefixText: vi.fn(async () => ({
        text: ch0Text,
        sections: [ch0Text],
        position: { sectionIndex: 0, characterOffset: ch0Text.length },
      })),
    };

    createBookRendererMock.mockReturnValue({
      engineName: 'mock',
      open: vi.fn(async () => session),
    });

    let savedAiSettings: StoredAiSettings = {
      key: 'ai',
      enabled: true,
      provider: 'anthropic',
      apiKey: 'bad-key-1111',
      apiKeys: { anthropic: 'bad-key-1111' },
      model: 'claude-3-5-haiku-latest',
      models: { anthropic: 'claude-3-5-haiku-latest' },
      updatedAt: 1,
    };

    const store = {
      listBooks: vi.fn(async () => [
        {
          id: 'book-bad-key',
          title: 'Harbor Mist',
          authors: ['Test Author'],
          fileName: 'harbor.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
      ]),
      getBookBlob: vi.fn(async () => new Blob(['epub'])),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'book-bad-key',
          title: 'Harbor Mist',
          authors: ['Test Author'],
          fileName: 'harbor.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(8),
      })),
      touchBook: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => []),
      getAiSettings: vi.fn(async () => savedAiSettings),
      saveAiSettings: vi.fn(async (input) => {
        const nextKey = input.apiKey ?? savedAiSettings.apiKey;
        savedAiSettings = {
          ...savedAiSettings,
          enabled: input.enabled,
          provider: input.provider,
          apiKey: nextKey,
          apiKeys: {
            ...(savedAiSettings.apiKeys ?? {}),
            ...(nextKey ? { [input.provider]: nextKey } : {}),
          },
          model: input.model ?? savedAiSettings.model,
          updatedAt: Date.now(),
        };
        return savedAiSettings;
      }),
      getAiChapterCache: vi.fn(async () => null),
      saveAiChapterCache: vi.fn(async (input) => ({
        key: `ai-chapter:${input.bookId}:${input.sectionIndex}:${input.configTag ?? ''}`,
        recordKind: 'ai-chapter' as const,
        ...input,
        updatedAt: 1,
      })),
      getAiCorrections: vi.fn(async () => null),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })),
    );

    let rejectFirstCall: ((err: unknown) => void) | null = null;
    let firstSignal: AbortSignal | undefined;
    const suggestStoryAnalysis = vi.fn(
      (request: AiStoryAnalysisRequest, options?: AiProviderRequestOptions) => {
        if (suggestStoryAnalysis.mock.calls.length === 1) {
          firstSignal = options?.signal;
          return new Promise<AiStoryAnalysisResponse>((_resolve, reject) => {
            rejectFirstCall = reject;
          });
        }
        const clara = request.ruleBasedCharacters.find((c) => c.mainName.includes('Clara'));
        return Promise.resolve({
          provider: 'anthropic' as const,
          model: 'claude-3-5-haiku-latest',
          source: 'ai' as const,
          speakerSuggestions: [],
          characterSuggestions: clara
            ? [{ characterId: clara.id, mainName: clara.mainName, descriptionSoFar: 'Waited by the pier.' }]
            : [],
        });
      },
    );

    const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: true },
    });

    try {
      initKathaApp({
        store,
        positionStore,
        aiProviderFactory: () => ({
          id: 'anthropic',
          displayName: 'Mock AI',
          suggestStoryAnalysis,
        }),
      });
      await vi.waitFor(() => {
        expect(capturedLibraryHandlers).toBeDefined();
      });

      capturedLibraryHandlers!.onReadBook('book-bad-key');
      await vi.waitFor(() => {
        expect(shownSessions.length).toBeGreaterThan(0);
      });

      // Open Who's who to kick off AI analysis with the bad key
      whosWhoOpenState = true;
      capturedReaderHandlers!.onWhosWhoOpen?.();
      await vi.waitFor(() => {
        expect(suggestStoryAnalysis).toHaveBeenCalledTimes(1);
        expect(rejectFirstCall).not.toBeNull();
      });

      // Simulate opening Settings (closes Who's who without aborting) and saving a new key
      whosWhoOpenState = false;
      whosWhoPanelMock.setAiStatus.mockClear();
      await capturedReaderHandlers!.onSaveAiKey?.('good-key-2222');

      expect(firstSignal?.aborted).toBe(true);

      // Now settle the stale in-flight request with BAD_KEY after the new key was saved
      rejectFirstCall!(
        new TextAiProviderError('BAD_KEY', 'Invalid API key', { provider: 'anthropic' }),
      );
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(whosWhoPanelMock.setAiStatus).not.toHaveBeenCalledWith(
        expect.objectContaining({ fallback: 'bad_key' }),
      );

      // Re-opening Who's who must not short-circuit and must run a fresh AI analysis
      whosWhoOpenState = true;
      capturedReaderHandlers!.onWhosWhoOpen?.();
      await vi.waitFor(() => {
        expect(suggestStoryAnalysis).toHaveBeenCalledTimes(2);
        expect(whosWhoPanelMock.setAiStatus).toHaveBeenLastCalledWith(
          expect.objectContaining({
            enabled: true,
            fallback: 'none',
          }),
        );
      });
    } finally {
      if (originalNavigatorDescriptor) {
        Object.defineProperty(globalThis, 'navigator', originalNavigatorDescriptor);
      } else {
        delete (globalThis as { navigator?: unknown }).navigator;
      }
    }
  });

  it('evicts stale textAiModelsCache on failed key rotation and custom origin revocation while preserving cache if key save fails', async () => {
    setupControllerDom();
    const apiKeysByProvider: Record<string, string> = {};
    const customApiKeys: Record<string, string> = {};
    let savedAiSettings: StoredAiSettings = {
      key: 'ai',
      enabled: false,
      provider: 'anthropic',
      apiKey: null,
      apiKeys: {},
      customApiKeys: {},
      customAcknowledgedOrigins: [],
      model: 'claude-3-5-haiku-latest',
      models: { anthropic: 'claude-3-5-haiku-latest' },
      updatedAt: 1,
    };
    let rejectNextSaveAiSettings = false;

    const store = {
      listBooks: vi.fn(async () => []),
      saveBook: vi.fn(async () => {}),
      deleteBook: vi.fn(async () => {}),
      getBookBlob: vi.fn(async () => null),
      touchBook: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => []),
      getAiSettings: vi.fn(async () => savedAiSettings),
      saveAiSettings: vi.fn(async (input) => {
        if (rejectNextSaveAiSettings) {
          rejectNextSaveAiSettings = false;
          throw new Error('IndexedDB write failed');
        }
        const provider = input.provider ?? savedAiSettings.provider;
        const customBaseUrl = input.customBaseUrl ?? savedAiSettings.customBaseUrl;
        if (input.apiKey !== undefined && input.apiKey !== null) {
          if (provider === 'custom' && customBaseUrl) {
            customApiKeys[new URL(customBaseUrl).origin] = input.apiKey;
          } else {
            apiKeysByProvider[provider] = input.apiKey;
          }
        }
        savedAiSettings = {
          ...savedAiSettings,
          enabled: input.enabled,
          provider,
          apiKey:
            provider === 'custom' && customBaseUrl
              ? (customApiKeys[new URL(customBaseUrl).origin] ?? null)
              : (apiKeysByProvider[provider] ?? null),
          apiKeys: { ...apiKeysByProvider },
          customApiKeys: { ...customApiKeys },
          ...(customBaseUrl ? { customBaseUrl } : {}),
          ...(input.customAcknowledgedOrigins
            ? { customAcknowledgedOrigins: [...input.customAcknowledgedOrigins] }
            : {}),
          model: input.model ?? savedAiSettings.model,
          updatedAt: Date.now(),
        };
        return savedAiSettings;
      }),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    let fetchMode: 'anthropic-ok' | 'anthropic-hang' | 'anthropic-fail' | 'custom-ok' | 'custom-test-hang' =
      'anthropic-ok';
    let hungModelFetchSignal: AbortSignal | undefined;
    let hungCustomTestSignal: AbortSignal | undefined;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('api.anthropic.com/v1/messages')) {
          return new Response(
            JSON.stringify({
              id: 'msg-1',
              model: 'claude-3-5-haiku-latest',
              content: [{ type: 'text', text: 'OK' }],
            }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            },
          );
        }
        if (url.includes('api.anthropic.com/v1/models')) {
          if (fetchMode === 'anthropic-ok') {
            return new Response(
              JSON.stringify({
                data: [{ id: 'claude-old-key-model', display_name: 'Old Key Model' }],
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (fetchMode === 'anthropic-hang') {
            hungModelFetchSignal = init?.signal ?? undefined;
            return new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                reject(new DOMException('Aborted', 'AbortError'));
              });
            });
          }
          return new Response(JSON.stringify({ error: { message: 'Unauthorized' } }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url.includes('custom-ai.example/v1/models')) {
          return new Response(
            JSON.stringify({
              data: [{ id: 'custom-v1-model' }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes('custom-ai.example/v1/chat/completions') && fetchMode === 'custom-test-hang') {
          hungCustomTestSignal = init?.signal ?? undefined;
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          });
        }
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const lastAiSettingsArg = () =>
      setAiSettingsMock.mock.calls.at(-1)?.[0] as
        | {
            readonly modelListState?: { readonly status: string; readonly models?: readonly { readonly id: string }[] };
            readonly testState?: { readonly status: string; readonly message: string };
          }
        | undefined;

    initKathaApp({ store, positionStore });
    await vi.waitFor(() => {
      expect(store.getAiSettings).toHaveBeenCalledTimes(1);
    });

    // 1. Populate Anthropic model cache with key 1
    await capturedReaderHandlers!.onSaveAiKey?.('anthropic-key-1');
    await vi.waitFor(() => {
      expect(lastAiSettingsArg()?.modelListState).toEqual({
        status: 'loaded',
        models: [{ id: 'claude-old-key-model', label: 'Old Key Model' }],
      });
    });

    // 2. If store.saveAiSettings throws during key rotation, cancel in-flight fetch but keep cached models
    fetchMode = 'anthropic-hang';
    void capturedReaderHandlers!.onTestAiKey?.();
    await vi.waitFor(() => {
      expect(hungModelFetchSignal).toBeDefined();
    });
    rejectNextSaveAiSettings = true;
    await capturedReaderHandlers!.onSaveAiKey?.('anthropic-key-persist-fail');
    expect(hungModelFetchSignal?.aborted).toBe(true);
    expect(lastAiSettingsArg()?.modelListState).toEqual({
      status: 'loaded',
      models: [{ id: 'claude-old-key-model', label: 'Old Key Model' }],
    });

    // 3. Rotate to a bad key where model listing fails -> cache must be evicted so switching providers and back does not restore old models
    fetchMode = 'anthropic-fail';
    await capturedReaderHandlers!.onSaveAiKey?.('anthropic-key-bad');
    await vi.waitFor(() => {
      expect(lastAiSettingsArg()?.modelListState?.status).toBe('error');
    });
    await capturedReaderHandlers!.onSelectAiProvider?.('openai');
    await capturedReaderHandlers!.onSelectAiProvider?.('anthropic');
    expect(lastAiSettingsArg()?.modelListState).toEqual({ status: 'idle' });

    // 4. Populate custom endpoint cache with a path (/v1), start an in-flight test, then revoke origin
    fetchMode = 'custom-ok';
    await capturedReaderHandlers!.onSelectAiProvider?.('custom');
    await capturedReaderHandlers!.onSaveCustomAiUrl?.('https://custom-ai.example/v1');
    await capturedReaderHandlers!.onAcknowledgeCustomAiOrigin?.('https://custom-ai.example', true);
    await capturedReaderHandlers!.onSaveAiKey?.('custom-key-1');
    await vi.waitFor(() => {
      expect(lastAiSettingsArg()?.modelListState).toEqual({
        status: 'loaded',
        models: [{ id: 'custom-v1-model', label: 'custom-v1-model' }],
      });
    });

    fetchMode = 'custom-test-hang';
    void capturedReaderHandlers!.onTestAiKey?.();
    await vi.waitFor(() => {
      expect(hungCustomTestSignal).toBeDefined();
    });

    await capturedReaderHandlers!.onAcknowledgeCustomAiOrigin?.('https://custom-ai.example', false);
    expect(hungCustomTestSignal?.aborted).toBe(true);
    expect(lastAiSettingsArg()?.modelListState).toEqual({ status: 'idle' });
    expect(lastAiSettingsArg()?.testState).toEqual({ status: 'idle', message: '' });

    // Switching away and back to custom must not restore the evicted /v1 model list
    await capturedReaderHandlers!.onSelectAiProvider?.('anthropic');
    await capturedReaderHandlers!.onSelectAiProvider?.('custom');
    expect(lastAiSettingsArg()?.modelListState).toEqual({ status: 'idle' });
  });

  it('ignores stale saveAiCorrections completion and rollback after switching books', async () => {
    setupControllerDom();
    const bookAText = 'Nadia Kestrel greeted Marcus Vale at the northern lighthouse.';
    const bookBText = 'Elena Rostova opened the observatory dome above the harbor.';

    const sessionA: BookSession = {
      ...createFakeSession('Lighthouse'),
      sections: [{ index: 0, id: 'ch1', title: 'Chapter 1', href: 'ch1.xhtml', linear: true }],
      currentPosition: () => ({ sectionIndex: 0, characterOffset: bookAText.length }),
      readPrefixText: vi.fn(async () => ({
        text: bookAText,
        sections: [bookAText],
        position: { sectionIndex: 0, characterOffset: bookAText.length },
      })),
    };

    const sessionB: BookSession = {
      ...createFakeSession('Observatory'),
      sections: [{ index: 0, id: 'ch1', title: 'Chapter 1', href: 'ch1.xhtml', linear: true }],
      currentPosition: () => ({ sectionIndex: 0, characterOffset: bookBText.length }),
      readPrefixText: vi.fn(async () => ({
        text: bookBText,
        sections: [bookBText],
        position: { sectionIndex: 0, characterOffset: bookBText.length },
      })),
    };

    let openCount = 0;
    createBookRendererMock.mockReturnValue({
      engineName: 'mock',
      open: vi.fn(async () => {
        openCount += 1;
        return openCount % 2 === 1 ? sessionA : sessionB;
      }),
    });

    const deferredSaves: Array<{
      readonly bookId: string;
      readonly input: Record<string, unknown>;
      readonly resolve: (value: unknown) => void;
      readonly reject: (err: unknown) => void;
    }> = [];

    const store = {
      listBooks: vi.fn(async () => [
        {
          id: 'book-a',
          title: 'Lighthouse',
          authors: ['Author A'],
          fileName: 'a.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        {
          id: 'book-b',
          title: 'Observatory',
          authors: ['Author B'],
          fileName: 'b.epub',
          byteSize: 100,
          addedAt: 2,
          lastOpenedAt: 2,
        },
      ]),
      getBookBlob: vi.fn(async () => new Blob(['epub'])),
      getBook: vi.fn(async (id: string) => ({
        metadata: {
          id,
          title: id === 'book-a' ? 'Lighthouse' : 'Observatory',
          authors: [id === 'book-a' ? 'Author A' : 'Author B'],
          fileName: `${id}.epub`,
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(8),
      })),
      touchBook: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => []),
      getAiSettings: vi.fn(async () => ({
        key: 'ai' as const,
        enabled: true,
        provider: 'anthropic' as const,
        apiKey: 'test-key-1234',
        model: 'claude-3-5-haiku-latest',
        updatedAt: 1,
      })),
      getAiChapterCache: vi.fn(async () => null),
      saveAiChapterCache: vi.fn(async (input) => ({
        key: `ai-chapter:${input.bookId}:${input.sectionIndex}:${input.configTag ?? ''}`,
        recordKind: 'ai-chapter' as const,
        ...input,
        updatedAt: 1,
      })),
      getAiCorrections: vi.fn(async () => null),
      saveAiCorrections: vi.fn((input) => {
        return new Promise((resolve, reject) => {
          deferredSaves.push({
            bookId: input.bookId,
            input: input as unknown as Record<string, unknown>,
            resolve,
            reject,
          });
        });
      }),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    const suggestStoryAnalysis = vi.fn(async (request: AiStoryAnalysisRequest) => {
      const firstChar = request.ruleBasedCharacters[0];
      return {
        provider: 'anthropic' as const,
        model: 'claude-3-5-haiku-latest',
        source: 'ai' as const,
        speakerSuggestions: [],
        characterSuggestions: firstChar
          ? [
              {
                characterId: firstChar.id,
                mainName: firstChar.mainName,
                descriptionSoFar: 'Appears in Chapter 1.',
              },
            ]
          : [],
      };
    });

    initKathaApp({
      store,
      positionStore,
      aiProviderFactory: () => ({
        id: 'anthropic',
        displayName: 'Mock AI',
        suggestStoryAnalysis,
      }),
    });
    await vi.waitFor(() => {
      expect(capturedLibraryHandlers).toBeDefined();
    });

    // Open Book A and run Who's who
    capturedLibraryHandlers!.onReadBook('book-a');
    await vi.waitFor(() => {
      expect(shownSessions.length).toBe(1);
    });
    whosWhoOpenState = true;
    capturedReaderHandlers!.onWhosWhoOpen?.();
    await vi.waitFor(() => {
      expect(suggestStoryAnalysis).toHaveBeenCalledTimes(1);
    });

    const bookAChar = {
      id: 'char-nadia',
      mainName: 'Nadia Kestrel',
      aliases: [],
      firstAppearanceOffset: 0,
      lastAppearanceOffset: 10,
      mentionCount: 1,
      firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
      lastAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1' },
    };

    // Trigger correction on Book A while saveAiCorrections stays pending
    capturedReaderHandlers!.onCorrectAiDescription?.(bookAChar, 'Keeper of the northern lighthouse.');
    await vi.waitFor(() => {
      expect(deferredSaves.length).toBe(1);
      expect(deferredSaves[0]!.bookId).toBe('book-a');
    });

    // Switch to Book B before Book A's save resolves
    capturedLibraryHandlers!.onReadBook('book-b');
    await vi.waitFor(() => {
      expect(shownSessions.length).toBe(2);
    });
    capturedReaderHandlers!.onWhosWhoOpen?.();
    await vi.waitFor(() => {
      expect(suggestStoryAnalysis).toHaveBeenCalledTimes(2);
    });

    whosWhoPanelMock.setCharacters.mockClear();
    statusCalls.length = 0;
    errorCalls.length = 0;

    // Resolve Book A's stale save -> must NOT rerender Book B or leak into Book B's corrections
    deferredSaves[0]!.resolve({
      key: 'ai-corrections:book-a',
      recordKind: 'ai-corrections',
      ...deferredSaves[0]!.input,
      updatedAt: 2,
    });
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(whosWhoPanelMock.setCharacters).not.toHaveBeenCalled();
    expect(statusCalls).toEqual([]);

    // Now start a correction on Book B and verify it does not include Book A's description
    const bookBChar = {
      id: 'char-elena',
      mainName: 'Elena Rostova',
      aliases: [],
      firstAppearanceOffset: 0,
      lastAppearanceOffset: 10,
      mentionCount: 1,
      firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
      lastAppearance: { sectionIndex: 0, characterOffset: 10, sectionTitle: 'Chapter 1' },
    };
    capturedReaderHandlers!.onCorrectAiDescription?.(bookBChar, 'Astronomer at the observatory.');
    await vi.waitFor(() => {
      expect(deferredSaves.length).toBe(2);
    });
    expect(deferredSaves[1]!.bookId).toBe('book-b');
    expect(
      (deferredSaves[1]!.input.descriptions as Record<string, unknown>)['char-nadia'],
    ).toBeUndefined();

    // Switch back to Book A before Book B's save rejects -> rollback and error announcement must be skipped
    capturedLibraryHandlers!.onReadBook('book-a');
    await vi.waitFor(() => {
      expect(shownSessions.length).toBe(3);
    });
    errorCalls.length = 0;
    deferredSaves[1]!.reject(new Error('Quota exceeded'));
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(errorCalls).toEqual([]);
  });

  it('cancels in-flight illustration work and evicts imageModelsCache on key rotation while preserving cache on save failure', async () => {
    setupControllerDom();
    statusCalls.length = 0;
    errorCalls.length = 0;
    showIllustrationMock.mockReset();
    setIllustrateSceneBusyMock.mockReset();
    setIllustrateSceneEnabledMock.mockReset();
    setIllustrationSettingsMock.mockReset();

    const currentPosition: BookPosition = { sectionIndex: 0, characterOffset: 40 };
    const session = {
      metadata: { title: 'Lantern Cove', authors: ['A. Author'], language: 'en' },
      sections: [{ index: 0, href: 'ch1.xhtml', title: 'Chapter 1' }],
      toc: [{ label: 'Chapter 1', href: 'ch1.xhtml', subitems: [] }],
      supportsLayoutSwitching: true,
      currentLayout: () => 'paginated' as const,
      currentPosition: () => currentPosition,
      readPrefixText: vi.fn(async () => ({
        position: currentPosition,
        sections: [],
        text: 'A brass lantern flickered over the rain-slick pier.',
      })),
      goToSection: vi.fn(async () => {}),
      goToHref: vi.fn(async () => {}),
      next: vi.fn(async () => {}),
      prev: vi.fn(async () => {}),
      setLayout: vi.fn(async () => {}),
      setTypography: vi.fn(),
      setTheme: vi.fn(),
      search: vi.fn(async () => []),
      clearSearchHighlights: vi.fn(),
      close: vi.fn(async () => {}),
    } as unknown as BookSession;

    createBookRendererMock.mockImplementation((opts) => {
      capturedRendererOptions = opts;
      return {
        engineName: 'mock',
        open: vi.fn(async () => session),
      } as BookRenderer;
    });

    let savedIllustrationSettings: {
      enabled: boolean;
      provider: 'openai' | 'google' | 'stability';
      model: string;
      apiKey: string | null;
      apiKeys: Partial<Record<'openai' | 'google' | 'stability', string>>;
      updatedAt: number;
    } = {
      enabled: true,
      provider: 'openai',
      model: 'gpt-image-1',
      apiKey: 'img-key-initial',
      apiKeys: { openai: 'img-key-initial' },
      updatedAt: 1,
    };
    let rejectNextSaveIllustrationSettings = false;

    const store = {
      listBooks: vi.fn(async () => []),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'ill-rotate-book',
          title: 'Lantern Cove',
          authors: ['A. Author'],
          fileName: 'lantern.epub',
          byteSize: 100,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(8),
      })),
      saveBook: vi.fn(),
      touchBook: vi.fn(async () => {}),
      deleteBook: vi.fn(),
      listBookmarks: vi.fn(async () => []),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => []),
      getIllustrationSettings: vi.fn(async () => savedIllustrationSettings),
      saveIllustrationSettings: vi.fn(async (input) => {
        if (rejectNextSaveIllustrationSettings) {
          rejectNextSaveIllustrationSettings = false;
          throw new Error('IndexedDB write failed');
        }
        savedIllustrationSettings = {
          enabled: input.enabled,
          provider: input.provider ?? savedIllustrationSettings.provider,
          model: input.model ?? savedIllustrationSettings.model,
          apiKey: input.apiKey ?? null,
          apiKeys: { ...(input.apiKeys ?? savedIllustrationSettings.apiKeys) },
          updatedAt: Date.now(),
        };
        return savedIllustrationSettings;
      }),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    let capturedGenSignal: AbortSignal | undefined;
    let resolveGeneration:
      | ((value: {
          imageBytes: Uint8Array;
          mimeType: 'image/png';
          promptUsed: string;
          provider: 'openai';
          model: string;
          source: 'ai';
        }) => void)
      | undefined;

    const imageProvider = {
      id: 'openai' as const,
      displayName: 'Mock OpenAI',
      generateSceneIllustration: vi.fn(
        (_req: unknown, opts?: { signal?: AbortSignal }) =>
          new Promise<{
            imageBytes: Uint8Array;
            mimeType: 'image/png';
            promptUsed: string;
            provider: 'openai';
            model: string;
            source: 'ai';
          }>((resolve) => {
            capturedGenSignal = opts?.signal;
            resolveGeneration = resolve;
          }),
      ),
    };

    let fetchMode: 'openai-ok' | 'openai-hang' | 'openai-fail' = 'openai-ok';
    let hungModelFetchSignal: AbortSignal | undefined;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('api.openai.com/v1/models')) {
          if (fetchMode === 'openai-ok') {
            return new Response(
              JSON.stringify({
                data: [{ id: 'gpt-image-old-key' }],
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (fetchMode === 'openai-hang') {
            hungModelFetchSignal = init?.signal ?? undefined;
            return new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                reject(new DOMException('Aborted', 'AbortError'));
              });
            });
          }
          return new Response(JSON.stringify({ error: { message: 'Unauthorized' } }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const lastIllustrationSettingsArg = () =>
      setIllustrationSettingsMock.mock.calls.at(-1)?.[0] as
        | {
            readonly modelListState?: {
              readonly status: string;
              readonly models?: readonly { readonly id: string; readonly label: string }[];
            };
          }
        | undefined;

    initKathaApp({ store, positionStore, imageProvider });
    await vi.waitFor(() => {
      expect(store.getIllustrationSettings).toHaveBeenCalledTimes(1);
    });

    capturedLibraryHandlers!.onReadBook('ill-rotate-book');
    await vi.waitFor(() => {
      expect(shownSessions.length).toBe(1);
      expect(setIllustrateSceneEnabledMock).toHaveBeenLastCalledWith(true);
    });

    // 1. Populate OpenAI illustration model cache with key 1
    capturedReaderHandlers!.onSaveIllustrationKey?.('openai-key-1');
    await vi.waitFor(() => {
      expect(lastIllustrationSettingsArg()?.modelListState).toEqual({
        status: 'loaded',
        models: [{ id: 'gpt-image-old-key', label: 'gpt-image-old-key' }],
      });
    });

    // 2. Start an in-flight scene illustration generation, then fail saveIllustrationSettings:
    //    generation must be aborted, late resolution ignored, and cached models preserved.
    capturedReaderHandlers!.onIllustrateScene?.();
    await vi.waitFor(() => {
      expect(imageProvider.generateSceneIllustration).toHaveBeenCalledTimes(1);
    });
    const failedSaveGenSignal = capturedGenSignal!;
    expect(failedSaveGenSignal.aborted).toBe(false);

    rejectNextSaveIllustrationSettings = true;
    errorCalls.length = 0;
    capturedReaderHandlers!.onSaveIllustrationKey?.('openai-key-persist-fail');
    await vi.waitFor(() => {
      expect(errorCalls.some((msg) => /could not save illustration api key/i.test(msg))).toBe(true);
    });
    expect(failedSaveGenSignal.aborted).toBe(true);
    expect(lastIllustrationSettingsArg()?.modelListState).toEqual({
      status: 'loaded',
      models: [{ id: 'gpt-image-old-key', label: 'gpt-image-old-key' }],
    });

    // Late resolution from the canceled generation must not display an illustration
    resolveGeneration!({
      imageBytes: new Uint8Array([1, 2, 3, 4]),
      mimeType: 'image/png',
      promptUsed: 'Stale lantern',
      provider: 'openai',
      model: 'gpt-image-1',
      source: 'ai',
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(showIllustrationMock).not.toHaveBeenCalled();

    // 3. Start a hanging model fetch on key-2, then rotate to key-bad (401):
    //    in-flight model fetch and generation must be aborted, and stale cache must be evicted.
    fetchMode = 'openai-hang';
    capturedReaderHandlers!.onSaveIllustrationKey?.('openai-key-2');
    await vi.waitFor(() => {
      expect(hungModelFetchSignal).toBeDefined();
    });
    expect(hungModelFetchSignal!.aborted).toBe(false);

    capturedReaderHandlers!.onIllustrateScene?.();
    await vi.waitFor(() => {
      expect(imageProvider.generateSceneIllustration).toHaveBeenCalledTimes(2);
    });
    const rotatedGenSignal = capturedGenSignal!;

    fetchMode = 'openai-fail';
    capturedReaderHandlers!.onSaveIllustrationKey?.('openai-key-bad');
    await vi.waitFor(() => {
      expect(lastIllustrationSettingsArg()?.modelListState?.status).toBe('error');
    });
    expect(hungModelFetchSignal!.aborted).toBe(true);
    expect(rotatedGenSignal.aborted).toBe(true);

    // Switching away and back to OpenAI must not restore evicted old-key models
    capturedReaderHandlers!.onSelectIllustrationProvider?.('google');
    await vi.waitFor(() => {
      expect(lastIllustrationSettingsArg()?.modelListState).toEqual({ status: 'idle' });
    });
    capturedReaderHandlers!.onSelectIllustrationProvider?.('openai');
    await vi.waitFor(() => {
      expect(
        setIllustrationSettingsMock.mock.calls.at(-1)?.[0],
      ).toMatchObject({
        provider: 'openai',
        modelListState: { status: 'idle' },
      });
    });
  });

  it('forwards customBaseUrl in handleRemoveAiKey so the active custom origin key is removed', async () => {
    setupControllerDom();
    statusCalls.length = 0;
    errorCalls.length = 0;

    const saveAiSettings = vi.fn(async (input) => ({
      key: 'ai' as const,
      enabled: input.enabled,
      provider: input.provider ?? 'custom',
      apiKey: input.apiKey ?? null,
      apiKeys: {},
      customApiKeys: {},
      customBaseUrl: input.customBaseUrl ?? 'https://old-origin.example/v1',
      customAcknowledgedOrigins: ['https://old-origin.example', 'https://active-origin.example'],
      model: input.model ?? 'custom-model',
      updatedAt: Date.now(),
    }));

    const store = {
      listBooks: vi.fn(async () => []),
      listBookmarks: vi.fn(async () => []),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => []),
      getAiSettings: vi.fn(async () => ({
        key: 'ai' as const,
        enabled: true,
        provider: 'custom' as const,
        apiKey: 'old-key',
        apiKeys: {},
        customApiKeys: {
          'https://old-origin.example': 'old-key',
          'https://active-origin.example': 'active-key',
        },
        customBaseUrl: 'https://old-origin.example/v1',
        customAcknowledgedOrigins: ['https://old-origin.example', 'https://active-origin.example'],
        model: 'custom-model',
        updatedAt: 1,
      })),
      saveAiSettings,
      clearAiSettings: vi.fn(async () => {}),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    initKathaApp({ store, positionStore });
    await vi.waitFor(() => {
      expect(store.getAiSettings).toHaveBeenCalledTimes(1);
    });

    // Switch active custom base URL to https://active-origin.example/v1, then remove its key
    capturedReaderHandlers!.onSaveCustomAiUrl?.('https://active-origin.example/v1');
    await vi.waitFor(() => {
      expect(saveAiSettings).toHaveBeenCalledTimes(1);
    });
    saveAiSettings.mockClear();

    capturedReaderHandlers!.onRemoveAiKey?.();
    await vi.waitFor(() => {
      expect(saveAiSettings).toHaveBeenCalledTimes(1);
    });

    expect(saveAiSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: false,
        provider: 'custom',
        apiKey: null,
        customBaseUrl: 'https://active-origin.example/v1',
      }),
    );
  });

  it('aligns AI chapter quotation IDs and merged speaker attributions when Project Gutenberg headers and transcriber notes contain quotes', async () => {
    setupControllerDom();
    whosWhoOpenState = true;
    whosWhoPanelMock.setCharacters.mockClear();

    const frontMatter = [
      'The Project Gutenberg eBook of Harbor Watch',
      'Title: Harbor Watch',
      'Author: Mira Solis',
      'Release date: January 1, 2025',
      '*** START OF THE PROJECT GUTENBERG EBOOK HARBOR WATCH ***',
      '',
      "Transcriber's Note:",
      'Obvious "printer" errors and "archaic" spellings have been retained.',
    ].join('\n');
    const ch1Text = [
      'Chapter 1',
      'Clara Vance stood by the lantern pier while Captain Hale inspected the ropes.',
      'Captain Hale checked the compass and scanned the misty bay.',
      '"Keep the signal lamp lit until dawn."',
      '"We will watch the channel," said Clara Vance.',
    ].join('\n');

    const fullPrefix = `${frontMatter}\n${ch1Text}`;
    const position: BookPosition = {
      sectionIndex: 1,
      characterOffset: ch1Text.length,
    };

    const session = {
      metadata: {
        title: 'Harbor Watch',
        authors: ['Mira Solis'],
      },
      sections: [
        { index: 0, title: 'Front Matter', href: 'front.xhtml' },
        { index: 1, title: 'Chapter 1', href: 'ch1.xhtml' },
      ],
      toc: [],
      sectionCount: 2,
      supportsLayoutSwitching: true,
      currentLayout: () => 'paginated' as const,
      typography: DEFAULT_READING_TYPOGRAPHY,
      currentPosition: () => position,
      goToSection: vi.fn(async () => position),
      goToHref: vi.fn(async () => null),
      nextSection: vi.fn(async () => null),
      prevSection: vi.fn(async () => null),
      nextPage: vi.fn(async () => null),
      prevPage: vi.fn(async () => null),
      setLayout: vi.fn(async () => {}),
      setTypography: vi.fn(),
      clearSearchHighlights: vi.fn(),
      setCharacterNames: vi.fn(),
      onPositionChange: vi.fn(() => () => {}),
      onContentKeydown: vi.fn(() => () => {}),
      readPrefixText: vi.fn(async () => ({
        text: fullPrefix,
        sections: [frontMatter, ch1Text],
      })),
      close: vi.fn(async () => {}),
    } as unknown as BookSession;

    createBookRendererMock.mockImplementation((opts) => {
      capturedRendererOptions = opts;
      return {
        engineName: 'mock',
        open: vi.fn(async () => session),
      } as BookRenderer;
    });

    const store = {
      listBooks: vi.fn(async () => [
        {
          id: 'book-pg-quotes',
          title: 'Harbor Watch',
          authors: ['Mira Solis'],
          fileName: 'harbor-pg.epub',
          byteSize: 1024,
          addedAt: 1,
          lastOpenedAt: 1,
        },
      ]),
      getBook: vi.fn(async () => ({
        metadata: {
          id: 'book-pg-quotes',
          title: 'Harbor Watch',
          authors: ['Mira Solis'],
          fileName: 'harbor-pg.epub',
          byteSize: 1024,
          addedAt: 1,
          lastOpenedAt: 1,
        },
        data: new ArrayBuffer(16),
      })),
      touchBook: vi.fn(async () => {}),
      listBookmarks: vi.fn(async () => []),
      listHighlights: vi.fn(async () => []),
      listIllustrations: vi.fn(async () => []),
      getAiSettings: vi.fn(async () => ({
        key: 'ai' as const,
        enabled: true,
        provider: 'anthropic' as const,
        apiKey: 'test-key-pg',
        model: 'claude-3-5-haiku-latest',
        updatedAt: 1,
      })),
      getAiChapterCache: vi.fn(async () => null),
      saveAiChapterCache: vi.fn(async (input) => ({
        key: `ai-chapter:${input.bookId}:${input.sectionIndex}:${input.configTag ?? ''}`,
        recordKind: 'ai-chapter' as const,
        ...input,
        updatedAt: 1,
      })),
      getAiCorrections: vi.fn(async () => null),
      saveAiCorrections: vi.fn(async (input) => ({
        key: `ai-corrections:${input.bookId}`,
        recordKind: 'ai-corrections' as const,
        ...input,
        updatedAt: 2,
      })),
    } as unknown as LibraryStore;

    const positionStore = {
      reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
      getPosition: vi.fn(async () => null),
      savePosition: vi.fn(async () => {}),
      setActiveBook: vi.fn(async () => {}),
      removeBookPosition: vi.fn(async () => {}),
    } as unknown as ReadingPositionStore;

    const capturedRequests: AiStoryAnalysisRequest[] = [];
    const suggestStoryAnalysis = vi.fn(async (request: AiStoryAnalysisRequest) => {
      capturedRequests.push(request);
      const hale = request.ruleBasedCharacters.find((c) => c.mainName.includes('Hale'));
      const firstQuote = request.quotations?.[0];
      return {
        provider: 'anthropic' as const,
        model: 'claude-3-5-haiku-latest',
        source: 'ai' as const,
        speakerSuggestions:
          hale && firstQuote
            ? [
                {
                  quoteId: firstQuote.id,
                  characterId: hale.id,
                  speaker: hale.mainName,
                  confidence: 'high' as const,
                },
              ]
            : [],
        characterSuggestions: [],
      };
    });

    initKathaApp({
      store,
      positionStore,
      aiProviderFactory: () => ({
        id: 'anthropic',
        displayName: 'Mock Anthropic',
        suggestStoryAnalysis,
      }),
    });
    await vi.waitFor(() => {
      expect(capturedLibraryHandlers).toBeDefined();
    });

    capturedLibraryHandlers!.onReadBook('book-pg-quotes');
    await vi.waitFor(() => {
      expect(shownSessions.length).toBeGreaterThan(0);
    });
    capturedReaderHandlers!.onWhosWhoOpen?.();

    await vi.waitFor(() => {
      expect(suggestStoryAnalysis).toHaveBeenCalledTimes(1);
    });

    const req = capturedRequests[0]!;
    expect(req.quotations?.map((q) => q.id)).toEqual(['quote-1', 'quote-2']);
    expect(req.quotations?.[0]?.text).toContain('Keep the signal lamp lit until dawn.');
    expect(req.ruleBasedAttributions.map((a) => a.quoteId)).toEqual(['quote-1', 'quote-2']);

    await vi.waitFor(() => {
      const lastChars = whosWhoPanelMock.setCharacters.mock.calls.at(-1)?.[0] as
        | Array<{ mainName: string; speakingLineCount: number }>
        | undefined;
      const haleChar = lastChars?.find((c) => c.mainName.includes('Hale'));
      expect(haleChar?.speakingLineCount).toBe(1);
    });
  });

  it('aligns AI quotation IDs with excludedRanges even when the analysis runner omits extractedQuotations', async () => {
    setupControllerDom();
    whosWhoOpenState = true;
    whosWhoPanelMock.setCharacters.mockClear();

    const originalWorker = globalThis.Worker;
    const { analyzeStory } = await import('../analysis/index');

    class WorkerWithoutExtractedQuotations {
      private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

      addEventListener(type: string, listener: (event: unknown) => void): void {
        let set = this.listeners.get(type);
        if (!set) {
          set = new Set();
          this.listeners.set(type, set);
        }
        set.add(listener);
      }

      postMessage(payload: {
        requestId: number;
        text: string;
        authors?: readonly string[];
        bookTitle?: string;
        excludedRanges?: readonly { start: number; end: number }[];
      }): void {
        const result = analyzeStory({
          text: payload.text,
          ...(payload.authors !== undefined ? { authors: payload.authors } : {}),
          ...(payload.bookTitle !== undefined ? { bookTitle: payload.bookTitle } : {}),
          ...(payload.excludedRanges !== undefined ? { excludedRanges: payload.excludedRanges } : {}),
        });
        queueMicrotask(() => {
          for (const listener of this.listeners.get('message') ?? []) {
            listener({ data: { requestId: payload.requestId, result } });
          }
        });
      }

      terminate(): void {}
    }

    globalThis.Worker = WorkerWithoutExtractedQuotations as unknown as typeof Worker;
    try {
      const epubMarkedFront =
        'Editorial preface mentioning "first edition" and "second printing" before the tale.';
      const ch1Text = [
        'Chapter 1',
        'Nadia Chen greeted Tomas Reyes on the station platform.',
        'Tomas Reyes checked his pocket watch beneath the iron canopy.',
        '"The night train leaves in five minutes."',
        '"I have the tickets," said Nadia Chen.',
      ].join('\n');
      const fullPrefix = `${epubMarkedFront}\n${ch1Text}`;
      const position: BookPosition = {
        sectionIndex: 1,
        characterOffset: ch1Text.length,
      };

      const session = {
        metadata: {
          title: 'Night Platform',
          authors: ['Sora Lin'],
        },
        sections: [
          { index: 0, title: 'Preface', href: 'preface.xhtml' },
          { index: 1, title: 'Chapter 1', href: 'ch1.xhtml' },
        ],
        toc: [],
        sectionCount: 2,
        supportsLayoutSwitching: true,
        currentLayout: () => 'paginated' as const,
        typography: DEFAULT_READING_TYPOGRAPHY,
        currentPosition: () => position,
        goToSection: vi.fn(async () => position),
        goToHref: vi.fn(async () => null),
        nextSection: vi.fn(async () => null),
        prevSection: vi.fn(async () => null),
        nextPage: vi.fn(async () => null),
        prevPage: vi.fn(async () => null),
        setLayout: vi.fn(async () => {}),
        setTypography: vi.fn(),
        clearSearchHighlights: vi.fn(),
        setCharacterNames: vi.fn(),
        onPositionChange: vi.fn(() => () => {}),
        onContentKeydown: vi.fn(() => () => {}),
        readPrefixText: vi.fn(async () => ({
          text: fullPrefix,
          sections: [epubMarkedFront, ch1Text],
          excludedRanges: [{ start: 0, end: epubMarkedFront.length }],
        })),
        close: vi.fn(async () => {}),
      } as unknown as BookSession;

      createBookRendererMock.mockImplementation((opts) => {
        capturedRendererOptions = opts;
        return {
          engineName: 'mock',
          open: vi.fn(async () => session),
        } as BookRenderer;
      });

      const store = {
        listBooks: vi.fn(async () => [
          {
            id: 'book-excluded-ranges',
            title: 'Night Platform',
            authors: ['Sora Lin'],
            fileName: 'night-platform.epub',
            byteSize: 1024,
            addedAt: 1,
            lastOpenedAt: 1,
          },
        ]),
        getBook: vi.fn(async () => ({
          metadata: {
            id: 'book-excluded-ranges',
            title: 'Night Platform',
            authors: ['Sora Lin'],
            fileName: 'night-platform.epub',
            byteSize: 1024,
            addedAt: 1,
            lastOpenedAt: 1,
          },
          data: new ArrayBuffer(16),
        })),
        touchBook: vi.fn(async () => {}),
        listBookmarks: vi.fn(async () => []),
        listHighlights: vi.fn(async () => []),
        listIllustrations: vi.fn(async () => []),
        getAiSettings: vi.fn(async () => ({
          key: 'ai' as const,
          enabled: true,
          provider: 'anthropic' as const,
          apiKey: 'test-key-excluded',
          model: 'claude-3-5-haiku-latest',
          updatedAt: 1,
        })),
        getAiChapterCache: vi.fn(async () => null),
        saveAiChapterCache: vi.fn(async (input) => ({
          key: `ai-chapter:${input.bookId}:${input.sectionIndex}:${input.configTag ?? ''}`,
          recordKind: 'ai-chapter' as const,
          ...input,
          updatedAt: 1,
        })),
        getAiCorrections: vi.fn(async () => null),
        saveAiCorrections: vi.fn(async (input) => ({
          key: `ai-corrections:${input.bookId}`,
          recordKind: 'ai-corrections' as const,
          ...input,
          updatedAt: 2,
        })),
      } as unknown as LibraryStore;

      const positionStore = {
        reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, positions: new Map() })),
        getPosition: vi.fn(async () => null),
        savePosition: vi.fn(async () => {}),
        setActiveBook: vi.fn(async () => {}),
        removeBookPosition: vi.fn(async () => {}),
      } as unknown as ReadingPositionStore;

      const capturedRequests: AiStoryAnalysisRequest[] = [];
      const suggestStoryAnalysis = vi.fn(async (request: AiStoryAnalysisRequest) => {
        capturedRequests.push(request);
        const tomas = request.ruleBasedCharacters.find((c) => c.mainName.includes('Tomas'));
        const firstQuote = request.quotations?.[0];
        return {
          provider: 'anthropic' as const,
          model: 'claude-3-5-haiku-latest',
          source: 'ai' as const,
          speakerSuggestions:
            tomas && firstQuote
              ? [
                  {
                    quoteId: firstQuote.id,
                    characterId: tomas.id,
                    speaker: tomas.mainName,
                    confidence: 'high' as const,
                  },
                ]
              : [],
          characterSuggestions: [],
        };
      });

      initKathaApp({
        store,
        positionStore,
        aiProviderFactory: () => ({
          id: 'anthropic',
          displayName: 'Mock Anthropic',
          suggestStoryAnalysis,
        }),
      });
      await vi.waitFor(() => {
        expect(capturedLibraryHandlers).toBeDefined();
      });

      capturedLibraryHandlers!.onReadBook('book-excluded-ranges');
      await vi.waitFor(() => {
        expect(shownSessions.length).toBeGreaterThan(0);
      });
      capturedReaderHandlers!.onWhosWhoOpen?.();

      await vi.waitFor(() => {
        expect(suggestStoryAnalysis).toHaveBeenCalledTimes(1);
      });

      const req = capturedRequests[0]!;
      expect(req.quotations?.map((q) => q.id)).toEqual(['quote-1', 'quote-2']);
      expect(req.quotations?.[0]?.text).toContain('The night train leaves in five minutes.');
      expect(req.ruleBasedAttributions.map((a) => a.quoteId)).toEqual(['quote-1', 'quote-2']);

      await vi.waitFor(() => {
        const lastChars = whosWhoPanelMock.setCharacters.mock.calls.at(-1)?.[0] as
          | Array<{ mainName: string; speakingLineCount: number }>
          | undefined;
        const tomasChar = lastChars?.find((c) => c.mainName.includes('Tomas'));
        expect(tomasChar?.speakingLineCount).toBe(1);
      });
    } finally {
      globalThis.Worker = originalWorker;
    }
  });

  it('warms up analysis during file open and announces opening and post-save status visibly', async () => {
    setupControllerDom();
    statusOptionCalls = [];

    const originalWorker = globalThis.Worker;
    const workerConstructed = vi.fn();
    class SpyWorker {
      constructor() {
        workerConstructed();
      }
      addEventListener() {}
      removeEventListener() {}
      postMessage() {}
      terminate() {}
    }
    globalThis.Worker = SpyWorker as unknown as typeof Worker;

    try {
      const deferredOpen = createDeferred<BookSession>();
      const renderer: BookRenderer = {
        engineName: 'mock',
        open: vi.fn(() => deferredOpen.promise),
      };
      createBookRendererMock.mockReturnValue(renderer);

      const store = {
        listBooks: vi.fn(async () => []),
        getBook: vi.fn(async () => null),
        saveBook: vi.fn(async () => ({
          id: 'book-saved-1',
          title: 'Harbor Light',
          authors: ['Mira Solis'],
          fileName: 'harbor-light.epub',
          sizeBytes: 4,
          addedAt: 1,
          lastOpenedAt: 1,
        })),
        listBookmarks: vi.fn(async () => []),
        listHighlights: vi.fn(async () => []),
        listIllustrations: vi.fn(async () => []),
        removeBook: vi.fn(async () => {}),
        touchBook: vi.fn(async () => {}),
      } as unknown as LibraryStore;

      const positionStore = {
        reconcileOnStartup: vi.fn(async () => ({ activeBookId: null, position: null })),
        getActiveBook: vi.fn(async () => null),
        getPosition: vi.fn(async () => null),
        savePosition: vi.fn(async () => {}),
        removeBookPosition: vi.fn(async () => {}),
        setActiveBook: vi.fn(async () => {}),
      } as unknown as ReadingPositionStore;

      initKathaApp({ store, positionStore });
      await flushMicrotasks();

      const fakeFile = {
        name: 'harbor-light.epub',
        size: 4,
        arrayBuffer: async () => new ArrayBuffer(4),
      } as unknown as File;

      capturedLibraryHandlers!.onFileSelected(fakeFile);
      await flushMicrotasks();

      // Analysis worker warmup starts during book open so worker/module fetches complete before reading interactions.
      expect(workerConstructed).toHaveBeenCalledTimes(1);

      deferredOpen.resolve(createFakeSession('Harbor Light'));
      await vi.waitFor(() => {
        const openingCall = statusOptionCalls.find((c) =>
          c.message.includes('Opened "Harbor Light" — saving to your library.'),
        );
        expect(openingCall).toBeDefined();
        expect(openingCall?.options).toBeUndefined();
      });

      await vi.waitFor(() => {
        const savedCall = statusOptionCalls.find((c) =>
          c.message.includes('Opened "Harbor Light" and saved to your library.'),
        );
        expect(savedCall).toBeDefined();
        expect(savedCall?.options).toBeUndefined();
      });
    } finally {
      globalThis.Worker = originalWorker;
    }
  });
});
