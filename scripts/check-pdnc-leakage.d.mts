export type PdncLeakageRuleKind =
  | 'held-out-slug'
  | 'held-out-title'
  | 'pdnc-path'
  | 'pdnc-novel-slug'
  | 'pdnc-novel-title'
  | 'pdnc-character-name'
  | 'pdnc-character-alias';

export interface PdncLeakageRule {
  rule: PdncLeakageRuleKind;
  identifier: string;
  patternSource: string;
  flags: string;
  regex: RegExp;
  novel?: string;
}

export interface PdncLeakageViolation {
  file: string;
  line: number;
  rule: PdncLeakageRuleKind;
  identifier: string;
  match: string;
  novel?: string;
}

export interface PdncLeakageOptions {
  rootDir?: string;
  scanDirs?: readonly string[];
  excludedPaths?: readonly string[];
  corpusDir?: string;
  requireCorpus?: boolean;
  requireHeldOutNovels?: boolean;
}

export interface PdncLeakageResult {
  filesScanned: number;
  novelsLoaded: number;
  corpusScanned: boolean;
  rulesApplied: number;
  violations: PdncLeakageViolation[];
}

export interface DynamicCorpusLoadOptions {
  requireHeldOutNovels?: boolean;
}

export interface DynamicCorpusLoadResult {
  novelsLoaded: number;
  rules: PdncLeakageRule[];
}

export declare const HELD_OUT_NOVEL_SLUGS: readonly string[];
export declare const DEFAULT_SCAN_DIRS: readonly string[];
export declare const DEFAULT_EXCLUDED_PATHS: readonly string[];
export declare const DEFAULT_CORPUS_DIR: string;

export declare function slugToTitle(slug: string): string;
export declare function parseCsv(content: string): string[][];
export declare function parseAliasesField(raw: unknown): string[];
export declare function isDistinctiveMultiWordName(rawName: string): boolean;
export declare function isDistinctiveSingleWordAlias(rawName: string): boolean;
export declare function buildOfflineRules(): PdncLeakageRule[];
export declare function loadDynamicCorpusRules(
  corpusDataDir: string,
  options?: DynamicCorpusLoadOptions,
): DynamicCorpusLoadResult;
export declare function checkPdncLeakage(options?: PdncLeakageOptions): PdncLeakageResult;
export declare function formatViolation(violation: PdncLeakageViolation): string;
