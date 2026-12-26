// Pure, erasable TypeScript module for deterministic, no-spoiler character relationship maps.
// Node 22 native type-stripping compatible (no enums, namespaces, or parameter properties).
// Builds a graph strictly from the characters and relations discovered up to the reader's
// current position, with a deterministic concentric/circular SVG layout (zero physics, zero RNG).
import type {
  CharacterRelation,
  CharacterRelationKind,
  DiscoveredCharacter,
  StoryAnalysisResult,
  StoryItemSource,
} from './types.ts';

export interface RelationshipMapNode {
  readonly id: string;
  readonly name: string;
  readonly mentionCount: number;
  readonly firstAppearanceOffset: number;
  readonly degree: number;
  readonly x: number;
  readonly y: number;
  readonly source?: StoryItemSource;
}

export interface RelationshipMapEdge {
  readonly id: string;
  readonly sourceId: string;
  readonly targetId: string;
  readonly sourceName: string;
  readonly targetName: string;
  readonly kind: CharacterRelationKind;
  readonly label: string;
  readonly weight: number;
  readonly evidenceOffset: number;
  readonly sourceX: number;
  readonly sourceY: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly labelX: number;
  readonly labelY: number;
  readonly source?: StoryItemSource;
}

export interface RelationshipMap {
  readonly width: number;
  readonly height: number;
  readonly nodes: readonly RelationshipMapNode[];
  readonly edges: readonly RelationshipMapEdge[];
}

export interface RelationshipMapInput {
  readonly characters: readonly Pick<
    DiscoveredCharacter,
    'id' | 'mainName' | 'mentionCount' | 'firstAppearanceOffset' | 'source' | 'descriptionSource' | 'aiMergedFrom'
  >[];
  readonly relations?: readonly CharacterRelation[] | undefined;
  /**
   * Optional allowlist of relation kinds to include as edges in the map.
   * When omitted, all relation kinds (`explicit`, `talks-to`, `appears-with`) are included
   * with precedence `explicit` > `talks-to` > `appears-with`.
   */
  readonly kinds?: readonly CharacterRelationKind[] | undefined;
}

const KIND_PRIORITY: Record<CharacterRelationKind, number> = {
  explicit: 0,
  'talks-to': 1,
  'appears-with': 2,
};

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100;
}

function stripTrailingOf(label: string): string {
  const trimmed = label.trim();
  return trimmed.endsWith(' of') ? trimmed.slice(0, -3).trim() : trimmed;
}

function formatUndirectedEdgeLabel(
  kind: CharacterRelationKind,
  forwardLabel: string | null,
  reverseLabel: string | null,
): string {
  if (kind === 'talks-to') {
    return 'talks with';
  }
  if (kind === 'appears-with') {
    return 'appears with';
  }

  const fwd = forwardLabel ? stripTrailingOf(forwardLabel) : '';
  const rev = reverseLabel ? stripTrailingOf(reverseLabel) : '';
  if (fwd && rev) {
    if (fwd.toLowerCase() === rev.toLowerCase()) {
      return fwd;
    }
    return `${fwd} / ${rev}`;
  }
  if (fwd) return fwd;
  if (rev) return rev;
  return 'related';
}

interface PendingEdge {
  readonly sourceId: string;
  readonly targetId: string;
  readonly kind: CharacterRelationKind;
  readonly label: string;
  readonly weight: number;
  readonly evidenceOffset: number;
  readonly source?: StoryItemSource;
}

type LayoutCharInput = Pick<
  DiscoveredCharacter,
  'id' | 'mainName' | 'mentionCount' | 'firstAppearanceOffset' | 'source' | 'descriptionSource' | 'aiMergedFrom'
>;

function resolveNodeSource(ch: LayoutCharInput): StoryItemSource | undefined {
  if (ch.source === 'ai' || (ch.aiMergedFrom && ch.aiMergedFrom.length > 0)) {
    return 'ai';
  }
  return ch.source;
}

