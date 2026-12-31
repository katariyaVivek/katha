import { describe, expect, it } from 'vitest';
import {
  analyzeStory,
  buildFamilyTree,
  extractCharacterSurname,
  type FamilyLink,
} from '../src/analysis/index.ts';
import {
  buildWhosWhoFamilyTreeFromCharacters,
  type WhosWhoCharacter,
} from '../src/analysis/whos-who.ts';

describe('src/analysis/family-tree.ts', () => {
  it('extracts surnames from full names and honorifics while ignoring bare given names', () => {
    expect(extractCharacterSurname('Clara Vance')).toBe('Vance');
    expect(extractCharacterSurname('Mrs. Margaret Vance')).toBe('Vance');
    expect(extractCharacterSurname('Dr. Vance')).toBe('Vance');
    expect(extractCharacterSurname('Captain Orlov')).toBe('Orlov');
    expect(extractCharacterSurname('Clara')).toBeNull();
    expect(extractCharacterSurname('Mr.')).toBeNull();
    expect(extractCharacterSurname('Clara', ['Miss Vance'])).toBe('Vance');
  });

  it('returns an empty family list when a book has no explicit kinship links, even if characters share a surname', () => {
    const noFamilyText = [
      'Clara Vance greeted Julian Novak at the harbor gate.',
      'Arthur Vance spoke with Julian Novak about the weather.',
      '"Good morning, Julian," said Clara Vance.',
      '"Good morning, Clara," replied Julian Novak.',
      'Dr. Elena Reyes examined the barometer beside Inspector Hale.',
    ].join('\n');

    const analysis = analyzeStory({ text: noFamilyText });
    const tree = buildFamilyTree(analysis);
    expect(tree.families).toEqual([]);
  });

  it('ignores non-kinship explicit social/role relations such as friend, doctor, and employer', () => {
    const tree = buildFamilyTree({
      characters: [
        { id: 'c1', mainName: 'Clara Vance', firstAppearanceOffset: 0 },
        { id: 'c2', mainName: 'Julian Novak', firstAppearanceOffset: 25 },
        { id: 'c3', mainName: 'Dr. Elena Reyes', firstAppearanceOffset: 60 },
      ],
      relations: [
        {
          sourceCharacterId: 'c1',
          targetCharacterId: 'c2',
          kind: 'explicit',
          label: 'friend of',
          count: 2,
          evidenceOffset: 20,
        },
        {
          sourceCharacterId: 'c3',
          targetCharacterId: 'c1',
          kind: 'explicit',
          label: 'doctor of',
          count: 1,
          evidenceOffset: 60,
        },
      ],
    });

    expect(tree.families).toEqual([]);
  });

  it('builds a multi-generation family tree from explicit kinship words and attaches surname-sharing members as weak evidence only', () => {
    const tree = buildFamilyTree({
      characters: [
        { id: 'c1', mainName: 'Mr. Henry Vance', firstAppearanceOffset: 0 },
        { id: 'c2', mainName: 'Mrs. Margaret Vance', firstAppearanceOffset: 20 },
        { id: 'c3', mainName: 'Clara Vance', firstAppearanceOffset: 45 },
        { id: 'c4', mainName: 'Owen Vance', firstAppearanceOffset: 90 },
        { id: 'c5', mainName: 'Arthur Vance', firstAppearanceOffset: 140 },
        { id: 'c6', mainName: 'Julian Novak', firstAppearanceOffset: 180 },
      ],
      relations: [
        { sourceCharacterId: 'c1', targetCharacterId: 'c2', kind: 'explicit', label: 'husband of', count: 1, evidenceOffset: 15 },
        { sourceCharacterId: 'c2', targetCharacterId: 'c1', kind: 'explicit', label: 'wife of', count: 1, evidenceOffset: 15 },
        { sourceCharacterId: 'c1', targetCharacterId: 'c3', kind: 'explicit', label: 'father of', count: 1, evidenceOffset: 40 },
        { sourceCharacterId: 'c3', targetCharacterId: 'c1', kind: 'explicit', label: 'daughter of', count: 1, evidenceOffset: 40 },
        { sourceCharacterId: 'c3', targetCharacterId: 'c4', kind: 'explicit', label: 'sister of', count: 1, evidenceOffset: 85 },
        { sourceCharacterId: 'c4', targetCharacterId: 'c3', kind: 'explicit', label: 'brother of', count: 1, evidenceOffset: 85 },
        // Non-kinship link to Julian Novak must not pull Julian into the Vance family
        { sourceCharacterId: 'c3', targetCharacterId: 'c6', kind: 'explicit', label: 'friend of', count: 1, evidenceOffset: 180 },
      ],
    });

    expect(tree.families).toHaveLength(1);
    const vance = tree.families[0]!;
    expect(vance.name).toBe('Vance family');
    expect(vance.surname).toBe('Vance');

    const memberById = new Map(vance.members.map((m) => [m.id, m]));
    expect(memberById.has('c6')).toBe(false);
    expect(memberById.size).toBe(5);

    // Parents on generation 0, children on generation 1
    expect(memberById.get('c1')?.generation).toBe(0);
    expect(memberById.get('c2')?.generation).toBe(0);
    expect(memberById.get('c3')?.generation).toBe(1);
    expect(memberById.get('c4')?.generation).toBe(1);

    // Arthur Vance shares the surname and is attached as weak evidence only
    expect(memberById.get('c5')?.isWeakMember).toBe(true);
    const weakLinks = vance.links.filter((l) => l.strength === 'weak');
    expect(weakLinks).toHaveLength(1);
    expect(weakLinks[0]).toMatchObject({
      targetId: 'c5',
      label: 'shared surname (weak)',
      strength: 'weak',
      evidenceOffset: 140,
    });

    // Explicit links precede weak links and carry exact evidence offsets
    const explicitLinks = vance.links.filter((l) => l.strength === 'explicit');
    expect(explicitLinks).toHaveLength(3);
    expect(explicitLinks.map((l) => l.label)).toContain('husband / wife');
    expect(explicitLinks.map((l) => l.label)).toContain('father / daughter');
    expect(explicitLinks.map((l) => l.label)).toContain('sister / brother');

    // Deterministic coordinates within SVG bounds
    expect(buildFamilyTree({
      characters: [
        { id: 'c1', mainName: 'Mr. Henry Vance', firstAppearanceOffset: 0 },
        { id: 'c2', mainName: 'Mrs. Margaret Vance', firstAppearanceOffset: 20 },
        { id: 'c3', mainName: 'Clara Vance', firstAppearanceOffset: 45 },
        { id: 'c4', mainName: 'Owen Vance', firstAppearanceOffset: 90 },
        { id: 'c5', mainName: 'Arthur Vance', firstAppearanceOffset: 140 },
        { id: 'c6', mainName: 'Julian Novak', firstAppearanceOffset: 180 },
      ],
      relations: [
        { sourceCharacterId: 'c1', targetCharacterId: 'c2', kind: 'explicit', label: 'husband of', count: 1, evidenceOffset: 15 },
        { sourceCharacterId: 'c2', targetCharacterId: 'c1', kind: 'explicit', label: 'wife of', count: 1, evidenceOffset: 15 },
        { sourceCharacterId: 'c1', targetCharacterId: 'c3', kind: 'explicit', label: 'father of', count: 1, evidenceOffset: 40 },
        { sourceCharacterId: 'c3', targetCharacterId: 'c1', kind: 'explicit', label: 'daughter of', count: 1, evidenceOffset: 40 },
        { sourceCharacterId: 'c3', targetCharacterId: 'c4', kind: 'explicit', label: 'sister of', count: 1, evidenceOffset: 85 },
        { sourceCharacterId: 'c4', targetCharacterId: 'c3', kind: 'explicit', label: 'brother of', count: 1, evidenceOffset: 85 },
      ],
    })).toEqual(tree);

    for (const member of vance.members) {
      expect(member.x).toBeGreaterThan(0);
      expect(member.x).toBeLessThan(vance.width);
      expect(member.y).toBeGreaterThan(0);
      expect(member.y).toBeLessThan(vance.height);
    }
  });

  it('extracts uncle, aunt, and cousin kinship links end-to-end from plain text', () => {
    const text = [
      'Clara Vance, Mr. Victor Vance, Mrs. Nora Vance, and Thomas Vance gathered at the observatory.',
      'Clara Vance visited her uncle, Mr. Victor Vance, at the observatory.',
      'Mr. Victor Vance introduced his wife, Mrs. Nora Vance, to Clara Vance.',
      'Mrs. Nora Vance poured tea while Clara Vance walked with her cousin, Thomas Vance, along the pier.',
      'Thomas Vance waved goodbye to Mrs. Nora Vance and Mr. Victor Vance.',
    ].join('\n');

    const tree = buildFamilyTree(analyzeStory({ text }));
    expect(tree.families).toHaveLength(1);
    const family = tree.families[0]!;
    expect(family.members.length).toBeGreaterThanOrEqual(4);
    expect(family.links.some((l) => l.label.includes('uncle'))).toBe(true);
    expect(family.links.some((l) => l.label.includes('wife') || l.label.includes('husband'))).toBe(true);
    expect(family.links.some((l) => l.label.includes('cousin'))).toBe(true);
  });

  it('preserves AI provenance on family members and merged kinship links while keeping weak links unmarked', () => {
    const tree = buildFamilyTree({
      characters: [
        { id: 'c1', mainName: 'Mr. Henry Vance', firstAppearanceOffset: 0, source: 'ai' },
        { id: 'c2', mainName: 'Clara Vance', firstAppearanceOffset: 25, aiMergedFrom: ['Miss Vance'] },
        { id: 'c3', mainName: 'Owen Vance', firstAppearanceOffset: 60, source: 'rules' },
        { id: 'c4', mainName: 'Arthur Vance', firstAppearanceOffset: 100 },
      ],
      relations: [
        // Rule-based forward + AI reverse -> merged pair bucket must preserve source: 'ai'
        { sourceCharacterId: 'c1', targetCharacterId: 'c2', kind: 'explicit', label: 'father of', count: 1, evidenceOffset: 15, source: 'rules' },
        { sourceCharacterId: 'c2', targetCharacterId: 'c1', kind: 'explicit', label: 'daughter of', count: 1, evidenceOffset: 18, source: 'ai' },
        // AI forward + rule-based reverse -> merged pair bucket must also preserve source: 'ai'
        { sourceCharacterId: 'c2', targetCharacterId: 'c3', kind: 'explicit', label: 'sister of', count: 1, evidenceOffset: 55, source: 'ai' },
        { sourceCharacterId: 'c3', targetCharacterId: 'c2', kind: 'explicit', label: 'brother of', count: 1, evidenceOffset: 58, source: 'rules' },
      ],
    });

    expect(tree.families).toHaveLength(1);
    const fam = tree.families[0]!;
    const memberById = new Map(fam.members.map((m) => [m.id, m]));

    expect(memberById.get('c1')?.source).toBe('ai');
    expect(memberById.get('c1')?.aiMerged).toBeUndefined();
    expect(memberById.get('c2')?.source).toBeUndefined();
    expect(memberById.get('c2')?.aiMerged).toBe(true);
    expect(memberById.get('c3')?.source).toBe('rules');
    expect(memberById.get('c3')?.aiMerged).toBeUndefined();
    expect(memberById.get('c4')?.isWeakMember).toBe(true);
    expect(memberById.get('c4')?.source).toBeUndefined();

    const explicitLinks = fam.links.filter((l) => l.strength === 'explicit');
    expect(explicitLinks).toHaveLength(2);
    for (const link of explicitLinks) {
      expect(link.source).toBe('ai');
    }

    const weakLinks = fam.links.filter((l) => l.strength === 'weak');
    expect(weakLinks).toHaveLength(1);
    expect(weakLinks[0]?.source).toBeUndefined();
  });

  it('forwards relation and character AI provenance through buildWhosWhoFamilyTreeFromCharacters', () => {
    const passage = { sectionIndex: 0, characterOffset: 40, sectionTitle: 'Chapter 1' };
    const chars: WhosWhoCharacter[] = [
      {
        id: 'c1',
        mainName: 'Mr. Henry Vance',
        aliases: [],
        source: 'ai',
        firstAppearanceOffset: 0,
        lastAppearanceOffset: 60,
        mentionCount: 3,
        firstAppearance: passage,
        lastAppearance: passage,
        relations: [
          {
            targetCharacterId: 'c2',
            targetName: 'Clara Vance',
            kind: 'explicit',
            label: 'father of',
            count: 1,
            evidenceOffset: 40,
            passage,
            source: 'ai',
          },
        ],
      },
      {
        id: 'c2',
        mainName: 'Clara Vance',
        aliases: ['Miss Vance'],
        aiMergedFrom: ['Miss Vance'],
        firstAppearanceOffset: 20,
        lastAppearanceOffset: 80,
        mentionCount: 4,
        firstAppearance: passage,
        lastAppearance: passage,
      },
    ];

    const tree = buildWhosWhoFamilyTreeFromCharacters(chars);
    expect(tree.families).toHaveLength(1);
    const fam = tree.families[0]!;
    expect(fam.members.find((m) => m.id === 'c1')?.source).toBe('ai');
    expect(fam.members.find((m) => m.id === 'c2')?.aiMerged).toBe(true);
    expect(fam.links).toHaveLength(1);
    expect(fam.links[0]?.source).toBe('ai');
  });
});

