import { computeCrc32, inflateZipEntryBounded, parseZipEntries } from './zip-builder';

/**
 * Canonical archive ingestion limits documented in docs/SECURITY.md (SEC-03).
 */
export interface ArchiveLimits {
  readonly maxCompressedBytes: number;
  readonly maxUncompressedBytes: number;
  readonly maxEntryUncompressedBytes: number;
  readonly maxCompressionRatio: number;
  readonly maxEntryCount: number;
}

export const ARCHIVE_LIMITS: ArchiveLimits = {
  maxCompressedBytes: 100 * 1024 * 1024, // 100 MiB
  maxUncompressedBytes: 250 * 1024 * 1024, // 250 MiB
  maxEntryUncompressedBytes: 50 * 1024 * 1024, // 50 MiB
  maxCompressionRatio: 100, // 100:1
  maxEntryCount: 5_000,
};

/**
 * Sandbox tokens always forbidden on rendered EPUB iframes (SEC-01, SEC-05).
 * Under M1's foliate-js defense-in-depth model, `allow-same-origin allow-scripts` is permitted
 * only when paired with Layer 2 DOM sanitization and Layer 3 strict per-document CSP (`script-src 'none'`).
 */
export const FORBIDDEN_SANDBOX_TOKENS: readonly string[] = [
  'allow-top-navigation',
  'allow-top-navigation-by-user-activation',
  'allow-forms',
  'allow-popups',
];

/**
 * Minimum required CSP directives for rendered EPUB documents (SEC-02).
 */
export const REQUIRED_CSP_DIRECTIVES: Readonly<Record<string, readonly string[]>> = {
  'default-src': ["'none'"],
  'script-src': ["'none'"],
  'connect-src': ["'none'"],
  'object-src': ["'none'"],
  'frame-src': ["'none'"],
  'base-uri': ["'none'"],
  'form-action': ["'none'"],
};

export type ArchiveViolationCode =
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

export interface ArchiveViolation {
  code: ArchiveViolationCode;
  entry?: string;
  message: string;
}

export interface ArchiveValidationResult {
  ok: boolean;
  violations: ArchiveViolation[];
  summary: {
    compressedBytes: number;
    uncompressedBytes: number;
    entryCount: number;
  };
}

/**
 * Validates a ZIP entry path against SEC-04 rules and returns either a normalized canonical path
 * or a list of violations.
 */
