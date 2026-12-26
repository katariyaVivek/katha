import { describe, expect, it } from 'vitest';
import {
  analyzeStory,
  buildRelationshipMap,
  type RelationshipMapEdge,
} from '../src/analysis/index.ts';

describe('src/analysis/relationship-map.ts', () => {
  it('handles empty, single-character, and two-character inputs deterministically', () => {
    const empty = buildRelationshipMap({ characters: [], relations: [] });
    expect(empty.nodes).toEqual([]);
    expect(empty.edges).toEqual([]);
    expect(empty.width).toBeGreaterThan(0);
    expect(empty.height).toBeGreaterThan(0);

    const single = buildRelationshipMap({
      characters: [
        { id: 'c1', mainName: 'Clara Vance', mentionCount: 3, firstAppearanceOffset: 0 },
      ],
      relations: [],
    });
    expect(single.nodes).toHaveLength(1);
    expect(single.nodes[0]).toMatchObject({
      id: 'c1',
      name: 'Clara Vance',
      degree: 0,
      x: single.width / 2,
      y: single.height / 2,
    });
    expect(single.edges).toEqual([]);

    const pair = buildRelationshipMap({
      characters: [
        { id: 'c2', mainName: 'Julian Novak', mentionCount: 2, firstAppearanceOffset: 40 },
        { id: 'c1', mainName: 'Clara Vance', mentionCount: 4, firstAppearanceOffset: 5 },
      ],
      relations: [
        {
          sourceCharacterId: 'c1',
          targetCharacterId: 'c2',
          kind: 'talks-to',
          label: 'talks with',
          count: 3,
          evidenceOffset: 45,
        },
        {
          sourceCharacterId: 'c2',
          targetCharacterId: 'c1',
          kind: 'talks-to',
          label: 'talks with',
          count: 3,
          evidenceOffset: 45,
        },
      ],
    });

    // Causal order: Clara (offset 5) before Julian (offset 40)
    expect(pair.nodes.map((n) => n.id)).toEqual(['c1', 'c2']);
    expect(pair.nodes[0]?.degree).toBe(1);
    expect(pair.nodes[1]?.degree).toBe(1);
    expect(pair.edges).toHaveLength(1);
    expect(pair.edges[0]).toMatchObject({
      id: 'c1--c2',
      sourceId: 'c1',
      targetId: 'c2',
      kind: 'talks-to',
      label: 'talks with',
      weight: 3,
      evidenceOffset: 45,
    });
  });

  it('deduplicates directed relations into undirected edges with explicit > talks-to > appears-with precedence', () => {
    const map = buildRelationshipMap({
      characters: [
        { id: 'c1', mainName: 'Mr. Vance', mentionCount: 5, firstAppearanceOffset: 0 },
        { id: 'c2', mainName: 'Clara Vance', mentionCount: 6, firstAppearanceOffset: 12 },
        { id: 'c3', mainName: 'Julian Novak', mentionCount: 4, firstAppearanceOffset: 30 },
        { id: 'c4', mainName: 'Captain Orlov', mentionCount: 3, firstAppearanceOffset: 60 },
      ],
      relations: [
        // c1 <-> c2 has appears-with, talks-to, AND explicit -> explicit wins
        { sourceCharacterId: 'c1', targetCharacterId: 'c2', kind: 'appears-with', label: 'appears with', count: 4, evidenceOffset: 0 },
        { sourceCharacterId: 'c2', targetCharacterId: 'c1', kind: 'appears-with', label: 'appears with', count: 4, evidenceOffset: 0 },
        { sourceCharacterId: 'c1', targetCharacterId: 'c2', kind: 'talks-to', label: 'talks with', count: 2, evidenceOffset: 20 },
        { sourceCharacterId: 'c1', targetCharacterId: 'c2', kind: 'explicit', label: 'father of', count: 1, evidenceOffset: 10 },
        { sourceCharacterId: 'c2', targetCharacterId: 'c1', kind: 'explicit', label: 'daughter of', count: 1, evidenceOffset: 10 },
        // c2 <-> c3 has appears-with AND talks-to -> talks-to wins
        { sourceCharacterId: 'c2', targetCharacterId: 'c3', kind: 'appears-with', label: 'appears with', count: 3, evidenceOffset: 30 },
        { sourceCharacterId: 'c2', targetCharacterId: 'c3', kind: 'talks-to', label: 'talks with', count: 2, evidenceOffset: 50 },
        { sourceCharacterId: 'c3', targetCharacterId: 'c2', kind: 'talks-to', label: 'talks with', count: 2, evidenceOffset: 50 },
        // c3 <-> c4 has symmetric explicit -> single label without slash
        { sourceCharacterId: 'c3', targetCharacterId: 'c4', kind: 'explicit', label: 'friend of', count: 1, evidenceOffset: 65 },
        { sourceCharacterId: 'c4', targetCharacterId: 'c3', kind: 'explicit', label: 'friend of', count: 1, evidenceOffset: 65 },
        // c1 <-> c4 has appears-with only
        { sourceCharacterId: 'c1', targetCharacterId: 'c4', kind: 'appears-with', label: 'appears with', count: 1, evidenceOffset: 70 },
        // Self-loop and unknown target must be ignored
        { sourceCharacterId: 'c1', targetCharacterId: 'c1', kind: 'explicit', label: 'self', count: 1, evidenceOffset: 0 },
        { sourceCharacterId: 'c1', targetCharacterId: 'ghost', kind: 'talks-to', label: 'talks with', count: 1, evidenceOffset: 0 },
      ],
    });

    expect(map.edges).toHaveLength(4);
    const byId = new Map(map.edges.map((e) => [e.id, e]));
    expect(byId.get('c1--c2')?.kind).toBe('explicit');
    expect(byId.get('c1--c2')?.label).toBe('father / daughter');
    expect(byId.get('c2--c3')?.kind).toBe('talks-to');
    expect(byId.get('c2--c3')?.label).toBe('talks with');
    expect(byId.get('c3--c4')?.kind).toBe('explicit');
    expect(byId.get('c3--c4')?.label).toBe('friend');
    expect(byId.get('c1--c4')?.kind).toBe('appears-with');
    expect(byId.get('c1--c4')?.label).toBe('appears with');
  });

  it('filters edges by relation kind when kinds is specified without losing talks-to edges shadowed by explicit kinship', () => {
    const map = buildRelationshipMap({
      characters: [
        { id: 'c1', mainName: 'Mr. Vance', mentionCount: 5, firstAppearanceOffset: 0 },
        { id: 'c2', mainName: 'Clara Vance', mentionCount: 6, firstAppearanceOffset: 12 },
        { id: 'c3', mainName: 'Julian Novak', mentionCount: 4, firstAppearanceOffset: 30 },
        { id: 'c4', mainName: 'Captain Orlov', mentionCount: 3, firstAppearanceOffset: 60 },
      ],
      relations: [
        // c1 <-> c2 has BOTH explicit kinship and talks-to
        { sourceCharacterId: 'c1', targetCharacterId: 'c2', kind: 'explicit', label: 'father of', count: 1, evidenceOffset: 10 },
        { sourceCharacterId: 'c1', targetCharacterId: 'c2', kind: 'talks-to', label: 'talks with', count: 2, evidenceOffset: 20 },
        // c2 <-> c3 has talks-to and appears-with
        { sourceCharacterId: 'c2', targetCharacterId: 'c3', kind: 'appears-with', label: 'appears with', count: 3, evidenceOffset: 30 },
        { sourceCharacterId: 'c2', targetCharacterId: 'c3', kind: 'talks-to', label: 'talks with', count: 1, evidenceOffset: 50 },
        // c3 <-> c4 has explicit only
        { sourceCharacterId: 'c3', targetCharacterId: 'c4', kind: 'explicit', label: 'friend of', count: 1, evidenceOffset: 65 },
        // c1 <-> c4 has appears-with only
        { sourceCharacterId: 'c1', targetCharacterId: 'c4', kind: 'appears-with', label: 'appears with', count: 1, evidenceOffset: 70 },
      ],
      kinds: ['talks-to'],
    });

    expect(map.edges).toHaveLength(2);
    expect(map.edges.map((e) => e.id)).toEqual(['c1--c2', 'c2--c3']);
    expect(map.edges.every((e) => e.kind === 'talks-to')).toBe(true);
  });

  it('produces strictly identical layout coordinates across repeated calls and large concentric casts', () => {
    const characters = Array.from({ length: 15 }, (_, idx) => ({
      id: `char-${idx}`,
      mainName: `Character ${idx + 1}`,
      mentionCount: 15 - idx,
      firstAppearanceOffset: idx * 25,
    }));
    const relations = characters.slice(1).map((ch, idx) => ({
      sourceCharacterId: characters[0]!.id,
      targetCharacterId: ch.id,
      kind: 'appears-with' as const,
      label: 'appears with',
      count: 1,
      evidenceOffset: (idx + 1) * 25,
    }));

    const first = buildRelationshipMap({ characters, relations });
    const second = buildRelationshipMap({ characters, relations });

    expect(second).toEqual(first);
    expect(first.nodes).toHaveLength(15);
    expect(first.edges).toHaveLength(14);
    for (const node of first.nodes) {
      expect(Number.isFinite(node.x)).toBe(true);
      expect(Number.isFinite(node.y)).toBe(true);
      expect(node.x).toBeGreaterThan(0);
      expect(node.x).toBeLessThan(first.width);
      expect(node.y).toBeGreaterThan(0);
      expect(node.y).toBeLessThan(first.height);
    }
  });
});

