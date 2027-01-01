import { describe, expect, it } from 'vitest';
import {
  analyzeStory,
  buildStoryTimeline,
  type TimelineSectionInfo,
} from '../src/analysis/index.ts';

describe('src/analysis/timeline.ts', () => {
  const ch1 = [
    'Chapter 1: At the Harbor Gate',
    'Clara Vance arrived at the harbor gate before dawn with a sealed satchel.',
    '"The tide is turning, Julian Novak," said Clara Vance.',
    '"Then we should board now, Clara Vance," replied Julian Novak.',
    '"Keep the lantern low, Julian Novak," whispered Clara Vance.',
    'That evening Dr. Elena Reyes examined the harbor manifest and warned Clara Vance of the storm.',
    'Dr. Elena Reyes handed a compass to Julian Novak before departing.',
  ].join('\n\n');

  const ch2 = [
    'Chapter 2: The Northern Crossing',
    'Weeks later, Captain Orlov welcomed Clara Vance and Julian Novak aboard the schooner.',
    '"Set the topsail at once, Clara Vance," declared Captain Orlov.',
    '"We are clear of the reef, Captain Orlov," answered Julian Novak.',
    'At midnight, Inspector Hale discovered a hidden compartment beneath the chart table.',
    'Inspector Hale showed the logbook to Captain Orlov.',
  ].join('\n\n');

  const sectionInfos: readonly TimelineSectionInfo[] = [
    { index: 0, title: 'Chapter 1: At the Harbor Gate' },
    { index: 1, title: 'Chapter 2: The Northern Crossing' },
  ];

  it('builds a per-chapter timeline with first appearances, main speakers, and verbatim event sentences', () => {
    const prefixSections = [ch1, ch2];
    const analysisResult = analyzeStory({ text: prefixSections.join('\n') });
    const timeline = buildStoryTimeline({
      prefixSections,
      sectionInfos,
      analysisResult,
    });

    expect(timeline.chapters).toHaveLength(2);

    const c1 = timeline.chapters[0]!;
    expect(c1.sectionIndex).toBe(0);
    expect(c1.sectionTitle).toBe('Chapter 1: At the Harbor Gate');

    // First appearances in Chapter 1
    const c1FirstNames = c1.firstAppearances.map((a) => a.name);
    expect(c1FirstNames.some((n) => n.includes('Clara Vance'))).toBe(true);
    expect(c1FirstNames.some((n) => n.includes('Julian Novak'))).toBe(true);
    expect(c1FirstNames.some((n) => n.includes('Elena Reyes'))).toBe(true);
    expect(c1FirstNames.some((n) => n.includes('Orlov'))).toBe(false);

    // Main speakers in Chapter 1 (Clara has 2 quotes, Julian has 1)
    expect(c1.mainSpeakers.length).toBeGreaterThanOrEqual(2);
    expect(c1.mainSpeakers[0]?.name).toContain('Clara Vance');
    expect(c1.mainSpeakers[0]?.quoteCount).toBe(2);
    expect(c1.mainSpeakers[0]?.passage.sectionIndex).toBe(0);

    // Verbatim event sentences in Chapter 1: every event text MUST be an exact substring of ch1
    expect(c1.events.length).toBeGreaterThan(0);
    expect(c1.events.length).toBeLessThanOrEqual(3);
    for (const ev of c1.events) {
      expect(ch1.includes(ev.text)).toBe(true);
      expect(ev.passage.sectionIndex).toBe(0);
      expect(ev.passage.sectionTitle).toBe('Chapter 1: At the Harbor Gate');
      expect(ch1.slice(ev.passage.characterOffset).startsWith(ev.text)).toBe(true);
    }

    // Chapter 2 introduces Captain Orlov & Inspector Hale (NOT Clara or Julian again)
    const c2 = timeline.chapters[1]!;
    const c2FirstNames = c2.firstAppearances.map((a) => a.name);
    expect(c2FirstNames.some((n) => n.includes('Orlov'))).toBe(true);
    expect(c2FirstNames.some((n) => n.includes('Hale'))).toBe(true);
    expect(c2FirstNames.some((n) => n.includes('Clara Vance'))).toBe(false);

    expect(c2.mainSpeakers.length).toBeGreaterThanOrEqual(1);
    expect(c2.events.length).toBeGreaterThan(0);
    for (const ev of c2.events) {
      expect(ch2.includes(ev.text)).toBe(true);
      expect(ev.passage.sectionIndex).toBe(1);
      expect(ch2.slice(ev.passage.characterOffset).startsWith(ev.text)).toBe(true);
    }
  });

  it('is strictly deterministic across repeated calls and handles empty input cleanly', () => {
    expect(
      buildStoryTimeline({
        prefixSections: [],
        sectionInfos: [],
        analysisResult: { characters: [], quotations: [] },
      }),
    ).toEqual({ chapters: [] });

    const prefixSections = [ch1, ch2];
    const analysisResult = analyzeStory({ text: prefixSections.join('\n') });
    const first = buildStoryTimeline({ prefixSections, sectionInfos, analysisResult });
    const second = buildStoryTimeline({ prefixSections, sectionInfos, analysisResult });
    expect(second).toEqual(first);
  });

  it('propagates AI provenance on first appearances and main speakers while leaving rule-only items and verbatim events unmarked', () => {
    const prefixSections = [ch1];
    const baseResult = analyzeStory({ text: ch1 });
    const claraChar = baseResult.characters.find((c) => c.mainName.includes('Clara'))!;
    const julianChar = baseResult.characters.find((c) => c.mainName.includes('Julian'))!;
    const elenaChar = baseResult.characters.find((c) => c.mainName.includes('Elena'))!;

    const aiAnalysis = {
      ...baseResult,
      characters: baseResult.characters.map((c) => {
        if (c.id === claraChar.id) {
          return { ...c, source: 'ai' as const };
        }
        if (c.id === julianChar.id) {
          return { ...c, aiMergedFrom: ['J. Novak'] };
        }
        if (c.id === elenaChar.id) {
          return { ...c, source: 'rules' as const };
        }
        return c;
      }),
      quotations: baseResult.quotations.map((q) => {
        if (q.characterId === julianChar.id) {
          return { ...q, source: 'ai' as const };
        }
        return q;
      }),
    };

    const timeline = buildStoryTimeline({
      prefixSections,
      sectionInfos: [sectionInfos[0]!],
      analysisResult: aiAnalysis,
    });

    const chapter = timeline.chapters[0]!;
    const claraApp = chapter.firstAppearances.find((a) => a.characterId === claraChar.id)!;
    const julianApp = chapter.firstAppearances.find((a) => a.characterId === julianChar.id)!;
    const elenaApp = chapter.firstAppearances.find((a) => a.characterId === elenaChar.id)!;

    expect(claraApp.source).toBe('ai');
    expect(claraApp.aiMerged).toBeUndefined();
    expect(julianApp.source).toBeUndefined();
    expect(julianApp.aiMerged).toBe(true);
    expect(elenaApp.source).toBe('rules');
    expect(elenaApp.aiMerged).toBeUndefined();

    const claraSpeaker = chapter.mainSpeakers.find((s) => s.characterId === claraChar.id)!;
    const julianSpeaker = chapter.mainSpeakers.find((s) => s.characterId === julianChar.id)!;

    expect(claraSpeaker.source).toBe('ai');
    expect(claraSpeaker.hasAiAttribution).toBeUndefined();
    expect(julianSpeaker.aiMerged).toBe(true);
    expect(julianSpeaker.hasAiAttribution).toBe(true);

    // Verbatim events stay untouched with no AI metadata
    expect(chapter.events.length).toBeGreaterThan(0);
    for (const ev of chapter.events) {
      expect(ch1.includes(ev.text)).toBe(true);
      expect('source' in ev).toBe(false);
    }
  });
});