export function validateArchiveEntryName(name: string): { normalized: string | null; violations: ArchiveViolation[] } {
  const violations: ArchiveViolation[] = [];

  if (name.length === 0) {
    violations.push({
      code: 'INVALID_ENTRY_NAME',
      entry: name,
      message: 'ZIP entry name must not be empty.',
    });
    return { normalized: null, violations };
  }

  // Reject NUL bytes and ASCII control characters (0x00-0x1F, 0x7F)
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

  // Reject backslashes (Windows-style path separators / traversal)
  if (name.includes('\\')) {
    violations.push({
      code: name.includes('..') ? 'PATH_TRAVERSAL' : 'INVALID_ENTRY_NAME',
      entry: name,
      message: `ZIP entry "${name}" contains a backslash separator.`,
    });
  }

  // Reject absolute paths and Windows drive letters
  if (name.startsWith('/') || name.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(name)) {
    violations.push({
      code: 'ABSOLUTE_PATH',
      entry: name,
      message: `ZIP entry "${name}" uses an absolute path.`,
    });
  }

  // Reject any '..' path segment across both '/' and '\' separators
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

  // Normalize redundant '.' and empty segments for duplicate detection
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

/**
 * Validates an untrusted ZIP/EPUB buffer against SEC-03 (archive limits) and SEC-04 (path safety).
 * Enforces uncompressed limits on actual inflated bytes using bounded decompression.
 */
export function validateZipArchive(
  buffer: Uint8Array,
  overrides?: Partial<ArchiveLimits>,
): ArchiveValidationResult {
  const limits: ArchiveLimits = { ...ARCHIVE_LIMITS, ...overrides };
  const violations: ArchiveViolation[] = [];
  const compressedBytes = buffer.byteLength;

  if (compressedBytes > limits.maxCompressedBytes) {
    violations.push({
      code: 'MAX_COMPRESSED_BYTES_EXCEEDED',
      message: `Archive compressed size (${compressedBytes} bytes) exceeds limit (${limits.maxCompressedBytes} bytes).`,
    });
  }

  const parsed = parseZipEntries(buffer);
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
  }

  const seenPaths = new Set<string>();
  const xmlEntries = new Map<string, string>();
  let totalUncompressedBytes = 0;

  for (const entry of entries) {
    // 1. Validate entry path (SEC-04)
    const nameCheck = validateArchiveEntryName(entry.name);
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

    // 2. Pre-inflation checks on declared header metadata (SEC-03)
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

    // 3. Bounded actual inflation to defend against forged ZIP headers
    const remainingTotalBudget = Math.max(0, limits.maxUncompressedBytes - totalUncompressedBytes);
    const maxAllowedForEntry = Math.min(limits.maxEntryUncompressedBytes, remainingTotalBudget);
    const inflated = inflateZipEntryBounded(entry, maxAllowedForEntry);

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
        message: `Entry "${entry.name}" inflated CRC32 (0x${actualCrc32.toString(16).padStart(8, '0')}) does not match header CRC32 (0x${entry.crc32.toString(16).padStart(8, '0')}).`,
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
      xmlEntries.set(nameCheck.normalized, inflated.data.toString('utf8'));
    }
  }

  // 4. Validate internal EPUB XML references (META-INF/container.xml & OPF manifest hrefs) per SEC-04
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

function decodePercentEncodedPath(rawPath: string): { decoded: string; malformed: boolean } {
  let current = rawPath;
  let malformed = false;

  for (let pass = 0; pass < 3; pass++) {
    let next: string;
    try {
      next = decodeURIComponent(current);
    } catch {
      malformed = true;
      next = current.replace(/%([0-9a-fA-F]{2})/g, (_match, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      );
    }
    if (next === current) {
      break;
    }
    current = next;
  }

  return { decoded: current, malformed };
}

function validateXmlReferencePath(
  rawRef: string,
  baseDirSegments: readonly string[],
  sourceEntry: string,
  attributeLabel: string,
): { resolved: string | null; violations: ArchiveViolation[] } {
  const violations: ArchiveViolation[] = [];

  if (rawRef.length === 0) {
    violations.push({
      code: 'INVALID_ENTRY_NAME',
      entry: sourceEntry,
      message: `${sourceEntry} ${attributeLabel} reference must not be empty.`,
    });
    return { resolved: null, violations };
  }

  // Strip fragment identifier after checking raw control chars
  const hashIndex = rawRef.indexOf('#');
  const rawWithoutFragment = hashIndex === -1 ? rawRef : rawRef.slice(0, hashIndex);
  const { decoded } = decodePercentEncodedPath(rawWithoutFragment);

  // Check control characters on both raw and decoded forms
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
    if (hasControl) {
      break;
    }
  }

  // Reject backslashes (raw or percent-decoded)
  if (rawWithoutFragment.includes('\\') || decoded.includes('\\')) {
    violations.push({
      code: decoded.includes('..') || rawWithoutFragment.includes('..') ? 'PATH_TRAVERSAL' : 'INVALID_ENTRY_NAME',
      entry: sourceEntry,
      message: `${sourceEntry} ${attributeLabel} "${rawRef}" contains a backslash separator.`,
    });
  }

  // Reject absolute paths and Windows drive prefixes (raw or percent-decoded)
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

  // Resolve segments relative to baseDirSegments and reject any traversal escaping archive root
  const stack = [...baseDirSegments];
  const segments = decoded.split(/[\\/]/);
  let escapedRoot = false;
  for (const segment of segments) {
    if (segment === '' || segment === '.') {
      continue;
    }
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

function validateEpubXmlReferences(xmlEntries: ReadonlyMap<string, string>): ArchiveViolation[] {
  const containerXml = xmlEntries.get('META-INF/container.xml');
  if (containerXml === undefined) {
    return [];
  }

  const violations: ArchiveViolation[] = [];
  const cleanContainer = stripXmlComments(containerXml);
  const rootfileRegex = /<\s*(?:[a-zA-Z_][\w.-]*:)?rootfile\b([^>]*)>/gi;
  const fullPathAttrRegex = /(?:^|\s)full-path\s*=\s*(?:"([^"]*)"|'([^']*)')/i;

  const opfPaths: string[] = [];
  let rootfileMatch: RegExpExecArray | null;
  while ((rootfileMatch = rootfileRegex.exec(cleanContainer)) !== null) {
    const attrs = rootfileMatch[1] ?? '';
    const attrMatch = fullPathAttrRegex.exec(attrs);
    if (!attrMatch) {
      continue;
    }
    const rawFullPath = attrMatch[1] ?? attrMatch[2] ?? '';
    const check = validateXmlReferencePath(rawFullPath, [], 'META-INF/container.xml', 'full-path');
    violations.push(...check.violations);
    if (check.resolved !== null) {
      opfPaths.push(check.resolved);
    }
  }

  for (const opfPath of opfPaths) {
    const opfXml = xmlEntries.get(opfPath);
    if (opfXml === undefined) {
      continue;
    }

    const opfSegments = opfPath.split('/');
    const opfBaseDir = opfSegments.slice(0, -1);
    const cleanOpf = stripXmlComments(opfXml);
    const manifestRegex = /<\s*(?:[a-zA-Z_][\w.-]*:)?manifest\b[^>]*>([\s\S]*?)<\s*\/\s*(?:[a-zA-Z_][\w.-]*:)?manifest\s*>/gi;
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
        if (!hrefMatch) {
          continue;
        }
        const rawHref = hrefMatch[1] ?? hrefMatch[2] ?? '';
        const check = validateXmlReferencePath(rawHref, opfBaseDir, opfPath, 'manifest href');
        violations.push(...check.violations);
      }
    }
  }

  return violations;
}

