// Offline, deterministic, rule-based character relation extraction.
// Pure erasable TypeScript (Node 22 native type-stripping compatible).
// Derives three relation signals strictly from the text read so far (no-spoiler):
// 1. Explicit kinship and role words found next to two character names
// 2. Speaker-addressee dialogue pairs from attributed quotations and vocatives
// 3. Paragraph co-mentions between discovered characters
// Uses only a small generic English kinship and role lexicon (zero corpus data).
import type {
  CharacterAnalysisPass,
  CharacterMentionRecord,
  ClusterCausalInfo,
  ClusterSnapshot,
} from './characters.ts';
import type { DialoguePairEvidence, ResolvedConversationTurn } from './quotations.ts';
import type { InferredGender } from './resources.ts';
import type { CharacterRelation, CharacterRelationKind } from './types.ts';

interface RelationLexiconEntry {
  readonly canonical: string;
  readonly inverseMale: string;
  readonly inverseFemale: string;
  readonly inverseNeutral: string;
}

const RELATION_LEXICON: ReadonlyMap<string, RelationLexiconEntry> = new Map<
  string,
  RelationLexiconEntry
>([
  // Immediate family
  ['mother', { canonical: 'mother', inverseMale: 'son', inverseFemale: 'daughter', inverseNeutral: 'child' }],
  ['mom', { canonical: 'mother', inverseMale: 'son', inverseFemale: 'daughter', inverseNeutral: 'child' }],
  ['mama', { canonical: 'mother', inverseMale: 'son', inverseFemale: 'daughter', inverseNeutral: 'child' }],
  ['mamma', { canonical: 'mother', inverseMale: 'son', inverseFemale: 'daughter', inverseNeutral: 'child' }],
  ['father', { canonical: 'father', inverseMale: 'son', inverseFemale: 'daughter', inverseNeutral: 'child' }],
  ['dad', { canonical: 'father', inverseMale: 'son', inverseFemale: 'daughter', inverseNeutral: 'child' }],
  ['papa', { canonical: 'father', inverseMale: 'son', inverseFemale: 'daughter', inverseNeutral: 'child' }],
  ['parent', { canonical: 'parent', inverseMale: 'son', inverseFemale: 'daughter', inverseNeutral: 'child' }],
  ['son', { canonical: 'son', inverseMale: 'father', inverseFemale: 'mother', inverseNeutral: 'parent' }],
  ['daughter', { canonical: 'daughter', inverseMale: 'father', inverseFemale: 'mother', inverseNeutral: 'parent' }],
  ['child', { canonical: 'child', inverseMale: 'father', inverseFemale: 'mother', inverseNeutral: 'parent' }],
  ['sister', { canonical: 'sister', inverseMale: 'brother', inverseFemale: 'sister', inverseNeutral: 'sibling' }],
  ['brother', { canonical: 'brother', inverseMale: 'brother', inverseFemale: 'sister', inverseNeutral: 'sibling' }],
  ['sibling', { canonical: 'sibling', inverseMale: 'brother', inverseFemale: 'sister', inverseNeutral: 'sibling' }],
  ['twin', { canonical: 'twin', inverseMale: 'twin', inverseFemale: 'twin', inverseNeutral: 'twin' }],
  ['wife', { canonical: 'wife', inverseMale: 'husband', inverseFemale: 'wife', inverseNeutral: 'spouse' }],
  ['husband', { canonical: 'husband', inverseMale: 'husband', inverseFemale: 'wife', inverseNeutral: 'spouse' }],
  ['spouse', { canonical: 'spouse', inverseMale: 'husband', inverseFemale: 'wife', inverseNeutral: 'spouse' }],
  ['fiance', { canonical: 'betrothed', inverseMale: 'betrothed', inverseFemale: 'betrothed', inverseNeutral: 'betrothed' }],
  ['fiancee', { canonical: 'betrothed', inverseMale: 'betrothed', inverseFemale: 'betrothed', inverseNeutral: 'betrothed' }],
  ['fiancé', { canonical: 'betrothed', inverseMale: 'betrothed', inverseFemale: 'betrothed', inverseNeutral: 'betrothed' }],
  ['fiancée', { canonical: 'betrothed', inverseMale: 'betrothed', inverseFemale: 'betrothed', inverseNeutral: 'betrothed' }],
  ['betrothed', { canonical: 'betrothed', inverseMale: 'betrothed', inverseFemale: 'betrothed', inverseNeutral: 'betrothed' }],

  // Extended family
  ['aunt', { canonical: 'aunt', inverseMale: 'nephew', inverseFemale: 'niece', inverseNeutral: 'relative' }],
  ['auntie', { canonical: 'aunt', inverseMale: 'nephew', inverseFemale: 'niece', inverseNeutral: 'relative' }],
  ['uncle', { canonical: 'uncle', inverseMale: 'nephew', inverseFemale: 'niece', inverseNeutral: 'relative' }],
  ['niece', { canonical: 'niece', inverseMale: 'uncle', inverseFemale: 'aunt', inverseNeutral: 'relative' }],
  ['nephew', { canonical: 'nephew', inverseMale: 'uncle', inverseFemale: 'aunt', inverseNeutral: 'relative' }],
  ['cousin', { canonical: 'cousin', inverseMale: 'cousin', inverseFemale: 'cousin', inverseNeutral: 'cousin' }],
  ['grandmother', { canonical: 'grandmother', inverseMale: 'grandson', inverseFemale: 'granddaughter', inverseNeutral: 'grandchild' }],
  ['grandma', { canonical: 'grandmother', inverseMale: 'grandson', inverseFemale: 'granddaughter', inverseNeutral: 'grandchild' }],
  ['grandfather', { canonical: 'grandfather', inverseMale: 'grandson', inverseFemale: 'granddaughter', inverseNeutral: 'grandchild' }],
  ['grandpa', { canonical: 'grandfather', inverseMale: 'grandson', inverseFemale: 'granddaughter', inverseNeutral: 'grandchild' }],
  ['grandson', { canonical: 'grandson', inverseMale: 'grandfather', inverseFemale: 'grandmother', inverseNeutral: 'grandparent' }],
  ['granddaughter', { canonical: 'granddaughter', inverseMale: 'grandfather', inverseFemale: 'grandmother', inverseNeutral: 'grandparent' }],
  ['grandchild', { canonical: 'grandchild', inverseMale: 'grandfather', inverseFemale: 'grandmother', inverseNeutral: 'grandparent' }],
  ['stepmother', { canonical: 'stepmother', inverseMale: 'stepson', inverseFemale: 'stepdaughter', inverseNeutral: 'stepchild' }],
  ['stepfather', { canonical: 'stepfather', inverseMale: 'stepson', inverseFemale: 'stepdaughter', inverseNeutral: 'stepchild' }],
  ['stepson', { canonical: 'stepson', inverseMale: 'stepfather', inverseFemale: 'stepmother', inverseNeutral: 'stepparent' }],
  ['stepdaughter', { canonical: 'stepdaughter', inverseMale: 'stepfather', inverseFemale: 'stepmother', inverseNeutral: 'stepparent' }],
  ['stepbrother', { canonical: 'stepbrother', inverseMale: 'stepbrother', inverseFemale: 'stepsister', inverseNeutral: 'stepsibling' }],
  ['stepsister', { canonical: 'stepsister', inverseMale: 'stepbrother', inverseFemale: 'stepsister', inverseNeutral: 'stepsibling' }],
  ['mother-in-law', { canonical: 'mother-in-law', inverseMale: 'son-in-law', inverseFemale: 'daughter-in-law', inverseNeutral: 'relative' }],
  ['father-in-law', { canonical: 'father-in-law', inverseMale: 'son-in-law', inverseFemale: 'daughter-in-law', inverseNeutral: 'relative' }],
  ['son-in-law', { canonical: 'son-in-law', inverseMale: 'father-in-law', inverseFemale: 'mother-in-law', inverseNeutral: 'relative' }],
  ['daughter-in-law', { canonical: 'daughter-in-law', inverseMale: 'father-in-law', inverseFemale: 'mother-in-law', inverseNeutral: 'relative' }],
  ['brother-in-law', { canonical: 'brother-in-law', inverseMale: 'brother-in-law', inverseFemale: 'sister-in-law', inverseNeutral: 'relative' }],
  ['sister-in-law', { canonical: 'sister-in-law', inverseMale: 'brother-in-law', inverseFemale: 'sister-in-law', inverseNeutral: 'relative' }],
  ['godfather', { canonical: 'godfather', inverseMale: 'godson', inverseFemale: 'goddaughter', inverseNeutral: 'godchild' }],
  ['godmother', { canonical: 'godmother', inverseMale: 'godson', inverseFemale: 'goddaughter', inverseNeutral: 'godchild' }],
  ['godson', { canonical: 'godson', inverseMale: 'godfather', inverseFemale: 'godmother', inverseNeutral: 'godparent' }],
  ['goddaughter', { canonical: 'goddaughter', inverseMale: 'godfather', inverseFemale: 'godmother', inverseNeutral: 'godparent' }],
  ['guardian', { canonical: 'guardian', inverseMale: 'ward', inverseFemale: 'ward', inverseNeutral: 'ward' }],
  ['ward', { canonical: 'ward', inverseMale: 'guardian', inverseFemale: 'guardian', inverseNeutral: 'guardian' }],

  // Social and role relationships
  ['friend', { canonical: 'friend', inverseMale: 'friend', inverseFemale: 'friend', inverseNeutral: 'friend' }],
  ['companion', { canonical: 'companion', inverseMale: 'companion', inverseFemale: 'companion', inverseNeutral: 'companion' }],
  ['partner', { canonical: 'partner', inverseMale: 'partner', inverseFemale: 'partner', inverseNeutral: 'partner' }],
  ['colleague', { canonical: 'colleague', inverseMale: 'colleague', inverseFemale: 'colleague', inverseNeutral: 'colleague' }],
  ['ally', { canonical: 'ally', inverseMale: 'ally', inverseFemale: 'ally', inverseNeutral: 'ally' }],
  ['confidant', { canonical: 'confidant', inverseMale: 'confidant', inverseFemale: 'confidante', inverseNeutral: 'confidant' }],
  ['confidante', { canonical: 'confidante', inverseMale: 'confidant', inverseFemale: 'confidante', inverseNeutral: 'confidant' }],
  ['neighbor', { canonical: 'neighbor', inverseMale: 'neighbor', inverseFemale: 'neighbor', inverseNeutral: 'neighbor' }],
  ['neighbour', { canonical: 'neighbour', inverseMale: 'neighbour', inverseFemale: 'neighbour', inverseNeutral: 'neighbour' }],
  ['classmate', { canonical: 'classmate', inverseMale: 'classmate', inverseFemale: 'classmate', inverseNeutral: 'classmate' }],
  ['roommate', { canonical: 'roommate', inverseMale: 'roommate', inverseFemale: 'roommate', inverseNeutral: 'roommate' }],
  ['acquaintance', { canonical: 'acquaintance', inverseMale: 'acquaintance', inverseFemale: 'acquaintance', inverseNeutral: 'acquaintance' }],
  ['rival', { canonical: 'rival', inverseMale: 'rival', inverseFemale: 'rival', inverseNeutral: 'rival' }],
  ['enemy', { canonical: 'enemy', inverseMale: 'enemy', inverseFemale: 'enemy', inverseNeutral: 'enemy' }],
  ['master', { canonical: 'master', inverseMale: 'servant', inverseFemale: 'servant', inverseNeutral: 'servant' }],
  ['mistress', { canonical: 'mistress', inverseMale: 'servant', inverseFemale: 'servant', inverseNeutral: 'servant' }],
  ['employer', { canonical: 'employer', inverseMale: 'employee', inverseFemale: 'employee', inverseNeutral: 'employee' }],
  ['servant', { canonical: 'servant', inverseMale: 'employer', inverseFemale: 'employer', inverseNeutral: 'employer' }],
  ['maid', { canonical: 'maid', inverseMale: 'employer', inverseFemale: 'employer', inverseNeutral: 'employer' }],
  ['valet', { canonical: 'valet', inverseMale: 'employer', inverseFemale: 'employer', inverseNeutral: 'employer' }],
  ['butler', { canonical: 'butler', inverseMale: 'employer', inverseFemale: 'employer', inverseNeutral: 'employer' }],
  ['housekeeper', { canonical: 'housekeeper', inverseMale: 'employer', inverseFemale: 'employer', inverseNeutral: 'employer' }],
  ['governess', { canonical: 'governess', inverseMale: 'employer', inverseFemale: 'employer', inverseNeutral: 'employer' }],
  ['steward', { canonical: 'steward', inverseMale: 'employer', inverseFemale: 'employer', inverseNeutral: 'employer' }],
  ['employee', { canonical: 'employee', inverseMale: 'employer', inverseFemale: 'employer', inverseNeutral: 'employer' }],
  ['assistant', { canonical: 'assistant', inverseMale: 'employer', inverseFemale: 'employer', inverseNeutral: 'employer' }],
  ['secretary', { canonical: 'secretary', inverseMale: 'employer', inverseFemale: 'employer', inverseNeutral: 'employer' }],
  ['clerk', { canonical: 'clerk', inverseMale: 'employer', inverseFemale: 'employer', inverseNeutral: 'employer' }],
  ['attendant', { canonical: 'attendant', inverseMale: 'employer', inverseFemale: 'employer', inverseNeutral: 'employer' }],
  ['mentor', { canonical: 'mentor', inverseMale: 'student', inverseFemale: 'student', inverseNeutral: 'student' }],
  ['teacher', { canonical: 'teacher', inverseMale: 'student', inverseFemale: 'student', inverseNeutral: 'student' }],
  ['tutor', { canonical: 'tutor', inverseMale: 'pupil', inverseFemale: 'pupil', inverseNeutral: 'pupil' }],
  ['student', { canonical: 'student', inverseMale: 'teacher', inverseFemale: 'teacher', inverseNeutral: 'teacher' }],
  ['pupil', { canonical: 'pupil', inverseMale: 'tutor', inverseFemale: 'tutor', inverseNeutral: 'tutor' }],
  ['apprentice', { canonical: 'apprentice', inverseMale: 'master', inverseFemale: 'mistress', inverseNeutral: 'mentor' }],
  ['doctor', { canonical: 'doctor', inverseMale: 'patient', inverseFemale: 'patient', inverseNeutral: 'patient' }],
  ['physician', { canonical: 'physician', inverseMale: 'patient', inverseFemale: 'patient', inverseNeutral: 'patient' }],
  ['patient', { canonical: 'patient', inverseMale: 'doctor', inverseFemale: 'doctor', inverseNeutral: 'doctor' }],
  ['lawyer', { canonical: 'lawyer', inverseMale: 'client', inverseFemale: 'client', inverseNeutral: 'client' }],
  ['solicitor', { canonical: 'solicitor', inverseMale: 'client', inverseFemale: 'client', inverseNeutral: 'client' }],
  ['client', { canonical: 'client', inverseMale: 'lawyer', inverseFemale: 'lawyer', inverseNeutral: 'lawyer' }],
  ['host', { canonical: 'host', inverseMale: 'guest', inverseFemale: 'guest', inverseNeutral: 'guest' }],
  ['hostess', { canonical: 'hostess', inverseMale: 'guest', inverseFemale: 'guest', inverseNeutral: 'guest' }],
  ['guest', { canonical: 'guest', inverseMale: 'host', inverseFemale: 'hostess', inverseNeutral: 'host' }],
  ['landlord', { canonical: 'landlord', inverseMale: 'tenant', inverseFemale: 'tenant', inverseNeutral: 'tenant' }],
  ['landlady', { canonical: 'landlady', inverseMale: 'tenant', inverseFemale: 'tenant', inverseNeutral: 'tenant' }],
  ['tenant', { canonical: 'tenant', inverseMale: 'landlord', inverseFemale: 'landlady', inverseNeutral: 'landlord' }],
]);