function layoutNodesDeterministically(
  orderedChars: readonly LayoutCharInput[],
  degreeById: ReadonlyMap<string, number>,
): { readonly width: number; readonly height: number; readonly nodes: RelationshipMapNode[] } {
  const count = orderedChars.length;
  if (count === 0) {
    return { width: 360, height: 220, nodes: [] };
  }

  if (count === 1) {
    const ch = orderedChars[0]!;
    const width = 360;
    const height = 220;
    const nodeSource = resolveNodeSource(ch);
    return {
      width,
      height,
      nodes: [
        {
          id: ch.id,
          name: ch.mainName,
          mentionCount: ch.mentionCount,
          firstAppearanceOffset: ch.firstAppearanceOffset,
          degree: degreeById.get(ch.id) ?? 0,
          x: width / 2,
          y: height / 2,
          ...(nodeSource !== undefined ? { source: nodeSource } : {}),
        },
      ],
    };
  }

  if (count === 2) {
    const width = 380;
    const height = 220;
    const positions = [
      { x: 100, y: 110 },
      { x: 280, y: 110 },
    ];
    return {
      width,
      height,
      nodes: orderedChars.map((ch, idx) => {
        const nodeSource = resolveNodeSource(ch);
        return {
          id: ch.id,
          name: ch.mainName,
          mentionCount: ch.mentionCount,
          firstAppearanceOffset: ch.firstAppearanceOffset,
          degree: degreeById.get(ch.id) ?? 0,
          x: positions[idx]!.x,
          y: positions[idx]!.y,
          ...(nodeSource !== undefined ? { source: nodeSource } : {}),
        };
      }),
    };
  }

  // Single circle for up to 10 nodes; concentric rings for larger casts.
  const MAX_SINGLE_RING = 10;
  if (count <= MAX_SINGLE_RING) {
    const radiusX = count <= 4 ? 125 : count <= 6 ? 145 : 170;
    const radiusY = count <= 4 ? 100 : count <= 6 ? 125 : 145;
    const padX = 88;
    const padY = 56;
    const width = Math.round((radiusX + padX) * 2);
    const height = Math.round((radiusY + padY) * 2);
    const cx = width / 2;
    const cy = height / 2;

    const nodes: RelationshipMapNode[] = orderedChars.map((ch, idx) => {
      const angle = -Math.PI / 2 + (2 * Math.PI * idx) / count;
      const nodeSource = resolveNodeSource(ch);
      return {
        id: ch.id,
        name: ch.mainName,
        mentionCount: ch.mentionCount,
        firstAppearanceOffset: ch.firstAppearanceOffset,
        degree: degreeById.get(ch.id) ?? 0,
        x: roundCoord(cx + radiusX * Math.cos(angle)),
        y: roundCoord(cy + radiusY * Math.sin(angle)),
        ...(nodeSource !== undefined ? { source: nodeSource } : {}),
      };
    });

    return { width, height, nodes };
  }

  // Concentric rings: inner ring holds up to 8 earliest characters, outer rings hold the rest.
  const rings: Array<Array<LayoutCharInput>> = [];
  let cursor = 0;
  let ringCapacity = 8;
  while (cursor < count) {
    rings.push(orderedChars.slice(cursor, cursor + ringCapacity));
    cursor += ringCapacity;
    ringCapacity = Math.min(ringCapacity + 6, 18);
  }

  const baseRadiusX = 140;
  const baseRadiusY = 120;
  const ringStepX = 115;
  const ringStepY = 95;
  const maxRingIdx = rings.length - 1;
  const outerRadiusX = baseRadiusX + maxRingIdx * ringStepX;
  const outerRadiusY = baseRadiusY + maxRingIdx * ringStepY;
  const padX = 96;
  const padY = 60;
  const width = Math.round((outerRadiusX + padX) * 2);
  const height = Math.round((outerRadiusY + padY) * 2);
  const cx = width / 2;
  const cy = height / 2;

  const nodes: RelationshipMapNode[] = [];
  for (let ringIdx = 0; ringIdx < rings.length; ringIdx += 1) {
    const ring = rings[ringIdx]!;
    const rx = baseRadiusX + ringIdx * ringStepX;
    const ry = baseRadiusY + ringIdx * ringStepY;
    const phaseOffset = ringIdx % 2 === 1 ? Math.PI / ring.length : 0;

    for (let i = 0; i < ring.length; i += 1) {
      const ch = ring[i]!;
      const angle = -Math.PI / 2 + phaseOffset + (2 * Math.PI * i) / ring.length;
      const nodeSource = resolveNodeSource(ch);
      nodes.push({
        id: ch.id,
        name: ch.mainName,
        mentionCount: ch.mentionCount,
        firstAppearanceOffset: ch.firstAppearanceOffset,
        degree: degreeById.get(ch.id) ?? 0,
        x: roundCoord(cx + rx * Math.cos(angle)),
        y: roundCoord(cy + ry * Math.sin(angle)),
        ...(nodeSource !== undefined ? { source: nodeSource } : {}),
      });
    }
  }

  return { width, height, nodes };
}

