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

  it('keeps lastSpeaker in recency fallback after a vocative to a different-gender listener with strict prefix invariance', () => {
    const segments = [
      'Miss Elena Reyes waited near the garden gate. Miss Clara Vance and Mr. Victor Hale entered the conservatory. Miss Clara Vance set down the lantern while Mr. Victor Hale closed the glass door.\n\n',
      '"Victor, do not touch that ledger yet," Miss Clara Vance said.\n\n',
      '"We must check the seal before anyone arrives," she said.\n',
    ];

    const fullStory = segments.join('');
    const fullResult = analyzeStory({ text: fullStory });
    const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

    expect(fullResult.quotations).toHaveLength(2);
    // 1. Miss Clara Vance addresses Mr. Victor Hale by vocative
    expect(allNamesOf(fullById.get(fullResult.quotations[0]!.characterId!)!).has('miss clara vance')).toBe(true);
    // 2. Close new paragraph with "she said" keeps Miss Clara Vance instead of jumping back to Miss Elena Reyes
    expect(allNamesOf(fullById.get(fullResult.quotations[1]!.characterId!)!).has('miss clara vance')).toBe(true);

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

  it('recovers bounded null turns (1-turn parity, 2-turn alternation, >2-turn intervening mention only) with strict prefix invariance', () => {
    const segments = [
      'Clara Vance and Julian Novak stood on the quiet pier. Clara Vance held the lantern while Julian Novak checked the tide.\n\n',
      '"Did the ferry leave?" asked Clara Vance.\n\n',
      '"Ten minutes ago," replied Julian Novak.\n\n',
      '"Step aside," said the man in the hat.\n\n',
      '"Then we wait for the morning boat."\n\n',
      '"Mind the rope," said the woman in the cloak.\n\n',
      '"Watch the fog," said the boy in the cap.\n\n',
      '"We should shelter inside the boathouse."\n\n',
      '"Hold fast," said the girl in the shawl.\n\n',
      '"Stay back," said the gentleman with the cane.\n\n',
      '"Keep quiet," said the lady with the bag.\n\n',
      '"The lantern is nearly out."\n\n',
      '"Wait a moment," said the fellow with the bell.\n\n',
      '"Don\'t move," said the lad with the lamp.\n\n',
      '"Listen," said the maiden who waited.\n\n',
      'The heavy rain fell on the roof near Clara Vance.\n\n"I hear the bell now."\n',
    ];

    const fullStory = segments.join('');
    const fullResult = analyzeStory({ text: fullStory });
    const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

    expect(fullResult.quotations).toHaveLength(15);
    // Q0: Clara, Q1: Julian -> activePair = [Clara, Julian], lastSpeaker = Julian
    expect(allNamesOf(fullById.get(fullResult.quotations[0]!.characterId!)!).has('clara vance')).toBe(true);
    expect(allNamesOf(fullById.get(fullResult.quotations[1]!.characterId!)!).has('julian novak')).toBe(true);
    // Q2: blocked demographic -> null (consecutiveNullTurns = 1)
    expect(fullResult.quotations[2]!.characterId).toBeNull();
    // Q3: consecutiveNullTurns === 1 -> recovers parity-aligned lastSpeaker (Julian Novak) with low confidence
    expect(allNamesOf(fullById.get(fullResult.quotations[3]!.characterId!)!).has('julian novak')).toBe(true);
    expect(fullResult.quotations[3]!.confidence).toBe('low');
    // Q4 & Q5: two consecutive null turns (consecutiveNullTurns = 2)
    expect(fullResult.quotations[4]!.characterId).toBeNull();
    expect(fullResult.quotations[5]!.characterId).toBeNull();
    // Q6: consecutiveNullTurns === 2 -> alternates back to partner Clara Vance with low confidence
    expect(allNamesOf(fullById.get(fullResult.quotations[6]!.characterId!)!).has('clara vance')).toBe(true);
    expect(fullResult.quotations[6]!.confidence).toBe('low');
    // Q7, Q8, Q9: three consecutive null turns (consecutiveNullTurns = 3 > 2)
    expect(fullResult.quotations[7]!.characterId).toBeNull();
    expect(fullResult.quotations[8]!.characterId).toBeNull();
    expect(fullResult.quotations[9]!.characterId).toBeNull();
    // Q10: >2 consecutive null turns with no intervening mention -> abstains instead of parity guessing
    expect(fullResult.quotations[10]!.characterId).toBeNull();
    // Q11..Q13: more null turns, then unique intervening narrative mention Clara Vance before Q14
    expect(allNamesOf(fullById.get(fullResult.quotations[14]!.characterId!)!).has('clara vance')).toBe(true);
    expect(fullResult.quotations[14]!.confidence).toBe('low');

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

  it('ranks Step 6c multi-candidate narrative mentions by recency and prefers unique intervening mentions with low confidence', () => {
    const segments = [
      'Clara Vance, Julian Novak, and Captain Orlov waited on the pier. Clara Vance checked the compass while Julian Novak watched the harbor and Captain Orlov inspected the ropes.\n\n',
      '"The tide is turning," said Clara Vance.\n\n',
      '"We can launch in five minutes."\n\n',
      'CHAPTER II\n\n',
      'Clara Vance, Julian Novak, and Captain Orlov entered the cabin. Clara Vance lit the stove while Captain Orlov locked the hatch and Julian Novak sat down.\n\n',
      '"Is the lantern filled?" asked Clara Vance.\n\n',
      'Captain Orlov stood by the doorway.\n\n',
      '"Filled to the brim."\n',
    ];

    const fullStory = segments.join('');
    const fullResult = analyzeStory({ text: fullStory });
    const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

    expect(fullResult.quotations).toHaveLength(4);
    // Scene 1 Q1: Step 6c has recentOthers.size > 1 (Julian Novak, Captain Orlov); picks most recent (Captain Orlov) with low confidence
    expect(allNamesOf(fullById.get(fullResult.quotations[1]!.characterId!)!).has('captain orlov')).toBe(true);
    expect(fullResult.quotations[1]!.confidence).toBe('low');
    // Scene 2 Q3: unique intervening mention (Captain Orlov) between Q2 and Q3 beats earlier Julian Novak
    expect(allNamesOf(fullById.get(fullResult.quotations[3]!.characterId!)!).has('captain orlov')).toBe(true);
    expect(fullResult.quotations[3]!.confidence).toBe('low');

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

  it('bridges 451 to 1200 character mid-scene gaps using lastAddressee, intervening narrative mentions, and non-bootstrap activePair', () => {
    const filler500 =
      'The harbor fog drifted slowly across the wooden pilings while the distant bell buoy rang out over the dark water. ' +
      'A cold breeze rattled the iron chains along the seawall and sent ripples across the sheltered basin where the fishing boats lay moored. ' +
      'High above the headland, the lighthouse beam swept through the mist in steady silent intervals, illuminating the wet slate roofs of the town ' +
      'and the narrow stone steps climbing toward the quiet upper terrace where no lamps were burning yet.';

    const segments = [
      'Clara Vance and Julian Novak stood on the pier. Clara Vance checked the chart while Julian Novak held the brass lamp.\n\n',
      '"Watch the tide, Julian," said Clara Vance.\n\n',
      `${filler500}\n\n`,
      '"It is already rising."\n\n',
      `${filler500}\n\n`,
      '"Then we must weigh anchor soon."\n\n',
      `${filler500} Inspector Hale appeared at the end of the pier and Inspector Hale waved a lantern.\n\n`,
      '"Wait for the dispatch!"\n',
    ];

    const fullStory = segments.join('');
    const fullResult = analyzeStory({ text: fullStory });
    const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

    expect(fullResult.quotations).toHaveLength(4);
    // Q1 (after >450-char beat): recovered via lastAddressee (Julian Novak)
    expect(allNamesOf(fullById.get(fullResult.quotations[1]!.characterId!)!).has('julian novak')).toBe(true);
    expect(fullResult.quotations[1]!.confidence).toBe('low');
    // Q2 (after >450-char beat <=900 chars, no intervening mention): recovered via non-bootstrap activePair alternation (Clara Vance)
    expect(allNamesOf(fullById.get(fullResult.quotations[2]!.characterId!)!).has('clara vance')).toBe(true);
    expect(fullResult.quotations[2]!.confidence).toBe('low');
    // Q3 (after >450-char beat with intervening Inspector Hale): recovered via intervening narrative mention (Inspector Hale)
    expect(allNamesOf(fullById.get(fullResult.quotations[3]!.characterId!)!).has('inspector hale')).toBe(true);
    expect(fullResult.quotations[3]!.confidence).toBe('low');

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

  it('recovers scene-opening untagged quotes from causal pre-quote sceneParticipants with 300-char priority and vocative exclusion', () => {
    const padding350 =
      'The rain fell steadily upon the slate roofs and ran in bright streams down the narrow cobbles of the quay. ' +
      'Along the stone wall, the iron rings glistened under the dim streetlamp while the tide crept higher against the mossy steps ' +
      'and the harbor bell tolled once through the mist beyond the breakwater.';

    const segments = [
      'Clara Vance and Julian Novak met in the hall. Clara Vance set down the ledger while Julian Novak folded the map.\n\n',
      'CHAPTER II\n\n',
      `Clara Vance walked past the archway. ${padding350} Julian Novak stepped onto the porch.\n\n`,
      '"The carriage has arrived."\n\n',
      'CHAPTER III\n\n',
      'Clara Vance waited by the window and Julian Novak stood near the fireplace.\n\n',
      '"Julian, close the shutters."\n\n',
      'CHAPTER IV\n\n',
      '"Who is at the gate?"\n',
    ];

    const fullStory = segments.join('');
    const fullResult = analyzeStory({ text: fullStory });
    const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

    expect(fullResult.quotations).toHaveLength(3);
    // Chapter II: Julian Novak is within 300 chars of quote, prioritized over earlier Clara Vance
    expect(allNamesOf(fullById.get(fullResult.quotations[0]!.characterId!)!).has('julian novak')).toBe(true);
    expect(fullResult.quotations[0]!.confidence).toBe('low');
    // Chapter III: Julian Novak is in vocativeSet, so scene-opening fallback picks Clara Vance
    expect(allNamesOf(fullById.get(fullResult.quotations[1]!.characterId!)!).has('clara vance')).toBe(true);
    expect(fullResult.quotations[1]!.confidence).toBe('low');
    // Chapter IV: no mentions after CHAPTER IV -> abstains cleanly
    expect(fullResult.quotations[2]!.characterId).toBeNull();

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

  it('recovers blocked same-paragraph continuations from intervening mentions, pronoun cues, and vocative activePair fallback', () => {
    const segments = [
      'Miss Clara Vance and Mr. Julian Novak stood in the study. Miss Clara Vance held the telegram while Mr. Julian Novak watched the door. Inspector Hale waited outside and Inspector Hale checked his watch.\n\n',
      '"Check the seal," said Miss Clara Vance. The envelope beside Inspector Hale had a red mark. "It is broken."\n\n',
      '"Look closer," said Miss Clara Vance. He frowned. "The wax is cracked."\n\n',
      '"Keep calm," said Miss Clara Vance.\n\n',
      '"We have time," replied Mr. Julian Novak. "Julian, we have none."\n',
    ];

    const fullStory = segments.join('');
    const fullResult = analyzeStory({ text: fullStory });
    const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

    expect(fullResult.quotations).toHaveLength(7);
    // Paragraph 1: intervening promoted character Inspector Hale blocks retaining Clara Vance -> Inspector Hale
    expect(allNamesOf(fullById.get(fullResult.quotations[0]!.characterId!)!).has('miss clara vance')).toBe(true);
    expect(allNamesOf(fullById.get(fullResult.quotations[1]!.characterId!)!).has('inspector hale')).toBe(true);
    expect(fullResult.quotations[1]!.confidence).toBe('low');
    // Paragraph 2: preBeatPronoun "He" conflicts with female Clara Vance -> resolves via resolveThirdPersonPronoun excluding Clara Vance
    expect(allNamesOf(fullById.get(fullResult.quotations[2]!.characterId!)!).has('miss clara vance')).toBe(true);
    expect(fullResult.quotations[3]!.characterId).not.toBeNull();
    expect(allNamesOf(fullById.get(fullResult.quotations[3]!.characterId!)!).has('miss clara vance')).toBe(false);
    expect(fullResult.quotations[3]!.confidence).toBe('low');
    // Paragraph 4: vocative "Julian" blocks retaining Julian Novak -> falls back to activePair partner Miss Clara Vance
    expect(allNamesOf(fullById.get(fullResult.quotations[5]!.characterId!)!).has('mr. julian novak')).toBe(true);
    expect(allNamesOf(fullById.get(fullResult.quotations[6]!.characterId!)!).has('miss clara vance')).toBe(true);
    expect(fullResult.quotations[6]!.confidence).toBe('low');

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

  it('assigns low confidence to demographic fallback attributions and post-modified demographic role tags with strict prefix invariance', () => {
    const segments = [
      'Miss Clara Vance entered the quiet station and Miss Clara Vance checked the clock.\n\n',
      '"The express is delayed," said the old gentleman.\n\n',
      '"How long must we wait?" replied Miss Clara Vance.\n\n',
      '"Twenty minutes at least," said the old gentleman.\n\n',
      '"Thank you," answered Miss Clara Vance.\n\n',
      '"Step back from the platform," warned the old gentleman.\n\n',
      '"The doors are closing," called the old gentleman in the gray coat.\n',
    ];

    const fullStory = segments.join('');
    const fullResult = analyzeStory({ text: fullStory });
    const fullById = new Map(fullResult.characters.map((c) => [c.id, c]));

    expect(fullResult.quotations).toHaveLength(6);
    // Q0: unpromoted 1st mention of "the old gentleman" -> abstains (null)
    expect(fullResult.quotations[0]!.characterId).toBeNull();
    // Q1: explicit named speaker Miss Clara Vance -> high confidence
    expect(allNamesOf(fullById.get(fullResult.quotations[1]!.characterId!)!).has('miss clara vance')).toBe(true);
    expect(fullResult.quotations[1]!.confidence).toBe('high');
    // Q2: demographicFallbackCluster fallback path (L2941) -> low confidence
    expect(allNamesOf(fullById.get(fullResult.quotations[2]!.characterId!)!).has('the old gentleman')).toBe(true);
    expect(fullResult.quotations[2]!.confidence).toBe('low');
    // Q3: explicit named speaker Miss Clara Vance -> high confidence
    expect(allNamesOf(fullById.get(fullResult.quotations[3]!.characterId!)!).has('miss clara vance')).toBe(true);
    expect(fullResult.quotations[3]!.confidence).toBe('high');
    // Q4: preferPromotedDemographic path (activePair contains "the old gentleman") -> low confidence
    expect(allNamesOf(fullById.get(fullResult.quotations[4]!.characterId!)!).has('the old gentleman')).toBe(true);
    expect(fullResult.quotations[4]!.confidence).toBe('low');
    // Q5: post-modified demographic role tag ("the old gentleman in the gray coat") -> low confidence
    expect(allNamesOf(fullById.get(fullResult.quotations[5]!.characterId!)!).has('the old gentleman')).toBe(true);
    expect(fullResult.quotations[5]!.confidence).toBe('low');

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

  it('bounds post-quote windows at semicolons, coordinated clauses, and next-quote pre-tags while prioritizing introductory pre-quote tags', () => {
    const story = [
      'Clara Vance and Julian Novak examined the brass compass in the study.\n',
      'Clara Vance adjusted the lens while Julian Novak unrolled the harbor chart.\n\n',
      'Clara Vance said, "I have found the north channel," and Julian Novak asked her to mark the reef.\n\n',
      'Clara Vance said, "We are ready to depart." Julian Novak replied, "Almost ready."\n\n',
      'Clara Vance declared: "The tide turns at dawn." Julian Novak asked if the lantern had oil.\n\n',
      '"Hold the helm." Clara Vance said; Julian Novak answered, "Steady as she goes."\n\n',
      '"Wait," Clara Vance smiled and said.\n\n',
      'Julian Novak asked about the map. "Here," Clara Vance replied.\n\n',
      'Julian Novak asked about the map. Turning to the desk, "Here," Clara Vance replied.\n\n',
      'When Julian Novak asked about the tide, "We sail at dawn," Clara Vance replied.\n',
    ].join('');

    const fullResult = analyzeStory({ text: story });
    const byId = new Map(fullResult.characters.map((c) => [c.id, c]));

    expect(fullResult.quotations).toHaveLength(10);

    // Q0: introductory pre-quote tag + coordinated post-quote clause (", and Julian Novak asked...") -> Clara Vance (high)
    expect(allNamesOf(byId.get(fullResult.quotations[0]!.characterId!)!).has('clara vance')).toBe(true);
    expect(fullResult.quotations[0]!.confidence).toBe('high');

    // Q1 & Q2: adjacent same-paragraph quotes where Q2 has its own introductory pre-quote tag
    expect(allNamesOf(byId.get(fullResult.quotations[1]!.characterId!)!).has('clara vance')).toBe(true);
    expect(fullResult.quotations[1]!.confidence).toBe('high');
    expect(allNamesOf(byId.get(fullResult.quotations[2]!.characterId!)!).has('julian novak')).toBe(true);
    expect(fullResult.quotations[2]!.confidence).toBe('high');

    // Q3: introductory colon pre-quote tag followed by narration sentence with another character's speech verb
    expect(allNamesOf(byId.get(fullResult.quotations[3]!.characterId!)!).has('clara vance')).toBe(true);
    expect(fullResult.quotations[3]!.confidence).toBe('high');

    // Q4 & Q5: semicolon separates post-quote tag of Q4 from introductory pre-quote tag of Q5
    expect(allNamesOf(byId.get(fullResult.quotations[4]!.characterId!)!).has('clara vance')).toBe(true);
    expect(fullResult.quotations[4]!.confidence).toBe('high');
    expect(allNamesOf(byId.get(fullResult.quotations[5]!.characterId!)!).has('julian novak')).toBe(true);
    expect(fullResult.quotations[5]!.confidence).toBe('high');

    // Q6: compound predicate without a comma ("Clara Vance smiled and said.") stays in post-quote window
    expect(allNamesOf(byId.get(fullResult.quotations[6]!.characterId!)!).has('clara vance')).toBe(true);
    expect(fullResult.quotations[6]!.confidence).toBe('high');

    // Q7: completed prior sentence does not override legitimate post-quote tag
    expect(allNamesOf(byId.get(fullResult.quotations[7]!.characterId!)!).has('clara vance')).toBe(true);
    expect(fullResult.quotations[7]!.confidence).toBe('high');

    // Q8: earlier sentence with speech verb + comma-ended participial phrase does not override post-quote tag
    expect(allNamesOf(byId.get(fullResult.quotations[8]!.characterId!)!).has('clara vance')).toBe(true);
    expect(fullResult.quotations[8]!.confidence).toBe('high');

    // Q9: subordinate pre-quote clause ("When Julian Novak asked...") does not override post-quote tag
    expect(allNamesOf(byId.get(fullResult.quotations[9]!.characterId!)!).has('clara vance')).toBe(true);
    expect(fullResult.quotations[9]!.confidence).toBe('high');

    // Explicit quotation spans test (e.g., adjacent question/comma quotes separated by `;` or pre-tag)
    const explicitStory = [
      'Clara Vance and Julian Novak stood on the pier. Clara Vance held the rope while Julian Novak watched the boat.\n\n',
      'Clara Vance asked, "Are we ready?" Julian Novak replied, "Almost ready."\n\n',
      '"Hold the line," Clara Vance said; Julian Novak answered, "Got it."\n',
    ].join('');
    const q1Text = 'Are we ready?';
    const q2Text = 'Almost ready.';
    const q3Text = 'Hold the line,';
    const q4Text = 'Got it.';
    const explicitQuotes = [q1Text, q2Text, q3Text, q4Text].map((qt, idx) => {
      const start = explicitStory.indexOf(qt);
      return { id: `eq-${idx + 1}`, text: qt, spans: [{ start, end: start + qt.length }] };
    });
    const explicitResult = analyzeStory({ text: explicitStory, quotations: explicitQuotes });
    const expById = new Map(explicitResult.characters.map((c) => [c.id, c]));
    expect(allNamesOf(expById.get(explicitResult.quotations[0]!.characterId!)!).has('clara vance')).toBe(true);
    expect(explicitResult.quotations[0]!.confidence).toBe('high');
    expect(allNamesOf(expById.get(explicitResult.quotations[1]!.characterId!)!).has('julian novak')).toBe(true);
    expect(explicitResult.quotations[1]!.confidence).toBe('high');
    expect(allNamesOf(expById.get(explicitResult.quotations[2]!.characterId!)!).has('clara vance')).toBe(true);
    expect(explicitResult.quotations[2]!.confidence).toBe('high');
    expect(allNamesOf(expById.get(explicitResult.quotations[3]!.characterId!)!).has('julian novak')).toBe(true);
    expect(explicitResult.quotations[3]!.confidence).toBe('high');

    // Character-by-character causal no-spoiler check across every completed paragraph
    const fullQuotes = extractQuotations(story);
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

    for (let cut = 1; cut <= story.length; cut += 1) {
      const prefix = story.slice(0, cut);
      const prefixQuotes = extractQuotations(prefix);
      const prefixResult = analyzeStory({ text: prefix });
      for (let qIdx = 0; qIdx < prefixQuotes.length; qIdx += 1) {
        const lastEnd = prefixQuotes[qIdx]!.spans[prefixQuotes[qIdx]!.spans.length - 1]!.end;
        if (enclosingParaEnd(lastEnd) <= cut) {
          expect(fullQuotes[qIdx], `quote span mutated at cutoff ${cut}`).toEqual(prefixQuotes[qIdx]);
          expect(fullResult.quotations[qIdx], `quote attribution mutated at cutoff ${cut}`).toEqual(
            prefixResult.quotations[qIdx],
          );
        }
      }
    }
  });

  it('resolves relative-pronoun "who" antecedents across matrix prepositions without breaking non-relative prepositional guards', () => {
    const paragraphs = [
      'Arthur Calder and Julian Novak stood near the harbor wall. Arthur Calder checked his watch while Julian Novak studied the chart. Clara Vance joined them by the lantern. Clara Vance adjusted her coat.\n\n',
      // 1. "at <Name>, who said," — antecedent after "at" must beat matrix pronoun "he"
      'Arthur Calder hesitated on the steps; he looked guiltily at Julian Novak, who said, "We should cast off before dusk."\n\n',
      // 2. "with <Name>, who replied," — antecedent after "with" must beat matrix pronoun "he"
      'He found himself standing by the rail with Clara Vance, who replied, "The tide is already turning."\n\n',
      // 3. "by <Name>, who said with a faint smile," — passive agent after "by"
      'The silence was broken by Julian Novak, who said with a faint smile, "Then we have no time to lose."\n\n',
      // 4. Negative control: without "who", prepositional object ("at Clara Vance") must NOT steal subject from Arthur Calder
      'Arthur Calder glanced at Clara Vance and said, "Bring the compass."\n',
    ];
    const fullText = paragraphs.join('');
    const fullResult = analyzeStory({ text: fullText });
    const byId = new Map(fullResult.characters.map((c) => [c.id, c]));

    expect(fullResult.quotations).toHaveLength(4);
    expect(allNamesOf(byId.get(fullResult.quotations[0]!.characterId!)!).has('julian novak')).toBe(true);
    expect(fullResult.quotations[0]!.confidence).toBe('high');

    expect(allNamesOf(byId.get(fullResult.quotations[1]!.characterId!)!).has('clara vance')).toBe(true);
    expect(fullResult.quotations[1]!.confidence).toBe('high');

    expect(allNamesOf(byId.get(fullResult.quotations[2]!.characterId!)!).has('julian novak')).toBe(true);
    expect(fullResult.quotations[2]!.confidence).toBe('high');

    expect(allNamesOf(byId.get(fullResult.quotations[3]!.characterId!)!).has('arthur calder')).toBe(true);
    expect(fullResult.quotations[3]!.confidence).toBe('high');

    // Consecutive resolved turns connect Julian Novak and Clara Vance on the talks-to map
    const julian = fullResult.characters.find((c) => allNamesOf(c).has('julian novak'))!;
    const clara = fullResult.characters.find((c) => allNamesOf(c).has('clara vance'))!;
    const hasTalksTo = (fullResult.relations ?? []).some(
      (r) =>
        r.kind === 'talks-to' &&
        ((r.sourceCharacterId === julian.id && r.targetCharacterId === clara.id) ||
          (r.sourceCharacterId === clara.id && r.targetCharacterId === julian.id)),
    );
    expect(hasTalksTo).toBe(true);

    // Strict causal prefix invariance across paragraph boundaries
    let prefixLen = 0;
    for (const para of paragraphs) {
      prefixLen += para.length;
      const prefixResult = analyzeStory({ text: fullText.slice(0, prefixLen) });
      for (let i = 0; i < prefixResult.quotations.length; i += 1) {
        expect(fullResult.quotations[i]).toEqual(prefixResult.quotations[i]);
      }
    }
  });
});
