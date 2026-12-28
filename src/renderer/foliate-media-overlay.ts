import type { MediaOverlaySession, MediaOverlaySnapshot, MediaOverlayState } from './contract';
import type { FoliateEngineKind, FoliateRendererElement } from './foliate-lifecycle';
import type { FoliateRoll } from './foliate-roll';
import type {
  EPUB,
  FoliateMediaOverlay,
  FoliateMediaOverlayItem,
  FoliateMediaOverlayTTSContext,
  FoliateMediaOverlayTTSSession,
} from './vendor/foliate-js/epub';
import type { FixedLayout } from './vendor/foliate-js/fixed-layout.js';
import type { Paginator } from './vendor/foliate-js/paginator.js';
import { choosePreferredVoice, type SpeechSynthesisLike } from '../speech/read-aloud';
import { normalizeReadAloudVoiceURI } from '../storage/reading-preferences';

export const DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS = '-epub-media-overlay-active';

export interface MediaOverlayControllerOptions {
  readonly book: EPUB;
  readonly getRendererEl: () => FoliateRendererElement | null;
  readonly getCurrentEngine: () => FoliateEngineKind | null;
  readonly goToSection: (index: number) => Promise<unknown>;
  readonly isClosed: () => boolean;
  readonly bookLanguage?: string | undefined;
  readonly initialVoiceURI?: string | undefined;
  /** Optional `speechSynthesis` override for deterministic testing. */
  readonly synthesis?: SpeechSynthesisLike | null;
  /** Optional utterance factory override for deterministic testing. */
  readonly createUtterance?: ((text: string) => SpeechSynthesisUtterance) | null;
}

export interface MediaOverlayController extends MediaOverlaySession {
  destroy(): void;
}

function splitHrefFragment(href: string): { path: string; fragment: string | null } {
  const hashIndex = href.indexOf('#');
  if (hashIndex === -1) {
    return { path: href, fragment: null };
  }
  const path = href.slice(0, hashIndex);
  const rawFragment = href.slice(hashIndex + 1);
  if (!rawFragment) {
    return { path, fragment: null };
  }
  try {
    return { path, fragment: decodeURIComponent(rawFragment) };
  } catch {
    return { path, fragment: rawFragment };
  }
}

function getElementLocalName(el: Element | null | undefined): string {
  if (!el) {
    return '';
  }
  const raw = typeof el.localName === 'string' && el.localName.length > 0 ? el.localName : el.tagName;
  return typeof raw === 'string' ? raw.toLowerCase() : '';
}

function getPlaybackActiveTargets(doc: Document): Element[] {
  const targets: Element[] = [];
  const root = doc.documentElement;
  if (!root) {
    return targets;
  }
  targets.push(root);
  if (getElementLocalName(root) === 'html') {
    const bodyChildren = doc.body?.children;
    if (bodyChildren && bodyChildren.length === 1) {
      const onlyChild = bodyChildren[0];
      if (onlyChild && getElementLocalName(onlyChild) === 'svg') {
        targets.push(onlyChild);
      }
    }
  }
  return targets;
}

function isFiniteNonZeroRect(
  rect: { left: number; top: number; width: number; height: number } | null | undefined,
): boolean {
  if (!rect) {
    return false;
  }
  return (
    Number.isFinite(rect.left) &&
    Number.isFinite(rect.top) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    (rect.width > 0 || rect.height > 0)
  );
}

function hasScrollableRangeRect(range: Range): boolean {
  if (typeof range.getClientRects === 'function') {
    const rects = range.getClientRects();
    for (let i = 0; i < rects.length; i += 1) {
      if (isFiniteNonZeroRect(rects[i])) {
        return true;
      }
    }
  }
  if (typeof range.getBoundingClientRect === 'function') {
    return isFiniteNonZeroRect(range.getBoundingClientRect());
  }
  return false;
}

function isSectionDocumentHidden(doc: Document): boolean {
  try {
    const frameEl = doc.defaultView?.frameElement as HTMLElement | null | undefined;
    if (!frameEl) {
      return false;
    }
    if (frameEl.style?.display === 'none' || frameEl.parentElement?.style?.display === 'none') {
      return true;
    }
  } catch {
    // Ignore cross-frame or detached errors
  }
  return false;
}