const RELATION_MODIFIER_WORDS: ReadonlySet<string> = new Set([
  'old', 'older', 'oldest', 'elder', 'eldest', 'young', 'younger', 'youngest',
  'little', 'dear', 'dearest', 'close', 'closest', 'best', 'good', 'great',
  'faithful', 'trusted', 'loyal', 'devoted', 'beloved', 'favorite', 'favourite',
  'only', 'own', 'late', 'former', 'new', 'first', 'second', 'third',
  'adopted', 'foster', 'step', 'half', 'estranged', 'distant', 'childhood',
  'lifelong', 'personal', 'private', 'chief', 'head', 'senior', 'junior',
  'chief', 'family', 'true', 'sworn', 'bitter', 'chief', 'longtime',
]);

const COPULA_WORDS: ReadonlySet<string> = new Set([
  'is', 'was', 'were', 'be', 'being', 'been', 'became', 'remained', 'proved',
]);

const WORD_CHAR_RE = /[A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF]/;

interface MutableRelationAccumulator {
  readonly sourceCharacterId: string;
  readonly targetCharacterId: string;
  readonly kind: CharacterRelationKind;
  readonly label: string;
  count: number;
  evidenceOffset: number;
}

type SentenceItem =
  | {
      readonly kind: 'mention';
      readonly clusterIndex: number;
      readonly characterId: string;
      readonly isPossessive: boolean;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly kind: 'word';
      readonly lower: string;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly kind: 'punct';
      readonly raw: string;
      readonly start: number;
      readonly end: number;
    };

