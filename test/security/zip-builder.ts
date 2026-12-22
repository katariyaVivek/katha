import { deflateRawSync, inflateRawSync } from 'node:zlib';

export const ZIP_METHOD_STORE = 0;
export const ZIP_METHOD_DEFLATE = 8;

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const END_OF_CENTRAL_DIR_SIG = 0x06054b50;

const UTF8_FLAG = 0x0800;

export interface ZipEntryInput {
  /** Entry filename stored verbatim in the ZIP headers (no automatic normalization). */
  name: string;
  /** Uncompressed entry payload. */
  data: Uint8Array | string;
  /** Compression method: STORE (0) or DEFLATE (8). Defaults to DEFLATE unless empty. */
  method?: typeof ZIP_METHOD_STORE | typeof ZIP_METHOD_DEFLATE;
  /**
   * Optional override for the uncompressed size written into ZIP headers.
   * Used only to construct adversarial forged-header fixtures.
   */
  declaredUncompressedSizeOverride?: number;
  /**
   * Optional override for the CRC32 written into both Local and Central Directory headers.
   * Used only to construct adversarial CRC32 mismatch fixtures.
   */
  crc32Override?: number;
  /** Optional Local File Header filename override for header-mismatch fixtures. */
  localNameOverride?: string;
  /** Optional Local File Header compression method override for header-mismatch fixtures. */
  localMethodOverride?: number;
  /** Optional Local File Header CRC32 override for header-mismatch fixtures. */
  localCrc32Override?: number;
  /** Optional Local File Header compressed size override for header-mismatch fixtures. */
  localCompressedSizeOverride?: number;
  /** Optional Local File Header uncompressed size override for header-mismatch fixtures. */
  localUncompressedSizeOverride?: number;
}

export interface ParsedZipEntry {
  name: string;
  method: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  compressedData: Uint8Array;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    const byte = data[i] ?? 0;
    const tableEntry = CRC32_TABLE[(crc ^ byte) & 0xff] ?? 0;
    crc = tableEntry ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Deterministically builds a ZIP archive buffer in memory with fixed DOS timestamps (0).
 * No external dependencies or filesystem access are used.
 */
export function buildZipBuffer(entries: readonly ZipEntryInput[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8');
    const localNameBytes =
      entry.localNameOverride !== undefined ? Buffer.from(entry.localNameOverride, 'utf8') : nameBytes;
    const rawData = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : Buffer.from(entry.data);
    const method = entry.method ?? (rawData.length === 0 ? ZIP_METHOD_STORE : ZIP_METHOD_DEFLATE);
    const localMethod = entry.localMethodOverride ?? method;
    const compressedData = method === ZIP_METHOD_DEFLATE ? deflateRawSync(rawData, { level: 9 }) : rawData;

    const crc = entry.crc32Override ?? computeCrc32(rawData);
    const localCrc = entry.localCrc32Override ?? crc;
    const compressedSize = compressedData.length;
    const localCompressedSize = entry.localCompressedSizeOverride ?? compressedSize;
    const declaredUncompressedSize = entry.declaredUncompressedSizeOverride ?? rawData.length;
    const localUncompressedSize = entry.localUncompressedSizeOverride ?? declaredUncompressedSize;

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(LOCAL_FILE_HEADER_SIG, 0);
    localHeader.writeUInt16LE(20, 4); // version needed to extract (2.0)
    localHeader.writeUInt16LE(UTF8_FLAG, 6);
    localHeader.writeUInt16LE(localMethod, 8);
    localHeader.writeUInt16LE(0, 10); // deterministic DOS mod time
    localHeader.writeUInt16LE(0, 12); // deterministic DOS mod date
    localHeader.writeUInt32LE(localCrc, 14);
    localHeader.writeUInt32LE(localCompressedSize, 18);
    localHeader.writeUInt32LE(localUncompressedSize, 22);
    localHeader.writeUInt16LE(localNameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra field length

    localParts.push(localHeader, localNameBytes, compressedData);

    // Central directory file header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(CENTRAL_DIR_HEADER_SIG, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(UTF8_FLAG, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12); // deterministic DOS mod time
    centralHeader.writeUInt16LE(0, 14); // deterministic DOS mod date
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressedSize, 20);
    centralHeader.writeUInt32LE(declaredUncompressedSize, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBytes);
    offset += localHeader.length + localNameBytes.length + compressedData.length;
  }

  const centralDirOffset = offset;
  let centralDirSize = 0;
  for (const part of centralParts) {
    centralDirSize += part.length;
  }

  // End of central directory record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(END_OF_CENTRAL_DIR_SIG, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // central dir start disk
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirSize, 12);
  eocd.writeUInt32LE(centralDirOffset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

export interface ZipParseResult {
  ok: true;
  entries: ParsedZipEntry[];
}

export interface ZipParseError {
  ok: false;
  reason: string;
}

/**
 * Parses the ZIP Central Directory and validates local header bounds without inflating payloads.
 */
export function parseZipEntries(input: Uint8Array): ZipParseResult | ZipParseError {
  const buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (buf.length < 22) {
    return { ok: false, reason: 'Archive is too small to contain a ZIP End of Central Directory record.' };
  }

  // Locate EOCD by scanning backwards up to max ZIP comment length (65535 bytes)
  const minEocdOffset = Math.max(0, buf.length - 22 - 65535);
  let eocdOffset = -1;
  for (let pos = buf.length - 22; pos >= minEocdOffset; pos--) {
    if (buf.readUInt32LE(pos) === END_OF_CENTRAL_DIR_SIG) {
      const commentLen = buf.readUInt16LE(pos + 20);
      if (pos + 22 + commentLen === buf.length) {
        eocdOffset = pos;
        break;
      }
    }
  }

  if (eocdOffset === -1) {
    return { ok: false, reason: 'Missing ZIP End of Central Directory signature.' };
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const centralDirSize = buf.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buf.readUInt32LE(eocdOffset + 16);

  if (centralDirOffset + centralDirSize > eocdOffset) {
    return { ok: false, reason: 'ZIP Central Directory extends past End of Central Directory record.' };
  }

  const entries: ParsedZipEntry[] = [];
  let cursor = centralDirOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > centralDirOffset + centralDirSize) {
      return { ok: false, reason: `Truncated Central Directory entry at index ${i}.` };
    }
    if (buf.readUInt32LE(cursor) !== CENTRAL_DIR_HEADER_SIG) {
      return { ok: false, reason: `Invalid Central Directory header signature at index ${i}.` };
    }

    const method = buf.readUInt16LE(cursor + 10);
    const crc32 = buf.readUInt32LE(cursor + 16);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > centralDirOffset + centralDirSize) {
      return { ok: false, reason: `Central Directory entry ${i} overflows Central Directory bounds.` };
    }

    const name = buf.subarray(cursor + 46, nameEnd).toString('utf8');

    // Validate local file header and slice compressed data
    if (localHeaderOffset + 30 > centralDirOffset) {
      return { ok: false, reason: `Local file header for "${name}" is out of bounds.` };
    }
    if (buf.readUInt32LE(localHeaderOffset) !== LOCAL_FILE_HEADER_SIG) {
      return { ok: false, reason: `Invalid local file header signature for "${name}".` };
    }
    const localMethod = buf.readUInt16LE(localHeaderOffset + 8);
    const localCrc32 = buf.readUInt32LE(localHeaderOffset + 14);
    const localCompressedSize = buf.readUInt32LE(localHeaderOffset + 18);
    const localUncompressedSize = buf.readUInt32LE(localHeaderOffset + 22);
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const localNameEnd = localHeaderOffset + 30 + localNameLen;
    const dataStart = localNameEnd + localExtraLen;
    const dataEnd = dataStart + compressedSize;

    if (dataStart > centralDirOffset) {
      return { ok: false, reason: `Local file header metadata for "${name}" extends past Central Directory.` };
    }

    const localName = buf.subarray(localHeaderOffset + 30, localNameEnd).toString('utf8');
    if (localName !== name) {
      return {
        ok: false,
        reason: `Local file header filename "${localName}" does not match Central Directory filename "${name}".`,
      };
    }

    if (localMethod !== method) {
      return {
        ok: false,
        reason: `Local file header compression method (${localMethod}) does not match Central Directory method (${method}) for "${name}".`,
      };
    }

    if (localCrc32 !== 0 && localCrc32 !== crc32) {
      return {
        ok: false,
        reason: `Local file header CRC32 (0x${localCrc32.toString(16).padStart(8, '0')}) does not match Central Directory CRC32 (0x${crc32.toString(16).padStart(8, '0')}) for "${name}".`,
      };
    }

    if (localCompressedSize !== 0 && localCompressedSize !== compressedSize) {
      return {
        ok: false,
        reason: `Local file header compressed size (${localCompressedSize}) does not match Central Directory compressed size (${compressedSize}) for "${name}".`,
      };
    }

    if (localUncompressedSize !== 0 && localUncompressedSize !== uncompressedSize) {
      return {
        ok: false,
        reason: `Local file header uncompressed size (${localUncompressedSize}) does not match Central Directory uncompressed size (${uncompressedSize}) for "${name}".`,
      };
    }

    if (dataEnd > centralDirOffset) {
      return { ok: false, reason: `Compressed payload for "${name}" extends past Central Directory.` };
    }

    entries.push({
      name,
      method,
      crc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      compressedData: buf.subarray(dataStart, dataEnd),
    });

    cursor = nameEnd + extraLen + commentLen;
  }