describe('no-spoiler property for story timeline', () => {
  const ch1 = [
    'Chapter 1: At the Harbor Gate',
    'Clara Vance arrived at the harbor gate before dawn with a sealed satchel.',
    '"The tide is turning, Julian Novak," said Clara Vance.',
    '"Then we should board now, Clara Vance," replied Julian Novak.',
    'That evening Dr. Elena Reyes examined the harbor manifest and warned Clara Vance of the storm.',
  ].join('\n');

  const ch2 = [
    'Chapter 2: The Northern Crossing',
    'Weeks later, Captain Orlov welcomed Clara Vance and Julian Novak aboard the schooner.',
    '"Set the topsail at once, Clara Vance," declared Captain Orlov.',
    'At midnight, Inspector Hale discovered a hidden compartment beneath the chart table.',
  ].join('\n');

  const sectionInfos: readonly TimelineSectionInfo[] = [
    { index: 0, title: 'Chapter 1: At the Harbor Gate' },
    { index: 1, title: 'Chapter 2: The Northern Crossing' },
  ];

  it('never leaks unread chapters or unread sentences into an earlier prefix timeline', () => {
    // Prefix 1: mid-Chapter 1 (before Dr. Elena Reyes appears)
    const midCh1Cutoff = ch1.indexOf('That evening');
    const midCh1 = ch1.slice(0, midCh1Cutoff);
    const midTimeline = buildStoryTimeline({
      prefixSections: [midCh1],
      sectionInfos,
      analysisResult: analyzeStory({ text: midCh1 }),
    });

    expect(midTimeline.chapters).toHaveLength(1);
    const midChapter = midTimeline.chapters[0]!;
    expect(midChapter.firstAppearances.some((a) => a.name.includes('Elena'))).toBe(false);
    expect(midChapter.firstAppearances.some((a) => a.name.includes('Orlov'))).toBe(false);
    for (const ev of midChapter.events) {
      expect(midCh1.includes(ev.text)).toBe(true);
      expect(ev.text).not.toContain('Elena');
      expect(ev.text).not.toContain('Orlov');
      expect(ev.passage.characterOffset).toBeLessThan(midCh1.length);
    }

    // Prefix 2: end of Chapter 1 vs. end of Chapter 2 -> Chapter 1 entry must remain identical
    const ch1OnlyTimeline = buildStoryTimeline({
      prefixSections: [ch1],
      sectionInfos,
      analysisResult: analyzeStory({ text: ch1 }),
    });
    const fullTimeline = buildStoryTimeline({
      prefixSections: [ch1, ch2],
      sectionInfos,
      analysisResult: analyzeStory({ text: `${ch1}\n${ch2}` }),
    });

    expect(ch1OnlyTimeline.chapters).toHaveLength(1);
    expect(fullTimeline.chapters).toHaveLength(2);
    expect(fullTimeline.chapters[0]).toEqual(ch1OnlyTimeline.chapters[0]);
  });
});