export type ContentThreatKind =
  | 'INLINE_SCRIPT'
  | 'EVENT_HANDLER'
  | 'JAVASCRIPT_URI'
  | 'EXECUTABLE_DATA_URI'
  | 'REMOTE_RESOURCE'
  | 'ACTIVE_EMBED'
  | 'SVG_ACTIVE_ELEMENT';

export interface ContentThreat {
  kind: ContentThreatKind;
  match: string;
}

const SAFE_RASTER_DATA_URI_REGEX = /^data:\s*image\/(?:png|jpeg|gif|webp)\s*[;,]/i;

/**
 * Scans XHTML/HTML/SVG/CSS content for active scripts, executable data:/javascript: URIs,
 * remote subresources, iframes, srcdoc, srcset remote URLs, and active SVG elements
 * forbidden by SEC-01 and SEC-02.
 *
 * Intentionally ignores XML namespace declarations (`xmlns`, `xmlns:*`) and benign raster
 * image `data:` URIs (`data:image/png`, `data:image/jpeg`, `data:image/gif`, `data:image/webp`).
 */
export function scanEpubContentForThreats(content: string): ContentThreat[] {
  const threats: ContentThreat[] = [];

  const patterns: readonly { kind: ContentThreatKind; regex: RegExp }[] = [
    // <script ...> in HTML/XHTML/SVG
    { kind: 'INLINE_SCRIPT', regex: /<\s*script\b[^>]*>/gi },
    // Inline event handlers such as onload=, onerror=, onclick=
    { kind: 'EVENT_HANDLER', regex: /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi },
    // javascript: or vbscript: URIs in quoted or unquoted attributes
    {
      kind: 'JAVASCRIPT_URI',
      regex: /(?:^|\s)(?:href|src|action|formaction|xlink:href)\s*=\s*(?:"\s*(?:javascript|vbscript):[^"]*"|'\s*(?:javascript|vbscript):[^']*'|(?:javascript|vbscript):[^\s>]+)/gi,
    },
    // Remote URLs in quoted or unquoted resource-loading HTML/SVG attributes (excluding xmlns)
    {
      kind: 'REMOTE_RESOURCE',
      regex: /(?:^|\s)(?:src|href|poster|data|action|formaction|xlink:href|background)\s*=\s*(?:"\s*(?:https?:|wss?:|\/\/)[^"]*"|'\s*(?:https?:|wss?:|\/\/)[^']*'|(?:https?:|wss?:|\/\/)[^\s>]+)/gi,
    },
    // Remote URLs in CSS @import or url(...)
    {
      kind: 'REMOTE_RESOURCE',
      regex: /@import\s+(?:url\(\s*)?['"]?\s*(?:https?:|\/\/)[^'")\s;]+/gi,
    },
    {
      kind: 'REMOTE_RESOURCE',
      regex: /url\(\s*['"]?\s*(?:https?:|\/\/)[^'")\s]+['"]?\s*\)/gi,
    },
    // Active plugin, iframe, srcdoc, and redirect elements
    { kind: 'ACTIVE_EMBED', regex: /<\s*(?:iframe|object|embed|applet|base)\b[^>]*>/gi },
    { kind: 'ACTIVE_EMBED', regex: /(?:^|\s)srcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi },
    { kind: 'ACTIVE_EMBED', regex: /<\s*meta\b[^>]*http-equiv\s*=\s*['"]?refresh['"]?[^>]*>/gi },
    // Active or remote SVG elements (<use> with remote href/xlink:href, <animate*>, <set>, <foreignObject>)
    {
      kind: 'SVG_ACTIVE_ELEMENT',
      regex: /<\s*use\b[^>]*\s(?:xlink:)?href\s*=\s*(?:"\s*(?:https?:|wss?:|\/\/)[^"]*"|'\s*(?:https?:|wss?:|\/\/)[^']*'|(?:https?:|wss?:|\/\/)[^\s>]+)[^>]*>/gi,
    },
    {
      kind: 'SVG_ACTIVE_ELEMENT',
      regex: /<\s*(?:animate|animateTransform|animateMotion|set|foreignObject)\b[^>]*>/gi,
    },
  ];

  for (const { kind, regex } of patterns) {
    let m: RegExpExecArray | null;
    while ((m = regex.exec(content)) !== null) {
      threats.push({ kind, match: m[0].trim() });
    }
  }

  // Executable or non-raster-image data: URIs in navigation/resource attributes (quoted or unquoted)
  const dataUriAttrRegex =
    /(?:^|\s)(?:href|src|action|formaction|xlink:href|data|poster|background)\s*=\s*(?:"(\s*data:[^"]*)"|'(\s*data:[^']*)'|(data:[^\s>]+))/gi;
  let dataMatch: RegExpExecArray | null;
  while ((dataMatch = dataUriAttrRegex.exec(content)) !== null) {
    const uri = (dataMatch[1] ?? dataMatch[2] ?? dataMatch[3] ?? '').trim();
    if (!SAFE_RASTER_DATA_URI_REGEX.test(uri)) {
      threats.push({ kind: 'EXECUTABLE_DATA_URI', match: dataMatch[0].trim() });
    }
  }

  // Remote URLs or executable data: URIs inside srcset candidate lists (quoted or unquoted)
  const srcsetAttrRegex = /(?:^|\s)srcset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let srcsetMatch: RegExpExecArray | null;
  while ((srcsetMatch = srcsetAttrRegex.exec(content)) !== null) {
    const srcsetValue = srcsetMatch[1] ?? srcsetMatch[2] ?? srcsetMatch[3] ?? '';
    const remoteCandidateRegex = /(?:^|[\s,])((?:https?:|wss?:|\/\/)[^\s,]+)/gi;
    let remoteMatch: RegExpExecArray | null;
    while ((remoteMatch = remoteCandidateRegex.exec(srcsetValue)) !== null) {
      const candidate = remoteMatch[1] ?? remoteMatch[0];
      threats.push({ kind: 'REMOTE_RESOURCE', match: `srcset=${candidate.trim()}` });
    }

    const dataCandidateRegex = /(?:^|[\s,])(data:[^\s]+)/gi;
    let srcsetDataMatch: RegExpExecArray | null;
    while ((srcsetDataMatch = dataCandidateRegex.exec(srcsetValue)) !== null) {
      const candidate = (srcsetDataMatch[1] ?? '').trim();
      if (!SAFE_RASTER_DATA_URI_REGEX.test(candidate)) {
        threats.push({ kind: 'EXECUTABLE_DATA_URI', match: `srcset=${candidate}` });
      }
    }
  }

  return threats;
}

/**
 * Reusable M1 assertion (SEC-01, SEC-05):
 * Verifies that an EPUB rendering iframe specifies a `sandbox` attribute without forbidden
 * navigation/popup/form tokens. Under M1's foliate-js defense-in-depth model, if `allow-scripts`
 * or `allow-same-origin` is present, a strict per-document CSP header passing `assertStrictEpubCsp()`
 * must also be enforced.
 */
export function assertSafeIframeSandbox(
  sandboxAttr: string | null | undefined,
  perDocumentCsp?: string | null,
): void {
  if (sandboxAttr === null || sandboxAttr === undefined) {
    throw new Error('SEC-01 violation: EPUB rendering iframe must declare a sandbox attribute.');
  }

  const tokens = sandboxAttr
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0)
    .map((token) => token.toLowerCase());

  for (const forbidden of FORBIDDEN_SANDBOX_TOKENS) {
    if (tokens.includes(forbidden)) {
      throw new Error(`SEC-01/SEC-05 violation: EPUB iframe sandbox must not include "${forbidden}".`);
    }
  }

  const usesDefenseInDepthTokens = tokens.includes('allow-scripts') || tokens.includes('allow-same-origin');
  if (usesDefenseInDepthTokens) {
    if (!perDocumentCsp) {
      throw new Error(
        'SEC-01/SEC-05 violation: EPUB iframe using allow-same-origin or allow-scripts must pair with a strict per-document CSP.',
      );
    }
    assertStrictEpubCsp(perDocumentCsp);
  }
}

const ALLOWED_CSP_SOURCES: ReadonlySet<string> = new Set(["'none'", "'self'", 'blob:', 'data:']);

/**
 * Reusable M1 assertion (SEC-02):
 * Verifies that a rendered EPUB Content-Security-Policy string enforces all required directives
 * and permits no remote origins.
 */
export function assertStrictEpubCsp(cspHeader: string): void {
  const directives = new Map<string, string[]>();

  for (const rawDirective of cspHeader.split(';')) {
    const trimmed = rawDirective.trim();
    if (trimmed.length === 0) continue;
    const parts = trimmed.split(/\s+/);
    const name = parts[0]?.toLowerCase();
    if (!name) continue;
    if (directives.has(name)) {
      throw new Error(`SEC-02 violation: EPUB CSP contains duplicate directive "${name}".`);
    }
    directives.set(name, parts.slice(1).map((v) => v.toLowerCase()));
  }

  for (const [directive, expectedTokens] of Object.entries(REQUIRED_CSP_DIRECTIVES)) {
    const actual = directives.get(directive);
    if (!actual) {
      throw new Error(`SEC-02 violation: EPUB CSP is missing required directive "${directive}".`);
    }
    if (
      actual.length !== expectedTokens.length ||
      expectedTokens.some((token, index) => actual[index] !== token)
    ) {
      throw new Error(
        `SEC-02 violation: EPUB CSP directive "${directive}" must be exactly "${expectedTokens.join(' ')}" (got "${actual.join(' ')}").`,
      );
    }
  }

  // Ensure no directive mixes 'none' with other tokens or allows non-allowlisted / remote / wildcard sources
  for (const [directive, values] of directives.entries()) {
    if (values.includes("'none'") && values.length > 1) {
      throw new Error(
        `SEC-02 violation: EPUB CSP directive "${directive}" must not mix "'none'" with other sources (got "${values.join(' ')}").`,
      );
    }
    for (const val of values) {
      const isAllowed =
        ALLOWED_CSP_SOURCES.has(val) || (val === "'unsafe-inline'" && directive !== 'script-src');
      if (!isAllowed) {
        throw new Error(
          `SEC-02 violation: EPUB CSP directive "${directive}" must not allow remote or wildcard source "${val}".`,
        );
      }
    }
  }
}

export interface PrefixPromptCheck {
  fullText: string;
  readingPosition: number;
  promptText: string;
  /** Minimum probe length from the unread suffix used to detect leaks. Defaults to 24 chars. */
  minProbeLength?: number;
}

/**
 * Reusable M4 assertion (SEC-06):
 * Verifies that an AI prompt contains no unique text from beyond `readingPosition`.
 */
export function assertPrefixOnlyPrompt(params: PrefixPromptCheck): void {
  const { fullText, readingPosition, promptText, minProbeLength = 24 } = params;

  if (!Number.isInteger(minProbeLength) || minProbeLength < 1) {
    throw new Error(`SEC-06 test error: minProbeLength must be an integer >= 1 (got ${minProbeLength}).`);
  }

  if (readingPosition < 0 || readingPosition > fullText.length) {
    throw new Error(`SEC-06 violation: readingPosition (${readingPosition}) is out of bounds for text length ${fullText.length}.`);
  }

  const prefix = fullText.slice(0, readingPosition);
  const unreadSuffix = fullText.slice(readingPosition).trim();
  if (unreadSuffix.length === 0) {
    return;
  }

  const assertProbeNotLeaked = (probe: string): void => {
    if (!prefix.includes(probe) && promptText.includes(probe)) {
      throw new Error(`SEC-06 violation: AI prompt leaked unread text beyond readingPosition: "${probe.slice(0, 60)}".`);
    }
  };

  if (unreadSuffix.length < minProbeLength) {
    assertProbeNotLeaked(unreadSuffix);
    return;
  }

  // Check sentence/line segments and every sliding window of length minProbeLength across unreadSuffix
  for (const segment of unreadSuffix.split(/(?<=[.!?])\s+|\n+/)) {
    const cleaned = segment.trim();
    if (cleaned.length >= minProbeLength) {
      assertProbeNotLeaked(cleaned);
    }
  }

  for (let i = 0; i <= unreadSuffix.length - minProbeLength; i++) {
    assertProbeNotLeaked(unreadSuffix.slice(i, i + minProbeLength));
  }
}

/**
 * Reusable M4 assertion (SEC-06):
 * Proves that mutating unread text after `readingPosition` produces an identical AI prompt.
 */
export function assertPrefixInvariance(
  buildPrompt: (bookText: string, readingPosition: number) => string,
  prefix: string,
  suffixA: string,
  suffixB: string,
): void {
  const promptA = buildPrompt(prefix + suffixA, prefix.length);
  const promptB = buildPrompt(prefix + suffixB, prefix.length);

  if (promptA !== promptB) {
    throw new Error('SEC-06 violation: AI prompt changed when unread suffix text was modified.');
  }
}

/**
 * Reusable M4 assertion (SEC-05):
 * Verifies that a user-provided API key never appears in rendered output, logs, or messages.
 */
export function assertKeyNotLeaked(serializedOutputs: readonly string[], apiKey: string): void {
  if (apiKey.trim().length === 0) {
    throw new Error('SEC-05 test error: apiKey must be a non-empty string.');
  }

  for (let i = 0; i < serializedOutputs.length; i++) {
    const output = serializedOutputs[i] ?? '';
    if (output.includes(apiKey)) {
      throw new Error(`SEC-05 violation: API key leaked in output at index ${i}.`);
    }
  }
}
