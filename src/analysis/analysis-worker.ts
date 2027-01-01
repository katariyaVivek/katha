import { splitPrefixIntoChapters } from './chapters';
import { analyzeStoryWithQuotations } from './index';
import type { DetectMatterOptions } from './matter';
import { buildStoryTimeline, type StoryTimeline } from './timeline';
import type { AnalysisQuotationInput, StoryAnalysisResult, TextSpan } from './types';
import {
  buildWhosWhoCharacters,
  buildWhosWhoFamilyTree,
  computeSectionPrefixStarts,
  type WhosWhoCharacter,
  type WhosWhoFamilyTree,
} from './whos-who';

export interface AnalysisWorkerSectionInfo {
  readonly index: number;
  readonly title?: string | undefined;
}

export interface AnalysisWorkerRequest {
  readonly requestId: number;
  readonly text: string;
  readonly authors?: readonly string[] | undefined;
  readonly bookTitle?: string | undefined;
  readonly excludedRanges?: readonly TextSpan[] | undefined;
  readonly prefixSections?: readonly string[] | undefined;
  readonly sectionInfos?: readonly AnalysisWorkerSectionInfo[] | undefined;
}

export interface AnalysisWorkerResponse {
  readonly requestId: number;
  readonly result?: StoryAnalysisResult;
  readonly extractedQuotations?: readonly AnalysisQuotationInput[];
  readonly characters?: readonly WhosWhoCharacter[];
  readonly familyTree?: WhosWhoFamilyTree;
  readonly timeline?: StoryTimeline;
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
    const matterOptions: DetectMatterOptions = {
      ...(payload.authors !== undefined ? { authors: payload.authors } : {}),
      ...(payload.bookTitle !== undefined ? { bookTitle: payload.bookTitle } : {}),
      ...(payload.excludedRanges !== undefined ? { excludedRanges: payload.excludedRanges } : {}),
    };
    const { result, extractedQuotations } = analyzeStoryWithQuotations({
      text: payload.text,
      ...matterOptions,
    });

    if (payload.prefixSections !== undefined && payload.sectionInfos !== undefined) {
      const chapterSpans = splitPrefixIntoChapters(
        payload.prefixSections,
        payload.sectionInfos,
        matterOptions,
      );
      const sectionPrefixStarts = computeSectionPrefixStarts(payload.prefixSections);
      const precomputed = { chapterSpans, sectionPrefixStarts };
      const characters = buildWhosWhoCharacters(
        result,
        payload.prefixSections,
        payload.sectionInfos,
        matterOptions,
        precomputed,
      );
      const familyTree = buildWhosWhoFamilyTree(
        result,
        payload.prefixSections,
        payload.sectionInfos,
        matterOptions,
        precomputed,
      );
      const timeline = buildStoryTimeline({
        prefixSections: payload.prefixSections,
        sectionInfos: payload.sectionInfos,
        analysisResult: result,
        ...matterOptions,
        chapterSpans,
        sectionPrefixStarts,
        extractedQuotations,
      });
      workerScope.postMessage({
        requestId: payload.requestId,
        result,
        extractedQuotations,
        characters,
        familyTree,
        timeline,
      });
      return;
    }

    workerScope.postMessage({ requestId: payload.requestId, result, extractedQuotations });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Story analysis failed.';
    workerScope.postMessage({ requestId: payload.requestId, error: message });
  }
});
