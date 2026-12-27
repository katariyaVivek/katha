import { describe, expect, it } from 'vitest';
import {
  analyzeStory,
  buildStoryTimeline,
  detectNonStoryMatter,
  findChapterHeadings,
  maskNonStoryMatter,
  splitPrefixIntoChapters,
} from '../src/analysis';
import {
  buildWhosWhoCharacters,
  buildWhosWhoFamilyTree,
} from '../src/analysis/whos-who';

describe('Front and back matter detection (offline, rule-based)', () => {
  it('excludes Project Gutenberg header, START/END markers, and licence while keeping story chapters', () => {
    const text = [
      'The Project Gutenberg eBook of The Lantern of Saltmere',
      'This ebook is for the use of anyone anywhere in the United States and most other parts of the world.',
      'Title: The Lantern of Saltmere',
      'Author: Clara Aldridge',
      'Release date: March 1, 2026 [eBook #99999]',
      'Produced by Milo Fenwick and the Online Distributed Proofreading Team',
      '',
      '*** START OF THE PROJECT GUTENBERG EBOOK THE LANTERN OF SALTMERE ***',
      '',
      'CHAPTER I.',
      '',
      'Maren Halstead carried the brass lantern down the stone pier. "Wait for the tide," said Corbin Vane.',
      'Maren Halstead nodded to Corbin Vane and fastened the cloak.',
      '',
      '*** END OF THE PROJECT GUTENBERG EBOOK THE LANTERN OF SALTMERE ***',
      '',
      'END OF THE PROJECT GUTENBERG EBOOK',
      'Project Gutenberg Literary Archive Foundation',
      'Section 1. General Terms of Use and Redistributing Project Gutenberg electronic works.',
      'Professor Gregory Newby and Michael Hart founded the archive in Salt Lake City.',
    ].join('\n');

    const result = maskNonStoryMatter(text, {
      authors: ['Clara Aldridge'],
      bookTitle: 'The Lantern of Saltmere',
    });

    expect(result.maskedText.length).toBe(text.length);
    expect(result.excludedSpans.some((s) => s.category === 'gutenberg-header')).toBe(true);
    expect(result.excludedSpans.some((s) => s.category === 'gutenberg-licence')).toBe(true);

    expect(result.maskedText).toContain('Maren Halstead');
    expect(result.maskedText).toContain('Corbin Vane');
    expect(result.maskedText).not.toContain('Milo Fenwick');
    expect(result.maskedText).not.toContain('Gregory Newby');
    expect(result.maskedText).not.toContain('Michael Hart');

    const analysis = analyzeStory({
      text,
      authors: ['Clara Aldridge'],
      bookTitle: 'The Lantern of Saltmere',
    });
    const names = analysis.characters.map((c) => c.mainName);
    expect(names.some((n) => n.includes('Maren Halstead'))).toBe(true);
    expect(names.some((n) => n.includes('Corbin Vane'))).toBe(true);
    expect(names.some((n) => n.includes('Milo Fenwick'))).toBe(false);
    expect(names.some((n) => n.includes('Clara Aldridge'))).toBe(false);
    expect(names.some((n) => n.includes('Gregory Newby'))).toBe(false);
    expect(names.some((n) => n.includes('Michael Hart'))).toBe(false);
  });

  it('excludes title page and publisher imprint blocks', () => {
    const text = [
      'THE LANTERN OF SALTMERE',
      'BY',
      'CLARA ALDRIDGE',
      'WITH ILLUSTRATIONS BY THEODORE VANCE',
      '',
      'LONDON:',
      'ALDER & PINE PRESS',
      'PUBLISHED BY ALDER & PINE PRESS, 1894',
      'ALL RIGHTS RESERVED',
      'PRINTED BY HARBOR PRESS, EDINBURGH',
      '',
      'CHAPTER I.',
      '',
      'Maren Halstead opened the harbour gate. "Good morning," said Corbin Vane.',
    ].join('\n');

    const detected = detectNonStoryMatter(text, {
      authors: ['Clara Aldridge'],
      bookTitle: 'The Lantern of Saltmere',
    });
    expect(
      detected.excludedSpans.some(
        (s) => s.category === 'title-page' || s.category === 'publisher-imprint',
      ),
    ).toBe(true);

    const { maskedText } = maskNonStoryMatter(text, {
      authors: ['Clara Aldridge'],
      bookTitle: 'The Lantern of Saltmere',
    });
    expect(maskedText).not.toContain('CLARA ALDRIDGE');
    expect(maskedText).not.toContain('THEODORE VANCE');
    expect(maskedText).not.toContain('ALDER & PINE PRESS');
    expect(maskedText).toContain('Maren Halstead');
    expect(maskedText).toContain('Corbin Vane');
  });

  it('excludes Table of Contents and List of Illustrations', () => {
    const text = [
      'CONTENTS',
      '',
      'CHAPTER I. The Brass Lantern ... 1',
      'CHAPTER II. The Salt Marsh ... 14',
      'CHAPTER III. The Bell Tower ... 29',
      '',
      'LIST OF ILLUSTRATIONS',
      '',
      'Frontispiece: Maren Halstead at the pier by Theodore Vance ... facing p. 1',
      'Corbin Vane and Tamsin Rowan in the fog ... facing p. 18',
      '',
      'CHAPTER I.',
      '',
      'Maren Halstead lit the brass lantern before dawn. "Stay close," said Corbin Vane.',
    ].join('\n');

    const { maskedText, excludedSpans } = maskNonStoryMatter(text);
    expect(excludedSpans.some((s) => s.category === 'contents')).toBe(true);
    expect(excludedSpans.some((s) => s.category === 'illustrations')).toBe(true);
    expect(maskedText).not.toContain('Theodore Vance');
    expect(maskedText).not.toContain('Tamsin Rowan');
    expect(maskedText).toContain('Maren Halstead lit the brass lantern');

    // Only the real story CHAPTER I. heading should be detected, not the TOC entries
    const headings = findChapterHeadings(maskedText);
    expect(headings).toHaveLength(1);
    expect(headings[0]?.title).toBe('CHAPTER I.');
  });

  it('excludes standalone and inline Transcriber and Editor notes', () => {
    const text = [
      "TRANSCRIBER'S NOTE",
      '',
      'Obvious typographical errors were corrected by Milo Fenwick.',
      'Original spelling by Clara Aldridge has been retained.',
      '',
      'CHAPTER I.',
      '',
      '[Editor’s Note: Prepared by Arthur Pendelton from the 1894 first edition.]',
      'Maren Halstead waited on the quay. "The packet boat is late," said Corbin Vane.',
    ].join('\n');

    const { maskedText, excludedSpans } = maskNonStoryMatter(text);
    expect(excludedSpans.some((s) => s.category === 'transcriber-note')).toBe(true);
    expect(excludedSpans.some((s) => s.category === 'editor-note')).toBe(true);
    expect(maskedText).not.toContain('Milo Fenwick');
    expect(maskedText).not.toContain('Arthur Pendelton');
    expect(maskedText).toContain('Maren Halstead waited on the quay.');
  });

  it('excludes prefaces and introductions signed by someone other than the author, but keeps an author preface', () => {
    const thirdPartyPreface = [
      'PREFACE.',
      '',
      'In this celebrated maritime tale, Clara Aldridge contrasts Maren Halstead with older coastal heroines.',
      'Critics such as Sir Oswald Merriweather praised the brisk opening chapters.',
      '',
      'Herbert Bellamy.',
      'July 1894.',
      '',
      'CHAPTER I.',
      '',
      'Maren Halstead checked the tide gauge. "Ready to sail," said Corbin Vane.',
    ].join('\n');

    const thirdPartyMasked = maskNonStoryMatter(thirdPartyPreface, {
      authors: ['Clara Aldridge'],
    });
    expect(thirdPartyMasked.excludedSpans.some((s) => s.category === 'non-author-preface')).toBe(true);
    expect(thirdPartyMasked.maskedText).not.toContain('Herbert Bellamy');
    expect(thirdPartyMasked.maskedText).not.toContain('Oswald Merriweather');
    expect(thirdPartyMasked.maskedText).toContain('Maren Halstead checked the tide gauge.');

    const authorPreface = [
      "AUTHOR'S PREFACE",
      '',
      'I began writing these sketches beside the Saltmere breakwater.',
      'My friend Tobias Finch lent me the old harbour charts.',
      '',
      'Clara Aldridge.',
      '',
      'CHAPTER I.',
      '',
      'Maren Halstead checked the tide gauge.',
    ].join('\n');

    const authorMasked = maskNonStoryMatter(authorPreface, {
      authors: ['Clara Aldridge'],
    });
    expect(authorMasked.excludedSpans.some((s) => s.category === 'non-author-preface')).toBe(false);
    expect(authorMasked.maskedText).toContain('Tobias Finch');
  });

  it('respects explicit epub:type excludedRanges while preserving exact offsets', () => {
    const text = [
      'Dedicated to Sir Cedric Halcyon.',
      'CHAPTER I.',
      'Maren Halstead greeted Corbin Vane at the pier.',
    ].join('\n');

    const { maskedText, excludedSpans } = maskNonStoryMatter(text, {
      excludedRanges: [{ start: 0, end: 32 }],
    });

    expect(maskedText.length).toBe(text.length);
    expect(excludedSpans.some((s) => s.category === 'epub-marked')).toBe(true);
    expect(maskedText).not.toContain('Cedric Halcyon');
    expect(maskedText.indexOf('Maren Halstead')).toBe(text.indexOf('Maren Halstead'));
  });

  it('does not mask mid-story chapters when a wrapped prose line contains words like "contents." or "illustrations."', () => {
    const text = [
      'CHAPTER I.',
      '',
      'Maren Halstead opened the sealed dispatch and examined its',
      'contents.',
      'Corbin Vane stood beside the harbour wall and waited for her reply.',
      'Tamsin Rowan brought the lantern down the stone steps.',
    ].join('\n');

    const { maskedText, excludedSpans } = maskNonStoryMatter(text);
    expect(excludedSpans).toHaveLength(0);
    expect(maskedText).toBe(text);
  });

  it('does not misclassify a long wrapped pre-chapter prose essay as a title page', () => {
    const text = [
      'Notes on the coastal tides by Clara Aldridge.',
      'The lantern keeper watches the harbour mouth each autumn.',
      'Every tide leaves fresh salt along the weathered timber.',
      'Old charts remain useful even when the shoals shift.',
      'Sailors still trust the bell tower in heavy fog.',
      'Maren Halstead remembered these lessons throughout the voyage.',
      '',
      'CHAPTER I.',
      '',
      'Corbin Vane arrived at dawn.',
    ].join('\n');

    const { excludedSpans } = maskNonStoryMatter(text);
    expect(excludedSpans.some((s) => s.category === 'title-page')).toBe(false);
  });
});

