import { describe, expect, it } from 'vitest';
import { analyzeStory, extractQuotations } from '../src/analysis/index.ts';
import type { DiscoveredCharacter } from '../src/analysis/index.ts';

function allNamesOf(character: DiscoveredCharacter): Set<string> {
  return new Set(
    [character.mainName, ...character.aliases].map((name) => name.trim().toLowerCase()),
  );
}

describe('src/analysis/quotations.ts quotation extraction', () => {
  it('extracts straight and curly double-quoted spans with deterministic IDs', () => {
    const text = [
      '"Good morning," Clara greeted him.',
      '\u201CWelcome aboard,\u201D replied Captain Orlov.',
    ].join('\n\n');

    const quotes = extractQuotations(text);
    expect(quotes).toHaveLength(2);
    expect(quotes[0]).toEqual({
      id: 'quote-1',
      text: 'Good morning,',
      spans: [{ start: 1, end: 14 }],
    });
    expect(quotes[1]).toEqual({
      id: 'quote-2',
      text: 'Welcome aboard,',
      spans: [{ start: text.indexOf('Welcome'), end: text.indexOf('aboard,') + 'aboard,'.length }],
    });
  });

  it('merges split quotations separated by an intra-paragraph speech-verb tag', () => {
    const text = '"If the fog lifts," said Clara Vance, "we can cross the bridge."';
    const quotes = extractQuotations(text);

    expect(quotes).toHaveLength(1);
    expect(quotes[0]!.id).toBe('quote-1');
    expect(quotes[0]!.spans).toHaveLength(2);
    expect(text.slice(quotes[0]!.spans[0]!.start, quotes[0]!.spans[0]!.end)).toBe(
      'If the fog lifts,',
    );
    expect(text.slice(quotes[0]!.spans[1]!.start, quotes[0]!.spans[1]!.end)).toBe(
      'we can cross the bridge.',
    );
  });
});