describe('no-spoiler property for relationship map', () => {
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

  it('never leaks later characters or edges into any prefix map and preserves prefix edge identity as the story grows', () => {
    const fullMap = buildRelationshipMap(analyzeStory({ text: fullText }));
    const fullEdgesByPair = new Map<string, RelationshipMapEdge>(
      fullMap.edges.map((e) => [e.id, e]),
    );

    let prefixLen = 0;
    for (const segment of storySegments) {
      prefixLen += segment.length;
      const prefix = fullText.slice(0, prefixLen);
      const suffix = fullText.slice(prefixLen);
      const prefixMap = buildRelationshipMap(analyzeStory({ text: prefix }));
      const prefixNodeIds = new Set(prefixMap.nodes.map((n) => n.id));
      const prefixNodeNames = prefixMap.nodes.map((n) => n.name.toLowerCase());

      // Every node and edge in the prefix map must come strictly from the prefix
      for (const node of prefixMap.nodes) {
        expect(node.firstAppearanceOffset).toBeGreaterThanOrEqual(0);
        expect(node.firstAppearanceOffset).toBeLessThan(prefix.length);
      }

      for (const edge of prefixMap.edges) {
        expect(prefixNodeIds.has(edge.sourceId)).toBe(true);
        expect(prefixNodeIds.has(edge.targetId)).toBe(true);
        expect(edge.sourceId).not.toBe(edge.targetId);
        expect(edge.evidenceOffset).toBeGreaterThanOrEqual(0);
        expect(edge.evidenceOffset).toBeLessThan(prefix.length);

        // Pair must still be connected in the full map
        const fullEdge = fullEdgesByPair.get(edge.id);
        expect(fullEdge, `prefix map edge ${edge.id} disappeared after later text`).toBeDefined();
      }

      // Characters introduced solely in the unread suffix must never appear as nodes
      if (!prefix.toLowerCase().includes('orlov') && suffix.toLowerCase().includes('orlov')) {
        expect(prefixNodeNames.some((n) => n.includes('orlov'))).toBe(false);
      }
      if (!prefix.toLowerCase().includes('hale') && suffix.toLowerCase().includes('hale')) {
        expect(prefixNodeNames.some((n) => n.includes('hale'))).toBe(false);
      }
    }
  });

  it('keeps prefix map nodes and edges identical when appended text introduces only unrelated characters', () => {
    const prefix = [
      "Mr. Vance's daughter, Miss Clara Vance, greeted Julian Novak at the observatory.",
      'Mr. Vance listened while Miss Clara Vance spoke to Julian Novak.',
      '"Are we early, Julian?" asked Miss Clara Vance.',
      '"Right on time, Clara," replied Julian Novak.',
    ].join('\n');

    const unrelatedSuffix = [
      '\n\nChapter Two.\n\n',
      'Far across the sea, Captain Orlov briefed his friend Inspector Hale on the storm.',
      'Captain Orlov and Inspector Hale studied the barometer until midnight.',
      '"Steady the helm, Inspector Hale," said Captain Orlov.',
      '"Aye, Captain Orlov," replied Inspector Hale.',
    ].join('\n');

    const prefixMap = buildRelationshipMap(analyzeStory({ text: prefix }));
    const extendedMap = buildRelationshipMap(analyzeStory({ text: prefix + unrelatedSuffix }));

    expect(prefixMap.nodes.length).toBeGreaterThanOrEqual(3);
    expect(prefixMap.edges.length).toBeGreaterThanOrEqual(2);

    const prefixNodeIds = new Set(prefixMap.nodes.map((n) => n.id));
    const extendedSubgraphEdges = extendedMap.edges
      .filter((e) => prefixNodeIds.has(e.sourceId) || prefixNodeIds.has(e.targetId))
      .map((e) => ({
        id: e.id,
        sourceId: e.sourceId,
        targetId: e.targetId,
        kind: e.kind,
        label: e.label,
        weight: e.weight,
        evidenceOffset: e.evidenceOffset,
      }));

    const expectedPrefixEdges = prefixMap.edges.map((e) => ({
      id: e.id,
      sourceId: e.sourceId,
      targetId: e.targetId,
      kind: e.kind,
      label: e.label,
      weight: e.weight,
      evidenceOffset: e.evidenceOffset,
    }));

    expect(extendedSubgraphEdges).toEqual(expectedPrefixEdges);
  });
});
