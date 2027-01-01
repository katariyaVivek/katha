import { lazyImport } from '../ui/lazy-import';
import type {
  AnalysisWorkerRequest,
  AnalysisWorkerResponse,
  AnalysisWorkerSectionInfo,
} from './analysis-worker';
import type { StoryTimeline } from './timeline';
import type { AnalysisQuotationInput, StoryAnalysisResult, TextSpan } from './types';
import type { WhosWhoCharacter, WhosWhoFamilyTree } from './whos-who';

export interface StoryAnalysisOptions {
  readonly authors?: readonly string[] | undefined;
  readonly bookTitle?: string | undefined;
  readonly excludedRanges?: readonly TextSpan[] | undefined;
  readonly prefixSections?: readonly string[] | undefined;
  readonly sectionInfos?: readonly AnalysisWorkerSectionInfo[] | undefined;
}

export interface StoryAnalysisRunResult extends StoryAnalysisResult {
  readonly extractedQuotations?: readonly AnalysisQuotationInput[];
  readonly whosWhoCharacters?: readonly WhosWhoCharacter[];
  readonly familyTree?: WhosWhoFamilyTree;
  readonly timeline?: StoryTimeline;
}

export class StoryAnalysisCancelledError extends Error {
  readonly code = 'ANALYSIS_CANCELLED';

  constructor(message = 'Story analysis request was superseded by a newer request.') {
    super(message);
    this.name = 'StoryAnalysisCancelledError';
  }
}

export function isStoryAnalysisCancelledError(err: unknown): err is StoryAnalysisCancelledError {
  return (
    err instanceof StoryAnalysisCancelledError ||
    (err instanceof Error &&
      (err.name === 'StoryAnalysisCancelledError' ||
        (err as { code?: unknown }).code === 'ANALYSIS_CANCELLED'))
  );
}

export interface StoryAnalysisRunner {
  analyze(text: string, options?: StoryAnalysisOptions): Promise<StoryAnalysisRunResult>;
  warmup?(): void;
  destroy(): void;
}

