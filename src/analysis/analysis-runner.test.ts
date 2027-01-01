import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createStoryAnalysisRunner,
  isStoryAnalysisCancelledError,
  StoryAnalysisCancelledError,
} from './analysis-runner';
import type { AnalysisWorkerRequest, AnalysisWorkerResponse } from './analysis-worker';
import type { StoryTimeline } from './timeline';
import type { AnalysisQuotationInput, StoryAnalysisResult } from './types';
import type { WhosWhoCharacter, WhosWhoFamilyTree } from './whos-who';

class MockWorker {
  static instances: MockWorker[] = [];
  readonly postedMessages: AnalysisWorkerRequest[] = [];
  terminated = false;
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor() {
    MockWorker.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  postMessage(message: AnalysisWorkerRequest): void {
    this.postedMessages.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  emitMessage(data: AnalysisWorkerResponse): void {
    for (const listener of this.listeners.get('message') ?? []) {
      listener({ data });
    }
  }

  emitError(): void {
    for (const listener of this.listeners.get('error') ?? []) {
      listener({});
    }
  }
}

const SAMPLE_RESULT: StoryAnalysisResult = {
  characters: [
    {
      id: 'char-1',
      mainName: 'Jim Hawkins',
      aliases: ['Jim'],
      firstAppearanceOffset: 0,
      lastAppearanceOffset: 42,
      mentionCount: 2,
    },
  ],
  quotations: [],
};

const SAMPLE_WHOS_WHO: readonly WhosWhoCharacter[] = [
  {
    id: 'char-1',
    mainName: 'Jim Hawkins',
    aliases: ['Jim'],
    firstAppearanceOffset: 0,
    lastAppearanceOffset: 42,
    mentionCount: 2,
    speakingLineCount: 0,
    totalRelationCount: 0,
    firstAppearance: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
    lastAppearance: { sectionIndex: 0, characterOffset: 42, sectionTitle: 'Chapter 1' },
  },
];

const SAMPLE_FAMILY_TREE: WhosWhoFamilyTree = { families: [] };
const SAMPLE_TIMELINE: StoryTimeline = {
  chapters: [
    {
      sectionIndex: 0,
      sectionTitle: 'Chapter 1',
      firstAppearances: [
        {
          characterId: 'char-1',
          name: 'Jim Hawkins',
          passage: { sectionIndex: 0, characterOffset: 0, sectionTitle: 'Chapter 1' },
        },
      ],
      mainSpeakers: [],
      events: [],
    },
  ],
};

describe('createStoryAnalysisRunner', () => {
  const originalWorker = globalThis.Worker;
  const originalRequestIdleCallback = (globalThis as Record<string, unknown>).requestIdleCallback;
  const originalCancelIdleCallback = (globalThis as Record<string, unknown>).cancelIdleCallback;

  afterEach(() => {
    MockWorker.instances = [];
    globalThis.Worker = originalWorker;
    if (originalRequestIdleCallback === undefined) {
      delete (globalThis as Record<string, unknown>).requestIdleCallback;
    } else {
      (globalThis as Record<string, unknown>).requestIdleCallback = originalRequestIdleCallback;
    }
    if (originalCancelIdleCallback === undefined) {
      delete (globalThis as Record<string, unknown>).cancelIdleCallback;
    } else {
      (globalThis as Record<string, unknown>).cancelIdleCallback = originalCancelIdleCallback;
    }
    vi.restoreAllMocks();
  });

  it('coalesces superseded worker requests (latest-wins) and returns worker-built artifacts', async () => {
    globalThis.Worker = MockWorker as unknown as typeof Worker;

    const runner = createStoryAnalysisRunner();
    const p1 = runner.analyze('Page 1 text', {
      prefixSections: ['Page 1 text'],
      sectionInfos: [{ index: 0, title: 'Chapter 1' }],
    });
    const p2 = runner.analyze('Page 2 text', {
      prefixSections: ['Page 2 text'],
      sectionInfos: [{ index: 0, title: 'Chapter 1' }],
    });
    const p3 = runner.analyze('Page 3 text', {
      prefixSections: ['Page 3 text'],
      sectionInfos: [{ index: 0, title: 'Chapter 1' }],
    });

    // Request 2 was superseded by request 3 before ever reaching the worker
    await expect(p2).rejects.toBeInstanceOf(StoryAnalysisCancelledError);

    expect(MockWorker.instances).toHaveLength(1);
    const worker = MockWorker.instances[0]!;
    // Only request 1 is in flight on the worker
    expect(worker.postedMessages).toHaveLength(1);
    expect(worker.postedMessages[0]?.text).toBe('Page 1 text');
    expect(worker.postedMessages[0]?.prefixSections).toEqual(['Page 1 text']);
    expect(worker.postedMessages[0]?.sectionInfos).toEqual([{ index: 0, title: 'Chapter 1' }]);

    // Complete request 1 -> request 3 is dispatched next (request 2 skipped)
    worker.emitMessage({
      requestId: worker.postedMessages[0]!.requestId,
      result: SAMPLE_RESULT,
      characters: SAMPLE_WHOS_WHO,
      familyTree: SAMPLE_FAMILY_TREE,
      timeline: SAMPLE_TIMELINE,
    });

    const res1 = await p1;
    expect(res1.characters).toEqual(SAMPLE_RESULT.characters);
    expect(res1.whosWhoCharacters).toEqual(SAMPLE_WHOS_WHO);
    expect(res1.familyTree).toEqual(SAMPLE_FAMILY_TREE);
    expect(res1.timeline).toEqual(SAMPLE_TIMELINE);

    expect(worker.postedMessages).toHaveLength(2);
    expect(worker.postedMessages[1]?.text).toBe('Page 3 text');

    worker.emitMessage({
      requestId: worker.postedMessages[1]!.requestId,
      result: SAMPLE_RESULT,
      characters: SAMPLE_WHOS_WHO,
      familyTree: SAMPLE_FAMILY_TREE,
      timeline: SAMPLE_TIMELINE,
    });

    const res3 = await p3;
    expect(res3.whosWhoCharacters).toEqual(SAMPLE_WHOS_WHO);
    expect(res3.timeline).toEqual(SAMPLE_TIMELINE);

    runner.destroy();
    expect(worker.terminated).toBe(true);
  });

  it('cancels superseded idle callbacks in fallback mode and assembles artifacts for the latest request', async () => {
    globalThis.Worker = undefined as unknown as typeof Worker;

    const scheduledCallbacks = new Map<number, () => void>();
    const cancelledHandles: number[] = [];
    let nextHandle = 1;

    (globalThis as Record<string, unknown>).requestIdleCallback = (cb: () => void) => {
      const handle = nextHandle++;
      scheduledCallbacks.set(handle, cb);
      return handle;
    };
    (globalThis as Record<string, unknown>).cancelIdleCallback = (handle: number) => {
      cancelledHandles.push(handle);
      scheduledCallbacks.delete(handle);
    };

    const runner = createStoryAnalysisRunner();
    const p1 = runner.analyze('Jim Hawkins arrived at the Benbow Inn.', {
      prefixSections: ['Jim Hawkins arrived at the Benbow Inn.'],
      sectionInfos: [{ index: 0, title: 'Chapter 1' }],
    });
    const ch1 =
      'Jim Hawkins watched Billy Bones pace the Benbow Inn. "Bring rum, Jim," said Billy Bones. ' +
      'Jim Hawkins nodded quietly as Dr. Livesey arrived.';
    const p2 = runner.analyze(ch1, {
      prefixSections: [ch1],
      sectionInfos: [{ index: 0, title: 'Chapter 1: At the Benbow Inn' }],
    });

    // First idle callback was cancelled and rejected with cancellation error
    expect(cancelledHandles).toEqual([1]);
    await expect(p1).rejects.toSatisfy((err: unknown) => isStoryAnalysisCancelledError(err));

    // Only the latest idle callback remains scheduled
    expect(Array.from(scheduledCallbacks.keys())).toEqual([2]);
    scheduledCallbacks.get(2)?.();

    const res2 = await p2;
    expect(res2.characters.length).toBeGreaterThanOrEqual(2);
    expect(res2.whosWhoCharacters?.length).toBe(res2.characters.length);
    expect(res2.familyTree).toBeDefined();
    expect(res2.timeline?.chapters.length).toBe(1);

    runner.destroy();
  });

  it('terminates the worker, rejects active and queued requests, and rejects calls after destroy()', async () => {
    globalThis.Worker = MockWorker as unknown as typeof Worker;

    const runner = createStoryAnalysisRunner();
    const p1 = runner.analyze('Active request');
    const p2 = runner.analyze('Queued request');

    const worker = MockWorker.instances[0]!;
    expect(worker.terminated).toBe(false);

    runner.destroy();

    expect(worker.terminated).toBe(true);
    await expect(p1).rejects.toThrow(/destroyed/i);
    await expect(p2).rejects.toThrow(/destroyed/i);
    await expect(runner.analyze('After destroy')).rejects.toThrow(/destroyed/i);
  });

  it('forwards extractedQuotations from worker responses', async () => {
    globalThis.Worker = MockWorker as unknown as typeof Worker;

    const extractedQuotations: readonly AnalysisQuotationInput[] = [
      {
        id: 'quote-1',
        text: 'Set the lantern on the rail.',
        spans: [{ start: 120, end: 150 }],
      },
    ];

    const runner = createStoryAnalysisRunner();
    const pending = runner.analyze('Masked front matter\n"Set the lantern on the rail."');
    const worker = MockWorker.instances[0]!;
    worker.emitMessage({
      requestId: worker.postedMessages[0]!.requestId,
      result: SAMPLE_RESULT,
      extractedQuotations,
    });

    const res = await pending;
    expect(res.extractedQuotations).toEqual(extractedQuotations);
    runner.destroy();
  });

  it('returns masked extractedQuotations in idle artifact mode when front matter contains quotes', async () => {
    globalThis.Worker = undefined as unknown as typeof Worker;

    const frontMatter = [
      'The Project Gutenberg eBook of Harbor Watch',
      'Title: Harbor Watch',
      'Author: Mira Solis',
      '*** START OF THE PROJECT GUTENBERG EBOOK HARBOR WATCH ***',
      '',
      "Transcriber's Note:",
      'Minor "printer" corrections and "archaic" spellings were retained.',
    ].join('\n');
    const ch1 = [
      'Chapter 1',
      'Clara Vance watched Captain Hale at the pier.',
      '"Set the lantern on the rail," said Clara Vance.',
      '"The fog is lifting," replied Captain Hale.',
    ].join('\n');
    const fullText = `${frontMatter}\n${ch1}`;

    const runner = createStoryAnalysisRunner();
    const res = await runner.analyze(fullText, {
      authors: ['Mira Solis'],
      bookTitle: 'Harbor Watch',
      prefixSections: [frontMatter, ch1],
      sectionInfos: [
        { index: 0, title: 'Front Matter' },
        { index: 1, title: 'Chapter 1' },
      ],
    });

    expect(res.extractedQuotations).toBeDefined();
    expect(res.extractedQuotations?.map((q) => q.id)).toEqual(['quote-1', 'quote-2']);
    expect(res.extractedQuotations?.[0]?.text).toContain('Set the lantern on the rail');
    expect(res.quotations.map((q) => q.quoteId)).toEqual(['quote-1', 'quote-2']);

    runner.destroy();
  });

  it('returns masked extractedQuotations in idle non-artifact mode with front matter and excludedRanges', async () => {
    globalThis.Worker = undefined as unknown as typeof Worker;

    const excludedPrefix = 'Editorial note citing "first edition" and "revised text" before the story.';
    const storyText = [
      'Chapter 1',
      'Nadia Chen spoke to Tomas Reyes on the platform.',
      '"The night train is arriving," said Nadia Chen.',
    ].join('\n');
    const fullText = `${excludedPrefix}\n${storyText}`;

    const runner = createStoryAnalysisRunner();
    const res = await runner.analyze(fullText, {
      authors: ['Sora Lin'],
      bookTitle: 'Night Platform',
      excludedRanges: [{ start: 0, end: excludedPrefix.length }],
    });

    expect(res.extractedQuotations).toBeDefined();
    expect(res.extractedQuotations?.map((q) => q.id)).toEqual(['quote-1']);
    expect(res.extractedQuotations?.[0]?.text).toContain('The night train is arriving');
    expect(res.quotations.map((q) => q.quoteId)).toEqual(['quote-1']);

    runner.destroy();
  });
});
