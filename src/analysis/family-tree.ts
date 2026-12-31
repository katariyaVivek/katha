// Pure, erasable TypeScript module for deterministic, no-spoiler family trees.
// Node 22 native type-stripping compatible (no enums, namespaces, or parameter properties).
// Builds family groups strictly from explicit kinship words found next to names in the text
// read so far (father, mother, son, daughter, brother, sister, husband, wife, uncle, aunt,
// cousin, etc.), using surname sharing as weak evidence only.
// Returns an empty list of families when the book has no family with >= 2 linked members.
import type {
  CharacterRelation,
  DiscoveredCharacter,
  StoryAnalysisResult,
  StoryItemSource,
} from './types.ts';

export type FamilyLinkStrength = 'explicit' | 'weak';

export interface FamilyMemberNode {
  readonly id: string;
  readonly name: string;
  readonly surname: string | null;
  readonly firstAppearanceOffset: number;
  readonly generation: number;
  readonly isWeakMember: boolean;
  readonly x: number;
  readonly y: number;
  readonly source?: StoryItemSource;
  readonly aiMerged?: boolean;
}

export interface FamilyLink {
  readonly id: string;
  readonly sourceId: string;
  readonly targetId: string;
  readonly sourceName: string;
  readonly targetName: string;
  readonly label: string;
  readonly strength: FamilyLinkStrength;
  readonly evidenceOffset: number;
  readonly sourceX: number;
  readonly sourceY: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly labelX: number;
  readonly labelY: number;
  readonly source?: StoryItemSource;
}

export interface FamilyGroup {
  readonly id: string;
  readonly name: string;
  readonly surname: string | null;
  readonly earliestEvidenceOffset: number;
  readonly width: number;
  readonly height: number;
  readonly members: readonly FamilyMemberNode[];
  readonly links: readonly FamilyLink[];
}

export interface FamilyTree {
  readonly families: readonly FamilyGroup[];
}

export interface FamilyTreeCharacterInput {
  readonly id: string;
  readonly mainName: string;
  readonly aliases?: readonly string[] | undefined;
  readonly firstAppearanceOffset: number;
  readonly source?: StoryItemSource | undefined;
  readonly aiMergedFrom?: readonly string[] | undefined;
}

export interface FamilyTreeInput {
  readonly characters: readonly FamilyTreeCharacterInput[];
  readonly relations?: readonly CharacterRelation[] | undefined;
}

/**
 * Relative generation delta from source to target when source has `<kinship> of` target.
 * Positive means target is in a younger generation (e.g., source is father of target => target is +1).
 * Negative means target is in an older generation (e.g., source is son of target => target is -1).
 * Zero means same generation (spouse, sibling, cousin).
 */
const KINSHIP_GENERATION_DELTA: ReadonlyMap<string, number> = new Map<string, number>([
  // Older generation -> younger generation (+1 / +2)
  ['father', 1],
  ['mother', 1],
  ['parent', 1],
  ['stepfather', 1],
  ['stepmother', 1],
  ['stepparent', 1],
  ['father-in-law', 1],
  ['mother-in-law', 1],
  ['uncle', 1],
  ['aunt', 1],
  ['grandfather', 2],
  ['grandmother', 2],
  ['grandparent', 2],

  // Younger generation -> older generation (-1 / -2)
  ['son', -1],
  ['daughter', -1],
  ['child', -1],
  ['stepson', -1],
  ['stepdaughter', -1],
  ['stepchild', -1],
  ['son-in-law', -1],
  ['daughter-in-law', -1],
  ['nephew', -1],
  ['niece', -1],
  ['grandson', -2],
  ['granddaughter', -2],
  ['grandchild', -2],

  // Same generation (0)
  ['husband', 0],
  ['wife', 0],
  ['spouse', 0],
  ['brother', 0],
  ['sister', 0],
  ['sibling', 0],
  ['twin', 0],
  ['cousin', 0],
  ['stepbrother', 0],
  ['stepsister', 0],
  ['stepsibling', 0],
  ['brother-in-law', 0],
  ['sister-in-law', 0],
  ['relative', 0],
]);

