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
});