describe('In-file chapter heading splitting', () => {
  it('splits a single spine file into multiple chapters and resolves appearance, relation, family, and timeline titles', () => {
    const spineFile = [
      'THE LANTERN OF SALTMERE',
      'BY CLARA ALDRIDGE',
      '',
      'CHAPTER I.',
      '',
      'Maren Halstead and Bramwell Halstead walked along the stone quay at dawn.',
      'Bramwell Halstead arrived with his sister, Maren Halstead, by the lantern shed.',
      '"Keep the lantern dry," said Maren Halstead to Bramwell Halstead.',
      '',
      'CHAPTER II.',
      '',
      'Corbin Vane met Maren Halstead at the salt marsh.',
      '"Bring the charts," said Corbin Vane. "I have them here," replied Maren Halstead.',
      '',
      'CHAPTER III.',
      '',
      'Tamsin Rowan welcomed Corbin Vane and Maren Halstead to the bell tower.',
      '"The fog is lifting," said Tamsin Rowan.',
    ].join('\n');

    const prefixSections = [spineFile];
    const bookSections = [{ index: 0, id: 'part-1', title: 'Part One (Spine File)' }];
    const matterOptions = { authors: ['Clara Aldridge'], bookTitle: 'The Lantern of Saltmere' };

    const spans = splitPrefixIntoChapters(prefixSections, bookSections, matterOptions);
    const titles = spans.map((s) => s.title);
    expect(titles).toContain('CHAPTER I.');
    expect(titles).toContain('CHAPTER II.');
    expect(titles).toContain('CHAPTER III.');
    expect(titles).not.toContain('Part One (Spine File)');

    const analysis = analyzeStory({ text: spineFile, ...matterOptions });
    const characters = buildWhosWhoCharacters(analysis, prefixSections, bookSections, matterOptions);

    const maren = characters.find((c) => c.mainName.includes('Maren Halstead'));
    const corbin = characters.find((c) => c.mainName.includes('Corbin Vane'));
    const tamsin = characters.find((c) => c.mainName.includes('Tamsin Rowan'));

    expect(maren?.firstAppearance.sectionTitle).toBe('CHAPTER I.');
    expect(maren?.lastAppearance.sectionTitle).toBe('CHAPTER III.');
    expect(maren?.firstAppearance.sectionIndex).toBe(0);
    expect(maren?.lastAppearance.sectionIndex).toBe(0);

    expect(corbin?.firstAppearance.sectionTitle).toBe('CHAPTER II.');
    expect(corbin?.lastAppearance.sectionTitle).toBe('CHAPTER III.');

    expect(tamsin?.firstAppearance.sectionTitle).toBe('CHAPTER III.');

    const marenCorbinRel = maren?.relations?.find((r) => r.targetName.includes('Corbin'));
    expect(marenCorbinRel?.passage.sectionTitle).toBe('CHAPTER II.');

    const familyTree = buildWhosWhoFamilyTree(analysis, prefixSections, bookSections, matterOptions);
    const halsteadLink = familyTree.families
      .flatMap((f) => f.links)
      .find((l) => l.passage.sectionTitle === 'CHAPTER I.');
    expect(halsteadLink).toBeDefined();

    const timeline = buildStoryTimeline({
      prefixSections,
      sectionInfos: bookSections,
      analysisResult: analysis,
      ...matterOptions,
    });
    expect(timeline.chapters.map((c) => c.sectionTitle)).toEqual(['CHAPTER I.', 'CHAPTER II.', 'CHAPTER III.']);
  });
});

