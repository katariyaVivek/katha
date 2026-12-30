import type { BookSentence, ReadAloudWordBoundary } from '../renderer/contract';
import {
  DEFAULT_READ_ALOUD_RATE,
  normalizeReadAloudRate,
  normalizeReadAloudVoiceURI,
} from '../storage/reading-preferences';

export type { ReadAloudWordBoundary };

/** Playback lifecycle state for on-device read-aloud. */
export type ReadAloudState = 'idle' | 'playing' | 'paused';

/** Serializable voice option exposed to the reader UI. */
export interface ReadAloudVoiceOption {
  readonly voiceURI: string;
  readonly name: string;
  readonly lang: string;
  readonly default: boolean;
  readonly localService: boolean;
}

/** Snapshot of read-aloud playback state emitted to listeners. */
export interface ReadAloudSnapshot {
  readonly state: ReadAloudState;
  readonly supported: boolean;
  readonly currentSentence: BookSentence | null;
  readonly currentWord: ReadAloudWordBoundary | null;
  readonly currentIndex: number;
  readonly totalSentences: number;
  readonly rate: number;
  readonly voiceURI: string | undefined;
}

/** Minimal browser `SpeechSynthesis` surface required by the controller. */
export interface SpeechSynthesisLike {
  speak(utterance: SpeechSynthesisUtterance): void;
  cancel(): void;
  pause(): void;
  resume(): void;
  getVoices?(): SpeechSynthesisVoice[];
  addEventListener?(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener?(type: string, listener: EventListenerOrEventListenerObject): void;
  onvoiceschanged?: ((this: SpeechSynthesis, ev: Event) => unknown) | null;
}

export interface PlaySentencesOptions {
  readonly startIndex?: number;
}

export interface ReadAloudControllerOptions {
  /** Optional `speechSynthesis` override for deterministic testing. */
  readonly synthesis?: SpeechSynthesisLike | null;
  /** Optional utterance factory override for deterministic testing. */
  readonly createUtterance?: ((text: string) => SpeechSynthesisUtterance) | null;
  /** Initial speech rate multiplier (clamped to supported range, default `1`). */
  readonly initialRate?: number;
  /** Initial explicit voice URI, or `undefined` for automatic book-language selection. */
  readonly initialVoiceURI?: string | undefined;
  /** Default book language tag (e.g. `en`, `fr-CA`) preferred when choosing a default voice. */
  readonly bookLanguage?: string | undefined;
  /** Invoked whenever playback state or the active sentence changes. */
  readonly onStateChange?: (snapshot: ReadAloudSnapshot) => void;
  /** Invoked when a speech synthesis word boundary event fires for the active sentence. */
  readonly onWordBoundary?: (sentence: BookSentence, boundary: ReadAloudWordBoundary | null) => void;
  /** Invoked when the available browser voices list changes. */
  readonly onVoicesChange?: (voices: readonly ReadAloudVoiceOption[]) => void;
  /**
   * Invoked when all queued sentences in the current section finish speaking naturally.
   * Return `true` (or a Promise resolving to `true`) if playback continues into another section;
   * otherwise the controller transitions to `idle` and invokes `onComplete`.
   */
  readonly onSectionComplete?: (completedSectionIndex: number) => boolean | Promise<boolean>;
  /** Invoked when all queued sentences finish speaking naturally and no further section continues. */
  readonly onComplete?: () => void;
  /** Invoked when speech synthesis is unavailable or fails during playback. */
  readonly onError?: (message: string) => void;
}

export interface ReadAloudController {
  readonly isSupported: boolean;
  getState(): ReadAloudState;
  getSnapshot(): ReadAloudSnapshot;
  getRate(): number;
  setRate(rate: number): number;
  getVoiceURI(): string | undefined;
  setVoiceURI(voiceURI: string | undefined): string | undefined;
  setBookLanguage(language: string | undefined): void;
  getVoices(): readonly ReadAloudVoiceOption[];
  play(sentences: readonly BookSentence[], options?: PlaySentencesOptions): boolean;
  pause(): boolean;
  resume(): boolean;
  toggle(sentences?: readonly BookSentence[]): boolean;
  nextSentence(): boolean;
  previousSentence(): boolean;
  stop(): void;
  subscribe(listener: (snapshot: ReadAloudSnapshot) => void): () => void;
  destroy(): void;
}

function normalizeLanguageTag(language?: string | null): string | undefined {
  if (typeof language !== 'string') {
    return undefined;
  }
  const normalized = language.trim().replace(/_/g, '-').toLowerCase();
  return normalized.length > 0 ? normalized : undefined;
}

function primaryLanguageSubtag(normalizedTag: string): string {
  const dashIndex = normalizedTag.indexOf('-');
  return dashIndex >= 0 ? normalizedTag.slice(0, dashIndex) : normalizedTag;
}

function hasVoiceForLanguage(voices: readonly SpeechSynthesisVoice[], language: string): boolean {
  const normalized = normalizeLanguageTag(language);
  if (!normalized) {
    return false;
  }
  const primary = primaryLanguageSubtag(normalized);
  return voices.some((voice) => {
    const voiceLang = normalizeLanguageTag(voice.lang);
    return voiceLang !== undefined && (voiceLang === normalized || primaryLanguageSubtag(voiceLang) === primary);
  });
}

function formatLanguageDisplayName(language: string): string {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
      const display = new Intl.DisplayNames(['en'], { type: 'language' });
      const name = display.of(language);
      if (typeof name === 'string' && name.trim().length > 0 && name.toLowerCase() !== language.toLowerCase()) {
        return name;
      }
    }
  } catch {
    // Fall back to raw BCP-47 tag
  }
  return language;
}

