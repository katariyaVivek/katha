import { describe, expect, it, vi } from 'vitest';
import type { BookSentence } from '../renderer/contract';
import {
  choosePreferredVoice,
  createReadAloudController,
  resolveWordBoundary,
  type ReadAloudSnapshot,
  type SpeechSynthesisLike,
} from './read-aloud';

interface FakeUtterance {
  text: string;
  lang: string;
  onend: ((event: Event) => void) | null;
  onerror: ((event: Event) => void) | null;
}

function createFakeSpeechHarness() {
  const spoken: FakeUtterance[] = [];
  const calls: string[] = [];

  const synthesis: SpeechSynthesisLike = {
    speak: vi.fn((utterance: SpeechSynthesisUtterance) => {
      const fake = utterance as unknown as FakeUtterance;
      spoken.push(fake);
      calls.push(`speak:${fake.text}`);
    }),
    cancel: vi.fn(() => {
      calls.push('cancel');
    }),
    pause: vi.fn(() => {
      calls.push('pause');
    }),
    resume: vi.fn(() => {
      calls.push('resume');
    }),
  };

  const createUtterance = (text: string): SpeechSynthesisUtterance =>
    ({
      text,
      lang: '',
      onend: null,
      onerror: null,
    }) as unknown as SpeechSynthesisUtterance;

  return { synthesis, createUtterance, spoken, calls };
}

const SAMPLE_SENTENCES: readonly BookSentence[] = [
  { sectionIndex: 0, startOffset: 0, endOffset: 15, text: 'First sentence.', language: 'en' },
  { sectionIndex: 0, startOffset: 16, endOffset: 32, text: 'Second sentence!', language: 'en' },
  { sectionIndex: 0, startOffset: 33, endOffset: 48, text: 'Third sentence?', language: 'fr' },
];

