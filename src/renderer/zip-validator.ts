/**
 * Browser-side ZIP pre-validator enforcing SEC-03 (archive ingestion limits)
 * and SEC-04 (path traversal and entry name validation) before foliate-js's
 * makeZipLoader runs.
 *
 * Uses only Web/ES2023 built-ins (DataView, TextDecoder, DecompressionStream)
 * so it executes identically in browsers and Node 22 tests with zero dependencies.
 */

export interface ZipArchiveLimits {
  readonly maxCompressedBytes: number;
  readonly maxUncompressedBytes: number;
  readonly maxEntryUncompressedBytes: number;
  readonly maxCompressionRatio: number;
  readonly maxEntryCount: number;
  readonly maxControlXmlBytes: number;
  readonly maxRootfiles: number;
  readonly maxManifestItems: number;
  readonly maxSpineItems: number;
}

/** Canonical SEC-03 archive ingestion limits (docs/SECURITY.md). */
export const EPUB_ARCHIVE_LIMITS: ZipArchiveLimits = {
  maxCompressedBytes: 100 * 1024 * 1024, // 100 MiB
  maxUncompressedBytes: 250 * 1024 * 1024, // 250 MiB
  maxEntryUncompressedBytes: 50 * 1024 * 1024, // 50 MiB
  maxCompressionRatio: 100, // 100:1
  maxEntryCount: 5_000,
  maxControlXmlBytes: 2 * 1024 * 1024, // 2 MiB
  maxRootfiles: 16,
  maxManifestItems: 5_000,
  maxSpineItems: 5_000,
};

export type ZipViolationCode =
  | 'MALFORMED_ARCHIVE'
  | 'MAX_COMPRESSED_BYTES_EXCEEDED'
  | 'MAX_ENTRY_COUNT_EXCEEDED'
  | 'PATH_TRAVERSAL'
  | 'ABSOLUTE_PATH'
  | 'INVALID_ENTRY_NAME'
  | 'DUPLICATE_ENTRY'
  | 'MAX_ENTRY_UNCOMPRESSED_BYTES_EXCEEDED'
  | 'MAX_UNCOMPRESSED_BYTES_EXCEEDED'
  | 'MAX_COMPRESSION_RATIO_EXCEEDED'
  | 'FORGED_UNCOMPRESSED_SIZE'
  | 'CRC32_MISMATCH'
  | 'UNSUPPORTED_COMPRESSION_METHOD'
  | 'MAX_CONTROL_XML_BYTES_EXCEEDED'
  | 'MAX_ROOTFILES_EXCEEDED'
  | 'MAX_MANIFEST_ITEMS_EXCEEDED'
  | 'MAX_SPINE_ITEMS_EXCEEDED';

export interface ZipViolation {
  readonly code: ZipViolationCode;
  readonly entry?: string;
  readonly message: string;
}

export type ZipValidationResult =
  | {
      readonly ok: true;
      readonly violations: readonly ZipViolation[];
      readonly summary: {
        readonly compressedBytes: number;
        readonly uncompressedBytes: number;
        readonly entryCount: number;
      };
      readonly entries: ReadonlyMap<string, Uint8Array>;
    }
  | {
      readonly ok: false;
      readonly violations: readonly ZipViolation[];
      readonly summary: {
        readonly compressedBytes: number;
        readonly uncompressedBytes: number;
        readonly entryCount: number;
      };
      readonly entries?: undefined;
    };

export class UnsafeEpubArchiveError extends Error {
  readonly violations: readonly ZipViolation[];

  constructor(violations: readonly ZipViolation[]) {
    const primary = violations[0]?.message ?? 'EPUB archive failed security validation.';
    super(`Unsafe EPUB archive rejected: ${primary}`);
    this.name = 'UnsafeEpubArchiveError';
    this.violations = violations;
  }
}

const ZIP_METHOD_STORE = 0;
const ZIP_METHOD_DEFLATE = 8;

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const END_OF_CENTRAL_DIR_SIG = 0x06054b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_EOCD_LOCATOR_SIG = 0x07064b50;

const ZIP_FLAG_ENCRYPTED = 0x0001;
const ZIP_FLAG_STRONG_ENCRYPTED = 0x0040;
const ZIP_EXTRA_UNICODE_PATH_ID = 0x7075;

const UINT16_MAX = 0xffff;
const UINT32_MAX = 0xffffffff;

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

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

interface ParsedEntry {
  readonly name: string;
  readonly method: number;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly compressedData: Uint8Array;
}

type ParseResult = { readonly ok: true; readonly entries: ParsedEntry[] } | { readonly ok: false; readonly reason: string };

function hasUnicodePathExtraField(view: DataView, offset: number, length: number): boolean {
  const end = offset + length;
  let pos = offset;
  while (pos + 4 <= end) {
    const headerId = view.getUint16(pos, true);
    const dataSize = view.getUint16(pos + 2, true);
    if (headerId === ZIP_EXTRA_UNICODE_PATH_ID) {
      return true;
    }
    if (pos + 4 + dataSize > end) {
      break;
    }
    pos += 4 + dataSize;
  }
  return false;
}

