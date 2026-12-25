import { describe, expect, it, vi } from 'vitest';
import { createReadAloudMediaSession, type MediaSessionLike } from './media-session';

describe('createReadAloudMediaSession', () => {
  it('registers play, pause, previoustrack, nexttrack, and stop handlers and updates metadata/state', () => {
    const handlers = new Map<MediaSessionAction, MediaSessionActionHandler | null>();
    const session: MediaSessionLike = {
      metadata: null,
      playbackState: 'none',
      setActionHandler: vi.fn((action, handler) => {
        handlers.set(action, handler);
      }),
    };

    const onPlay = vi.fn();
    const onPause = vi.fn();
    const onPreviousSentence = vi.fn();
    const onNextSentence = vi.fn();
    const onStop = vi.fn();

    const adapter = createReadAloudMediaSession({
      mediaSession: session,
      createMetadata: (init) => ({ ...init }) as unknown as MediaMetadata,
      onPlay,
      onPause,
      onPreviousSentence,
      onNextSentence,
      onStop,
    });

    expect(adapter.isSupported).toBe(true);

    adapter.setMetadata({
      title: 'Chapter 1: Morning Watch',
      artist: 'Mira Solis',
      album: 'The Harbor Signals',
    });
    adapter.setPlaybackState('playing');

    expect(session.playbackState).toBe('playing');
    expect(session.metadata).toEqual({
      title: 'Chapter 1: Morning Watch',
      artist: 'Mira Solis',
      album: 'The Harbor Signals',
    });

    handlers.get('play')?.({ action: 'play' });
    handlers.get('pause')?.({ action: 'pause' });
    handlers.get('previoustrack')?.({ action: 'previoustrack' });
    handlers.get('nexttrack')?.({ action: 'nexttrack' });
    handlers.get('stop')?.({ action: 'stop' });

    expect(onPlay).toHaveBeenCalledTimes(1);
    expect(onPause).toHaveBeenCalledTimes(1);
    expect(onPreviousSentence).toHaveBeenCalledTimes(1);
    expect(onNextSentence).toHaveBeenCalledTimes(1);
    expect(onStop).toHaveBeenCalledTimes(1);

    adapter.destroy();
    expect(session.playbackState).toBe('none');
    expect(session.metadata).toBeNull();
    expect(handlers.get('play')).toBeNull();
    expect(handlers.get('pause')).toBeNull();
    expect(handlers.get('previoustrack')).toBeNull();
    expect(handlers.get('nexttrack')).toBeNull();
    expect(handlers.get('stop')).toBeNull();
  });

  it('handles missing navigator.mediaSession and throwing setActionHandler gracefully', () => {
    const unsupported = createReadAloudMediaSession({
      mediaSession: null,
      createMetadata: null,
      onPlay: vi.fn(),
      onPause: vi.fn(),
      onPreviousSentence: vi.fn(),
      onNextSentence: vi.fn(),
    });
    expect(unsupported.isSupported).toBe(false);
    expect(() => unsupported.setMetadata({ title: 'Book' })).not.toThrow();
    expect(() => unsupported.setPlaybackState('playing')).not.toThrow();
    expect(() => unsupported.destroy()).not.toThrow();

    const throwingSession: MediaSessionLike = {
      metadata: null,
      playbackState: 'none',
      setActionHandler: vi.fn((action) => {
        if (action === 'stop') {
          throw new TypeError('Unsupported action');
        }
      }),
    };
    const resilient = createReadAloudMediaSession({
      mediaSession: throwingSession,
      createMetadata: (init) => ({ ...init }) as unknown as MediaMetadata,
      onPlay: vi.fn(),
      onPause: vi.fn(),
      onPreviousSentence: vi.fn(),
      onNextSentence: vi.fn(),
      onStop: vi.fn(),
    });
    expect(() => resilient.setPlaybackState('playing')).not.toThrow();
    expect(() => resilient.destroy()).not.toThrow();
  });
});
