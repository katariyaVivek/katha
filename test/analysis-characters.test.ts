import { describe, expect, it } from 'vitest';
import { analyzeStory, discoverCharacters } from '../src/analysis/index.ts';
import type { DiscoveredCharacter } from '../src/analysis/index.ts';

function allNamesOf(character: DiscoveredCharacter): Set<string> {
  return new Set(
    [character.mainName, ...character.aliases].map((name) => name.trim().toLowerCase()),
  );
}

describe('src/analysis/characters.ts character discovery', () => {
  it('returns empty list for empty or whitespace-only text', () => {
    expect(discoverCharacters('')).toEqual([]);
    expect(discoverCharacters('   \n\t  ')).toEqual([]);
  });

  it('merges titles, first names, surnames, and diminutives into one character', () => {
    const text = [
      'Miss Abigail Sterling arrived at the harbor before noon.',
      'Abigail looked across the water while Abby adjusted her coat.',
      'Later, Miss Sterling spoke with the harbor master.',
      'Everyone trusted Abby Sterling to keep her promise.',
    ].join(' ');

    const characters = discoverCharacters(text);
    expect(characters).toHaveLength(1);

    const abigail = characters[0]!;
    expect(abigail.id).toBe('char-1');
    expect(abigail.mainName).toBe('Miss Abigail Sterling');
    expect(abigail.firstAppearanceOffset).toBe(0);
    expect(abigail.lastAppearanceOffset).toBe(text.indexOf('Abby Sterling'));
    expect(abigail.mentionCount).toBe(5);

    const names = allNamesOf(abigail);
    expect(names.has('miss abigail sterling')).toBe(true);
    expect(names.has('abigail')).toBe(true);
    expect(names.has('abby')).toBe(true);
    expect(names.has('miss sterling')).toBe(true);
    expect(names.has('abby sterling')).toBe(true);
  });

  it('keeps distinct family members with the same surname separate', () => {
    const text = [
      'Mr. Vance opened the parlor door and greeted Mrs. Vance.',
      'At the table sat Miss Clara Vance and Miss Evelyn Vance.',
      'Mr. Vance asked Clara about the letter, while Mrs. Vance poured tea.',
      'Evelyn smiled at Clara and replied softly.',
    ].join(' ');

    const characters = discoverCharacters(text);
    expect(characters).toHaveLength(4);

    const mrVance = characters.find((c) => allNamesOf(c).has('mr. vance'));
    const mrsVance = characters.find((c) => allNamesOf(c).has('mrs. vance'));
    const clara = characters.find((c) => allNamesOf(c).has('miss clara vance'));
    const evelyn = characters.find((c) => allNamesOf(c).has('miss evelyn vance'));

    expect(mrVance).toBeDefined();
    expect(mrsVance).toBeDefined();
    expect(clara).toBeDefined();
    expect(evelyn).toBeDefined();

    expect(new Set([mrVance!.id, mrsVance!.id, clara!.id, evelyn!.id]).size).toBe(4);
    expect(mrVance!.mentionCount).toBe(2);
    expect(mrsVance!.mentionCount).toBe(2);
    expect(clara!.mentionCount).toBe(3);
    expect(evelyn!.mentionCount).toBe(2);
  });

  it('merges abbreviated and full honorifics, role phrases, possessives, and hyphenated/apostrophe names', () => {
    const text = [
      'Captain Orlov stood on the bridge beside Dr. Julian Novak.',
      '"Steady," said the Captain, glancing at Doctor Novak.',
      'Meanwhile, Sarah O\'Malley handed Anne-Marie Laurent a folded map.',
      'Sally checked Sarah O\'Malley\'s compass while Anne-Marie Laurent read the chart.',
      'Finally, M. Moreau greeted Julian Novak, and Monsieur Moreau offered a nod.',
    ].join(' ');

    const characters = discoverCharacters(text);

    const orlov = characters.find((c) => allNamesOf(c).has('captain orlov'));
    expect(orlov).toBeDefined();
    expect(allNamesOf(orlov!).has('the captain')).toBe(true);
    expect(orlov!.mentionCount).toBe(2);

    const novak = characters.find((c) => allNamesOf(c).has('dr. julian novak'));
    expect(novak).toBeDefined();
    expect(allNamesOf(novak!).has('doctor novak')).toBe(true);
    expect(allNamesOf(novak!).has('julian novak')).toBe(true);
    expect(novak!.mentionCount).toBe(3);

    const sarah = characters.find((c) => allNamesOf(c).has("sarah o'malley"));
    expect(sarah).toBeDefined();
    expect(allNamesOf(sarah!).has('sally')).toBe(true);
    expect(sarah!.mentionCount).toBe(3);

    const anneMarie = characters.find((c) => allNamesOf(c).has('anne-marie laurent'));
    expect(anneMarie).toBeDefined();
    expect(anneMarie!.mentionCount).toBe(2);

    const moreau = characters.find((c) => allNamesOf(c).has('m. moreau'));
    expect(moreau).toBeDefined();
    expect(allNamesOf(moreau!).has('monsieur moreau')).toBe(true);
    expect(moreau!.mentionCount).toBe(2);
  });

  it('filters out places, institutions, calendar words, chapter headings, and sentence-start adverbs', () => {
    const text = [
      'CHAPTER I',
      'Suddenly the train left Oxford University and crossed Grand Bridge.',
      'However, on Monday morning, the weather in Central Park was cold.',
      'Suddenly a bell rang near Baker Street and Grand Hotel.',
      'Perhaps on Monday evening, Grand Hotel and Central Park would be quiet.',
      'THE END',
    ].join('\n\n');

    expect(discoverCharacters(text)).toEqual([]);
  });

  it('is strictly deterministic across repeated invocations of analyzeStory', () => {
    const text = [
      'Thomas Mercer met Dr. Elena Reyes at the station.',
      'Tom handed Elena the parcel, and Dr. Reyes thanked Mr. Mercer.',
    ].join(' ');

    const first = analyzeStory({ text });
    const second = analyzeStory({ text });
    expect(second).toEqual(first);
    expect(first.characters).toHaveLength(2);
  });

  it('keeps distinct titles, incompatible genders, Miss vs Mrs. surname-only, and St. names separate', () => {
    const text = [
      'Mr. Novak spoke with Captain Novak at the harbor.',
      'Later, Miss Abigail Sterling greeted Mrs. Sterling in the parlor.',
      'Across the hall, Julian Mercer spoke with Mrs. Mercer.',
      'Mr. Novak and Captain Novak nodded while Miss Abigail Sterling poured tea for Mrs. Sterling, and Julian Mercer smiled at Mrs. Mercer.',
    ].join(' ');

    const characters = discoverCharacters(text);
    const mrNovak = characters.find((c) => allNamesOf(c).has('mr. novak'));
    const captNovak = characters.find((c) => allNamesOf(c).has('captain novak'));
    const mrsSterling = characters.find((c) => allNamesOf(c).has('mrs. sterling'));
    const abigailSterling = characters.find((c) => allNamesOf(c).has('miss abigail sterling'));
    const julianMercer = characters.find((c) => allNamesOf(c).has('julian mercer'));
    const mrsMercer = characters.find((c) => allNamesOf(c).has('mrs. mercer'));

    expect(mrNovak).toBeDefined();
    expect(captNovak).toBeDefined();
    expect(mrNovak!.id).not.toBe(captNovak!.id);

    expect(mrsSterling).toBeDefined();
    expect(abigailSterling).toBeDefined();
    expect(mrsSterling!.id).not.toBe(abigailSterling!.id);

    expect(julianMercer).toBeDefined();
    expect(mrsMercer).toBeDefined();
    expect(julianMercer!.id).not.toBe(mrsMercer!.id);
  });
});

