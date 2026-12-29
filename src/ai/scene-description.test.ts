import { describe, expect, it } from 'vitest';
import {
  buildSceneDescription,
  buildSceneDescriptionUpToPosition,
} from './scene-description';

describe('buildSceneDescription', () => {
  it('builds a concise scene description and passage strictly from the book words up to the position', () => {
    const prefixText = [
      'Chapter 1: Fog at the Pier',
      '',
      'The harbor bells rang softly across the dark water at dusk. Captain Rowan stood beside the timber piling with a brass lantern.',
      '',
      'Clara Vance stepped out of the mist holding a folded sea chart. Raindrops tapped against the quay stones.',
    ].join('\n');

    const result = buildSceneDescription({
      prefixText,
      chapterTitle: 'Chapter 1: Fog at the Pier',
    });

    expect(result.passage).toContain('Clara Vance stepped out of the mist');
    expect(result.passage).toContain('Raindrops tapped against the quay stones.');
    expect(result.sceneDescription).toContain('Clara Vance stepped out of the mist');
    expect(result.sceneDescription.length).toBeLessThanOrEqual(320);
    expect(result.passage.length).toBeLessThanOrEqual(520);
  });

  it('falls back cleanly when prefixText is empty', () => {
    const withChapter = buildSceneDescription({
      prefixText: '   \n\n  ',
      chapterTitle: 'Chapter 1: Dawn',
    });
    expect(withChapter.sceneDescription).toBe('Opening scene from Chapter 1: Dawn.');
    expect(withChapter.passage).toBe('Chapter 1: Dawn');

    const withoutChapter = buildSceneDescription({ prefixText: '' });
    expect(withoutChapter.sceneDescription).toBe('Current scene in the book.');
    expect(withoutChapter.passage).toBe('');
  });

  it('respects maxDescriptionChars and maxPassageChars bounds for long single sentences', () => {
    const longSentence =
      'Across the windswept moorland the carriage lanterns swayed through the silver mist while distant church bells echoed over the cobbled road toward the stone bridge and the quiet inn beyond the ridge.';
    const result = buildSceneDescription({
      prefixText: longSentence,
      maxDescriptionChars: 80,
      maxPassageChars: 120,
    });
    expect(result.sceneDescription.length).toBeLessThanOrEqual(80);
    expect(result.passage.length).toBeLessThanOrEqual(120);
    expect(result.sceneDescription.length).toBeGreaterThan(0);
    expect(result.passage.length).toBeGreaterThan(0);
  });

  it('no-spoiler property: adding arbitrary text after the reader position never changes sceneDescription or passage', () => {
    const baseBook = [
      'Chapter 1: The Harbor',
      '',
      'Captain Rowan watched the fishing boats return through the evening fog.',
      'A single warm lantern swung from the iron hook at the end of the pier.',
      '',
      'Clara Vance arrived breathless, carrying a leather satchel and a tin compass.',
      '"We sail before sunrise," Rowan whispered, glancing toward the lighthouse.',
      '',
      'Chapter 2: The Crossing',
      '',
      'The brigantine cut through black swells while seagulls wheeled above the mast.',
    ].join('\n');

    const spoilerSuffixes = [
      '\n\nSuddenly Admiral Thorne betrayed the crew and revealed the hidden treasure map!',
      ' SPOILER_TOKEN_ALPHA_9999 Captain Rowan was actually the missing prince all along.',
      '\n\nChapter 99: Epilogue\n\nEveryone returned to Zylphoria with the emerald crown.',
      '!!!??? Final reveal: Clara Vance had been the lighthouse keeper for twenty years.',
    ];

    // Check across every sentence/paragraph/mid-word boundary in baseBook
    const offsets = [0, 10, 45, 90, 140, 210, 290, 360, baseBook.length];

    for (const offset of offsets) {
      const prefixOnly = baseBook.slice(0, offset);
      const baseline = buildSceneDescriptionUpToPosition(baseBook, offset, {
        chapterTitle: 'Chapter 1: The Harbor',
      });
      const direct = buildSceneDescription({
        prefixText: prefixOnly,
        chapterTitle: 'Chapter 1: The Harbor',
      });
      expect(baseline).toEqual(direct);

      for (const suffix of spoilerSuffixes) {
        const extendedBook = `${prefixOnly}${suffix}`;
        const withLaterText = buildSceneDescriptionUpToPosition(extendedBook, offset, {
          chapterTitle: 'Chapter 1: The Harbor',
        });

        expect(withLaterText).toEqual(baseline);
        expect(withLaterText.sceneDescription).not.toContain('SPOILER_TOKEN_ALPHA_9999');
        expect(withLaterText.passage).not.toContain('SPOILER_TOKEN_ALPHA_9999');
        expect(withLaterText.sceneDescription).not.toContain('Admiral Thorne');
        expect(withLaterText.passage).not.toContain('Admiral Thorne');
        expect(withLaterText.sceneDescription).not.toContain('Zylphoria');
        expect(withLaterText.passage).not.toContain('Zylphoria');
      }
    }
  });
});
