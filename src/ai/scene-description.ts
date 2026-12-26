// Pure, erasable TypeScript builder for spoiler-free scene descriptions.
// Builds a short scene description and passage excerpt strictly from the book's
// own words up to the reader's current reading position.

export const DEFAULT_MAX_SCENE_DESCRIPTION_CHARS = 320;
export const DEFAULT_MAX_SCENE_PASSAGE_CHARS = 520;

export interface SceneDescriptionInput {
  /** Book text strictly up to the reader's current position (no-spoiler prefix). */
  readonly prefixText: string;
  /** Optional title of the current chapter/section. */
  readonly chapterTitle?: string;
  /** Maximum length (in UTF-16 code units) for `sceneDescription`. */
  readonly maxDescriptionChars?: number;
  /** Maximum length (in UTF-16 code units) for `passage`. */
  readonly maxPassageChars?: number;
}

export interface SceneDescriptionResult {
  /** Short scene description built from the book's own words up to the position. */
  readonly sceneDescription: string;
  /** The passage excerpt from the book that the description came from. */
  readonly passage: string;
}

function normalizeText(value: string): string {
  return value.replace(/\r\n?/g, '\n').trim();
}

function splitParagraphs(text: string): string[] {
  return normalizeText(text)
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p.length > 0);
}

function splitSentences(text: string): string[] {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length === 0) {
    return [];
  }
  const parts: string[] = [];
  const regex = /[^.!?]+(?:[.!?]+["'”’)\]]*|$)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(collapsed)) !== null) {
    const sentence = match[0].trim();
    if (sentence.length > 0) {
      parts.push(sentence);
    }
  }
  return parts.length > 0 ? parts : [collapsed];
}

function clampFromEndAtWordBoundary(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  if (maxChars <= 1) {
    return trimmed.slice(-Math.max(1, maxChars));
  }
  const slice = trimmed.slice(trimmed.length - maxChars);
  const firstSpace = slice.indexOf(' ');
  const bounded = firstSpace > 0 && firstSpace < slice.length - 1 ? slice.slice(firstSpace + 1).trimStart() : slice.trimStart();
  return bounded.length > 0 ? bounded : slice;
}

function takeTrailingSentences(paragraphs: readonly string[], maxChars: number, maxSentences: number): string {
  if (paragraphs.length === 0 || maxChars <= 0) {
    return '';
  }

  const allSentences: string[] = [];
  for (let i = Math.max(0, paragraphs.length - 3); i < paragraphs.length; i += 1) {
    allSentences.push(...splitSentences(paragraphs[i]!));
  }

  if (allSentences.length === 0) {
    return '';
  }

  const selected: string[] = [];
  let totalLen = 0;

  for (let i = allSentences.length - 1; i >= 0 && selected.length < maxSentences; i -= 1) {
    const sentence = allSentences[i]!;
    const sepLen = selected.length > 0 ? 1 : 0;
    if (totalLen + sepLen + sentence.length <= maxChars) {
      selected.unshift(sentence);
      totalLen += sepLen + sentence.length;
    } else if (selected.length === 0) {
      selected.unshift(clampFromEndAtWordBoundary(sentence, maxChars));
      break;
    } else {
      break;
    }
  }

  return selected.join(' ').trim();
}

/**
 * Builds a spoiler-free scene description and passage excerpt strictly from
 * `input.prefixText` (the book's own words up to the reader's current position).
 *
 * No-spoiler guarantee: this function only reads `input.prefixText` and optional
 * `input.chapterTitle`; text after the reader's position is never accepted or seen.
 */
export function buildSceneDescription(input: SceneDescriptionInput): SceneDescriptionResult {
  const maxDescriptionChars = Math.max(
    40,
    Math.floor(input.maxDescriptionChars ?? DEFAULT_MAX_SCENE_DESCRIPTION_CHARS),
  );
  const maxPassageChars = Math.max(
    40,
    Math.floor(input.maxPassageChars ?? DEFAULT_MAX_SCENE_PASSAGE_CHARS),
  );

  const paragraphs = splitParagraphs(input.prefixText);
  const passage = takeTrailingSentences(paragraphs, maxPassageChars, 4);

  if (passage.length === 0) {
    const cleanChapter = typeof input.chapterTitle === 'string' ? input.chapterTitle.replace(/\s+/g, ' ').trim() : '';
    const fallback =
      cleanChapter.length > 0
        ? `Opening scene from ${cleanChapter}.`
        : 'Current scene in the book.';
    return {
      sceneDescription: fallback.slice(0, maxDescriptionChars),
      passage: cleanChapter,
    };
  }

  const shortExcerpt = takeTrailingSentences(paragraphs, maxDescriptionChars, 2);
  const sceneDescription =
    shortExcerpt.length > 0 ? shortExcerpt : clampFromEndAtWordBoundary(passage, maxDescriptionChars);

  return {
    sceneDescription,
    passage,
  };
}

/**
 * Convenience helper that slices `fullText` strictly up to `offset` before
 * building the scene description.
 */
export function buildSceneDescriptionUpToPosition(
  fullText: string,
  offset: number,
  options?: Omit<SceneDescriptionInput, 'prefixText'>,
): SceneDescriptionResult {
  const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.min(fullText.length, Math.floor(offset))) : 0;
  return buildSceneDescription({
    ...options,
    prefixText: fullText.slice(0, safeOffset),
  });
}
