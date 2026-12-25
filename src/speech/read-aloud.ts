import type { BookSentence } from '../renderer/contract';

/** Playback lifecycle state for on-device read-aloud. */
export type ReadAloudState = 'idle' | 'playing' | 'paused';

/** Snapshot of read-aloud playback state emitted to listeners. */
export interface ReadAloudSnapshot {
  readonly state: ReadAloudState;
  readonly supported: boolean;
  readonly currentSentence: BookSentence | null;
  readonly currentIndex: number;
  readonly totalSentences: number;
}

/** Minimal browser `SpeechSynthesis` surface required by the controller. */
export interface SpeechSynthesisLike {
  speak(utterance: SpeechSynthesisUtterance): void;
  cancel(): void;
  pause(): void;
  resume(): void;
}

export interface ReadAloudControllerOptions {
  /** Optional `speechSynthesis` override for deterministic testing. */
  readonly synthesis?: SpeechSynthesisLike | null;
  /** Optional utterance factory override for deterministic testing. */
  readonly createUtterance?: ((text: string) => SpeechSynthesisUtterance) | null;
  /** Invoked whenever playback state or the active sentence changes. */
  readonly onStateChange?: (snapshot: ReadAloudSnapshot) => void;
  /** Invoked when all queued sentences finish speaking naturally. */
  readonly onComplete?: () => void;
  /** Invoked when speech synthesis is unavailable or fails during playback. */
  readonly onError?: (message: string) => void;
}

export interface ReadAloudController {
  readonly isSupported: boolean;
  getState(): ReadAloudState;
  getSnapshot(): ReadAloudSnapshot;
  play(sentences: readonly BookSentence[]): boolean;
  pause(): boolean;
  resume(): boolean;
  toggle(sentences?: readonly BookSentence[]): boolean;
  stop(): void;
  subscribe(listener: (snapshot: ReadAloudSnapshot) => void): () => void;
  destroy(): void;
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
  let playbackToken = 0;
  let activeUtterance: SpeechSynthesisUtterance | null = null;
  const listeners = new Set<(snapshot: ReadAloudSnapshot) => void>();

  const getSnapshot = (): ReadAloudSnapshot => ({
    state,
    supported: isSupported,
    currentSentence:
      currentIndex >= 0 && currentIndex < queue.length ? (queue[currentIndex] ?? null) : null,
    currentIndex,
    totalSentences: queue.length,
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

  const speakCurrent = (token: number): boolean => {
    if (!synthesis || !createUtterance || token !== playbackToken) {
      return false;
    }
    const sentence = queue[currentIndex];
    if (!sentence) {
      state = 'idle';
      queue = [];
      currentIndex = -1;
      notify();
      options?.onComplete?.();
      return false;
    }

    let utterance: SpeechSynthesisUtterance;
    try {
      utterance = createUtterance(sentence.text);
    } catch {
      state = 'idle';
      queue = [];
      currentIndex = -1;
      notify();
      options?.onError?.('Read aloud could not start speech playback.');
      return false;
    }

    if (sentence.language) {
      utterance.lang = sentence.language;
    }

    activeUtterance = utterance;
    utterance.onend = () => {
      if (token !== playbackToken || state !== 'playing') {
        return;
      }
      clearActiveUtterance();
      currentIndex += 1;
      if (currentIndex < queue.length) {
        notify();
        speakCurrent(token);
      } else {
        state = 'idle';
        queue = [];
        currentIndex = -1;
        notify();
        options?.onComplete?.();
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
      notify();
      options?.onError?.('Read aloud could not speak this section.');
    };

    try {
      synthesis.speak(utterance);
      return true;
    } catch {
      clearActiveUtterance();
      state = 'idle';
      queue = [];
      currentIndex = -1;
      notify();
      options?.onError?.('Read aloud could not start speech playback.');
      return false;
    }
  };

  const stop = (): void => {
    playbackToken += 1;
    const wasActive = state !== 'idle' || queue.length > 0 || activeUtterance !== null;
    queue = [];
    currentIndex = -1;
    cancelSynthesis();
    if (state !== 'idle') {
      state = 'idle';
      notify();
    } else if (wasActive) {
      notify();
    }
  };

  const play = (sentences: readonly BookSentence[]): boolean => {
    if (!isSupported) {
      options?.onError?.('Read aloud is not supported in this browser.');
      return false;
    }

    const speakable = sentences.filter((sentence) => sentence.text.trim().length > 0);
    if (speakable.length === 0) {
      options?.onError?.('There is no readable text in this section.');
      return false;
    }

    playbackToken += 1;
    const token = playbackToken;
    cancelSynthesis();
    queue = [...speakable];
    currentIndex = 0;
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
    state = 'paused';
    notify();
    return true;
  };

  const resume = (): boolean => {
    if (!isSupported || !synthesis || state !== 'paused') {
      return false;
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

  const subscribe = (listener: (snapshot: ReadAloudSnapshot) => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const destroy = (): void => {
    stop();
    listeners.clear();
  };

  return {
    isSupported,
    getState: () => state,
    getSnapshot,
    play,
    pause,
    resume,
    toggle,
    stop,
    subscribe,
    destroy,
  };
}