describe('src/analysis/quotations.ts rule-based speaker attribution', () => {
  it('attributes explicit speech verbs in pre-quote, post-quote, inverted, and inter-span positions', () => {
    const text = [
      'Clara Vance and Dr. Julian Novak met on the pier beside Captain Orlov.',
      'Clara Vance checked the tide chart while Julian Novak wound his watch and Captain Orlov inspected the ropes.',
      '',
      '"Hold the lantern steady," said Captain Orlov.',
      '',
      '"The wind is turning," Clara Vance replied.',
      '',
      'Dr. Novak asked, "How far is the lighthouse?"',
      '',
      '"Two miles," murmured Julian Novak, "if we keep to the channel."',
      '',
      'Captain Orlov declared:',
      '',
      '"Then we depart at once."',
    ].join('\n');

    const result = analyzeStory({ text });
    const byId = new Map(result.characters.map((c) => [c.id, c]));

    expect(result.quotations).toHaveLength(5);

    const expectedSpeakers = [
      'captain orlov',
      'clara vance',
      'dr. julian novak',
      'dr. julian novak',
      'captain orlov',
    ];

    for (let i = 0; i < expectedSpeakers.length; i += 1) {
      const attr = result.quotations[i]!;
      expect(attr.characterId).not.toBeNull();
      expect(attr.speaker).not.toBeNull();
      const char = byId.get(attr.characterId!);
      expect(char).toBeDefined();
      expect(allNamesOf(char!).has(expectedSpeakers[i]!)).toBe(true);
    }
  });

  it('distinguishes grammatical subject from addressee in transitive and prepositional tags', () => {
    const text = [
      'Clara Vance walked with Julian Novak toward the observatory.',
      'Clara Vance handed Julian Novak the brass key.',
      '',
      '"Keep this safe," Clara told Julian.',
      '',
      '"I will not lose it," Julian said to Clara.',
    ].join('\n');

    const result = analyzeStory({ text });
    const byId = new Map(result.characters.map((c) => [c.id, c]));

    expect(result.quotations).toHaveLength(2);
    expect(allNamesOf(byId.get(result.quotations[0]!.characterId!)!).has('clara vance')).toBe(true);
    expect(allNamesOf(byId.get(result.quotations[1]!.characterId!)!).has('julian novak')).toBe(true);
  });

  it('resolves pronoun speakers (he/she) to the nearest gender-fitting character and respects anti-vocatives', () => {
    const text = [
      'Miss Abigail Sterling waited in the study with Thomas Mercer.',
      'Abigail read the telegram while Thomas Mercer stirred the fire.',
      '',
      '"Did the courier arrive?" she asked.',
      '',
      '"Ten minutes ago," he replied.',
      '',
      '"Listen carefully, Thomas," she whispered.',
    ].join('\n');

    const result = analyzeStory({ text });
    const byId = new Map(result.characters.map((c) => [c.id, c]));

    expect(result.quotations).toHaveLength(3);
    expect(allNamesOf(byId.get(result.quotations[0]!.characterId!)!).has('miss abigail sterling')).toBe(true);
    expect(allNamesOf(byId.get(result.quotations[1]!.characterId!)!).has('thomas mercer')).toBe(true);
    expect(allNamesOf(byId.get(result.quotations[2]!.characterId!)!).has('miss abigail sterling')).toBe(true);
  });

  it('uses vocative cues and turn-taking to attribute untagged two-person exchanges and same-paragraph continuations', () => {
    const text = [
      'Dr. Elena Reyes and Inspector Hale sat across the table.',
      'Elena Reyes opened the folder while Inspector Hale took out a pencil.',
      '',
      '"Have you read the report, Inspector Hale?" asked Elena.',
      '',
      '"Every page."',
      '',
      '"And what do you make of the timestamp?" "It cannot be a coincidence."',
      '',
      '"I agree, Elena."',
    ].join('\n');

    const result = analyzeStory({ text });
    const byId = new Map(result.characters.map((c) => [c.id, c]));

    expect(result.quotations).toHaveLength(5);
    expect(allNamesOf(byId.get(result.quotations[0]!.characterId!)!).has('dr. elena reyes')).toBe(true);
    expect(allNamesOf(byId.get(result.quotations[1]!.characterId!)!).has('inspector hale')).toBe(true);
    expect(allNamesOf(byId.get(result.quotations[2]!.characterId!)!).has('dr. elena reyes')).toBe(true);
    expect(allNamesOf(byId.get(result.quotations[3]!.characterId!)!).has('dr. elena reyes')).toBe(true);
    expect(allNamesOf(byId.get(result.quotations[4]!.characterId!)!).has('inspector hale')).toBe(true);
  });

  it('abstains (speaker: null, characterId: null) when unsure rather than guessing', () => {
    const text = [
      'Clara Vance, Julian Novak, and Inspector Hale stood in the crowded hall.',
      'Clara Vance spoke with Julian Novak while Inspector Hale watched the door.',
      '',
      'CHAPTER II',
      '',
      '"Who turned out the lamp?"',
    ].join('\n');

    const result = analyzeStory({ text });
    expect(result.quotations).toHaveLength(1);
    expect(result.quotations[0]).toEqual({
      quoteId: 'quote-1',
      speaker: null,
      characterId: null,
    });
  });

  it('is strictly deterministic across repeated analyzeStory calls with quotations', () => {
    const text = [
      'Clara Vance met Julian Novak at the harbor.',
      'Clara smiled at Julian.',
      '',
      '"Are we early?" asked Clara.',
      '',
      '"Right on time," he answered.',
    ].join('\n');

    const first = analyzeStory({ text });
    const second = analyzeStory({ text });
    expect(second).toEqual(first);
  });

  it('identifies a first-person narrator from narrative and quoted self-introductions and attributes I tags and action beats', () => {
    const text = [
      'Julian Novak waited beside the pier with a lantern. Julian Novak checked his watch.',
      'My name is Clara Vance. Everyone at the harbor calls me Clara Vance.',
      '',
      '"The ferry is late," said Julian Novak.',
      '',
      'I shrugged. "It always is in fog."',
      '',
      '"Stay near the bell," Julian warned.',
      '',
      '"I hear it already." I nodded.',
      '',
      '"Good," I added.',
    ].join('\n');

    const result = analyzeStory({ text });
    const byId = new Map(result.characters.map((c) => [c.id, c]));

    expect(result.quotations).toHaveLength(5);
    expect(allNamesOf(byId.get(result.quotations[0]!.characterId!)!).has('julian novak')).toBe(true);
    expect(allNamesOf(byId.get(result.quotations[1]!.characterId!)!).has('clara vance')).toBe(true);
    expect(allNamesOf(byId.get(result.quotations[2]!.characterId!)!).has('julian novak')).toBe(true);
    expect(allNamesOf(byId.get(result.quotations[3]!.characterId!)!).has('clara vance')).toBe(true);
    expect(allNamesOf(byId.get(result.quotations[4]!.characterId!)!).has('clara vance')).toBe(true);

    // Quoted self-introduction spoken by "I" also establishes narrator identity immediately
    const quotedIntro = [
      'Julian Novak opened the gate and Julian Novak bowed.',
      'Captain Orlov watched from the steps while Captain Orlov held the lamp.',
      '',
      '"Who goes there?" asked Julian Novak.',
      '',
      '"Call me Captain Orlov," I said.',
      '',
      'I smiled. "May I come in?"',
    ].join('\n');

    const quotedResult = analyzeStory({ text: quotedIntro });
    const quotedById = new Map(quotedResult.characters.map((c) => [c.id, c]));
    expect(quotedResult.quotations).toHaveLength(3);
    expect(allNamesOf(quotedById.get(quotedResult.quotations[1]!.characterId!)!).has('captain orlov')).toBe(true);
    expect(allNamesOf(quotedById.get(quotedResult.quotations[2]!.characterId!)!).has('captain orlov')).toBe(true);
  });

  it('discovers a first-person narrator from vocative replies on I action beats and to-me addressee exchanges', () => {
    const text = [
      'Julian Novak and Arthur Pendelton stood on the platform.',
      'Julian Novak checked the timetable while Arthur Pendelton was mentioned in the register.',
      '',
      '"Watch the step, Arthur," Julian said to me.',
      '',
      'I nodded. "I see the ice."',
      '',
      '"Hold the rail, Arthur," Julian told me.',
      '',
      'I shrugged. "We will make the train."',
      '',
      '"Only if we hurry," I replied.',
    ].join('\n');

    const result = analyzeStory({ text });
    const byId = new Map(result.characters.map((c) => [c.id, c]));

    expect(result.quotations).toHaveLength(5);
    expect(allNamesOf(byId.get(result.quotations[0]!.characterId!)!).has('julian novak')).toBe(true);
    // Single to-me + vocative vote is not enough yet, so quote 1 abstains
    expect(result.quotations[1]!.characterId).toBeNull();
    expect(allNamesOf(byId.get(result.quotations[2]!.characterId!)!).has('julian novak')).toBe(true);
    // Second to-me + vocative vote establishes Arthur Pendelton as the narrator
    expect(allNamesOf(byId.get(result.quotations[3]!.characterId!)!).has('arthur pendelton')).toBe(true);
    expect(allNamesOf(byId.get(result.quotations[4]!.characterId!)!).has('arthur pendelton')).toBe(true);
  });

  it('preserves activePair alternation across unresolved first-person turns and maps the sentinel once narrator is revealed', () => {
    const text = [
      'Julian Novak paced the quiet cabin. Julian Novak adjusted the compass.',
      '',
      '"Did you hear the bell?" asked Julian Novak.',
      '',
      '"Only the wind," I said.',
      '',
      '"Listen again."',
      '',
      'I shrugged. "Still nothing."',
      '',
      '"Wait a moment."',
      '',
      'My name is Clara Vance, and Clara Vance had sailed this channel before.',
      '',
      '"There it is," I whispered.',
      '',
      '"We are close to shore."',
    ].join('\n');

    const result = analyzeStory({ text });
    const byId = new Map(result.characters.map((c) => [c.id, c]));

    expect(result.quotations).toHaveLength(7);
    // Companion turns attribute accurately even across unresolved narrator turns
    expect(allNamesOf(byId.get(result.quotations[0]!.characterId!)!).has('julian novak')).toBe(true);
    expect(result.quotations[1]!.characterId).toBeNull();
    expect(result.quotations[1]!.speaker).toBeNull();
    expect(allNamesOf(byId.get(result.quotations[2]!.characterId!)!).has('julian novak')).toBe(true);
    expect(result.quotations[3]!.characterId).toBeNull();
    expect(result.quotations[3]!.speaker).toBeNull();
    expect(allNamesOf(byId.get(result.quotations[4]!.characterId!)!).has('julian novak')).toBe(true);
    // Once Clara Vance is revealed, narrator turns attribute to Clara Vance and partner alternation continues
    expect(allNamesOf(byId.get(result.quotations[5]!.characterId!)!).has('clara vance')).toBe(true);
    expect(allNamesOf(byId.get(result.quotations[6]!.characterId!)!).has('julian novak')).toBe(true);
  });

  it('does not false-trigger first-person narrator discovery from third-person dialogue self-introductions', () => {
    const text = [
      'Clara Vance met Julian Novak at the observatory.',
      'Clara Vance opened the notebook while Julian Novak lit the lantern.',
      '',
      '"My name is Julian Novak," he said.',
      '',
      '"I am Clara Vance," she replied.',
      '',
      '"Did you bring the lens?" he asked.',
    ].join('\n');

    const result = analyzeStory({ text });
    const byId = new Map(result.characters.map((c) => [c.id, c]));

    expect(result.quotations).toHaveLength(3);
    expect(allNamesOf(byId.get(result.quotations[0]!.characterId!)!).has('julian novak')).toBe(true);
    expect(allNamesOf(byId.get(result.quotations[1]!.characterId!)!).has('clara vance')).toBe(true);
    expect(allNamesOf(byId.get(result.quotations[2]!.characterId!)!).has('julian novak')).toBe(true);
  });
});