/**
 * Selects the best matching `SpeechSynthesisVoice`:
 * 1. Exact `preferredVoiceURI` match if explicitly chosen by the reader and still available.
 * 2. Exact BCP-47 language tag match against `sentenceLanguage` or `bookLanguage`.
 * 3. Primary language subtag match (e.g. `fr` matches `fr-FR`, `fr-CA`).
 * 4. Browser default voice (`voice.default === true`), or first available voice.
 */
export function choosePreferredVoice(
  voices: readonly SpeechSynthesisVoice[],
  options?: {
    readonly preferredVoiceURI?: string | undefined;
    readonly bookLanguage?: string | undefined;
    readonly sentenceLanguage?: string | undefined;
  },
): SpeechSynthesisVoice | null {
  if (voices.length === 0) {
    return null;
  }

  const preferredURI = normalizeReadAloudVoiceURI(options?.preferredVoiceURI);
  if (preferredURI !== undefined) {
    const exactVoice = voices.find((voice) => voice.voiceURI === preferredURI);
    if (exactVoice) {
      return exactVoice;
    }
  }

  const candidateLanguages = [
    normalizeLanguageTag(options?.sentenceLanguage),
    normalizeLanguageTag(options?.bookLanguage),
  ].filter((lang): lang is string => lang !== undefined);

  const scoreVoiceTieBreak = (voice: SpeechSynthesisVoice): number =>
    (voice.localService ? 2 : 0) + (voice.default ? 1 : 0);

  for (const targetLang of candidateLanguages) {
    // 1. Exact language match (e.g. fr-ca === fr-ca)
    const exactMatches = voices.filter((voice) => normalizeLanguageTag(voice.lang) === targetLang);
    if (exactMatches.length > 0) {
      return [...exactMatches].sort((a, b) => scoreVoiceTieBreak(b) - scoreVoiceTieBreak(a))[0]!;
    }

    // 2. Primary subtag match (e.g. fr matches fr-fr or en-gb matches en-us)
    const targetPrimary = primaryLanguageSubtag(targetLang);
    const primaryMatches = voices.filter((voice) => {
      const voiceLang = normalizeLanguageTag(voice.lang);
      return voiceLang !== undefined && primaryLanguageSubtag(voiceLang) === targetPrimary;
    });
    if (primaryMatches.length > 0) {
      return [...primaryMatches].sort((a, b) => {
        const aExactPrimary = normalizeLanguageTag(a.lang) === targetPrimary ? 4 : 0;
        const bExactPrimary = normalizeLanguageTag(b.lang) === targetPrimary ? 4 : 0;
        return bExactPrimary + scoreVoiceTieBreak(b) - (aExactPrimary + scoreVoiceTieBreak(a));
      })[0]!;
    }
  }

  return voices.find((voice) => voice.default) ?? voices[0] ?? null;
}