function parseZipEntriesBrowser(bytes: Uint8Array): ParseResult {
  if (bytes.byteLength < 22) {
    return { ok: false, reason: 'Archive is too small to contain a ZIP End of Central Directory record.' };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory record scanning backwards up to max comment length (65535)
  const minEocdOffset = Math.max(0, bytes.byteLength - 22 - 65535);
  const validEocdOffsets: number[] = [];
  let sawTrailingBytesEocd = false;

  for (let pos = bytes.byteLength - 22; pos >= minEocdOffset; pos--) {
    if (view.getUint32(pos, true) === END_OF_CENTRAL_DIR_SIG) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === bytes.byteLength) {
        validEocdOffsets.push(pos);
      } else if (pos + 22 + commentLen < bytes.byteLength) {
        sawTrailingBytesEocd = true;
      }
    }
  }

  if (validEocdOffsets.length === 0) {
    return {
      ok: false,
      reason: sawTrailingBytesEocd
        ? 'Trailing bytes found after ZIP End of Central Directory comment.'
        : 'Missing ZIP End of Central Directory signature.',
    };
  }

  if (validEocdOffsets.length > 1) {
    return { ok: false, reason: 'Multiple ZIP End of Central Directory signatures detected.' };
  }

  const eocdOffset = validEocdOffsets[0]!;

  // Reject ZIP64 End of Central Directory locator immediately preceding EOCD
  if (eocdOffset >= 20 && view.getUint32(eocdOffset - 20, true) === ZIP64_EOCD_LOCATOR_SIG) {
    return { ok: false, reason: 'ZIP64 archives are not supported.' };
  }

  const diskNumber = view.getUint16(eocdOffset + 4, true);
  const centralDirStartDisk = view.getUint16(eocdOffset + 6, true);
  const diskEntries = view.getUint16(eocdOffset + 8, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const centralDirSize = view.getUint32(eocdOffset + 12, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);

  if (
    diskNumber === UINT16_MAX ||
    centralDirStartDisk === UINT16_MAX ||
    diskEntries === UINT16_MAX ||
    totalEntries === UINT16_MAX ||
    centralDirSize === UINT32_MAX ||
    centralDirOffset === UINT32_MAX
  ) {
    return { ok: false, reason: 'ZIP64 sentinel values in End of Central Directory are not supported.' };
  }

  if (diskNumber !== 0 || centralDirStartDisk !== 0) {
    return { ok: false, reason: 'Multi-disk ZIP archives are not supported.' };
  }

  if (diskEntries !== totalEntries) {
    return {
      ok: false,
      reason: `ZIP End of Central Directory entry count mismatch (diskEntries=${diskEntries}, totalEntries=${totalEntries}).`,
    };
  }

  const centralDirEnd = centralDirOffset + centralDirSize;
  if (centralDirEnd > eocdOffset) {
    return { ok: false, reason: 'ZIP Central Directory extends past End of Central Directory record.' };
  }

  // Reject any ZIP64 locator/EOCD record or extra EOCD signature between Central Directory end and EOF
  for (let pos = centralDirEnd; pos + 4 <= bytes.byteLength; pos++) {
    const sig = view.getUint32(pos, true);
    if (sig === ZIP64_EOCD_LOCATOR_SIG || sig === ZIP64_EOCD_SIG) {
      return { ok: false, reason: 'ZIP64 End of Central Directory records are not supported.' };
    }
    if (sig === END_OF_CENTRAL_DIR_SIG && pos !== eocdOffset) {
      return { ok: false, reason: 'Multiple ZIP End of Central Directory signatures detected.' };
    }
  }

  const entries: ParsedEntry[] = [];
  const byteRanges: Array<{ start: number; end: number; name: string }> = [];
  let cursor = centralDirOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > centralDirEnd) {
      return { ok: false, reason: `Truncated Central Directory entry at index ${i}.` };
    }
    if (view.getUint32(cursor, true) !== CENTRAL_DIR_HEADER_SIG) {
      return { ok: false, reason: `Invalid Central Directory header signature at index ${i}.` };
    }

    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const crc32 = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const entryDiskStart = view.getUint16(cursor + 34, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > centralDirEnd) {
      return { ok: false, reason: `Central Directory entry ${i} overflows Central Directory bounds.` };
    }

    const name = utf8Decoder.decode(bytes.subarray(cursor + 46, nameEnd));

    if (
      compressedSize === UINT32_MAX ||
      uncompressedSize === UINT32_MAX ||
      localHeaderOffset === UINT32_MAX ||
      entryDiskStart === UINT16_MAX
    ) {
      return { ok: false, reason: `ZIP64 sentinel values in entry "${name}" are not supported.` };
    }

    if (entryDiskStart !== 0) {
      return { ok: false, reason: `Multi-disk ZIP entry "${name}" is not supported.` };
    }

    if ((flags & (ZIP_FLAG_ENCRYPTED | ZIP_FLAG_STRONG_ENCRYPTED)) !== 0) {
      return { ok: false, reason: `Encrypted ZIP entry "${name}" is not supported.` };
    }

    if (extraLen > 0 && hasUnicodePathExtraField(view, nameEnd, extraLen)) {
      return { ok: false, reason: `ZIP entry "${name}" contains unsupported 0x7075 Unicode Path extra field.` };
    }

    if (localHeaderOffset + 30 > centralDirOffset) {
      return { ok: false, reason: `Local file header for "${name}" is out of bounds.` };
    }
    if (view.getUint32(localHeaderOffset, true) !== LOCAL_FILE_HEADER_SIG) {
      return { ok: false, reason: `Invalid local file header signature for "${name}".` };
    }

    const localFlags = view.getUint16(localHeaderOffset + 6, true);
    const localMethod = view.getUint16(localHeaderOffset + 8, true);
    const localCrc32 = view.getUint32(localHeaderOffset + 14, true);
    const localCompressedSize = view.getUint32(localHeaderOffset + 18, true);
    const localUncompressedSize = view.getUint32(localHeaderOffset + 22, true);
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const localNameEnd = localHeaderOffset + 30 + localNameLen;
    const dataStart = localNameEnd + localExtraLen;
    const dataEnd = dataStart + compressedSize;

    if (dataStart > centralDirOffset) {
      return { ok: false, reason: `Local file header metadata for "${name}" extends past Central Directory.` };
    }

    if (localCompressedSize === UINT32_MAX || localUncompressedSize === UINT32_MAX) {
      return { ok: false, reason: `ZIP64 sentinel values in local header for "${name}" are not supported.` };
    }

    if ((localFlags & (ZIP_FLAG_ENCRYPTED | ZIP_FLAG_STRONG_ENCRYPTED)) !== 0) {
      return { ok: false, reason: `Encrypted local ZIP entry "${name}" is not supported.` };
    }

    if (localExtraLen > 0 && hasUnicodePathExtraField(view, localNameEnd, localExtraLen)) {
      return {
        ok: false,
        reason: `Local file header for "${name}" contains unsupported 0x7075 Unicode Path extra field.`,
      };
    }

    const localName = utf8Decoder.decode(bytes.subarray(localHeaderOffset + 30, localNameEnd));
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
        reason: `Local file header CRC32 does not match Central Directory CRC32 for "${name}".`,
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

    byteRanges.push({ start: localHeaderOffset, end: dataEnd, name });

    entries.push({
      name,
      method,
      crc32,
      compressedSize,
      uncompressedSize,
      compressedData: bytes.subarray(dataStart, dataEnd),
    });

    cursor = nameEnd + extraLen + commentLen;
  }

  if (cursor !== centralDirEnd) {
    return { ok: false, reason: 'ZIP Central Directory contains unparsed trailing bytes.' };
  }

  // Reject overlapping local header or payload byte ranges
  byteRanges.sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < byteRanges.length; i++) {
    const prev = byteRanges[i - 1]!;
    const curr = byteRanges[i]!;
    if (curr.start < prev.end) {
      return {
        ok: false,
        reason: `Overlapping ZIP entry byte ranges between "${prev.name}" and "${curr.name}".`,
      };
    }
  }

  return { ok: true, entries };
}

type InflateResult =
  | { readonly ok: true; readonly data: Uint8Array }
  | {
      readonly ok: false;
      readonly code: 'UNSUPPORTED_METHOD' | 'OUTPUT_LIMIT_EXCEEDED' | 'DECOMPRESSION_FAILED';
      readonly reason: string;
    };