describe('No-spoiler property with front/back matter and in-file chapters', () => {
  it('adding later chapters and Project Gutenberg back matter never mutates earlier analysis outputs', () => {
    const frontMatter = [
      'The Project Gutenberg eBook of The Lantern of Saltmere',
      '*** START OF THE PROJECT GUTENBERG EBOOK THE LANTERN OF SALTMERE ***',
      '',
      'PREFACE',
      '',
      'An appreciation of Clara Aldridge by critic Herbert Bellamy.',
      'Herbert Bellamy.',
      '',
    ].join('\n');

    const ch1 = [
      'CHAPTER I.',
      '',
      'Maren Halstead lifted the lantern. "The harbour bell is ringing," said Corbin Vane.',
      '"We should check the moorings," replied Maren Halstead.',
    ].join('\n');

    const ch2 = [
      'CHAPTER II.',
      '',
      'Tamsin Rowan arrived with urgent news for Maren Halstead.',
      '"Doria Lockridge has vanished from the lighthouse," said Tamsin Rowan. "Doria Lockridge left her key behind."',
    ].join('\n');

    const backMatter = [
      '*** END OF THE PROJECT GUTENBERG EBOOK THE LANTERN OF SALTMERE ***',
      '',
      'Project Gutenberg Literary Archive Foundation',
      'Section 1. General Terms of Use. Michael Hart and Gregory Newby.',
    ].join('\n');

    const matterOptions = {
      authors: ['Clara Aldridge'],
      bookTitle: 'The Lantern of Saltmere',
    };

    const prefixEarly = `${frontMatter}\n${ch1}`;
    const prefixLater = `${frontMatter}\n${ch1}\n\n${ch2}\n\n${backMatter}`;

    // Verify prefix up to end of ch1 produces identical masked text regardless of what follows
    const maskedEarly = maskNonStoryMatter(prefixEarly, matterOptions).maskedText;
    const maskedLaterPrefix = maskNonStoryMatter(prefixLater, matterOptions).maskedText.slice(0, prefixEarly.length);
    expect(maskedLaterPrefix).toBe(maskedEarly);

    // Verify early analysis never leaks characters from ch2 or back matter
    const earlyAnalysis = analyzeStory({ text: prefixEarly, ...matterOptions });
    const earlyNames = earlyAnalysis.characters.map((c) => c.mainName);
    expect(earlyNames.some((n) => n.includes('Maren Halstead'))).toBe(true);
    expect(earlyNames.some((n) => n.includes('Corbin Vane'))).toBe(true);
    expect(earlyNames.some((n) => n.includes('Tamsin Rowan'))).toBe(false);
    expect(earlyNames.some((n) => n.includes('Doria Lockridge'))).toBe(false);
    expect(earlyNames.some((n) => n.includes('Herbert Bellamy'))).toBe(false);
    expect(earlyNames.some((n) => n.includes('Michael Hart'))).toBe(false);

    // Verify later analysis still excludes front and back matter
    const laterAnalysis = analyzeStory({ text: prefixLater, ...matterOptions });
    const laterNames = laterAnalysis.characters.map((c) => c.mainName);
    expect(laterNames.some((n) => n.includes('Tamsin Rowan'))).toBe(true);
    expect(laterNames.some((n) => n.includes('Doria Lockridge'))).toBe(true);
    expect(laterNames.some((n) => n.includes('Herbert Bellamy'))).toBe(false);
    expect(laterNames.some((n) => n.includes('Michael Hart'))).toBe(false);
    expect(laterNames.some((n) => n.includes('Gregory Newby'))).toBe(false);
  });

  it('excludes multi-line and emphasized title-page bylines before THE PREFACE or standalone Roman chapters', () => {
    const text = [
      'THE LANTERN OF SALTMERE',
      '',
      'by',
      '',
      'Clara Aldridge',
      '',
      'I',
      '',
      'Maren Halstead checked the beacon on Sundays and Mondays.',
      '"We open the lighthouse on Sundays and Mondays," said Maren Halstead.',
      'Corbin Vane agreed that Sundays were busiest at the pier.',
    ].join('\n');

    const { maskedText, inferredAuthors } = maskNonStoryMatter(text);
    expect(inferredAuthors).toContain('Clara Aldridge');
    expect(maskedText).not.toContain('Clara Aldridge');
    expect(maskedText).toContain('Maren Halstead');

    const emphasized = [
      'THE LANTERN OF SALTMERE',
      '',
      '_BY CLARA ALDRIDGE_',
      '',
      'THE PREFACE',
      '',
      'A note from the author about Saltmere Harbour.',
    ].join('\n');
    const emphResult = maskNonStoryMatter(emphasized);
    expect(emphResult.inferredAuthors).toContain('CLARA ALDRIDGE');
    expect(emphResult.maskedText).not.toContain('CLARA ALDRIDGE');
    expect(emphResult.maskedText).toContain('Saltmere Harbour');

    const analysis = analyzeStory({ text });
    const names = analysis.characters.map((c) => c.mainName);
    expect(names.some((n) => n.includes('Maren Halstead'))).toBe(true);
    expect(names.some((n) => n === 'Sundays' || n === 'Mondays')).toBe(false);
    expect(names.some((n) => n.includes('Clara Aldridge'))).toBe(false);
  });

  it('excludes repeated copyright, illustration, and publisher credit lines while keeping body characters and no-spoiler immutability', () => {
    const ch1 = [
      'CHAPTER I.',
      '',
      '[Illustration: Maren Halstead beside the stone pier.]',
      '[Copyright 1894 by Herbert Bellamy.]',
      '',
      'Maren Halstead opened the harbour gate before dawn. "Stay close," said Corbin Vane.',
      'Maren Halstead nodded to Corbin Vane and checked the lantern.',
      '',
      '[Copyright 1894 by Herbert Bellamy.]',
      'Illustrated by Theodore Vance.',
      'Published by Alder & Pine, London.',
      '',
      'Corbin Vane watched the tide rise while Maren Halstead bolted the shed.',
    ].join('\n');

    const ch2 = [
      'CHAPTER II.',
      '',
      '[Illustration: Tamsin Rowan and Maren Halstead in the fog.]',
      '[Copyright 1894 by Herbert Bellamy.]',
      'Copyright, 1894, by Herbert Bellamy.',
      '(Copyright 1894 by Herbert Bellamy.)',
      '',
      'Tamsin Rowan stepped ashore with a sealed dispatch for Maren Halstead.',
      '"We must leave at noon," said Tamsin Rowan. "The packet boat is waiting."',
      '[Copyright 1894 by Herbert Bellamy.]',
    ].join('\n');

    const fullText = `${ch1}\n\n${ch2}`;

    // Verify masking preserves exact offsets and masks credits without touching body prose
    const maskedCh1 = maskNonStoryMatter(ch1);
    const maskedFull = maskNonStoryMatter(fullText);
    expect(maskedFull.maskedText.length).toBe(fullText.length);
    expect(maskedFull.excludedSpans.some((s) => s.category === 'caption-credit')).toBe(true);
    expect(maskedFull.maskedText.slice(0, ch1.length)).toBe(maskedCh1.maskedText);

    const earlyAnalysis = analyzeStory({ text: ch1 });
    const earlyNames = earlyAnalysis.characters.map((c) => c.mainName.toLowerCase());
    expect(earlyNames.some((n) => n.includes('maren halstead'))).toBe(true);
    expect(earlyNames.some((n) => n.includes('corbin vane'))).toBe(true);
    expect(earlyNames.some((n) => n.includes('copyright'))).toBe(false);
    expect(earlyNames.some((n) => n.includes('herbert bellamy'))).toBe(false);
    expect(earlyNames.some((n) => n.includes('theodore vance'))).toBe(false);
    expect(earlyNames.some((n) => n.includes('alder'))).toBe(false);
    expect(earlyNames.some((n) => n.includes('tamsin rowan'))).toBe(false);

    // Real character Maren Halstead appears 3 times in ch1 body (the [Illustration: ...] mention is excluded)
    const marenEarly = earlyAnalysis.characters.find((c) => c.mainName.toLowerCase().includes('maren halstead'));
    expect(marenEarly?.mentionCount).toBe(3);
    expect(marenEarly?.firstAppearanceOffset).toBe(ch1.indexOf('Maren Halstead opened'));

    // Later analysis discovers Tamsin Rowan from ch2 body without mutating earlier character IDs/firstAppearances
    const fullAnalysis = analyzeStory({ text: fullText });
    const fullNames = fullAnalysis.characters.map((c) => c.mainName.toLowerCase());
    expect(fullNames.some((n) => n.includes('tamsin rowan'))).toBe(true);
    expect(fullNames.some((n) => n.includes('copyright'))).toBe(false);
    expect(fullNames.some((n) => n.includes('herbert bellamy'))).toBe(false);
    expect(fullNames.some((n) => n.includes('theodore vance'))).toBe(false);

    const marenFull = fullAnalysis.characters.find((c) => c.id === marenEarly!.id);
    expect(marenFull).toBeDefined();
    expect(marenFull!.firstAppearanceOffset).toBe(marenEarly!.firstAppearanceOffset);
    expect(marenFull!.mentionCount).toBe(4);
  });
});
