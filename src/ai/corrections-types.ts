export interface AiDescriptionCorrection {
  readonly action: 'edit' | 'remove';
  readonly text?: string;
}

export interface AiRelationCorrection {
  readonly action: 'edit' | 'remove';
  readonly label?: string;
}

export interface AiBookCorrections {
  readonly descriptions: Readonly<Record<string, AiDescriptionCorrection>>;
  readonly removedCharacterIds: readonly string[];
  readonly renamedCharacters: Readonly<Record<string, string>>;
  readonly undoneMergeIds: readonly string[];
  readonly relations: Readonly<Record<string, AiRelationCorrection>>;
}

export const EMPTY_AI_BOOK_CORRECTIONS: AiBookCorrections = {
  descriptions: {},
  removedCharacterIds: [],
  renamedCharacters: {},
  undoneMergeIds: [],
  relations: {},
};

export function buildAiRelationCorrectionKey(sourceId: string, targetId: string): string {
  return sourceId <= targetId ? `${sourceId}|${targetId}` : `${targetId}|${sourceId}`;
}