async function inflateEntryBoundedBrowser(entry: ParsedEntry, maxOutputBytes: number): Promise<InflateResult> {
  if (entry.method === ZIP_METHOD_STORE) {
    if (entry.compressedData.byteLength > maxOutputBytes) {
      return {
        ok: false,
        code: 'OUTPUT_LIMIT_EXCEEDED',
        reason: `Stored entry "${entry.name}" (${entry.compressedData.byteLength} bytes) exceeds limit (${maxOutputBytes} bytes).`,
      };
    }
    const copy = new Uint8Array(entry.compressedData.byteLength);
    copy.set(entry.compressedData);
    return { ok: true, data: copy };
  }

  if (entry.method !== ZIP_METHOD_DEFLATE) {
    return {
      ok: false,
      code: 'UNSUPPORTED_METHOD',
      reason: `Entry "${entry.name}" uses unsupported compression method ${entry.method}.`,
    };
  }

  try {
    const stream = new DecompressionStream('deflate-raw');
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();

    const copy = new Uint8Array(entry.compressedData.byteLength);
    copy.set(entry.compressedData);

    const writePromise = writer
      .write(copy)
      .then(() => writer.close())
      .catch(() => {
        // Ignored when reader aborts early due to output limit or corrupt stream.
      });

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxOutputBytes) {
          await reader.cancel().catch(() => {});
          await writePromise;
          return {
            ok: false,
            code: 'OUTPUT_LIMIT_EXCEEDED',
            reason: `Inflated entry "${entry.name}" exceeded byte limit (${maxOutputBytes} bytes).`,
          };
        }
        chunks.push(value);
      }
    }

    await writePromise;

    const output = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.byteLength;
    }

    return { ok: true, data: output };
  } catch (err: unknown) {
    return {
      ok: false,
      code: 'DECOMPRESSION_FAILED',
      reason: `Failed to inflate entry "${entry.name}": ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function validateEntryName(name: string): { normalized: string | null; violations: ZipViolation[] } {
  const violations: ZipViolation[] = [];

  if (name.length === 0) {
    violations.push({
      code: 'INVALID_ENTRY_NAME',
      entry: name,
      message: 'ZIP entry name must not be empty.',
    });
    return { normalized: null, violations };
  }

  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      violations.push({
        code: 'INVALID_ENTRY_NAME',
        entry: name,
        message: `ZIP entry "${name}" contains control character 0x${code.toString(16).padStart(2, '0')}.`,
      });
      break;
    }
  }

  if (name.includes('\\')) {
    violations.push({
      code: name.includes('..') ? 'PATH_TRAVERSAL' : 'INVALID_ENTRY_NAME',
      entry: name,
      message: `ZIP entry "${name}" contains a backslash separator.`,
    });
  }

  if (name.startsWith('/') || name.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(name)) {
    violations.push({
      code: 'ABSOLUTE_PATH',
      entry: name,
      message: `ZIP entry "${name}" uses an absolute path.`,
    });
  }

  const segments = name.split(/[\\/]/);
  if (segments.some((segment) => segment === '..')) {
    violations.push({
      code: 'PATH_TRAVERSAL',
      entry: name,
      message: `ZIP entry "${name}" contains a parent-directory ("..") traversal segment.`,
    });
  }

  if (violations.length > 0) {
    return { normalized: null, violations };
  }

  const normalizedSegments = segments.filter((segment) => segment !== '' && segment !== '.');
  if (normalizedSegments.length === 0) {
    violations.push({
      code: 'INVALID_ENTRY_NAME',
      entry: name,
      message: `ZIP entry "${name}" normalizes to an empty path.`,
    });
    return { normalized: null, violations };
  }

  return { normalized: normalizedSegments.join('/'), violations };
}

function decodeUriOnce(rawPath: string): string {
  try {
    return decodeURI(rawPath);
  } catch {
    return rawPath;
  }
}

function decodePercentEncodedPath(rawPath: string): string {
  let current = rawPath;
  for (let pass = 0; pass < 3; pass++) {
    let next: string;
    try {
      next = decodeURIComponent(current);
    } catch {
      next = current.replace(/%([0-9a-fA-F]{2})/g, (_match, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      );
    }
    if (next === current) break;
    current = next;
  }
  return current;
}

const URI_SCHEME_REGEX = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const PERCENT_ENCODED_DOT_OR_SLASH_REGEX = /%(?:25)*(?:2e|2f|5c)/i;

interface XmlReferencePathOptions {
  readonly allowContainerRootClamp?: boolean;
  readonly validatedEntries?: ReadonlyMap<string, Uint8Array>;
}

function resolveRelativeSegments(
  path: string,
  baseDirSegments: readonly string[],
): { resolved: string | null; escapedRoot: boolean } {
  const stack = [...baseDirSegments];
  const segments = path.split(/[\\/]/);
  let escapedRoot = false;
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (stack.length === 0) {
        escapedRoot = true;
      } else {
        stack.pop();
      }
    } else {
      stack.push(segment);
    }
  }
  return { resolved: stack.length > 0 ? stack.join('/') : null, escapedRoot };
}

function validateXmlReferencePath(
  rawRef: string,
  baseDirSegments: readonly string[],
  sourceEntry: string,
  attributeLabel: string,
  options?: XmlReferencePathOptions,
): {
  resolved: string | null;
  singleDecodedResolved: string | null;
  rawResolved: string | null;
  violations: ZipViolation[];
} {
  const violations: ZipViolation[] = [];
  const allowClamp = options?.allowContainerRootClamp === true && options.validatedEntries !== undefined;
  const validatedEntries = options?.validatedEntries;

  if (rawRef.length === 0) {
    violations.push({
      code: 'INVALID_ENTRY_NAME',
      entry: sourceEntry,
      message: `${sourceEntry} ${attributeLabel} reference must not be empty.`,
    });
    return { resolved: null, singleDecodedResolved: null, rawResolved: null, violations };
  }

  const hashIndex = rawRef.indexOf('#');
  const rawWithoutFragment = hashIndex === -1 ? rawRef : rawRef.slice(0, hashIndex);
  const queryIndex = rawWithoutFragment.indexOf('?');
  const rawWithoutQueryOrFragment = queryIndex === -1 ? rawWithoutFragment : rawWithoutFragment.slice(0, queryIndex);
  const decoded = decodePercentEncodedPath(rawWithoutQueryOrFragment);

  for (const candidate of [rawRef, decoded]) {
    let hasControl = false;
    for (let i = 0; i < candidate.length; i++) {
      const code = candidate.charCodeAt(i);
      if (code <= 0x1f || code === 0x7f) {
        violations.push({
          code: 'INVALID_ENTRY_NAME',
          entry: sourceEntry,
          message: `${sourceEntry} ${attributeLabel} "${rawRef}" contains control character 0x${code.toString(16).padStart(2, '0')}.`,
        });
        hasControl = true;
        break;
      }
    }
    if (hasControl) break;
  }

  const rawTrimmed = rawWithoutQueryOrFragment.trim();
  const singleDecodedTrimmed = decodeUriOnce(rawTrimmed).trim();
  const decodedTrimmed = decoded.trim();

  if (rawTrimmed.length === 0 || decodedTrimmed.length === 0) {
    if (violations.length === 0) {
      violations.push({
        code: 'INVALID_ENTRY_NAME',
        entry: sourceEntry,
        message: `${sourceEntry} ${attributeLabel} reference must not be empty.`,
      });
    }
    return { resolved: null, singleDecodedResolved: null, rawResolved: null, violations };
  }

  if (rawTrimmed.includes('\\') || decodedTrimmed.includes('\\')) {
    violations.push({
      code: decodedTrimmed.includes('..') || rawTrimmed.includes('..') ? 'PATH_TRAVERSAL' : 'INVALID_ENTRY_NAME',
      entry: sourceEntry,
      message: `${sourceEntry} ${attributeLabel} "${rawRef}" contains a backslash separator.`,
    });
  }

  const hasPercentEncodedDotOrSlash = PERCENT_ENCODED_DOT_OR_SLASH_REGEX.test(rawTrimmed);
  const isProtocolRelativeOrDriveOrBackslash =
    decodedTrimmed.startsWith('\\') ||
    decodedTrimmed.startsWith('//') ||
    /^[A-Za-z]:[\\/]/.test(decodedTrimmed) ||
    rawTrimmed.startsWith('\\') ||
    rawTrimmed.startsWith('//') ||
    /^[A-Za-z]:[\\/]/.test(rawTrimmed);
  const hasLeadingSlash = decodedTrimmed.startsWith('/') || rawTrimmed.startsWith('/');
  const isClampableLeadingSlash =
    allowClamp &&
    !hasPercentEncodedDotOrSlash &&
    !isProtocolRelativeOrDriveOrBackslash &&
    rawTrimmed.startsWith('/') &&
    decodedTrimmed.startsWith('/');

  if (isProtocolRelativeOrDriveOrBackslash || (hasLeadingSlash && !isClampableLeadingSlash)) {
    violations.push({
      code: 'ABSOLUTE_PATH',
      entry: sourceEntry,
      message: `${sourceEntry} ${attributeLabel} "${rawRef}" uses an absolute or protocol-relative path.`,
    });
  } else if (URI_SCHEME_REGEX.test(rawTrimmed) || URI_SCHEME_REGEX.test(decodedTrimmed)) {
    violations.push({
      code: 'INVALID_ENTRY_NAME',
      entry: sourceEntry,
      message: `${sourceEntry} ${attributeLabel} "${rawRef}" uses a disallowed external URI scheme.`,
    });
  }

  const effectiveBaseDir = isClampableLeadingSlash ? [] : baseDirSegments;
  const decodedResolution = resolveRelativeSegments(decodedTrimmed, effectiveBaseDir);
  const singleDecodedResolution = resolveRelativeSegments(singleDecodedTrimmed, effectiveBaseDir);
  const rawResolution = resolveRelativeSegments(rawTrimmed, effectiveBaseDir);
  const escapedRoot =
    decodedResolution.escapedRoot || singleDecodedResolution.escapedRoot || rawResolution.escapedRoot;

  if (allowClamp && hasPercentEncodedDotOrSlash && violations.length === 0) {
    violations.push({
      code: escapedRoot || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(decodedTrimmed) ? 'PATH_TRAVERSAL' : 'INVALID_ENTRY_NAME',
      entry: sourceEntry,
      message: `${sourceEntry} ${attributeLabel} "${rawRef}" contains percent-encoded path separators or dot segments.`,
    });
  }

  const clampTargetExists =
    allowClamp &&
    validatedEntries !== undefined &&
    !hasPercentEncodedDotOrSlash &&
    !(decodedResolution.escapedRoot && !rawResolution.escapedRoot) &&
    violations.length === 0 &&
    ((decodedResolution.resolved !== null && validatedEntries.has(decodedResolution.resolved)) ||
      (singleDecodedResolution.resolved !== null && validatedEntries.has(singleDecodedResolution.resolved)) ||
      (rawResolution.resolved !== null && validatedEntries.has(rawResolution.resolved)));

  if (isClampableLeadingSlash && !clampTargetExists) {
    violations.push({
      code: 'ABSOLUTE_PATH',
      entry: sourceEntry,
      message: `${sourceEntry} ${attributeLabel} "${rawRef}" uses an absolute path that does not resolve to an archive entry.`,
    });
  } else if (escapedRoot && !clampTargetExists) {
    violations.push({
      code: 'PATH_TRAVERSAL',
      entry: sourceEntry,
      message: `${sourceEntry} ${attributeLabel} "${rawRef}" escapes the archive root.`,
    });
  }

  if (violations.length > 0) {
    return { resolved: null, singleDecodedResolved: null, rawResolved: null, violations };
  }

  if (decodedResolution.resolved === null || rawResolution.resolved === null) {
    violations.push({
      code: 'INVALID_ENTRY_NAME',
      entry: sourceEntry,
      message: `${sourceEntry} ${attributeLabel} "${rawRef}" resolves to an empty path.`,
    });
    return { resolved: null, singleDecodedResolved: null, rawResolved: null, violations };
  }

  return {
    resolved: decodedResolution.resolved,
    singleDecodedResolved: singleDecodedResolution.resolved,
    rawResolved: rawResolution.resolved,
    violations,
  };
}

function decodeXmlEntities(raw: string): string {
  return raw.replace(
    /&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g,
    (match, dec: string | undefined, hex: string | undefined, named: string | undefined) => {
      if (dec !== undefined) {
        const cp = Number.parseInt(dec, 10);
        if (cp >= 0 && cp <= 0x10ffff) {
          return String.fromCodePoint(cp);
        }
        return match;
      }
      if (hex !== undefined) {
        const cp = Number.parseInt(hex, 16);
        if (cp >= 0 && cp <= 0x10ffff) {
          return String.fromCodePoint(cp);
        }
        return match;
      }
      switch (named) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        default:
          return match;
      }
    },
  );
}

interface ParsedXmlTag {
  readonly kind: 'start' | 'end' | 'self-closing';
  readonly localName: string;
  readonly attributes: ReadonlyMap<string, string>;
}

type XmlScanResult =
  | { readonly ok: true; readonly tags: ParsedXmlTag[] }
  | { readonly ok: false; readonly reason: string };

function isXmlWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function isXmlNameChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) || // a-z
    (code >= 0x30 && code <= 0x39) || // 0-9
    ch === '_' ||
    ch === '-' ||
    ch === '.' ||
    ch === ':' ||
    code >= 0x80
  );
}

function getLocalName(qualifiedName: string): string {
  const colon = qualifiedName.lastIndexOf(':');
  return (colon === -1 ? qualifiedName : qualifiedName.slice(colon + 1)).toLowerCase();
}

/**
 * Strict, quote-aware XML tag scanner used as a zero-dependency Node 22 fallback when
 * `DOMParser` is unavailable. Handles comments, CDATA, PIs, DOCTYPE, quoted `>` inside
 * attribute values, and single-pass named/numeric XML entity decoding.
 */
function scanXmlTagsFallback(xml: string): XmlScanResult {
  const tags: ParsedXmlTag[] = [];
  const len = xml.length;
  let pos = 0;

  while (pos < len) {
    const lt = xml.indexOf('<', pos);
    if (lt === -1) break;
    pos = lt;

    if (xml.startsWith('<!--', pos)) {
      const end = xml.indexOf('-->', pos + 4);
      if (end === -1) return { ok: false, reason: 'Unterminated XML comment.' };
      pos = end + 3;
      continue;
    }

    if (xml.startsWith('<![CDATA[', pos)) {
      const end = xml.indexOf(']]>', pos + 9);
      if (end === -1) return { ok: false, reason: 'Unterminated XML CDATA section.' };
      pos = end + 3;
      continue;
    }

    if (xml.startsWith('<?', pos)) {
      const end = xml.indexOf('?>', pos + 2);
      if (end === -1) return { ok: false, reason: 'Unterminated XML processing instruction.' };
      pos = end + 2;
      continue;
    }

    if (xml.startsWith('<!', pos)) {
      // Skip DOCTYPE or other declaration (respecting quotes and optional [...] internal subset)
      pos += 2;
      let bracketDepth = 0;
      let quote: string | null = null;
      while (pos < len) {
        const ch = xml[pos]!;
        if (quote !== null) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '[') {
          bracketDepth += 1;
        } else if (ch === ']') {
          bracketDepth = Math.max(0, bracketDepth - 1);
        } else if (ch === '>' && bracketDepth === 0) {
          pos += 1;
          break;
        }
        pos += 1;
      }
      if (quote !== null || bracketDepth !== 0) {
        return { ok: false, reason: 'Unterminated XML declaration.' };
      }
      continue;
    }

    // End tag: </name>
    if (xml.startsWith('</', pos)) {
      pos += 2;
      while (pos < len && isXmlWhitespace(xml[pos]!)) pos += 1;
      const nameStart = pos;
      while (pos < len && isXmlNameChar(xml[pos]!)) pos += 1;
      if (pos === nameStart) return { ok: false, reason: 'Malformed XML end tag.' };
      const rawName = xml.slice(nameStart, pos);
      while (pos < len && isXmlWhitespace(xml[pos]!)) pos += 1;
      if (pos >= len || xml[pos] !== '>') return { ok: false, reason: 'Unterminated XML end tag.' };
      pos += 1;
      tags.push({ kind: 'end', localName: getLocalName(rawName), attributes: new Map() });
      continue;
    }

    // Start or self-closing tag: <name attr="val" ... /?>
    pos += 1;
    const nameStart = pos;
    while (pos < len && isXmlNameChar(xml[pos]!)) pos += 1;
    if (pos === nameStart) return { ok: false, reason: 'Malformed XML start tag.' };
    const rawTagName = xml.slice(nameStart, pos);
    const attributes = new Map<string, string>();
    let selfClosing = false;
    let closedTag = false;

    while (pos < len) {
      while (pos < len && isXmlWhitespace(xml[pos]!)) pos += 1;
      if (pos >= len) break;

      const ch = xml[pos]!;
      if (ch === '>') {
        pos += 1;
        closedTag = true;
        break;
      }
      if (ch === '/' && xml[pos + 1] === '>') {
        pos += 2;
        selfClosing = true;
        closedTag = true;
        break;
      }

      const attrNameStart = pos;
      while (pos < len && isXmlNameChar(xml[pos]!)) pos += 1;
      if (pos === attrNameStart) {
        return { ok: false, reason: `Malformed attribute in <${rawTagName}>.` };
      }
      const rawAttrName = xml.slice(attrNameStart, pos);
      while (pos < len && isXmlWhitespace(xml[pos]!)) pos += 1;
      if (pos >= len || xml[pos] !== '=') {
        return { ok: false, reason: `Missing "=" after attribute "${rawAttrName}" in <${rawTagName}>.` };
      }
      pos += 1; // skip '='
      while (pos < len && isXmlWhitespace(xml[pos]!)) pos += 1;
      if (pos >= len || (xml[pos] !== '"' && xml[pos] !== "'")) {
        return { ok: false, reason: `Unquoted attribute value for "${rawAttrName}" in <${rawTagName}>.` };
      }
      const quote = xml[pos]!;
      pos += 1;
      const valStart = pos;
      const valEnd = xml.indexOf(quote, pos);
      if (valEnd === -1) {
        return { ok: false, reason: `Unterminated attribute value for "${rawAttrName}" in <${rawTagName}>.` };
      }
      const decodedVal = decodeXmlEntities(xml.slice(valStart, valEnd));
      attributes.set(getLocalName(rawAttrName), decodedVal);
      pos = valEnd + 1;
    }

    if (!closedTag) {
      return { ok: false, reason: `Unterminated XML tag <${rawTagName}>.` };
    }

    tags.push({
      kind: selfClosing ? 'self-closing' : 'start',
      localName: getLocalName(rawTagName),
      attributes,
    });
  }

  return { ok: true, tags };
}

type ContainerRootfilesResult =
  | { readonly ok: true; readonly values: string[]; readonly rootfileCount: number }
  | { readonly ok: false; readonly reason: string };

interface OpfManifestItem {
  readonly id: string | null;
  readonly href: string | null;
  readonly mediaType: string | null;
  readonly properties: readonly string[];
  readonly mediaOverlay: string | null;
}

type OpfStructureResult =
  | {
      readonly ok: true;
      readonly manifestItems: OpfManifestItem[];
      readonly manifestItemCount: number;
      readonly spineItemCount: number;
      readonly spineTocIds: ReadonlySet<string>;
      readonly mediaOverlayIds: ReadonlySet<string>;
    }
  | { readonly ok: false; readonly reason: string };

function recordIdRef(idRefs: Set<string>, rawIdRef: string | null | undefined): void {
  if (rawIdRef === null || rawIdRef === undefined) return;
  if (rawIdRef.length > 0) {
    idRefs.add(rawIdRef);
  }
  const trimmed = rawIdRef.trim();
  if (trimmed.length > 0) {
    idRefs.add(trimmed);
  }
}

function splitXmlTokens(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

function extractContainerRootfilePaths(xml: string): ContainerRootfilesResult {
  if (typeof DOMParser === 'function') {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) {
      return { ok: false, reason: 'META-INF/container.xml is not well-formed XML.' };
    }
    const values: string[] = [];
    let rootfileCount = 0;
    for (const el of Array.from(doc.getElementsByTagName('*'))) {
      if (el.localName.toLowerCase() !== 'rootfile') continue;
      rootfileCount += 1;
      const fullPath = el.getAttribute('full-path');
      if (fullPath !== null) {
        values.push(fullPath);
      }
    }
    return { ok: true, values, rootfileCount };
  }

  const scanned = scanXmlTagsFallback(xml);
  if (!scanned.ok) {
    return { ok: false, reason: `META-INF/container.xml is not well-formed XML: ${scanned.reason}` };
  }
  const values: string[] = [];
  let rootfileCount = 0;
  for (const tag of scanned.tags) {
    if (tag.kind === 'end' || tag.localName !== 'rootfile') continue;
    rootfileCount += 1;
    const fullPath = tag.attributes.get('full-path');
    if (fullPath !== undefined) {
      values.push(fullPath);
    }
  }
  return { ok: true, values, rootfileCount };
}

function extractOpfStructure(
  xml: string,
  opfPath: string,
  limits: Pick<ZipArchiveLimits, 'maxManifestItems' | 'maxSpineItems'>,
): OpfStructureResult {
  if (typeof DOMParser === 'function') {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) {
      return { ok: false, reason: `OPF package document "${opfPath}" is not well-formed XML.` };
    }
    const manifestItems: OpfManifestItem[] = [];
    let spineItemCount = 0;
    const spineTocIds = new Set<string>();
    const mediaOverlayIds = new Set<string>();

    const root = doc.documentElement;
    if (root !== null && root !== undefined) {
      const stack: Array<{ el: Element; inManifest: boolean; inSpine: boolean }> = [
        { el: root, inManifest: false, inSpine: false },
      ];
      while (stack.length > 0) {
        const { el, inManifest, inSpine } = stack.pop()!;
        const localName = el.localName.toLowerCase();
        let childInManifest = inManifest;
        let childInSpine = inSpine;

        if (localName === 'manifest') {
          childInManifest = true;
        } else if (localName === 'spine') {
          childInSpine = true;
          recordIdRef(spineTocIds, el.getAttribute('toc'));
        } else if (inManifest && localName === 'item') {
          const mediaOverlay = el.getAttribute('media-overlay');
          recordIdRef(mediaOverlayIds, mediaOverlay);
          manifestItems.push({
            id: el.getAttribute('id'),
            href: el.getAttribute('href'),
            mediaType: el.getAttribute('media-type'),
            properties: splitXmlTokens(el.getAttribute('properties')),
            mediaOverlay,
          });
          if (manifestItems.length > limits.maxManifestItems) {
            break;
          }
        } else if (inSpine && localName === 'itemref') {
          spineItemCount += 1;
          if (spineItemCount > limits.maxSpineItems) {
            break;
          }
        }

        const children = el.children;
        for (let i = children.length - 1; i >= 0; i -= 1) {
          const child = children[i];
          if (child !== undefined) {
            stack.push({
              el: child,
              inManifest: childInManifest,
              inSpine: childInSpine,
            });
          }
        }
      }
    }

    return {
      ok: true,
      manifestItems,
      manifestItemCount: manifestItems.length,
      spineItemCount,
      spineTocIds,
      mediaOverlayIds,
    };
  }

  const scanned = scanXmlTagsFallback(xml);
  if (!scanned.ok) {
    return { ok: false, reason: `OPF package document "${opfPath}" is not well-formed XML: ${scanned.reason}` };
  }
  const manifestItems: OpfManifestItem[] = [];
  let manifestDepth = 0;
  let spineDepth = 0;
  let spineItemCount = 0;
  const spineTocIds = new Set<string>();
  const mediaOverlayIds = new Set<string>();

  for (const tag of scanned.tags) {
    if (tag.localName === 'manifest') {
      if (tag.kind === 'start') {
        manifestDepth += 1;
      } else if (tag.kind === 'end') {
        manifestDepth = Math.max(0, manifestDepth - 1);
      }
      continue;
    }
    if (tag.localName === 'spine') {
      if (tag.kind === 'start') {
        spineDepth += 1;
      } else if (tag.kind === 'end') {
        spineDepth = Math.max(0, spineDepth - 1);
      }
      if (tag.kind !== 'end') {
        recordIdRef(spineTocIds, tag.attributes.get('toc'));
      }
      continue;
    }
    if (manifestDepth > 0 && tag.kind !== 'end' && tag.localName === 'item') {
      const mediaOverlay = tag.attributes.get('media-overlay') ?? null;
      recordIdRef(mediaOverlayIds, mediaOverlay);
      manifestItems.push({
        id: tag.attributes.get('id') ?? null,
        href: tag.attributes.get('href') ?? null,
        mediaType: tag.attributes.get('media-type') ?? null,
        properties: splitXmlTokens(tag.attributes.get('properties')),
        mediaOverlay,
      });
      if (manifestItems.length > limits.maxManifestItems) {
        break;
      }
    } else if (spineDepth > 0 && tag.kind !== 'end' && tag.localName === 'itemref') {
      spineItemCount += 1;
      if (spineItemCount > limits.maxSpineItems) {
        break;
      }
    }
  }
  return {
    ok: true,
    manifestItems,
    manifestItemCount: manifestItems.length,
    spineItemCount,
    spineTocIds,
    mediaOverlayIds,
  };
}

function isMetaInfControlXml(entryPath: string): boolean {
  const lower = entryPath.toLowerCase();
  return lower.startsWith('meta-inf/') && lower.endsWith('.xml');
}

function isControlXmlManifestItem(
  item: OpfManifestItem,
  spineTocIds: ReadonlySet<string>,
  mediaOverlayIds: ReadonlySet<string>,
): boolean {
  if (item.properties.some((prop) => prop.toLowerCase() === 'nav')) {
    return true;
  }
  const normalizedMediaType = item.mediaType?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (
    normalizedMediaType === 'application/x-dtbncx+xml' ||
    normalizedMediaType === 'application/smil+xml'
  ) {
    return true;
  }
  if (item.id !== null) {
    if (spineTocIds.has(item.id) || mediaOverlayIds.has(item.id)) {
      return true;
    }
    const trimmedId = item.id.trim();
    if (trimmedId.length > 0 && (spineTocIds.has(trimmedId) || mediaOverlayIds.has(trimmedId))) {
      return true;
    }
  }
  return false;
}

export function validateEpubXmlReferences(
  entries: ReadonlyMap<string, Uint8Array>,
  overrides?: Partial<ZipArchiveLimits>,
): ZipViolation[] {
  const limits: ZipArchiveLimits = { ...EPUB_ARCHIVE_LIMITS, ...overrides };
  const violations: ZipViolation[] = [];
  const checkedControlXmlPaths = new Set<string>();

  const checkControlXmlSize = (entryPath: string, bytes: Uint8Array): boolean => {
    if (checkedControlXmlPaths.has(entryPath)) {
      return bytes.byteLength <= limits.maxControlXmlBytes;
    }
    checkedControlXmlPaths.add(entryPath);
    if (bytes.byteLength > limits.maxControlXmlBytes) {
      violations.push({
        code: 'MAX_CONTROL_XML_BYTES_EXCEEDED',
        entry: entryPath,
        message: `Control XML entry "${entryPath}" (${bytes.byteLength} bytes) exceeds limit (${limits.maxControlXmlBytes} bytes).`,
      });
      return false;
    }
    return true;
  };

  for (const [entryPath, entryBytes] of entries.entries()) {
    if (isMetaInfControlXml(entryPath)) {
      checkControlXmlSize(entryPath, entryBytes);
    }
  }

  const containerBytes = entries.get('META-INF/container.xml');
  if (containerBytes === undefined) {
    return violations;
  }

  if (!checkControlXmlSize('META-INF/container.xml', containerBytes)) {
    return violations;
  }

  const containerXml = utf8Decoder.decode(containerBytes);
  const rootfiles = extractContainerRootfilePaths(containerXml);
  if (!rootfiles.ok) {
    violations.push({
      code: 'MALFORMED_ARCHIVE',
      entry: 'META-INF/container.xml',
      message: rootfiles.reason,
    });
    return violations;
  }

  if (rootfiles.rootfileCount > limits.maxRootfiles) {
    violations.push({
      code: 'MAX_ROOTFILES_EXCEEDED',
      entry: 'META-INF/container.xml',
      message: `META-INF/container.xml declares ${rootfiles.rootfileCount} rootfiles, exceeding limit (${limits.maxRootfiles}).`,
    });
    return violations;
  }

  const inspectedOpfPaths = new Set<string>();
  for (const rawFullPath of rootfiles.values) {
    const check = validateXmlReferencePath(rawFullPath, [], 'META-INF/container.xml', 'full-path');
    violations.push(...check.violations);
    if (check.violations.length > 0) {
      continue;
    }

    const candidateKeys = new Set<string>();
    if (check.rawResolved !== null) candidateKeys.add(check.rawResolved);
    if (check.singleDecodedResolved !== null) candidateKeys.add(check.singleDecodedResolved);
    if (check.resolved !== null) candidateKeys.add(check.resolved);
    const rawNameCheck = validateEntryName(rawFullPath);
    if (rawNameCheck.normalized !== null) candidateKeys.add(rawNameCheck.normalized);

    const matchedKeys: string[] = [];
    for (const candidateKey of candidateKeys) {
      if (entries.has(candidateKey)) {
        matchedKeys.push(candidateKey);
      }
    }

    if (matchedKeys.length === 0) {
      violations.push({
        code: 'MALFORMED_ARCHIVE',
        entry: 'META-INF/container.xml',
        message: `META-INF/container.xml rootfile full-path "${rawFullPath}" does not match any entry in the archive.`,
      });
      continue;
    }

    for (const opfPath of matchedKeys) {
      if (inspectedOpfPaths.has(opfPath)) continue;
      inspectedOpfPaths.add(opfPath);

      const opfBytes = entries.get(opfPath);
      if (opfBytes === undefined) continue;

      if (!checkControlXmlSize(opfPath, opfBytes)) {
        continue;
      }

      const opfSegments = opfPath.split('/');
      const opfBaseDir = opfSegments.slice(0, -1);
      const opfXml = utf8Decoder.decode(opfBytes);
      const opfStructure = extractOpfStructure(opfXml, opfPath, limits);
      if (!opfStructure.ok) {
        violations.push({
          code: 'MALFORMED_ARCHIVE',
          entry: opfPath,
          message: opfStructure.reason,
        });
        continue;
      }

      let exceededCardinality = false;
      if (opfStructure.manifestItemCount > limits.maxManifestItems) {
        violations.push({
          code: 'MAX_MANIFEST_ITEMS_EXCEEDED',
          entry: opfPath,
          message: `OPF package document "${opfPath}" declares ${opfStructure.manifestItemCount} manifest items, exceeding limit (${limits.maxManifestItems}).`,
        });
        exceededCardinality = true;
      }
      if (opfStructure.spineItemCount > limits.maxSpineItems) {
        violations.push({
          code: 'MAX_SPINE_ITEMS_EXCEEDED',
          entry: opfPath,
          message: `OPF package document "${opfPath}" declares ${opfStructure.spineItemCount} spine items, exceeding limit (${limits.maxSpineItems}).`,
        });
        exceededCardinality = true;
      }
      if (exceededCardinality) {
        continue;
      }

      for (const item of opfStructure.manifestItems) {
        if (item.href === null) continue;
        const hrefCheck = validateXmlReferencePath(item.href, opfBaseDir, opfPath, 'manifest href', {
          allowContainerRootClamp: true,
          validatedEntries: entries,
        });
        violations.push(...hrefCheck.violations);

        if (
          hrefCheck.violations.length === 0 &&
          isControlXmlManifestItem(item, opfStructure.spineTocIds, opfStructure.mediaOverlayIds)
        ) {
          const controlCandidates = new Set<string>();
          if (hrefCheck.rawResolved !== null) controlCandidates.add(hrefCheck.rawResolved);
          if (hrefCheck.singleDecodedResolved !== null) controlCandidates.add(hrefCheck.singleDecodedResolved);
          if (hrefCheck.resolved !== null) controlCandidates.add(hrefCheck.resolved);
          for (const controlPath of controlCandidates) {
            const controlBytes = entries.get(controlPath);
            if (controlBytes !== undefined) {
              checkControlXmlSize(controlPath, controlBytes);
            }
          }
        }
      }
    }
  }

  return violations;
}

/**
 * Validates raw EPUB/ZIP bytes in the browser and returns a canonical in-memory map of
 * inflated entries keyed by normalized path when the archive passes all SEC-03/SEC-04 checks.
 */
export async function validateEpubArchive(
  bytes: Uint8Array,
  overrides?: Partial<ZipArchiveLimits>,
): Promise<ZipValidationResult> {
  const limits: ZipArchiveLimits = { ...EPUB_ARCHIVE_LIMITS, ...overrides };
  const violations: ZipViolation[] = [];
  const compressedBytes = bytes.byteLength;
  const YIELD_SLICE_MS = 8;
  let lastYieldAt =
    typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : 0;
  const maybeYield = async (): Promise<void> => {
    if (
      typeof setTimeout === 'function' &&
      typeof performance !== 'undefined' &&
      typeof performance.now === 'function' &&
      performance.now() - lastYieldAt >= YIELD_SLICE_MS
    ) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      lastYieldAt = performance.now();
    }
  };

  if (compressedBytes > limits.maxCompressedBytes) {
    violations.push({
      code: 'MAX_COMPRESSED_BYTES_EXCEEDED',
      message: `Archive compressed size (${compressedBytes} bytes) exceeds limit (${limits.maxCompressedBytes} bytes).`,
    });
    return {
      ok: false,
      violations,
      summary: { compressedBytes, uncompressedBytes: 0, entryCount: 0 },
    };
  }

  const parsed = parseZipEntriesBrowser(bytes);
  if (!parsed.ok) {
    violations.push({
      code: 'MALFORMED_ARCHIVE',
      message: parsed.reason,
    });
    return {
      ok: false,
      violations,
      summary: { compressedBytes, uncompressedBytes: 0, entryCount: 0 },
    };
  }

  const { entries } = parsed;
  if (entries.length > limits.maxEntryCount) {
    violations.push({
      code: 'MAX_ENTRY_COUNT_EXCEEDED',
      message: `Archive entry count (${entries.length}) exceeds limit (${limits.maxEntryCount}).`,
    });
    return {
      ok: false,
      violations,
      summary: { compressedBytes, uncompressedBytes: 0, entryCount: entries.length },
    };
  }

  const seenPaths = new Set<string>();
  const validatedEntries = new Map<string, Uint8Array>();
  let totalUncompressedBytes = 0;
  let abortedEarly = false;

  interface InflateCandidate {
    readonly entry: ParsedEntry;
    readonly normalized: string | null;
    readonly isDuplicate: boolean;
    readonly maxByRatio: number;
  }

  const inflateCandidates: InflateCandidate[] = [];
  let declaredTotalUncompressedBytes = 0;

  for (const entry of entries) {
    const nameCheck = validateEntryName(entry.name);
    violations.push(...nameCheck.violations);
    let isDuplicate = false;
    if (nameCheck.normalized !== null) {
      if (seenPaths.has(nameCheck.normalized)) {
        isDuplicate = true;
        violations.push({
          code: 'DUPLICATE_ENTRY',
          entry: entry.name,
          message: `Duplicate normalized ZIP entry "${nameCheck.normalized}".`,
        });
      } else {
        seenPaths.add(nameCheck.normalized);
      }
    }

    if (entry.uncompressedSize > limits.maxEntryUncompressedBytes) {
      violations.push({
        code: 'MAX_ENTRY_UNCOMPRESSED_BYTES_EXCEEDED',
        entry: entry.name,
        message: `Entry "${entry.name}" declared uncompressed size (${entry.uncompressedSize} bytes) exceeds per-entry limit (${limits.maxEntryUncompressedBytes} bytes).`,
      });
      continue;
    }

    if (entry.compressedSize === 0 && entry.uncompressedSize > 0) {
      violations.push({
        code: 'MAX_COMPRESSION_RATIO_EXCEEDED',
        entry: entry.name,
        message: `Entry "${entry.name}" has 0 compressed bytes but declares ${entry.uncompressedSize} uncompressed bytes.`,
      });
      continue;
    }

    if (entry.compressedSize > 0 && entry.uncompressedSize / entry.compressedSize > limits.maxCompressionRatio) {
      violations.push({
        code: 'MAX_COMPRESSION_RATIO_EXCEEDED',
        entry: entry.name,
        message: `Entry "${entry.name}" declared compression ratio (${(entry.uncompressedSize / entry.compressedSize).toFixed(1)}:1) exceeds limit (${limits.maxCompressionRatio}:1).`,
      });
      continue;
    }

    declaredTotalUncompressedBytes += entry.uncompressedSize;
    if (declaredTotalUncompressedBytes > limits.maxUncompressedBytes) {
      violations.push({
        code: 'MAX_UNCOMPRESSED_BYTES_EXCEEDED',
        entry: entry.name,
        message: `Archive declared total uncompressed size (${declaredTotalUncompressedBytes} bytes) exceeds limit (${limits.maxUncompressedBytes} bytes).`,
      });
      break;
    }

    const maxByRatio = entry.compressedSize > 0 ? Math.floor(entry.compressedSize * limits.maxCompressionRatio) : 0;
    inflateCandidates.push({
      entry,
      normalized: nameCheck.normalized,
      isDuplicate,
      maxByRatio,
    });
  }

  if (violations.length > 0) {
    return {
      ok: false,
      violations,
      summary: {
        compressedBytes,
        uncompressedBytes: 0,
        entryCount: entries.length,
      },
    };
  }

  // Inflate entries in small concurrent batches whose combined worst-case output
  // stays within the remaining archive uncompressed budget.
  const INFLATE_BATCH_SIZE = 4;
  let candidateIdx = 0;
  await maybeYield();

  while (candidateIdx < inflateCandidates.length && !abortedEarly) {
    const batchBudgetStart = Math.max(0, limits.maxUncompressedBytes - totalUncompressedBytes);
    let batchReserved = 0;
    const batch: Array<{
      readonly candidate: InflateCandidate;
      readonly remainingTotalBudget: number;
      readonly maxAllowedForEntry: number;
    }> = [];

    while (candidateIdx < inflateCandidates.length && batch.length < INFLATE_BATCH_SIZE) {
      const candidate = inflateCandidates[candidateIdx]!;
      const remainingTotalBudget = Math.max(0, batchBudgetStart - batchReserved);
      const maxAllowedForEntry = Math.min(
        limits.maxEntryUncompressedBytes,
        remainingTotalBudget,
        candidate.entry.uncompressedSize,
        candidate.maxByRatio,
      );
      if (batch.length > 0 && batchReserved + maxAllowedForEntry > batchBudgetStart) {
        break;
      }
      batch.push({ candidate, remainingTotalBudget, maxAllowedForEntry });
      batchReserved += maxAllowedForEntry;
      candidateIdx += 1;
      if (maxAllowedForEntry === remainingTotalBudget) {
        break;
      }
    }

    const batchResults = await Promise.all(
      batch.map((item) => inflateEntryBoundedBrowser(item.candidate.entry, item.maxAllowedForEntry)),
    );

    for (let i = 0; i < batch.length; i++) {
      const { candidate, remainingTotalBudget, maxAllowedForEntry } = batch[i]!;
      const { entry, normalized, isDuplicate, maxByRatio } = candidate;
      const inflated = batchResults[i]!;

      if (!inflated.ok) {
        if (inflated.code === 'UNSUPPORTED_METHOD') {
          violations.push({
            code: 'UNSUPPORTED_COMPRESSION_METHOD',
            entry: entry.name,
            message: inflated.reason,
          });
        } else if (inflated.code === 'OUTPUT_LIMIT_EXCEEDED') {
          let code: ZipViolationCode;
          if (remainingTotalBudget === maxAllowedForEntry) {
            code = 'MAX_UNCOMPRESSED_BYTES_EXCEEDED';
          } else if (entry.uncompressedSize === maxAllowedForEntry) {
            code = 'FORGED_UNCOMPRESSED_SIZE';
          } else if (maxByRatio === maxAllowedForEntry) {
            code = 'MAX_COMPRESSION_RATIO_EXCEEDED';
          } else {
            code = 'MAX_ENTRY_UNCOMPRESSED_BYTES_EXCEEDED';
          }
          violations.push({
            code,
            entry: entry.name,
            message: inflated.reason,
          });
        } else {
          violations.push({
            code: 'MALFORMED_ARCHIVE',
            entry: entry.name,
            message: inflated.reason,
          });
        }
        abortedEarly = true;
        validatedEntries.clear();
        break;
      }

      const actualSize = inflated.data.byteLength;
      let fatalEntryViolation = false;
      if (actualSize !== entry.uncompressedSize) {
        violations.push({
          code: 'FORGED_UNCOMPRESSED_SIZE',
          entry: entry.name,
          message: `Entry "${entry.name}" actual inflated size (${actualSize} bytes) does not match declared header size (${entry.uncompressedSize} bytes).`,
        });
        fatalEntryViolation = true;
      }

      const actualCrc32 = computeCrc32(inflated.data);
      if (actualCrc32 !== entry.crc32) {
        violations.push({
          code: 'CRC32_MISMATCH',
          entry: entry.name,
          message: `Entry "${entry.name}" inflated CRC32 does not match header CRC32.`,
        });
        fatalEntryViolation = true;
      }

      if (entry.compressedSize > 0 && actualSize / entry.compressedSize > limits.maxCompressionRatio) {
        violations.push({
          code: 'MAX_COMPRESSION_RATIO_EXCEEDED',
          entry: entry.name,
          message: `Entry "${entry.name}" actual compression ratio (${(actualSize / entry.compressedSize).toFixed(1)}:1) exceeds limit (${limits.maxCompressionRatio}:1).`,
        });
        fatalEntryViolation = true;
      }

      totalUncompressedBytes += actualSize;
      if (totalUncompressedBytes > limits.maxUncompressedBytes) {
        violations.push({
          code: 'MAX_UNCOMPRESSED_BYTES_EXCEEDED',
          entry: entry.name,
          message: `Archive total uncompressed size (${totalUncompressedBytes} bytes) exceeds limit (${limits.maxUncompressedBytes} bytes).`,
        });
        fatalEntryViolation = true;
      }

      if (fatalEntryViolation) {
        abortedEarly = true;
        validatedEntries.clear();
        break;
      }

      if (violations.length === 0 && normalized !== null && !isDuplicate) {
        validatedEntries.set(normalized, inflated.data);
      }
    }

    // Time-slice yield between batches so throttled devices or large archives do not block >50ms
    if (!abortedEarly && candidateIdx < inflateCandidates.length) {
      await maybeYield();
    }
  }

  if (!abortedEarly) {
    await maybeYield();
    violations.push(...validateEpubXmlReferences(validatedEntries, limits));
  }

  const summary = {
    compressedBytes,
    uncompressedBytes: totalUncompressedBytes,
    entryCount: entries.length,
  };

  if (violations.length > 0) {
    return {
      ok: false,
      violations,
      summary,
    };
  }

  return {
    ok: true,
    violations,
    summary,
    entries: validatedEntries,
  };
}
