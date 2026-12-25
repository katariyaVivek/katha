/** Minimal `navigator.mediaSession` subset used by Katha read-aloud. */
export interface MediaSessionLike {
  metadata: MediaMetadata | null;
  playbackState: MediaSessionPlaybackState;
  setActionHandler(action: MediaSessionAction, handler: MediaSessionActionHandler | null): void;
}

export interface ReadAloudMediaMetadata {
  readonly title: string;
  readonly artist?: string;
  readonly album?: string;
}

export interface ReadAloudMediaSessionCallbacks {
  readonly onPlay: () => void;
  readonly onPause: () => void;
  readonly onPreviousSentence: () => void;
  readonly onNextSentence: () => void;
  readonly onStop?: () => void;
}

export interface ReadAloudMediaSessionOptions extends ReadAloudMediaSessionCallbacks {
  /** Optional `navigator.mediaSession` override for deterministic testing. */
  readonly mediaSession?: MediaSessionLike | null;
  /** Optional `MediaMetadata` constructor override for deterministic testing. */
  readonly createMetadata?: ((init: MediaMetadataInit) => MediaMetadata) | null;
}

export interface ReadAloudMediaSession {
  readonly isSupported: boolean;
  setMetadata(info: ReadAloudMediaMetadata | null): void;
  setPlaybackState(state: MediaSessionPlaybackState): void;
  clear(): void;
  destroy(): void;
}

const REGISTERED_ACTIONS: readonly MediaSessionAction[] = [
  'play',
  'pause',
  'previoustrack',
  'nexttrack',
  'stop',
];

function resolveDefaultMediaSession(): MediaSessionLike | null {
  if (typeof navigator === 'undefined') {
    return null;
  }
  const candidate = (navigator as { mediaSession?: Partial<MediaSessionLike> }).mediaSession;
  if (candidate && typeof candidate.setActionHandler === 'function') {
    return candidate as MediaSessionLike;
  }
  return null;
}

function resolveDefaultMetadataFactory(): ((init: MediaMetadataInit) => MediaMetadata) | null {
  if (typeof MediaMetadata === 'function') {
    return (init: MediaMetadataInit) => new MediaMetadata(init);
  }
  if (typeof window !== 'undefined') {
    const candidate = (
      window as unknown as { MediaMetadata?: new (init?: MediaMetadataInit) => MediaMetadata }
    ).MediaMetadata;
    if (typeof candidate === 'function') {
      return (init: MediaMetadataInit) => new candidate(init);
    }
  }
  return null;
}

function safeSetActionHandler(
  session: MediaSessionLike,
  action: MediaSessionAction,
  handler: MediaSessionActionHandler | null,
): void {
  try {
    session.setActionHandler(action, handler);
  } catch {
    // Some browsers throw TypeError for unsupported MediaSessionAction values
  }
}

/**
 * Wires `navigator.mediaSession` playback controls (`play`, `pause`, `previoustrack`,
 * `nexttrack`, `stop`) and book/chapter metadata when supported by the browser.
 */
export function createReadAloudMediaSession(
  options: ReadAloudMediaSessionOptions,
): ReadAloudMediaSession {
  const session =
    'mediaSession' in options ? (options.mediaSession ?? null) : resolveDefaultMediaSession();
  const createMetadata =
    'createMetadata' in options ? (options.createMetadata ?? null) : resolveDefaultMetadataFactory();
  const isSupported = session !== null;

  let handlersBound = false;

  const bindHandlers = (): void => {
    if (!session || handlersBound) {
      return;
    }
    handlersBound = true;
    safeSetActionHandler(session, 'play', () => {
      options.onPlay();
    });
    safeSetActionHandler(session, 'pause', () => {
      options.onPause();
    });
    safeSetActionHandler(session, 'previoustrack', () => {
      options.onPreviousSentence();
    });
    safeSetActionHandler(session, 'nexttrack', () => {
      options.onNextSentence();
    });
    if (options.onStop) {
      safeSetActionHandler(session, 'stop', () => {
        options.onStop?.();
      });
    }
  };

  const unbindHandlers = (): void => {
    if (!session || !handlersBound) {
      return;
    }
    handlersBound = false;
    for (const action of REGISTERED_ACTIONS) {
      safeSetActionHandler(session, action, null);
    }
  };

  const setMetadata = (info: ReadAloudMediaMetadata | null): void => {
    if (!session) {
      return;
    }
    if (!info) {
      try {
        session.metadata = null;
      } catch {
        // Ignore read-only or unavailable metadata errors
      }
      return;
    }
    bindHandlers();
    if (!createMetadata) {
      return;
    }
    try {
      session.metadata = createMetadata({
        title: info.title,
        ...(info.artist ? { artist: info.artist } : {}),
        ...(info.album ? { album: info.album } : {}),
      });
    } catch {
      // Ignore browser MediaMetadata errors
    }
  };

  const setPlaybackState = (state: MediaSessionPlaybackState): void => {
    if (!session) {
      return;
    }
    if (state !== 'none') {
      bindHandlers();
    }
    try {
      session.playbackState = state;
    } catch {
      // Ignore browser playbackState errors
    }
  };

  const clear = (): void => {
    if (!session) {
      return;
    }
    unbindHandlers();
    try {
      session.playbackState = 'none';
      session.metadata = null;
    } catch {
      // Ignore cleanup errors
    }
  };

  const destroy = (): void => {
    clear();
  };

  return {
    isSupported,
    setMetadata,
    setPlaybackState,
    clear,
    destroy,
  };
}
