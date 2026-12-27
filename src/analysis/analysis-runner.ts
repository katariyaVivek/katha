import type { AnalysisWorkerRequest, AnalysisWorkerResponse } from './analysis-worker';
import type { StoryAnalysisResult, TextSpan } from './types';

export interface StoryAnalysisOptions {
  readonly authors?: readonly string[] | undefined;
  readonly bookTitle?: string | undefined;
  readonly excludedRanges?: readonly TextSpan[] | undefined;
}

export interface StoryAnalysisRunner {
  analyze(text: string, options?: StoryAnalysisOptions): Promise<StoryAnalysisResult>;
  warmup?(): void;
  destroy(): void;
}

type IdleCallbackHandle = number;
type RequestIdleCallbackFn = (
  callback: () => void,
  options?: { readonly timeout?: number },
) => IdleCallbackHandle;
type CancelIdleCallbackFn = (handle: IdleCallbackHandle) => void;

function scheduleIdle(callback: () => void): () => void {
  const g = globalThis as unknown as {
    requestIdleCallback?: RequestIdleCallbackFn;
    cancelIdleCallback?: CancelIdleCallbackFn;
  };
  if (typeof g.requestIdleCallback === 'function') {
    const handle = g.requestIdleCallback(callback, { timeout: 250 });
    return () => {
      g.cancelIdleCallback?.(handle);
    };
  }
  const timer = setTimeout(callback, 0);
  return () => {
    clearTimeout(timer);
  };
}

/**
 * Runs `analyzeStory` off the main thread in a same-origin module Web Worker
 * when supported, falling back cleanly to `requestIdleCallback` / macrotask
 * scheduling so page turns stay responsive in every environment.
 */
export function createStoryAnalysisRunner(): StoryAnalysisRunner {
  let worker: Worker | null = null;
  let workerDisabled = false;
  let destroyed = false;
  let nextRequestId = 0;

  const pendingWorkerRequests = new Map<
    number,
    {
      readonly resolve: (result: StoryAnalysisResult) => void;
      readonly reject: (err: unknown) => void;
      readonly text: string;
      readonly options?: StoryAnalysisOptions | undefined;
    }
  >();
  const pendingIdleCancels = new Set<() => void>();

  const runInIdle = (text: string, options?: StoryAnalysisOptions): Promise<StoryAnalysisResult> =>
    new Promise<StoryAnalysisResult>((resolve, reject) => {
      if (destroyed) {
        reject(new Error('StoryAnalysisRunner has been destroyed.'));
        return;
      }
      let cancel: (() => void) | null = null;
      cancel = scheduleIdle(() => {
        if (cancel) {
          pendingIdleCancels.delete(cancel);
        }
        if (destroyed) {
          reject(new Error('StoryAnalysisRunner has been destroyed.'));
          return;
        }
        void import('./index').then(
          ({ analyzeStory }) => {
            if (destroyed) {
              reject(new Error('StoryAnalysisRunner has been destroyed.'));
              return;
            }
            try {
              resolve(
                analyzeStory({
                  text,
                  ...(options?.authors !== undefined ? { authors: options.authors } : {}),
                  ...(options?.bookTitle !== undefined ? { bookTitle: options.bookTitle } : {}),
                  ...(options?.excludedRanges !== undefined ? { excludedRanges: options.excludedRanges } : {}),
                }),
              );
            } catch (err) {
              reject(err);
            }
          },
          reject,
        );
      });
      pendingIdleCancels.add(cancel);
    });

  const disableWorkerAndFallback = (): void => {
    workerDisabled = true;
    if (worker) {
      try {
        worker.terminate();
      } catch {
        // Ignore termination errors
      }
      worker = null;
    }
    const stranded = Array.from(pendingWorkerRequests.values());
    pendingWorkerRequests.clear();
    for (const req of stranded) {
      void runInIdle(req.text, req.options).then(req.resolve, req.reject);
    }
  };

  const ensureWorker = (): Worker | null => {
    if (destroyed || workerDisabled) {
      return null;
    }
    if (worker) {
      return worker;
    }
    if (typeof Worker !== 'function') {
      workerDisabled = true;
      return null;
    }
    try {
      const instance = new Worker(new URL('./analysis-worker.ts', import.meta.url), {
        type: 'module',
      });
      instance.addEventListener('message', (event: MessageEvent<AnalysisWorkerResponse>) => {
        const data = event.data;
        if (!data || typeof data.requestId !== 'number') {
          return;
        }
        const pending = pendingWorkerRequests.get(data.requestId);
        if (!pending) {
          return;
        }
        pendingWorkerRequests.delete(data.requestId);
        if (data.result) {
          pending.resolve(data.result);
        } else {
          pending.reject(new Error(data.error ?? 'Story analysis worker failed.'));
        }
      });
      instance.addEventListener('error', () => {
        disableWorkerAndFallback();
      });
      worker = instance;
      return worker;
    } catch {
      workerDisabled = true;
      return null;
    }
  };

  return {
    analyze(text: string, options?: StoryAnalysisOptions): Promise<StoryAnalysisResult> {
      if (destroyed) {
        return Promise.reject(new Error('StoryAnalysisRunner has been destroyed.'));
      }
      const activeWorker = ensureWorker();
      if (!activeWorker) {
        return runInIdle(text, options);
      }

      const requestId = ++nextRequestId;
      return new Promise<StoryAnalysisResult>((resolve, reject) => {
        pendingWorkerRequests.set(requestId, { resolve, reject, text, options });
        const message: AnalysisWorkerRequest = {
          requestId,
          text,
          ...(options?.authors !== undefined ? { authors: options.authors } : {}),
          ...(options?.bookTitle !== undefined ? { bookTitle: options.bookTitle } : {}),
          ...(options?.excludedRanges !== undefined ? { excludedRanges: options.excludedRanges } : {}),
        };
        try {
          activeWorker.postMessage(message);
        } catch {
          pendingWorkerRequests.delete(requestId);
          disableWorkerAndFallback();
          void runInIdle(text, options).then(resolve, reject);
        }
      });
    },

    warmup(): void {
      ensureWorker();
    },

    destroy(): void {
      if (destroyed) {
        return;
      }
      destroyed = true;
      for (const cancel of pendingIdleCancels) {
        cancel();
      }
      pendingIdleCancels.clear();
      if (worker) {
        try {
          worker.terminate();
        } catch {
          // Ignore termination errors
        }
        worker = null;
      }
      for (const pending of pendingWorkerRequests.values()) {
        pending.reject(new Error('StoryAnalysisRunner has been destroyed.'));
      }
      pendingWorkerRequests.clear();
    },
  };
}
