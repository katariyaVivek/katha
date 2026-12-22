export interface SuiteEntry {
  repo: string;
  commit: string;
}

export type SuitesManifest = Record<string, SuiteEntry>;

export interface ValidateSuitesManifestOptions {
  source?: string;
  allowLocalRepos?: boolean;
}

export interface FetchSuiteOptions {
  suitesDir?: string;
  logger?: (message: string) => void;
  allowLocalRepos?: boolean;
}

export interface FetchSuitesOptions extends FetchSuiteOptions {
  manifestPath?: string;
}

export type SuiteFetchStatus = 'fetched' | 'skipped';

export interface SuiteFetchResult {
  name: string;
  dir: string;
  commit: string;
  status: SuiteFetchStatus;
}

export declare function validateSuitesManifest(
  manifest: unknown,
  options?: ValidateSuitesManifestOptions,
): SuitesManifest;

export declare function fetchSuite(
  name: string,
  entry: unknown,
  options?: FetchSuiteOptions,
): SuiteFetchResult;

export declare function fetchSuites(options?: FetchSuitesOptions): SuiteFetchResult[];
