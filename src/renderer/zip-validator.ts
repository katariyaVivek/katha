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
}

/** Canonical SEC-03 archive ingestion limits (docs/SECURITY.md). */
export const EPUB_ARCHIVE_LIMITS: ZipArchiveLimits = {
  maxCompressedBytes: 100 * 1024 * 1024, // 100 MiB
  maxUncompressedBytes: 250 * 1024 * 1024, // 250 MiB
  maxEntryUncompressedBytes: 50 * 1024 * 1024, // 50 MiB
  maxCompressionRatio: 100, // 100:1
  maxEntryCount: 5_000,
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
  | 'UNSUPPORTED_COMPRESSION_METHOD';

export interface ZipViolation {
  readonly code: ZipViolationCode;
  readonly entry?: string;
  readonly message: string;
}

export interface ZipValidationResult {
  readonly ok: boolean;
  readonly violations: readonly ZipViolation[];
  readonly summary: {
    readonly compressedBytes: number;
    readonly uncompressedBytes: number;
    readonly entryCount: number;
  };
}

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

function parseZipEntriesBrowser(bytes: Uint8Array): ParseResult {
  if (bytes.byteLength < 22) {
    return { ok: false, reason: 'Archive is too small to contain a ZIP End of Central Directory record.' };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory record scanning backwards up to max comment length (65535)
  const minEocdOffset = Math.max(0, bytes.byteLength - 22 - 65535);
  let eocdOffset = -1;
  for (let pos = bytes.byteLength - 22; pos >= minEocdOffset; pos--) {
    if (view.getUint32(pos, true) === END_OF_CENTRAL_DIR_SIG) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === bytes.byteLength) {
        eocdOffset = pos;
        break;
      }
    }
  }

  if (eocdOffset === -1) {
    return { ok: false, reason: 'Missing ZIP End of Central Directory signature.' };
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const centralDirSize = view.getUint32(eocdOffset + 12, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);

  if (centralDirOffset + centralDirSize > eocdOffset) {
    return { ok: false, reason: 'ZIP Central Directory extends past End of Central Directory record.' };
  }

  const entries: ParsedEntry[] = [];
  let cursor = centralDirOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > centralDirOffset + centralDirSize) {
      return { ok: false, reason: `Truncated Central Directory entry at index ${i}.` };
    }
    if (view.getUint32(cursor, true) !== CENTRAL_DIR_HEADER_SIG) {
      return { ok: false, reason: `Invalid Central Directory header signature at index ${i}.` };
    }

    const method = view.getUint16(cursor + 10, true);
    const crc32 = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > centralDirOffset + centralDirSize) {
      return { ok: false, reason: `Central Directory entry ${i} overflows Central Directory bounds.` };
    }

    const name = utf8Decoder.decode(bytes.subarray(cursor + 46, nameEnd));

    if (localHeaderOffset + 30 > centralDirOffset) {
      return { ok: false, reason: `Local file header for "${name}" is out of bounds.` };
    }
    if (view.getUint32(localHeaderOffset, true) !== LOCAL_FILE_HEADER_SIG) {
      return { ok: false, reason: `Invalid local file header signature for "${name}".` };
    }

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
    return { ok: true, data: entry.compressedData };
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