/**
 * Builds a deterministic, spoiler-free character relationship map from a
 * `StoryAnalysisResult` (or equivalent character/relation subset).
 *
 * - Nodes represent characters discovered up to the reader's current position.
 * - Edges deduplicate directed relations into undirected labelled links using
 *   strict kind precedence: `explicit` > `talks-to` > `appears-with`.
 * - Layout coordinates are computed purely mathematically with zero physics
 *   simulation and zero randomness.
 */
export function buildRelationshipMap(
  input: StoryAnalysisResult | RelationshipMapInput,
): RelationshipMap {
  // Stable causal ordering by first appearance offset, then character ID.
  const orderedChars = [...input.characters].sort((a, b) => {
    if (a.firstAppearanceOffset !== b.firstAppearanceOffset) {
      return a.firstAppearanceOffset - b.firstAppearanceOffset;
    }
    return a.id.localeCompare(b.id);
  });

  const orderIndexById = new Map<string, number>();
  const nameById = new Map<string, string>();
  for (let i = 0; i < orderedChars.length; i += 1) {
    const ch = orderedChars[i]!;
    orderIndexById.set(ch.id, i);
    nameById.set(ch.id, ch.mainName);
  }

  // Group relations by unordered pair, canonicalized so sourceId appears earlier in the story.
  interface PairBucket {
    readonly sourceId: string;
    readonly targetId: string;
    bestKind: CharacterRelationKind;
    forwardLabel: string | null;
    reverseLabel: string | null;
    forwardCount: number;
    reverseCount: number;
    evidenceOffset: number;
    source?: StoryItemSource;
  }

  const allowedKinds =
    'kinds' in input && input.kinds !== undefined ? new Set<CharacterRelationKind>(input.kinds) : null;

  const buckets = new Map<string, PairBucket>();
  for (const rel of input.relations ?? []) {
    if (allowedKinds !== null && !allowedKinds.has(rel.kind)) {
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

    const isForward = srcIdx < tgtIdx;
    const firstId = isForward ? rel.sourceCharacterId : rel.targetCharacterId;
    const secondId = isForward ? rel.targetCharacterId : rel.sourceCharacterId;
    const pairKey = `${firstId}|${secondId}`;

    let bucket = buckets.get(pairKey);
    if (!bucket) {
      bucket = {
        sourceId: firstId,
        targetId: secondId,
        bestKind: rel.kind,
        forwardLabel: isForward ? rel.label : null,
        reverseLabel: isForward ? null : rel.label,
        forwardCount: isForward ? rel.count : 0,
        reverseCount: isForward ? 0 : rel.count,
        evidenceOffset: rel.evidenceOffset,
        ...(rel.source !== undefined ? { source: rel.source } : {}),
      };
      buckets.set(pairKey, bucket);
      continue;
    }

    const incomingPriority = KIND_PRIORITY[rel.kind];
    const currentPriority = KIND_PRIORITY[bucket.bestKind];

    if (incomingPriority < currentPriority) {
      bucket.bestKind = rel.kind;
      bucket.forwardLabel = isForward ? rel.label : null;
      bucket.reverseLabel = isForward ? null : rel.label;
      bucket.forwardCount = isForward ? rel.count : 0;
      bucket.reverseCount = isForward ? 0 : rel.count;
      bucket.evidenceOffset = rel.evidenceOffset;
      if (rel.source !== undefined) {
        bucket.source = rel.source;
      } else {
        delete bucket.source;
      }
    } else if (incomingPriority === currentPriority) {
      if (rel.evidenceOffset < bucket.evidenceOffset) {
        bucket.evidenceOffset = rel.evidenceOffset;
      }
      if (rel.source === 'ai' && bucket.source !== 'user') {
        bucket.source = 'ai';
      } else if (rel.source === 'user') {
        bucket.source = 'user';
      }
      if (isForward) {
        if (bucket.forwardLabel === null) {
          bucket.forwardLabel = rel.label;
        }
        bucket.forwardCount = Math.max(bucket.forwardCount, rel.count);
      } else {
        if (bucket.reverseLabel === null) {
          bucket.reverseLabel = rel.label;
        }
        bucket.reverseCount = Math.max(bucket.reverseCount, rel.count);
      }
    }
  }

  const pendingEdges: PendingEdge[] = Array.from(buckets.values()).map((bucket) => ({
    sourceId: bucket.sourceId,
    targetId: bucket.targetId,
    kind: bucket.bestKind,
    label: formatUndirectedEdgeLabel(bucket.bestKind, bucket.forwardLabel, bucket.reverseLabel),
    weight: Math.max(1, bucket.forwardCount, bucket.reverseCount),
    evidenceOffset: bucket.evidenceOffset,
    ...(bucket.source !== undefined ? { source: bucket.source } : {}),
  }));

  pendingEdges.sort((a, b) => {
    if (a.evidenceOffset !== b.evidenceOffset) {
      return a.evidenceOffset - b.evidenceOffset;
    }
    if (KIND_PRIORITY[a.kind] !== KIND_PRIORITY[b.kind]) {
      return KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind];
    }
    if (a.sourceId !== b.sourceId) {
      return a.sourceId.localeCompare(b.sourceId);
    }
    return a.targetId.localeCompare(b.targetId);
  });

  const degreeById = new Map<string, number>();
  for (const edge of pendingEdges) {
    degreeById.set(edge.sourceId, (degreeById.get(edge.sourceId) ?? 0) + 1);
    degreeById.set(edge.targetId, (degreeById.get(edge.targetId) ?? 0) + 1);
  }

  const { width, height, nodes } = layoutNodesDeterministically(orderedChars, degreeById);
  const nodeById = new Map<string, RelationshipMapNode>(nodes.map((node) => [node.id, node]));

  const edges: RelationshipMapEdge[] = [];
  for (let i = 0; i < pendingEdges.length; i += 1) {
    const edge = pendingEdges[i]!;
    const sourceNode = nodeById.get(edge.sourceId);
    const targetNode = nodeById.get(edge.targetId);
    if (!sourceNode || !targetNode) {
      continue;
    }

    const dx = targetNode.x - sourceNode.x;
    const dy = targetNode.y - sourceNode.y;
    const dist = Math.hypot(dx, dy) || 1;
    // Slight deterministic alternating stagger along the edge and perpendicular normal
    // to reduce label overlap on crossing chords without any animation or randomness.
    const t = pendingEdges.length <= 2 ? 0.5 : i % 3 === 0 ? 0.46 : i % 3 === 1 ? 0.54 : 0.5;
    const perpOffset = pendingEdges.length <= 2 ? -10 : i % 2 === 0 ? -9 : 9;
    const nx = -dy / dist;
    const ny = dx / dist;

    edges.push({
      id: `${edge.sourceId}--${edge.targetId}`,
      sourceId: edge.sourceId,
      targetId: edge.targetId,
      sourceName: nameById.get(edge.sourceId) ?? edge.sourceId,
      targetName: nameById.get(edge.targetId) ?? edge.targetId,
      kind: edge.kind,
      label: edge.label,
      weight: edge.weight,
      evidenceOffset: edge.evidenceOffset,
      sourceX: sourceNode.x,
      sourceY: sourceNode.y,
      targetX: targetNode.x,
      targetY: targetNode.y,
      labelX: roundCoord(sourceNode.x + dx * t + nx * perpOffset),
      labelY: roundCoord(sourceNode.y + dy * t + ny * perpOffset),
      ...(edge.source !== undefined ? { source: edge.source } : {}),
    });
  }

  return { width, height, nodes, edges };
}