describe('no-spoiler property for family tree', () => {
  const storySegments = [
    'Chapter One.\n\n',
    'Clara Vance walked beside the harbor gate with Julian Novak.\n',
    '"The tide is turning, Julian," said Clara Vance.\n',
    '"Then we should board now, Clara," replied Julian Novak.\n\n',
    'Chapter Two.\n\n',
    "Mr. Henry Vance's daughter, Clara Vance, waited for her brother, Owen Vance, at the station.\n",
    'Mr. Henry Vance greeted Owen Vance warmly before the train departed.\n\n',
    'Chapter Three.\n\n',
    'Far across the bay, Captain Orlov arrived with his sister, Elena Reyes.\n',
    'Captain Orlov introduced Elena Reyes to Inspector Hale.\n',
  ];

  const fullText = storySegments.join('');

  it('never infers family links or members from unread text and shows no family before explicit kinship is read', () => {
    const fullTree = buildFamilyTree(analyzeStory({ text: fullText }));
    const fullExplicitLinkIds = new Set<string>();
    for (const fam of fullTree.families) {
      for (const link of fam.links) {
        if (link.strength === 'explicit') {
          fullExplicitLinkIds.add(link.id);
        }
      }
    }

    let prefixLen = 0;
    for (const segment of storySegments) {
      prefixLen += segment.length;
      const prefix = fullText.slice(0, prefixLen);
      const suffix = fullText.slice(prefixLen);
      const prefixTree = buildFamilyTree(analyzeStory({ text: prefix }));

      // Before Chapter Two introduces explicit kinship, no family tree may appear
      if (!prefix.includes('daughter') && !prefix.includes('brother') && !prefix.includes('sister')) {
        expect(prefixTree.families).toEqual([]);
        continue;
      }

      const memberNames = prefixTree.families.flatMap((f) => f.members.map((m) => m.name.toLowerCase()));
      for (const fam of prefixTree.families) {
        expect(fam.members.length).toBeGreaterThanOrEqual(2);
        const ids = new Set(fam.members.map((m) => m.id));
        for (const member of fam.members) {
          expect(member.firstAppearanceOffset).toBeGreaterThanOrEqual(0);
          expect(member.firstAppearanceOffset).toBeLessThan(prefix.length);
        }
        for (const link of fam.links) {
          expect(ids.has(link.sourceId)).toBe(true);
          expect(ids.has(link.targetId)).toBe(true);
          expect(link.evidenceOffset).toBeGreaterThanOrEqual(0);
          expect(link.evidenceOffset).toBeLessThan(prefix.length);
          if (link.strength === 'explicit') {
            expect(fullExplicitLinkIds.has(link.id)).toBe(true);
          }
        }
      }

      if (!prefix.toLowerCase().includes('orlov') && suffix.toLowerCase().includes('orlov')) {
        expect(memberNames.some((n) => n.includes('orlov'))).toBe(false);
      }
      if (!prefix.toLowerCase().includes('elena') && suffix.toLowerCase().includes('elena')) {
        expect(memberNames.some((n) => n.includes('elena'))).toBe(false);
      }
    }
  });

  it('keeps existing family group links identical when unrelated later text is appended', () => {
    const prefix = [
      'Mr. Henry Vance stood beside Clara Vance and Owen Vance at the pier.',
      "Mr. Henry Vance's daughter, Clara Vance, spoke with her brother, Owen Vance.",
    ].join('\n');

    const unrelatedSuffix = [
      '\n\nChapter Two.\n\n',
      'Captain Orlov and Elena Reyes inspected the harbor manifest.',
      'Across town, Captain Orlov met his sister, Elena Reyes, outside the customs house.',
    ].join('\n');

    const prefixTree = buildFamilyTree(analyzeStory({ text: prefix }));
    const extendedTree = buildFamilyTree(analyzeStory({ text: prefix + unrelatedSuffix }));

    expect(prefixTree.families).toHaveLength(1);
    expect(extendedTree.families).toHaveLength(2);

    const normalizeLinks = (links: readonly FamilyLink[]) =>
      links.map((l) => ({
        id: l.id,
        sourceId: l.sourceId,
        targetId: l.targetId,
        label: l.label,
        strength: l.strength,
        evidenceOffset: l.evidenceOffset,
      }));

    expect(normalizeLinks(extendedTree.families[0]!.links)).toEqual(
      normalizeLinks(prefixTree.families[0]!.links),
    );
  });
});