function validateXmlReferencePath(
  rawRef: string,
  baseDirSegments: readonly string[],
  sourceEntry: string,
  attributeLabel: string,
): { resolved: string | null; violations: ZipViolation[] } {
  const violations: ZipViolation[] = [];

  if (rawRef.length === 0) {
    violations.push({
      code: 'INVALID_ENTRY_NAME',
      entry: sourceEntry,
      message: `${sourceEntry} ${attributeLabel} reference must not be empty.`,
    });
    return { resolved: null, violations };
  }

  const hashIndex = rawRef.indexOf('#');
  const rawWithoutFragment = hashIndex === -1 ? rawRef : rawRef.slice(0, hashIndex);
  const decoded = decodePercentEncodedPath(rawWithoutFragment);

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

  if (rawWithoutFragment.includes('\\') || decoded.includes('\\')) {
    violations.push({
      code: decoded.includes('..') || rawWithoutFragment.includes('..') ? 'PATH_TRAVERSAL' : 'INVALID_ENTRY_NAME',
      entry: sourceEntry,
      message: `${sourceEntry} ${attributeLabel} "${rawRef}" contains a backslash separator.`,
    });
  }

  if (
    decoded.startsWith('/') ||
    decoded.startsWith('\\') ||
    /^[A-Za-z]:[\\/]/.test(decoded) ||
    rawWithoutFragment.startsWith('/') ||
    rawWithoutFragment.startsWith('\\') ||
    /^[A-Za-z]:[\\/]/.test(rawWithoutFragment)
  ) {
    violations.push({
      code: 'ABSOLUTE_PATH',
      entry: sourceEntry,
      message: `${sourceEntry} ${attributeLabel} "${rawRef}" uses an absolute path.`,
    });
  }

  const stack = [...baseDirSegments];
  const segments = decoded.split(/[\\/]/);
  let escapedRoot = false;
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (stack.length === 0) {
        escapedRoot = true;
        break;
      }
      stack.pop();
    } else {
      stack.push(segment);
    }
  }

  if (escapedRoot) {
    violations.push({
      code: 'PATH_TRAVERSAL',
      entry: sourceEntry,
      message: `${sourceEntry} ${attributeLabel} "${rawRef}" escapes the archive root.`,
    });
  }

  if (violations.length > 0) {
    return { resolved: null, violations };
  }

  if (stack.length === 0) {
    violations.push({
      code: 'INVALID_ENTRY_NAME',
      entry: sourceEntry,
      message: `${sourceEntry} ${attributeLabel} "${rawRef}" resolves to an empty path.`,
    });
    return { resolved: null, violations };
  }

  return { resolved: stack.join('/'), violations };
}

function stripXmlComments(xml: string): string {
  return xml.replace(/<!--[\s\S]*?-->/g, '');
}

function validateEpubXmlReferences(xmlEntries: ReadonlyMap<string, string>): ZipViolation[] {
  const containerXml = xmlEntries.get('META-INF/container.xml');
  if (containerXml === undefined) {
    return [];
  }

  const violations: ZipViolation[] = [];
  const cleanContainer = stripXmlComments(containerXml);
  const rootfileRegex = /<\s*(?:[a-zA-Z_][\w.-]*:)?rootfile\b([^>]*)>/gi;
  const fullPathAttrRegex = /(?:^|\s)full-path\s*=\s*(?:"([^"]*)"|'([^']*)')/i;

  const opfPaths: string[] = [];
  let rootfileMatch: RegExpExecArray | null;
  while ((rootfileMatch = rootfileRegex.exec(cleanContainer)) !== null) {
    const attrs = rootfileMatch[1] ?? '';
    const attrMatch = fullPathAttrRegex.exec(attrs);
    if (!attrMatch) continue;
    const rawFullPath = attrMatch[1] ?? attrMatch[2] ?? '';
    const check = validateXmlReferencePath(rawFullPath, [], 'META-INF/container.xml', 'full-path');
    violations.push(...check.violations);
    if (check.resolved !== null) {
      opfPaths.push(check.resolved);
    }
  }

  for (const opfPath of opfPaths) {
    const opfXml = xmlEntries.get(opfPath);
    if (opfXml === undefined) continue;

    const opfSegments = opfPath.split('/');
    const opfBaseDir = opfSegments.slice(0, -1);
    const cleanOpf = stripXmlComments(opfXml);
    const manifestRegex =
      /<\s*(?:[a-zA-Z_][\w.-]*:)?manifest\b[^>]*>([\s\S]*?)<\s*\/\s*(?:[a-zA-Z_][\w.-]*:)?manifest\s*>/gi;
    const itemRegex = /<\s*(?:[a-zA-Z_][\w.-]*:)?item\b([^>]*)>/gi;
    const hrefAttrRegex = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)')/i;

    let manifestMatch: RegExpExecArray | null;
    while ((manifestMatch = manifestRegex.exec(cleanOpf)) !== null) {
      const manifestBody = manifestMatch[1] ?? '';
      let itemMatch: RegExpExecArray | null;
      itemRegex.lastIndex = 0;
      while ((itemMatch = itemRegex.exec(manifestBody)) !== null) {
        const attrs = itemMatch[1] ?? '';
        const hrefMatch = hrefAttrRegex.exec(attrs);
        if (!hrefMatch) continue;
        const rawHref = hrefMatch[1] ?? hrefMatch[2] ?? '';
        const check = validateXmlReferencePath(rawHref, opfBaseDir, opfPath, 'manifest href');
        violations.push(...check.violations);
      }
    }
  }

  return violations;
}