/**
 * Resolves a word boundary `(charIndex, charLength)` against `sentenceText`.
 * When the browser omits `charLength` or reports `0`, derives the word length
 * from `sentenceText` starting at `charIndex`.
 */
export function resolveWordBoundary(
  sentenceText: string,
  charIndex: unknown,
  charLength?: unknown,
): ReadAloudWordBoundary | null {
  if (
    typeof charIndex !== 'number' ||
    !Number.isFinite(charIndex) ||
    !Number.isInteger(charIndex) ||
    charIndex < 0 ||
    charIndex >= sentenceText.length
  ) {
    return null;
  }

  let length: number;
  if (typeof charLength === 'number' && Number.isFinite(charLength) && charLength > 0) {
    length = Math.min(Math.floor(charLength), sentenceText.length - charIndex);
  } else {
    // Derive word length when the speech engine omits charLength
    let end = charIndex;
    while (end < sentenceText.length && !/\s/.test(sentenceText[end]!)) {
      end += 1;
    }
    // Trim trailing sentence punctuation if it was attached to the word
    while (end > charIndex && /[.,!?;:"'”’)\]]/.test(sentenceText[end - 1]!)) {
      end -= 1;
    }
    length = end - charIndex;
    if (length <= 0) {
      // Fall back to at least the non-whitespace token if it was purely punctuation
      let rawEnd = charIndex;
      while (rawEnd < sentenceText.length && !/\s/.test(sentenceText[rawEnd]!)) {
        rawEnd += 1;
      }
      length = rawEnd - charIndex;
    }
  }

  if (length <= 0) {
    return null;
  }

  const slice = sentenceText.slice(charIndex, charIndex + length);
  if (slice.trim().length === 0) {
    return null;
  }

  return { charIndex, charLength: length };
}

function resolveDefaultSynthesis(): SpeechSynthesisLike | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const candidate = (window as { speechSynthesis?: Partial<SpeechSynthesisLike> }).speechSynthesis;
  if (
    candidate &&
    typeof candidate.speak === 'function' &&
    typeof candidate.cancel === 'function' &&
    typeof candidate.pause === 'function' &&
    typeof candidate.resume === 'function'
  ) {
    return candidate as SpeechSynthesisLike;
  }
  return null;
}

function resolveDefaultUtteranceFactory(): ((text: string) => SpeechSynthesisUtterance) | null {
  if (typeof SpeechSynthesisUtterance === 'function') {
    return (text: string) => new SpeechSynthesisUtterance(text);
  }
  if (typeof window !== 'undefined') {
    const candidate = (
      window as unknown as { SpeechSynthesisUtterance?: new (text?: string) => SpeechSynthesisUtterance }
    ).SpeechSynthesisUtterance;
    if (typeof candidate === 'function') {
      return (text: string) => new candidate(text);
    }
  }
  return null;
}

function toVoiceOption(voice: SpeechSynthesisVoice): ReadAloudVoiceOption {
  return {
    voiceURI: voice.voiceURI,
    name: voice.name,
    lang: voice.lang,
    default: Boolean(voice.default),
    localService: Boolean(voice.localService),
  };
}

/**
 * Creates a browser-local read-aloud controller backed strictly by
 * `window.speechSynthesis` and `SpeechSynthesisUtterance`.
 */