describe('no-spoiler property for speaker attribution', () => {
  const storySegments = [
    'Chapter One.\n\n',
    'Abigail walked into the quiet observatory and lit the brass lamp. ',
    'Abigail checked her ledger while Thomas waited beside the telescope.\n\n',
    'Thomas adjusted the focus slowly.\n\n',
    '"The sky is clearing," said Abigail.\n\n',
    '"Then we should begin, Abigail," he replied.\n\n',
    '"Hand me the chart."\n\n',
    '"Here it is."\n\n',
    'Chapter Two.\n\n',
    'The next morning, Miss Abigail Sterling met Thomas Mercer on the terrace. ',
    'Nearby, Inspector Hale opened his notebook and Inspector Hale wrote a line.\n\n',
    '"Did you record the transit?" asked Inspector Hale.\n\n',
    '"Every minute of it," Miss Abigail Sterling answered.\n\n',
    '"Excellent work, Miss Sterling."\n',
  ];

  const fullText = storySegments.join('');

  it('guarantees auto-extracted quotation attributions in any prefix never change when later text is appended', () => {
    const fullResult = analyzeStory({ text: fullText });

    let prefixLength = 0;
    for (let segIdx = 0; segIdx < storySegments.length; segIdx += 1) {
      prefixLength += storySegments[segIdx]!.length;
      const prefix = fullText.slice(0, prefixLength);
      const prefixResult = analyzeStory({ text: prefix });
      const prefixCharIds = new Set(prefixResult.characters.map((c) => c.id));

      for (let qIdx = 0; qIdx < prefixResult.quotations.length; qIdx += 1) {
        const prefixQuote = prefixResult.quotations[qIdx]!;
        const fullQuote = fullResult.quotations[qIdx];

        // Exact deep equality: appending later text (including new characters or full names)
        // must never alter quoteId, speaker, or characterId of any earlier quotation.
        expect(fullQuote).toEqual(prefixQuote);

        // If attributed in the prefix, the characterId must belong to a character already known in the prefix.
        if (prefixQuote.characterId !== null) {
          expect(prefixCharIds.has(prefixQuote.characterId)).toBe(true);
          expect(prefixQuote.speaker).not.toBeNull();
        } else {
          expect(prefixQuote.speaker).toBeNull();
        }
      }
    }
  });

  it('guarantees explicitly supplied quotation spans keep identical attributions when later text is appended', () => {
    const allQuotes = extractQuotations(fullText);
    const fullResult = analyzeStory({ text: fullText, quotations: allQuotes });

    let prefixLength = 0;
    for (let segIdx = 0; segIdx < storySegments.length; segIdx += 1) {
      prefixLength += storySegments[segIdx]!.length;
      const prefix = fullText.slice(0, prefixLength);
      const prefixQuotes = allQuotes.filter((q) => {
        const lastEnd = q.spans[q.spans.length - 1]?.end ?? 0;
        return lastEnd <= prefixLength;
      });

      const prefixResult = analyzeStory({ text: prefix, quotations: prefixQuotes });
      const fullByQuoteId = new Map(fullResult.quotations.map((a) => [a.quoteId, a]));

      for (const prefixAttr of prefixResult.quotations) {
        expect(fullByQuoteId.get(prefixAttr.quoteId)).toEqual(prefixAttr);
      }
    }
  });

  it('never mutates completed quotation spans or speakers across arbitrary character cutoffs with split quotes, unclosed multi-paragraph quotes, and post-quote tags', () => {
    const story = [
      'Clara Vance and Julian Novak stood beside the harbor lantern.\n',
      'Clara Vance folded the chart while Julian Novak checked the ropes.\n\n',
      '"If the fog lifts," said Clara Vance, "we can cross the bridge."\n\n',
      '"Wait!" said Julian Novak. "We should check the tide first."\n\n',
      '"The channel is narrow tonight.\n\n',
      '"Stay close to the buoy," warned Clara Vance.\n\n',
      '"Understood, Clara," replied Julian Novak.\n\n',
      'Later, Captain Orlov arrived on the pier and Captain Orlov hailed them.\n',
    ].join('');

    const fullQuotes = extractQuotations(story);
    const fullResult = analyzeStory({ text: story });
    expect(fullQuotes.length).toBeGreaterThanOrEqual(5);
    expect(fullResult.quotations).toHaveLength(fullQuotes.length);

    // Build paragraph end offsets (double-newline boundaries)
    const paraEnds: number[] = [];
    const paraBreakRe = /\r?\n[ \t]*\r?\n+/g;
    let match: RegExpExecArray | null = paraBreakRe.exec(story);
    while (match !== null) {
      paraEnds.push(match.index + match[0].length);
      match = paraBreakRe.exec(story);
    }
    paraEnds.push(story.length);

    const enclosingParaEnd = (offset: number): number => {
      for (const end of paraEnds) {
        if (offset < end) return end;
      }
      return story.length;
    };

    // Check every single character offset from 1 to story.length
    for (let cut = 1; cut <= story.length; cut += 1) {
      const prefix = story.slice(0, cut);
      const prefixQuotes = extractQuotations(prefix);
      const prefixResult = analyzeStory({ text: prefix });

      expect(prefixResult.quotations).toHaveLength(prefixQuotes.length);

      for (let qIdx = 0; qIdx < prefixQuotes.length; qIdx += 1) {
        const prefixQuote = prefixQuotes[qIdx]!;
        const lastEnd = prefixQuote.spans[prefixQuote.spans.length - 1]!.end;
        const paraEnd = enclosingParaEnd(lastEnd);

        // Once the quotation's enclosing paragraph has ended inside the prefix,
        // neither its spans nor its speaker attribution may ever mutate when later text is appended.
        if (paraEnd <= cut) {
          expect(fullQuotes[qIdx], `quote span mutated at cutoff ${cut}`).toEqual(prefixQuote);
          expect(fullResult.quotations[qIdx], `quote attribution mutated at cutoff ${cut}`).toEqual(
            prefixResult.quotations[qIdx],
          );
        }
      }
    }

    // Specifically verify split-quote sentence termination:
    // `"Wait!" said Julian Novak.` must NOT merge with `"We should check the tide first."`
    const waitQuote = fullQuotes.find((q) => q.text.includes('Wait!'));
    expect(waitQuote).toBeDefined();
    expect(waitQuote!.text).toBe('Wait!');
    expect(waitQuote!.spans).toHaveLength(1);
  });

  it('never mutates earlier quotation attributions when later text reveals the first-person narrator name', () => {
    const firstPersonSegments = [
      'Chapter One.\n\n',
      'Julian Novak lit the cabin lantern and Julian Novak unrolled the map.\n\n',
      '"Did you bring the compass?" asked Julian Novak.\n\n',
      '"Right here," I said.\n\n',
      '"Set it by the chart."\n\n',
      'I shrugged. "The needle is steady."\n\n',
      '"Good, keep watching it."\n\n',
      'Chapter Two.\n\n',
      'My name is Clara Vance, and Clara Vance had charted this coast for years.\n\n',
      '"Listen carefully, Clara," Julian Novak said to me.\n\n',
      'I nodded. "I am ready."\n\n',
      '"Then let us cast off," I added.\n',
    ];

    const fullStory = firstPersonSegments.join('');
    const fullResult = analyzeStory({ text: fullStory });
    const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

    // Early narrator turns remain abstained in the full text even after Clara Vance is revealed in Chapter Two
    expect(fullResult.quotations[1]!.characterId).toBeNull();
    expect(fullResult.quotations[3]!.characterId).toBeNull();
    // Companion's alternating untagged turns before Chapter Two still attribute to Julian Novak
    expect(allNamesOf(fullById.get(fullResult.quotations[2]!.characterId!)!).has('julian novak')).toBe(true);
    expect(allNamesOf(fullById.get(fullResult.quotations[4]!.characterId!)!).has('julian novak')).toBe(true);
    // Narrator turns after Chapter Two's reveal attribute to Clara Vance
    expect(allNamesOf(fullById.get(fullResult.quotations[6]!.characterId!)!).has('clara vance')).toBe(true);
    expect(allNamesOf(fullById.get(fullResult.quotations[7]!.characterId!)!).has('clara vance')).toBe(true);

    let prefixLen = 0;
    for (let segIdx = 0; segIdx < firstPersonSegments.length; segIdx += 1) {
      prefixLen += firstPersonSegments[segIdx]!.length;
      const prefix = fullStory.slice(0, prefixLen);
      const prefixResult = analyzeStory({ text: prefix });
      for (let qIdx = 0; qIdx < prefixResult.quotations.length; qIdx += 1) {
        expect(fullResult.quotations[qIdx]).toEqual(prefixResult.quotations[qIdx]);
      }
    }
  });

  it('invalidates activePair in a three-party window when a vocative addressee conflicts with activePair, and preserves prefix invariance', () => {
    const segments = [
      'Clara Vance, Julian Novak, and Captain Orlov met on the quay.\n',
      'Clara Vance checked the lantern while Julian Novak coiled the line and Captain Orlov watched the fog.\n\n',
      '"The tide is turning," said Clara Vance.\n\n',
      '"We should leave before dusk," replied Julian Novak.\n\n',
      '"Clara, check the barometer," said Captain Orlov.\n\n',
      '"Clara, bring the chart too!"\n\n',
      '"I have it right here," answered Clara Vance.\n',
    ];

    const fullStory = segments.join('');
    const fullResult = analyzeStory({ text: fullStory });
    const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

    // After three distinct speakers (Clara -> Julian -> Orlov) with Orlov addressing Clara outside
    // activePair [Julian, Orlov], the untagged turn addressing Clara must not blindly alternate back
    // to Julian Novak or bootstrap a wrong speaker.
    expect(fullResult.quotations[3]!.characterId).toBeNull();
    // Subsequent explicit tag re-anchors cleanly to Clara Vance
    expect(allNamesOf(fullById.get(fullResult.quotations[4]!.characterId!)!).has('clara vance')).toBe(true);

    let prefixLen = 0;
    for (let segIdx = 0; segIdx < segments.length; segIdx += 1) {
      prefixLen += segments[segIdx]!.length;
      const prefix = fullStory.slice(0, prefixLen);
      const prefixResult = analyzeStory({ text: prefix });
      for (let qIdx = 0; qIdx < prefixResult.quotations.length; qIdx += 1) {
        expect(fullResult.quotations[qIdx]).toEqual(prefixResult.quotations[qIdx]);
      }
    }
  });

  it('prevents low-confidence scene bootstrap from locking activePair across multi-party turns', () => {
    const story = [
      'Clara Vance, Julian Novak, and Captain Orlov stood on the pier.\n',
      'Clara Vance checked the mooring while Julian Novak coiled the line and Captain Orlov watched the fog.\n\n',
      '"Check the bow line," said Clara Vance.\n\n',
      '"It is secure," replied Julian Novak.\n\n',
      '"Clara, watch the fog," said Captain Orlov.\n\n',
      '"Clara, stay back!"\n\n',
      '"The channel is clear," said Captain Orlov.\n\n',
      '"Understood."\n',
    ].join('');

    const result = analyzeStory({ text: story });
    const byId = new Map(result.characters.map((c) => [c.id, c]));

    // Turn 4 (after Clara -> Julian -> Orlov with Orlov addressing Clara outside [Julian, Orlov])
    // invalidates activePair and suppresses bootstrap rather than locking onto a wrong pair
    expect(result.quotations[3]!.characterId).toBeNull();
    // Turn 5 re-anchors explicitly to Captain Orlov
    expect(allNamesOf(byId.get(result.quotations[4]!.characterId!)!).has('captain orlov')).toBe(true);
    // Turn 6 does not resurrect the invalidated stale pair
    expect(result.quotations[5]!.characterId).toBeNull();
  });

  it('guards same-paragraph continuation when an intervening non-auxiliary action beat introduces a conflicting pronoun cue', () => {
    const story = [
      'Clara Vance stood by the harbor lantern. Clara Vance checked the chart.\n\n',
      '"Stay close to the quay," said Clara Vance. He shook his head. "Not tonight."\n',
    ].join('');

    const result = analyzeStory({ text: story });
    const byId = new Map(result.characters.map((c) => [c.id, c]));

    expect(allNamesOf(byId.get(result.quotations[0]!.characterId!)!).has('clara vance')).toBe(true);
    // Intervening "He shook his head." conflicts with Clara's female gender, so same-paragraph
    // continuation must abstain rather than misattributing the second quote to Clara Vance.
    expect(result.quotations[1]!.characterId).toBeNull();
  });

  it('causally re-evaluates first-person narrator when a self-introduction overtakes an earlier noisy vocative vote, without mutating earlier turns', () => {
    const segments = [
      'Chapter One.\n\n',
      'Julian Novak and Victor Hale stood by the railing. Julian Novak lit a match while Victor Hale watched the pier.\n\n',
      '"Look at the signal, Victor," Julian Novak said to me.\n\n',
      '"Are you ready, Victor?" asked Julian Novak.\n\n',
      '"Almost ready," I replied.\n\n',
      'Chapter Two.\n\n',
      'My name is Clara Vance, and Clara Vance had navigated this harbor for years.\n\n',
      '"The wind is rising," I said.\n',
    ];

    const fullStory = segments.join('');
    const fullResult = analyzeStory({ text: fullStory });
    const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

    // Before Chapter Two, two noisy vocative votes temporarily resolved "I" to Victor Hale
    expect(allNamesOf(fullById.get(fullResult.quotations[2]!.characterId!)!).has('victor hale')).toBe(true);
    // Once Clara Vance explicitly self-introduces in Chapter Two, subsequent "I" turns causally
    // re-evaluate to Clara Vance while the earlier turn remains untouched
    expect(allNamesOf(fullById.get(fullResult.quotations[3]!.characterId!)!).has('clara vance')).toBe(true);

    let prefixLen = 0;
    for (let segIdx = 0; segIdx < segments.length; segIdx += 1) {
      prefixLen += segments[segIdx]!.length;
      const prefix = fullStory.slice(0, prefixLen);
      const prefixResult = analyzeStory({ text: prefix });
      for (let qIdx = 0; qIdx < prefixResult.quotations.length; qIdx += 1) {
        expect(fullResult.quotations[qIdx]).toEqual(prefixResult.quotations[qIdx]);
      }
    }
  });

  it('excludes explicit third-person speakers from indirect vocative narrator votes', () => {
    const story = [
      'Julian Novak and Victor Hale stood by the cabin door. Julian Novak checked the lock while Victor Hale waited.\n\n',
      '"The lantern is lit," said Victor Hale.\n\n',
      '"Watch the tide, Victor," Julian Novak said to me.\n\n',
      '"Stay alert, Victor," asked Julian Novak.\n\n',
      '"I will," I replied.\n',
    ].join('');

    const result = analyzeStory({ text: story });
    // Victor Hale already spoke via an explicit third-person tag, so noisy vocatives must not
    // resolve "I" to Victor Hale.
    expect(result.quotations[3]!.characterId).toBeNull();
  });

  it('ranks same-sex third-person pronoun candidates by syntactic subject, immediate clause ownership, and explicit addressee exclusion with strict prefix invariance', () => {
    const segments = [
      'Miss Clara Vance and Miss Elena Reyes waited in the conservatory. Miss Clara Vance adjusted her shawl while Miss Elena Reyes watched the garden.\n\n',
      'Miss Clara Vance watched Miss Elena Reyes across the room. "We should leave before dusk," she said.\n\n',
      'Miss Clara Vance sat down, and Miss Elena Reyes rose. "Wait a moment longer," she replied.\n\n',
      'Mr. Julian Novak and Mr. Victor Hale arrived by the gate. Mr. Julian Novak stepped inside the hall and found Mr. Victor Hale near the stairs. "The carriage is ready," he said to Mr. Victor Hale.\n\n',
      'Later, Miss Clara Vance, who had just met Miss Elena Reyes, smiled. "The rain has stopped," she added.\n',
    ];

    const fullStory = segments.join('');
    const fullResult = analyzeStory({ text: fullStory });
    const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

    expect(fullResult.quotations).toHaveLength(4);
    // 1. Transitive subject beats direct object ("Miss Clara Vance watched Miss Elena Reyes")
    expect(allNamesOf(fullById.get(fullResult.quotations[0]!.characterId!)!).has('miss clara vance')).toBe(true);
    // 2. Immediate coordinated clause subject beats earlier clause subject ("... and Miss Elena Reyes rose")
    expect(allNamesOf(fullById.get(fullResult.quotations[1]!.characterId!)!).has('miss elena reyes')).toBe(true);
    // 3. Coordinated VP subject beats direct object and excludes explicit addressee ("said to Mr. Victor Hale")
    expect(allNamesOf(fullById.get(fullResult.quotations[2]!.characterId!)!).has('mr. julian novak')).toBe(true);
    // 4. Main-clause subject beats object inside relative clause ("who had just met Miss Elena Reyes")
    expect(allNamesOf(fullById.get(fullResult.quotations[3]!.characterId!)!).has('miss clara vance')).toBe(true);

    // Strict no-spoiler prefix invariance across every segment boundary
    let prefixLen = 0;
    for (let segIdx = 0; segIdx < segments.length; segIdx += 1) {
      prefixLen += segments[segIdx]!.length;
      const prefix = fullStory.slice(0, prefixLen);
      const prefixResult = analyzeStory({ text: prefix });
      for (let qIdx = 0; qIdx < prefixResult.quotations.length; qIdx += 1) {
        expect(fullResult.quotations[qIdx]).toEqual(prefixResult.quotations[qIdx]);
      }
    }
  });

  it('attaches first-person narrator quotes to the named narrator via bidirectional vocative replies and narrative reactions with strict prefix invariance', () => {
    const segments = [
      'Dr. Marcus Hale and Owen Vance walked along the quay. Dr. Marcus Hale checked his watch while Owen Vance watched the tide.\n\n',
      '"We should board soon," I said.\n\n',
      '"There is no hurry, Owen," Dr. Marcus Hale replied.\n\n',
      '"The fog is thickening," I said.\n\n',
      '"Keep your coat closed, Owen," Dr. Marcus Hale warned.\n\n',
      '"I will," I answered.\n\n',
      'Dr. Marcus Hale pointed toward the pier. "Look at the lantern, Owen," he said.\n\n',
      'I nodded in silence.\n\n',
      '"We leave at dawn," I said.\n',
    ];

    const fullStory = segments.join('');
    const fullResult = analyzeStory({ text: fullStory });
    const owen = fullResult.characters.find((c) => allNamesOf(c).has('owen vance'));
    expect(owen).toBeDefined();

    // After two bidirectional vocative votes ("We should board soon," I said -> "..., Owen," Hale replied;
    // "The fog is thickening," I said -> "..., Owen," Hale warned), subsequent "I" turns attach to Owen Vance.
    expect(fullResult.quotations[4]!.characterId).toBe(owen!.id);
    expect(fullResult.quotations[6]!.characterId).toBe(owen!.id);

    // Strict no-spoiler prefix invariance across every segment boundary
    let prefixLen = 0;
    for (let segIdx = 0; segIdx < segments.length; segIdx += 1) {
      prefixLen += segments[segIdx]!.length;
      const prefix = fullStory.slice(0, prefixLen);
      const prefixResult = analyzeStory({ text: prefix });
      for (let qIdx = 0; qIdx < prefixResult.quotations.length; qIdx += 1) {
        expect(fullResult.quotations[qIdx]).toEqual(prefixResult.quotations[qIdx]);
      }
    }
  });

  it('resolves unpromoted generic demographic phrases in explicit tags as gendered anaphora with strict prefix invariance', () => {
    const segments = [
      'Mr. Julian Novak and Miss Clara Vance waited inside the boathouse. Mr. Julian Novak wound his watch while Miss Clara Vance folded her shawl.\n\n',
      '"The lantern is ready," said the old man.\n\n',
      '"Then let us go," replied the girl.\n\n',
      '"Mind the wet steps," the young woman murmured.\n\n',
      'Later, Dr. Marcus Hale arrived at the quay and Dr. Marcus Hale hailed them. "Good evening," said the gentleman.\n\n',
      'A newcomer stepped from the mist. "Who goes there?" asked the strange boy.\n\n',
      '"Step aside," said the man in the coat.\n',
    ];

    const fullStory = segments.join('');
    const fullResult = analyzeStory({ text: fullStory });
    const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

    expect(fullResult.quotations).toHaveLength(6);
    // 1. "said the old man" (unpromoted single mention) -> Mr. Julian Novak (male)
    expect(allNamesOf(fullById.get(fullResult.quotations[0]!.characterId!)!).has('mr. julian novak')).toBe(true);
    // 2. "replied the girl" -> Miss Clara Vance (female)
    expect(allNamesOf(fullById.get(fullResult.quotations[1]!.characterId!)!).has('miss clara vance')).toBe(true);
    // 3. "the young woman murmured" (non-inverted tag) -> Miss Clara Vance (female)
    expect(allNamesOf(fullById.get(fullResult.quotations[2]!.characterId!)!).has('miss clara vance')).toBe(true);
    // 4. After Dr. Marcus Hale enters, "said the gentleman" -> Dr. Marcus Hale
    expect(allNamesOf(fullById.get(fullResult.quotations[3]!.characterId!)!).has('dr. marcus hale')).toBe(true);
    // 5. Contrastive adjective ("the strange boy") does not resolve as bare anaphora
    expect(fullResult.quotations[4]!.characterId).toBeNull();
    // 6. Restrictive post-modifier ("the man in the coat") does not resolve as bare anaphora
    expect(fullResult.quotations[5]!.characterId).toBeNull();

    // Strict no-spoiler prefix invariance across every segment boundary
    let prefixLen = 0;
    for (let segIdx = 0; segIdx < segments.length; segIdx += 1) {
      prefixLen += segments[segIdx]!.length;
      const prefix = fullStory.slice(0, prefixLen);
      const prefixResult = analyzeStory({ text: prefix });
      for (let qIdx = 0; qIdx < prefixResult.quotations.length; qIdx += 1) {
        expect(fullResult.quotations[qIdx]).toEqual(prefixResult.quotations[qIdx]);
      }
    }
  });

  it('prefers matching-gender named scene speakers over promoted lowercase demographic clusters with strict prefix invariance', () => {
    const segments = [
      'Miss Clara Vance and Mr. Julian Novak stood beside the harbor lantern. Miss Clara Vance adjusted her coat while Mr. Julian Novak checked the timetable.\n\n',
      '"The ferry is late," said the old gentleman.\n\n',
      '"We can wait under the awning," replied the girl.\n\n',
      '"The wind is rising," said the old gentleman.\n\n',
      '"Then bring the lamp closer," the girl murmured.\n\n',
      '"I have the matches here," answered the old gentleman.\n\n',
      '"Good, light it quickly," said the girl.\n',
    ];

    const fullStory = segments.join('');
    const fullResult = analyzeStory({ text: fullStory });
    const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

    // Confirm both lowercase demographic phrases were actually promoted as clusters
    expect(fullResult.characters.some((c) => c.mainName.toLowerCase() === 'the old gentleman')).toBe(true);
    expect(fullResult.characters.some((c) => c.mainName.toLowerCase() === 'the girl')).toBe(true);

    expect(fullResult.quotations).toHaveLength(6);
    // All male demographic tags resolve to Mr. Julian Novak instead of "the old gentleman"
    expect(allNamesOf(fullById.get(fullResult.quotations[0]!.characterId!)!).has('mr. julian novak')).toBe(true);
    expect(allNamesOf(fullById.get(fullResult.quotations[2]!.characterId!)!).has('mr. julian novak')).toBe(true);
    expect(allNamesOf(fullById.get(fullResult.quotations[4]!.characterId!)!).has('mr. julian novak')).toBe(true);
    // All female demographic tags resolve to Miss Clara Vance instead of "the girl"
    expect(allNamesOf(fullById.get(fullResult.quotations[1]!.characterId!)!).has('miss clara vance')).toBe(true);
    expect(allNamesOf(fullById.get(fullResult.quotations[3]!.characterId!)!).has('miss clara vance')).toBe(true);
    expect(allNamesOf(fullById.get(fullResult.quotations[5]!.characterId!)!).has('miss clara vance')).toBe(true);

    // Strict no-spoiler prefix invariance across every segment boundary
    let prefixLen = 0;
    for (let segIdx = 0; segIdx < segments.length; segIdx += 1) {
      prefixLen += segments[segIdx]!.length;
      const prefix = fullStory.slice(0, prefixLen);
      const prefixResult = analyzeStory({ text: prefix });
      for (let qIdx = 0; qIdx < prefixResult.quotations.length; qIdx += 1) {
        expect(fullResult.quotations[qIdx]).toEqual(prefixResult.quotations[qIdx]);
      }
    }
  });

  it('falls back to promoted lowercase demographic clusters when no matching-gender named speaker is in the scene, with strict prefix invariance', () => {
    const segments = [
      'Miss Clara Vance entered the quiet library and Miss Clara Vance set down her ledger.\n\n',
      '"Mind the damp flagstones," said the old man.\n\n',
      '"I will be careful," replied Miss Clara Vance.\n\n',
      '"The shutters are bolted for the night," said the old man.\n\n',
      'CHAPTER II\n\n',
      'Mr. Julian Novak knocked at the door and Mr. Julian Novak waited on the step. "Is Miss Clara Vance at home?" asked Mr. Julian Novak.\n\n',
      '"No, sir, she left an hour ago," replied the girl.\n\n',
      '"Tell her I called," said Mr. Julian Novak.\n\n',
      '"I certainly will," answered the girl.\n',
    ];

    const fullStory = segments.join('');
    const fullResult = analyzeStory({ text: fullStory });
    const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

    expect(fullResult.quotations).toHaveLength(7);
    // Scene 1: no named male character exists; once promoted (2nd mention), "the old man" receives the quote
    expect(fullResult.quotations[0]!.characterId).toBeNull();
    expect(allNamesOf(fullById.get(fullResult.quotations[1]!.characterId!)!).has('miss clara vance')).toBe(true);
    expect(allNamesOf(fullById.get(fullResult.quotations[2]!.characterId!)!).has('the old man')).toBe(true);
    // Scene 2 (after CHAPTER II): Miss Clara Vance is only mentioned inside quotes, not present in the scene;
    // once promoted (2nd mention), "the girl" receives the quote instead of Miss Clara Vance
    expect(allNamesOf(fullById.get(fullResult.quotations[3]!.characterId!)!).has('mr. julian novak')).toBe(true);
    expect(fullResult.quotations[4]!.characterId).toBeNull();
    expect(allNamesOf(fullById.get(fullResult.quotations[5]!.characterId!)!).has('mr. julian novak')).toBe(true);
    expect(allNamesOf(fullById.get(fullResult.quotations[6]!.characterId!)!).has('the girl')).toBe(true);

    // Strict no-spoiler prefix invariance across every segment boundary
    let prefixLen = 0;
    for (let segIdx = 0; segIdx < segments.length; segIdx += 1) {
      prefixLen += segments[segIdx]!.length;
      const prefix = fullStory.slice(0, prefixLen);
      const prefixResult = analyzeStory({ text: prefix });
      for (let qIdx = 0; qIdx < prefixResult.quotations.length; qIdx += 1) {
        expect(fullResult.quotations[qIdx]).toEqual(prefixResult.quotations[qIdx]);
      }
    }
  });

  it('keeps the previous speaker on close new paragraphs tagged with continuation verbs with strict prefix invariance', () => {
    const segments = [
      'Mr. Julian Novak and Mr. Victor Hale inspected the study. Mr. Julian Novak unrolled the parchment while Mr. Victor Hale held the lamp.\n\n',
      '"We must check the ledger tonight," Mr. Julian Novak told Mr. Victor Hale.\n\n',
      '"The ink is still wet on the final page," he added.\n\n',
      '"And the seal on the envelope was broken," he continued.\n\n',
      '"No one else had the key," he went on.\n\n',
      'Miss Clara Vance and Miss Elena Reyes waited in the hall. Miss Clara Vance adjusted her gloves while Miss Elena Reyes checked the clock.\n\n',
      '"The train leaves before noon," Miss Clara Vance said to Miss Elena Reyes.\n\n',
      '"Bring the green cloak as well," she resumed.\n',
    ];

    const fullStory = segments.join('');
    const fullResult = analyzeStory({ text: fullStory });
    const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

    expect(fullResult.quotations).toHaveLength(6);
    // Male continuation turns stay with Mr. Julian Novak instead of flipping to Mr. Victor Hale
    expect(allNamesOf(fullById.get(fullResult.quotations[0]!.characterId!)!).has('mr. julian novak')).toBe(true);
    expect(allNamesOf(fullById.get(fullResult.quotations[1]!.characterId!)!).has('mr. julian novak')).toBe(true);
    expect(allNamesOf(fullById.get(fullResult.quotations[2]!.characterId!)!).has('mr. julian novak')).toBe(true);
    expect(allNamesOf(fullById.get(fullResult.quotations[3]!.characterId!)!).has('mr. julian novak')).toBe(true);
    // Female continuation turn stays with Miss Clara Vance instead of flipping to Miss Elena Reyes
    expect(allNamesOf(fullById.get(fullResult.quotations[4]!.characterId!)!).has('miss clara vance')).toBe(true);
    expect(allNamesOf(fullById.get(fullResult.quotations[5]!.characterId!)!).has('miss clara vance')).toBe(true);

    // Strict no-spoiler prefix invariance across every segment boundary
    let prefixLen = 0;
    for (let segIdx = 0; segIdx < segments.length; segIdx += 1) {
      prefixLen += segments[segIdx]!.length;
      const prefix = fullStory.slice(0, prefixLen);
      const prefixResult = analyzeStory({ text: prefix });
      for (let qIdx = 0; qIdx < prefixResult.quotations.length; qIdx += 1) {
        expect(fullResult.quotations[qIdx]).toEqual(prefixResult.quotations[qIdx]);
      }
    }
  });

  it('ranks lastAddressee and same-paragraph lastSpeaker above non-subject pre-quote mentions and keeps nearest recency match on neutral verbs with strict prefix invariance', () => {
    const segments = [
      'Mr. Julian Novak, Mr. Victor Hale, and Mr. Arthur Pendelton met in the office. Mr. Julian Novak sat near the desk, Mr. Victor Hale stood by the door, and Mr. Arthur Pendelton signed the register.\n\n',
      '"Did you bring the map?" Mr. Julian Novak asked Mr. Victor Hale.\n\n',
      'The parcel from Mr. Arthur Pendelton lay on the table. "I left it in the carriage," he said.',
      ' A letter to Mr. Arthur Pendelton sat beside the lamp. "We can send it tomorrow," he said.\n\n',
      'CHAPTER II\n\n',
      'Mr. Arthur Pendelton waited by the window. Mr. Julian Novak opened the ledger. "The accounts are balanced," Mr. Julian Novak said.\n\n',
      '"Every figure matches the receipt," he said.\n',
    ];

    const fullStory = segments.join('');
    const fullResult = analyzeStory({ text: fullStory });
    const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

    expect(fullResult.quotations).toHaveLength(5);
    // 1. Explicit question from Mr. Julian Novak to Mr. Victor Hale
    expect(allNamesOf(fullById.get(fullResult.quotations[0]!.characterId!)!).has('mr. julian novak')).toBe(true);
    // 2. lastAddressee (Mr. Victor Hale) beats non-subject pre-quote mention ("from Mr. Arthur Pendelton")
    expect(allNamesOf(fullById.get(fullResult.quotations[1]!.characterId!)!).has('mr. victor hale')).toBe(true);
    // 3. same-paragraph lastSpeaker (Mr. Victor Hale) beats non-subject pre-quote mention ("to Mr. Arthur Pendelton")
    expect(allNamesOf(fullById.get(fullResult.quotations[2]!.characterId!)!).has('mr. victor hale')).toBe(true);
    // 4. Single-speaker quote in new chapter by Mr. Julian Novak
    expect(allNamesOf(fullById.get(fullResult.quotations[3]!.characterId!)!).has('mr. julian novak')).toBe(true);
    // 5. Neutral speech verb ("he said") keeps nearest narrative mention (Mr. Julian Novak) instead of skipping to Mr. Arthur Pendelton
    expect(allNamesOf(fullById.get(fullResult.quotations[4]!.characterId!)!).has('mr. julian novak')).toBe(true);

    // Strict no-spoiler prefix invariance across every segment boundary
    let prefixLen = 0;
    for (let segIdx = 0; segIdx < segments.length; segIdx += 1) {
      prefixLen += segments[segIdx]!.length;
      const prefix = fullStory.slice(0, prefixLen);
      const prefixResult = analyzeStory({ text: prefix });
      for (let qIdx = 0; qIdx < prefixResult.quotations.length; qIdx += 1) {
        expect(fullResult.quotations[qIdx]).toEqual(prefixResult.quotations[qIdx]);
      }
    }
  });
});