  return { ok: true, entries };
}

export interface InflateResult {
  ok: true;
  data: Buffer;
}

export interface InflateError {
  ok: false;
  code: 'UNSUPPORTED_METHOD' | 'OUTPUT_LIMIT_EXCEEDED' | 'DECOMPRESSION_FAILED';
  reason: string;
}

/**
 * Inflates a single ZIP entry while strictly bounding output memory to `maxOutputBytes`.
 */
export function inflateZipEntryBounded(entry: ParsedZipEntry, maxOutputBytes: number): InflateResult | InflateError {
  if (entry.method === ZIP_METHOD_STORE) {
    if (entry.compressedData.byteLength > maxOutputBytes) {
      return {
        ok: false,
        code: 'OUTPUT_LIMIT_EXCEEDED',
        reason: `Stored entry "${entry.name}" (${entry.compressedData.byteLength} bytes) exceeds limit (${maxOutputBytes} bytes).`,
      };
    }
    return { ok: true, data: Buffer.from(entry.compressedData) };
  }

  if (entry.method !== ZIP_METHOD_DEFLATE) {
    return {
      ok: false,
      code: 'UNSUPPORTED_METHOD',
      reason: `Entry "${entry.name}" uses unsupported compression method ${entry.method}.`,
    };
  }

  try {
    const data = inflateRawSync(entry.compressedData, { maxOutputLength: maxOutputBytes });
    return { ok: true, data };
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ERR_BUFFER_TOO_LARGE') {
      return {
        ok: false,
        code: 'OUTPUT_LIMIT_EXCEEDED',
        reason: `Inflated entry "${entry.name}" exceeded byte limit (${maxOutputBytes} bytes).`,
      };
    }
    return {
      ok: false,
      code: 'DECOMPRESSION_FAILED',
      reason: `Failed to inflate entry "${entry.name}": ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
