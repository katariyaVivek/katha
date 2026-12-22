export interface SampleEntry {
  id: string;
  gutenbergId: number;
  title: string;
  author: string;
  filename: string;
  url: string;
}

export interface ValidateSamplesManifestOptions {
  source?: string;
}

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  url?: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type SampleFetchFn = (
  url: string,
  init?: RequestInit,
) => Promise<FetchResponseLike>;

export interface FetchSampleOptions {
  samplesDir?: string;
  force?: boolean;
  fetchFn?: SampleFetchFn;
  logger?: (message: string) => void;
}

export interface FetchSamplesOptions extends FetchSampleOptions {
  manifestPath?: string;
}

export type SampleFetchStatus = 'fetched' | 'skipped';

export interface SampleFetchResult {
  id: string;
  filename: string;
  path: string;
  bytes: number;
  sha256: string;
  status: SampleFetchStatus;
}

export interface ParsedCliArgs {
  force: boolean;
}

export declare const DEFAULT_SAMPLES_DIR: string;
export declare const EPUB_ZIP_MAGIC: readonly [number, number, number, number];

export declare function isValidEpubMagic(bytes: unknown): boolean;
export declare function sha256Hex(bytes: Uint8Array): string;
export declare function validateSampleEntry(entry: unknown, source?: string): SampleEntry;
export declare function validateSamplesManifest(
  manifest: unknown,
  options?: ValidateSamplesManifestOptions,
): SampleEntry[];
export declare function fetchSample(
  entry: unknown,
  options?: FetchSampleOptions,
): Promise<SampleFetchResult>;
export declare function fetchSamples(
  options?: FetchSamplesOptions,
): Promise<SampleFetchResult[]>;
export declare function parseCliArgs(argv: readonly string[]): ParsedCliArgs;