function findLoadedSectionDocument(
  rendererEl: FoliateRendererElement,
  sectionIndex: number,
): Document | null {
  if (!('getContents' in rendererEl) || typeof rendererEl.getContents !== 'function') {
    return null;
  }
  const contents = rendererEl.getContents();
  for (const item of contents) {
    if (item?.doc && item.index === sectionIndex) {
      return item.doc;
    }
  }
  if (contents.length === 1 && contents[0]?.doc && contents[0].index === undefined) {
    return contents[0].doc;
  }
  return null;
}

function resolveDefaultSynthesis(): SpeechSynthesisLike | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const candidate = (window as { speechSynthesis?: Partial<SpeechSynthesisLike> }).speechSynthesis;
  if (
    !candidate ||
    typeof candidate.speak !== 'function' ||
    typeof candidate.cancel !== 'function' ||
    typeof candidate.pause !== 'function' ||
    typeof candidate.resume !== 'function'
  ) {
    return null;
  }
  return candidate as SpeechSynthesisLike;
}

function resolveDefaultUtteranceFactory(): ((text: string) => SpeechSynthesisUtterance) | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const UtteranceCtor = (
    window as { SpeechSynthesisUtterance?: new (text: string) => SpeechSynthesisUtterance }
  ).SpeechSynthesisUtterance;
  if (typeof UtteranceCtor !== 'function') {
    return null;
  }
  return (text: string) => new UtteranceCtor(text);
}

function normalizeBookLanguage(language: string | string[] | undefined): string | undefined {
  if (typeof language === 'string') {
    const trimmed = language.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(language)) {
    for (const item of language) {
      if (typeof item === 'string' && item.trim().length > 0) {
        return item.trim();
      }
    }
  }
  return undefined;
}

function resolveElementLanguage(el: Element | null, doc: Document): string | undefined {
  let current: Element | null = el;
  while (current) {
    const lang =
      current.getAttribute?.('lang')?.trim() || current.getAttribute?.('xml:lang')?.trim();
    if (lang) {
      return lang;
    }
    current = (current as { parentElement?: Element | null }).parentElement ?? null;
  }
  const rootLang =
    doc.documentElement?.getAttribute?.('lang')?.trim() ||
    doc.documentElement?.getAttribute?.('xml:lang')?.trim();
  return rootLang || undefined;
}

function extractReadableText(el: Element | null): string {
  if (!el) {
    return '';
  }
  const raw = typeof el.textContent === 'string' ? el.textContent : '';
  return raw.replace(/\s+/g, ' ').trim();
}

/**
 * Wraps foliate-js `EPUB.getMediaOverlay()` with section synchronization,
 * active-element highlighting (`-epub-media-overlay-active` + `media:active-class`),
 * document-level `media:playback-active-class`, paginated/scrolled viewport following,
 * and subscriber notifications.
 */