describe('no-spoiler property for character discovery', () => {
  const storySegments = [
    'Chapter One.\n\n',
    'Miss Abigail Sterling walked into the library and set down her lantern. ',
    'Abigail scanned the shelves carefully while Abby hummed a quiet tune. ',
    'Near the hearth sat Dr. Julian Novak, reading an old ledger. ',
    'Julian looked up as Dr. Novak closed the heavy cover. ',
    '\n\nChapter Two.\n\n',
    'The next morning, Captain Orlov arrived with urgent dispatches. ',
    'Captain Orlov spoke to the harbor guard before the Captain stepped ashore. ',
    'Nobody mentioned the secret vault yet. ',
    '\n\nChapter Three.\n\n',
    'At dusk, Miss Sterling met Julian Novak on the stone terrace. ',
    'Abby Sterling whispered to Jules about the missing key. ',
    'A newcomer, Inspector Hale, watched quietly from the archway. ',
    'Inspector Hale wrote a single line in his notebook and departed.',
  ];

  const fullText = storySegments.join('');

  it('guarantees characters found in any prefix are unchanged when later text is appended, except for later mentions', () => {
    const fullResult = analyzeStory({ text: fullText });

    let prefixLength = 0;
    for (let segIdx = 0; segIdx < storySegments.length; segIdx += 1) {
      prefixLength += storySegments[segIdx]!.length;
      const prefix = fullText.slice(0, prefixLength);
      const suffix = fullText.slice(prefixLength);
      const prefixResult = analyzeStory({ text: prefix });

      const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

      for (const prefixChar of prefixResult.characters) {
        // No offset in the prefix result may point into the unread suffix
        expect(prefixChar.firstAppearanceOffset).toBeLessThan(prefix.length);
        expect(prefixChar.lastAppearanceOffset).toBeLessThan(prefix.length);

        // Every character already discovered in the prefix must remain present in the full analysis
        const fullChar = fullById.get(prefixChar.id);
        expect(fullChar, `missing character ${prefixChar.id} (${prefixChar.mainName}) after appending suffix`).toBeDefined();

        // Identity and first appearance are immutable once discovered
        expect(fullChar!.id).toBe(prefixChar.id);
        expect(fullChar!.firstAppearanceOffset).toBe(prefixChar.firstAppearanceOffset);

        // Mentions and last appearance only move forward
        expect(fullChar!.lastAppearanceOffset).toBeGreaterThanOrEqual(prefixChar.lastAppearanceOffset);
        expect(fullChar!.mentionCount).toBeGreaterThanOrEqual(prefixChar.mentionCount);

        // Every name/alias known in the prefix remains preserved
        const fullNames = allNamesOf(fullChar!);
        for (const name of allNamesOf(prefixChar)) {
          expect(fullNames.has(name)).toBe(true);
        }

        // If no later mention occurred in the suffix, the character record is completely unchanged
        if (fullChar!.mentionCount === prefixChar.mentionCount) {
          expect(fullChar).toEqual(prefixChar);
        }
      }

      // Verify no character introduced solely in the suffix leaks into the prefix
      const prefixNames = new Set(
        prefixResult.characters.flatMap((c) => Array.from(allNamesOf(c))),
      );
      if (!prefix.toLowerCase().includes('hale') && suffix.toLowerCase().includes('hale')) {
        expect(prefixNames.has('inspector hale')).toBe(false);
      }
      if (!prefix.toLowerCase().includes('orlov') && suffix.toLowerCase().includes('orlov')) {
        expect(prefixNames.has('captain orlov')).toBe(false);
      }
    }
  });

  it('keeps all prefix characters deeply identical when appended text introduces only unrelated characters', () => {
    const prefix = [
      'Clara Vance greeted Julian Novak at the observatory.',
      'Miss Vance handed Jules the brass lens, and Julian Novak smiled.',
    ].join(' ');

    const unrelatedAppendix = [
      '\n\nChapter Two.\n\n',
      'Far across the sea, Captain Orlov briefed Inspector Hale on the storm.',
      'Captain Orlov and Inspector Hale studied the barometer until midnight.',
    ].join(' ');

    const prefixCharacters = analyzeStory({ text: prefix }).characters;
    const extendedCharacters = analyzeStory({ text: prefix + unrelatedAppendix }).characters;

    expect(prefixCharacters).toHaveLength(2);
    expect(extendedCharacters).toHaveLength(4);

    for (const prefixChar of prefixCharacters) {
      const match = extendedCharacters.find((c) => c.id === prefixChar.id);
      expect(match).toEqual(prefixChar);
    }
  });
});
