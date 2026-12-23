export declare const ZIP_METHOD_STORE: number;
export declare const ZIP_METHOD_DEFLATE: number;
export declare function computeCrc32(data: Uint8Array): number;
export declare function buildZipBuffer(
  entries: ReadonlyArray<{ name: string; data: Uint8Array | Buffer | string; method?: number }>,
): Buffer;
export declare function packageEpubDirectory(dirPath: string): Buffer;