export function createMediaOverlayController(
  options: MediaOverlayControllerOptions,
): MediaOverlayController | null {
  const { book, getRendererEl, getCurrentEngine, goToSection, isClosed } = options;

  const hasAnyOverlay = book.sections.some((section) => Boolean(section.mediaOverlay));
  if (!hasAnyOverlay || typeof book.getMediaOverlay !== 'function') {
    return null;
  }

  const overlay: FoliateMediaOverlay = book.getMediaOverlay();
  const customActiveClass =
    typeof book.media?.activeClass === 'string' && book.media.activeClass.trim().length > 0
      ? book.media.activeClass.trim()
      : null;
  const playbackActiveClass =
    typeof book.media?.playbackActiveClass === 'string' &&
    book.media.playbackActiveClass.trim().length > 0
      ? book.media.playbackActiveClass.trim()
      : null;
  const resolvedBookLanguage =
    normalizeBookLanguage(options.bookLanguage) ?? normalizeBookLanguage(book.metadata?.language);

  let state: MediaOverlayState = 'idle';
  let activeSectionIndex = 0;
  let activeHref: string | null = null;
  let playbackRate = 1;
  let preferredVoiceURI = normalizeReadAloudVoiceURI(options.initialVoiceURI);
  let highlightedElement: Element | null = null;
  let playbackActiveDoc: Document | null = null;
  let highlightToken = 0;
  let inFlightHighlightHref: string | null = null;
  let activeTtsRestart: (() => void) | null = null;

  const listeners = new Set<(snapshot: MediaOverlaySnapshot) => void>();

  const getState = (): MediaOverlayState => state;

  const getSnapshot = (): MediaOverlaySnapshot => ({
    state,
    sectionIndex: activeSectionIndex,
    activeHref,
    rate: playbackRate,
  });

  const emit = (): void => {
    const snapshot = getSnapshot();
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch {
        // Isolate subscriber errors
      }
    }
  };

  const clearElementHighlight = (): void => {
    if (!highlightedElement) {
      return;
    }
    const el = highlightedElement;
    highlightedElement = null;
    try {
      el.classList.remove(DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS);
      if (customActiveClass && customActiveClass !== DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS) {
        el.classList.remove(customActiveClass);
      }
    } catch {
      // Ignore detached document errors
    }
  };

  const clearPlaybackActiveClass = (): void => {
    if (!playbackActiveDoc) {
      return;
    }
    const doc = playbackActiveDoc;
    playbackActiveDoc = null;
    if (!playbackActiveClass) {
      return;
    }
    let targets: Element[] = [];
    try {
      targets = getPlaybackActiveTargets(doc);
    } catch {
      return;
    }
    for (const target of targets) {
      try {
        target.classList?.remove(playbackActiveClass);
      } catch {
        // Ignore detached document errors
      }
    }
  };

  const applyPlaybackActiveClass = (doc: Document | null): void => {
    if (!playbackActiveClass) {
      return;
    }
    if (playbackActiveDoc && playbackActiveDoc !== doc) {
      clearPlaybackActiveClass();
    }
    if (!doc) {
      return;
    }
    try {
      const targets = getPlaybackActiveTargets(doc);
      if (targets.length === 0) {
        return;
      }
      for (const target of targets) {
        target.classList?.add(playbackActiveClass);
      }
      playbackActiveDoc = doc;
    } catch {
      // Ignore detached document errors
    }
  };

  const resolveSectionIndexForPath = (path: string): number => {
    const exact = book.sections.findIndex((section) => section.id === path);
    if (exact !== -1) {
      return exact;
    }
    const resolved = book.resolveHref?.(path);
    if (resolved && typeof resolved.index === 'number' && resolved.index >= 0) {
      return resolved.index;
    }
    return -1;
  };

  const applyHighlightForItem = async (item: FoliateMediaOverlayItem | null | undefined): Promise<void> => {
    const token = ++highlightToken;
    clearElementHighlight();
    if (!item || typeof item.text !== 'string' || isClosed()) {
      inFlightHighlightHref = null;
      return;
    }

    const { path, fragment } = splitHrefFragment(item.text);
    const sectionIndex = resolveSectionIndexForPath(path);
    if (sectionIndex < 0) {
      inFlightHighlightHref = null;
      return;
    }

    inFlightHighlightHref = item.text;
    activeSectionIndex = sectionIndex;
    activeHref = item.text;
    emit();

    try {
      let rendererEl = getRendererEl();
      if (!rendererEl) {
        return;
      }

      let doc = findLoadedSectionDocument(rendererEl, sectionIndex);
      if (!doc || isSectionDocumentHidden(doc)) {
        try {
          await goToSection(sectionIndex);
        } catch {
          return;
        }
        if (token !== highlightToken || isClosed()) {
          return;
        }
        rendererEl = getRendererEl();
        if (!rendererEl) {
          return;
        }
        doc = findLoadedSectionDocument(rendererEl, sectionIndex);
      }
      if (!doc || token !== highlightToken || isClosed()) {
        return;
      }

      applyPlaybackActiveClass(doc);

      const targetEl = fragment
        ? (doc.getElementById(fragment) ?? book.getTOCFragment?.(doc, fragment) ?? null)
        : doc.body;
      if (!targetEl) {
        return;
      }

      targetEl.classList.add(DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS);
      if (customActiveClass && customActiveClass !== DEFAULT_MEDIA_OVERLAY_ACTIVE_CLASS) {
        targetEl.classList.add(customActiveClass);
      }
      highlightedElement = targetEl;

      if (typeof doc.createRange === 'function') {
        try {
          const range = doc.createRange();
          range.selectNodeContents(targetEl);
          if (hasScrollableRangeRect(range)) {
            const engine = getCurrentEngine();
            if (engine === 'paginator') {
              const paginator = rendererEl as Paginator;
              await paginator.scrollRangeIntoView?.(range);
            } else if (engine === 'roll') {
              const roll = rendererEl as FoliateRoll;
              roll.scrollRangeIntoView?.(sectionIndex, range);
            } else if (engine === 'fxl') {
              const fxl = rendererEl as FixedLayout;
              fxl.scrollRangeIntoView?.(sectionIndex, range);
            }
          }
        } catch {
          // Non-fatal in minimal DOM environments
        }
      }
    } finally {
      if (token === highlightToken) {
        inFlightHighlightHref = null;
      }
    }
  };

  const handleHighlightEvent = (event: Event): void => {
    if (isClosed() || state === 'idle') {
      return;
    }
    const detail = (event as CustomEvent<FoliateMediaOverlayItem | undefined>).detail;
    if (detail?.text && detail.text === inFlightHighlightHref) {
      return;
    }
    void applyHighlightForItem(detail);
  };

  const handleUnhighlightEvent = (): void => {
    clearElementHighlight();
  };

  const handleErrorEvent = (): void => {
    if (isClosed()) {
      return;
    }
    // Keep going cleanly if an individual audio resource fails; if idle, ignore.
    if (state !== 'idle') {
      highlightToken += 1;
      inFlightHighlightHref = null;
      state = 'idle';
      clearElementHighlight();
      clearPlaybackActiveClass();
      emit();
    }
  };

  const handleEndEvent = (): void => {
    if (isClosed()) {
      return;
    }
    highlightToken += 1;
    inFlightHighlightHref = null;
    clearElementHighlight();
    clearPlaybackActiveClass();
    if (state !== 'idle' || activeHref !== null) {
      state = 'idle';
      activeHref = null;
      emit();
    }
  };

  overlay.addEventListener('highlight', handleHighlightEvent);
  overlay.addEventListener('unhighlight', handleUnhighlightEvent);
  overlay.addEventListener('error', handleErrorEvent);
  overlay.addEventListener('end', handleEndEvent);

  const handleTTSFallback = async (
    item: FoliateMediaOverlayItem,
    context: FoliateMediaOverlayTTSContext,
  ): Promise<FoliateMediaOverlayTTSSession | null> => {
    if (isClosed() || typeof item?.text !== 'string') {
      return null;
    }

    const synthesis =
      options.synthesis !== undefined ? options.synthesis : resolveDefaultSynthesis();
    const createUtterance =
      options.createUtterance !== undefined
        ? options.createUtterance
        : resolveDefaultUtteranceFactory();
    if (!synthesis || !createUtterance) {
      context.onError(new Error('Read aloud is not supported in this browser.'));
      return null;
    }

    const { path, fragment } = splitHrefFragment(item.text);
    const sectionIndex = resolveSectionIndexForPath(path);
    if (sectionIndex < 0) {
      queueMicrotask(() => context.onEnd());
      return null;
    }

    let rendererEl = getRendererEl();
    if (!rendererEl) {
      queueMicrotask(() => context.onEnd());
      return null;
    }

    let doc = findLoadedSectionDocument(rendererEl, sectionIndex);
    if (!doc) {
      try {
        await goToSection(sectionIndex);
      } catch {
        queueMicrotask(() => context.onEnd());
        return null;
      }
      if (isClosed()) {
        return null;
      }
      rendererEl = getRendererEl();
      if (!rendererEl) {
        queueMicrotask(() => context.onEnd());
        return null;
      }
      doc = findLoadedSectionDocument(rendererEl, sectionIndex);
    }

    if (!doc || isClosed()) {
      queueMicrotask(() => context.onEnd());
      return null;
    }

    const targetEl = fragment
      ? (doc.getElementById?.(fragment) ?? book.getTOCFragment?.(doc, fragment) ?? null)
      : doc.body;
    const text = extractReadableText(targetEl);
    if (!text) {
      queueMicrotask(() => context.onEnd());
      return null;
    }

    const elementLanguage = resolveElementLanguage(targetEl, doc);

    let sessionActive = true;
    let isPaused = context.paused;
    let hasSpoken = false;
    let settingsChangedWhilePaused = false;
    let currentRate = context.rate;
    let utteranceToken = 0;
    let activeUtterance: SpeechSynthesisUtterance | null = null;

    const detachActiveUtterance = (): void => {
      if (activeUtterance) {
        activeUtterance.onend = null;
        activeUtterance.onerror = null;
        activeUtterance = null;
      }
    };

    const cancelCurrentUtterance = (): void => {
      detachActiveUtterance();
      try {
        synthesis.cancel();
      } catch {
        // Ignore browser synthesis cancel errors
      }
    };

    const speakUtterance = (): void => {
      if (!sessionActive || isPaused || isClosed()) {
        return;
      }
      const token = ++utteranceToken;
      let utterance: SpeechSynthesisUtterance;
      try {
        utterance = createUtterance(text);
      } catch (err) {
        sessionActive = false;
        activeTtsRestart = null;
        context.onError(err);
        return;
      }

      utterance.rate = currentRate;
      const availableVoices =
        typeof synthesis.getVoices === 'function' ? synthesis.getVoices() : [];
      const selectedVoice = choosePreferredVoice(availableVoices, {
        preferredVoiceURI,
        bookLanguage: resolvedBookLanguage,
        sentenceLanguage: elementLanguage,
      });
      if (selectedVoice) {
        utterance.voice = selectedVoice;
      }
      if (elementLanguage) {
        utterance.lang = elementLanguage;
      } else if (resolvedBookLanguage) {
        utterance.lang = resolvedBookLanguage;
      } else if (selectedVoice?.lang) {
        utterance.lang = selectedVoice.lang;
      }

      utterance.onend = () => {
        if (!sessionActive || token !== utteranceToken || isPaused) {
          return;
        }
        detachActiveUtterance();
        sessionActive = false;
        activeTtsRestart = null;
        context.onEnd();
      };

      utterance.onerror = (event: Event) => {
        if (!sessionActive || token !== utteranceToken) {
          return;
        }
        const errorCode = (event as { readonly error?: string } | undefined)?.error;
        if (errorCode === 'canceled' || errorCode === 'interrupted') {
          return;
        }
        detachActiveUtterance();
        sessionActive = false;
        activeTtsRestart = null;
        context.onError(event);
      };

      activeUtterance = utterance;
      hasSpoken = true;
      settingsChangedWhilePaused = false;
      try {
        synthesis.speak(utterance);
      } catch (err) {
        detachActiveUtterance();
        sessionActive = false;
        activeTtsRestart = null;
        context.onError(err);
      }
    };

    const restartCurrent = (): void => {
      if (!sessionActive) {
        return;
      }
      if (isPaused) {
        settingsChangedWhilePaused = true;
        return;
      }
      utteranceToken += 1;
      cancelCurrentUtterance();
      speakUtterance();
    };

    activeTtsRestart = restartCurrent;

    if (!isPaused) {
      speakUtterance();
    }

    return {
      pause(): void {
        if (!sessionActive || isPaused) {
          return;
        }
        isPaused = true;
        if (hasSpoken) {
          try {
            synthesis.pause();
          } catch {
            // Ignore browser synthesis pause errors
          }
        }
      },
      resume(): void {
        if (!sessionActive || !isPaused) {
          return;
        }
        isPaused = false;
        if (!hasSpoken || settingsChangedWhilePaused) {
          utteranceToken += 1;
          cancelCurrentUtterance();
          speakUtterance();
          return;
        }
        try {
          synthesis.resume();
        } catch {
          utteranceToken += 1;
          cancelCurrentUtterance();
          speakUtterance();
        }
      },
      stop(): void {
        if (!sessionActive) {
          return;
        }
        sessionActive = false;
        utteranceToken += 1;
        if (activeTtsRestart === restartCurrent) {
          activeTtsRestart = null;
        }
        cancelCurrentUtterance();
      },
      setRate(nextRate: number): void {
        if (!Number.isFinite(nextRate) || nextRate <= 0 || nextRate === currentRate) {
          return;
        }
        currentRate = nextRate;
        restartCurrent();
      },
    };
  };

  overlay.setTTSHandler?.(handleTTSFallback);

  const findNextOverlaySection = (fromSectionIndex: number): number => {
    const start = Math.max(0, fromSectionIndex);
    for (let i = start; i < book.sections.length; i += 1) {
      if (book.sections[i]?.mediaOverlay) {
        return i;
      }
    }
    return -1;
  };

  const start = async (sectionIndex = 0, targetFragment?: string): Promise<boolean> => {
    if (isClosed()) {
      return false;
    }
    const targetSection = findNextOverlaySection(sectionIndex);
    if (targetSection < 0) {
      return false;
    }

    // Reset paused state inside foliate-js MediaOverlay so `canplaythrough` starts playback.
    if (state === 'paused') {
      overlay.stop();
    }

    state = 'playing';
    activeSectionIndex = targetSection;
    overlay.setRate(playbackRate);
    emit();

    const normalizedFragment =
      typeof targetFragment === 'string' && targetFragment.trim().length > 0
        ? targetFragment.trim().replace(/^#/, '')
        : null;

    const rendererEl = getRendererEl();
    const loadedDoc =
      rendererEl && targetSection === sectionIndex
        ? findLoadedSectionDocument(rendererEl, targetSection)
        : null;
    if (loadedDoc) {
      applyPlaybackActiveClass(loadedDoc);
    }

    if (normalizedFragment && targetSection === sectionIndex) {
      const targetEl = loadedDoc
        ? (loadedDoc.getElementById?.(normalizedFragment) ??
          book.getTOCFragment?.(loadedDoc, normalizedFragment) ??
          null)
        : null;
      let matched = false;
      await overlay.start(targetSection, (item) => {
        const { fragment } = splitHrefFragment(item.text);
        if (fragment === normalizedFragment) {
          matched = true;
          return true;
        }
        if (targetEl && fragment && loadedDoc) {
          const itemEl = loadedDoc.getElementById?.(fragment);
          if (
            itemEl &&
            (targetEl.contains?.(itemEl) ||
              (typeof targetEl.compareDocumentPosition === 'function' &&
                Boolean(targetEl.compareDocumentPosition(itemEl) & 4)))
          ) {
            matched = true;
            return true;
          }
        }
        return false;
      });
      if (!matched && !isClosed() && state === 'playing') {
        await overlay.start(targetSection);
      }
    } else if (loadedDoc && targetSection === sectionIndex) {
      const view = loadedDoc.defaultView;
      const frameEl = view?.frameElement as HTMLElement | null | undefined;
      const frameRect =
        frameEl && typeof frameEl.getBoundingClientRect === 'function'
          ? frameEl.getBoundingClientRect()
          : null;
      const topWin = view?.top ?? view;
      const viewHeight = topWin?.innerHeight ?? 800;
      const viewWidth = topWin?.innerWidth ?? view?.innerWidth ?? 1200;

      interface RectLike {
        readonly left: number;
        readonly right: number;
        readonly top: number;
        readonly bottom: number;
        readonly width: number;
        readonly height: number;
      }

      const getElementRects = (el: Element): RectLike[] => {
        if (typeof el.getClientRects === 'function') {
          const raw = el.getClientRects();
          const nonZero: RectLike[] = [];
          for (let i = 0; i < raw.length; i += 1) {
            const r = raw[i];
            if (
              r &&
              Number.isFinite(r.left) &&
              Number.isFinite(r.right) &&
              Number.isFinite(r.top) &&
              Number.isFinite(r.bottom) &&
              r.width > 0 &&
              r.height > 0
            ) {
              nonZero.push(r);
            }
          }
          if (nonZero.length > 0) {
            return nonZero;
          }
        }
        if (typeof el.getBoundingClientRect === 'function') {
          const r = el.getBoundingClientRect();
          if (
            r &&
            Number.isFinite(r.left) &&
            Number.isFinite(r.right) &&
            Number.isFinite(r.top) &&
            Number.isFinite(r.bottom) &&
            (r.width > 0 || r.height > 0)
          ) {
            return [r];
          }
        }
        return [];
      };

      const engine = getCurrentEngine();
      const paginator = engine === 'paginator' && rendererEl ? (rendererEl as Paginator) : null;
      const usePaginatedBounds = Boolean(
        paginator &&
          paginator.scrolled === false &&
          typeof paginator.size === 'number' &&
          Number.isFinite(paginator.size) &&
          paginator.size > 0 &&
          typeof paginator.start === 'number' &&
          Number.isFinite(paginator.start) &&
          typeof paginator.end === 'number' &&
          Number.isFinite(paginator.end),
      );

      let isRectVisible: (rect: RectLike) => boolean;
      if (usePaginatedBounds && paginator) {
        const size = paginator.size!;
        const start = paginator.start!;
        const end = paginator.end!;
        const pages = typeof paginator.pages === 'number' && paginator.pages > 0 ? paginator.pages : 0;
        const bodyStyle =
          typeof view?.getComputedStyle === 'function' && loadedDoc.body
            ? view.getComputedStyle(loadedDoc.body)
            : null;
        const rootStyle =
          typeof view?.getComputedStyle === 'function' && loadedDoc.documentElement
            ? view.getComputedStyle(loadedDoc.documentElement)
            : null;
        const writingMode = bodyStyle?.writingMode || rootStyle?.writingMode || '';
        const isVertical = writingMode.startsWith('vertical');
        const isRtl =
          !isVertical &&
          (book.dir === 'rtl' ||
            bodyStyle?.direction === 'rtl' ||
            rootStyle?.direction === 'rtl' ||
            loadedDoc.documentElement?.getAttribute?.('dir') === 'rtl');
        const frameViewportHeight =
          typeof view?.innerHeight === 'number' && view.innerHeight > 0 ? view.innerHeight : 0;
        const frameViewportWidth =
          typeof view?.innerWidth === 'number' && view.innerWidth > 0 ? view.innerWidth : 0;

        if (isVertical) {
          const pageStart = start - size;
          const pageEnd = end - size;
          isRectVisible = (r) =>
            r.bottom > pageStart + 1 &&
            r.top < pageEnd - 1 &&
            (frameViewportWidth <= 0 || (r.right > 1 && r.left < frameViewportWidth - 1));
        } else if (isRtl && pages > 0) {
          const pxSize = pages * size;
          const pageStart = start + size;
          const pageEnd = end + size;
          isRectVisible = (r) => {
            const mappedLeft = pxSize - r.right;
            const mappedRight = pxSize - r.left;
            return (
              mappedRight > pageStart + 1 &&
              mappedLeft < pageEnd - 1 &&
              (frameViewportHeight <= 0 || (r.bottom > 1 && r.top < frameViewportHeight - 1))
            );
          };
        } else {
          const pageStart = start - size;
          const pageEnd = end - size;
          isRectVisible = (r) =>
            r.right > pageStart + 1 &&
            r.left < pageEnd - 1 &&
            (frameViewportHeight <= 0 || (r.bottom > 1 && r.top < frameViewportHeight - 1));
        }
      } else if (frameRect) {
        let clipLeft = 0;
        let clipRight = viewWidth;
        let clipTop = 64;
        let clipBottom = viewHeight;
        if (rendererEl && typeof rendererEl.getBoundingClientRect === 'function') {
          const rendererRect = rendererEl.getBoundingClientRect();
          if (
            rendererRect &&
            Number.isFinite(rendererRect.left) &&
            Number.isFinite(rendererRect.right) &&
            Number.isFinite(rendererRect.top) &&
            Number.isFinite(rendererRect.bottom) &&
            rendererRect.width > 0 &&
            rendererRect.height > 0
          ) {
            clipLeft = Math.max(clipLeft, rendererRect.left);
            clipRight = Math.min(clipRight, rendererRect.right);
            clipTop = Math.max(clipTop, rendererRect.top);
            clipBottom = Math.min(clipBottom, rendererRect.bottom);
          }
        }
        isRectVisible = (r) => {
          const absLeft = frameRect.left + r.left;
          const absRight = frameRect.left + r.right;
          const absTop = frameRect.top + r.top;
          const absBottom = frameRect.top + r.bottom;
          return (
            absRight > clipLeft + 1 &&
            absLeft < clipRight - 1 &&
            absBottom > clipTop + 1 &&
            absTop < clipBottom - 1
          );
        };
      } else {
        isRectVisible = (r) => r.right > 0 && r.left < viewWidth && r.bottom > 0 && r.top < viewHeight;
      }

      let matched = false;
      let firstIntersectingFragment: string | null = null;
      await overlay.start(targetSection, (item) => {
        const { fragment } = splitHrefFragment(item.text);
        if (!fragment) {
          return false;
        }
        const itemEl = loadedDoc.getElementById?.(fragment);
        if (!itemEl) {
          return false;
        }
        const rects = getElementRects(itemEl);
        if (rects.length === 0) {
          return false;
        }
        if (isRectVisible(rects[0]!)) {
          matched = true;
          return true;
        }
        if (!firstIntersectingFragment && rects.some((r) => isRectVisible(r))) {
          firstIntersectingFragment = fragment;
        }
        return false;
      });
      if (!matched && firstIntersectingFragment && !isClosed() && state === 'playing') {
        const fallbackFragment = firstIntersectingFragment;
        await overlay.start(targetSection, (item) => {
          const { fragment } = splitHrefFragment(item.text);
          if (fragment === fallbackFragment) {
            matched = true;
            return true;
          }
          return false;
        });
      }
      if (!matched && !isClosed() && state === 'playing') {
        await overlay.start(targetSection);
      }
    } else {
      await overlay.start(targetSection);
    }

    return !isClosed() && state === 'playing';
  };

  const pause = (): boolean => {
    if (state !== 'playing') {
      return false;
    }
    state = 'paused';
    overlay.pause();
    emit();
    return true;
  };

  const resume = (): boolean => {
    if (isClosed() || state !== 'paused') {
      return false;
    }
    state = 'playing';
    overlay.resume();
    emit();
    return true;
  };

  const stop = (): void => {
    highlightToken += 1;
    inFlightHighlightHref = null;
    clearElementHighlight();
    clearPlaybackActiveClass();
    if (state === 'idle') {
      return;
    }
    state = 'idle';
    overlay.stop();
    emit();
  };

  const nextPhrase = async (): Promise<boolean> => {
    if (isClosed() || state === 'idle') {
      return false;
    }
    overlay.next();
    return true;
  };

  const previousPhrase = async (): Promise<boolean> => {
    if (isClosed() || state === 'idle') {
      return false;
    }
    overlay.prev();
    return true;
  };

  const setRate = (rate: number): number => {
    if (!Number.isFinite(rate) || rate <= 0) {
      return playbackRate;
    }
    playbackRate = Math.min(4, Math.max(0.5, rate));
    overlay.setRate(playbackRate);
    emit();
    return playbackRate;
  };

  const setVoiceURI = (voiceURI: string | undefined): void => {
    const normalized = normalizeReadAloudVoiceURI(voiceURI);
    if (normalized === preferredVoiceURI) {
      return;
    }
    preferredVoiceURI = normalized;
    activeTtsRestart?.();
  };

  const subscribe = (listener: (snapshot: MediaOverlaySnapshot) => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const destroy = (): void => {
    stop();
    activeTtsRestart = null;
    overlay.setTTSHandler?.(null);
    overlay.removeEventListener('highlight', handleHighlightEvent);
    overlay.removeEventListener('unhighlight', handleUnhighlightEvent);
    overlay.removeEventListener('error', handleErrorEvent);
    overlay.removeEventListener('end', handleEndEvent);
    listeners.clear();
  };

  return {
    getState,
    getSnapshot,
    start,
    pause,
    resume,
    stop,
    nextPhrase,
    previousPhrase,
    setRate,
    setVoiceURI,
    subscribe,
    destroy,
  };
}