/**
 * Validates raw EPUB/ZIP bytes in the browser before passing them to foliate-js.
 */
export async function validateEpubArchive(
  bytes: Uint8Array,
  overrides?: Partial<ZipArchiveLimits>,
): Promise<ZipValidationResult> {
  const limits: ZipArchiveLimits = { ...EPUB_ARCHIVE_LIMITS, ...overrides };
  const violations: ZipViolation[] = [];
  const compressedBytes = bytes.byteLength;

  if (compressedBytes > limits.maxCompressedBytes) {
    violations.push({
      code: 'MAX_COMPRESSED_BYTES_EXCEEDED',
      message: `Archive compressed size (${compressedBytes} bytes) exceeds limit (${limits.maxCompressedBytes} bytes).`,
    });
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
  const xmlEntries = new Map<string, string>();
  let totalUncompressedBytes = 0;

  for (const entry of entries) {
    const nameCheck = validateEntryName(entry.name);
    violations.push(...nameCheck.violations);
    if (nameCheck.normalized !== null) {
      if (seenPaths.has(nameCheck.normalized)) {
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

    const remainingTotalBudget = Math.max(0, limits.maxUncompressedBytes - totalUncompressedBytes);
    const maxAllowedForEntry = Math.min(limits.maxEntryUncompressedBytes, remainingTotalBudget);
    const inflated = await inflateEntryBoundedBrowser(entry, maxAllowedForEntry);

    if (!inflated.ok) {
      if (inflated.code === 'UNSUPPORTED_METHOD') {
        violations.push({
          code: 'UNSUPPORTED_COMPRESSION_METHOD',
          entry: entry.name,
          message: inflated.reason,
        });
      } else if (inflated.code === 'OUTPUT_LIMIT_EXCEEDED') {
        const exceededTotal = remainingTotalBudget < limits.maxEntryUncompressedBytes;
        violations.push({
          code: exceededTotal ? 'MAX_UNCOMPRESSED_BYTES_EXCEEDED' : 'MAX_ENTRY_UNCOMPRESSED_BYTES_EXCEEDED',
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
      continue;
    }

    const actualSize = inflated.data.byteLength;
    if (actualSize !== entry.uncompressedSize) {
      violations.push({
        code: 'FORGED_UNCOMPRESSED_SIZE',
        entry: entry.name,
        message: `Entry "${entry.name}" actual inflated size (${actualSize} bytes) does not match declared header size (${entry.uncompressedSize} bytes).`,
      });
    }

    const actualCrc32 = computeCrc32(inflated.data);
    if (actualCrc32 !== entry.crc32) {
      violations.push({
        code: 'CRC32_MISMATCH',
        entry: entry.name,
        message: `Entry "${entry.name}" inflated CRC32 does not match header CRC32.`,
      });
    }

    if (entry.compressedSize > 0 && actualSize / entry.compressedSize > limits.maxCompressionRatio) {
      violations.push({
        code: 'MAX_COMPRESSION_RATIO_EXCEEDED',
        entry: entry.name,
        message: `Entry "${entry.name}" actual compression ratio (${(actualSize / entry.compressedSize).toFixed(1)}:1) exceeds limit (${limits.maxCompressionRatio}:1).`,
      });
    }

    totalUncompressedBytes += actualSize;
    if (totalUncompressedBytes > limits.maxUncompressedBytes) {
      violations.push({
        code: 'MAX_UNCOMPRESSED_BYTES_EXCEEDED',
        entry: entry.name,
        message: `Archive total uncompressed size (${totalUncompressedBytes} bytes) exceeds limit (${limits.maxUncompressedBytes} bytes).`,
      });
    }

    if (
      nameCheck.normalized !== null &&
      (nameCheck.normalized === 'META-INF/container.xml' ||
        nameCheck.normalized.toLowerCase().endsWith('.opf') ||
        nameCheck.normalized.toLowerCase().endsWith('.xml'))
    ) {
      xmlEntries.set(nameCheck.normalized, utf8Decoder.decode(inflated.data));
    }
  }

  violations.push(...validateEpubXmlReferences(xmlEntries));

  return {
    ok: violations.length === 0,
    violations,
    summary: {
      compressedBytes,
      uncompressedBytes: totalUncompressedBytes,
      entryCount: entries.length,
    },
  };
}