describe('createReadAloudController', () => {
  it('plays sentences in order, sets utterance language, and completes cleanly', () => {
    const harness = createFakeSpeechHarness();
    const snapshots: ReadAloudSnapshot[] = [];
    const onComplete = vi.fn();
    const onError = vi.fn();

    const controller = createReadAloudController({
      synthesis: harness.synthesis,
      createUtterance: harness.createUtterance,
      onStateChange: (snapshot) => snapshots.push(snapshot),
      onComplete,
      onError,
    });

    expect(controller.isSupported).toBe(true);
    expect(controller.getState()).toBe('idle');

    const started = controller.play(SAMPLE_SENTENCES);
    expect(started).toBe(true);
    expect(controller.getState()).toBe('playing');
    expect(harness.spoken).toHaveLength(1);
    expect(harness.spoken[0]?.text).toBe('First sentence.');
    expect(harness.spoken[0]?.lang).toBe('en');

    // Finish first sentence -> advances to second
    harness.spoken[0]?.onend?.({} as Event);
    expect(harness.spoken).toHaveLength(2);
    expect(harness.spoken[1]?.text).toBe('Second sentence!');
    expect(controller.getSnapshot().currentIndex).toBe(1);

    // Finish second sentence -> advances to third (with French lang)
    harness.spoken[1]?.onend?.({} as Event);
    expect(harness.spoken).toHaveLength(3);
    expect(harness.spoken[2]?.text).toBe('Third sentence?');
    expect(harness.spoken[2]?.lang).toBe('fr');

    // Finish third sentence -> returns to idle and invokes onComplete
    harness.spoken[2]?.onend?.({} as Event);
    expect(controller.getState()).toBe('idle');
    expect(controller.getSnapshot().currentSentence).toBeNull();
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(snapshots.map((s) => s.state)).toEqual(['playing', 'playing', 'playing', 'idle']);
  });

  it('supports pause, resume, toggle, and stop state transitions', () => {
    const harness = createFakeSpeechHarness();
    const subscriber = vi.fn();
    const controller = createReadAloudController({
      synthesis: harness.synthesis,
      createUtterance: harness.createUtterance,
    });
    const unsubscribe = controller.subscribe(subscriber);

    // Toggle from idle starts playback
    expect(controller.toggle(SAMPLE_SENTENCES)).toBe(true);
    expect(controller.getState()).toBe('playing');

    // Toggle from playing pauses playback
    expect(controller.toggle()).toBe(true);
    expect(controller.getState()).toBe('paused');
    expect(harness.synthesis.pause).toHaveBeenCalledTimes(1);

    // Toggle from paused resumes playback
    expect(controller.toggle()).toBe(true);
    expect(controller.getState()).toBe('playing');
    expect(harness.synthesis.resume).toHaveBeenCalledTimes(1);

    // Stop cancels synthesis and resets to idle
    controller.stop();
    expect(controller.getState()).toBe('idle');
    expect(harness.synthesis.cancel).toHaveBeenCalled();
    expect(subscriber).toHaveBeenCalled();

    unsubscribe();
  });

  it('ignores stale onend and canceled onerror callbacks after stop()', () => {
    const harness = createFakeSpeechHarness();
    const onComplete = vi.fn();
    const onError = vi.fn();
    const controller = createReadAloudController({
      synthesis: harness.synthesis,
      createUtterance: harness.createUtterance,
      onComplete,
      onError,
    });

    controller.play(SAMPLE_SENTENCES);
    const firstUtterance = harness.spoken[0]!;
    const savedOnEnd = firstUtterance.onend;
    const savedOnError = firstUtterance.onerror;

    controller.stop();
    expect(controller.getState()).toBe('idle');

    // Simulate browser firing stale async callbacks after cancel()
    savedOnEnd?.({} as Event);
    savedOnError?.({ error: 'canceled' } as unknown as Event);
    savedOnError?.({ error: 'synthesis-failed' } as unknown as Event);

    expect(controller.getState()).toBe('idle');
    expect(harness.spoken).toHaveLength(1);
    expect(onComplete).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('reports real synthesis errors and resets to idle', () => {
    const harness = createFakeSpeechHarness();
    const onError = vi.fn();
    const controller = createReadAloudController({
      synthesis: harness.synthesis,
      createUtterance: harness.createUtterance,
      onError,
    });

    controller.play(SAMPLE_SENTENCES);
    harness.spoken[0]?.onerror?.({ error: 'audio-hardware' } as unknown as Event);

    expect(controller.getState()).toBe('idle');
    expect(onError).toHaveBeenCalledWith('Read aloud could not speak this section.');
  });

  it('handles unavailable speechSynthesis gracefully without throwing', () => {
    const onError = vi.fn();
    const controller = createReadAloudController({
      synthesis: null,
      createUtterance: null,
      onError,
    });

    expect(controller.isSupported).toBe(false);
    expect(controller.play(SAMPLE_SENTENCES)).toBe(false);
    expect(controller.getState()).toBe('idle');
    expect(onError).toHaveBeenCalledWith('Read aloud is not supported in this browser.');
    expect(controller.pause()).toBe(false);
    expect(controller.resume()).toBe(false);
    expect(() => controller.stop()).not.toThrow();
  });

  it('reports an error when asked to play an empty sentence list', () => {
    const harness = createFakeSpeechHarness();
    const onError = vi.fn();
    const controller = createReadAloudController({
      synthesis: harness.synthesis,
      createUtterance: harness.createUtterance,
      onError,
    });

    expect(controller.play([])).toBe(false);
    expect(controller.getState()).toBe('idle');
    expect(onError).toHaveBeenCalledWith('There is no readable text in this section.');
    expect(harness.synthesis.speak).not.toHaveBeenCalled();
  });

  it('chooses preferred voice by explicit URI first, then sentence/book language, then default', () => {
    const voices = [
      { voiceURI: 'en-us-local', name: 'English Local', lang: 'en-US', default: true, localService: true },
      { voiceURI: 'fr-fr-remote', name: 'French Remote', lang: 'fr-FR', default: false, localService: false },
      { voiceURI: 'fr-fr-local', name: 'French Local', lang: 'fr-FR', default: false, localService: true },
      { voiceURI: 'de-de-local', name: 'German Local', lang: 'de-DE', default: false, localService: true },
    ] as unknown as SpeechSynthesisVoice[];

    // Explicit URI wins
    expect(choosePreferredVoice(voices, { preferredVoiceURI: 'de-de-local', bookLanguage: 'fr' })?.voiceURI).toBe(
      'de-de-local',
    );
    // Book language primary subtag matches local voice first
    expect(choosePreferredVoice(voices, { bookLanguage: 'fr' })?.voiceURI).toBe('fr-fr-local');
    // Sentence language overrides book language when no explicit voice is saved
    expect(choosePreferredVoice(voices, { bookLanguage: 'en', sentenceLanguage: 'fr-FR' })?.voiceURI).toBe(
      'fr-fr-local',
    );
    // Missing saved URI falls back to book language
    expect(choosePreferredVoice(voices, { preferredVoiceURI: 'missing-uri', bookLanguage: 'de' })?.voiceURI).toBe(
      'de-de-local',
    );
    // Unmatched language falls back to browser default
    expect(choosePreferredVoice(voices, { bookLanguage: 'ja' })?.voiceURI).toBe('en-us-local');
  });

  it('applies rate and voice on utterances, restarts active sentence on live changes, and applies changes on resume after pause', () => {
    const voices = [
      { voiceURI: 'en-voice', name: 'English', lang: 'en-US', default: true, localService: true },
      { voiceURI: 'fr-voice', name: 'French', lang: 'fr-FR', default: false, localService: true },
    ] as unknown as SpeechSynthesisVoice[];

    const spoken: Array<{
      text: string;
      lang: string;
      rate: number;
      voice: SpeechSynthesisVoice | null;
      onend: ((event: Event) => void) | null;
      onerror: ((event: Event) => void) | null;
      onboundary: ((event: SpeechSynthesisEvent) => void) | null;
    }> = [];

    const synthesis: SpeechSynthesisLike = {
      speak: vi.fn((u) => {
        spoken.push(u as unknown as (typeof spoken)[number]);
      }),
      cancel: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      getVoices: vi.fn(() => voices),
    };

    const controller = createReadAloudController({
      synthesis,
      createUtterance: (text) =>
        ({
          text,
          lang: '',
          rate: 1,
          voice: null,
          onend: null,
          onerror: null,
          onboundary: null,
        }) as unknown as SpeechSynthesisUtterance,
      initialRate: 1.25,
      bookLanguage: 'fr',
    });

    controller.play([{ sectionIndex: 0, startOffset: 0, endOffset: 10, text: 'Bonjour le monde.' }]);
    expect(spoken).toHaveLength(1);
    expect(spoken[0]?.rate).toBe(1.25);
    expect(spoken[0]?.voice?.voiceURI).toBe('fr-voice');

    // Live rate change restarts the current sentence immediately
    controller.setRate(1.75);
    expect(spoken).toHaveLength(2);
    expect(spoken[1]?.text).toBe('Bonjour le monde.');
    expect(spoken[1]?.rate).toBe(1.75);

    // Pause, change voice while paused, then resume -> restarts with new voice
    controller.pause();
    controller.setVoiceURI('en-voice');
    expect(spoken).toHaveLength(2);
    controller.resume();
    expect(spoken).toHaveLength(3);
    expect(spoken[2]?.voice?.voiceURI).toBe('en-voice');
    expect(spoken[2]?.rate).toBe(1.75);
  });

  it('emits word boundaries from onboundary events and derives length when charLength is omitted', () => {
    expect(resolveWordBoundary('Hello, world!', 0, 5)).toEqual({ charIndex: 0, charLength: 5 });
    expect(resolveWordBoundary('Hello, world!', 7, 0)).toEqual({ charIndex: 7, charLength: 5 });
    expect(resolveWordBoundary('Hello, world!', 0, undefined)).toEqual({ charIndex: 0, charLength: 5 });
    expect(resolveWordBoundary('Hello, world!', -1, 3)).toBeNull();

    const harness = createFakeSpeechHarness();
    const boundaries: Array<{ text: string; charIndex: number; charLength: number }> = [];
    const controller = createReadAloudController({
      synthesis: harness.synthesis,
      createUtterance: harness.createUtterance,
      onWordBoundary: (sentence, boundary) => {
        if (boundary) {
          boundaries.push({ text: sentence.text, ...boundary });
        }
      },
    });

    controller.play(SAMPLE_SENTENCES);
    const active = harness.spoken[0] as unknown as { onboundary?: (ev: SpeechSynthesisEvent) => void };
    active.onboundary?.({ name: 'word', charIndex: 6, charLength: 8 } as unknown as SpeechSynthesisEvent);
    active.onboundary?.({ name: 'sentence', charIndex: 0, charLength: 15 } as unknown as SpeechSynthesisEvent);

    expect(boundaries).toEqual([{ text: 'First sentence.', charIndex: 6, charLength: 8 }]);
    expect(controller.getSnapshot().currentWord).toEqual({ charIndex: 6, charLength: 8 });
  });

  it('steps previous/next sentence and supports seamless onSectionComplete continuation', async () => {
    const harness = createFakeSpeechHarness();
    const onComplete = vi.fn();
    let continued = false;
    const controller = createReadAloudController({
      synthesis: harness.synthesis,
      createUtterance: harness.createUtterance,
      onSectionComplete: async () => {
        if (!continued) {
          continued = true;
          controller.play([{ sectionIndex: 1, startOffset: 0, endOffset: 12, text: 'Chapter two.' }]);
          return true;
        }
        return false;
      },
      onComplete,
    });

    controller.play(SAMPLE_SENTENCES);
    expect(controller.nextSentence()).toBe(true);
    expect(controller.getSnapshot().currentSentence?.text).toBe('Second sentence!');
    expect(controller.previousSentence()).toBe(true);
    expect(controller.getSnapshot().currentSentence?.text).toBe('First sentence.');
    expect(controller.previousSentence()).toBe(false);

    // Jump to last sentence and finish it -> continues into chapter two without calling onComplete
    expect(controller.nextSentence()).toBe(true);
    expect(controller.nextSentence()).toBe(true);
    expect(controller.nextSentence()).toBe(false);

    harness.spoken.at(-1)?.onend?.({} as Event);
    await vi.waitFor(() => {
      expect(controller.getSnapshot().currentSentence?.text).toBe('Chapter two.');
    });
    expect(controller.getState()).toBe('playing');
    expect(onComplete).not.toHaveBeenCalled();

    // Finish chapter two -> returns to idle and invokes onComplete once
    harness.spoken.at(-1)?.onend?.({} as Event);
    await vi.waitFor(() => {
      expect(controller.getState()).toBe('idle');
    });
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('announces once per unsupported inline language and leaves utterance.voice null with lang preserved', () => {
    const enVoice = { voiceURI: 'voice-en', name: 'English', lang: 'en-US', default: true } as SpeechSynthesisVoice;
    const spoken: SpeechSynthesisUtterance[] = [];
    const synthesis = {
      speaking: false,
      paused: false,
      speak: vi.fn((u: SpeechSynthesisUtterance) => {
        spoken.push(u);
      }),
      cancel: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      getVoices: vi.fn(() => [enVoice]),
    };
    const controller = createReadAloudController({
      synthesis,
      bookLanguage: 'en',
      createUtterance: (text) => ({ text, lang: '', voice: null, rate: 1 }) as unknown as SpeechSynthesisUtterance,
    });

    controller.play([
      { sectionIndex: 0, startOffset: 0, endOffset: 10, text: 'Guten Tag.', language: 'de' },
      { sectionIndex: 0, startOffset: 11, endOffset: 24, text: 'Auf Wiedersehen.', language: 'de' },
      { sectionIndex: 0, startOffset: 25, endOffset: 38, text: 'Back to English.', language: 'en' },
    ]);

    expect(spoken).toHaveLength(1);
    expect(spoken[0]?.text).toBe('No voice available for German.');
    expect(spoken[0]?.voice?.voiceURI).toBe('voice-en');

    // Finishing the notice speaks the German sentence with voice=null and lang='de'
    spoken[0]?.onend?.({} as SpeechSynthesisEvent);
    expect(spoken).toHaveLength(2);
    expect(spoken[1]?.text).toBe('Guten Tag.');
    expect(spoken[1]?.lang).toBe('de');
    expect(spoken[1]?.voice).toBeNull();

    // Second German sentence should not re-announce
    controller.nextSentence();
    expect(spoken).toHaveLength(3);
    expect(spoken[2]?.text).toBe('Auf Wiedersehen.');
    expect(spoken[2]?.lang).toBe('de');
    expect(spoken[2]?.voice).toBeNull();

    // Returning to English selects the matching English voice again
    controller.nextSentence();
    expect(spoken).toHaveLength(4);
    expect(spoken[3]?.text).toBe('Back to English.');
    expect(spoken[3]?.lang).toBe('en');
    expect(spoken[3]?.voice?.voiceURI).toBe('voice-en');
  });

  it('finishes playback cleanly when paused during async onSectionComplete resolving false', async () => {
    const harness = createFakeSpeechHarness();
    const onComplete = vi.fn();
    let resolveSection!: (continued: boolean) => void;
    const controller = createReadAloudController({
      synthesis: harness.synthesis,
      createUtterance: harness.createUtterance,
      onSectionComplete: () =>
        new Promise<boolean>((resolve) => {
          resolveSection = resolve;
        }),
      onComplete,
    });

    controller.play([{ sectionIndex: 0, startOffset: 0, endOffset: 12, text: 'Chapter one.' }]);
    harness.spoken[0]?.onend?.({} as Event);

    expect(controller.pause()).toBe(true);
    expect(controller.getState()).toBe('paused');

    resolveSection(false);
    await vi.waitFor(() => {
      expect(controller.getState()).toBe('idle');
    });
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(controller.resume()).toBe(false);
  });

  it('finishes playback cleanly when paused during async onSectionComplete rejecting', async () => {
    const harness = createFakeSpeechHarness();
    const onComplete = vi.fn();
    let rejectSection!: (reason?: unknown) => void;
    const controller = createReadAloudController({
      synthesis: harness.synthesis,
      createUtterance: harness.createUtterance,
      onSectionComplete: () =>
        new Promise<boolean>((_, reject) => {
          rejectSection = reject;
        }),
      onComplete,
    });

    controller.play([{ sectionIndex: 0, startOffset: 0, endOffset: 12, text: 'Chapter one.' }]);
    harness.spoken[0]?.onend?.({} as Event);

    expect(controller.pause()).toBe(true);
    expect(controller.getState()).toBe('paused');

    rejectSection(new Error('load failed'));
    await vi.waitFor(() => {
      expect(controller.getState()).toBe('idle');
    });
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(controller.resume()).toBe(false);
  });

  it('defers async onSectionComplete when paused before resolving true and resumes into next chapter', async () => {
    const harness = createFakeSpeechHarness();
    const onComplete = vi.fn();
    let resolveFirst!: (continued: boolean) => void;
    const onSectionComplete = vi.fn((completedSectionIndex: number) => {
      if (onSectionComplete.mock.calls.length === 1) {
        return new Promise<boolean>((resolve) => {
          resolveFirst = resolve;
        });
      }
      controller.play([
        { sectionIndex: completedSectionIndex + 1, startOffset: 0, endOffset: 12, text: 'Chapter two.' },
      ]);
      return true;
    });

    const controller = createReadAloudController({
      synthesis: harness.synthesis,
      createUtterance: harness.createUtterance,
      onSectionComplete,
      onComplete,
    });

    controller.play([{ sectionIndex: 0, startOffset: 0, endOffset: 12, text: 'Chapter one.' }]);
    harness.spoken[0]?.onend?.({} as Event);

    expect(controller.pause()).toBe(true);
    expect(controller.getState()).toBe('paused');

    // Handler saw paused state and returned true without starting chapter two
    resolveFirst(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(controller.getState()).toBe('paused');
    expect(onComplete).not.toHaveBeenCalled();
    expect(harness.spoken).toHaveLength(1);

    // Changing rate while paused at a deferred boundary must not break resume
    controller.setRate(1.25);

    expect(controller.resume()).toBe(true);
    expect(harness.synthesis.resume).not.toHaveBeenCalled();
    expect(onSectionComplete).toHaveBeenCalledTimes(2);
    expect(onSectionComplete).toHaveBeenNthCalledWith(2, 0);
    expect(controller.getState()).toBe('playing');
    expect(harness.spoken).toHaveLength(2);
    expect(harness.spoken[1]?.text).toBe('Chapter two.');
    expect((harness.spoken[1] as unknown as { rate: number }).rate).toBe(1.25);
  });

  it('handles quick pause-then-resume while async onSectionComplete is in flight without duplicating calls', async () => {
    const harness = createFakeSpeechHarness();
    const onComplete = vi.fn();
    let resolveTransition!: () => void;
    const onSectionComplete = vi.fn(
      (completedSectionIndex: number) =>
        new Promise<boolean>((resolve) => {
          resolveTransition = () => {
            controller.play([
              { sectionIndex: completedSectionIndex + 1, startOffset: 0, endOffset: 12, text: 'Chapter two.' },
            ]);
            resolve(true);
          };
        }),
    );

    const controller = createReadAloudController({
      synthesis: harness.synthesis,
      createUtterance: harness.createUtterance,
      onSectionComplete,
      onComplete,
    });

    controller.play([{ sectionIndex: 0, startOffset: 0, endOffset: 12, text: 'Chapter one.' }]);
    harness.spoken[0]?.onend?.({} as Event);

    expect(controller.pause()).toBe(true);
    expect(controller.getState()).toBe('paused');

    expect(controller.resume()).toBe(true);
    expect(controller.getState()).toBe('playing');
    expect(harness.synthesis.resume).not.toHaveBeenCalled();
    expect(onSectionComplete).toHaveBeenCalledTimes(1);

    resolveTransition();
    await vi.waitFor(() => {
      expect(harness.spoken).toHaveLength(2);
    });
    expect(harness.spoken[1]?.text).toBe('Chapter two.');
    expect(controller.getState()).toBe('playing');
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('clears deferred section transition when stepping back or stopping while paused at boundary', async () => {
    const harness = createFakeSpeechHarness();
    const onComplete = vi.fn();
    let resolveFirst!: (continued: boolean) => void;
    const onSectionComplete = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveFirst = resolve;
        }),
    );

    const controller = createReadAloudController({
      synthesis: harness.synthesis,
      createUtterance: harness.createUtterance,
      onSectionComplete,
      onComplete,
    });

    controller.play([
      { sectionIndex: 0, startOffset: 0, endOffset: 12, text: 'Chapter one.' },
      { sectionIndex: 0, startOffset: 13, endOffset: 25, text: 'Last line.' },
    ]);
    harness.spoken[0]?.onend?.({} as Event);
    harness.spoken[1]?.onend?.({} as Event);

    expect(controller.pause()).toBe(true);
    resolveFirst(true);
    await Promise.resolve();
    await Promise.resolve();

    // Stepping back while paused at boundary replays the last sentence and clears deferred transition
    expect(controller.previousSentence()).toBe(true);
    expect(controller.getState()).toBe('playing');
    expect(harness.spoken.at(-1)?.text).toBe('Last line.');
    expect(onSectionComplete).toHaveBeenCalledTimes(1);

    // Stopping while paused at boundary returns to idle cleanly
    controller.stop();
    expect(controller.getState()).toBe('idle');
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('reuses an in-flight async onSectionComplete when nextSentence is called while playing', async () => {
    const harness = createFakeSpeechHarness();
    const onComplete = vi.fn();
    let resolveTransition!: () => void;
    const onSectionComplete = vi.fn(
      (completedSectionIndex: number) =>
        new Promise<boolean>((resolve) => {
          resolveTransition = () => {
            controller.play([
              { sectionIndex: completedSectionIndex + 1, startOffset: 0, endOffset: 12, text: 'Chapter two.' },
            ]);
            resolve(true);
          };
        }),
    );

    const controller = createReadAloudController({
      synthesis: harness.synthesis,
      createUtterance: harness.createUtterance,
      onSectionComplete,
      onComplete,
    });

    controller.play([{ sectionIndex: 0, startOffset: 0, endOffset: 12, text: 'Chapter one.' }]);
    harness.spoken[0]?.onend?.({} as Event);

    expect(controller.getState()).toBe('playing');
    expect(controller.nextSentence()).toBe(true);
    expect(controller.getState()).toBe('playing');
    expect(onSectionComplete).toHaveBeenCalledTimes(1);

    resolveTransition();
    await vi.waitFor(() => {
      expect(harness.spoken).toHaveLength(2);
    });
    expect(harness.spoken[1]?.text).toBe('Chapter two.');
    expect(controller.getState()).toBe('playing');
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('resumes an in-flight async onSectionComplete when nextSentence is called while paused', async () => {
    const harness = createFakeSpeechHarness();
    const onComplete = vi.fn();
    let resolveTransition!: () => void;
    const onSectionComplete = vi.fn(
      (completedSectionIndex: number) =>
        new Promise<boolean>((resolve) => {
          resolveTransition = () => {
            controller.play([
              { sectionIndex: completedSectionIndex + 1, startOffset: 0, endOffset: 12, text: 'Chapter two.' },
            ]);
            resolve(true);
          };
        }),
    );

    const controller = createReadAloudController({
      synthesis: harness.synthesis,
      createUtterance: harness.createUtterance,
      onSectionComplete,
      onComplete,
    });

    controller.play([{ sectionIndex: 0, startOffset: 0, endOffset: 12, text: 'Chapter one.' }]);
    harness.spoken[0]?.onend?.({} as Event);

    expect(controller.pause()).toBe(true);
    expect(controller.getState()).toBe('paused');

    expect(controller.nextSentence()).toBe(true);
    expect(controller.getState()).toBe('playing');
    expect(harness.synthesis.resume).not.toHaveBeenCalled();
    expect(onSectionComplete).toHaveBeenCalledTimes(1);

    resolveTransition();
    await vi.waitFor(() => {
      expect(harness.spoken).toHaveLength(2);
    });
    expect(harness.spoken[1]?.text).toBe('Chapter two.');
    expect(controller.getState()).toBe('playing');
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('resumes a deferred section boundary when nextSentence is called while paused', async () => {
    const harness = createFakeSpeechHarness();
    const onComplete = vi.fn();
    let resolveFirst!: (continued: boolean) => void;
    const onSectionComplete = vi.fn((completedSectionIndex: number) => {
      if (onSectionComplete.mock.calls.length === 1) {
        return new Promise<boolean>((resolve) => {
          resolveFirst = resolve;
        });
      }
      controller.play([
        { sectionIndex: completedSectionIndex + 1, startOffset: 0, endOffset: 12, text: 'Chapter two.' },
      ]);
      return true;
    });

    const controller = createReadAloudController({
      synthesis: harness.synthesis,
      createUtterance: harness.createUtterance,
      onSectionComplete,
      onComplete,
    });

    controller.play([{ sectionIndex: 0, startOffset: 0, endOffset: 12, text: 'Chapter one.' }]);
    harness.spoken[0]?.onend?.({} as Event);

    expect(controller.pause()).toBe(true);
    resolveFirst(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(controller.getState()).toBe('paused');
    expect(onComplete).not.toHaveBeenCalled();

    expect(controller.nextSentence()).toBe(true);
    expect(onSectionComplete).toHaveBeenCalledTimes(2);
    expect(onSectionComplete).toHaveBeenNthCalledWith(2, 0);
    expect(controller.getState()).toBe('playing');
    expect(harness.spoken).toHaveLength(2);
    expect(harness.spoken[1]?.text).toBe('Chapter two.');
    expect(onComplete).not.toHaveBeenCalled();
  });
});