function getCausalSnapshotAtOffset(
  clusters: readonly ClusterCausalInfo[],
  clusterIndex: number,
  offset: number,
): ClusterSnapshot | null {
  const cluster = clusters[clusterIndex];
  if (!cluster || cluster.snapshots.length === 0) {
    return null;
  }
  let lo = 0;
  let hi = cluster.snapshots.length - 1;
  let bestIdx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (cluster.snapshots[mid]!.offset <= offset) {
      bestIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return bestIdx >= 0 ? cluster.snapshots[bestIdx]! : null;
}

function getCausalGenderAtOffset(
  clusters: readonly ClusterCausalInfo[],
  clusterIndex: number,
  offset: number,
): InferredGender {
  return getCausalSnapshotAtOffset(clusters, clusterIndex, offset)?.gender ?? 'unknown';
}

function resolveInverseRelation(
  entry: RelationLexiconEntry,
  ownerGender: InferredGender,
): string {
  if (ownerGender === 'male') return entry.inverseMale;
  if (ownerGender === 'female') return entry.inverseFemale;
  return entry.inverseNeutral;
}

function recordRelation(
  map: Map<string, MutableRelationAccumulator>,
  sourceCharacterId: string,
  targetCharacterId: string,
  kind: CharacterRelationKind,
  label: string,
  evidenceOffset: number,
): void {
  if (sourceCharacterId === targetCharacterId) {
    return;
  }
  const key = `${sourceCharacterId}|${targetCharacterId}|${kind}|${label}`;
  const existing = map.get(key);
  if (existing) {
    existing.count += 1;
    if (evidenceOffset < existing.evidenceOffset) {
      existing.evidenceOffset = evidenceOffset;
    }
  } else {
    map.set(key, {
      sourceCharacterId,
      targetCharacterId,
      kind,
      label,
      count: 1,
      evidenceOffset,
    });
  }
}

function buildLineParagraphStarts(text: string): number[] {
  const starts: number[] = [0];
  const re = /\r?\n+/g;
  let match: RegExpExecArray | null = re.exec(text);
  while (match !== null) {
    const nextStart = match.index + match[0].length;
    if (nextStart < text.length) {
      starts.push(nextStart);
    }
    match = re.exec(text);
  }
  return starts;
}

function getParagraphIndex(paragraphStarts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = paragraphStarts.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (paragraphStarts[mid]! <= offset) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function tokenizeSentenceWindow(
  text: string,
  start: number,
  end: number,
  mentions: readonly CharacterMentionRecord[],
  clusters: readonly ClusterCausalInfo[],
): SentenceItem[] {
  const items: SentenceItem[] = [];
  let mIdx = 0;
  let i = start;

  while (i < end) {
    while (mIdx < mentions.length && mentions[mIdx]!.end <= i) {
      mIdx += 1;
    }
    const curMention = mentions[mIdx];
    if (curMention && i >= curMention.start && i < curMention.end) {
      const cluster = clusters[curMention.clusterIndex];
      if (cluster && cluster.id !== null && cluster.promotedAtOffset <= curMention.end) {
        items.push({
          kind: 'mention',
          clusterIndex: curMention.clusterIndex,
          characterId: cluster.id,
          isPossessive: curMention.isPossessive,
          start: curMention.start,
          end: curMention.end,
        });
      }
      i = curMention.end;
      if (
        curMention.isPossessive &&
        i + 1 < end &&
        (text[i] === "'" || text[i] === '\u2019') &&
        (text[i + 1] === 's' || text[i + 1] === 'S')
      ) {
        i += 2;
      }
      mIdx += 1;
      continue;
    }

    const ch = text[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\u00A0') {
      i += 1;
      continue;
    }

    if (WORD_CHAR_RE.test(ch)) {
      const wStart = i;
      i += 1;
      while (i < end) {
        const cur = text[i]!;
        if (WORD_CHAR_RE.test(cur)) {
          i += 1;
        } else if (
          (cur === '-' || cur === "'" || cur === '\u2019') &&
          i + 1 < end &&
          WORD_CHAR_RE.test(text[i + 1]!)
        ) {
          i += 2;
        } else {
          break;
        }
      }
      items.push({
        kind: 'word',
        lower: text.slice(wStart, i).toLowerCase(),
        start: wStart,
        end: i,
      });
      continue;
    }

    items.push({ kind: 'punct', raw: ch, start: i, end: i + 1 });
    i += 1;
  }

  return items;
}

function splitIntoSentences(items: readonly SentenceItem[]): SentenceItem[][] {
  const sentences: SentenceItem[][] = [];
  let current: SentenceItem[] = [];
  for (const item of items) {
    if (item.kind === 'punct' && (item.raw === '.' || item.raw === '!' || item.raw === '?')) {
      if (current.length > 0) {
        sentences.push(current);
        current = [];
      }
      continue;
    }
    current.push(item);
  }
  if (current.length > 0) {
    sentences.push(current);
  }
  return sentences;
}

function matchRelationWordAfterModifiers(
  sentence: readonly SentenceItem[],
  startIndex: number,
): { readonly entry: RelationLexiconEntry; readonly index: number } | null {
  let idx = startIndex;
  let skipped = 0;
  while (idx < sentence.length && skipped < 3) {
    const item = sentence[idx]!;
    if (item.kind !== 'word') {
      return null;
    }
    const entry = RELATION_LEXICON.get(item.lower);
    if (entry) {
      return { entry, index: idx };
    }
    if (RELATION_MODIFIER_WORDS.has(item.lower)) {
      idx += 1;
      skipped += 1;
      continue;
    }
    return null;
  }
  return null;
}

function findFollowingMention(
  sentence: readonly SentenceItem[],
  afterIndex: number,
): Extract<SentenceItem, { kind: 'mention' }> | null {
  let idx = afterIndex + 1;
  if (idx < sentence.length) {
    const cur = sentence[idx]!;
    if (cur.kind === 'punct' && (cur.raw === ',' || cur.raw === '\u2014' || cur.raw === '-')) {
      idx += 1;
    }
  }
  const target = sentence[idx];
  if (target && target.kind === 'mention' && !target.isPossessive) {
    return target;
  }
  return null;
}

function findPrecedingPronounOwner(
  sentence: readonly SentenceItem[],
  beforeIndex: number,
  pronoun: 'his' | 'her',
  clusters: readonly ClusterCausalInfo[],
  causalOffset: number,
): Extract<SentenceItem, { kind: 'mention' }> | null {
  const desiredGender: InferredGender = pronoun === 'his' ? 'male' : 'female';
  let fallbackUnknown: Extract<SentenceItem, { kind: 'mention' }> | null = null;
  let unknownCount = 0;

  for (let i = beforeIndex - 1; i >= 0; i -= 1) {
    const item = sentence[i]!;
    if (item.kind !== 'mention') continue;
    const gender = getCausalGenderAtOffset(clusters, item.clusterIndex, causalOffset);
    if (gender === desiredGender) {
      return item;
    }
    if (gender === 'unknown') {
      if (fallbackUnknown === null) {
        fallbackUnknown = item;
      }
      unknownCount += 1;
    }
  }

  return unknownCount === 1 ? fallbackUnknown : null;
}

function extractExplicitRelationsInParagraph(
  text: string,
  paraStart: number,
  paraEnd: number,
  paraMentions: readonly CharacterMentionRecord[],
  clusters: readonly ClusterCausalInfo[],
  accumulators: Map<string, MutableRelationAccumulator>,
): void {
  if (paraMentions.length < 2) {
    return;
  }

  const items = tokenizeSentenceWindow(text, paraStart, paraEnd, paraMentions, clusters);
  const sentences = splitIntoSentences(items);

  for (const sentence of sentences) {
    let mentionCount = 0;
    for (const item of sentence) {
      if (item.kind === 'mention') mentionCount += 1;
    }
    if (mentionCount < 2) {
      continue;
    }

    const recordedInSentence = new Set<string>();

    const recordPair = (
      subjectMention: Extract<SentenceItem, { kind: 'mention' }>,
      ownerMention: Extract<SentenceItem, { kind: 'mention' }>,
      entry: RelationLexiconEntry,
      evidenceOffset: number,
    ): void => {
      if (subjectMention.characterId === ownerMention.characterId) {
        return;
      }
      const dedupKey = `${subjectMention.characterId}|${ownerMention.characterId}|${entry.canonical}`;
      if (recordedInSentence.has(dedupKey)) {
        return;
      }
      recordedInSentence.add(dedupKey);

      const subjectPromotedAt = clusters[subjectMention.clusterIndex]?.promotedAtOffset ?? 0;
      const ownerPromotedAt = clusters[ownerMention.clusterIndex]?.promotedAtOffset ?? 0;
      const causalOffset = Math.max(evidenceOffset, subjectPromotedAt, ownerPromotedAt);

      const ownerGender = getCausalGenderAtOffset(
        clusters,
        ownerMention.clusterIndex,
        causalOffset,
      );
      const inverse = resolveInverseRelation(entry, ownerGender);

      recordRelation(
        accumulators,
        subjectMention.characterId,
        ownerMention.characterId,
        'explicit',
        `${entry.canonical} of`,
        causalOffset,
      );
      recordRelation(
        accumulators,
        ownerMention.characterId,
        subjectMention.characterId,
        'explicit',
        `${inverse} of`,
        causalOffset,
      );
    };

    for (let i = 0; i < sentence.length; i += 1) {
      const item = sentence[i]!;

      // Pattern 1 & 2: Possessive mention `A's [adj] <rel> [,] B` or `B [,/is/was] A's [adj] <rel>`
      if (item.kind === 'mention' && item.isPossessive) {
        const relMatch = matchRelationWordAfterModifiers(sentence, i + 1);
        if (!relMatch) continue;

        // Pattern 1: `A's [adj] <rel>[,] B`
        const afterMention = findFollowingMention(sentence, relMatch.index);
        if (afterMention && afterMention.characterId !== item.characterId) {
          recordPair(afterMention, item, relMatch.entry, Math.max(item.start, afterMention.start));
          continue;
        }

        // Pattern 2: `B, A's [adj] <rel>` or `B was/is A's [adj] <rel>`
        if (i >= 2) {
          const prev1 = sentence[i - 1]!;
          const prev2 = sentence[i - 2]!;
          const hasCommaOrCopula =
            (prev1.kind === 'punct' && (prev1.raw === ',' || prev1.raw === '\u2014')) ||
            (prev1.kind === 'word' && COPULA_WORDS.has(prev1.lower));
          if (hasCommaOrCopula && prev2.kind === 'mention' && !prev2.isPossessive) {
            const relTokenStart = sentence[relMatch.index]!.start;
            recordPair(
              prev2,
              item,
              relMatch.entry,
              Math.max(prev2.start, item.start, relTokenStart),
            );
          }
        }
        continue;
      }

      // Pattern 3: `B [,/is/was] the/a [adj] <rel> of A`
      if (
        item.kind === 'word' &&
        (item.lower === 'the' || item.lower === 'a' || item.lower === 'an')
      ) {
        const relMatch = matchRelationWordAfterModifiers(sentence, i + 1);
        if (!relMatch) continue;
        const afterRel = sentence[relMatch.index + 1];
        const ownerMention = sentence[relMatch.index + 2];
        if (
          afterRel &&
          afterRel.kind === 'word' &&
          afterRel.lower === 'of' &&
          ownerMention &&
          ownerMention.kind === 'mention' &&
          !ownerMention.isPossessive &&
          i >= 2
        ) {
          const prev1 = sentence[i - 1]!;
          const prev2 = sentence[i - 2]!;
          const hasCommaOrCopula =
            (prev1.kind === 'punct' && (prev1.raw === ',' || prev1.raw === '\u2014')) ||
            (prev1.kind === 'word' && COPULA_WORDS.has(prev1.lower));
          if (hasCommaOrCopula && prev2.kind === 'mention' && !prev2.isPossessive) {
            recordPair(
              prev2,
              ownerMention,
              relMatch.entry,
              Math.max(prev2.start, ownerMention.start),
            );
          }
        }
        continue;
      }

      // Pattern 4: `A ... his/her [adj] <rel> [,] B`
      if (item.kind === 'word' && (item.lower === 'his' || item.lower === 'her')) {
        const relMatch = matchRelationWordAfterModifiers(sentence, i + 1);
        if (!relMatch) continue;

        const ownerMention = findPrecedingPronounOwner(
          sentence,
          i,
          item.lower,
          clusters,
          item.start,
        );
        if (!ownerMention) continue;

        const afterMention = findFollowingMention(sentence, relMatch.index);
        if (afterMention && afterMention.characterId !== ownerMention.characterId) {
          recordPair(
            afterMention,
            ownerMention,
            relMatch.entry,
            Math.max(ownerMention.start, afterMention.start),
          );
        }
      }
    }
  }
}

const KIND_ORDER: Record<CharacterRelationKind, number> = {
  explicit: 0,
  'talks-to': 1,
  'appears-with': 2,
};

const ANONYMOUS_DEMOGRAPHIC_ROLE_RE =
  /^the\s+(?:(?:old|young|little|big|small|tall|short|fat|thin|elder|elderly|blind|deaf|poor|dark|fair|strange|new|other|first|second|third)\s+(?:man|woman|girl|boy|lady|gentleman|lord|child|baby|youth|fellow|visitor|guest|traveller|traveler|passenger)|(?:man|woman|girl|boy|lady|gentleman|child|baby|youth|fellow|visitor|guest|traveller|traveler|passenger|englishman|englishwoman|frenchman|frenchwoman|irishman|scotsman|german|russian|italian|spaniard|american|indian|pole|turk|greek|dutchman|swiss|dane|swede))$/i;

const SAINT_PREFIX_RE = /^(?:st\.?|saint)\s+/i;

export interface TurnBasedTalksToEdge {
  readonly sourceCharacterId: string;
  readonly targetCharacterId: string;
  readonly count: number;
  readonly evidenceOffset: number;
}

export interface BuildTurnBasedTalksToEdgesOptions {
  /** Causal first-verified-speaker offset map (when provided, both endpoints must be verified). */
  readonly firstSpokeOffsets?: ReadonlyMap<number, number> | undefined;
  /**
   * When true (default), consecutive turns require non-low turn confidence (`high` or `medium`)
   * so speculative turn-taking guesses do not introduce false-positive edges.
   */
  readonly requireNonLowTurnConfidence?: boolean | undefined;
}

function isNonDialogicClusterAtOffset(
  clusters: readonly ClusterCausalInfo[],
  clusterIndex: number,
  offset: number,
): boolean {
  const cluster = clusters[clusterIndex];
  if (!cluster || cluster.snapshots.length === 0) return false;
  const firstSnap = cluster.snapshots[0]!;
  if (firstSnap.offset > offset) return false;
  const causalSnap = getCausalSnapshotAtOffset(clusters, clusterIndex, offset);
  if (!causalSnap) return false;
  const causalName = causalSnap.speakerName.trim();
  if (causalName.length <= 2 || SAINT_PREFIX_RE.test(causalName)) {
    return true;
  }
  if (!ANONYMOUS_DEMOGRAPHIC_ROLE_RE.test(firstSnap.speakerName)) return false;
  // Only treat as anonymous demographic role if no named surface has joined the cluster by `offset`
  return ANONYMOUS_DEMOGRAPHIC_ROLE_RE.test(causalSnap.speakerName);
}

/**
 * Builds strictly causal `talks-to` edges from consecutive resolved turns within each
 * conversation (`speaker(n)` to `speaker(n+1)` when they differ and both are resolved),
 * weighted by consecutive-turn count.
 *
 * Drops single-occurrence edges (`count === 1`) when the pair never shares another
 * conversation elsewhere (`sharedConversations < 2`). Each edge's `evidenceOffset` is
 * the exact causal offset at which it first became eligible (second consecutive turn or
 * second shared conversation), preserving bidirectional no-spoiler prefix invariance.
 */
export function buildTurnBasedTalksToEdges(
  conversationTurns: readonly ResolvedConversationTurn[],
  clusters: readonly ClusterCausalInfo[],
  options: BuildTurnBasedTalksToEdgesOptions = {},
): TurnBasedTalksToEdge[] {
  if (conversationTurns.length < 2 || clusters.length === 0) {
    return [];
  }

  const firstSpokeOffsets = options.firstSpokeOffsets;
  const requireNonLowTurnConfidence = options.requireNonLowTurnConfidence ?? true;

  interface PairTurnState {
    readonly firstClusterIndex: number;
    readonly secondClusterIndex: number;
    consecutiveTurnCount: number;
    readonly sharedConversations: Set<number>;
    eligibleOffset: number | null;
  }

  const pairStates = new Map<string, PairTurnState>();
  const getOrCreatePair = (a: number, b: number): PairTurnState => {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = `${lo}|${hi}`;
    let state = pairStates.get(key);
    if (!state) {
      state = {
        firstClusterIndex: lo,
        secondClusterIndex: hi,
        consecutiveTurnCount: 0,
        sharedConversations: new Set<number>(),
        eligibleOffset: null,
      };
      pairStates.set(key, state);
    }
    return state;
  };

  const resolveCausalPairOffset = (
    clusterA: number,
    clusterB: number,
    rawOffset: number,
  ): number | null => {
    const infoA = clusters[clusterA];
    const infoB = clusters[clusterB];
    if (!infoA?.id || !infoB?.id || infoA.id === infoB.id) {
      return null;
    }
    let effectiveOffset = rawOffset;
    if (firstSpokeOffsets !== undefined) {
      const firstA = firstSpokeOffsets.get(clusterA);
      const firstB = firstSpokeOffsets.get(clusterB);
      if (firstA === undefined || firstB === undefined) {
        return null;
      }
      effectiveOffset = Math.max(effectiveOffset, firstA, firstB);
    }
    if (infoA.promotedAtOffset > effectiveOffset || infoB.promotedAtOffset > effectiveOffset) {
      return null;
    }
    if (
      isNonDialogicClusterAtOffset(clusters, clusterA, effectiveOffset) ||
      isNonDialogicClusterAtOffset(clusters, clusterB, effectiveOffset)
    ) {
      return null;
    }
    return effectiveOffset;
  };

  let activeConvId = -1;
  const speakersInCurrentConv = new Map<number, number>();
  let prevTurn: ResolvedConversationTurn | null = null;

  for (const turn of conversationTurns) {
    if (turn.conversationId !== activeConvId) {
      activeConvId = turn.conversationId;
      speakersInCurrentConv.clear();
      prevTurn = null;
    }

    const turnEligibleForConfidence =
      !requireNonLowTurnConfidence ||
      turn.confidence === undefined ||
      turn.confidence === 'high' ||
      turn.confidence === 'medium';

    // Record shared conversation membership causally with any other resolved speaker already in this conversation
    if (turnEligibleForConfidence) {
      for (const [otherCluster, otherOffset] of speakersInCurrentConv) {
        if (otherCluster === turn.speakerClusterIndex) continue;
        const effectiveOffset = resolveCausalPairOffset(
          turn.speakerClusterIndex,
          otherCluster,
          Math.max(turn.evidenceOffset, otherOffset),
        );
        if (effectiveOffset === null) continue;
        const pair = getOrCreatePair(turn.speakerClusterIndex, otherCluster);
        pair.sharedConversations.add(turn.conversationId);
        if (
          pair.eligibleOffset === null &&
          pair.consecutiveTurnCount >= 1 &&
          pair.sharedConversations.size >= 2
        ) {
          pair.eligibleOffset = effectiveOffset;
        }
      }
      if (!speakersInCurrentConv.has(turn.speakerClusterIndex)) {
        speakersInCurrentConv.set(turn.speakerClusterIndex, turn.evidenceOffset);
      }
    }

    // Record consecutive resolved turn transition (turn n -> turn n+1 in the same conversation)
    if (
      prevTurn !== null &&
      prevTurn.conversationId === turn.conversationId &&
      turn.turnIndex === prevTurn.turnIndex + 1 &&
      prevTurn.speakerClusterIndex !== turn.speakerClusterIndex
    ) {
      const prevEligibleForConfidence =
        !requireNonLowTurnConfidence ||
        prevTurn.confidence === undefined ||
        prevTurn.confidence === 'high' ||
        prevTurn.confidence === 'medium';

      if (turnEligibleForConfidence && prevEligibleForConfidence) {
        const effectiveOffset = resolveCausalPairOffset(
          prevTurn.speakerClusterIndex,
          turn.speakerClusterIndex,
          Math.max(prevTurn.evidenceOffset, turn.evidenceOffset),
        );
        if (effectiveOffset !== null) {
          const pair = getOrCreatePair(prevTurn.speakerClusterIndex, turn.speakerClusterIndex);
          pair.consecutiveTurnCount += 1;
          pair.sharedConversations.add(turn.conversationId);
          if (
            pair.eligibleOffset === null &&
            (pair.consecutiveTurnCount >= 2 || pair.sharedConversations.size >= 2)
          ) {
            pair.eligibleOffset = effectiveOffset;
          }
        }
      }
    }

    prevTurn = turn;
  }

  const edges: TurnBasedTalksToEdge[] = [];
  for (const state of pairStates.values()) {
    // Drop edges seen only once when the pair never shares a conversation elsewhere
    if (state.consecutiveTurnCount === 0 || state.eligibleOffset === null) {
      continue;
    }
    if (state.consecutiveTurnCount === 1 && state.sharedConversations.size < 2) {
      continue;
    }
    const idA = clusters[state.firstClusterIndex]?.id;
    const idB = clusters[state.secondClusterIndex]?.id;
    if (!idA || !idB || idA === idB) continue;
    const [sourceCharacterId, targetCharacterId] = idA < idB ? [idA, idB] : [idB, idA];
    edges.push({
      sourceCharacterId,
      targetCharacterId,
      count: state.consecutiveTurnCount,
      evidenceOffset: state.eligibleOffset,
    });
  }

  edges.sort((a, b) => {
    if (a.evidenceOffset !== b.evidenceOffset) {
      return a.evidenceOffset - b.evidenceOffset;
    }
    if (a.sourceCharacterId !== b.sourceCharacterId) {
      return a.sourceCharacterId.localeCompare(b.sourceCharacterId);
    }
    return a.targetCharacterId.localeCompare(b.targetCharacterId);
  });

  return edges;
}

/**
 * Extracts character relations strictly from the analyzed text prefix:
 * - explicit kinship and role words adjacent to two names
 * - `talks-to` pairs merged from consecutive resolved conversation turns and vocative/addressee signals
 * - paragraph co-mentions between discovered characters
 */
export function extractCharacterRelations(
  text: string,
  characterPass: CharacterAnalysisPass,
  dialoguePairs: readonly DialoguePairEvidence[],
  firstSpokeOffsets?: ReadonlyMap<number, number>,
  conversationTurns?: readonly ResolvedConversationTurn[],
  fallbackFirstSpokeOffsets?: ReadonlyMap<number, number>,
): CharacterRelation[] {
  const { mentions, clusters } = characterPass;
  if (!text || clusters.length === 0) {
    return [];
  }

  const accumulators = new Map<string, MutableRelationAccumulator>();

  // 1a. Consecutive resolved turns within one conversation (`talks-to`, primary turn-based source)
  const mergedTalksTo = new Map<
    string,
    {
      readonly sourceCharacterId: string;
      readonly targetCharacterId: string;
      turnCount: number;
      addrCount: number;
      evidenceOffset: number;
    }
  >();

  const upsertTalksTo = (
    idA: string,
    idB: string,
    sourceKind: 'turn' | 'addr',
    countDelta: number,
    evidenceOffset: number,
  ): void => {
    if (idA === idB) return;
    const [firstId, secondId] = idA < idB ? [idA, idB] : [idB, idA];
    const key = `${firstId}|${secondId}`;
    const existing = mergedTalksTo.get(key);
    if (!existing) {
      mergedTalksTo.set(key, {
        sourceCharacterId: firstId,
        targetCharacterId: secondId,
        turnCount: sourceKind === 'turn' ? countDelta : 0,
        addrCount: sourceKind === 'addr' ? countDelta : 0,
        evidenceOffset,
      });
    } else {
      if (sourceKind === 'turn') {
        existing.turnCount += countDelta;
      } else {
        existing.addrCount += countDelta;
      }
      if (evidenceOffset < existing.evidenceOffset) {
        existing.evidenceOffset = evidenceOffset;
      }
    }
  };

  if (conversationTurns && conversationTurns.length > 0) {
    const turnEdges = buildTurnBasedTalksToEdges(conversationTurns, clusters, {
      firstSpokeOffsets,
      requireNonLowTurnConfidence: true,
    });
    for (const edge of turnEdges) {
      upsertTalksTo(
        edge.sourceCharacterId,
        edge.targetCharacterId,
        'turn',
        edge.count,
        edge.evidenceOffset,
      );
    }
  }

  // 1b. Existing vocative, addressee, and scene dialogue pairs (`talks-to`, second source)
  const pairTotalCounts = new Map<string, number>();
  const pairLexicalAddrCounts = new Map<string, number>();
  for (const pair of dialoguePairs) {
    const speakerCluster = clusters[pair.speakerClusterIndex];
    const addresseeCluster = clusters[pair.addresseeClusterIndex];
    let effectiveOffset = pair.evidenceOffset;
    const loCluster = Math.min(pair.speakerClusterIndex, pair.addresseeClusterIndex);
    const hiCluster = Math.max(pair.speakerClusterIndex, pair.addresseeClusterIndex);
    const pairKey = `${loCluster}|${hiCluster}`;
    const totalCount = (pairTotalCounts.get(pairKey) ?? 0) + 1;
    pairTotalCounts.set(pairKey, totalCount);

    let lexicalAddrCount = pairLexicalAddrCounts.get(pairKey) ?? 0;
    const isLexicalAddr = pair.source === 'vocative' || pair.source === 'explicit';
    if (isLexicalAddr) {
      lexicalAddrCount += 1;
      pairLexicalAddrCounts.set(pairKey, lexicalAddrCount);
    }
    if (
      (pair.source === 'vocative' || pair.source === 'speculative') &&
      !pair.speakerVerified &&
      totalCount < 2
    ) {
      // Require corroboration (>= 2 total dialoguePair signals) before emitting a vocative-only
      // or speculative talks-to edge from a non-explicitly-verified speaker so isolated
      // low/medium-confidence exclamations and guesses do not create spurious edges.
      continue;
    }

    if (!pair.isDirectExplicit && firstSpokeOffsets !== undefined) {
      // Relax the high-confidence speaking gate to `fallbackFirstSpokeOffsets` (`firstNonLowSpokeOffsets`)
      // for corroborated lexical-addressee pairs (>= 2 vocative/explicit turns), verified-speaker
      // explicit-addressee turns, or corroborated verified-speaker vocative pairs, while keeping
      // co-speaking (`highCoSpeak`, `sceneCoSpeak`) and uncorroborated turns strictly gated on
      // `firstSpokeOffsets`. Using `fallbackFirstSpokeOffsets` unconditionally when eligible ensures
      // a future high-confidence turn cannot shift an earlier edge's `evidenceOffset` (no-spoiler
      // prefix invariance).
      const allowFallback =
        fallbackFirstSpokeOffsets !== undefined &&
        ((isLexicalAddr && lexicalAddrCount >= 2) ||
          (pair.source === 'explicit' && pair.speakerVerified === true) ||
          (pair.source === 'vocative' && pair.speakerVerified === true && totalCount >= 2));
      if (allowFallback) {
        const speakerNonLow =
          fallbackFirstSpokeOffsets.get(pair.speakerClusterIndex) ??
          firstSpokeOffsets.get(pair.speakerClusterIndex);
        const addresseeNonLow =
          fallbackFirstSpokeOffsets.get(pair.addresseeClusterIndex) ??
          firstSpokeOffsets.get(pair.addresseeClusterIndex);
        if (speakerNonLow === undefined || addresseeNonLow === undefined) {
          continue;
        }
        effectiveOffset = Math.max(effectiveOffset, speakerNonLow, addresseeNonLow);
      } else {
        const speakerFirstSpoke = firstSpokeOffsets.get(pair.speakerClusterIndex);
        const addresseeFirstSpoke = firstSpokeOffsets.get(pair.addresseeClusterIndex);
        if (speakerFirstSpoke === undefined || addresseeFirstSpoke === undefined) {
          continue;
        }
        effectiveOffset = Math.max(effectiveOffset, speakerFirstSpoke, addresseeFirstSpoke);
      }
    }
    if (
      !speakerCluster?.id ||
      !addresseeCluster?.id ||
      speakerCluster.promotedAtOffset > effectiveOffset ||
      addresseeCluster.promotedAtOffset > effectiveOffset
    ) {
      continue;
    }
    if (speakerCluster.id === addresseeCluster.id) {
      continue;
    }
    if (
      isNonDialogicClusterAtOffset(clusters, pair.speakerClusterIndex, effectiveOffset) ||
      isNonDialogicClusterAtOffset(clusters, pair.addresseeClusterIndex, effectiveOffset)
    ) {
      continue;
    }
    upsertTalksTo(speakerCluster.id, addresseeCluster.id, 'addr', 1, effectiveOffset);
  }

  // Emit merged symmetric `talks-to` relations with monotonic weight = max(turnCount, addrCount)
  for (const entry of mergedTalksTo.values()) {
    const mergedCount = Math.max(1, entry.turnCount, entry.addrCount);
    const fwdKey = `${entry.sourceCharacterId}|${entry.targetCharacterId}|talks-to|talks with`;
    const revKey = `${entry.targetCharacterId}|${entry.sourceCharacterId}|talks-to|talks with`;
    accumulators.set(fwdKey, {
      sourceCharacterId: entry.sourceCharacterId,
      targetCharacterId: entry.targetCharacterId,
      kind: 'talks-to',
      label: 'talks with',
      count: mergedCount,
      evidenceOffset: entry.evidenceOffset,
    });
    accumulators.set(revKey, {
      sourceCharacterId: entry.targetCharacterId,
      targetCharacterId: entry.sourceCharacterId,
      kind: 'talks-to',
      label: 'talks with',
      count: mergedCount,
      evidenceOffset: entry.evidenceOffset,
    });
  }

  // 2. Group mentions by paragraph for co-mentions (`appears-with`) and explicit patterns
  const paragraphStarts = buildLineParagraphStarts(text);
  const mentionsByParagraph = new Map<number, CharacterMentionRecord[]>();

  for (const mention of mentions) {
    const cluster = clusters[mention.clusterIndex];
    if (!cluster || cluster.id === null || cluster.promotedAtOffset > mention.end) {
      continue;
    }
    const paraIdx = getParagraphIndex(paragraphStarts, mention.start);
    let list = mentionsByParagraph.get(paraIdx);
    if (!list) {
      list = [];
      mentionsByParagraph.set(paraIdx, list);
    }
    list.push(mention);
  }

  for (const [paraIdx, paraMentions] of mentionsByParagraph) {
    const paraStart = paragraphStarts[paraIdx] ?? 0;
    const paraEnd =
      paraIdx + 1 < paragraphStarts.length ? paragraphStarts[paraIdx + 1]! : text.length;

    // 2a. Paragraph co-mentions (`appears-with`)
    const firstOffsetByChar = new Map<string, { readonly offset: number; readonly promotedAt: number }>();
    for (const mention of paraMentions) {
      const cluster = clusters[mention.clusterIndex];
      const charId = cluster?.id;
      if (!cluster || !charId) continue;
      if (!firstOffsetByChar.has(charId)) {
        firstOffsetByChar.set(charId, {
          offset: mention.start,
          promotedAt: cluster.promotedAtOffset,
        });
      }
    }

    if (firstOffsetByChar.size >= 2) {
      const present = Array.from(firstOffsetByChar.entries());
      for (let i = 0; i < present.length; i += 1) {
        const [charA, infoA] = present[i]!;
        for (let j = i + 1; j < present.length; j += 1) {
          const [charB, infoB] = present[j]!;
          const evidenceOffset = Math.max(
            infoA.offset,
            infoB.offset,
            infoA.promotedAt,
            infoB.promotedAt,
          );
          recordRelation(accumulators, charA, charB, 'appears-with', 'appears with', evidenceOffset);
          recordRelation(accumulators, charB, charA, 'appears-with', 'appears with', evidenceOffset);
        }
      }
    }

    // 2b. Explicit kinship and role words within the same sentence
    extractExplicitRelationsInParagraph(
      text,
      paraStart,
      paraEnd,
      paraMentions,
      clusters,
      accumulators,
    );
  }

  const results: CharacterRelation[] = Array.from(accumulators.values()).map((entry) => ({
    sourceCharacterId: entry.sourceCharacterId,
    targetCharacterId: entry.targetCharacterId,
    kind: entry.kind,
    label: entry.label,
    count: entry.count,
    evidenceOffset: entry.evidenceOffset,
  }));

  results.sort((a, b) => {
    if (a.sourceCharacterId !== b.sourceCharacterId) {
      return a.sourceCharacterId.localeCompare(b.sourceCharacterId);
    }
    if (a.kind !== b.kind) {
      return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
    }
    if (a.count !== b.count) {
      return b.count - a.count;
    }
    if (a.evidenceOffset !== b.evidenceOffset) {
      return a.evidenceOffset - b.evidenceOffset;
    }
    if (a.targetCharacterId !== b.targetCharacterId) {
      return a.targetCharacterId.localeCompare(b.targetCharacterId);
    }
    return a.label.localeCompare(b.label);
  });

  return results;
}
