import { describe, expect, it } from 'vitest';
import { analyzeStory, discoverCharacters } from '../src/analysis/index.ts';
import { PERSON_SIGNAL_VERBS } from '../src/analysis/resources.ts';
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

  it('prevents Mrs. vs Dr. surname conflation, Sir vs Mr. given-name conflation, and married husband-name leaks', () => {
    const text = [
      'Dr. Vance examined the charts while Mrs. Vance arranged the letters.',
      'Dr. Vance spoke softly, and Mrs. Vance replied from the doorway.',
      'Across town, Sir Alden greeted Mr. Alden Mercer at the pier.',
      'Sir Alden nodded while Mr. Alden Mercer opened his ledger.',
      'Meanwhile, Mrs. Julian Novak met Julian at the gate.',
      'Mrs. Novak thanked Julian before returning inside.',
    ].join(' ');

    const characters = discoverCharacters(text);

    const drVance = characters.find((c) => allNamesOf(c).has('dr. vance'));
    const mrsVance = characters.find((c) => allNamesOf(c).has('mrs. vance'));
    expect(drVance).toBeDefined();
    expect(mrsVance).toBeDefined();
    expect(drVance!.id).not.toBe(mrsVance!.id);

    const sirAlden = characters.find((c) => allNamesOf(c).has('sir alden'));
    const mrAldenMercer = characters.find((c) => allNamesOf(c).has('mr. alden mercer'));
    expect(sirAlden).toBeDefined();
    expect(mrAldenMercer).toBeDefined();
    expect(sirAlden!.id).not.toBe(mrAldenMercer!.id);

    const mrsJulianNovak = characters.find((c) => allNamesOf(c).has('mrs. julian novak'));
    const julian = characters.find((c) => allNamesOf(c).has('julian'));
    expect(mrsJulianNovak).toBeDefined();
    expect(julian).toBeDefined();
    expect(mrsJulianNovak!.id).not.toBe(julian!.id);
    expect(allNamesOf(mrsJulianNovak!).has('mrs. novak')).toBe(true);
    expect(allNamesOf(mrsJulianNovak!).has('julian')).toBe(false);
  });

  it('enforces mutual compatibility when absorbing unpromoted partial matches', () => {
    const text = [
      'Mr. Vance waited outside while Clara checked the hall.',
      'Miss Clara Vance stepped onto the porch and called to Mr. Vance.',
    ].join(' ');

    const characters = discoverCharacters(text);
    const mrVance = characters.find((c) => allNamesOf(c).has('mr. vance'));
    const claraVance = characters.find((c) => allNamesOf(c).has('miss clara vance'));

    expect(mrVance).toBeDefined();
    expect(claraVance).toBeDefined();
    expect(mrVance!.id).not.toBe(claraVance!.id);
    expect(allNamesOf(claraVance!).has('mr. vance')).toBe(false);
  });

  it('filters spatial-preposition place names, contractions, and non-role honorific phrases', () => {
    const text = [
      'Clara Vance stayed in Alderton all winter and sent letters from Alderton.',
      'The road through Alderton wound past the hills near Alderton.',
      'What\'ll Clara Vance say about the Mr. and the Miss?',
      'Clara Vance laughed and visited Oakridge Grange.',
      'Later, Oakridge Grange closed for the evening.',
    ].join(' ');

    const characters = discoverCharacters(text);
    expect(characters).toHaveLength(1);
    const clara = characters[0]!;
    expect(clara.mainName).toBe('Clara Vance');
    expect(allNamesOf(clara).has('alderton')).toBe(false);
    expect(allNamesOf(clara).has('oakridge grange')).toBe(false);
    expect(allNamesOf(clara).has('the mr')).toBe(false);
    expect(allNamesOf(clara).has('the miss')).toBe(false);
  });

  it('promotes a 1-mention full-name speaker causally without admitting stray 1-mention noise', () => {
    const text = [
      '"Hold the lantern steady," said Mateo Navarro.',
      'Nearby, someone mentioned Alderton once in passing.',
    ].join(' ');

    const characters = discoverCharacters(text);
    expect(characters).toHaveLength(1);
    expect(characters[0]!.mainName).toBe('Mateo Navarro');
    expect(characters[0]!.mentionCount).toBe(1);
  });

  it('extracts stopword-honorific role phrases like the General while filtering conjunctions, street suffixes, and spatial-heavy bare places', () => {
    const text = [
      'The General spoke calmly at the council table.',
      '"Stand fast," said the General, turning to Clara Vance.',
      'Lest Clara Vance forget, she walked down Oakridge Drive twice.',
      'Oakridge Drive was quiet, and travelers in Bridgemoor rested near Bridgemoor.',
      'They praised Bridgemoor, left Bridgemoor, and remembered Bridgemoor.',
    ].join(' ');

    const characters = discoverCharacters(text);
    const general = characters.find((c) => allNamesOf(c).has('the general'));
    expect(general).toBeDefined();
    expect(general!.mentionCount).toBe(2);

    const clara = characters.find((c) => allNamesOf(c).has('clara vance'));
    expect(clara).toBeDefined();
    expect(allNamesOf(clara!).has('lest clara vance')).toBe(false);

    expect(characters.some((c) => allNamesOf(c).has('oakridge drive'))).toBe(false);
    // Bridgemoor has 2 spatial mentions ("in Bridgemoor", "near Bridgemoor") and only 3 non-spatial mentions (2 * 2 >= 3)
    expect(characters.some((c) => allNamesOf(c).has('bridgemoor'))).toBe(false);
  });

  it('never promotes book-metadata stop words like Copyright, Illustration, Frontispiece, Chapter, and Contents', () => {
    const text = [
      'Clara Vance reviewed the Frontispiece and Contents before reading Chapter One.',
      'Under each Illustration stood Copyright, and again Copyright appeared below the Frontispiece.',
      'Near the Contents page, Illustration and Plate repeated beside Figure and Edition.',
      'Clara Vance closed the volume after checking Chapter Two, Publisher, and Copyright.',
    ].join(' ');

    const characters = discoverCharacters(text);
    expect(characters).toHaveLength(1);
    expect(characters[0]!.mainName).toBe('Clara Vance');
    for (const forbidden of [
      'copyright',
      'illustration',
      'frontispiece',
      'chapter',
      'contents',
      'figure',
      'plate',
      'publisher',
      'edition',
    ]) {
      expect(characters.some((c) => allNamesOf(c).has(forbidden))).toBe(false);
    }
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

  it('preserves causal prefix immutability with 1-mention speaking promotion and spatial-preposition gating', () => {
    const seg1 = 'Clara Vance arrived in Alderton and sent word from Alderton. ';
    const seg2 = '"Keep watch," said Mateo Navarro. ';
    const seg3 = 'Later, Clara Vance returned from Alderton and thanked Mateo Navarro.';

    const p1 = analyzeStory({ text: seg1 }).characters;
    const p2 = analyzeStory({ text: seg1 + seg2 }).characters;
    const p3 = analyzeStory({ text: seg1 + seg2 + seg3 }).characters;

    expect(p1).toEqual([]);
    expect(p2).toHaveLength(1);
    expect(p2[0]!.mainName).toBe('Mateo Navarro');
    expect(p2[0]!.id).toBe('char-1');

    const mateoInFull = p3.find((c) => c.id === 'char-1');
    expect(mateoInFull).toBeDefined();
    expect(mateoInFull!.firstAppearanceOffset).toBe(p2[0]!.firstAppearanceOffset);
    expect(mateoInFull!.mentionCount).toBe(2);

    const claraInFull = p3.find((c) => allNamesOf(c).has('clara vance'));
    expect(claraInFull).toBeDefined();
    expect(p3.some((c) => allNamesOf(c).has('alderton'))).toBe(false);
  });

  it('maintains character identity and offset immutability across arbitrary character-offset cutoffs with late promotions', () => {
    const story = [
      'Chapter One.\n\n',
      'Clara Vance waited at the pier while Julian Novak studied the chart.\n',
      'Clara Vance lit the brass lantern before dusk.\n',
      '"Steady now," said Mateo Navarro.\n\n',
      'Chapter Two.\n\n',
      'At dawn, Julian Novak returned with Inspector Hale.\n',
      'Inspector Hale handed Clara Vance a sealed envelope.\n',
    ].join('');

    const fullResult = analyzeStory({ text: story });
    const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

    // Check every whitespace/punctuation boundary cutoff (non-mid-word arbitrary character offsets)
    for (let cut = 1; cut <= story.length; cut += 1) {
      const prev = story[cut - 1]!;
      if (cut < story.length && !/[\s.,!?;:"\u201D\n]/.test(prev)) {
        continue;
      }
      const prefix = story.slice(0, cut);
      const prefixResult = analyzeStory({ text: prefix });

      for (const prefixChar of prefixResult.characters) {
        expect(prefixChar.firstAppearanceOffset).toBeGreaterThanOrEqual(0);
        expect(prefixChar.firstAppearanceOffset).toBeLessThan(prefix.length);
        expect(prefixChar.lastAppearanceOffset).toBeLessThan(prefix.length);

        const fullChar = fullById.get(prefixChar.id);
        expect(fullChar, `missing character ${prefixChar.id} at cutoff ${cut}`).toBeDefined();
        expect(fullChar!.firstAppearanceOffset).toBe(prefixChar.firstAppearanceOffset);
        expect(fullChar!.lastAppearanceOffset).toBeGreaterThanOrEqual(prefixChar.lastAppearanceOffset);
        expect(fullChar!.mentionCount).toBeGreaterThanOrEqual(prefixChar.mentionCount);
        const nextChar = story[cut];
        const splitsCapitalizedName = prev === ' ' && nextChar !== undefined && /[A-Z]/.test(nextChar);
        if (!splitsCapitalizedName) {
          for (const name of allNamesOf(prefixChar)) {
            expect(allNamesOf(fullChar!).has(name)).toBe(true);
          }
        }
      }
    }
  });

  it('excludes generic auxiliary and copular verbs from PERSON_SIGNAL_VERBS and does not promote nouns on them', () => {
    for (const aux of ['had', 'was', 'were', 'could', 'would', 'should', 'did']) {
      expect(PERSON_SIGNAL_VERBS.has(aux)).toBe(false);
    }

    const text = [
      'Northmere was quiet under the autumn mist.',
      'Northmere had stone arches that could weather any gale.',
      'People believed Northmere would stand forever, and Northmere did remain unbroken.',
    ].join(' ');

    const characters = discoverCharacters(text);
    expect(characters.some((c) => allNamesOf(c).has('northmere'))).toBe(false);
  });

  it('gates untitled single-word unknown names on speech, strong person-action, or vocative evidence', () => {
    const bareOnly = [
      'The travelers discussed Duskhollow before sunset.',
      'Every map marked Duskhollow near the western ridge.',
    ].join(' ');
    expect(discoverCharacters(bareOnly)).toEqual([]);

    const withSpeechVerb = [
      'The travelers met Kestrel at the gate.',
      '"Hold fast," Kestrel replied calmly.',
    ].join(' ');
    const speechChars = discoverCharacters(withSpeechVerb);
    expect(speechChars.some((c) => allNamesOf(c).has('kestrel'))).toBe(true);

    const withActionVerb = [
      'Everyone trusted Valen with the keys.',
      'Valen nodded and stepped onto the deck.',
    ].join(' ');
    const actionChars = discoverCharacters(withActionVerb);
    expect(actionChars.some((c) => allNamesOf(c).has('valen'))).toBe(true);

    const withVocative = [
      'Everyone waited for Orin near the pier.',
      '"Orin, bring the compass!" shouted the pilot.',
    ].join(' ');
    const vocativeChars = discoverCharacters(withVocative);
    expect(vocativeChars.some((c) => allNamesOf(c).has('orin'))).toBe(true);
  });

  it('filters vocative lead-ins and hyphenated stopword compounds from forming spurious multi-word names', () => {
    const text = [
      'Clara Vance waited by the window while Julian Novak packed the charts.',
      '"Dearest Clara, please bring the compass!" said Julian Novak.',
      '"Darling Julian, do not forget the lantern!" replied Clara Vance.',
      '"Darling, wait a moment!" called Julian Novak.',
      'Cold-hearted Clara refused to yield, and To-day Novak checked the barometer.',
      'Anne-Marie Laurent greeted Clara Vance at the pier, and Anne-Marie Laurent smiled.',
    ].join(' ');

    const characters = discoverCharacters(text);
    const allMainAndAliases = characters.flatMap((c) => [c.mainName, ...c.aliases]);

    expect(allMainAndAliases.some((n) => /^dearest\b/i.test(n))).toBe(false);
    expect(allMainAndAliases.some((n) => /^darling\b/i.test(n))).toBe(false);
    expect(allMainAndAliases.some((n) => /^cold-hearted\b/i.test(n))).toBe(false);
    expect(allMainAndAliases.some((n) => /^to-day\b/i.test(n))).toBe(false);
    expect(characters.some((c) => allNamesOf(c).has('anne-marie laurent'))).toBe(true);
  });

  it('upgrades bare surname speaker names only once a full name is corroborated without letting rare surfaces override primary speaker names', () => {
    const uncorroborated = [
      'Clara waited at the pier while Clara checked the tide.',
      'Clara smiled and Clara waved to the boat.',
      'Clara looked across the bay.',
      '"Wait," said Miss Clara.',
    ].join(' ');
    const uncorroboratedAnalysis = analyzeStory({ text: uncorroborated });
    expect(uncorroboratedAnalysis.characters).toHaveLength(1);
    expect(uncorroboratedAnalysis.quotations).toHaveLength(1);
    expect(uncorroboratedAnalysis.quotations[0]!.speaker).toBe('Clara');

    const corroborated = [
      'Novak studied the barometer. Novak adjusted the lens. Novak checked the compass.',
      'Novak frowned at the clouds. Novak stepped outside. Novak watched the pier.',
      'Julian Novak spoke first. Julian Novak lit the lamp. Julian Novak raised the flag.',
      'Julian Novak signed the log. Julian Novak closed the ledger.',
      '"The storm is passing," said Novak.',
    ].join(' ');
    const analysis = analyzeStory({ text: corroborated });
    const julian = analysis.characters.find((c) => allNamesOf(c).has('julian novak'));
    expect(julian).toBeDefined();
    expect(julian!.mainName).toBe('Julian Novak');
    const lastQuote = analysis.quotations[analysis.quotations.length - 1];
    expect(lastQuote?.speaker).toBe('Julian Novak');
  });

  it('preserves causal prefix invariance when later text corroborates a fuller speaker name', () => {
    const prefix = [
      'Novak studied the barometer and Novak nodded.',
      '"The tide is rising," said Novak.',
      'Novak checked the compass again.',
    ].join(' ');
    const suffix = [
      ' Julian Novak lit the lamp. Julian Novak raised the flag.',
      ' Julian Novak signed the log. Julian Novak closed the ledger.',
      ' Julian Novak stepped outside.',
      ' "All clear now," said Novak.',
    ].join('');

    const prefixAnalysis = analyzeStory({ text: prefix });
    const fullAnalysis = analyzeStory({ text: prefix + suffix });

    expect(prefixAnalysis.characters).toHaveLength(1);
    const prefixChar = prefixAnalysis.characters[0]!;
    const fullChar = fullAnalysis.characters.find((c) => c.id === prefixChar.id);
    expect(fullChar).toBeDefined();
    expect(fullChar!.firstAppearanceOffset).toBe(prefixChar.firstAppearanceOffset);
    expect(fullChar!.mainName).toBe('Julian Novak');

    // The earlier quote in the prefix must retain its exact causal speaker from prefix-only analysis
    expect(prefixAnalysis.quotations).toHaveLength(1);
    expect(fullAnalysis.quotations).toHaveLength(2);
    expect(fullAnalysis.quotations[0]!.speaker).toBe(prefixAnalysis.quotations[0]!.speaker);
    expect(fullAnalysis.quotations[1]!.speaker).toBe('Julian Novak');
  });

  it('retains a corroborated full name for bare-given clusters even when bare mentions exceed 8x', () => {
    const bareMentions = Array.from(
      { length: 40 },
      (_, idx) => `Clara checked instrument ${idx + 1} on the deck.`,
    ).join(' ');
    const text = [
      'Clara Vance arrived at the observatory. Clara Vance opened the charts.',
      'Clara Vance adjusted the lens. Clara Vance recorded the bearing.',
      bareMentions,
      '"The compass is steady," said Clara.',
    ].join(' ');

    const analysis = analyzeStory({ text });
    expect(analysis.quotations).toHaveLength(1);
    expect(analysis.quotations[0]!.speaker).toBe('Clara Vance');
  });

  it('upgrades Title + Surname speaker names when a matching full name was established first, without hijacking prior titled-surname clusters', () => {
    const establishedFirst = [
      'Julian Novak unlocked the boathouse. Julian Novak inspected the hull.',
      'Mr. Novak checked the oars. Mr. Novak coiled the rope. Mr. Novak tested the rudder.',
      'Mr. Novak checked the tide. Mr. Novak lit the lantern. Mr. Novak watched the pier.',
      '"We depart at dawn," said Mr. Novak.',
    ].join(' ');

    const upgradedAnalysis = analyzeStory({ text: establishedFirst });
    expect(upgradedAnalysis.quotations).toHaveLength(1);
    expect(upgradedAnalysis.quotations[0]!.speaker).toBe('Julian Novak');

    const titledFirst = [
      'Mr. Mercer arrived at the hall. Mr. Mercer read the telegram. Mr. Mercer checked his watch.',
      'Mr. Mercer paced the gallery. Mr. Mercer opened the ledger.',
      'Arthur Mercer stood by the hearth. Arthur Mercer signed the note.',
      '"Stay here until noon," said Mr. Mercer.',
    ].join(' ');

    const preservedAnalysis = analyzeStory({ text: titledFirst });
    expect(preservedAnalysis.quotations).toHaveLength(1);
    expect(preservedAnalysis.quotations[0]!.speaker).toBe('Mr. Mercer');
  });

  it('upgrades bare-surname clusters at two corroborated full-name mentions when introduced first and ignores single uncorroborated mentions', () => {
    const corroborated = [
      'Julian Novak unlocked the gate. Julian Novak stepped onto the quay.',
      'Novak checked the barometer. Novak adjusted the lens. Novak read the dial.',
      'Novak noted the wind. Novak marked the chart. Novak closed the log.',
      '"Check the lantern," said Novak.',
    ].join(' ');

    const corroboratedAnalysis = analyzeStory({ text: corroborated });
    expect(corroboratedAnalysis.quotations).toHaveLength(1);
    expect(corroboratedAnalysis.quotations[0]!.speaker).toBe('Julian Novak');

    const singleMention = [
      'Julian Novak unlocked the gate.',
      'Novak checked the barometer. Novak adjusted the lens. Novak read the dial.',
      'Novak noted the wind. Novak marked the chart. Novak closed the log.',
      '"Check the lantern," said Novak.',
    ].join(' ');

    const singleAnalysis = analyzeStory({ text: singleMention });
    expect(singleAnalysis.quotations).toHaveLength(1);
    expect(singleAnalysis.quotations[0]!.speaker).toBe('Novak');
  });

  it('maintains strict causal prefix invariance across bare-given and titled-surname full-name upgrades', () => {
    const segments = [
      'Clara arrived at the lighthouse and Clara lit the stove. ',
      '"The fog is lifting," said Clara. ',
      'Clara Vance checked the chart. Clara Vance wound the clock. Clara Vance noted the tide. ',
      '"The beacon is ready," said Clara. ',
      'Clara watched the harbor. Clara trimmed the wick. Clara closed the shutter. ',
      '"All lamps are burning," said Clara.',
    ];
    const fullText = segments.join('');
    const fullAnalysis = analyzeStory({ text: fullText });

    let prefixLen = 0;
    for (const seg of segments) {
      prefixLen += seg.length;
      const prefixAnalysis = analyzeStory({ text: fullText.slice(0, prefixLen) });
      for (let i = 0; i < prefixAnalysis.quotations.length; i += 1) {
        expect(fullAnalysis.quotations[i]).toEqual(prefixAnalysis.quotations[i]);
      }
    }

    expect(fullAnalysis.quotations.map((q) => q.speaker)).toEqual([
      'Clara',
      'Clara Vance',
      'Clara Vance',
    ]);
  });

  it('upgrades bare single-word surfaces to corroborated three-word untitled full names', () => {
    const bareGivenThreeWord = [
      'Clara Marie Vance arrived at the harbor. Clara Marie Vance inspected the hull.',
      'Clara Marie Vance signed the manifest.',
      'Clara checked the rigging. Clara adjusted the sail. Clara read the log.',
      'Clara watched the pier. Clara tied the mooring.',
      '"We sail at noon," said Clara.',
    ].join(' ');
    const givenAnalysis = analyzeStory({ text: bareGivenThreeWord });
    expect(givenAnalysis.quotations).toHaveLength(1);
    expect(givenAnalysis.quotations[0]!.speaker).toBe('Clara Marie Vance');

    const bareSurnameThreeWord = [
      'Julian Hector Novak unlocked the gate. Julian Hector Novak lit the lamp.',
      'Novak checked the barometer. Novak adjusted the lens. Novak read the dial.',
      'Novak noted the wind. Novak marked the chart. Novak closed the log.',
      '"The pressure is falling," said Novak.',
    ].join(' ');
    const surnameAnalysis = analyzeStory({ text: bareSurnameThreeWord });
    expect(surnameAnalysis.quotations).toHaveLength(1);
    expect(surnameAnalysis.quotations[0]!.speaker).toBe('Julian Hector Novak');
  });

  it('upgrades titled surnames to late corroborated full names while preserving causal prefix invariance', () => {
    const segments = [
      'Mr. Mercer arrived at the hall. Mr. Mercer read the telegram. Mr. Mercer checked his watch. ',
      '"Wait in the parlor," said Mr. Mercer. ',
      'Mr. Mercer paced the gallery. Mr. Mercer opened the ledger. ',
      'Arthur Mercer stood by the hearth. Arthur Mercer signed the note. Arthur Mercer sealed the envelope. ',
      '"Deliver this at once," said Mr. Mercer.',
    ];
    const fullText = segments.join('');
    const fullAnalysis = analyzeStory({ text: fullText });

    let prefixLen = 0;
    for (const seg of segments) {
      prefixLen += seg.length;
      const prefixAnalysis = analyzeStory({ text: fullText.slice(0, prefixLen) });
      for (let i = 0; i < prefixAnalysis.quotations.length; i += 1) {
        expect(fullAnalysis.quotations[i]).toEqual(prefixAnalysis.quotations[i]);
      }
    }

    expect(fullAnalysis.quotations.map((q) => q.speaker)).toEqual([
      'Mr. Mercer',
      'Arthur Mercer',
    ]);
  });

  it('upgrades bare surnames to corroborated titled surnames when established first without upgrading bare given names', () => {
    const bareSurnameTitled = [
      'Dr. Novak examined the chart. Dr. Novak checked the pulse. Dr. Novak adjusted the lamp.',
      'Novak opened the cabinet. Novak poured the tonic. Novak closed the shutter.',
      'Novak wrote a prescription. Novak stepped outside.',
      '"Rest until morning," said Novak.',
    ].join(' ');
    const titledAnalysis = analyzeStory({ text: bareSurnameTitled });
    expect(titledAnalysis.quotations).toHaveLength(1);
    expect(titledAnalysis.quotations[0]!.speaker).toBe('Dr. Novak');

    const bareGivenTitled = [
      'Miss Clara arrived at the pier. Miss Clara opened the parasol. Miss Clara smiled.',
      'Clara checked the tide. Clara walked along the dock. Clara waved to the boat.',
      'Clara looked across the bay.',
      '"The ferry is early," said Clara.',
    ].join(' ');
    const givenAnalysis = analyzeStory({ text: bareGivenTitled });
    expect(givenAnalysis.quotations).toHaveLength(1);
    expect(givenAnalysis.quotations[0]!.speaker).toBe('Clara');
  });

  it('upgrades frequent role phrases to corroborated titled names even beyond a 5-to-1 ratio', () => {
    const roleMentions = Array.from(
      { length: 14 },
      (_, idx) => `the count examined ledger ${idx + 1} in the study.`,
    ).join(' ');
    const text = [
      'Count Volkov entered the hall. Count Volkov greeted the guests.',
      roleMentions,
      '"Bring the lantern," said the count.',
    ].join(' ');

    const analysis = analyzeStory({ text });
    expect(analysis.quotations).toHaveLength(1);
    expect(analysis.quotations[0]!.speaker).toBe('Count Volkov');
  });

  it('upgrades bare given names at two full-name mentions when another surface corroborates the surname', () => {
    const corroboratedSurname = [
      'Martin Sterling checked the compass. Martin Sterling signed the manifest.',
      'Mr. Sterling inspected the mast.',
      'Martin watched the pier. Martin tied the rope. Martin trimmed the lamp.',
      'Martin checked the tide. Martin read the log.',
      '"Cast off now," said Martin.',
    ].join(' ');
    const corroboratedAnalysis = analyzeStory({ text: corroboratedSurname });
    expect(corroboratedAnalysis.quotations).toHaveLength(1);
    expect(corroboratedAnalysis.quotations[0]!.speaker).toBe('Martin Sterling');

    const uncorroboratedTwoMentions = [
      'Martin Sterling checked the compass. Martin Sterling signed the manifest.',
      'Martin watched the pier. Martin tied the rope. Martin trimmed the lamp.',
      'Martin checked the tide. Martin read the log.',
      '"Cast off now," said Martin.',
    ].join(' ');
    const uncorroboratedAnalysis = analyzeStory({ text: uncorroboratedTwoMentions });
    expect(uncorroboratedAnalysis.quotations).toHaveLength(1);
    expect(uncorroboratedAnalysis.quotations[0]!.speaker).toBe('Martin');
  });

  it('keeps opposite-gender titled clusters separate from untitled full names across Mr., Mrs., Miss, Lady, and Ms.', () => {
    const text = [
      'Mr. Vance waited on the porch while Clara Vance read by the lamp.',
      'Mr. Vance spoke softly, and Clara Vance replied.',
      'Across the hall, Miss Mercer greeted Freddy Mercer near the stairs.',
      'Miss Mercer nodded while Freddy Mercer opened the door.',
      'In the garden, Mrs. Sterling walked beside Julian Sterling.',
      'Mrs. Sterling smiled as Julian Sterling handed her a letter.',
      'Meanwhile, Lady Novak welcomed Thomas Novak to the study.',
      'Lady Novak listened while Thomas Novak explained the plan.',
      'Finally, Ms. Laurent met Arthur Laurent at the station.',
      'Ms. Laurent waved as Arthur Laurent boarded the train.',
    ].join(' ');

    const characters = discoverCharacters(text);

    const pairs: Array<[string, string]> = [
      ['mr. vance', 'clara vance'],
      ['miss mercer', 'freddy mercer'],
      ['mrs. sterling', 'julian sterling'],
      ['lady novak', 'thomas novak'],
      ['ms. laurent', 'arthur laurent'],
    ];

    for (const [titled, full] of pairs) {
      const titledChar = characters.find((c) => allNamesOf(c).has(titled));
      const fullChar = characters.find((c) => allNamesOf(c).has(full));
      expect(titledChar, `expected cluster for ${titled}`).toBeDefined();
      expect(fullChar, `expected cluster for ${full}`).toBeDefined();
      expect(titledChar!.id).not.toBe(fullChar!.id);
      expect(allNamesOf(titledChar!).has(full)).toBe(false);
      expect(allNamesOf(fullChar!).has(titled)).toBe(false);
    }
  });

  it('guards generic role phrases when multiple compatible titled clusters exist while preserving single-character merges', () => {
    const ambiguousText = [
      'Captain Orlov met Captain Hale on the pier at dawn.',
      'Captain Orlov checked the compass while Captain Hale studied the map.',
      '"Steady," said the Captain, pointing toward the lighthouse.',
      'Soon the Captain stepped onto the gangplank.',
    ].join(' ');

    const ambiguousChars = discoverCharacters(ambiguousText);
    const orlov = ambiguousChars.find((c) => allNamesOf(c).has('captain orlov'));
    const hale = ambiguousChars.find((c) => allNamesOf(c).has('captain hale'));
    const theCaptain = ambiguousChars.find((c) => allNamesOf(c).has('the captain'));

    expect(orlov).toBeDefined();
    expect(hale).toBeDefined();
    expect(theCaptain).toBeDefined();
    expect(new Set([orlov!.id, hale!.id, theCaptain!.id]).size).toBe(3);
    expect(allNamesOf(orlov!).has('the captain')).toBe(false);
    expect(allNamesOf(hale!).has('the captain')).toBe(false);

    // Single-character role-phrase merge remains intact when only one compatible titled cluster exists
    const singleText = [
      'Captain Orlov stood on the bridge.',
      '"Hold course," said the Captain.',
    ].join(' ');
    const singleChars = discoverCharacters(singleText);
    expect(singleChars).toHaveLength(1);
    expect(allNamesOf(singleChars[0]!).has('captain orlov')).toBe(true);
    expect(allNamesOf(singleChars[0]!).has('the captain')).toBe(true);
  });

  it('guards same-gender family surname ambiguity in full-name and titled-surname resolution while preferring given-name matches', () => {
    // Step 4a: two same-gender siblings with the same surname keep an incoming titled surname separate
    const familyText = [
      'Julian Vance greeted Thomas Vance at the library door.',
      'Julian Vance opened the ledger while Thomas Vance lit the lantern.',
      'Later, Mr. Vance entered the parlor and spoke quietly.',
      'Everyone turned as Mr. Vance set down his hat.',
    ].join(' ');

    const familyChars = discoverCharacters(familyText);
    const julian = familyChars.find((c) => allNamesOf(c).has('julian vance'));
    const thomas = familyChars.find((c) => allNamesOf(c).has('thomas vance'));
    const mrVance = familyChars.find((c) => allNamesOf(c).has('mr. vance'));

    expect(julian).toBeDefined();
    expect(thomas).toBeDefined();
    expect(mrVance).toBeDefined();
    expect(new Set([julian!.id, thomas!.id, mrVance!.id]).size).toBe(3);

    // Step 3: full name prefers an established given-name match over a surname-only titled cluster
    const givenPriorityText = [
      'Clara waited by the window while Clara folded the letter.',
      'Outside, Miss Vance spoke with the gardener and Miss Vance smiled.',
      'Soon Clara Vance stepped onto the terrace.',
    ].join(' ');

    const givenPriorityChars = discoverCharacters(givenPriorityText);
    const clara = givenPriorityChars.find((c) => allNamesOf(c).has('clara'));
    const missVance = givenPriorityChars.find((c) => allNamesOf(c).has('miss vance'));
    expect(clara).toBeDefined();
    expect(missVance).toBeDefined();
    expect(clara!.id).not.toBe(missVance!.id);
    expect(allNamesOf(clara!).has('clara vance')).toBe(true);
    expect(allNamesOf(missVance!).has('clara vance')).toBe(false);

    // Step 3: full name does not merge into an arbitrary cluster when multiple compatible surname clusters exist
    const ambiguousSurnameText = [
      'Miss Mercer waited in the parlor while Mrs. Mercer poured tea.',
      'Miss Mercer smiled and Mrs. Mercer nodded.',
      'Soon Abigail Mercer arrived at the doorway.',
      'Abigail Mercer greeted everyone warmly.',
    ].join(' ');

    const ambiguousSurnameChars = discoverCharacters(ambiguousSurnameText);
    const missMercer = ambiguousSurnameChars.find((c) => allNamesOf(c).has('miss mercer'));
    const mrsMercer = ambiguousSurnameChars.find((c) => allNamesOf(c).has('mrs. mercer'));
    const abigailMercer = ambiguousSurnameChars.find((c) => allNamesOf(c).has('abigail mercer'));
    expect(missMercer).toBeDefined();
    expect(mrsMercer).toBeDefined();
    expect(abigailMercer).toBeDefined();
    expect(new Set([missMercer!.id, mrsMercer!.id, abigailMercer!.id]).size).toBe(3);
  });

  it('preserves strict causal prefix monotonicity across gender, role-phrase, and surname-ambiguity guards', () => {
    const segments = [
      'Miss Mercer waited near the gate while Freddy Mercer read his map. ',
      'Miss Mercer nodded and Freddy Mercer walked inside. ',
      'At the dock, Captain Orlov briefed the crew and the Captain checked the barometer. ',
      'Later, Captain Hale arrived from the harbor and Captain Hale spoke to the Captain. ',
      'In the hall, Julian Vance met Thomas Vance before Mr. Vance entered. ',
      'Julian Vance, Thomas Vance, and Mr. Vance sat down together.',
    ];
    const fullText = segments.join('');
    const fullResult = analyzeStory({ text: fullText });
    const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

    let prefixLen = 0;
    for (const seg of segments) {
      prefixLen += seg.length;
      const prefix = fullText.slice(0, prefixLen);
      const prefixResult = analyzeStory({ text: prefix });

      for (const prefixChar of prefixResult.characters) {
        expect(prefixChar.firstAppearanceOffset).toBeLessThan(prefix.length);
        expect(prefixChar.lastAppearanceOffset).toBeLessThan(prefix.length);

        const fullChar = fullById.get(prefixChar.id);
        expect(fullChar, `missing ${prefixChar.id} (${prefixChar.mainName}) in full result`).toBeDefined();
        expect(fullChar!.firstAppearanceOffset).toBe(prefixChar.firstAppearanceOffset);
        expect(fullChar!.lastAppearanceOffset).toBeGreaterThanOrEqual(prefixChar.lastAppearanceOffset);
        expect(fullChar!.mentionCount).toBeGreaterThanOrEqual(prefixChar.mentionCount);
        for (const name of allNamesOf(prefixChar)) {
          expect(allNamesOf(fullChar!).has(name)).toBe(true);
        }
      }
    }
  });

  it('merges first-name-only and full-name clusters when unambiguous', () => {
    const text = [
      'Julian stood near the doorway and checked his watch.',
      'Julian laughed softly as he opened the notebook.',
      'Later at the station, Mr. Novak signed the manifest.',
      'Mr. Novak handed the receipt to the clerk.',
      'Everyone knew Julian Novak had arranged the shipment.',
      'Julian Novak boarded the evening train.',
    ].join(' ');

    const characters = discoverCharacters(text);
    const julianClusters = characters.filter((c) => {
      const names = allNamesOf(c);
      return names.has('julian') || names.has('julian novak') || names.has('mr. novak');
    });

    expect(julianClusters).toHaveLength(1);
    const merged = julianClusters[0]!;
    const names = allNamesOf(merged);
    expect(names.has('julian')).toBe(true);
    expect(names.has('julian novak')).toBe(true);
    expect(names.has('mr. novak')).toBe(true);
  });

  it('merges title + surname with corroborated full name while preserving shared-surname family guards', () => {
    // Unambiguous single surname holder with corroborated full name merges
    const singleHolderText = [
      'Lady Sterling arrived before dusk and greeted the steward.',
      'Lady Sterling inspected the ledger in silence.',
      'By morning, Elena Sterling had finished the inventory.',
      'Elena Sterling sealed the letter and left the room.',
    ].join(' ');

    const singleHolderChars = discoverCharacters(singleHolderText);
    const sterlingClusters = singleHolderChars.filter((c) => {
      const names = allNamesOf(c);
      return names.has('lady sterling') || names.has('elena sterling');
    });
    expect(sterlingClusters).toHaveLength(1);
    expect(allNamesOf(sterlingClusters[0]!).has('lady sterling')).toBe(true);
    expect(allNamesOf(sterlingClusters[0]!).has('elena sterling')).toBe(true);

    // Shared-surname family guard: when Mr. Vance, Mrs. Vance, and Miss Vance all exist,
    // Clara Vance must not merge ambiguously into Mrs. Vance or Miss Vance.
    const familyText = [
      'Mr. Vance opened the parlor door while Mrs. Vance arranged the cups.',
      'Mr. Vance nodded calmly and Mrs. Vance smiled.',
      'Near the hearth, Miss Vance folded her shawl and Miss Vance sighed.',
      'Soon Clara Vance entered from the garden.',
      'Clara Vance placed her basket on the table.',
    ].join(' ');

    const familyChars = discoverCharacters(familyText);
    const mrVance = familyChars.find((c) => allNamesOf(c).has('mr. vance'));
    const mrsVance = familyChars.find((c) => allNamesOf(c).has('mrs. vance'));
    const missVance = familyChars.find((c) => allNamesOf(c).has('miss vance'));
    const claraVance = familyChars.find((c) => allNamesOf(c).has('clara vance'));
    expect(mrVance).toBeDefined();
    expect(mrsVance).toBeDefined();
    expect(missVance).toBeDefined();
    expect(claraVance).toBeDefined();
    expect(new Set([mrVance!.id, mrsVance!.id, missVance!.id, claraVance!.id]).size).toBe(4);
  });

  it('merges common diminutives and nicknames from the built-in table', () => {
    const text = [
      'Thomas Mercer walked along the pier at dawn.',
      'Tom adjusted his scarf and waved to the boatman.',
      'Later, Tom Mercer signed the harbor logbook.',
    ].join(' ');

    const characters = discoverCharacters(text);
    expect(characters).toHaveLength(1);
    const names = allNamesOf(characters[0]!);
    expect(names.has('thomas mercer')).toBe(true);
    expect(names.has('tom')).toBe(true);
    expect(names.has('tom mercer')).toBe(true);
  });

  it('merges explicit aliases introduced in text and links previously promoted alias clusters', () => {
    const text = [
      'Sparks waited by the telegraph office every morning.',
      'Sparks tapped out the weather report before breakfast.',
      'The chief clerk was Arthur Hale, whom everyone called Sparks.',
      'Arthur Hale smiled when the bell rang.',
      'Across the hall sat Elena Reyes, known as Kestrel.',
      'Elena Reyes checked the ledger while Kestrel locked the cabinet.',
    ].join(' ');

    const characters = discoverCharacters(text);
    const arthurClusters = characters.filter((c) => {
      const names = allNamesOf(c);
      return names.has('arthur hale') || names.has('sparks');
    });
    expect(arthurClusters).toHaveLength(1);
    expect(allNamesOf(arthurClusters[0]!).has('arthur hale')).toBe(true);
    expect(allNamesOf(arthurClusters[0]!).has('sparks')).toBe(true);

    const elenaClusters = characters.filter((c) => {
      const names = allNamesOf(c);
      return names.has('elena reyes') || names.has('kestrel');
    });
    expect(elenaClusters).toHaveLength(1);
    expect(allNamesOf(elenaClusters[0]!).has('elena reyes')).toBe(true);
    expect(allNamesOf(elenaClusters[0]!).has('kestrel')).toBe(true);
  });

  it('merges definite-article titled cluster with its bare titled cluster', () => {
    const text = [
      'In the courtyard, the Countess Mercer stepped onto the balcony.',
      'Everyone bowed as the Countess Mercer looked over the garden.',
      'Later, Countess Mercer greeted the envoy.',
      'Countess Mercer signed the charter.',
    ].join(' ');

    const characters = discoverCharacters(text);
    const countessClusters = characters.filter((c) => {
      const names = allNamesOf(c);
      return names.has('the countess mercer') || names.has('countess mercer');
    });
    expect(countessClusters).toHaveLength(1);
    expect(allNamesOf(countessClusters[0]!).has('countess mercer')).toBe(true);
    expect(allNamesOf(countessClusters[0]!).has('the countess mercer')).toBe(true);
  });

  it('never merges across a gender conflict or when two candidates speak to each other in the same scene', () => {
    // Gender conflict guard: Miss Hale vs Arthur Hale
    const genderConflictText = [
      'Miss Hale waited near the library doors.',
      'Miss Hale opened her parasol.',
      'Arthur Hale arrived on horseback.',
      'Arthur Hale greeted the porter.',
    ].join(' ');

    const genderChars = discoverCharacters(genderConflictText);
    const missHale = genderChars.find((c) => allNamesOf(c).has('miss hale'));
    const arthurHale = genderChars.find((c) => allNamesOf(c).has('arthur hale'));
    expect(missHale).toBeDefined();
    expect(arthurHale).toBeDefined();
    expect(missHale!.id).not.toBe(arthurHale!.id);

    // Same-scene dialogue guard: Arthur (Arthur Hale) and Mr. Hale speaking directly to each other
    const dialogueGuardText = [
      'Arthur waited by the fireplace and Arthur checked the clock.\n\n',
      'Mr. Hale paused at the doorway.\n\n',
      '"We should leave at once," said Mr. Hale.\n\n',
      '"Wait a moment, Mr. Hale," replied Arthur Hale.\n\n',
      'Arthur Hale picked up his lantern and nodded to Mr. Hale.',
    ].join('');

    const dialogueChars = discoverCharacters(dialogueGuardText);
    const mrHale = dialogueChars.find((c) => allNamesOf(c).has('mr. hale'));
    const arthurHale2 = dialogueChars.find((c) => allNamesOf(c).has('arthur hale'));
    expect(mrHale).toBeDefined();
    expect(arthurHale2).toBeDefined();
    expect(mrHale!.id).not.toBe(arthurHale2!.id);
  });

  it('uses only text up to the reader position and never leaks future aliases into earlier prefixes', () => {
    const beforeAlias = [
      'Sparks waited by the telegraph office every morning.',
      'Sparks tapped out the weather report before breakfast.',
    ].join(' ');
    const fullText = [
      beforeAlias,
      'The chief clerk was Arthur Hale, whom everyone called Sparks.',
      'Arthur Hale smiled when the bell rang.',
    ].join(' ');

    const prefixChars = discoverCharacters(beforeAlias);
    expect(prefixChars).toHaveLength(1);
    expect(allNamesOf(prefixChars[0]!).has('sparks')).toBe(true);
    expect(allNamesOf(prefixChars[0]!).has('arthur hale')).toBe(false);

    const fullChars = discoverCharacters(fullText);
    const merged = fullChars.find((c) => allNamesOf(c).has('sparks'));
    expect(merged).toBeDefined();
    expect(allNamesOf(merged!).has('arthur hale')).toBe(true);
  });

  it('requires a valid vocative boundary and rejects spatial prepositions, articles, and determiners inside quotes', () => {
    const text = [
      '"We stayed in Valoria, then travelled from Valoria, and admired the Valoria, near a Valoria, beyond this Valoria," said Clara Vance.',
      '"Zorina, bring the lantern!" called Clara Vance.',
      '"Come quickly, Zorina, before the tide turns," she added.',
      '"Oh Kestrel, wait by the gate!" cried Clara Vance.',
      '"Dear Kestrel, keep the ledger safe," murmured Clara Vance.',
    ].join(' ');

    const characters = discoverCharacters(text);
    const names = new Set(characters.flatMap((c) => Array.from(allNamesOf(c))));

    expect(names.has('clara vance')).toBe(true);
    expect(names.has('zorina')).toBe(true);
    expect(names.has('kestrel')).toBe(true);
    expect(names.has('valoria')).toBe(false);
  });

  it('requires corroboration and spatial guards for untitled multi-word names without a known given name', () => {
    const text = [
      'Clara Vance stayed in Cresthaven Ridge and wrote postcards from Cresthaven Ridge.',
      'She also walked past the Cresthaven Ridge and visited Hotel Astoria twice.',
      'At dusk, Hotel Astoria glowed above Boulevard Montclair while Boulevard Montclair emptied.',
      'Meanwhile, Zorina Valen appeared in a footnote, and Zorina Valen was listed on a plaque.',
      'Across the square, Tamsin Rowan walked past the pier.',
      'Later, Tamsin Rowan smiled and greeted Clara Vance.',
      'Nearby, Bramwell Halstead stood with his sister, Maren Halstead.',
      'Bramwell Halstead nodded while Maren Halstead opened the satchel.',
    ].join(' ');

    const characters = discoverCharacters(text);
    const names = new Set(characters.flatMap((c) => Array.from(allNamesOf(c))));

    expect(names.has('clara vance')).toBe(true);
    expect(names.has('tamsin rowan')).toBe(true);
    expect(names.has('bramwell halstead')).toBe(true);
    expect(names.has('maren halstead')).toBe(true);

    expect(names.has('cresthaven ridge')).toBe(false);
    expect(names.has('hotel astoria')).toBe(false);
    expect(names.has('boulevard montclair')).toBe(false);
    expect(names.has('zorina valen')).toBe(false);
  });

  it('rejects non-speaking copular/auxiliary role phrases while promoting speaking and action-bearing role characters', () => {
    const text = [
      'The butler was tall and the butler had a silver tray.',
      'The butler would wait near the stairs and the butler could hear the clock.',
      'The servant was quiet and the servant had a lantern.',
      'Meanwhile, the gardener walked through the courtyard.',
      'The gardener paused by the fountain and looked toward the gate.',
      '"Hold the door," said the coachman.',
      'The coachman waited beside the carriage.',
    ].join(' ');

    const characters = discoverCharacters(text);
    const names = new Set(characters.flatMap((c) => Array.from(allNamesOf(c))));

    expect(names.has('the butler')).toBe(false);
    expect(names.has('the servant')).toBe(false);
    expect(names.has('the gardener')).toBe(true);
    expect(names.has('the coachman')).toBe(true);
  });

  it('preserves strict causal prefix monotonicity across tightened vocative, multi-word, and role-phrase gates', () => {
    const segments = [
      '"We stayed in Valoria, near the Valoria," said Clara Vance. ',
      'The butler was silent and the butler had a tray. ',
      'Zorina Valen appeared on a notice, and Zorina Valen appeared on a ledger. ',
      '"Zorina, bring the map!" called Clara Vance. ',
      'Soon Zorina Valen walked into the hall and smiled. ',
      '"Dinner is served," said the butler. ',
      'The butler bowed and left the parlor.',
    ];

    const fullText = segments.join('');
    const fullResult = analyzeStory({ text: fullText });
    const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

    let prefixLen = 0;
    for (const seg of segments) {
      prefixLen += seg.length;
      const prefix = fullText.slice(0, prefixLen);
      const prefixResult = analyzeStory({ text: prefix });

      for (const prefixChar of prefixResult.characters) {
        expect(prefixChar.firstAppearanceOffset).toBeLessThan(prefix.length);
        expect(prefixChar.lastAppearanceOffset).toBeLessThan(prefix.length);

        const fullChar = fullById.get(prefixChar.id);
        expect(fullChar, `missing ${prefixChar.id} (${prefixChar.mainName}) in full result`).toBeDefined();
        expect(fullChar!.firstAppearanceOffset).toBe(prefixChar.firstAppearanceOffset);
        expect(fullChar!.lastAppearanceOffset).toBeGreaterThanOrEqual(prefixChar.lastAppearanceOffset);
        expect(fullChar!.mentionCount).toBeGreaterThanOrEqual(prefixChar.mentionCount);
        for (const name of allNamesOf(prefixChar)) {
          expect(allNamesOf(fullChar!).has(name)).toBe(true);
        }
      }
    }

    // Confirm non-speaking butler was not promoted before speaking, then promoted once speaking
    const beforeButlerSpoke = segments.slice(0, 5).join('');
    const beforeNames = new Set(
      discoverCharacters(beforeButlerSpoke).flatMap((c) => Array.from(allNamesOf(c))),
    );
    expect(beforeNames.has('the butler')).toBe(false);
    expect(beforeNames.has('valoria')).toBe(false);

    const fullNames = new Set(
      fullResult.characters.flatMap((c) => Array.from(allNamesOf(c))),
    );
    expect(fullNames.has('the butler')).toBe(true);
    expect(fullNames.has('valoria')).toBe(false);
  });

  it('corroborates untitled multi-word names via interpersonal verbs and transitive actions without promoting bare participles', () => {
    const text = [
      'Orson Fenwick swept the quay before dawn and then Orson Fenwick departed for the hills.',
      'Doria Lockridge walked past Vespera Dunstan and Theron Kettlewell near the customs house.',
      'Doria Lockridge nodded to Vespera Dunstan while Theron Kettlewell locked the shutter.',
      'Sabine Redfern greeted Caleb Tarrant and handed Caleb Tarrant a sealed chart.',
      'Gareth Whitmore stood beside Linnea Lindholm and Darius Greaves at the boathouse.',
      'Gareth Whitmore called to Linnea Lindholm and Darius Greaves as the skiff landed.',
      'Opal Merrick welcomed Kieran Calloway and spoke quietly with Alaric Mercer.',
      'Opal Merrick poured tea for Kieran Calloway while Alaric Mercer watched the harbor.',
      'Shutter locked, he noted. Shutter locked, she agreed.',
    ].join(' ');

    const characters = discoverCharacters(text);
    const names = new Set(characters.flatMap((c) => Array.from(allNamesOf(c))));

    expect(names.has('orson fenwick')).toBe(true);
    expect(names.has('vespera dunstan')).toBe(true);
    expect(names.has('theron kettlewell')).toBe(true);
    expect(names.has('caleb tarrant')).toBe(true);
    expect(names.has('linnea lindholm')).toBe(true);
    expect(names.has('darius greaves')).toBe(true);
    expect(names.has('kieran calloway')).toBe(true);
    expect(names.has('alaric mercer')).toBe(true);
    expect(names.has('shutter')).toBe(false);
  });

  it('merges sole-surname titled and bare-surname clusters into unique full-name clusters while keeping family members separate', () => {
    // 1. Male titled cluster established first + later bare-first-name & single full-name mention (sole surname holder)
    const maleSoleText = [
      'Mr. Aldridge entered the study and examined the ledger.',
      'Mr. Aldridge folded the map carefully.',
      'Later, Julian arrived at the harbor and Julian spoke with the clerk.',
      'Everyone knew Julian Aldridge from the coast.',
    ].join(' ');
    const maleSoleChars = discoverCharacters(maleSoleText);
    const aldridgeClusters = maleSoleChars.filter(
      (c) => allNamesOf(c).has('mr. aldridge') || allNamesOf(c).has('julian aldridge'),
    );
    expect(aldridgeClusters).toHaveLength(1);
    expect(allNamesOf(aldridgeClusters[0]!).has('mr. aldridge')).toBe(true);
    expect(allNamesOf(aldridgeClusters[0]!).has('julian aldridge')).toBe(true);

    // 2. Bare surname alone merges into unique corroborated full-name cluster, but NOT when two family members share it
    const bareUniqueText = [
      'Kestrel waited by the gate while Kestrel checked the watch.',
      'Later, Marcus Kestrel spoke to the steward and Marcus Kestrel signed the book.',
    ].join(' ');
    const bareUniqueChars = discoverCharacters(bareUniqueText);
    const kestrelClusters = bareUniqueChars.filter(
      (c) => allNamesOf(c).has('kestrel') || allNamesOf(c).has('marcus kestrel'),
    );
    expect(kestrelClusters).toHaveLength(1);
    expect(allNamesOf(kestrelClusters[0]!).has('marcus kestrel')).toBe(true);
    expect(allNamesOf(kestrelClusters[0]!).has('kestrel')).toBe(true);

    const bareFamilyText = [
      'Marcus stood by the fire while Marcus read the letter.',
      'Arthur waited on the porch while Arthur watched the road.',
      '"Wait," Kestrel said, and Kestrel replied softly.',
      'Later, Marcus Kestrel greeted Arthur Kestrel in the hall.',
      'Marcus Kestrel nodded while Arthur Kestrel closed the door.',
    ].join(' ');
    const bareFamilyChars = discoverCharacters(bareFamilyText);
    const marcus = bareFamilyChars.find((c) => allNamesOf(c).has('marcus kestrel'));
    const arthur = bareFamilyChars.find((c) => allNamesOf(c).has('arthur kestrel'));
    const bareKestrel = bareFamilyChars.find(
      (c) => allNamesOf(c).has('kestrel') && !allNamesOf(c).has('marcus kestrel') && !allNamesOf(c).has('arthur kestrel'),
    );
    expect(marcus).toBeDefined();
    expect(arthur).toBeDefined();
    expect(bareKestrel).toBeDefined();
    expect(new Set([marcus!.id, arthur!.id, bareKestrel!.id]).size).toBe(3);

    // 3. Married-female sole-surname pair (Mrs. + corroborated full name) merges even when husband exists if no other female shares the surname
    const wifeSoleText = [
      'Mr. Haldane greeted the guests at the door while Mrs. Haldane arranged the flowers.',
      'Mr. Haldane stepped outside and Mrs. Haldane smiled warmly.',
      'Later, Nora opened the window and Nora read the letter.',
      'Nora Haldane walked down the lane, and Nora Haldane paused by the gate.',
    ].join(' ');
    const wifeSoleChars = discoverCharacters(wifeSoleText);
    const mrsHaldane = wifeSoleChars.find((c) => allNamesOf(c).has('mrs. haldane'));
    const noraHaldane = wifeSoleChars.find((c) => allNamesOf(c).has('nora haldane'));
    const mrHaldane = wifeSoleChars.find((c) => allNamesOf(c).has('mr. haldane'));
    expect(mrsHaldane).toBeDefined();
    expect(noraHaldane).toBeDefined();
    expect(mrHaldane).toBeDefined();
    expect(mrsHaldane!.id).toBe(noraHaldane!.id);
    expect(mrsHaldane!.id).not.toBe(mrHaldane!.id);

    // 4. Negative family guard: when a daughter uses Miss <FirstName> alongside a parent couple, Mrs. must NOT merge into the daughter
    const motherDaughterText = [
      'Mr. Haldane greeted the guests while Mrs. Haldane poured tea.',
      'Mr. Haldane nodded and Mrs. Haldane smiled.',
      'Later, Clara entered the parlor and Clara folded her shawl.',
      'Miss Clara smiled as Clara Haldane thanked everyone and Clara Haldane sat down.',
    ].join(' ');
    const mdChars = discoverCharacters(motherDaughterText);
    const mdMrs = mdChars.find((c) => allNamesOf(c).has('mrs. haldane'));
    const mdClara = mdChars.find((c) => allNamesOf(c).has('clara haldane'));
    expect(mdMrs).toBeDefined();
    expect(mdClara).toBeDefined();
    expect(mdMrs!.id).not.toBe(mdClara!.id);
  });

  it('merges multilingual given-name titles and French courtesy-noble titles when sharing a unique identity', () => {
    const text = [
      'Mademoiselle Claire Delacroix stepped into the salon and greeted the host.',
      'Mademoiselle Claire spoke softly while Claire Delacroix poured coffee.',
      'Signorina Elena Moretti arrived by carriage and Signorina Elena smiled.',
      'Elena Moretti opened the shutters.',
      'Madame Beaumont entered the hall and Madame Beaumont surveyed the guests.',
      'Countess Beaumont sat by the fire, and Countess Beaumont nodded calmly.',
      'Monsieur Valois waited near the terrace while Monsieur Valois read the dispatch.',
      'Marquis Valois stepped forward and Marquis Valois greeted the envoy.',
    ].join(' ');

    const chars = discoverCharacters(text);
    const claire = chars.filter((c) => allNamesOf(c).has('claire delacroix') || allNamesOf(c).has('mademoiselle claire'));
    const elena = chars.filter((c) => allNamesOf(c).has('elena moretti') || allNamesOf(c).has('signorina elena'));
    const beaumont = chars.filter((c) => allNamesOf(c).has('madame beaumont') || allNamesOf(c).has('countess beaumont'));
    const valois = chars.filter((c) => allNamesOf(c).has('monsieur valois') || allNamesOf(c).has('marquis valois'));

    expect(claire).toHaveLength(1);
    expect(elena).toHaveLength(1);
    expect(beaumont).toHaveLength(1);
    expect(valois).toHaveLength(1);
  });

  it('keeps distinct Mrs. <HusbandGiven> <Surname> wives and matriarch Mrs. <Surname> separate', () => {
    const text = [
      'Mrs. Mercer welcomed the guests into the drawing room and Mrs. Mercer rang for tea.',
      'Mrs. Julian Mercer arrived from London, and Mrs. Julian Mercer removed her gloves.',
      'Mrs. Arthur Mercer followed behind her, and Mrs. Arthur Mercer smiled at the fire.',
    ].join(' ');

    const chars = discoverCharacters(text);
    const matriarch = chars.find((c) => allNamesOf(c).has('mrs. mercer'));
    const julianWife = chars.find((c) => allNamesOf(c).has('mrs. julian mercer'));
    const arthurWife = chars.find((c) => allNamesOf(c).has('mrs. arthur mercer'));

    expect(matriarch).toBeDefined();
    expect(julianWife).toBeDefined();
    expect(arthurWife).toBeDefined();
    expect(new Set([matriarch!.id, julianWife!.id, arthurWife!.id]).size).toBe(3);
  });

  it('keeps promoted untitled full names separate from Mrs. and military titles while preserving sole-wife merges', () => {
    // 1. Mother (Mrs. Vance) and daughter (Nora Vance) introduced by full name stay separate when they interact
    const motherDaughter = [
      'Nora Vance opened the garden gate and Nora Vance waved to the carriage.',
      'Nora Vance greeted Mrs. Vance on the steps, and Mrs. Vance handed Nora Vance a basket.',
      'Later, Mrs. Vance spoke softly in the hall.',
    ].join(' ');
    const mdChars = discoverCharacters(motherDaughter);
    const nora = mdChars.find((c) => allNamesOf(c).has('nora vance'));
    const mrsVance = mdChars.find((c) => allNamesOf(c).has('mrs. vance'));
    expect(nora).toBeDefined();
    expect(mrsVance).toBeDefined();
    expect(nora!.id).not.toBe(mrsVance!.id);

    // 2. Untitled son (Arthur Sterling) and military father (Colonel Sterling) stay separate when distinct
    const militaryFamily = [
      'Arthur Sterling arrived at the station and Arthur Sterling checked his watch.',
      'Arthur Sterling greeted Colonel Sterling at the platform, and Colonel Sterling nodded.',
      'Later, Colonel Sterling read the telegram aloud.',
    ].join(' ');
    const milChars = discoverCharacters(militaryFamily);
    const arthur = milChars.find((c) => allNamesOf(c).has('arthur sterling'));
    const colonel = milChars.find((c) => allNamesOf(c).has('colonel sterling'));
    expect(arthur).toBeDefined();
    expect(colonel).toBeDefined();
    expect(arthur!.id).not.toBe(colonel!.id);

    // 3. Negative case: sole female character with surname (Elena Haldane + Mrs. Haldane, never distinct) still merges via Pass 3
    const soleWife = [
      'Elena Haldane entered the library and Elena Haldane lit the lamp.',
      'The next morning, Mrs. Haldane wrote a letter and Mrs. Haldane sealed the envelope.',
    ].join(' ');
    const swChars = discoverCharacters(soleWife);
    const elena = swChars.find((c) => allNamesOf(c).has('elena haldane'));
    const mrsHaldane = swChars.find((c) => allNamesOf(c).has('mrs. haldane'));
    expect(elena).toBeDefined();
    expect(mrsHaldane).toBeDefined();
    expect(elena!.id).toBe(mrsHaldane!.id);
  });

  it('prevents untitled diminutives from merging into Sir <Given> while allowing exact matches and Lord <Given> diminutives', () => {
    const text = [
      'Sir Samuel Novak stood by the hearth and Sir Samuel Novak addressed the assembly.',
      'Sir Samuel frowned while Samuel signed the ledger.',
      'Across the hall, Sam laughed loudly and Sam Novak poured the wine.',
      'Sam Novak walked outside while Sam whistled.',
      'Meanwhile, Lord Robert Sterling entered the gallery and Lord Robert Sterling bowed.',
      'Bob smiled at the portrait and Bob adjusted his coat.',
    ].join(' ');

    const chars = discoverCharacters(text);
    const sirSamuel = chars.find((c) => allNamesOf(c).has('sir samuel novak'));
    const samNovak = chars.find((c) => allNamesOf(c).has('sam novak'));
    const lordRobert = chars.find((c) => allNamesOf(c).has('lord robert sterling'));

    expect(sirSamuel).toBeDefined();
    expect(samNovak).toBeDefined();
    expect(sirSamuel!.id).not.toBe(samNovak!.id);
    expect(allNamesOf(sirSamuel!).has('samuel')).toBe(true);
    expect(allNamesOf(sirSamuel!).has('sam')).toBe(false);
    expect(allNamesOf(samNovak!).has('sam')).toBe(true);

    // Negative case: courtesy peer "Lord Robert Sterling" still merges with diminutive "Bob"
    expect(lordRobert).toBeDefined();
    expect(allNamesOf(lordRobert!).has('bob')).toBe(true);
  });

  it('prevents female titles and full names from absorbing promoted bare surnames while preserving known given-name titles and causal prefix invariance', () => {
    const seg1 = [
      'Haldane stepped onto the quay and Haldane shouted to the crew.',
      'Haldane checked the rigging before Mrs. Haldane arrived at the pier.',
      'Mrs. Haldane spoke quietly while Miss Clara Haldane watched the harbor.',
      'Miss Clara Haldane adjusted her scarf.',
    ].join(' ');
    const seg2 = [
      ' Later, Sir Arthur Mercer arrived early and Sir Arthur Mercer inspected the library.',
      ' Lady Mercer greeted the guests and Lady Mercer poured tea.',
      ' Mercer waited in the courtyard while Mercer examined the carriage.',
      ' Nearby, Miss Nora smiled at the window and Nora opened the shutters.',
    ].join('');

    const fullChars = discoverCharacters(seg1 + seg2);

    // Promoted bare surname "Haldane" is not absorbed by "Mrs. Haldane" or "Miss Clara Haldane"
    const haldane = fullChars.find((c) => allNamesOf(c).has('haldane'));
    const mrsHaldane = fullChars.find((c) => allNamesOf(c).has('mrs. haldane'));
    const claraHaldane = fullChars.find((c) => allNamesOf(c).has('miss clara haldane'));
    expect(haldane).toBeDefined();
    expect(mrsHaldane).toBeDefined();
    expect(claraHaldane).toBeDefined();
    expect(haldane!.id).not.toBe(mrsHaldane!.id);
    expect(haldane!.id).not.toBe(claraHaldane!.id);

    // Surname-only "Lady Mercer" does not hijack bare surname "Mercer" as a given name when a male relative exists
    const ladyMercer = fullChars.find((c) => allNamesOf(c).has('lady mercer'));
    const sirArthurMercer = fullChars.find((c) => allNamesOf(c).has('sir arthur mercer'));
    expect(ladyMercer).toBeDefined();
    expect(sirArthurMercer).toBeDefined();
    expect(ladyMercer!.id).not.toBe(sirArthurMercer!.id);
    expect(allNamesOf(ladyMercer!).has('mercer')).toBe(false);
    expect(allNamesOf(sirArthurMercer!).has('mercer')).toBe(true);

    // Negative case: known given name "Miss Nora" still merges with bare "Nora"
    const nora = fullChars.filter((c) => allNamesOf(c).has('miss nora') || allNamesOf(c).has('nora'));
    expect(nora).toHaveLength(1);

    // Causal prefix invariance: prefix characters in seg1 remain unchanged when seg2 is appended
    const prefixChars = discoverCharacters(seg1);
    for (const pChar of prefixChars) {
      const match = fullChars.find((c) => c.id === pChar.id);
      expect(match).toEqual(pChar);
    }
  });

  it('discovers camel-case, multi-particle, St. compound, and peerage-of names while rejecting non-person forms', () => {
    const text = [
      'Mrs. McAlister welcomed Dr. MacLeod at the station.',
      'Mrs. McAlister poured tea while Dr. MacLeod reviewed the telegram.',
      'Across the square, Mrs. van der Velde greeted Claire de la Croix.',
      'Mrs. van der Velde smiled as Claire de la Croix opened the carriage door.',
      'Nearby, Lady St. Clair spoke with Arthur St. Clair on the terrace.',
      'Lady St. Clair nodded while Arthur St. Clair folded the letter.',
      'Opposite sat the Duchess of Norfolk beside the Earl of Kent.',
      '"Welcome," said the Duchess of Norfolk, and the Earl of Kent smiled.',
      'Meanwhile, they passed iPhone displays and walked in St. Clair Street past the Duke of Plaza.',
    ].join(' ');

    const characters = discoverCharacters(text);
    const names = new Set(characters.flatMap((c) => Array.from(allNamesOf(c))));

    expect(names.has('mrs. mcalister')).toBe(true);
    expect(names.has('dr. macleod')).toBe(true);
    expect(names.has('mrs. van der velde')).toBe(true);
    expect(names.has('claire de la croix')).toBe(true);
    expect(names.has('lady st. clair')).toBe(true);
    expect(names.has('arthur st. clair')).toBe(true);
    expect(names.has('the duchess of norfolk')).toBe(true);
    expect(names.has('the earl of kent')).toBe(true);

    // Negative cases: non-person camelCase tokens and place suffixes are rejected
    expect(names.has('iphone')).toBe(false);
    expect(names.has('st. clair street')).toBe(false);
    expect(names.has('the duke of plaza')).toBe(false);
  });

  it('promotes specific occupational role speakers on a single speech verb while gating ultra-generic, honorific, and non-speaking roles causally', () => {
    const prefix = [
      'The butler was quiet and carried a silver tray.',
      '"Wait a moment," said the man.',
      '"Come here," cried the boy.',
      '"Check the pulse," said the doctor.',
    ].join(' ');
    const suffix = [
      ' "Dinner is ready," said the butler.',
      ' "Last call," called the barman.',
      ' "Watch the gate," asked the game-keeper.',
    ].join('');

    const prefixNames = new Set(
      discoverCharacters(prefix).flatMap((c) => Array.from(allNamesOf(c))),
    );
    // Negative cases: non-speaking butler, ultra-generic 1-mention roles, and honorific 1-mention role stay unpromoted
    expect(prefixNames.has('the butler')).toBe(false);
    expect(prefixNames.has('the man')).toBe(false);
    expect(prefixNames.has('the boy')).toBe(false);
    expect(prefixNames.has('the doctor')).toBe(false);

    // Positive cases: once supported by a direct speech verb, specific occupational and hyphenated roles promote
    const fullChars = discoverCharacters(prefix + suffix);
    const fullNames = new Set(fullChars.flatMap((c) => Array.from(allNamesOf(c))));
    expect(fullNames.has('the butler')).toBe(true);
    expect(fullNames.has('the barman')).toBe(true);
    expect(fullNames.has('the game-keeper')).toBe(true);
    // Ultra-generic and honorific 1-mention roles remain unpromoted in the full text
    expect(fullNames.has('the man')).toBe(false);
    expect(fullNames.has('the boy')).toBe(false);
    expect(fullNames.has('the doctor')).toBe(false);
  });

  it('enforces symmetric streaming guards for Mrs. and military titles in both mention orders while preserving lone-wife merges', () => {
    // Order A: promoted Mrs. Calder appears before untitled daughter Maren Calder in the same scene
    const mrsFirst = [
      'Mrs. Calder poured tea at the parlor table and Mrs. Calder smiled.',
      'Maren Calder opened the window while Mrs. Calder spoke to Maren Calder.',
      'Later, Maren Calder read the letter aloud.',
    ].join(' ');
    const mrsFirstChars = discoverCharacters(mrsFirst);
    const mrsCalderA = mrsFirstChars.find((c) => allNamesOf(c).has('mrs. calder'));
    const marenCalderA = mrsFirstChars.find((c) => allNamesOf(c).has('maren calder'));
    expect(mrsCalderA).toBeDefined();
    expect(marenCalderA).toBeDefined();
    expect(mrsCalderA!.id).not.toBe(marenCalderA!.id);

    // Order B: 1-mention untitled daughter Maren Calder appears before Mrs. Calder in the same scene
    const daughterFirst = [
      'Maren Calder stood beside the lamp while Mrs. Calder arranged the cups.',
      'Maren Calder thanked Mrs. Calder and Mrs. Calder nodded warmly.',
      'Soon Maren Calder walked into the garden.',
    ].join(' ');
    const daughterFirstChars = discoverCharacters(daughterFirst);
    const mrsCalderB = daughterFirstChars.find((c) => allNamesOf(c).has('mrs. calder'));
    const marenCalderB = daughterFirstChars.find((c) => allNamesOf(c).has('maren calder'));
    expect(mrsCalderB).toBeDefined();
    expect(marenCalderB).toBeDefined();
    expect(mrsCalderB!.id).not.toBe(marenCalderB!.id);

    // Symmetric military guard: promoted Colonel Aldridge before untitled Arthur Aldridge
    const colonelFirst = [
      'Colonel Aldridge inspected the map and Colonel Aldridge folded his coat.',
      'Arthur Aldridge greeted Colonel Aldridge on the porch, and Arthur Aldridge carried the satchel.',
    ].join(' ');
    const colonelChars = discoverCharacters(colonelFirst);
    const colonel = colonelChars.find((c) => allNamesOf(c).has('colonel aldridge'));
    const arthur = colonelChars.find((c) => allNamesOf(c).has('arthur aldridge'));
    expect(colonel).toBeDefined();
    expect(arthur).toBeDefined();
    expect(colonel!.id).not.toBe(arthur!.id);

    // Positive control: lone wife (Mrs. Whitmore + Elena Whitmore, never distinct) still merges via Pass 3
    const loneWife = [
      'Mrs. Whitmore arrived before noon and Mrs. Whitmore checked the ledger.',
      'The next evening, Elena Whitmore wrote a note and Elena Whitmore sealed the envelope.',
    ].join(' ');
    const loneWifeChars = discoverCharacters(loneWife);
    const mrsWhitmore = loneWifeChars.find((c) => allNamesOf(c).has('mrs. whitmore'));
    const elenaWhitmore = loneWifeChars.find((c) => allNamesOf(c).has('elena whitmore'));
    expect(mrsWhitmore).toBeDefined();
    expect(elenaWhitmore).toBeDefined();
    expect(mrsWhitmore!.id).toBe(elenaWhitmore!.id);
  });

  it('keeps senior Mr. X separate from titled junior Mr. <Given> X while reconciling sole male couples', () => {
    // Distinct brothers/relatives: Mr. Tarrant vs Mr. Julian Tarrant (with Mrs. Julian Tarrant)
    const distinctMales = [
      'Mr. Tarrant walked up the drive and Mr. Tarrant knocked on the door.',
      'Mr. Julian Tarrant greeted Mr. Tarrant in the hall while Mrs. Julian Tarrant smiled.',
      'Mr. Julian Tarrant spoke quietly and Mrs. Julian Tarrant poured tea.',
      'Later, Mr. Tarrant checked his watch.',
    ].join(' ');
    const maleChars = discoverCharacters(distinctMales);
    const mrTarrant = maleChars.find((c) => allNamesOf(c).has('mr. tarrant'));
    const mrJulianTarrant = maleChars.find((c) => allNamesOf(c).has('mr. julian tarrant'));
    expect(mrTarrant).toBeDefined();
    expect(mrJulianTarrant).toBeDefined();
    expect(mrTarrant!.id).not.toBe(mrJulianTarrant!.id);

    // Positive control: sole male couple (Mr. Rowan + Mr. Marcus Rowan + Mrs. Rowan, never distinct) reconciles
    const soleMaleCouple = [
      'Mr. Rowan opened the gate and Mr. Rowan inspected the orchard.',
      'Inside, Mrs. Rowan lit the hearth and Mrs. Rowan set the table.',
      'The next morning, Mr. Marcus Rowan signed the deed and Mr. Marcus Rowan rode to town.',
    ].join(' ');
    const coupleChars = discoverCharacters(soleMaleCouple);
    const mrRowan = coupleChars.find((c) => allNamesOf(c).has('mr. rowan'));
    const mrMarcusRowan = coupleChars.find((c) => allNamesOf(c).has('mr. marcus rowan'));
    const mrsRowan = coupleChars.find((c) => allNamesOf(c).has('mrs. rowan'));
    expect(mrRowan).toBeDefined();
    expect(mrMarcusRowan).toBeDefined();
    expect(mrsRowan).toBeDefined();
    expect(mrRowan!.id).toBe(mrMarcusRowan!.id);
    expect(mrRowan!.id).not.toBe(mrsRowan!.id);
  });

  it('applies bare-surname gender guards in Pass 3b and step 5b while preserving causal prefix invariance', () => {
    // 1. Pass 3b: bare surname without female gender evidence does not merge into confirmed female full name
    const seg1 = [
      'Kestrel waited by the wharf and Kestrel checked the tide.',
      'Later, Nora Kestrel walked down the lane and Nora Kestrel opened the gate.',
    ].join(' ');
    const seg2 = [
      ' Across the square, Mary Calder smiled and Mary Calder folded her shawl.',
      ' Mr. Arthur Calder greeted the guests and Mr. Arthur Calder shook hands.',
      ' Soon Calder stepped onto the terrace and Calder called the carriage.',
    ].join('');

    const fullChars = discoverCharacters(seg1 + seg2);
    const bareKestrel = fullChars.find(
      (c) => allNamesOf(c).has('kestrel') && !allNamesOf(c).has('nora kestrel'),
    );
    const noraKestrel = fullChars.find((c) => allNamesOf(c).has('nora kestrel'));
    expect(bareKestrel).toBeDefined();
    expect(noraKestrel).toBeDefined();
    expect(bareKestrel!.id).not.toBe(noraKestrel!.id);

    // 2. Step 5b: bare surname "Calder" prefers Mr. Arthur Calder over untitled female Mary Calder
    const maryCalder = fullChars.find((c) => allNamesOf(c).has('mary calder'));
    const arthurCalder = fullChars.find((c) => allNamesOf(c).has('mr. arthur calder'));
    expect(maryCalder).toBeDefined();
    expect(arthurCalder).toBeDefined();
    expect(maryCalder!.id).not.toBe(arthurCalder!.id);
    expect(allNamesOf(maryCalder!).has('calder')).toBe(false);
    expect(allNamesOf(arthurCalder!).has('calder')).toBe(true);

    // 3. Causal prefix invariance: prefix characters in seg1 stay unchanged when seg2 is appended
    const prefixChars = discoverCharacters(seg1);
    for (const pChar of prefixChars) {
      const match = fullChars.find((c) => c.id === pChar.id);
      expect(match).toEqual(pChar);
    }
  });

  it('recovers context-gated colliding given names while filtering non-person compounds and modals', () => {
    const seg1 = [
      'The council debated the Reform Bill until midnight, and the Reform Bill passed on Christmas Eve.',
      'On New Year\'s Eve the bells rang out across the square.',
      '"Will you pass the lantern?" asked the watchman. "May I sit here?" he added.',
      '"Humph!" muttered the clerk. "Mercy!" cried the porter.',
      'They arrived in Florence on Tuesday, stayed in Florence all week, and departed from Florence at dawn.',
    ].join(' ');
    const seg2 = [
      ' Bill Halstead said, "We should leave before noon."',
      ' "Wait for me, Bill," replied Eve Calder.',
      ' Later Bill checked the ledger and Eve packed the satchel.',
      ' Meanwhile Will Tarrant met Grace Rowan and Grace Rowan smiled.',
      ' "Good evening, Grace," said Will.',
      ' May Kestrel laughed and May poured the tea.',
    ].join('');

    const negativeChars = discoverCharacters(seg1);
    const negNames = new Set(negativeChars.flatMap((c) => Array.from(allNamesOf(c))));
    expect(negNames.has('bill')).toBe(false);
    expect(negNames.has('reform bill')).toBe(false);
    expect(negNames.has('eve')).toBe(false);
    expect(negNames.has('christmas eve')).toBe(false);
    expect(negNames.has('will')).toBe(false);
    expect(negNames.has('may')).toBe(false);
    expect(negNames.has('humph')).toBe(false);
    expect(negNames.has('mercy')).toBe(false);
    expect(negNames.has('florence')).toBe(false);

    const fullChars = discoverCharacters(seg1 + seg2);
    const bill = fullChars.find((c) => allNamesOf(c).has('bill halstead') || allNamesOf(c).has('bill'));
    const eve = fullChars.find((c) => allNamesOf(c).has('eve calder') || allNamesOf(c).has('eve'));
    const will = fullChars.find((c) => allNamesOf(c).has('will tarrant') || allNamesOf(c).has('will'));
    const grace = fullChars.find((c) => allNamesOf(c).has('grace rowan') || allNamesOf(c).has('grace'));
    const may = fullChars.find((c) => allNamesOf(c).has('may kestrel') || allNamesOf(c).has('may'));

    expect(bill).toBeDefined();
    expect(eve).toBeDefined();
    expect(will).toBeDefined();
    expect(grace).toBeDefined();
    expect(may).toBeDefined();
    expect(allNamesOf(bill!).has('bill')).toBe(true);
    expect(allNamesOf(eve!).has('eve')).toBe(true);
    expect(allNamesOf(will!).has('will')).toBe(true);
    expect(allNamesOf(grace!).has('grace')).toBe(true);
    expect(allNamesOf(may!).has('may')).toBe(true);

    // Causal prefix invariance
    for (const pChar of negativeChars) {
      const match = fullChars.find((c) => c.id === pChar.id);
      expect(match).toEqual(pChar);
    }
  });

  it('separates sentence-initial lowercase-seen adverbs from following names without extracting short exclamations', () => {
    const text = [
      'The bell rang once, and the courier went directly to the gate while the crew began to sing.',
      'Once Clara opened the shutter and Clara waved to the courtyard.',
      'Directly Julian crossed the bridge and Julian knocked on the door.',
      '"Sing Ho!" shouted the ferryman. "Sing Ho!" echoed the dockhand.',
    ].join(' ');

    const chars = discoverCharacters(text);
    const names = new Set(chars.flatMap((c) => Array.from(allNamesOf(c))));

    expect(names.has('clara')).toBe(true);
    expect(names.has('julian')).toBe(true);
    expect(names.has('once clara')).toBe(false);
    expect(names.has('directly julian')).toBe(false);
    expect(names.has('ho')).toBe(false);
    expect(names.has('sing ho')).toBe(false);
  });

  it('filters pluralized family surnames across Patterns 1, 3, and 4 while preserving genuine -s surnames', () => {
    const text = [
      'Mr. Harper walked into the parlor and Mr. Harper greeted the host.',
      'Later the Miss Harpers arrived in a carriage, and the two Miss Harpers sat by the hearth.',
      'Everyone spoke of the Harpers, and the young Arthur Harpers joined the dance.',
      'Meanwhile Mr. Vickers replied, "The ledger is ready." Mr. Vickers closed the book.',
      'Mrs. Brooks smiled and Mrs. Brooks poured the coffee.',
      'Dr. Kendricks nodded and Dr. Kendricks checked his watch.',
    ].join(' ');

    const chars = discoverCharacters(text);
    const names = new Set(chars.flatMap((c) => Array.from(allNamesOf(c))));

    expect(names.has('mr. harper')).toBe(true);
    expect(names.has('miss harpers')).toBe(false);
    expect(names.has('harpers')).toBe(false);
    expect(names.has('arthur harpers')).toBe(false);

    expect(names.has('mr. vickers')).toBe(true);
    expect(names.has('mrs. brooks')).toBe(true);
    expect(names.has('dr. kendricks')).toBe(true);
  });

  it('applies spatial-ratio gating to non-speaking titled and given-name clusters and blocks spatial pronoun voting', () => {
    const seg1 = [
      'They stayed in Florence for a month. From Florence she wrote two letters. At Florence her trunk was repaired.',
      'The coach stopped at King Halstead, passed through King Halstead, and rested near King Halstead.',
    ].join(' ');
    const seg2 = [
      ' Meanwhile Dr. Elena Reyes said, "We depart at sunrise."',
      ' Later, in the hall, Captain Orlov arrived and Captain Orlov inspected the chart.',
    ].join('');

    const prefixChars = discoverCharacters(seg1);
    const prefixNames = new Set(prefixChars.flatMap((c) => Array.from(allNamesOf(c))));
    expect(prefixNames.has('florence')).toBe(false);
    expect(prefixNames.has('king halstead')).toBe(false);

    const fullChars = discoverCharacters(seg1 + seg2);
    const fullNames = new Set(fullChars.flatMap((c) => Array.from(allNamesOf(c))));
    expect(fullNames.has('florence')).toBe(false);
    expect(fullNames.has('king halstead')).toBe(false);
    expect(fullNames.has('dr. elena reyes')).toBe(true);
    expect(fullNames.has('captain orlov')).toBe(true);

    // Causal prefix invariance
    for (const pChar of prefixChars) {
      const match = fullChars.find((c) => c.id === pChar.id);
      expect(match).toEqual(pChar);
    }
  });

  it('keeps post-nominal female honorific spouses separate from their husband bare name while preserving causal prefix invariance', () => {
    const seg1 = [
      'Tariq Begum poured tea in the courtyard and Tariq Begum greeted the guests.',
      'Across the verandah, Tariq spoke quietly with the clerk and Tariq signed the ledger.',
    ].join(' ');
    const seg2 = ' Later, Tariq Begum smiled while Tariq departed for the station.';

    const prefixChars = discoverCharacters(seg1);
    expect(prefixChars).toHaveLength(2);
    const prefixBegum = prefixChars.find((c) => allNamesOf(c).has('tariq begum'));
    const prefixHusband = prefixChars.find((c) => c.mainName === 'Tariq');
    expect(prefixBegum).toBeDefined();
    expect(prefixHusband).toBeDefined();
    expect(allNamesOf(prefixBegum!).has('tariq')).toBe(false);
    expect(allNamesOf(prefixHusband!).has('tariq begum')).toBe(false);

    const fullChars = discoverCharacters(seg1 + seg2);
    expect(fullChars).toHaveLength(2);
    const fullBegum = fullChars.find((c) => c.id === prefixBegum!.id);
    const fullHusband = fullChars.find((c) => c.id === prefixHusband!.id);
    expect(fullBegum?.firstAppearanceOffset).toBe(prefixBegum!.firstAppearanceOffset);
    expect(fullHusband?.firstAppearanceOffset).toBe(prefixHusband!.firstAppearanceOffset);
    expect(allNamesOf(fullBegum!).has('tariq')).toBe(false);
  });

  it('keeps younger-sister Miss <Given> <Surname> separate from senior Miss <Surname> in multi-member families while merging sole-surname Miss clusters', () => {
    const familyText = [
      'Mr. Vance stood by the hearth and Mrs. Vance welcomed the visitors.',
      'Mr. Vance and Mrs. Vance spoke with their guests.',
      'Miss Clara Vance entered the parlor and Miss Clara took a chair.',
      'Later, Miss Vance addressed the room and Miss Vance signed the register.',
    ].join(' ');

    const familyChars = discoverCharacters(familyText);
    const clara = familyChars.find((c) => allNamesOf(c).has('miss clara vance'));
    const seniorMiss = familyChars.find((c) => c.mainName === 'Miss Vance');
    expect(clara).toBeDefined();
    expect(seniorMiss).toBeDefined();
    expect(clara!.id).not.toBe(seniorMiss!.id);
    expect(allNamesOf(clara!).has('miss vance')).toBe(false);

    // Negative control: when no other family member shares the surname, Miss <Given> <Surname> and Miss <Surname> still merge.
    const soleText = [
      'Miss Clara Vance arrived at the station and Miss Clara checked her luggage.',
      'Later, Miss Vance boarded the train and Miss Vance waved from the window.',
    ].join(' ');
    const soleChars = discoverCharacters(soleText);
    expect(soleChars).toHaveLength(1);
    expect(allNamesOf(soleChars[0]!).has('miss clara vance')).toBe(true);
    expect(allNamesOf(soleChars[0]!).has('miss vance')).toBe(true);
  });

  it('keeps Minnie and Mary separate and treats Kit as unisex so female Kit does not conflate with male Christopher', () => {
    const text = [
      'Minnie Mercer walked through the garden and Minnie Mercer spoke with the gardener.',
      'Inside the house, Mary set the table and Mary lit the lamps.',
      'Meanwhile Kit Sterling arrived at the studio. Miss Sterling unpacked her easel and Kit sketched the harbor.',
      'Across the square, Christopher Hale waited by the fountain and Christopher read the newspaper.',
    ].join(' ');

    const chars = discoverCharacters(text);
    const minnie = chars.find((c) => allNamesOf(c).has('minnie mercer'));
    const mary = chars.find((c) => c.mainName === 'Mary');
    const kit = chars.find((c) => allNamesOf(c).has('kit sterling'));
    const christopher = chars.find((c) => allNamesOf(c).has('christopher hale'));

    expect(minnie).toBeDefined();
    expect(mary).toBeDefined();
    expect(minnie!.id).not.toBe(mary!.id);
    expect(allNamesOf(minnie!).has('mary')).toBe(false);

    expect(kit).toBeDefined();
    expect(christopher).toBeDefined();
    expect(kit!.id).not.toBe(christopher!.id);
    expect(allNamesOf(kit!).has('christopher')).toBe(false);
  });

  it('rejects collective plural honorifics so they do not create person nodes or conflate with family members', () => {
    const seg1 = [
      'Major Vance inspected the courtyard and Major Vance spoke with the sentry.',
      'Mrs. Vance poured tea in the parlor and Mrs. Vance greeted the visitors.',
      'Miss Mercer arranged the books and Miss Mercer opened the shutters.',
    ].join(' ');
    const seg2 = [
      ' Later, Mesdames Vance arrived by carriage and Mesdames Vance left their cards.',
      ' Meanwhile, Misses Mercer walked along the terrace and Misses Mercer admired the garden.',
      ' Nearby, Messrs. Sterling signed the ledger and Messrs. Sterling departed for London.',
      ' Across the hall, Messieurs Delacroix and Mesdemoiselles Delacroix waited for the coach.',
    ].join('');

    const prefixChars = discoverCharacters(seg1);
    const fullChars = discoverCharacters(seg1 + seg2);

    const allDiscoveredNames = new Set(fullChars.flatMap((c) => Array.from(allNamesOf(c))));
    expect(allDiscoveredNames.has('mesdames vance')).toBe(false);
    expect(allDiscoveredNames.has('misses mercer')).toBe(false);
    expect(allDiscoveredNames.has('messrs. sterling')).toBe(false);
    expect(allDiscoveredNames.has('messrs sterling')).toBe(false);
    expect(allDiscoveredNames.has('messieurs delacroix')).toBe(false);
    expect(allDiscoveredNames.has('mesdemoiselles delacroix')).toBe(false);

    const majorVance = fullChars.find((c) => allNamesOf(c).has('major vance'));
    const mrsVance = fullChars.find((c) => allNamesOf(c).has('mrs. vance'));
    expect(majorVance).toBeDefined();
    expect(mrsVance).toBeDefined();
    expect(majorVance!.id).not.toBe(mrsVance!.id);

    // Causal prefix invariance: appending plural honorific mentions leaves earlier characters unchanged
    for (const pChar of prefixChars) {
      const match = fullChars.find((c) => c.id === pChar.id);
      expect(match).toEqual(pChar);
    }
  });

  it('prevents bare opposite-gender given names from merging into unisex female clusters via diminutives while preserving unisex and male surname matches', () => {
    const seg1 = [
      'Kit Sterling arrived at the studio. Miss Sterling unpacked her easel and Kit sketched the harbor.',
    ].join(' ');
    const seg2 = [
      ' Later, Christopher knocked on the door and Christopher asked for directions.',
      ' Across the street, Mr. Rose greeted his neighbor and Rose opened the gate.',
    ].join('');

    const prefixChars = discoverCharacters(seg1);
    const fullChars = discoverCharacters(seg1 + seg2);

    const kitSterling = fullChars.find((c) => allNamesOf(c).has('kit sterling'));
    const christopher = fullChars.find((c) => c.mainName === 'Christopher');
    expect(kitSterling).toBeDefined();
    expect(christopher).toBeDefined();
    expect(kitSterling!.id).not.toBe(christopher!.id);
    expect(allNamesOf(kitSterling!).has('christopher')).toBe(false);
    expect(allNamesOf(kitSterling!).has('kit')).toBe(true);

    // Negative control: male surname "Rose" still matches "Mr. Rose" in Step 5b
    const mrRose = fullChars.find((c) => allNamesOf(c).has('mr. rose'));
    expect(mrRose).toBeDefined();
    expect(allNamesOf(mrRose!).has('rose')).toBe(true);

    // Negative control: male Mr. Kit Mercer still merges with bare male Christopher
    const maleKitText =
      'Mr. Kit Mercer checked his watch and Kit Mercer opened the ledger. Later, Christopher signed the form.';
    const maleKitChars = discoverCharacters(maleKitText);
    expect(maleKitChars).toHaveLength(1);
    expect(allNamesOf(maleKitChars[0]!).has('christopher')).toBe(true);

    // Causal prefix invariance: earlier female Kit Sterling cluster is unchanged when bare Christopher arrives
    const prefixKit = prefixChars.find((c) => allNamesOf(c).has('kit sterling'));
    expect(prefixKit).toBeDefined();
    expect(kitSterling).toEqual(prefixKit);
  });

  it('prevents Mrs. <HusbandGiven> <Surname> from absorbing her untitled husband <HusbandGiven> <Surname>', () => {
    const text = [
      'Mrs. Julian Mercer hosted the dinner and Mrs. Julian Mercer welcomed every guest.',
      'Across the study, Julian Mercer signed the contract and Julian Mercer locked the desk.',
    ].join(' ');

    const chars = discoverCharacters(text);
    const wife = chars.find((c) => allNamesOf(c).has('mrs. julian mercer'));
    const husband = chars.find((c) => c.mainName === 'Julian Mercer');
    expect(wife).toBeDefined();
    expect(husband).toBeDefined();
    expect(wife!.id).not.toBe(husband!.id);
    expect(allNamesOf(wife!).has('julian mercer')).toBe(false);
  });

  it('suppresses standalone single-word quote exclamations for unknown words while preserving known given names and in-sentence vocatives', () => {
    const seg1 = [
      '"Outrageous!" said Mr. Mercer from the hallway.',
      '"Outrageous!" cried Clara Vance.',
      '"Nonsense!" muttered Dr. Sterling.',
      '"Nonsense!" replied Mr. Mercer.',
    ].join(' ');
    const seg2 = [
      ' "Clara!" called Dr. Sterling from the garden.',
      ' "Listen, Corin, we must leave before dusk," said Clara Vance.',
      ' "Hurry, Corin, the train is boarding," added Dr. Sterling.',
    ].join('');

    const prefixChars = discoverCharacters(seg1);
    const prefixNames = new Set(prefixChars.flatMap((c) => Array.from(allNamesOf(c))));
    expect(prefixNames.has('outrageous')).toBe(false);
    expect(prefixNames.has('nonsense')).toBe(false);

    const fullChars = discoverCharacters(seg1 + seg2);
    const fullNames = new Set(fullChars.flatMap((c) => Array.from(allNamesOf(c))));
    expect(fullNames.has('outrageous')).toBe(false);
    expect(fullNames.has('nonsense')).toBe(false);
    expect(fullNames.has('clara vance')).toBe(true);
    expect(fullNames.has('corin')).toBe(true);

    // Causal prefix invariance
    for (const pChar of prefixChars) {
      const match = fullChars.find((c) => c.id === pChar.id);
      expect(match?.firstAppearanceOffset).toBe(pChar.firstAppearanceOffset);
    }
  });

  it('rejects plural collective nationality/group nouns in single-word and definite-article forms', () => {
    const text = [
      'The Europeans gathered on the terrace and the Europeans watched the harbor.',
      'Several Americans spoke loudly, and Americans filled the dining room.',
      'Meanwhile, Clara Vance greeted Julian Mercer and Julian Mercer thanked Clara Vance.',
    ].join(' ');

    const chars = discoverCharacters(text);
    const names = new Set(chars.flatMap((c) => Array.from(allNamesOf(c))));
    expect(names.has('the europeans')).toBe(false);
    expect(names.has('europeans')).toBe(false);
    expect(names.has('americans')).toBe(false);
    expect(names.has('clara vance')).toBe(true);
    expect(names.has('julian mercer')).toBe(true);
  });

  it('does not create a separate role cluster for an appositive lowercase role preceding a proper name', () => {
    const text = [
      '"The verse is finished," replied the poet Novak.',
      'Novak smiled and Novak spoke quietly to Clara Vance.',
      'Clara Vance nodded and Clara Vance read the first stanza aloud.',
    ].join(' ');

    const chars = discoverCharacters(text);
    const names = new Set(chars.flatMap((c) => Array.from(allNamesOf(c))));
    expect(names.has('the poet')).toBe(false);
    expect(names.has('novak')).toBe(true);
    expect(names.has('clara vance')).toBe(true);
  });

  it('applies stricter spatial-preposition ratio gating to untitled non-given-name clusters', () => {
    const text = [
      'They arrived in Thornbury at noon and stayed at Thornbury until Tuesday.',
      'Thornbury stood above the valley, and Thornbury looked quiet in the rain.',
      'Later, Dr. Sterling left for Thornbury while Dr. Sterling read his notes.',
    ].join(' ');

    const chars = discoverCharacters(text);
    const names = new Set(chars.flatMap((c) => Array.from(allNamesOf(c))));
    expect(names.has('thornbury')).toBe(false);
    expect(names.has('dr. sterling')).toBe(true);
  });

  it('merges definite occupational role clusters linked via post-nominal, direct, copular, and pre-nominal appositives', () => {
    const text = [
      'Mr. Harlan, the chief warden of the lighthouse, checked the lantern.',
      '"Steady now," said the warden.',
      '"The fog is lifting," replied the warden softly.',
      'Mr. Harlan locked the gate before dusk.',
      '',
      'They met the gardener, Mr. Vance, with whom they had spoken earlier.',
      '"Good evening," said the gardener.',
      '"Welcome," answered Mr. Vance.',
      'Later, the gardener examined the ledger.',
      '',
      'At the dock stood Corbin the watchman.',
      '"All clear," called the watchman.',
      'Corbin nodded while the watchman raised the signal.',
      '',
      'Inside the hall, Dr. Novak was the sexton.',
      '"Read this page," said the sexton.',
      'Dr. Novak smiled as the sexton closed the vault.',
    ].join('\n');

    const chars = discoverCharacters(text);

    const harlan = chars.find((c) => allNamesOf(c).has('mr. harlan'));
    expect(harlan).toBeDefined();
    expect(allNamesOf(harlan!).has('the warden')).toBe(true);
    expect(chars.filter((c) => allNamesOf(c).has('the warden'))).toHaveLength(1);

    const vance = chars.find((c) => allNamesOf(c).has('mr. vance'));
    expect(vance).toBeDefined();
    expect(allNamesOf(vance!).has('the gardener')).toBe(true);
    expect(chars.filter((c) => allNamesOf(c).has('the gardener'))).toHaveLength(1);

    const corbin = chars.find((c) => allNamesOf(c).has('corbin'));
    expect(corbin).toBeDefined();
    expect(allNamesOf(corbin!).has('the watchman')).toBe(true);
    expect(chars.filter((c) => allNamesOf(c).has('the watchman'))).toHaveLength(1);

    const novak = chars.find((c) => allNamesOf(c).has('dr. novak'));
    expect(novak).toBeDefined();
    expect(allNamesOf(novak!).has('the sexton')).toBe(true);
    expect(chars.filter((c) => allNamesOf(c).has('the sexton'))).toHaveLength(1);
  });

  it('merges intra-paragraph line-wrapped and non-vocative quoted post-nominal role appositives', () => {
    const text = [
      'Earlier, Mr. Harlan, the\nwarden of the harbor, stood on the pier.',
      '"All ships are accounted for," said the warden.',
      'Mr. Harlan turned back toward the quay.',
      '',
      '"The newcomer is Dr. Novak, the senior gardener at the estate."',
      '"Indeed," said the gardener.',
      'Dr. Novak bowed to the guests.',
    ].join('\n');

    const chars = discoverCharacters(text);

    const harlan = chars.find((c) => allNamesOf(c).has('mr. harlan'));
    expect(harlan).toBeDefined();
    expect(allNamesOf(harlan!).has('the warden')).toBe(true);

    const novak = chars.find((c) => allNamesOf(c).has('dr. novak'));
    expect(novak).toBeDefined();
    expect(allNamesOf(novak!).has('the gardener')).toBe(true);
  });

  it('does not merge role clusters across comma lists, fronted PPs, indefinite predicates, ambiguous links, or strongly distinct interactions', () => {
    const text = [
      // Comma list ("Mr. Harlan, the warden, and Mr. Pike") must not merge Harlan with the warden
      'Mr. Harlan, the warden, and Mr. Pike waited near the pier.',
      '"Wait here," said the warden.',
      'Mr. Harlan nodded to Mr. Pike.',
      '',
      // Fronted prepositional phrase ("On their way to the magistrate, Mr. Vance instructed...") must not merge
      'On their way to the magistrate, Mr. Vance instructed the clerk.',
      '"State your name," said the magistrate.',
      '"Speak clearly," added the magistrate.',
      'Mr. Vance answered calmly.',
      '',
      // Indefinite predicate ("Corbin was a watchman") must not merge with "the watchman"
      'Corbin was a watchman in his youth.',
      '"Who goes there?" called the watchman.',
      'Corbin stepped back.',
      '',
      // Ambiguous role linked to two distinct characters must merge with neither
      'Dr. Novak, the sexton, opened the cabinet.',
      'Later, Clara Sterling, the sexton, locked the door.',
      '"Keep quiet," whispered the sexton.',
      'Dr. Novak left while Clara Sterling waited.',
    ].join('\n');

    const chars = discoverCharacters(text);

    const harlan = chars.find((c) => allNamesOf(c).has('mr. harlan'));
    const warden = chars.find((c) => allNamesOf(c).has('the warden'));
    expect(harlan).toBeDefined();
    expect(warden).toBeDefined();
    expect(harlan!.id).not.toBe(warden!.id);

    const vance = chars.find((c) => allNamesOf(c).has('mr. vance'));
    const magistrate = chars.find((c) => allNamesOf(c).has('the magistrate'));
    expect(vance).toBeDefined();
    expect(magistrate).toBeDefined();
    expect(vance!.id).not.toBe(magistrate!.id);

    const corbin = chars.find((c) => allNamesOf(c).has('corbin'));
    const watchman = chars.find((c) => allNamesOf(c).has('the watchman'));
    expect(corbin).toBeDefined();
    expect(watchman).toBeDefined();
    expect(corbin!.id).not.toBe(watchman!.id);

    const novak = chars.find((c) => allNamesOf(c).has('dr. novak'));
    const clara = chars.find((c) => allNamesOf(c).has('clara sterling'));
    const sexton = chars.find((c) => allNamesOf(c).has('the sexton'));
    expect(novak).toBeDefined();
    expect(clara).toBeDefined();
    expect(sexton).toBeDefined();
    expect(sexton!.id).not.toBe(novak!.id);
    expect(sexton!.id).not.toBe(clara!.id);
  });

  it('preserves strict no-spoiler prefix invariance for role-appositive merging', () => {
    const prefix = [
      '"Keep watch," said the warden.',
      '"All quiet," replied Mr. Harlan.',
      'The warden checked the gate.',
      'Mr. Harlan walked along the wall.',
    ].join('\n');
    const later = '\nLater, Mr. Harlan, the warden, signed the logbook.\n';

    const prefixBefore = discoverCharacters(prefix);
    const prefixWarden = prefixBefore.find((c) => allNamesOf(c).has('the warden'));
    const prefixHarlan = prefixBefore.find((c) => allNamesOf(c).has('mr. harlan'));
    expect(prefixWarden).toBeDefined();
    expect(prefixHarlan).toBeDefined();
    // Before the appositive is read, they remain separate
    expect(prefixWarden!.id).not.toBe(prefixHarlan!.id);

    // After reading the appositive, they merge without altering prefix results
    const full = discoverCharacters(prefix + later);
    const fullHarlan = full.find((c) => allNamesOf(c).has('mr. harlan'));
    expect(fullHarlan).toBeDefined();
    expect(allNamesOf(fullHarlan!).has('the warden')).toBe(true);
    expect(discoverCharacters(prefix)).toEqual(prefixBefore);
  });

  it('requires confirmed matching gender before merging foreign gendered honorifics into untitled or neutral-titled given-name clusters', () => {
    const text = [
      // Unconfirmed-gender given name must not absorb Madame / Monsieur / Signora / Frau
      '"We are early," said Talin Valois at the quay before dusk.',
      'Talin Valois checked the ledger carefully.',
      '"Good evening," said Madame Valois.',
      'Madame Valois stepped into the carriage.',
      '',
      'Dr. Sorin Moreau reviewed the chart.',
      '"Check the compass," said Dr. Sorin Moreau.',
      '"We depart at dawn," replied Monsieur Moreau.',
      'Monsieur Moreau folded the letter.',
      '',
      '"Look at the clock," said Kiran Bellini beside the fountain.',
      'Kiran Bellini glanced at the gate.',
      '"Come inside," called Signora Bellini.',
      'Signora Bellini opened the shutters.',
      '',
      // Confirmed matching gender still merges cleanly
      'Julian Mercer walked through the archway.',
      'Julian Mercer greeted the clerk.',
      '"Everything is ready," said Monsieur Mercer.',
      '',
      // Explicit shared given name still merges even with an unconfirmed-gender given name
      '"Sign here," said Orin Richter on the bridge.',
      'Herr Orin Richter signed the permit.',
    ].join('\n');

    const chars = discoverCharacters(text);

    const talin = chars.find((c) => allNamesOf(c).has('talin valois'));
    const madameValois = chars.find((c) => allNamesOf(c).has('madame valois'));
    expect(talin).toBeDefined();
    expect(madameValois).toBeDefined();
    expect(talin!.id).not.toBe(madameValois!.id);

    const sorin = chars.find((c) => allNamesOf(c).has('dr. sorin moreau'));
    const monsieurMoreau = chars.find((c) => allNamesOf(c).has('monsieur moreau'));
    expect(sorin).toBeDefined();
    expect(monsieurMoreau).toBeDefined();
    expect(sorin!.id).not.toBe(monsieurMoreau!.id);

    const kiran = chars.find((c) => allNamesOf(c).has('kiran bellini'));
    const signoraBellini = chars.find((c) => allNamesOf(c).has('signora bellini'));
    expect(kiran).toBeDefined();
    expect(signoraBellini).toBeDefined();
    expect(kiran!.id).not.toBe(signoraBellini!.id);

    const julian = chars.find((c) => allNamesOf(c).has('julian mercer'));
    expect(julian).toBeDefined();
    expect(allNamesOf(julian!).has('monsieur mercer')).toBe(true);

    const orin = chars.find((c) => allNamesOf(c).has('orin richter'));
    expect(orin).toBeDefined();
    expect(allNamesOf(orin!).has('herr orin richter')).toBe(true);
  });

  it('keeps bare Miss <Surname> separate from a promoted Miss <FirstName> cluster even before another same-surname relative appears', () => {
    const text = [
      'Clara Halstead adjusted her shawl in the conservatory.',
      '"Look at the rain," said Miss Clara.',
      'Clara Halstead smiled at the window.',
      '"We should wait," replied Miss Halstead.',
      'Miss Halstead poured the tea while Miss Clara watched.',
    ].join('\n');

    const chars = discoverCharacters(text);

    const clara = chars.find((c) => allNamesOf(c).has('clara halstead'));
    const missHalstead = chars.find((c) => allNamesOf(c).has('miss halstead'));
    expect(clara).toBeDefined();
    expect(missHalstead).toBeDefined();
    expect(clara!.id).not.toBe(missHalstead!.id);
    expect(allNamesOf(clara!).has('miss clara')).toBe(true);
    expect(allNamesOf(clara!).has('miss halstead')).toBe(false);
  });

  it('preserves strict no-spoiler prefix invariance for foreign honorific and Miss <Surname> guards', () => {
    const prefix = [
      '"We are early," said Talin Valois at the quay.',
      'Talin Valois checked the ledger.',
      '"Good evening," said Madame Valois.',
      'Madame Valois stepped inside.',
      'Clara Halstead adjusted her shawl.',
      '"Look outside," said Miss Clara.',
      '"Wait here," replied Miss Halstead.',
      'Miss Halstead closed the door.',
    ].join('\n');
    const later = [
      '',
      'Later, Mr. Halstead greeted Madame Valois and Talin Valois.',
      'Miss Halstead spoke with Clara Halstead.',
    ].join('\n');

    const before = discoverCharacters(prefix);
    const full = discoverCharacters(prefix + later);
    const after = discoverCharacters(prefix);

    expect(after).toEqual(before);

    const talinBefore = before.find((c) => allNamesOf(c).has('talin valois'));
    const madameBefore = before.find((c) => allNamesOf(c).has('madame valois'));
    expect(talinBefore).toBeDefined();
    expect(madameBefore).toBeDefined();
    expect(talinBefore!.id).not.toBe(madameBefore!.id);

    const claraFull = full.find((c) => allNamesOf(c).has('clara halstead'));
    const missHalsteadFull = full.find((c) => allNamesOf(c).has('miss halstead'));
    expect(claraFull).toBeDefined();
    expect(missHalsteadFull).toBeDefined();
    expect(claraFull!.id).not.toBe(missHalsteadFull!.id);
  });

  it('guards Mr. <Surname> and Miss <Surname> against merging into bare-first-name relatives when a same-gender promoted relative exists', () => {
    const text = [
      // Mr. guard: bare-first-name son + another promoted male relative
      '"Wait for me," said Julian in the hallway.',
      'Julian Mercer carried the satchel.',
      'Julian Mercer checked the timetable.',
      'Thomas Mercer inspected the carriage.',
      'Thomas Mercer spoke to the driver.',
      '"We leave at noon," said Mr. Mercer.',
      'Mr. Mercer folded his coat.',
      '',
      // Positive control for Mr.: sole male with surname still merges
      'Arthur Hale unlocked the study.',
      'Arthur Hale read the letter.',
      'Mrs. Hale poured tea.',
      'Mrs. Hale set down the tray.',
      '"That settles it," said Mr. Hale.',
      '',
      // Miss guard: bare-first-name daughter + another promoted unmarried female relative
      '"Look at the garden," said Clara by the gate.',
      'Clara Vance picked a rose.',
      'Clara Vance walked toward the porch.',
      'Evelyn Vance opened the ledger.',
      'Evelyn Vance signed the receipt.',
      '"Come inside," called Miss Vance.',
      'Miss Vance closed the shutters.',
      '',
      // Positive control for Miss: sole unmarried female with surname still merges
      'Beatrice Sterling painted the mural.',
      'Beatrice Sterling cleaned the brush.',
      'Mr. Sterling admired the canvas.',
      'Mr. Sterling nodded slowly.',
      '"It is finished," said Miss Sterling.',
    ].join('\n');

    const chars = discoverCharacters(text);

    const julian = chars.find((c) => allNamesOf(c).has('julian mercer'));
    const mrMercer = chars.find((c) => allNamesOf(c).has('mr. mercer'));
    expect(julian).toBeDefined();
    expect(mrMercer).toBeDefined();
    expect(julian!.id).not.toBe(mrMercer!.id);

    const arthur = chars.find((c) => allNamesOf(c).has('arthur hale'));
    expect(arthur).toBeDefined();
    expect(allNamesOf(arthur!).has('mr. hale')).toBe(true);

    const clara = chars.find((c) => allNamesOf(c).has('clara vance'));
    const missVance = chars.find((c) => allNamesOf(c).has('miss vance'));
    expect(clara).toBeDefined();
    expect(missVance).toBeDefined();
    expect(clara!.id).not.toBe(missVance!.id);

    const beatrice = chars.find((c) => allNamesOf(c).has('beatrice sterling'));
    expect(beatrice).toBeDefined();
    expect(allNamesOf(beatrice!).has('miss sterling')).toBe(true);
  });

  it('prevents an unpromoted Mrs. <Surname> cluster from absorbing a cross-scene untitled full name', () => {
    const filler = 'The rain tapped steadily against the windowpanes while the clock ticked on. '.repeat(20);
    const prefix = [
      'Mrs. Bramwell stood near the hearth.',
      filler,
      'Hannah Bramwell arranged the books on the shelf.',
      'Hannah Bramwell lit the candle.',
    ].join('\n');
    const prefixChars = discoverCharacters(prefix);
    const hannahPrefix = prefixChars.find((c) => allNamesOf(c).has('hannah bramwell'));
    expect(hannahPrefix).toBeDefined();
    expect(allNamesOf(hannahPrefix!).has('mrs. bramwell')).toBe(false);

    const fullText = [
      prefix,
      'Clara Bramwell opened the window.',
      'Clara Bramwell dusted the mantle.',
      '"Good night," said Mrs. Bramwell from the stairs.',
      'Mrs. Bramwell closed the parlor door.',
    ].join('\n');

    const chars = discoverCharacters(fullText);

    const mrsBramwell = chars.find((c) => allNamesOf(c).has('mrs. bramwell'));
    const hannah = chars.find((c) => allNamesOf(c).has('hannah bramwell'));
    expect(mrsBramwell).toBeDefined();
    expect(hannah).toBeDefined();
    expect(mrsBramwell!.id).not.toBe(hannah!.id);
  });

  it('classifies Sissy as a female diminutive of Cecilia and blocks merges with male-titled relatives', () => {
    const text = [
      '"Wait a moment," said Sissy Bramwell by the fence.',
      'Sissy Bramwell held the basket.',
      'Cecilia Bramwell smiled at the baker.',
      '"Good morning," said Mr. Bramwell.',
      'Mr. Bramwell tipped his hat.',
    ].join('\n');

    const chars = discoverCharacters(text);

    const sissy = chars.find((c) => allNamesOf(c).has('sissy bramwell'));
    const mrBramwell = chars.find((c) => allNamesOf(c).has('mr. bramwell'));
    expect(sissy).toBeDefined();
    expect(mrBramwell).toBeDefined();
    expect(sissy!.id).not.toBe(mrBramwell!.id);
    expect(allNamesOf(sissy!).has('cecilia bramwell')).toBe(true);
  });

  it('preserves strict no-spoiler prefix invariance for Mr., Miss, cross-scene Mrs., and Sissy guards', () => {
    const filler = 'Leaves drifted across the stone courtyard in the autumn breeze. '.repeat(22);
    const prefix = [
      '"Bring the lantern," said Mrs. Bramwell.',
      filler,
      'Hannah Bramwell arranged the books.',
      'Hannah Bramwell lit the candle.',
      '"Wait," said Sissy Bramwell.',
      'Sissy Bramwell smiled.',
      '"Good evening," said Mr. Bramwell.',
      'Mr. Bramwell closed the gate.',
      '"Hold on," said Julian.',
      'Julian Mercer walked inside.',
      'Julian Mercer sat down.',
      'Thomas Mercer followed.',
      'Thomas Mercer spoke quietly.',
      '"Not yet," said Mr. Mercer.',
      'Mr. Mercer looked up.',
    ].join('\n');
    const later = [
      '',
      'Later, Mrs. Bramwell spoke with Hannah Bramwell and Cecilia Bramwell.',
      'Mr. Mercer greeted Julian Mercer and Thomas Mercer.',
    ].join('\n');

    const before = discoverCharacters(prefix);
    const full = discoverCharacters(prefix + later);
    const after = discoverCharacters(prefix);

    expect(after).toEqual(before);

    const sissyFull = full.find((c) => allNamesOf(c).has('sissy bramwell'));
    const mrBramwellFull = full.find((c) => allNamesOf(c).has('mr. bramwell'));
    expect(sissyFull).toBeDefined();
    expect(mrBramwellFull).toBeDefined();
    expect(sissyFull!.id).not.toBe(mrBramwellFull!.id);

    const julianFull = full.find((c) => allNamesOf(c).has('julian mercer'));
    const mrMercerFull = full.find((c) => allNamesOf(c).has('mr. mercer'));
    expect(julianFull).toBeDefined();
    expect(mrMercerFull).toBeDefined();
    expect(julianFull!.id).not.toBe(mrMercerFull!.id);
  });

  it('retains a prior count-1 full name against frequent titled surnames when corroborated by standalone given mentions', () => {
    const corroborated = [
      'Nadia Vance stepped onto the terrace.',
      'Miss Vance checked the lantern. Miss Vance folded the chart. Miss Vance watched the harbor.',
      'Miss Vance adjusted the compass. Miss Vance closed the ledger.',
      'Nadia smiled at the pilot. Nadia locked the gate. Nadia nodded calmly.',
      '"Check the harbor," said Miss Vance.',
    ].join(' ');
    const corroboratedAnalysis = analyzeStory({ text: corroborated });
    expect(corroboratedAnalysis.quotations).toHaveLength(1);
    expect(corroboratedAnalysis.quotations[0]!.speaker).toBe('Nadia Vance');

    // Without standalone given corroboration, a single full-name mention does not override frequent titled surname
    const uncorroborated = [
      'Nadia Vance stepped onto the terrace.',
      'Miss Vance checked the lantern. Miss Vance folded the chart. Miss Vance watched the harbor.',
      'Miss Vance adjusted the compass. Miss Vance closed the ledger.',
      '"Check the harbor," said Miss Vance.',
    ].join(' ');
    const uncorroboratedAnalysis = analyzeStory({ text: uncorroborated });
    expect(uncorroboratedAnalysis.quotations).toHaveLength(1);
    expect(uncorroboratedAnalysis.quotations[0]!.speaker).toBe('Miss Vance');

    // When the titled surname appeared first, a later single full-name mention does not hijack it
    const titledFirst = [
      'Miss Mercer checked the lantern. Miss Mercer folded the chart. Miss Mercer watched the harbor.',
      'Miss Mercer adjusted the compass. Miss Mercer closed the ledger.',
      'Nadia Mercer stepped onto the terrace.',
      'Nadia smiled at the pilot. Nadia locked the gate.',
      '"Check the harbor," said Miss Mercer.',
    ].join(' ');
    const titledFirstAnalysis = analyzeStory({ text: titledFirst });
    expect(titledFirstAnalysis.quotations).toHaveLength(1);
    expect(titledFirstAnalysis.quotations[0]!.speaker).toBe('Miss Mercer');
  });

  it('upgrades a title-corroborated bare surname at two full-name mentions without relaxing single mentions or untitled clusters', () => {
    const titleCorroborated = [
      'Novak checked the barometer. Novak adjusted the lens. Novak read the dial.',
      'Novak noted the wind. Novak marked the chart. Novak closed the log.',
      'Mr. Novak inspected the compass. Mr. Novak wound the clock.',
      'Julian Novak lit the lamp. Julian Novak raised the flag.',
      '"The tide is turning," said Novak.',
    ].join(' ');
    const upgradedAnalysis = analyzeStory({ text: titleCorroborated });
    expect(upgradedAnalysis.quotations).toHaveLength(1);
    expect(upgradedAnalysis.quotations[0]!.speaker).toBe('Julian Novak');

    // Single full-name mention still stays bare surname even with title corroboration
    const singleMention = [
      'Novak checked the barometer. Novak adjusted the lens. Novak read the dial.',
      'Novak noted the wind. Novak marked the chart. Novak closed the log.',
      'Mr. Novak inspected the compass. Mr. Novak wound the clock.',
      'Julian Novak lit the lamp.',
      '"The tide is turning," said Novak.',
    ].join(' ');
    const singleAnalysis = analyzeStory({ text: singleMention });
    expect(singleAnalysis.quotations).toHaveLength(1);
    expect(singleAnalysis.quotations[0]!.speaker).toBe('Novak');

    // Without title corroboration or standalone given mentions, two late full-name mentions stay bare surname
    const untitledLate = [
      'Novak checked the barometer. Novak adjusted the lens. Novak read the dial.',
      'Novak noted the wind. Novak marked the chart. Novak closed the log.',
      'Julian Novak lit the lamp. Julian Novak raised the flag.',
      '"The tide is turning," said Novak.',
    ].join(' ');
    const untitledAnalysis = analyzeStory({ text: untitledLate });
    expect(untitledAnalysis.quotations).toHaveLength(1);
    expect(untitledAnalysis.quotations[0]!.speaker).toBe('Novak');
  });

  it('refreshes causal snapshots when cluster merges change the main name and preserves strict causal prefix invariance', () => {
    const segments = [
      'Nadia Vance arrived at the observatory. ',
      'Miss Vance checked the lantern. Miss Vance folded the chart. Miss Vance watched the harbor. ',
      '"The fog is thick," said Miss Vance. ',
      'Nadia smiled at the pilot. Nadia locked the gate. ',
      '"The harbor is clear," said Miss Vance. ',
      'Novak checked the barometer. Novak adjusted the lens. Novak read the dial. ',
      'Mr. Novak inspected the compass. ',
      '"Hold the helm," said Novak. ',
      'Julian Novak lit the lamp. Julian Novak raised the flag. ',
      '"Full speed ahead," said Novak.',
    ];
    const fullText = segments.join('');
    const fullAnalysis = analyzeStory({ text: fullText });

    let prefixLen = 0;
    for (const seg of segments) {
      prefixLen += seg.length;
      const prefixAnalysis = analyzeStory({ text: fullText.slice(0, prefixLen) });
      for (let i = 0; i < prefixAnalysis.quotations.length; i += 1) {
        expect(fullAnalysis.quotations[i]).toEqual(prefixAnalysis.quotations[i]);
      }
    }

    expect(fullAnalysis.quotations.map((q) => q.speaker)).toEqual([
      'Miss Vance',
      'Nadia Vance',
      'Novak',
      'Julian Novak',
    ]);
  });

  it('refreshes merge snapshots without leaking future merges into earlier quotes', () => {
    const filler = 'Waves rolled gently against the stone breakwater under a pale moon. '.repeat(20);
    const segments = [
      'Mr. Laurent inspected the lighthouse. Mr. Laurent wound the clock. ',
      '"Check the beacon," said Mr. Laurent. ',
      filler,
      'Henri Laurent arrived at the dock. Henri Laurent signed the ledger. Henri Laurent checked the manifest. ',
      '"We depart at dawn," said Mr. Laurent.',
    ];
    const fullText = segments.join('');
    const fullAnalysis = analyzeStory({ text: fullText });

    // Prefix before Henri Laurent appears must match the first quote in full analysis
    const prefixBeforeDrop = segments.slice(0, 2).join('');
    const prefixAnalysis = analyzeStory({ text: prefixBeforeDrop });
    expect(prefixAnalysis.quotations).toHaveLength(1);
    expect(prefixAnalysis.quotations[0]!.speaker).toBe('Mr. Laurent');
    expect(fullAnalysis.quotations[0]).toEqual(prefixAnalysis.quotations[0]);

    // After both clusters merge, the character record retains the full name and final quote is attributed cleanly
    const laurent = fullAnalysis.characters.find((c) => allNamesOf(c).has('henri laurent'));
    expect(laurent).toBeDefined();
    expect(allNamesOf(laurent!).has('mr. laurent')).toBe(true);
    expect(fullAnalysis.quotations[1]!.speaker).toBe('Henri Laurent');
  });

  it('excludes plural family names and pluralized Miss phrases in Pattern 2b while preserving singular -ss titles', () => {
    const text = [
      'Mr. Mercer greeted the guests while Mrs. Mercer poured tea.',
      'Earlier, the Mercers arrived by coach, and the Mercers walked into the hall.',
      'The Mercers waited near the hearth while the Kendalls smiled and the Kendalls departed.',
      'Beside the window stood the Miss Aldridges, and the Miss Aldridges nodded politely.',
      'Meanwhile, the Duchess entered the gallery and the Duchess greeted the Countess.',
      'The Countess bowed to the Princess while the Baroness spoke with the Mistress.',
      'Later, the Princess nodded, the Baroness smiled, and the Mistress replied calmly.',
    ].join(' ');

    const chars = discoverCharacters(text);
    const names = new Set(chars.flatMap((c) => Array.from(allNamesOf(c))));

    expect(names.has('the mercers')).toBe(false);
    expect(names.has('the kendalls')).toBe(false);
    expect(names.has('the miss aldridges')).toBe(false);

    expect(names.has('the duchess')).toBe(true);
    expect(names.has('the countess')).toBe(true);
    expect(names.has('the princess')).toBe(true);
    expect(names.has('the baroness')).toBe(true);
    expect(names.has('the mistress')).toBe(true);
  });

  it('gates non-dialogue bare nouns, untitled multi-word places, spatial known-given names, and bare demographic roles causally', () => {
    const segments = [
      // Non-dialogue spatial bare known-given name ("Florence") and place-prone title ("King Halstead")
      'They stayed in Florence for a week, and Florence remained quiet in winter. ',
      'The coach halted at King Halstead, and King Halstead remained quiet above the valley. ',
      // Non-dialogue untitled multi-word place ("Maple Grove") and 2-mention pronoun-only bare noun ("Ashford")
      'Everyone admired Maple Grove, and Maple Grove bordered the orchard. ',
      'Ashford had his portrait on the wall, and his coat hung in Ashford. ',
      // Non-speaking bare lowercase demographic roles ("the girl", "the gentleman")
      'The girl walked along the pier and the girl paused by the lantern. ',
      'The gentleman stood near the railing and the gentleman turned toward the sea. ',
      // Speaking 1-mention occupational role ("the coachman") and speaking demographic role ("the girl")
      '"The horses are ready," said the coachman. ',
      '"Wait for the tide," replied the girl. ',
      '"The fog is lifting," added the girl.',
    ];

    const fullText = segments.join('');
    const beforeSpeech = segments.slice(0, 6).join('');
    const beforeNames = new Set(
      discoverCharacters(beforeSpeech).flatMap((c) => Array.from(allNamesOf(c))),
    );

    expect(beforeNames.has('florence')).toBe(false);
    expect(beforeNames.has('king halstead')).toBe(false);
    expect(beforeNames.has('maple grove')).toBe(false);
    expect(beforeNames.has('ashford')).toBe(false);
    expect(beforeNames.has('the girl')).toBe(false);
    expect(beforeNames.has('the gentleman')).toBe(false);

    const fullResult = analyzeStory({ text: fullText });
    const fullNames = new Set(
      fullResult.characters.flatMap((c) => Array.from(allNamesOf(c))),
    );
    expect(fullNames.has('the coachman')).toBe(true);
    expect(fullNames.has('the girl')).toBe(true);
    expect(fullNames.has('the gentleman')).toBe(false);
    expect(fullNames.has('florence')).toBe(false);
    expect(fullNames.has('maple grove')).toBe(false);
    expect(fullNames.has('ashford')).toBe(false);

    // Strict causal no-spoiler prefix invariance
    let prefixLen = 0;
    for (const seg of segments) {
      prefixLen += seg.length;
      const prefix = fullText.slice(0, prefixLen);
      const prefixResult = analyzeStory({ text: prefix });
      for (const prefixChar of prefixResult.characters) {
        const fullChar = fullResult.characters.find((c) => c.id === prefixChar.id);
        expect(fullChar).toBeDefined();
        expect(fullChar!.firstAppearanceOffset).toBe(prefixChar.firstAppearanceOffset);
        expect(fullChar!.mentionCount).toBeGreaterThanOrEqual(prefixChar.mentionCount);
      }
      for (let qIdx = 0; qIdx < prefixResult.quotations.length; qIdx += 1) {
        expect(fullResult.quotations[qIdx]).toEqual(prefixResult.quotations[qIdx]);
      }
    }
  });

  it('joins honorific titles across a single intra-paragraph newline while keeping paragraph breaks as hard stops', () => {
    const joinedText = [
      'Mr. Mercer greeted the visitors in the hall and Mr. Mercer opened the ledger.',
      'Beside the hearth, Mrs.\nMercer poured the tea and Mrs.\nMercer smiled warmly.',
      'Mr. Halstead checked the timetable and Mr. Halstead adjusted his spectacles while Miss\nHalstead folded her shawl and Miss\nHalstead spoke softly.',
      'Henry Vance walked through the garden and Henry Vance inspected the latch while Lady\nVance waited by the gate and Lady\nVance nodded calmly.',
      'Across the square, Dr.\nNovak inspected the chart and Dr.\nNovak signed the receipt.',
      'Near the pier, Sir\nHarlan greeted Madame\nValois while Sir\nHarlan and Madame\nValois boarded the ferry.',
      '"We depart at dawn," said the\nCaptain, and the\nCaptain raised the lantern.',
    ].join('\n\n');

    const joinedChars = discoverCharacters(joinedText);

    const mrMercer = joinedChars.find((c) => allNamesOf(c).has('mr. mercer'));
    const mrsMercer = joinedChars.find((c) => allNamesOf(c).has('mrs. mercer'));
    expect(mrMercer).toBeDefined();
    expect(mrsMercer).toBeDefined();
    expect(mrsMercer!.id).not.toBe(mrMercer!.id);
    expect(allNamesOf(mrsMercer!).has('mercer')).toBe(false);

    const mrHalstead = joinedChars.find((c) => allNamesOf(c).has('mr. halstead'));
    const missHalstead = joinedChars.find((c) => allNamesOf(c).has('miss halstead'));
    expect(mrHalstead).toBeDefined();
    expect(missHalstead).toBeDefined();
    expect(missHalstead!.id).not.toBe(mrHalstead!.id);

    const henryVance = joinedChars.find((c) => allNamesOf(c).has('henry vance'));
    const ladyVance = joinedChars.find((c) => allNamesOf(c).has('lady vance'));
    expect(henryVance).toBeDefined();
    expect(ladyVance).toBeDefined();
    expect(ladyVance!.id).not.toBe(henryVance!.id);

    expect(joinedChars.some((c) => allNamesOf(c).has('dr. novak'))).toBe(true);
    expect(joinedChars.some((c) => allNamesOf(c).has('sir harlan'))).toBe(true);
    expect(joinedChars.some((c) => allNamesOf(c).has('madame valois'))).toBe(true);
    expect(joinedChars.some((c) => allNamesOf(c).has('the captain'))).toBe(true);

    // Real paragraph breaks (\n\n, \r\n\r\n, or blank line with spaces) must NOT join title + name
    const paragraphBreakText = [
      'The letter was addressed to Mrs.\n\nMercer waited outside the station.',
      'Another note mentioned Mrs.\r\n\r\nMercer opened the gate.',
      'A third card read Mrs.\n   \nMercer checked his watch.',
    ].join('\n\n');
    const breakChars = discoverCharacters(paragraphBreakText);
    const breakNames = new Set(breakChars.flatMap((c) => Array.from(allNamesOf(c))));
    expect(breakNames.has('mrs. mercer')).toBe(false);
    expect(breakNames.has('mercer')).toBe(true);
  });

  it('prevents female titles from absorbing an earlier unpromoted bare surname before a male relative appears', () => {
    const segments = [
      'The stranger gave her family name as Bramwell in the register. ',
      'Mrs. Bramwell welcomed the guests and Mrs. Bramwell poured the tea. ',
      'Julian Bramwell arrived at the inn, Julian Bramwell greeted his friend, and Julian Bramwell checked the horses. ',
      '"We leave at once," said Bramwell. ',
      '"Take the high road," replied Bramwell.',
    ];
    const fullText = segments.join('');
    const fullResult = analyzeStory({ text: fullText });

    const mrsBramwell = fullResult.characters.find((c) => allNamesOf(c).has('mrs. bramwell'));
    const julianBramwell = fullResult.characters.find((c) => allNamesOf(c).has('julian bramwell'));
    expect(mrsBramwell).toBeDefined();
    expect(julianBramwell).toBeDefined();
    expect(mrsBramwell!.id).not.toBe(julianBramwell!.id);
    expect(allNamesOf(mrsBramwell!).has('bramwell')).toBe(false);
    expect(allNamesOf(julianBramwell!).has('bramwell')).toBe(true);
    expect(fullResult.quotations.map((q) => q.speaker)).toEqual([
      'Julian Bramwell',
      'Julian Bramwell',
    ]);

    // Strict causal prefix invariance
    let prefixLen = 0;
    for (const seg of segments) {
      prefixLen += seg.length;
      const prefixResult = analyzeStory({ text: fullText.slice(0, prefixLen) });
      for (let i = 0; i < prefixResult.quotations.length; i += 1) {
        expect(fullResult.quotations[i]).toEqual(prefixResult.quotations[i]);
      }
    }
  });

  it('keeps an incoming male full name separate from surname-only Mr. <Surname> when Mrs. <Surname> already exists', () => {
    const segments = [
      'Mrs. Mercer welcomed the visitors at the gate and Mrs. Mercer called to Mr. Mercer beside the porch. ',
      'Julian Mercer carried the luggage up the steps. ',
      '"Bring the lantern," said Mr. Mercer. ',
      '"Right away," replied Julian Mercer. ',
      'Mrs. Mercer poured the tea and Julian Mercer opened the ledger. ',
      // Positive control: without a Mrs. <Surname>, Mr. <Surname> + male full name still merge
      'Across the square, Mr. Halstead waited by the clocktower. ',
      'Arthur Halstead checked his watch and Mr. Halstead nodded.',
    ];
    const fullText = segments.join('');
    const fullResult = analyzeStory({ text: fullText });

    const mrsMercer = fullResult.characters.find((c) => allNamesOf(c).has('mrs. mercer'));
    const mrMercer = fullResult.characters.find((c) => allNamesOf(c).has('mr. mercer'));
    const julianMercer = fullResult.characters.find((c) => allNamesOf(c).has('julian mercer'));
    expect(mrsMercer).toBeDefined();
    expect(mrMercer).toBeDefined();
    expect(julianMercer).toBeDefined();
    expect(new Set([mrsMercer!.id, mrMercer!.id, julianMercer!.id]).size).toBe(3);
    expect(allNamesOf(mrMercer!).has('julian mercer')).toBe(false);
    expect(allNamesOf(julianMercer!).has('mr. mercer')).toBe(false);
    expect(fullResult.quotations.map((q) => q.speaker)).toEqual([
      'Mr. Mercer',
      'Julian Mercer',
    ]);

    const halstead = fullResult.characters.find((c) => allNamesOf(c).has('arthur halstead'));
    expect(halstead).toBeDefined();
    expect(allNamesOf(halstead!).has('mr. halstead')).toBe(true);

    // Strict causal prefix invariance
    let prefixLen = 0;
    for (const seg of segments) {
      prefixLen += seg.length;
      const prefixResult = analyzeStory({ text: fullText.slice(0, prefixLen) });
      for (let i = 0; i < prefixResult.quotations.length; i += 1) {
        expect(fullResult.quotations[i]).toEqual(prefixResult.quotations[i]);
      }
    }
  });

  it('keeps Miss <Surname> separate from an existing bare-surname cluster while still merging Miss <GivenName>', () => {
    const segments = [
      'A stranger spoke of Bramwell in the inn, and Bramwell arrived at dawn. ',
      'Miss Bramwell greeted the guests and Miss Bramwell arranged the flowers. ',
      'Julian Bramwell entered the parlor and Julian Bramwell greeted the host. ',
      '"The carriage is ready," cried Bramwell. ',
      '"Wait a moment," replied Miss Bramwell. ',
      // Positive control 1: known female given name + Miss <Given> still merge
      'Clara waited by the window and Miss Clara waved. ',
      // Positive control 2: uncommon single-word name with confirmed female pronoun + Miss <Name> still merge
      'Zora smiled and she lifted her lantern. Zora nodded and she opened the gate. Miss Zora welcomed them inside and Miss Zora offered tea.',
    ];
    const fullText = segments.join('');
    const fullResult = analyzeStory({ text: fullText });

    const missBramwell = fullResult.characters.find((c) => allNamesOf(c).has('miss bramwell'));
    const julianBramwell = fullResult.characters.find((c) => allNamesOf(c).has('julian bramwell'));
    expect(missBramwell).toBeDefined();
    expect(julianBramwell).toBeDefined();
    expect(missBramwell!.id).not.toBe(julianBramwell!.id);
    expect(allNamesOf(missBramwell!).has('bramwell')).toBe(false);
    expect(allNamesOf(julianBramwell!).has('bramwell')).toBe(true);
    expect(fullResult.quotations.map((q) => q.speaker)).toEqual([
      'Bramwell',
      'Miss Bramwell',
    ]);

    const clara = fullResult.characters.find((c) => allNamesOf(c).has('miss clara'));
    expect(clara).toBeDefined();
    expect(allNamesOf(clara!).has('clara')).toBe(true);

    const zora = fullResult.characters.find((c) => allNamesOf(c).has('miss zora'));
    expect(zora).toBeDefined();
    expect(allNamesOf(zora!).has('zora')).toBe(true);

    // Strict causal prefix invariance
    let prefixLen = 0;
    for (const seg of segments) {
      prefixLen += seg.length;
      const prefixResult = analyzeStory({ text: fullText.slice(0, prefixLen) });
      for (let i = 0; i < prefixResult.quotations.length; i += 1) {
        expect(fullResult.quotations[i]).toEqual(prefixResult.quotations[i]);
      }
    }
  });

  it('keeps an incoming bare surname separate from female-titled clusters in a multi-member family while preserving sole-holder fallback', () => {
    const segments = [
      'Mrs. Halstead sat by the hearth and Mrs. Halstead poured the tea. ',
      'Miss Halstead stood near the window and Miss Halstead read the letter aloud. ',
      '"Bring the coats," called Halstead from the hall, and Halstead hurried upstairs. ',
      '"Right away," answered Mrs. Halstead. ',
      // Positive control: sole female surname-holder (housekeeper) still absorbs bare surname
      'In the kitchen, Mrs. Lindholm stirred the kettle and Mrs. Lindholm hummed. ',
      'Lindholm set the tray upon the table.',
    ];
    const fullText = segments.join('');
    const fullResult = analyzeStory({ text: fullText });

    const mrsHalstead = fullResult.characters.find((c) => allNamesOf(c).has('mrs. halstead'));
    const missHalstead = fullResult.characters.find((c) => allNamesOf(c).has('miss halstead'));
    const halstead = fullResult.characters.find(
      (c) =>
        allNamesOf(c).has('halstead') &&
        !allNamesOf(c).has('mrs. halstead') &&
        !allNamesOf(c).has('miss halstead'),
    );
    expect(mrsHalstead).toBeDefined();
    expect(missHalstead).toBeDefined();
    expect(halstead).toBeDefined();
    expect(allNamesOf(mrsHalstead!).has('halstead')).toBe(false);
    expect(allNamesOf(missHalstead!).has('halstead')).toBe(false);
    expect(fullResult.quotations.map((q) => q.speaker)).toEqual([
      'Halstead',
      'Mrs. Halstead',
    ]);

    const mrsLindholm = fullResult.characters.find((c) => allNamesOf(c).has('mrs. lindholm'));
    expect(mrsLindholm).toBeDefined();
    expect(allNamesOf(mrsLindholm!).has('lindholm')).toBe(true);

    // Strict causal prefix invariance
    let prefixLen = 0;
    for (const seg of segments) {
      prefixLen += seg.length;
      const prefixResult = analyzeStory({ text: fullText.slice(0, prefixLen) });
      for (let i = 0; i < prefixResult.quotations.length; i += 1) {
        expect(fullResult.quotations[i]).toEqual(prefixResult.quotations[i]);
      }
    }
  });

  it('prevents female full names from absorbing unpromoted bare surnames while allowing male full names to merge', () => {
    const segments = [
      'The clerk spoke briefly with Bramwell near the stage door. ',
      'Miss Josephine Bramwell entered the tent and Miss Josephine Bramwell bowed to the crowd. ',
      'Later, Josephine laughed at the rehearsal. ',
      'Mr. Bramwell greeted the visitors and Mr. Bramwell checked the tickets. ',
      '"Step inside," called Mr. Bramwell. ',
      '"Right away," replied Miss Josephine Bramwell. ',
      // Positive control: unpromoted bare surname still merges with a male full name
      'Down the lane, Halstead paused by the gate. ',
      'Julian Halstead unlocked the door and Julian Halstead lit the lantern.',
    ];
    const fullText = segments.join('');
    const fullResult = analyzeStory({ text: fullText });

    const missJosephine = fullResult.characters.find((c) =>
      allNamesOf(c).has('miss josephine bramwell'),
    );
    const mrBramwell = fullResult.characters.find((c) => allNamesOf(c).has('mr. bramwell'));
    expect(missJosephine).toBeDefined();
    expect(mrBramwell).toBeDefined();
    expect(missJosephine!.id).not.toBe(mrBramwell!.id);
    expect(allNamesOf(missJosephine!).has('bramwell')).toBe(false);
    expect(allNamesOf(mrBramwell!).has('bramwell')).toBe(true);
    expect(fullResult.quotations.map((q) => q.speaker)).toEqual([
      'Mr. Bramwell',
      'Miss Josephine Bramwell',
    ]);

    const julianHalstead = fullResult.characters.find((c) =>
      allNamesOf(c).has('julian halstead'),
    );
    expect(julianHalstead).toBeDefined();
    expect(allNamesOf(julianHalstead!).has('halstead')).toBe(true);

    // Strict causal prefix invariance
    let prefixLen = 0;
    for (const seg of segments) {
      prefixLen += seg.length;
      const prefixResult = analyzeStory({ text: fullText.slice(0, prefixLen) });
      for (let i = 0; i < prefixResult.quotations.length; i += 1) {
        expect(fullResult.quotations[i]).toEqual(prefixResult.quotations[i]);
      }
    }
  });

  it('keeps Mr. <Surname> separate from a bare-given-introduced untitled son when Mrs. <Surname> is promoted', () => {
    const segments = [
      'Mrs. Calder sat in the parlor and Mrs. Calder stitched a hem. ',
      'Frederic ran up the stairs and Frederic tossed his coat onto a chair. ',
      'Frederic Calder opened the window and Frederic Calder looked at the rain. ',
      'Mr. Calder arrived from the harbor and Mr. Calder hung up his hat. ',
      '"Dinner is early," said Mr. Calder. ',
      '"I am ready," answered Frederic Calder. ',
      // Positive control: a male character introduced by full name (not bare given name)
      // still merges with Mr. <Surname> even when Mrs. <Surname> exists
      'Across the square, Mrs. Lindholm poured tea and Mrs. Lindholm smiled. ',
      'Arthur Lindholm entered the room and Arthur Lindholm greeted the guests. ',
      'Mr. Lindholm sat by the hearth.',
    ];
    const fullText = segments.join('');
    const fullResult = analyzeStory({ text: fullText });

    const frederic = fullResult.characters.find((c) => allNamesOf(c).has('frederic calder'));
    const mrCalder = fullResult.characters.find((c) => allNamesOf(c).has('mr. calder'));
    const mrsCalder = fullResult.characters.find((c) => allNamesOf(c).has('mrs. calder'));
    expect(frederic).toBeDefined();
    expect(mrCalder).toBeDefined();
    expect(mrsCalder).toBeDefined();
    expect(frederic!.id).not.toBe(mrCalder!.id);
    expect(mrCalder!.id).not.toBe(mrsCalder!.id);
    expect(allNamesOf(frederic!).has('mr. calder')).toBe(false);
    expect(fullResult.quotations.map((q) => q.speaker)).toEqual([
      'Mr. Calder',
      'Frederic Calder',
    ]);

    const arthur = fullResult.characters.find((c) => allNamesOf(c).has('arthur lindholm'));
    expect(arthur).toBeDefined();
    expect(allNamesOf(arthur!).has('mr. lindholm')).toBe(true);

    // Strict causal prefix invariance
    let prefixLen = 0;
    for (const seg of segments) {
      prefixLen += seg.length;
      const prefixResult = analyzeStory({ text: fullText.slice(0, prefixLen) });
      for (let i = 0; i < prefixResult.quotations.length; i += 1) {
        expect(fullResult.quotations[i]).toEqual(prefixResult.quotations[i]);
      }
    }
  });

  it('promotes recurring open-vocabulary lowercase speech-verb role speakers at >= 3 mentions while excluding demographics, epithets, non-persons, and pre-nominal adjectives', () => {
    const segments = [
      'Clara Vance walked down to the pier and Clara Vance called across the water. ',
      '"Is the crossing open?" asked Clara Vance. ',
      '"Mind the tide," said the ferryman, steadying the oar. ',
      'The ferryman replied, "We leave at noon." ',
      '"Thank you," said Clara Vance. ',
      '"Step aboard quickly," cried the ferryman. ',
      // Negative control 1: fewer than 3 speech-verb mentions does not promote
      '"The gears are loose," said the clockmaker. ',
      'The clockmaker muttered, "Give me an hour." ',
      // Negative control 2: demographic and epithet nouns do not promote even with 3+ speech verbs
      '"Wait for me," said the lad. ',
      '"I am coming," cried the lad. ',
      'The lad replied, "Right away." ',
      '"Never mind," said the rascal. ',
      '"Watch out," shouted the rascal. ',
      'The rascal snapped, "Leave it alone." ',
      // Negative control 3: non-person nouns and pre-nominal adjectives do not extract
      '"Listen," whispered the wind. ',
      '"Hush," whispered the wind. ',
      '"Cold," whispered the wind. ',
      '"Move along," said the irritable old man. ',
      '"Move along," cried the irritable old man. ',
      '"Move along," shouted the irritable old man.',
    ];
    const fullText = segments.join('');
    const fullResult = analyzeStory({ text: fullText });

    const ferryman = fullResult.characters.find((c) => allNamesOf(c).has('the ferryman'));
    expect(ferryman).toBeDefined();
    expect(ferryman!.mainName).toBe('the ferryman');

    // Negative controls must not be promoted
    expect(fullResult.characters.some((c) => allNamesOf(c).has('the clockmaker'))).toBe(false);
    expect(fullResult.characters.some((c) => allNamesOf(c).has('the lad'))).toBe(false);
    expect(fullResult.characters.some((c) => allNamesOf(c).has('the rascal'))).toBe(false);
    expect(fullResult.characters.some((c) => allNamesOf(c).has('the wind'))).toBe(false);
    expect(fullResult.characters.some((c) => allNamesOf(c).has('the irritable'))).toBe(false);

    // Dialogue attribution once promoted (3rd mention)
    const ferrymanQuotes = fullResult.quotations.filter((q) => q.speaker === 'the ferryman');
    expect(ferrymanQuotes.length).toBeGreaterThanOrEqual(1);

    // Strict causal prefix invariance
    let prefixLen = 0;
    for (const seg of segments) {
      prefixLen += seg.length;
      const prefixResult = analyzeStory({ text: fullText.slice(0, prefixLen) });
      for (let i = 0; i < prefixResult.quotations.length; i += 1) {
        expect(fullResult.quotations[i]).toEqual(prefixResult.quotations[i]);
      }
    }
  });
});
