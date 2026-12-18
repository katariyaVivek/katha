import { inflateZipEntryBounded, parseZipEntries } from './zip-builder';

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
 * Sandbox tokens forbidden on rendered EPUB iframes (SEC-01, SEC-05).
 */
export const FORBIDDEN_SANDBOX_TOKENS: readonly string[] = [
  'allow-scripts',
  'allow-same-origin',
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
  }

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

export type ContentThreatKind =
  | 'INLINE_SCRIPT'
  | 'EVENT_HANDLER'
  | 'JAVASCRIPT_URI'
  | 'REMOTE_RESOURCE'
  | 'ACTIVE_EMBED';

export interface ContentThreat {
  kind: ContentThreatKind;
  match: string;
}

/**
 * Scans XHTML/HTML/SVG/CSS content for active scripts, javascript: URIs, and remote subresources
 * forbidden by SEC-01 and SEC-02.
 *
 * Intentionally ignores XML namespace declarations (`xmlns`, `xmlns:*`), which are standard
 * identifiers in valid EPUB 3 XHTML documents.
 */
export function scanEpubContentForThreats(content: string): ContentThreat[] {
  const threats: ContentThreat[] = [];

  const patterns: readonly { kind: ContentThreatKind; regex: RegExp }[] = [
    // <script ...> in HTML/XHTML/SVG
    { kind: 'INLINE_SCRIPT', regex: /<\s*script\b[^>]*>/gi },
    // Inline event handlers such as onload=, onerror=, onclick=
    { kind: 'EVENT_HANDLER', regex: /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi },
    // javascript: or vbscript: URIs in attributes
    {
      kind: 'JAVASCRIPT_URI',
      regex: /\b(?:href|src|action|formaction|xlink:href)\s*=\s*(?:"\s*(?:javascript|vbscript):[^"]*"|'\s*(?:javascript|vbscript):[^']*')/gi,
    },
    // Remote URLs in resource-loading HTML/SVG attributes (excluding xmlns)
    {
      kind: 'REMOTE_RESOURCE',
      regex: /\b(?:src|href|poster|data|action|formaction|xlink:href|background)\s*=\s*(?:"\s*(?:https?:|wss?:|\/\/)[^"]*"|'\s*(?:https?:|wss?:|\/\/)[^']*')/gi,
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
    // Active plugin / redirect elements
    { kind: 'ACTIVE_EMBED', regex: /<\s*(?:object|embed|applet|base)\b[^>]*>/gi },
    { kind: 'ACTIVE_EMBED', regex: /<\s*meta\b[^>]*http-equiv\s*=\s*['"]?refresh['"]?[^>]*>/gi },
  ];

  for (const { kind, regex } of patterns) {
    let m: RegExpExecArray | null;
    while ((m = regex.exec(content)) !== null) {
      threats.push({ kind, match: m[0].trim() });
    }
  }

  return threats;
}

/**
 * Reusable M1 assertion (SEC-01, SEC-05):
 * Verifies that an EPUB rendering iframe specifies a `sandbox` attribute without forbidden tokens.
 */
export function assertSafeIframeSandbox(sandboxAttr: string | null | undefined): void {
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
}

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
    directives.set(name, parts.slice(1).map((v) => v.toLowerCase()));
  }

  for (const [directive, expectedTokens] of Object.entries(REQUIRED_CSP_DIRECTIVES)) {
    const actual = directives.get(directive);
    if (!actual) {
      throw new Error(`SEC-02 violation: EPUB CSP is missing required directive "${directive}".`);
    }
    for (const token of expectedTokens) {
      if (!actual.includes(token)) {
        throw new Error(
          `SEC-02 violation: EPUB CSP directive "${directive}" must include "${token}" (got "${actual.join(' ')}").`,
        );
      }
    }
  }

  // Ensure no directive allows remote network origins or wildcard sources
  for (const [directive, values] of directives.entries()) {
    for (const val of values) {
      if (val === '*' || val.startsWith('http:') || val.startsWith('https:') || val.startsWith('ws:') || val.startsWith('wss:')) {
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

  if (readingPosition < 0 || readingPosition > fullText.length) {
    throw new Error(`SEC-06 violation: readingPosition (${readingPosition}) is out of bounds for text length ${fullText.length}.`);
  }

  const prefix = fullText.slice(0, readingPosition);
  const unreadSuffix = fullText.slice(readingPosition).trim();
  if (unreadSuffix.length === 0) {
    return;
  }

  // Check sentence/line segments and sliding windows from the unread suffix that do not appear in the prefix
  const candidates = new Set<string>();
  for (const segment of unreadSuffix.split(/(?<=[.!?])\s+|\n+/)) {
    const cleaned = segment.trim();
    if (cleaned.length >= minProbeLength) {
      candidates.add(cleaned);
    }
  }
  if (unreadSuffix.length >= minProbeLength) {
    candidates.add(unreadSuffix.slice(0, minProbeLength));
  } else {
    candidates.add(unreadSuffix);
  }

  for (const probe of candidates) {
    if (!prefix.includes(probe) && promptText.includes(probe)) {
      throw new Error(`SEC-06 violation: AI prompt leaked unread text beyond readingPosition: "${probe.slice(0, 60)}".`);
    }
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
