import { analyzeStory } from './index';
import type { StoryAnalysisResult } from './types';

export interface AnalysisWorkerRequest {
  readonly requestId: number;
  readonly text: string;
}

export interface AnalysisWorkerResponse {
  readonly requestId: number;
  readonly result?: StoryAnalysisResult;
  readonly error?: string;
}

interface WorkerGlobalLike {
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<AnalysisWorkerRequest>) => void,
  ): void;
  postMessage(message: AnalysisWorkerResponse): void;
}

const workerScope = globalThis as unknown as WorkerGlobalLike;

workerScope.addEventListener('message', (event) => {
  const payload = event.data;
  if (!payload || typeof payload.requestId !== 'number' || typeof payload.text !== 'string') {
    return;
  }
  try {
    const result = analyzeStory({ text: payload.text });
    workerScope.postMessage({ requestId: payload.requestId, result });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Story analysis failed.';
    workerScope.postMessage({ requestId: payload.requestId, error: message });
  }
});