const HONORIFIC_WORDS: ReadonlySet<string> = new Set([
  'mr',
  'mrs',
  'ms',
  'miss',
  'dr',
  'doctor',
  'prof',
  'professor',
  'sir',
  'lady',
  'lord',
  'capt',
  'captain',
  'col',
  'colonel',
  'maj',
  'major',
  'gen',
  'general',
  'lt',
  'lieutenant',
  'sgt',
  'sergeant',
  'rev',
  'reverend',
  'father',
  'mother',
  'brother',
  'sister',
  'uncle',
  'aunt',
  'cousin',
  'squire',
  'king',
  'queen',
  'prince',
  'princess',
  'duke',
  'duchess',
  'count',
  'countess',
  'baron',
  'baroness',
  'master',
  'mistress',
  'madam',
  'madame',
  'monsieur',
  'mademoiselle',
  'saint',
  'st',
  'the',
  'of',
  'de',
  'van',
  'von',
]);

const SUFFIX_WORDS: ReadonlySet<string> = new Set([
  'jr',
  'sr',
  'ii',
  'iii',
  'iv',
  'esq',
]);

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100;
}

function normalizeKinshipBase(label: string): string | null {
  let cleaned = label.trim().toLowerCase();
  if (cleaned.endsWith(' of')) {
    cleaned = cleaned.slice(0, -3).trim();
  }
  return KINSHIP_GENERATION_DELTA.has(cleaned) ? cleaned : null;
}

