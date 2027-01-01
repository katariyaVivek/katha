import { describe, expect, it } from 'vitest';
import { analyzeCharactersPass } from '../src/analysis/characters.ts';
import {
  analyzeStory,
  buildTurnBasedTalksToEdges,
  extractCharacterRelations,
  extractQuotations,
} from '../src/analysis/index.ts';
import { attributeQuotationsWithPairs } from '../src/analysis/quotations.ts';
import type { CharacterRelation, DiscoveredCharacter } from '../src/analysis/index.ts';

function findCharByName(
  characters: readonly DiscoveredCharacter[],
  needle: string,
): DiscoveredCharacter | undefined {
  const target = needle.toLowerCase();
  return characters.find((c) =>
    [c.mainName, ...c.aliases].some((name) => name.toLowerCase() === target),
  );
}

function findRelation(
  relations: readonly CharacterRelation[] | undefined,
  sourceId: string,
  targetId: string,
  kind: CharacterRelation['kind'],
  label?: string,
): CharacterRelation | undefined {
  return (relations ?? []).find(
    (r) =>
      r.sourceCharacterId === sourceId &&
      r.targetCharacterId === targetId &&
      r.kind === kind &&
      (label === undefined || r.label === label),
  );
}

describe('src/analysis/relations.ts character relation extraction', () => {
  it('derives talks-to relations from attributed quotations, vocatives, and turn-taking', () => {
    const text = [
      'Dr. Elena Reyes and Inspector Hale sat across the oak table.',
      'Elena Reyes opened the ledger while Inspector Hale sharpened his pencil.',
      '',
      '"Have you read the log, Inspector Hale?" asked Elena.',
      '',
      '"Every line of it."',
      '',
      '"What do you make of the tide chart, Hale?" said Elena.',
      '',
      '"It is a forgery, Elena," replied Inspector Hale.',
    ].join('\n');

    const result = analyzeStory({ text });
    const elena = findCharByName(result.characters, 'dr. elena reyes');
    const hale = findCharByName(result.characters, 'inspector hale');
    expect(elena).toBeDefined();
    expect(hale).toBeDefined();

    const elenaToHale = findRelation(result.relations, elena!.id, hale!.id, 'talks-to');
    const haleToElena = findRelation(result.relations, hale!.id, elena!.id, 'talks-to');
    expect(elenaToHale).toBeDefined();
    expect(haleToElena).toBeDefined();
    expect(elenaToHale!.label).toBe('talks with');
    expect(elenaToHale!.count).toBeGreaterThanOrEqual(3);
    expect(elenaToHale!.evidenceOffset).toBeGreaterThanOrEqual(0);
    expect(elenaToHale!.evidenceOffset).toBeLessThan(text.length);
  });

  it('resolves pronoun addressees, reply verbs, and pre-quote addressees into talks-to relations', () => {
    const text = [
      'Clara Vance and Julian Novak stood on the quiet pier.',
      'Clara Vance folded the chart while Julian Novak watched the harbor lights.',
      '',
      '"The lantern is fading," Clara Vance said to him.',
      '',
      '"We have time," replied Julian Novak.',
      '',
      'Clara Vance turned to Julian Novak. "Then let us hurry," she said.',
      '',
      'Later, Captain Orlov arrived beside Dr. Elena Reyes at the quay.',
      'Dr. Elena Reyes checked the compass while Captain Orlov asked her, "Is the boat moored?"',
    ].join('\n');

    const result = analyzeStory({ text });
    const clara = findCharByName(result.characters, 'clara vance');
    const julian = findCharByName(result.characters, 'julian novak');
    const orlov = findCharByName(result.characters, 'captain orlov');
    const elena = findCharByName(result.characters, 'dr. elena reyes');
    expect(clara).toBeDefined();
    expect(julian).toBeDefined();
    expect(orlov).toBeDefined();
    expect(elena).toBeDefined();

    const claraJulian = findRelation(result.relations, clara!.id, julian!.id, 'talks-to');
    expect(claraJulian).toBeDefined();
    // Covers: "said to him" (pronoun), "replied Julian Novak" (reply verb), and "turned to Julian Novak" (pre-quote)
    expect(claraJulian!.count).toBeGreaterThanOrEqual(3);

    // "Captain Orlov asked her" resolves "her" to Dr. Elena Reyes
    const orlovElena = findRelation(result.relations, orlov!.id, elena!.id, 'talks-to');
    expect(orlovElena).toBeDefined();
    expect(orlovElena!.count).toBeGreaterThanOrEqual(1);
  });

  it('derives appears-with relations from paragraph co-mentions', () => {
    const text = [
      'Clara Vance walked along the pier with Julian Novak before sunrise.',
      'Captain Orlov stood alone on the distant lighthouse steps.',
      'Later, Clara Vance handed Julian Novak a brass compass near the dock.',
      'Captain Orlov checked the lantern oil by himself.',
    ].join('\n');

    const result = analyzeStory({ text });
    const clara = findCharByName(result.characters, 'clara vance');
    const julian = findCharByName(result.characters, 'julian novak');
    const orlov = findCharByName(result.characters, 'captain orlov');
    expect(clara).toBeDefined();
    expect(julian).toBeDefined();
    expect(orlov).toBeDefined();

    const claraJulian = findRelation(result.relations, clara!.id, julian!.id, 'appears-with');
    expect(claraJulian).toBeDefined();
    // Paragraph 1 mentions Clara Vance and Julian Novak for the first time (unpromoted);
    // paragraph 3 promotes both, so only paragraph 3 emits a causal appears-with relation.
    expect(claraJulian!.count).toBe(1);
    const secondParaStart = text.indexOf('Later, Clara Vance');
    expect(claraJulian!.evidenceOffset).toBeGreaterThanOrEqual(secondParaStart);

    // Captain Orlov never shared a paragraph with Clara or Julian
    expect(findRelation(result.relations, clara!.id, orlov!.id, 'appears-with')).toBeUndefined();
    expect(findRelation(result.relations, julian!.id, orlov!.id, 'appears-with')).toBeUndefined();
  });

  it('extracts explicit kinship and role relations from possessive, pronoun, and of-phrases', () => {
    const text = [
      'Mr. Vance, Miss Clara Vance, Thomas Mercer, Abigail Sterling, Julian Novak, and Captain Orlov gathered in the hall.',
      "Mr. Vance's daughter, Miss Clara Vance, greeted the guests in the hall.",
      'Mr. Vance smiled warmly while Miss Clara Vance poured the tea.',
      'Thomas Mercer arrived with his sister, Abigail Sterling.',
      'Abigail Sterling spoke with her husband, Julian Novak.',
      'Thomas Mercer thanked Julian Novak, the old friend of Captain Orlov.',
      'Captain Orlov nodded to Julian Novak across the parlor.',
    ].join('\n');

    const result = analyzeStory({ text });
    const mrVance = findCharByName(result.characters, 'mr. vance');
    const clara = findCharByName(result.characters, 'miss clara vance');
    const thomas = findCharByName(result.characters, 'thomas mercer');
    const abigail = findCharByName(result.characters, 'abigail sterling');
    const julian = findCharByName(result.characters, 'julian novak');
    const orlov = findCharByName(result.characters, 'captain orlov');

    expect(mrVance).toBeDefined();
    expect(clara).toBeDefined();
    expect(thomas).toBeDefined();
    expect(abigail).toBeDefined();
    expect(julian).toBeDefined();
    expect(orlov).toBeDefined();

    // Possessive appositive: "Mr. Vance's daughter, Clara Vance"
    expect(findRelation(result.relations, clara!.id, mrVance!.id, 'explicit', 'daughter of')).toBeDefined();
    expect(findRelation(result.relations, mrVance!.id, clara!.id, 'explicit', 'father of')).toBeDefined();

    // Possessive pronoun (his): "Thomas Mercer arrived with his sister, Abigail Sterling"
    expect(findRelation(result.relations, abigail!.id, thomas!.id, 'explicit', 'sister of')).toBeDefined();
    expect(findRelation(result.relations, thomas!.id, abigail!.id, 'explicit', 'brother of')).toBeDefined();

    // Possessive pronoun (her): "Abigail Sterling spoke with her husband, Julian Novak"
    expect(findRelation(result.relations, julian!.id, abigail!.id, 'explicit', 'husband of')).toBeDefined();
    expect(findRelation(result.relations, abigail!.id, julian!.id, 'explicit', 'wife of')).toBeDefined();

    // Of-phrase: "Julian Novak, the old friend of Captain Orlov"
    expect(findRelation(result.relations, julian!.id, orlov!.id, 'explicit', 'friend of')).toBeDefined();
    expect(findRelation(result.relations, orlov!.id, julian!.id, 'explicit', 'friend of')).toBeDefined();
  });

  it('carries addressees across multi-turn exchanges, resolves second-person you against scene partner, and skips anonymous demographic talks-to edges', () => {
    const text = [
      'Clara Vance and Julian Novak sat in the study.',
      '"Did you bring the map?" asked Clara Vance.',
      '"I left it on the desk," said Julian Novak.',
      '"You always forget it," replied Clara Vance.',
      'Meanwhile, an old man walked past the window.',
      '"Good evening, Clara," said the old man.',
      '"Good evening," said Clara Vance.',
    ].join('\n\n');

    const result = analyzeStory({ text });
    const clara = findCharByName(result.characters, 'clara vance');
    const julian = findCharByName(result.characters, 'julian novak');
    expect(clara).toBeDefined();
    expect(julian).toBeDefined();

    // Clara <-> Julian talks-to relation is derived across the multi-turn exchange
    const claraToJulian = findRelation(result.relations, clara!.id, julian!.id, 'talks-to');
    expect(claraToJulian).toBeDefined();
    expect(claraToJulian!.count).toBeGreaterThanOrEqual(2);

    // At least one quotation carries resolved addressee fields
    expect(
      result.quotations.some(
        (q) =>
          (q.characterId === clara!.id && q.addresseeCharacterId === julian!.id) ||
          (q.characterId === julian!.id && q.addresseeCharacterId === clara!.id),
      ),
    ).toBe(true);

    // Anonymous demographic role phrase ("the old man") is filtered out of talks-to edges
    const oldMan = findCharByName(result.characters, 'the old man');
    if (oldMan) {
      expect(findRelation(result.relations, oldMan.id, clara!.id, 'talks-to')).toBeUndefined();
      expect(findRelation(result.relations, clara!.id, oldMan.id, 'talks-to')).toBeUndefined();
    }
  });

  it('captures corroborated multi-participant same-scene co-speakers and resets across scene breaks', () => {
    const text = [
      'Clara Vance, Julian Novak, and Captain Orlov gathered in the chartroom.',
      'Clara Vance spread the map while Julian Novak and Captain Orlov studied the coast.',
      '',
      '"The shoals shifted this winter," said Clara Vance.',
      '"We should skirt the outer reef," said Julian Novak.',
      '"Our draught is too deep for that channel," said Captain Orlov.',
      '"Then we wait for high water," said Clara Vance.',
      '"Agreed, the tide rises at dusk," said Julian Novak.',
      '"I will ready the lantern crew," said Captain Orlov.',
      '',
      'CHAPTER TWO.',
      '',
      'Dr. Elena Reyes inspected the barometer alone on the upper deck.',
      'Dr. Elena Reyes tapped the glass twice.',
      '"The pressure is falling," said Dr. Elena Reyes.',
    ].join('\n');

    const result = analyzeStory({ text });
    const clara = findCharByName(result.characters, 'clara vance');
    const julian = findCharByName(result.characters, 'julian novak');
    const orlov = findCharByName(result.characters, 'captain orlov');
    const elena = findCharByName(result.characters, 'dr. elena reyes');
    expect(clara).toBeDefined();
    expect(julian).toBeDefined();
    expect(orlov).toBeDefined();
    expect(elena).toBeDefined();

    // Clara and Captain Orlov never spoke on adjacent turns, yet co-spoke twice in the same scene
    expect(findRelation(result.relations, clara!.id, orlov!.id, 'talks-to')).toBeDefined();
    expect(findRelation(result.relations, orlov!.id, clara!.id, 'talks-to')).toBeDefined();

    // Scene break isolates Dr. Elena Reyes from the Chapter One chartroom speakers
    expect(findRelation(result.relations, clara!.id, elena!.id, 'talks-to')).toBeUndefined();
    expect(findRelation(result.relations, orlov!.id, elena!.id, 'talks-to')).toBeUndefined();
  });

  it('does not turn motion prepositions to non-speaking places into talks-to edges', () => {
    const text = [
      'Clara Vance traveled to Ravenmoor before winter.',
      'Ravenmoor stood quiet under the fog while Clara Vance walked to Ravenmoor.',
      '"The roads are clear," said Clara Vance as she walked to Ravenmoor.',
      '"We can stay until spring," said Clara Vance after she arrived at Ravenmoor.',
    ].join('\n');

    const result = analyzeStory({ text });
    const clara = findCharByName(result.characters, 'clara vance');
    const ravenmoor = findCharByName(result.characters, 'ravenmoor');
    expect(clara).toBeDefined();
    if (ravenmoor) {
      expect(findRelation(result.relations, clara!.id, ravenmoor.id, 'talks-to')).toBeUndefined();
    }
  });

  it('requires non-direct talks-to endpoints to be causally verified explicit speakers while keeping direct-explicit addressees', () => {
    const text = [
      'Clara Vance walked past Ravenmoor before dusk.',
      'Ravenmoor rose above the harbor while Clara Vance checked the quay.',
      '"Good evening, Ravenmoor," said Clara Vance.',
      '',
      '"Good evening."',
      '',
      'Later, Clara Vance spoke beside Julian Novak at the gate.',
      'Clara Vance turned to Julian Novak. "Wait by the lantern," said Clara Vance.',
    ].join('\n');

    const result = analyzeStory({ text });
    const clara = findCharByName(result.characters, 'clara vance');
    const julian = findCharByName(result.characters, 'julian novak');
    const ravenmoor = findCharByName(result.characters, 'ravenmoor');
    expect(clara).toBeDefined();
    expect(julian).toBeDefined();

    // Direct-explicit addressee ("turned to Julian Novak") emits talks-to even before Julian speaks
    expect(findRelation(result.relations, clara!.id, julian!.id, 'talks-to')).toBeDefined();

    // Non-direct vocative/turn-taking with a non-explicitly-speaking place ("Ravenmoor") is filtered out
    if (ravenmoor) {
      expect(findRelation(result.relations, clara!.id, ravenmoor.id, 'talks-to')).toBeUndefined();
    }
  });

  it('captures same-scene explicit multi-participant co-speakers on a single round and includes confirmed first-person narrators', () => {
    const text = [
      'My name is Arthur Pendelton, and I arrived at the pier with Clara Vance and Captain Orlov.',
      'Arthur Pendelton checked the manifest while Clara Vance and Captain Orlov waited.',
      '',
      '"The harbor fog is lifting," said Clara Vance.',
      '',
      '"We should board at once," said I.',
      '',
      '"Cast off the bow line," said Captain Orlov.',
    ].join('\n');

    const result = analyzeStory({ text });
    const arthur = findCharByName(result.characters, 'arthur pendelton');
    const clara = findCharByName(result.characters, 'clara vance');
    const orlov = findCharByName(result.characters, 'captain orlov');
    expect(arthur).toBeDefined();
    expect(clara).toBeDefined();
    expect(orlov).toBeDefined();

    // Confirmed first-person narrator ("said I") and both explicit co-speakers form talks-to edges
    expect(findRelation(result.relations, arthur!.id, clara!.id, 'talks-to')).toBeDefined();
    expect(findRelation(result.relations, arthur!.id, orlov!.id, 'talks-to')).toBeDefined();
    expect(findRelation(result.relations, clara!.id, orlov!.id, 'talks-to')).toBeDefined();
  });

  it('extracts licensed with/of speech-verb addressees and filters saint/short-fragment talks-to endpoints', () => {
    const text = [
      'Clara Vance, Julian Novak, and Dr. Elena Reyes stood near the cathedral of St. Jude.',
      'St. Jude overlooked the square while Dr. Elena Reyes checked the timetable and Clara Vance spoke with Julian Novak.',
      '"We should leave before dusk," said Clara Vance, speaking with Julian Novak.',
      'Clara Vance asked of Dr. Elena Reyes, "Will the ferry run?"',
      '"The bells of St. Jude are loud," said St. Jude.',
      '"Indeed they are," replied Clara Vance.',
    ].join('\n');

    const result = analyzeStory({ text });
    const clara = findCharByName(result.characters, 'clara vance');
    const julian = findCharByName(result.characters, 'julian novak');
    const elena = findCharByName(result.characters, 'dr. elena reyes');
    const stJude = findCharByName(result.characters, 'st. jude');
    expect(clara).toBeDefined();
    expect(julian).toBeDefined();
    expect(elena).toBeDefined();

    // Licensed "speaking with Julian Novak" and "asked of Dr. Elena Reyes" emit direct-explicit talks-to edges
    expect(findRelation(result.relations, clara!.id, julian!.id, 'talks-to')).toBeDefined();
    expect(findRelation(result.relations, clara!.id, elena!.id, 'talks-to')).toBeDefined();

    // "St. Jude" is filtered out of talks-to edges
    if (stJude) {
      expect(findRelation(result.relations, clara!.id, stJude.id, 'talks-to')).toBeUndefined();
    }
  });

  it('preserves multi-participant scene co-speaking across a moderate intra-scene narrative gap', () => {
    const narrativeBridge =
      'The harbor fog rolled slowly past the stone breakwater while lanterns flickered along the timber pilings. '.repeat(
        15,
      );
    const text = [
      'Clara Vance and Captain Orlov inspected the rigging together.',
      'Clara Vance checked the manifest while Captain Orlov watched the tide.',
      '',
      '"The wind is shifting south," said Clara Vance.',
      '',
      narrativeBridge,
      '',
      '"Then we weigh anchor at dawn," said Captain Orlov.',
    ].join('\n');

    // Bridge is > 1200 chars (breaks immediate turn-taking) and < 2500 chars (same scene)
    expect(narrativeBridge.length).toBeGreaterThan(1200);
    expect(narrativeBridge.length).toBeLessThan(2500);

    const result = analyzeStory({ text });
    const clara = findCharByName(result.characters, 'clara vance');
    const orlov = findCharByName(result.characters, 'captain orlov');
    expect(clara).toBeDefined();
    expect(orlov).toBeDefined();

    expect(findRelation(result.relations, clara!.id, orlov!.id, 'talks-to')).toBeDefined();
  });

  it('corroborates repeated dialogue-paragraph narration co-presence between verified speakers', () => {
    const text = [
      'Clara Vance and Inspector Hale worked side by side in the archive.',
      'Clara Vance sorted the ledgers while Inspector Hale examined the seals.',
      '',
      'Inspector Hale placed a brass weight on the map. "The ink is fresh," said Clara Vance.',
      '',
      'CHAPTER TWO.',
      '',
      'Inspector Hale unlocked the cedar cabinet. "These dates do not match," said Clara Vance.',
      '',
      'CHAPTER THREE.',
      '',
      'Inspector Hale pointed to the margin. "Then someone altered the ledger," said Clara Vance.',
      '',
      'CHAPTER FOUR.',
      '',
      '"I will draft the warrant tonight," said Inspector Hale.',
    ].join('\n');

    const result = analyzeStory({ text });
    const clara = findCharByName(result.characters, 'clara vance');
    const hale = findCharByName(result.characters, 'inspector hale');
    expect(clara).toBeDefined();
    expect(hale).toBeDefined();

    // Clara and Inspector Hale never co-spoke in the same chapter, yet Inspector Hale
    // appeared in the narration of 3 of Clara's speaking paragraphs and is a verified speaker.
    expect(findRelation(result.relations, clara!.id, hale!.id, 'talks-to')).toBeDefined();
  });

  it('filters anonymous demonyms and adjective-modified anonymous lords from talks-to edges without spoilers', () => {
    const prefix = [
      'Clara Vance met the young lord and the Englishman in the station hall.',
      'The young lord checked his watch while the Englishman folded his paper.',
      '"Is the northern train delayed?" asked Clara Vance.',
      '"By half an hour," replied the Englishman.',
      '"We can wait in the lounge," said the young lord.',
    ].join('\n');

    const result = analyzeStory({ text: prefix });
    const clara = findCharByName(result.characters, 'clara vance');
    expect(clara).toBeDefined();

    const englishman = findCharByName(result.characters, 'the englishman');
    const youngLord = findCharByName(result.characters, 'the young lord');
    if (englishman) {
      expect(findRelation(result.relations, clara!.id, englishman.id, 'talks-to')).toBeUndefined();
    }
    if (youngLord) {
      expect(findRelation(result.relations, clara!.id, youngLord.id, 'talks-to')).toBeUndefined();
    }
  });

  it('is strictly deterministic across repeated invocations', () => {
    const text = [
      "Mr. Vance's daughter Clara Vance met Julian Novak at the harbor.",
      '"Good morning, Julian," said Clara Vance.',
      '"Good morning, Clara," replied Julian Novak while Mr. Vance watched.',
    ].join('\n');

    const first = analyzeStory({ text });
    const second = analyzeStory({ text });
    expect(second.relations).toEqual(first.relations);
    expect((first.relations ?? []).length).toBeGreaterThan(0);
  });
});

