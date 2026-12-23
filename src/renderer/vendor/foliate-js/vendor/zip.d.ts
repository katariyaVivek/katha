export function configure(options: { useWebWorkers?: boolean }): void;
export class BlobReader {
  constructor(blob: Blob);
}
export class TextWriter {
  constructor();
}
export class BlobWriter {
  constructor(mimeString?: string);
}
export interface ZipJsEntry {
  readonly filename: string;
  readonly uncompressedSize: number;
  getData<T>(writer: TextWriter | BlobWriter): Promise<T>;
}
export class ZipReader {
  constructor(reader: BlobReader);
  getEntries(): Promise<ZipJsEntry[]>;
  close(): Promise<void>;
}