function cleanNameToken(token: string): string {
  return token.replace(/^[^A-Za-z\u00C0-\u00FF]+|[^A-Za-z\u00C0-\u00FF'-]+$/g, '');
}

/**
 * Extracts a normalized surname from a character's name or aliases.
 * Requires either:
 * - at least two non-honorific name tokens (e.g., "Jim Hawkins" -> "Hawkins"), OR
 * - an honorific followed by a surname token (e.g., "Mrs. Hawkins" -> "Hawkins").
 * Returns `null` for bare single given names like "Jim" or "Clara".
 */
export function extractCharacterSurname(
  mainName: string,
  aliases?: readonly string[],
): string | null {
  const candidates = [mainName, ...(aliases ?? [])];

  // Pass 1: Prefer a full multi-part name with >= 2 non-honorific tokens ("Sarah Hawkins")
  for (const raw of candidates) {
    const tokens = raw
      .trim()
      .split(/\s+/)
      .map(cleanNameToken)
      .filter((t) => t.length > 0 && !SUFFIX_WORDS.has(t.toLowerCase()));
    const nonHonorific = tokens.filter((t) => !HONORIFIC_WORDS.has(t.toLowerCase()));
    if (nonHonorific.length >= 2) {
      const last = nonHonorific[nonHonorific.length - 1]!;
      if (last.length >= 3 && /^[A-Z\u00C0-\u00D6\u00D8-\u00DE]/.test(last)) {
        return last;
      }
    }
  }

  // Pass 2: Honorific + single surname ("Mr. Hawkins", "Mrs. Hawkins")
  for (const raw of candidates) {
    const tokens = raw
      .trim()
      .split(/\s+/)
      .map(cleanNameToken)
      .filter((t) => t.length > 0 && !SUFFIX_WORDS.has(t.toLowerCase()));
    if (tokens.length >= 2 && HONORIFIC_WORDS.has(tokens[0]!.toLowerCase())) {
      const last = tokens[tokens.length - 1]!;
      if (
        !HONORIFIC_WORDS.has(last.toLowerCase()) &&
        last.length >= 3 &&
        /^[A-Z\u00C0-\u00D6\u00D8-\u00DE]/.test(last)
      ) {
        return last;
      }
    }
  }

  return null;
}

interface ExplicitKinshipEdge {
  readonly sourceId: string;
  readonly targetId: string;
  readonly forwardBase: string | null;
  readonly reverseBase: string | null;
  readonly deltaSourceToTarget: number;
  readonly label: string;
  readonly evidenceOffset: number;
  readonly source?: StoryItemSource;
}

function formatKinshipPairLabel(forwardBase: string | null, reverseBase: string | null): string {
  if (forwardBase && reverseBase) {
    if (forwardBase === reverseBase) {
      return forwardBase;
    }
    return `${forwardBase} / ${reverseBase}`;
  }
  return forwardBase ?? reverseBase ?? 'relative';
}

/**
 * Builds deterministic, spoiler-free family trees from explicit kinship relations
 * discovered up to the reader's current position, using surname sharing as weak
 * evidence only (never forming a family group without explicit kinship evidence).
 *
 * Returns `{ families: [] }` whenever no family has two or more explicitly linked members.
 */
export function buildFamilyTree(
  input: StoryAnalysisResult | FamilyTreeInput,
): FamilyTree {
  const orderedChars = [...input.characters].sort((a, b) => {
    if (a.firstAppearanceOffset !== b.firstAppearanceOffset) {
      return a.firstAppearanceOffset - b.firstAppearanceOffset;
    }
    return a.id.localeCompare(b.id);
  });

  const charById = new Map<string, FamilyTreeCharacterInput>();
  const orderIndexById = new Map<string, number>();
  const surnameById = new Map<string, string | null>();
  for (let i = 0; i < orderedChars.length; i += 1) {
    const ch = orderedChars[i]!;
    charById.set(ch.id, ch);
    orderIndexById.set(ch.id, i);
    const aliases = 'aliases' in ch ? ch.aliases : undefined;
    surnameById.set(ch.id, extractCharacterSurname(ch.mainName, aliases));
  }

  // 1. Collect explicit kinship relations only (excluding non-family social/role relations)
  interface PairBucket {
    readonly firstId: string;
    readonly secondId: string;
    forwardBase: string | null;
    reverseBase: string | null;
    evidenceOffset: number;
    source?: StoryItemSource;
  }

  const pairBuckets = new Map<string, PairBucket>();
  for (const rel of input.relations ?? []) {
    if (rel.kind !== 'explicit') {
      continue;
    }
    if (rel.sourceCharacterId === rel.targetCharacterId) {
      continue;
    }
    const srcIdx = orderIndexById.get(rel.sourceCharacterId);
    const tgtIdx = orderIndexById.get(rel.targetCharacterId);
    if (srcIdx === undefined || tgtIdx === undefined) {
      continue;
    }
    const base = normalizeKinshipBase(rel.label);
    if (base === null) {
      continue;
    }

    const isForward = srcIdx < tgtIdx;
    const firstId = isForward ? rel.sourceCharacterId : rel.targetCharacterId;
    const secondId = isForward ? rel.targetCharacterId : rel.sourceCharacterId;
    const pairKey = `${firstId}|${secondId}`;

    let bucket = pairBuckets.get(pairKey);
    if (!bucket) {
      bucket = {
        firstId,
        secondId,
        forwardBase: isForward ? base : null,
        reverseBase: isForward ? null : base,
        evidenceOffset: rel.evidenceOffset,
        ...(rel.source !== undefined ? { source: rel.source } : {}),
      };
      pairBuckets.set(pairKey, bucket);
    } else {
      if (rel.evidenceOffset < bucket.evidenceOffset) {
        bucket.evidenceOffset = rel.evidenceOffset;
      }
      if (rel.source === 'user') {
        bucket.source = 'user';
      } else if (rel.source === 'ai' && bucket.source !== 'user') {
        bucket.source = 'ai';
      } else if (bucket.source === undefined && rel.source !== undefined) {
        bucket.source = rel.source;
      }
      if (isForward && bucket.forwardBase === null) {
        bucket.forwardBase = base;
      } else if (!isForward && bucket.reverseBase === null) {
        bucket.reverseBase = base;
      }
    }
  }

  if (pairBuckets.size === 0) {
    return { families: [] };
  }

  const explicitEdges: ExplicitKinshipEdge[] = [];
  for (const bucket of pairBuckets.values()) {
    let delta = 0;
    if (bucket.forwardBase !== null) {
      delta = KINSHIP_GENERATION_DELTA.get(bucket.forwardBase) ?? 0;
    } else if (bucket.reverseBase !== null) {
      delta = -(KINSHIP_GENERATION_DELTA.get(bucket.reverseBase) ?? 0);
    }
    explicitEdges.push({
      sourceId: bucket.firstId,
      targetId: bucket.secondId,
      forwardBase: bucket.forwardBase,
      reverseBase: bucket.reverseBase,
      deltaSourceToTarget: delta,
      label: formatKinshipPairLabel(bucket.forwardBase, bucket.reverseBase),
      evidenceOffset: bucket.evidenceOffset,
      ...(bucket.source !== undefined ? { source: bucket.source } : {}),
    });
  }

  explicitEdges.sort((a, b) => {
    if (a.evidenceOffset !== b.evidenceOffset) {
      return a.evidenceOffset - b.evidenceOffset;
    }
    if (a.sourceId !== b.sourceId) {
      return a.sourceId.localeCompare(b.sourceId);
    }
    return a.targetId.localeCompare(b.targetId);
  });

  // 2. Group explicitly linked characters into connected family components
  const adjacency = new Map<string, Array<{ readonly neighborId: string; readonly delta: number }>>();
  const explicitMemberIds = new Set<string>();
  for (const edge of explicitEdges) {
    explicitMemberIds.add(edge.sourceId);
    explicitMemberIds.add(edge.targetId);
    let srcAdj = adjacency.get(edge.sourceId);
    if (!srcAdj) {
      srcAdj = [];
      adjacency.set(edge.sourceId, srcAdj);
    }
    srcAdj.push({ neighborId: edge.targetId, delta: edge.deltaSourceToTarget });

    let tgtAdj = adjacency.get(edge.targetId);
    if (!tgtAdj) {
      tgtAdj = [];
      adjacency.set(edge.targetId, tgtAdj);
    }
    tgtAdj.push({ neighborId: edge.sourceId, delta: -edge.deltaSourceToTarget });
  }

  const visited = new Set<string>();
  interface RawComponent {
    readonly explicitIds: string[];
    readonly generationById: Map<string, number>;
    readonly explicitEdges: ExplicitKinshipEdge[];
    readonly earliestEvidenceOffset: number;
    readonly dominantSurname: string | null;
  }

  const rawComponents: RawComponent[] = [];
  for (const ch of orderedChars) {
    if (!explicitMemberIds.has(ch.id) || visited.has(ch.id)) {
      continue;
    }
    const compIds: string[] = [];
    const generationById = new Map<string, number>();
    const queue: string[] = [ch.id];
    visited.add(ch.id);
    generationById.set(ch.id, 0);

    while (queue.length > 0) {
      const current = queue.shift()!;
      compIds.push(current);
      const curGen = generationById.get(current) ?? 0;
      const neighbors = adjacency.get(current) ?? [];
      for (const next of neighbors) {
        if (!visited.has(next.neighborId)) {
          visited.add(next.neighborId);
          generationById.set(next.neighborId, curGen + next.delta);
          queue.push(next.neighborId);
        }
      }
    }

    if (compIds.length < 2) {
      continue;
    }

    const compSet = new Set(compIds);
    const compEdges = explicitEdges.filter(
      (e) => compSet.has(e.sourceId) && compSet.has(e.targetId),
    );
    const earliestEvidenceOffset = compEdges.reduce(
      (min, e) => Math.min(min, e.evidenceOffset),
      Number.POSITIVE_INFINITY,
    );

    // Determine dominant surname among explicit family members (for naming & weak matching)
    const surnameCounts = new Map<string, { readonly display: string; count: number; firstOrder: number }>();
    for (const id of compIds) {
      const surname = surnameById.get(id);
      if (!surname) continue;
      const lower = surname.toLowerCase();
      const order = orderIndexById.get(id) ?? 0;
      const existing = surnameCounts.get(lower);
      if (existing) {
        existing.count += 1;
      } else {
        surnameCounts.set(lower, { display: surname, count: 1, firstOrder: order });
      }
    }

    let dominantSurname: string | null = null;
    let bestCount = 0;
    let bestOrder = Number.POSITIVE_INFINITY;
    for (const entry of surnameCounts.values()) {
      if (entry.count > bestCount || (entry.count === bestCount && entry.firstOrder < bestOrder)) {
        dominantSurname = entry.display;
        bestCount = entry.count;
        bestOrder = entry.firstOrder;
      }
    }

    rawComponents.push({
      explicitIds: compIds,
      generationById,
      explicitEdges: compEdges,
      earliestEvidenceOffset,
      dominantSurname,
    });
  }

  if (rawComponents.length === 0) {
    return { families: [] };
  }

  // Sort families causally by earliest kinship evidence offset, then earliest member appearance
  rawComponents.sort((a, b) => {
    if (a.earliestEvidenceOffset !== b.earliestEvidenceOffset) {
      return a.earliestEvidenceOffset - b.earliestEvidenceOffset;
    }
    const aFirst = orderIndexById.get(a.explicitIds[0]!) ?? 0;
    const bFirst = orderIndexById.get(b.explicitIds[0]!) ?? 0;
    return aFirst - bFirst;
  });

  // 3. Attach ungrouped characters via surname sharing as WEAK evidence only
  //    (only when an explicit family already owns that surname uniquely).
  const surnameToComponentIdx = new Map<string, number | 'ambiguous'>();
  for (let compIdx = 0; compIdx < rawComponents.length; compIdx += 1) {
    const comp = rawComponents[compIdx]!;
    const compSurnames = new Set<string>();
    for (const id of comp.explicitIds) {
      const s = surnameById.get(id);
      if (s) compSurnames.add(s.toLowerCase());
    }
    for (const lowerSurname of compSurnames) {
      const prev = surnameToComponentIdx.get(lowerSurname);
      if (prev === undefined) {
        surnameToComponentIdx.set(lowerSurname, compIdx);
      } else if (prev !== compIdx) {
        surnameToComponentIdx.set(lowerSurname, 'ambiguous');
      }
    }
  }

  interface WeakAttachment {
    readonly anchorId: string;
    readonly memberId: string;
    readonly evidenceOffset: number;
  }
  const weakAttachmentsByComp = new Map<number, WeakAttachment[]>();
  for (const ch of orderedChars) {
    if (explicitMemberIds.has(ch.id)) {
      continue;
    }
    const surname = surnameById.get(ch.id);
    if (!surname) {
      continue;
    }
    const targetCompIdx = surnameToComponentIdx.get(surname.toLowerCase());
    if (typeof targetCompIdx !== 'number') {
      continue;
    }
    const comp = rawComponents[targetCompIdx]!;
    // Find earliest explicit member in that family bearing the same surname
    const anchorId = comp.explicitIds.find(
      (id) => surnameById.get(id)?.toLowerCase() === surname.toLowerCase(),
    );
    if (!anchorId) {
      continue;
    }
    const anchorChar = charById.get(anchorId)!;
    const evidenceOffset = Math.max(anchorChar.firstAppearanceOffset, ch.firstAppearanceOffset);
    let list = weakAttachmentsByComp.get(targetCompIdx);
    if (!list) {
      list = [];
      weakAttachmentsByComp.set(targetCompIdx, list);
    }
    list.push({ anchorId, memberId: ch.id, evidenceOffset });
  }

  // 4. Layout each family group deterministically in top-down generation rows
  const families: FamilyGroup[] = [];
  for (let compIdx = 0; compIdx < rawComponents.length; compIdx += 1) {
    const comp = rawComponents[compIdx]!;
    const weakAttachments = weakAttachmentsByComp.get(compIdx) ?? [];
    const weakMemberSet = new Set<string>();
    const allMemberIds = [...comp.explicitIds];
    const generationById = new Map(comp.generationById);

    for (const weak of weakAttachments) {
      weakMemberSet.add(weak.memberId);
      allMemberIds.push(weak.memberId);
      const anchorGen = generationById.get(weak.anchorId) ?? 0;
      generationById.set(weak.memberId, anchorGen);
    }

    // Normalize generation numbers so the oldest generation is 0
    let minGen = Number.POSITIVE_INFINITY;
    for (const gen of generationById.values()) {
      if (gen < minGen) minGen = gen;
    }
    if (!Number.isFinite(minGen)) {
      minGen = 0;
    }

    const rowsByGen = new Map<number, string[]>();
    for (const id of allMemberIds) {
      const normGen = (generationById.get(id) ?? 0) - minGen;
      generationById.set(id, normGen);
      let row = rowsByGen.get(normGen);
      if (!row) {
        row = [];
        rowsByGen.set(normGen, row);
      }
      row.push(id);
    }

    const sortedGens = Array.from(rowsByGen.keys()).sort((a, b) => a - b);
    for (const gen of sortedGens) {
      rowsByGen.get(gen)!.sort((a, b) => {
        const aWeak = weakMemberSet.has(a) ? 1 : 0;
        const bWeak = weakMemberSet.has(b) ? 1 : 0;
        if (aWeak !== bWeak) return aWeak - bWeak;
        const aIdx = orderIndexById.get(a) ?? 0;
        const bIdx = orderIndexById.get(b) ?? 0;
        return aIdx - bIdx;
      });
    }

    const maxRowLen = sortedGens.reduce((m, g) => Math.max(m, rowsByGen.get(g)!.length), 1);
    const colSpacing = 188;
    const rowSpacing = 106;
    const padX = 104;
    const padY = 58;
    const width = Math.max(380, (maxRowLen - 1) * colSpacing + padX * 2);
    const height = Math.max(140, (sortedGens.length - 1) * rowSpacing + padY * 2);

    const members: FamilyMemberNode[] = [];
    const nodeById = new Map<string, FamilyMemberNode>();
    for (let rowIdx = 0; rowIdx < sortedGens.length; rowIdx += 1) {
      const gen = sortedGens[rowIdx]!;
      const rowIds = rowsByGen.get(gen)!;
      const rowWidth = (rowIds.length - 1) * colSpacing;
      const startX = width / 2 - rowWidth / 2;
      const y = roundCoord(padY + rowIdx * rowSpacing);

      for (let colIdx = 0; colIdx < rowIds.length; colIdx += 1) {
        const id = rowIds[colIdx]!;
        const ch = charById.get(id)!;
        const aiMerged = (ch.aiMergedFrom?.length ?? 0) > 0;
        const node: FamilyMemberNode = {
          id: ch.id,
          name: ch.mainName,
          surname: surnameById.get(ch.id) ?? null,
          firstAppearanceOffset: ch.firstAppearanceOffset,
          generation: gen,
          isWeakMember: weakMemberSet.has(ch.id),
          x: roundCoord(startX + colIdx * colSpacing),
          y,
          ...(ch.source !== undefined ? { source: ch.source } : {}),
          ...(aiMerged ? { aiMerged: true } : {}),
        };
        members.push(node);
        nodeById.set(ch.id, node);
      }
    }

    const links: FamilyLink[] = [];
    for (let i = 0; i < comp.explicitEdges.length; i += 1) {
      const edge = comp.explicitEdges[i]!;
      const src = nodeById.get(edge.sourceId);
      const tgt = nodeById.get(edge.targetId);
      if (!src || !tgt) continue;

      const midX = (src.x + tgt.x) / 2;
      const midY = (src.y + tgt.y) / 2;
      const sameRow = src.generation === tgt.generation;
      const labelY = roundCoord(sameRow ? midY - 28 : midY);
      const labelX = roundCoord(midX);

      links.push({
        id: `${edge.sourceId}--${edge.targetId}`,
        sourceId: edge.sourceId,
        targetId: edge.targetId,
        sourceName: src.name,
        targetName: tgt.name,
        label: edge.label,
        strength: 'explicit',
        evidenceOffset: edge.evidenceOffset,
        sourceX: src.x,
        sourceY: src.y,
        targetX: tgt.x,
        targetY: tgt.y,
        labelX,
        labelY,
        ...(edge.source !== undefined ? { source: edge.source } : {}),
      });
    }

    for (let weakIdx = 0; weakIdx < weakAttachments.length; weakIdx += 1) {
      const weak = weakAttachments[weakIdx]!;
      const src = nodeById.get(weak.anchorId);
      const tgt = nodeById.get(weak.memberId);
      if (!src || !tgt) continue;

      const midX = roundCoord((src.x + tgt.x) / 2);
      const midY = roundCoord((src.y + tgt.y) / 2 + 28 + weakIdx * 22);
      links.push({
        id: `${weak.anchorId}--${weak.memberId}`,
        sourceId: weak.anchorId,
        targetId: weak.memberId,
        sourceName: src.name,
        targetName: tgt.name,
        label: 'shared surname (weak)',
        strength: 'weak',
        evidenceOffset: weak.evidenceOffset,
        sourceX: src.x,
        sourceY: src.y,
        targetX: tgt.x,
        targetY: tgt.y,
        labelX: midX,
        labelY: midY,
      });
    }

    links.sort((a, b) => {
      if (a.strength !== b.strength) {
        return a.strength === 'explicit' ? -1 : 1;
      }
      if (a.evidenceOffset !== b.evidenceOffset) {
        return a.evidenceOffset - b.evidenceOffset;
      }
      return a.id.localeCompare(b.id);
    });

    const earliestChar = charById.get(comp.explicitIds[0]!)!;
    const familyName = comp.dominantSurname
      ? `${comp.dominantSurname} family`
      : `${earliestChar.mainName}'s family`;

    families.push({
      id: `family-${compIdx + 1}`,
      name: familyName,
      surname: comp.dominantSurname,
      earliestEvidenceOffset: comp.earliestEvidenceOffset,
      width,
      height,
      members,
      links,
    });
  }

  return { families };
}