export function createReadAloudController(
  options?: ReadAloudControllerOptions,
): ReadAloudController {
  const synthesis =
    options && 'synthesis' in options ? (options.synthesis ?? null) : resolveDefaultSynthesis();
  const createUtterance =
    options && 'createUtterance' in options
      ? (options.createUtterance ?? null)
      : resolveDefaultUtteranceFactory();
  const isSupported = synthesis !== null && createUtterance !== null;

  let state: ReadAloudState = 'idle';
  let queue: BookSentence[] = [];
  let currentIndex = -1;
  let currentWord: ReadAloudWordBoundary | null = null;
  let playbackToken = 0;
  let activeUtterance: SpeechSynthesisUtterance | null = null;
  let rate: number =
    options?.initialRate !== undefined ? normalizeReadAloudRate(options.initialRate) : DEFAULT_READ_ALOUD_RATE;
  let preferredVoiceURI: string | undefined = normalizeReadAloudVoiceURI(options?.initialVoiceURI);
  let bookLanguage: string | undefined = normalizeLanguageTag(options?.bookLanguage);
  let settingsChangedWhilePaused = false;
  let sectionCompleteInFlight = false;
  let resumeRequestedWhileSectionCompleteInFlight = false;
  let deferredSectionIndex: number | null = null;
  const announcedUnsupportedLanguages = new Set<string>();
  const listeners = new Set<(snapshot: ReadAloudSnapshot) => void>();

  const readAvailableVoices = (): SpeechSynthesisVoice[] => {
    if (!synthesis || typeof synthesis.getVoices !== 'function') {
      return [];
    }
    try {
      const voices = synthesis.getVoices();
      return Array.isArray(voices) ? voices.filter((v) => v && typeof v.voiceURI === 'string') : [];
    } catch {
      return [];
    }
  };

  const getVoices = (): readonly ReadAloudVoiceOption[] => readAvailableVoices().map(toVoiceOption);

  const handleVoicesChanged = (): void => {
    options?.onVoicesChange?.(getVoices());
  };

  let detachVoicesChanged: (() => void) | null = null;
  if (synthesis) {
    if (
      typeof synthesis.addEventListener === 'function' &&
      typeof synthesis.removeEventListener === 'function'
    ) {
      try {
        synthesis.addEventListener('voiceschanged', handleVoicesChanged);
        detachVoicesChanged = () => {
          try {
            synthesis.removeEventListener?.('voiceschanged', handleVoicesChanged);
          } catch {
            // Ignore cleanup errors
          }
        };
      } catch {
        // Ignore registration errors
      }
    } else if ('onvoiceschanged' in synthesis) {
      const previousHandler = synthesis.onvoiceschanged ?? null;
      synthesis.onvoiceschanged = handleVoicesChanged as (this: SpeechSynthesis, ev: Event) => unknown;
      detachVoicesChanged = () => {
        if (synthesis.onvoiceschanged === handleVoicesChanged) {
          synthesis.onvoiceschanged = previousHandler;
        }
      };
    }
  }

  const getSnapshot = (): ReadAloudSnapshot => ({
    state,
    supported: isSupported,
    currentSentence:
      currentIndex >= 0 && currentIndex < queue.length ? (queue[currentIndex] ?? null) : null,
    currentWord,
    currentIndex,
    totalSentences: queue.length,
    rate,
    voiceURI: preferredVoiceURI,
  });

  const notify = (): void => {
    const snapshot = getSnapshot();
    options?.onStateChange?.(snapshot);
    for (const listener of listeners) {
      listener(snapshot);
    }
  };

  const clearActiveUtterance = (): void => {
    if (activeUtterance) {
      activeUtterance.onend = null;
      activeUtterance.onerror = null;
      activeUtterance.onboundary = null;
      activeUtterance = null;
    }
  };

  const cancelSynthesis = (): void => {
    clearActiveUtterance();
    if (!synthesis) {
      return;
    }
    try {
      synthesis.cancel();
    } catch {
      // Ignore browser synthesis cancel errors during teardown
    }
  };

  const finishPlayback = (token: number): void => {
    if (token !== playbackToken) {
      return;
    }
    state = 'idle';
    queue = [];
    currentIndex = -1;
    currentWord = null;
    settingsChangedWhilePaused = false;
    sectionCompleteInFlight = false;
    resumeRequestedWhileSectionCompleteInFlight = false;
    deferredSectionIndex = null;
    notify();
    options?.onComplete?.();
  };

  const invokeSectionComplete = (token: number, completedSectionIndex: number): boolean => {
    if (!options?.onSectionComplete) {
      finishPlayback(token);
      return false;
    }
    sectionCompleteInFlight = true;
    resumeRequestedWhileSectionCompleteInFlight = false;
    let continued: boolean | Promise<boolean>;
    try {
      continued = options.onSectionComplete(completedSectionIndex);
    } catch {
      sectionCompleteInFlight = false;
      resumeRequestedWhileSectionCompleteInFlight = false;
      finishPlayback(token);
      return false;
    }
    if (continued === true) {
      if (token === playbackToken) {
        sectionCompleteInFlight = false;
        resumeRequestedWhileSectionCompleteInFlight = false;
        if (state === 'paused' && activeUtterance === null && currentIndex >= queue.length) {
          deferredSectionIndex = completedSectionIndex;
        }
      }
      return true;
    }
    if (continued === false) {
      if (token === playbackToken) {
        sectionCompleteInFlight = false;
        resumeRequestedWhileSectionCompleteInFlight = false;
      }
      finishPlayback(token);
      return false;
    }
    void Promise.resolve(continued).then(
      (didContinue) => {
        if (token !== playbackToken) {
          return;
        }
        const shouldRetrySectionComplete = resumeRequestedWhileSectionCompleteInFlight;
        sectionCompleteInFlight = false;
        resumeRequestedWhileSectionCompleteInFlight = false;
        if (!didContinue) {
          if (state === 'playing' || state === 'paused') {
            finishPlayback(token);
          }
          return;
        }
        if (activeUtterance === null && currentIndex >= queue.length) {
          if (state === 'paused') {
            deferredSectionIndex = completedSectionIndex;
          } else if (state === 'playing' && shouldRetrySectionComplete) {
            invokeSectionComplete(token, completedSectionIndex);
          }
        }
      },
      () => {
        if (token !== playbackToken) {
          return;
        }
        sectionCompleteInFlight = false;
        resumeRequestedWhileSectionCompleteInFlight = false;
        if (state === 'playing' || state === 'paused') {
          finishPlayback(token);
        }
      },
    );
    return true;
  };

  const speakCurrent = (token: number): boolean => {
    if (!synthesis || !createUtterance || token !== playbackToken) {
      return false;
    }
    const sentence = queue[currentIndex];
    if (!sentence) {
      finishPlayback(token);
      return false;
    }

    currentWord = null;
    let utterance: SpeechSynthesisUtterance;
    try {
      utterance = createUtterance(sentence.text);
    } catch {
      state = 'idle';
      queue = [];
      currentIndex = -1;
      currentWord = null;
      settingsChangedWhilePaused = false;
      sectionCompleteInFlight = false;
      resumeRequestedWhileSectionCompleteInFlight = false;
      deferredSectionIndex = null;
      notify();
      options?.onError?.('Read aloud could not start speech playback.');
      return false;
    }

    utterance.rate = rate;
    const availableVoices = readAvailableVoices();
    const normalizedSentenceLang = normalizeLanguageTag(sentence.language);
    const isUnsupportedInlineLanguage =
      normalizedSentenceLang !== undefined &&
      preferredVoiceURI === undefined &&
      availableVoices.length > 0 &&
      !hasVoiceForLanguage(availableVoices, normalizedSentenceLang);

    const selectedVoice = isUnsupportedInlineLanguage
      ? null
      : choosePreferredVoice(availableVoices, {
          preferredVoiceURI,
          bookLanguage,
          sentenceLanguage: sentence.language,
        });
    if (selectedVoice) {
      utterance.voice = selectedVoice;
    }
    if (sentence.language) {
      utterance.lang = sentence.language;
    } else if (bookLanguage) {
      utterance.lang = bookLanguage;
    } else if (selectedVoice?.lang) {
      utterance.lang = selectedVoice.lang;
    }

    const speakMainUtterance = (): boolean => {
      if (token !== playbackToken || state !== 'playing') {
        return false;
      }
      activeUtterance = utterance;
      try {
        synthesis.speak(utterance);
        return true;
      } catch {
        clearActiveUtterance();
        state = 'idle';
        queue = [];
        currentIndex = -1;
        currentWord = null;
        settingsChangedWhilePaused = false;
        sectionCompleteInFlight = false;
        resumeRequestedWhileSectionCompleteInFlight = false;
        deferredSectionIndex = null;
        notify();
        options?.onError?.('Read aloud could not start speech playback.');
        return false;
      }
    };

    utterance.onboundary = (event: SpeechSynthesisEvent) => {
      if (token !== playbackToken || state !== 'playing') {
        return;
      }
      const eventName = (event as { readonly name?: unknown } | undefined)?.name;
      if (typeof eventName === 'string' && eventName.length > 0 && eventName !== 'word') {
        return;
      }
      const boundary = resolveWordBoundary(
        sentence.text,
        (event as { readonly charIndex?: unknown } | undefined)?.charIndex,
        (event as { readonly charLength?: unknown } | undefined)?.charLength,
      );
      if (!boundary) {
        return;
      }
      currentWord = boundary;
      options?.onWordBoundary?.(sentence, boundary);
    };

    utterance.onend = () => {
      if (token !== playbackToken || state !== 'playing') {
        return;
      }
      clearActiveUtterance();
      currentWord = null;
      currentIndex += 1;
      if (currentIndex < queue.length) {
        notify();
        speakCurrent(token);
      } else if (options?.onSectionComplete) {
        invokeSectionComplete(token, sentence.sectionIndex);
      } else {
        finishPlayback(token);
      }
    };

    utterance.onerror = (event: Event) => {
      if (token !== playbackToken) {
        return;
      }
      const errorCode = (event as { readonly error?: string } | undefined)?.error;
      if (errorCode === 'canceled' || errorCode === 'interrupted') {
        return;
      }
      clearActiveUtterance();
      state = 'idle';
      queue = [];
      currentIndex = -1;
      currentWord = null;
      settingsChangedWhilePaused = false;
      sectionCompleteInFlight = false;
      resumeRequestedWhileSectionCompleteInFlight = false;
      deferredSectionIndex = null;
      notify();
      options?.onError?.('Read aloud could not speak this section.');
    };

    if (isUnsupportedInlineLanguage && !announcedUnsupportedLanguages.has(normalizedSentenceLang)) {
      announcedUnsupportedLanguages.add(normalizedSentenceLang);
      try {
        const noticeUtterance = createUtterance(
          `No voice available for ${formatLanguageDisplayName(normalizedSentenceLang)}.`,
        );
        noticeUtterance.rate = rate;
        const noticeVoice = choosePreferredVoice(availableVoices, {
          preferredVoiceURI,
          bookLanguage,
        });
        if (noticeVoice) {
          noticeUtterance.voice = noticeVoice;
        }
        if (bookLanguage) {
          noticeUtterance.lang = bookLanguage;
        } else if (noticeVoice?.lang) {
          noticeUtterance.lang = noticeVoice.lang;
        }
        activeUtterance = noticeUtterance;
        noticeUtterance.onend = () => {
          if (token !== playbackToken || state !== 'playing') {
            return;
          }
          clearActiveUtterance();
          speakMainUtterance();
        };
        noticeUtterance.onerror = (event: Event) => {
          if (token !== playbackToken) {
            return;
          }
          const errorCode = (event as { readonly error?: string } | undefined)?.error;
          if (errorCode === 'canceled' || errorCode === 'interrupted') {
            return;
          }
          clearActiveUtterance();
          speakMainUtterance();
        };
        synthesis.speak(noticeUtterance);
        return true;
      } catch {
        clearActiveUtterance();
        return speakMainUtterance();
      }
    }

    return speakMainUtterance();
  };

  const restartCurrentSentence = (): boolean => {
    if (currentIndex < 0 || currentIndex >= queue.length) {
      return false;
    }
    playbackToken += 1;
    const token = playbackToken;
    settingsChangedWhilePaused = false;
    sectionCompleteInFlight = false;
    resumeRequestedWhileSectionCompleteInFlight = false;
    deferredSectionIndex = null;
    cancelSynthesis();
    currentWord = null;
    state = 'playing';
    notify();
    return speakCurrent(token);
  };

  const stop = (): void => {
    playbackToken += 1;
    const wasActive = state !== 'idle' || queue.length > 0 || activeUtterance !== null;
    queue = [];
    currentIndex = -1;
    currentWord = null;
    settingsChangedWhilePaused = false;
    sectionCompleteInFlight = false;
    resumeRequestedWhileSectionCompleteInFlight = false;
    deferredSectionIndex = null;
    announcedUnsupportedLanguages.clear();
    cancelSynthesis();
    if (state !== 'idle') {
      state = 'idle';
      notify();
    } else if (wasActive) {
      notify();
    }
  };

  const play = (sentences: readonly BookSentence[], playOptions?: PlaySentencesOptions): boolean => {
    if (!isSupported) {
      options?.onError?.('Read aloud is not supported in this browser.');
      return false;
    }

    const speakable = sentences.filter((sentence) => sentence.text.trim().length > 0);
    if (speakable.length === 0) {
      options?.onError?.('There is no readable text in this section.');
      return false;
    }

    const requestedIndex = playOptions?.startIndex ?? 0;
    const clampedIndex = Math.max(0, Math.min(Math.floor(requestedIndex), speakable.length - 1));

    playbackToken += 1;
    const token = playbackToken;
    settingsChangedWhilePaused = false;
    sectionCompleteInFlight = false;
    resumeRequestedWhileSectionCompleteInFlight = false;
    deferredSectionIndex = null;
    announcedUnsupportedLanguages.clear();
    cancelSynthesis();
    queue = [...speakable];
    currentIndex = clampedIndex;
    currentWord = null;
    state = 'playing';
    notify();
    return speakCurrent(token);
  };

  const pause = (): boolean => {
    if (!isSupported || !synthesis || state !== 'playing') {
      return false;
    }
    try {
      synthesis.pause();
    } catch {
      return false;
    }
    currentWord = null;
    state = 'paused';
    notify();
    return true;
  };

  const resume = (): boolean => {
    if (!isSupported || !synthesis || state !== 'paused') {
      return false;
    }
    if (deferredSectionIndex !== null) {
      const nextAfterSection = deferredSectionIndex;
      deferredSectionIndex = null;
      settingsChangedWhilePaused = false;
      state = 'playing';
      notify();
      return invokeSectionComplete(playbackToken, nextAfterSection);
    }
    if (sectionCompleteInFlight) {
      settingsChangedWhilePaused = false;
      resumeRequestedWhileSectionCompleteInFlight = true;
      state = 'playing';
      notify();
      return true;
    }
    if (settingsChangedWhilePaused) {
      return restartCurrentSentence();
    }
    try {
      synthesis.resume();
    } catch {
      return false;
    }
    state = 'playing';
    notify();
    return true;
  };

  const toggle = (sentences?: readonly BookSentence[]): boolean => {
    if (state === 'playing') {
      return pause();
    }
    if (state === 'paused') {
      return resume();
    }
    return play(sentences ?? []);
  };

  const nextSentence = (): boolean => {
    if (!isSupported || state === 'idle') {
      return false;
    }
    if (deferredSectionIndex !== null) {
      const nextAfterSection = deferredSectionIndex;
      deferredSectionIndex = null;
      settingsChangedWhilePaused = false;
      state = 'playing';
      notify();
      return invokeSectionComplete(playbackToken, nextAfterSection);
    }
    if (sectionCompleteInFlight) {
      if (state === 'paused') {
        settingsChangedWhilePaused = false;
        resumeRequestedWhileSectionCompleteInFlight = true;
        state = 'playing';
        notify();
      }
      return true;
    }
    if (currentIndex < 0 || currentIndex + 1 >= queue.length) {
      return false;
    }
    currentIndex += 1;
    return restartCurrentSentence();
  };

  const previousSentence = (): boolean => {
    if (!isSupported || state === 'idle' || currentIndex <= 0) {
      return false;
    }
    currentIndex -= 1;
    return restartCurrentSentence();
  };

  const setRate = (nextRate: number): number => {
    const normalized = normalizeReadAloudRate(nextRate);
    if (normalized === rate) {
      return rate;
    }
    rate = normalized;
    if (state === 'playing') {
      restartCurrentSentence();
    } else if (state === 'paused') {
      settingsChangedWhilePaused = true;
      notify();
    }
    return rate;
  };

  const setVoiceURI = (nextVoiceURI: string | undefined): string | undefined => {
    const normalized = normalizeReadAloudVoiceURI(nextVoiceURI);
    if (normalized === preferredVoiceURI) {
      return preferredVoiceURI;
    }
    preferredVoiceURI = normalized;
    if (state === 'playing') {
      restartCurrentSentence();
    } else if (state === 'paused') {
      settingsChangedWhilePaused = true;
      notify();
    }
    return preferredVoiceURI;
  };

  const setBookLanguage = (language: string | undefined): void => {
    bookLanguage = normalizeLanguageTag(language);
  };

  const subscribe = (listener: (snapshot: ReadAloudSnapshot) => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const destroy = (): void => {
    detachVoicesChanged?.();
    detachVoicesChanged = null;
    stop();
    listeners.clear();
  };

  return {
    isSupported,
    getState: () => state,
    getSnapshot,
    getRate: () => rate,
    setRate,
    getVoiceURI: () => preferredVoiceURI,
    setVoiceURI,
    setBookLanguage,
    getVoices,
    play,
    pause,
    resume,
    toggle,
    nextSentence,
    previousSentence,
    stop,
    subscribe,
    destroy,
  };
}