interface PendingAnalysisRequest {
  readonly requestId: number;
  readonly resolve: (result: StoryAnalysisRunResult) => void;
  readonly reject: (err: unknown) => void;
  readonly text: string;
  readonly options?: StoryAnalysisOptions | undefined;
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

function cloneSectionInfos(
  sectionInfos: readonly AnalysisWorkerSectionInfo[] | undefined,
): readonly AnalysisWorkerSectionInfo[] | undefined {
  if (!sectionInfos) {
    return undefined;
  }
  return sectionInfos.map((info) => ({
    index: info.index,
    ...(info.title !== undefined ? { title: info.title } : {}),
  }));
}

/**
 * Runs `analyzeStory` (and optional Who's who / family tree / timeline assembly)
 * off the main thread in a same-origin module Web Worker when supported, falling
 * back cleanly to `requestIdleCallback` / macrotask scheduling so page turns stay
 * responsive in every environment. Coalesces superseded requests (latest-wins).
 */
export function createStoryAnalysisRunner(): StoryAnalysisRunner {
  let worker: Worker | null = null;
  let workerDisabled = false;
  let destroyed = false;
  let nextRequestId = 0;

  let activeWorkerRequest: PendingAnalysisRequest | null = null;
  let queuedWorkerRequest: PendingAnalysisRequest | null = null;

  let idleRequestSeq = 0;
  let pendingIdleRequest: {
    readonly seq: number;
    readonly cancel: () => void;
    readonly reject: (err: unknown) => void;
  } | null = null;

  const cancelPendingIdle = (reason: Error): void => {
    if (!pendingIdleRequest) {
      return;
    }
    const prev = pendingIdleRequest;
    pendingIdleRequest = null;
    prev.cancel();
    prev.reject(reason);
  };

  const runInIdle = (text: string, options?: StoryAnalysisOptions): Promise<StoryAnalysisRunResult> =>
    new Promise<StoryAnalysisRunResult>((resolve, reject) => {
      if (destroyed) {
        reject(new Error('StoryAnalysisRunner has been destroyed.'));
        return;
      }

      cancelPendingIdle(new StoryAnalysisCancelledError());
      const seq = ++idleRequestSeq;

      const cancel = scheduleIdle(() => {
        if (pendingIdleRequest?.seq === seq) {
          pendingIdleRequest = null;
        }
        if (destroyed) {
          reject(new Error('StoryAnalysisRunner has been destroyed.'));
          return;
        }
        if (seq !== idleRequestSeq) {
          reject(new StoryAnalysisCancelledError());
          return;
        }

        const shouldAssembleArtifacts =
          options?.prefixSections !== undefined && options?.sectionInfos !== undefined;

        if (!shouldAssembleArtifacts) {
          void lazyImport(() => import('./index')).then(
            ({ analyzeStoryWithQuotations }) => {
              if (destroyed) {
                reject(new Error('StoryAnalysisRunner has been destroyed.'));
                return;
              }
              if (seq !== idleRequestSeq) {
                reject(new StoryAnalysisCancelledError());
                return;
              }
              try {
                const { result, extractedQuotations } = analyzeStoryWithQuotations({
                  text,
                  ...(options?.authors !== undefined ? { authors: options.authors } : {}),
                  ...(options?.bookTitle !== undefined ? { bookTitle: options.bookTitle } : {}),
                  ...(options?.excludedRanges !== undefined
                    ? { excludedRanges: options.excludedRanges }
                    : {}),
                });
                resolve({
                  ...result,
                  extractedQuotations,
                });
              } catch (err) {
                reject(err);
              }
            },
            reject,
          );
          return;
        }

        void Promise.all([
          lazyImport(() => import('./index')),
          lazyImport(() => import('./chapters')),
          lazyImport(() => import('./whos-who')),
          lazyImport(() => import('./timeline')),
        ]).then(
          ([
            { analyzeStoryWithQuotations },
            { splitPrefixIntoChapters },
            { buildWhosWhoCharacters, buildWhosWhoFamilyTree, computeSectionPrefixStarts },
            { buildStoryTimeline },
          ]) => {
            if (destroyed) {
              reject(new Error('StoryAnalysisRunner has been destroyed.'));
              return;
            }
            if (seq !== idleRequestSeq) {
              reject(new StoryAnalysisCancelledError());
              return;
            }
            try {
              const matterOptions = {
                ...(options.authors !== undefined ? { authors: options.authors } : {}),
                ...(options.bookTitle !== undefined ? { bookTitle: options.bookTitle } : {}),
                ...(options.excludedRanges !== undefined
                  ? { excludedRanges: options.excludedRanges }
                  : {}),
              };
              const { result, extractedQuotations } = analyzeStoryWithQuotations({
                text,
                ...matterOptions,
              });
              const prefixSections = options.prefixSections!;
              const sectionInfos = options.sectionInfos!;
              const chapterSpans = splitPrefixIntoChapters(
                prefixSections,
                sectionInfos,
                matterOptions,
              );
              const sectionPrefixStarts = computeSectionPrefixStarts(prefixSections);
              const precomputed = { chapterSpans, sectionPrefixStarts };
              const whosWhoCharacters = buildWhosWhoCharacters(
                result,
                prefixSections,
                sectionInfos,
                matterOptions,
                precomputed,
              );
              const familyTree = buildWhosWhoFamilyTree(
                result,
                prefixSections,
                sectionInfos,
                matterOptions,
                precomputed,
              );
              const timeline = buildStoryTimeline({
                prefixSections,
                sectionInfos,
                analysisResult: result,
                ...matterOptions,
                chapterSpans,
                sectionPrefixStarts,
                extractedQuotations,
              });
              resolve({
                ...result,
                extractedQuotations,
                whosWhoCharacters,
                familyTree,
                timeline,
              });
            } catch (err) {
              reject(err);
            }
          },
          reject,
        );
      });

      pendingIdleRequest = { seq, cancel, reject };
    });

  const buildWorkerMessage = (req: PendingAnalysisRequest): AnalysisWorkerRequest => {
    const clonedSections = cloneSectionInfos(req.options?.sectionInfos);
    return {
      requestId: req.requestId,
      text: req.text,
      ...(req.options?.authors !== undefined ? { authors: req.options.authors } : {}),
      ...(req.options?.bookTitle !== undefined ? { bookTitle: req.options.bookTitle } : {}),
      ...(req.options?.excludedRanges !== undefined
        ? { excludedRanges: req.options.excludedRanges }
        : {}),
      ...(req.options?.prefixSections !== undefined
        ? { prefixSections: req.options.prefixSections }
        : {}),
      ...(clonedSections !== undefined ? { sectionInfos: clonedSections } : {}),
    };
  };

  const dispatchWorkerRequest = (activeWorker: Worker, req: PendingAnalysisRequest): void => {
    activeWorkerRequest = req;
    try {
      activeWorker.postMessage(buildWorkerMessage(req));
    } catch {
      disableWorkerAndFallback();
    }
  };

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
    const active = activeWorkerRequest;
    const queued = queuedWorkerRequest;
    activeWorkerRequest = null;
    queuedWorkerRequest = null;

    if (active && queued) {
      active.reject(new StoryAnalysisCancelledError());
      void runInIdle(queued.text, queued.options).then(queued.resolve, queued.reject);
    } else if (queued) {
      void runInIdle(queued.text, queued.options).then(queued.resolve, queued.reject);
    } else if (active) {
      void runInIdle(active.text, active.options).then(active.resolve, active.reject);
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
        const pending = activeWorkerRequest;
        if (!pending || pending.requestId !== data.requestId) {
          return;
        }
        activeWorkerRequest = null;
        if (data.result) {
          pending.resolve({
            ...data.result,
            ...(data.extractedQuotations !== undefined
              ? { extractedQuotations: data.extractedQuotations }
              : {}),
            ...(data.characters !== undefined ? { whosWhoCharacters: data.characters } : {}),
            ...(data.familyTree !== undefined ? { familyTree: data.familyTree } : {}),
            ...(data.timeline !== undefined ? { timeline: data.timeline } : {}),
          });
        } else {
          pending.reject(new Error(data.error ?? 'Story analysis worker failed.'));
        }

        if (!destroyed && !workerDisabled && worker && queuedWorkerRequest) {
          const next = queuedWorkerRequest;
          queuedWorkerRequest = null;
          dispatchWorkerRequest(worker, next);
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
    analyze(text: string, options?: StoryAnalysisOptions): Promise<StoryAnalysisRunResult> {
      if (destroyed) {
        return Promise.reject(new Error('StoryAnalysisRunner has been destroyed.'));
      }
      const activeWorker = ensureWorker();
      if (!activeWorker) {
        return runInIdle(text, options);
      }

      const requestId = ++nextRequestId;
      return new Promise<StoryAnalysisRunResult>((resolve, reject) => {
        const req: PendingAnalysisRequest = { requestId, resolve, reject, text, options };
        if (activeWorkerRequest) {
          if (queuedWorkerRequest) {
            queuedWorkerRequest.reject(new StoryAnalysisCancelledError());
          }
          queuedWorkerRequest = req;
          return;
        }
        dispatchWorkerRequest(activeWorker, req);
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
      idleRequestSeq += 1;
      cancelPendingIdle(new Error('StoryAnalysisRunner has been destroyed.'));
      if (worker) {
        try {
          worker.terminate();
        } catch {
          // Ignore termination errors
        }
        worker = null;
      }
      const active = activeWorkerRequest;
      const queued = queuedWorkerRequest;
      activeWorkerRequest = null;
      queuedWorkerRequest = null;
      if (active) {
        active.reject(new Error('StoryAnalysisRunner has been destroyed.'));
      }
      if (queued) {
        queued.reject(new Error('StoryAnalysisRunner has been destroyed.'));
      }
    },
  };
}