describe('no-spoiler property for character relations', () => {
  const storySegments = [
    'Chapter One.\n\n',
    "Mr. Vance's daughter, Clara Vance, waited beside the harbor gate with Julian Novak.\n",
    'Mr. Vance checked his pocket watch while Clara Vance spoke with her friend Julian Novak.\n',
    '"The tide is turning, Julian," said Clara Vance.\n',
    '"Then we should board now, Clara," replied Julian Novak.\n\n',
    'Chapter Two.\n\n',
    'The next morning, Captain Orlov arrived with his sister, Elena Reyes.\n',
    'Captain Orlov introduced Elena Reyes to Clara Vance along the quay.\n',
    '"Welcome to the ship, Clara," said Captain Orlov.\n',
    '"Thank you, Captain Orlov," answered Clara Vance.\n',
    'Meanwhile, Inspector Hale questioned Thomas Mercer near the customs house.\n',
    'Inspector Hale warned Thomas Mercer to keep the manifest sealed.\n',
  ];

  const fullText = storySegments.join('');

  it('guarantees relations in any prefix never point past the prefix and never change identity or evidenceOffset when later text is appended', () => {
    const fullResult = analyzeStory({ text: fullText });

    const keyOf = (r: CharacterRelation): string =>
      `${r.sourceCharacterId}|${r.targetCharacterId}|${r.kind}|${r.label}`;
    const fullByKey = new Map((fullResult.relations ?? []).map((r) => [keyOf(r), r]));

    let prefixLength = 0;
    for (let segIdx = 0; segIdx < storySegments.length; segIdx += 1) {
      prefixLength += storySegments[segIdx]!.length;
      const prefix = fullText.slice(0, prefixLength);
      const suffix = fullText.slice(prefixLength);
      const prefixResult = analyzeStory({ text: prefix });
      const prefixCharIds = new Set(prefixResult.characters.map((c) => c.id));
      const prefixKeys = new Set((prefixResult.relations ?? []).map(keyOf));

      for (const prefixRel of prefixResult.relations ?? []) {
        // Strict no-spoiler bounds: offsets and character IDs must belong strictly to the prefix
        expect(prefixRel.evidenceOffset).toBeGreaterThanOrEqual(0);
        expect(prefixRel.evidenceOffset).toBeLessThan(prefix.length);
        expect(prefixCharIds.has(prefixRel.sourceCharacterId)).toBe(true);
        expect(prefixCharIds.has(prefixRel.targetCharacterId)).toBe(true);
        expect(prefixRel.sourceCharacterId).not.toBe(prefixRel.targetCharacterId);

        // Every relation discovered in the prefix must remain in the full analysis
        // with the exact same first evidence offset and monotonically non-decreasing count
        const fullRel = fullByKey.get(keyOf(prefixRel));
        expect(fullRel, `missing relation ${keyOf(prefixRel)} after appending suffix`).toBeDefined();
        expect(fullRel!.evidenceOffset).toBe(prefixRel.evidenceOffset);
        expect(fullRel!.count).toBeGreaterThanOrEqual(prefixRel.count);
      }

      // Backward direction: full analysis must emit zero new relations with evidenceOffset < prefix.length
      for (const fullRel of fullResult.relations ?? []) {
        if (!prefixKeys.has(keyOf(fullRel))) {
          expect(fullRel.evidenceOffset).toBeGreaterThanOrEqual(prefix.length);
        }
      }

      // No relation referencing a character introduced solely in the unread suffix may appear in the prefix
      const prefixNames = new Set(
        prefixResult.characters.flatMap((c) => [c.mainName, ...c.aliases].map((n) => n.toLowerCase())),
      );
      if (!prefix.toLowerCase().includes('hale') && suffix.toLowerCase().includes('hale')) {
        expect(prefixNames.has('inspector hale')).toBe(false);
      }
      if (!prefix.toLowerCase().includes('orlov') && suffix.toLowerCase().includes('orlov')) {
        expect(prefixNames.has('captain orlov')).toBe(false);
      }
    }
  });

  it('keeps all prefix relations deeply identical when appended text introduces only unrelated characters', () => {
    const prefix = [
      "Mr. Vance's daughter, Clara Vance, greeted Julian Novak at the observatory.",
      'Mr. Vance listened while Clara Vance spoke to Julian Novak.',
      '"Are we early, Julian?" asked Clara Vance.',
      '"Right on time, Clara," replied Julian Novak.',
    ].join('\n');

    const unrelatedAppendix = [
      '\n\nChapter Two.\n\n',
      'Far across the sea, Captain Orlov briefed his friend Inspector Hale on the storm.',
      'Captain Orlov and Inspector Hale studied the barometer until midnight.',
      '"Steady the helm, Inspector Hale," said Captain Orlov.',
      '"Aye, Captain Orlov," replied Inspector Hale.',
    ].join('\n');

    const prefixResult = analyzeStory({ text: prefix });
    const extendedResult = analyzeStory({ text: prefix + unrelatedAppendix });

    expect((prefixResult.relations ?? []).length).toBeGreaterThan(0);

    const prefixCharIds = new Set(prefixResult.characters.map((c) => c.id));
    const extendedRelationsForPrefixChars = (extendedResult.relations ?? []).filter(
      (r) => prefixCharIds.has(r.sourceCharacterId) || prefixCharIds.has(r.targetCharacterId),
    );

    expect(extendedRelationsForPrefixChars).toEqual(prefixResult.relations ?? []);
  });

  it('emits zero retroactive relations inside a prefix when later text promotes a second character', () => {
    const chapterOne = [
      'Clara Vance waited at the harbor gate.',
      "Clara Vance's friend Julian Novak carried a brass lantern.",
      'Clara Vance checked her ledger before dusk.',
    ].join('\n');
    const chapterTwo = '\n\nChapter Two.\n\nJulian Novak returned at dawn and waved from the pier.';

    const prefixResult = analyzeStory({ text: chapterOne });
    const fullResult = analyzeStory({ text: chapterOne + chapterTwo });

    const keyOf = (r: CharacterRelation): string =>
      `${r.sourceCharacterId}|${r.targetCharacterId}|${r.kind}|${r.label}`;
    const prefixKeys = new Set((prefixResult.relations ?? []).map(keyOf));

    // Julian Novak is only mentioned once in Chapter One and promoted in Chapter Two:
    // no relation in fullResult may retroactively place evidenceOffset inside Chapter One.
    for (const rel of fullResult.relations ?? []) {
      if (!prefixKeys.has(keyOf(rel))) {
        expect(rel.evidenceOffset).toBeGreaterThanOrEqual(chapterOne.length);
      }
    }
  });

  it('enforces bidirectional relation invariance across arbitrary character-offset cutoffs with late promotions and dialogue', () => {
    const story = [
      'Chapter One.\n\n',
      'Clara Vance lit the brass lamp while Thomas Mercer watched the pier.\n',
      'Clara Vance greeted her colleague Julian Novak near the gate.\n',
      '"Have you brought the ledger, Clara?" asked Mateo Navarro.\n',
      '"Keep it dry, Mateo," replied Clara Vance.\n\n',
      'Chapter Two.\n\n',
      'Thomas Mercer met his sister, Miss Abigail Sterling, beside the quay.\n',
      'Miss Abigail Sterling smiled at Thomas Mercer.\n',
      'Julian Novak returned and handed Clara Vance the sealed chart.\n',
      'Clara Vance thanked her colleague Julian Novak.\n',
      '"The tide is turning, Julian," said Clara Vance.\n',
      '"Then we depart now, Clara," replied Julian Novak.\n',
    ].join('');

    const fullResult = analyzeStory({ text: story });
    const keyOf = (r: CharacterRelation): string =>
      `${r.sourceCharacterId}|${r.targetCharacterId}|${r.kind}|${r.label}`;
    const fullByKey = new Map((fullResult.relations ?? []).map((r) => [keyOf(r), r]));

    // Test every sentence/clause/word boundary cutoff (arbitrary character offsets that do not split mid-word)
    const cutoffs: number[] = [];
    for (let i = 1; i <= story.length; i += 1) {
      const prev = story[i - 1]!;
      const next = story[i];
      if (i === story.length || /[\s.,!?;:"\u201D\n]/.test(prev) || (next !== undefined && /[\n]/.test(next))) {
        cutoffs.push(i);
      }
    }

    for (const cut of cutoffs) {
      const prefix = story.slice(0, cut);
      const prefixResult = analyzeStory({ text: prefix });
      const prefixByKey = new Map((prefixResult.relations ?? []).map((r) => [keyOf(r), r]));
      const prefixCharIds = new Set(prefixResult.characters.map((c) => c.id));

      // Completed-unit boundary: end of sentence or line/paragraph (not mid-sentence inside a post-quote tag)
      const isCompletedBoundary =
        cut === story.length ||
        prefix.endsWith('\n') ||
        /[.!?]["\u201D]?\s*$/.test(prefix);

      // Forward direction: every prefix relation stays in full analysis
      for (const prefixRel of prefixResult.relations ?? []) {
        expect(prefixRel.evidenceOffset).toBeGreaterThanOrEqual(0);
        expect(prefixRel.evidenceOffset).toBeLessThan(prefix.length);
        expect(prefixCharIds.has(prefixRel.sourceCharacterId)).toBe(true);
        expect(prefixCharIds.has(prefixRel.targetCharacterId)).toBe(true);

        const fullRel = fullByKey.get(keyOf(prefixRel));
        expect(fullRel, `missing relation ${keyOf(prefixRel)} at cutoff ${cut}`).toBeDefined();
        if (isCompletedBoundary || prefixRel.kind !== 'talks-to') {
          expect(fullRel!.evidenceOffset).toBe(prefixRel.evidenceOffset);
        }
        expect(fullRel!.count).toBeGreaterThanOrEqual(prefixRel.count);
      }

      // Backward direction: full analysis emits no new relation with evidenceOffset inside a completed prefix unit
      if (isCompletedBoundary) {
        for (const fullRel of fullResult.relations ?? []) {
          if (!prefixByKey.has(keyOf(fullRel))) {
            expect(
              fullRel.evidenceOffset,
              `retroactive relation ${keyOf(fullRel)} at offset ${fullRel.evidenceOffset} < prefix.length ${prefix.length}`,
            ).toBeGreaterThanOrEqual(prefix.length);
          }
        }
      }
    }
  });
});

describe('turn-based talks-to edge builder and vocative/addressee merge', () => {
  it('builds weighted edges from consecutive resolved turns in a three-person scene and drops uncorroborated single-turn edges', () => {
    const text = [
      'Clara Vance, Julian Novak, Captain Orlov, and Inspector Hale met in the map room.',
      'Clara Vance unrolled the chart while Julian Novak, Captain Orlov, and Inspector Hale leaned over the table.',
      '',
      '"The north channel is clear," said Clara Vance.',
      '"We should check the buoys first," said Julian Novak.',
      '"The lantern boat sails at dawn," said Captain Orlov.',
      '"Then we depart on the morning tide," said Clara Vance.',
      '"I will bring the tide tables," said Julian Novak.',
      '"I will signal the harbor watch," said Captain Orlov.',
      '"Count me in at the quay," said Inspector Hale.',
    ].join('\n');

    const charPass = analyzeCharactersPass(text);
    const quotes = extractQuotations(text);
    const passResult = attributeQuotationsWithPairs(text, quotes, charPass);

    const clara = findCharByName(charPass.characters, 'clara vance');
    const julian = findCharByName(charPass.characters, 'julian novak');
    const orlov = findCharByName(charPass.characters, 'captain orlov');
    const hale = findCharByName(charPass.characters, 'inspector hale');
    expect(clara).toBeDefined();
    expect(julian).toBeDefined();
    expect(orlov).toBeDefined();
    expect(hale).toBeDefined();

    const turnEdges = buildTurnBasedTalksToEdges(
      passResult.conversationTurns ?? [],
      charPass.clusters,
      { firstSpokeOffsets: passResult.firstHighSpokeOffsets },
    );

    const findTurnEdge = (idA: string, idB: string) => {
      const [lo, hi] = idA < idB ? [idA, idB] : [idB, idA];
      return turnEdges.find((e) => e.sourceCharacterId === lo && e.targetCharacterId === hi);
    };

    // Clara->Julian (2x) and Julian->Orlov (2x) occur twice in consecutive turns -> kept with weight 2
    expect(findTurnEdge(clara!.id, julian!.id)?.count).toBe(2);
    expect(findTurnEdge(julian!.id, orlov!.id)?.count).toBe(2);
    // Orlov->Clara (1x) and Orlov->Hale (1x) occur only once and share no other conversation -> dropped
    expect(findTurnEdge(orlov!.id, clara!.id)).toBeUndefined();
    expect(findTurnEdge(orlov!.id, hale!.id)).toBeUndefined();
  });

  it('rescues a single consecutive turn when the pair shares another conversation elsewhere, without spoilers', () => {
    const convOne = [
      'Clara Vance, Julian Novak, and Captain Orlov stood by the pier.',
      'Clara Vance checked the compass while Julian Novak and Captain Orlov watched the swell.',
      '',
      '"The wind is rising," said Clara Vance.',
      '"Let us double the mooring lines," said Captain Orlov.',
      '',
    ].join('\n');

    const convTwo = [
      'CHAPTER TWO.',
      '',
      'Clara Vance, Julian Novak, and Captain Orlov met again at the lighthouse.',
      '"The barometer is steady now," said Clara Vance.',
      '"The fog is thinning to the east," said Julian Novak.',
      '"Then we weigh anchor before noon," said Captain Orlov.',
    ].join('\n');

    const prefixCharPass = analyzeCharactersPass(convOne);
    const prefixPass = attributeQuotationsWithPairs(
      convOne,
      extractQuotations(convOne),
      prefixCharPass,
    );
    const prefixEdges = buildTurnBasedTalksToEdges(
      prefixPass.conversationTurns ?? [],
      prefixCharPass.clusters,
      { firstSpokeOffsets: prefixPass.firstHighSpokeOffsets },
    );
    // In conversation 1 alone, Clara and Orlov have only 1 consecutive turn and 1 conversation -> dropped
    expect(prefixEdges).toHaveLength(0);

    const fullText = convOne + convTwo;
    const fullCharPass = analyzeCharactersPass(fullText);
    const fullPass = attributeQuotationsWithPairs(
      fullText,
      extractQuotations(fullText),
      fullCharPass,
    );
    const fullEdges = buildTurnBasedTalksToEdges(
      fullPass.conversationTurns ?? [],
      fullCharPass.clusters,
      { firstSpokeOffsets: fullPass.firstHighSpokeOffsets },
    );

    const clara = findCharByName(fullCharPass.characters, 'clara vance');
    const orlov = findCharByName(fullCharPass.characters, 'captain orlov');
    expect(clara).toBeDefined();
    expect(orlov).toBeDefined();

    const [lo, hi] = clara!.id < orlov!.id ? [clara!.id, orlov!.id] : [orlov!.id, clara!.id];
    const rescued = fullEdges.find((e) => e.sourceCharacterId === lo && e.targetCharacterId === hi);
    expect(rescued).toBeDefined();
    expect(rescued!.count).toBe(1);
    // Strict no-spoiler causality: rescued edge's evidenceOffset must lie in Conversation 2, not Conversation 1
    expect(rescued!.evidenceOffset).toBeGreaterThanOrEqual(convOne.length);
    expect(rescued!.evidenceOffset).toBeLessThan(fullText.length);
  });

  it('builds weighted talks-to edges for a confirmed first-person narrator scene', () => {
    const text = [
      'My name is Arthur Pendelton, and I waited at the harbor gate with Clara Vance.',
      'Arthur Pendelton checked his pocket watch while Clara Vance folded the map.',
      '',
      '"Are the boats ready?" asked Clara Vance.',
      '',
      '"They are moored by the north jetty," said I.',
      '',
      '"Then we should board before dusk," said Clara Vance.',
      '',
      '"Lead the way," said I.',
    ].join('\n');

    const charPass = analyzeCharactersPass(text);
    const passResult = attributeQuotationsWithPairs(text, extractQuotations(text), charPass);

    const arthur = findCharByName(charPass.characters, 'arthur pendelton');
    const clara = findCharByName(charPass.characters, 'clara vance');
    expect(arthur).toBeDefined();
    expect(clara).toBeDefined();

    const turnEdges = buildTurnBasedTalksToEdges(
      passResult.conversationTurns ?? [],
      charPass.clusters,
      { firstSpokeOffsets: passResult.firstHighSpokeOffsets },
    );

    const [lo, hi] = arthur!.id < clara!.id ? [arthur!.id, clara!.id] : [clara!.id, arthur!.id];
    const narratorEdge = turnEdges.find(
      (e) => e.sourceCharacterId === lo && e.targetCharacterId === hi,
    );
    expect(narratorEdge).toBeDefined();
    // 4 alternating turns (Clara -> I -> Clara -> I) produce 3 consecutive transitions
    expect(narratorEdge!.count).toBe(3);

    const fullResult = analyzeStory({ text });
    const mergedRel = findRelation(fullResult.relations, arthur!.id, clara!.id, 'talks-to');
    expect(mergedRel).toBeDefined();
    expect(mergedRel!.count).toBeGreaterThanOrEqual(3);
  });

  it('breaks consecutive-turn adjacency on unresolved turns and merges turn-based edges with vocative/addressee signals', () => {
    const text = [
      'Clara Vance, Julian Novak, and Captain Orlov met in the cabin.',
      'Clara Vance opened the logbook while Julian Novak and Captain Orlov waited.',
      '"Read the entry," said Clara Vance.',
      '"We already did."',
      '"Then sign the ledger, Captain Orlov," said Julian Novak.',
    ].join('\n');

    const charPass = analyzeCharactersPass(text);
    const clara = findCharByName(charPass.characters, 'clara vance');
    const julian = findCharByName(charPass.characters, 'julian novak');
    const orlov = findCharByName(charPass.characters, 'captain orlov');
    expect(clara).toBeDefined();
    expect(julian).toBeDefined();
    expect(orlov).toBeDefined();

    const claraIdx = charPass.clusters.findIndex((c) => c.id === clara!.id);
    const julianIdx = charPass.clusters.findIndex((c) => c.id === julian!.id);
    const orlovIdx = charPass.clusters.findIndex((c) => c.id === orlov!.id);

    // Synthetic turns with an unresolved gap at turnIndex 1 (so turn 0 and turn 2 are NOT consecutive)
    const turns = [
      { conversationId: 1, turnIndex: 0, speakerClusterIndex: claraIdx, evidenceOffset: 120, confidence: 'high' as const },
      { conversationId: 1, turnIndex: 2, speakerClusterIndex: julianIdx, evidenceOffset: 170, confidence: 'high' as const },
      { conversationId: 1, turnIndex: 3, speakerClusterIndex: claraIdx, evidenceOffset: 190, confidence: 'high' as const },
      { conversationId: 1, turnIndex: 4, speakerClusterIndex: julianIdx, evidenceOffset: 210, confidence: 'high' as const },
    ];

    const turnEdges = buildTurnBasedTalksToEdges(turns, charPass.clusters);
    expect(turnEdges).toHaveLength(1);
    // Only (2->3) and (3->4) are consecutive; (0->2) was separated by unresolved turn 1
    expect(turnEdges[0]!.count).toBe(2);

    // Merge turn-based edge (Clara <-> Julian) with a direct-explicit vocative/addressee pair (Julian -> Orlov)
    const relations = extractCharacterRelations(
      text,
      charPass,
      [
        {
          speakerClusterIndex: julianIdx,
          addresseeClusterIndex: orlovIdx,
          evidenceOffset: 200,
          isDirectExplicit: true,
        },
      ],
      undefined,
      turns,
    );

    const claraJulian = findRelation(relations, clara!.id, julian!.id, 'talks-to');
    const julianOrlov = findRelation(relations, julian!.id, orlov!.id, 'talks-to');
    expect(claraJulian).toBeDefined();
    expect(claraJulian!.count).toBe(2);
    expect(julianOrlov).toBeDefined();
    expect(julianOrlov!.count).toBe(1);
  });

  it('prunes isolated unverified vocative/speculative pairs and relaxes the high-confidence gate for corroborated lexical-addressee pairs with non-low speakers', () => {
    const text = [
      'Clara Vance, Julian Novak, Captain Orlov, and Inspector Hale met in the cabin.',
      'Clara Vance opened the logbook while Julian Novak, Captain Orlov, and Inspector Hale waited.',
      'Clara Vance checked the tide chart while Julian Novak, Captain Orlov, and Inspector Hale looked on.',
    ].join('\n');

    const charPass = analyzeCharactersPass(text);
    const clara = findCharByName(charPass.characters, 'clara vance');
    const julian = findCharByName(charPass.characters, 'julian novak');
    const orlov = findCharByName(charPass.characters, 'captain orlov');
    const hale = findCharByName(charPass.characters, 'inspector hale');
    expect(clara).toBeDefined();
    expect(julian).toBeDefined();
    expect(orlov).toBeDefined();
    expect(hale).toBeDefined();

    const claraIdx = charPass.clusters.findIndex((c) => c.id === clara!.id);
    const julianIdx = charPass.clusters.findIndex((c) => c.id === julian!.id);
    const orlovIdx = charPass.clusters.findIndex((c) => c.id === orlov!.id);
    const haleIdx = charPass.clusters.findIndex((c) => c.id === hale!.id);

    // Clara and Orlov have high-confidence speaking offsets; Julian only has a medium-confidence
    // speaking offset (in fallbackFirstSpokeOffsets); Inspector Hale never spoke at all.
    const firstHigh = new Map<number, number>([
      [claraIdx, 180],
      [orlovIdx, 185],
    ]);
    const firstNonLow = new Map<number, number>([
      [claraIdx, 180],
      [orlovIdx, 185],
      [julianIdx, 210],
    ]);

    const relations = extractCharacterRelations(
      text,
      charPass,
      [
        // 1. Isolated unverified vocative & speculative pairs between high-confidence speakers -> pruned
        {
          speakerClusterIndex: claraIdx,
          addresseeClusterIndex: orlovIdx,
          evidenceOffset: 200,
          source: 'vocative',
        },
        // 2. Corroborated lexical-addressee pair (Clara <-> Julian, 2 vocatives) where Julian is non-low only -> admitted
        {
          speakerClusterIndex: claraIdx,
          addresseeClusterIndex: julianIdx,
          evidenceOffset: 200,
          source: 'vocative',
          speakerVerified: true,
        },
        {
          speakerClusterIndex: claraIdx,
          addresseeClusterIndex: julianIdx,
          evidenceOffset: 220,
          source: 'vocative',
          speakerVerified: true,
        },
        // 3. Corroborated vocatives toward non-speaker Inspector Hale -> still blocked
        {
          speakerClusterIndex: claraIdx,
          addresseeClusterIndex: haleIdx,
          evidenceOffset: 205,
          source: 'vocative',
          speakerVerified: true,
        },
        {
          speakerClusterIndex: claraIdx,
          addresseeClusterIndex: haleIdx,
          evidenceOffset: 225,
          source: 'vocative',
          speakerVerified: true,
        },
      ],
      firstHigh,
      undefined,
      firstNonLow,
    );

    expect(findRelation(relations, clara!.id, orlov!.id, 'talks-to')).toBeUndefined();
    const claraJulian = findRelation(relations, clara!.id, julian!.id, 'talks-to');
    expect(claraJulian).toBeDefined();
    expect(claraJulian!.evidenceOffset).toBeGreaterThanOrEqual(220);
    expect(findRelation(relations, clara!.id, hale!.id, 'talks-to')).toBeUndefined();
  });

  it('maintains strict no-spoiler prefix invariance for corroborated vocative gate relaxation and cross-sentence prepositions', () => {
    const story = [
      'Clara Vance lit the brass lamp while Julian Novak watched the harbor.\n',
      'Clara Vance turned to Julian Novak and closed the ledger.\n',
      'Julian Novak nodded slowly. "The fog is lifting, Clara."\n',
      '"Bring the compass, Julian," said Clara Vance.\n',
      '"Wait by the stern, Julian," added Clara Vance.\n',
      'Julian Novak leaned over the rail. "I have it right here, Clara."\n',
    ].join('');

    const fullResult = analyzeStory({ text: story });
    const clara = findCharByName(fullResult.characters, 'clara vance');
    const julian = findCharByName(fullResult.characters, 'julian novak');
    expect(clara).toBeDefined();
    expect(julian).toBeDefined();
    expect(findRelation(fullResult.relations, clara!.id, julian!.id, 'talks-to')).toBeDefined();

    const keyOf = (r: CharacterRelation): string =>
      `${r.sourceCharacterId}|${r.targetCharacterId}|${r.kind}|${r.label}`;
    const fullByKey = new Map((fullResult.relations ?? []).map((r) => [keyOf(r), r]));

    // Check every line boundary (completed sentence/paragraph unit) for strict bidirectional invariance
    let pos = 0;
    for (const line of story.split('\n')) {
      if (!line) continue;
      pos += line.length + 1;
      const cut = Math.min(pos, story.length);
      const prefix = story.slice(0, cut);
      const prefixResult = analyzeStory({ text: prefix });
      const prefixByKey = new Map((prefixResult.relations ?? []).map((r) => [keyOf(r), r]));

      for (const prefixRel of prefixResult.relations ?? []) {
        expect(prefixRel.evidenceOffset).toBeLessThan(prefix.length);
        const fullRel = fullByKey.get(keyOf(prefixRel));
        expect(fullRel).toBeDefined();
        expect(fullRel!.evidenceOffset).toBe(prefixRel.evidenceOffset);
        expect(fullRel!.count).toBeGreaterThanOrEqual(prefixRel.count);
      }
      for (const fullRel of fullResult.relations ?? []) {
        if (!prefixByKey.has(keyOf(fullRel))) {
          expect(fullRel.evidenceOffset).toBeGreaterThanOrEqual(prefix.length);
        }
      }
    }
  });

  it('recovers verified-speaker explicit and turn-corroborated vocative pairs via fallbackFirstSpokeOffsets while keeping co-speaking strictly gated on firstHighSpokeOffsets', () => {
    const text = [
      'Clara Vance, Julian Novak, Captain Orlov, Dr. Elena Reyes, and Inspector Hale gathered on deck.',
      'Clara Vance unrolled the chart while Julian Novak, Captain Orlov, Dr. Elena Reyes, and Inspector Hale watched.',
      'Clara Vance checked the compass while Julian Novak, Captain Orlov, Dr. Elena Reyes, and Inspector Hale listened.',
    ].join('\n');

    const charPass = analyzeCharactersPass(text);
    const clara = findCharByName(charPass.characters, 'clara vance');
    const julian = findCharByName(charPass.characters, 'julian novak');
    const orlov = findCharByName(charPass.characters, 'captain orlov');
    const elena = findCharByName(charPass.characters, 'dr. elena reyes');
    const hale = findCharByName(charPass.characters, 'inspector hale');
    expect(clara).toBeDefined();
    expect(julian).toBeDefined();
    expect(orlov).toBeDefined();
    expect(elena).toBeDefined();
    expect(hale).toBeDefined();

    const claraIdx = charPass.clusters.findIndex((c) => c.id === clara!.id);
    const julianIdx = charPass.clusters.findIndex((c) => c.id === julian!.id);
    const orlovIdx = charPass.clusters.findIndex((c) => c.id === orlov!.id);
    const elenaIdx = charPass.clusters.findIndex((c) => c.id === elena!.id);
    const haleIdx = charPass.clusters.findIndex((c) => c.id === hale!.id);

    // Only Clara has a high-confidence speaking offset; Julian, Orlov, and Elena only have
    // medium-confidence speaking offsets (in fallbackFirstSpokeOffsets); Hale never spoke.
    const firstHigh = new Map<number, number>([[claraIdx, 240]]);
    const firstNonLow = new Map<number, number>([
      [claraIdx, 240],
      [julianIdx, 245],
      [orlovIdx, 250],
      [elenaIdx, 255],
    ]);

    const relations = extractCharacterRelations(
      text,
      charPass,
      [
        // 1. Verified-speaker explicit addressee toward medium-confidence speaker Julian -> admitted
        {
          speakerClusterIndex: claraIdx,
          addresseeClusterIndex: julianIdx,
          evidenceOffset: 260,
          source: 'explicit',
          speakerVerified: true,
        },
        // 2. Prior turn + verified-speaker vocative toward medium-confidence speaker Orlov -> admitted
        {
          speakerClusterIndex: claraIdx,
          addresseeClusterIndex: orlovIdx,
          evidenceOffset: 255,
          source: 'turn',
          speakerVerified: true,
        },
        {
          speakerClusterIndex: claraIdx,
          addresseeClusterIndex: orlovIdx,
          evidenceOffset: 270,
          source: 'vocative',
          speakerVerified: true,
        },
        // 3. Co-speaking signals (highCoSpeak & sceneCoSpeak) toward medium-confidence speaker Elena -> strictly blocked
        {
          speakerClusterIndex: claraIdx,
          addresseeClusterIndex: elenaIdx,
          evidenceOffset: 265,
          source: 'highCoSpeak',
        },
        {
          speakerClusterIndex: claraIdx,
          addresseeClusterIndex: elenaIdx,
          evidenceOffset: 275,
          source: 'sceneCoSpeak',
        },
        // 4. Verified-speaker explicit addressee toward non-speaker Inspector Hale -> still blocked
        {
          speakerClusterIndex: claraIdx,
          addresseeClusterIndex: haleIdx,
          evidenceOffset: 280,
          source: 'explicit',
          speakerVerified: true,
        },
      ],
      firstHigh,
      undefined,
      firstNonLow,
    );

    const claraJulian = findRelation(relations, clara!.id, julian!.id, 'talks-to');
    expect(claraJulian).toBeDefined();
    expect(claraJulian!.evidenceOffset).toBe(260);

    const claraOrlov = findRelation(relations, clara!.id, orlov!.id, 'talks-to');
    expect(claraOrlov).toBeDefined();
    expect(claraOrlov!.evidenceOffset).toBe(270);

    expect(findRelation(relations, clara!.id, elena!.id, 'talks-to')).toBeUndefined();
    expect(findRelation(relations, clara!.id, hale!.id, 'talks-to')).toBeUndefined();
  });

  it('preserves causal evidenceOffset when a medium-confidence addressee later gains a high-confidence speaking turn', () => {
    const text = [
      'Clara Vance and Julian Novak stood on the quiet pier.',
      'Clara Vance checked the lantern while Julian Novak watched the harbor.',
      'Clara Vance folded the chart while Julian Novak waited by the rail.',
    ].join('\n');

    const charPass = analyzeCharactersPass(text);
    const clara = findCharByName(charPass.characters, 'clara vance');
    const julian = findCharByName(charPass.characters, 'julian novak');
    expect(clara).toBeDefined();
    expect(julian).toBeDefined();

    const claraIdx = charPass.clusters.findIndex((c) => c.id === clara!.id);
    const julianIdx = charPass.clusters.findIndex((c) => c.id === julian!.id);

    const pairs = [
      {
        speakerClusterIndex: claraIdx,
        addresseeClusterIndex: julianIdx,
        evidenceOffset: 160,
        source: 'explicit' as const,
        speakerVerified: true,
      },
    ];
    const firstNonLow = new Map<number, number>([
      [claraIdx, 140],
      [julianIdx, 150],
    ]);

    // Prefix state: Julian has not yet spoken with high confidence
    const prefixRelations = extractCharacterRelations(
      text,
      charPass,
      pairs,
      new Map<number, number>([[claraIdx, 140]]),
      undefined,
      firstNonLow,
    );
    // Full-text state: Julian later gains a high-confidence speaking turn at offset 180
    const fullRelations = extractCharacterRelations(
      text,
      charPass,
      pairs,
      new Map<number, number>([
        [claraIdx, 140],
        [julianIdx, 180],
      ]),
      undefined,
      firstNonLow,
    );

    const prefixEdge = findRelation(prefixRelations, clara!.id, julian!.id, 'talks-to');
    const fullEdge = findRelation(fullRelations, clara!.id, julian!.id, 'talks-to');
    expect(prefixEdge).toBeDefined();
    expect(fullEdge).toBeDefined();
    expect(prefixEdge!.evidenceOffset).toBe(160);
    expect(fullEdge!.evidenceOffset).toBe(prefixEdge!.evidenceOffset);
  });
});
