import { describe, expect, it, vi } from 'vitest';
import type { BookSentence } from '../renderer/contract';
import {
  createReadAloudController,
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
});
