# Security Contract

Katha opens user-supplied EPUB files entirely in the browser with no backend server. Every EPUB file is treated as
**untrusted input**. This document defines Katha's threat model, security boundaries, testable invariants, and
verification checks so that renderer selection (M0), EPUB ingestion and rendering (M1), and optional AI features (M4)
enforce [`PRODUCT.md`](../PRODUCT.md) ("Rules that never bend") from the start.

## Threat model and security boundaries

Katha separates execution into four trust zones:

| Zone | Trust level | Examples |
|---|---|---|
| **EPUB archive & content** | Untrusted | ZIP container, `META-INF/container.xml`, OPF/NCX metadata, XHTML, HTML, SVG, CSS, embedded fonts, media |
| **Rendered book frame** | Isolated (opaque origin) | Sandboxed `<iframe sandbox>` displaying book chapters and footnotes |
| **Katha application shell** | Trusted (browser-only) | Main window UI, IndexedDB book/position store, browser-only AI key store, ZIP/EPUB parser |
| **External AI endpoint** | User-authorized external | Reader's chosen AI provider, contacted only when AI is enabled with the reader's own key |

### Assets to protect

1. **Reader privacy and offline integrity**: Opening a book must never phone home, load tracking pixels, fetch external
   stylesheets/fonts/scripts, or leak reading activity over the network.
2. **Browser-stored API keys and local data**: Books, reading positions, notes, highlights, and user-provided AI keys
   stored in the browser must never be readable by book content.
3. **Browser stability and memory**: Malicious ZIP archives (zip bombs, path traversal, excessive entries, forged
   headers) must be rejected before extraction exhausts memory or corrupts storage.
4. **No-spoiler guarantee**: Optional AI requests must never transmit text past the reader's current reading position.

---

## Security invariants

### SEC-01: EPUB script sandboxing and active content neutralization

Untrusted EPUB content must never execute scripts or hijack navigation.

- **Iframe isolation**: Rendered book documents must run inside a sandboxed `<iframe>` with an explicit `sandbox`
  attribute that **forbids** `allow-scripts`, `allow-same-origin`, `allow-top-navigation`,
  `allow-top-navigation-by-user-activation`, `allow-forms`, and `allow-popups`.
- **No script execution**: EPUB scripting is disabled by default. Ingestion/sanitization must strip `<script>` elements
  (in HTML, XHTML, and SVG), inline event handler attributes (`on*`), `<object>`, `<embed>`, `<applet>`, `<base>`, and
  `<meta http-equiv="refresh">`.
- **Safe links only**: Navigation attributes (`href`, `src`, `action`, `formaction`, `xlink:href`) must reject
  `javascript:`, `vbscript:`, and executable `data:` URIs (such as `data:text/html`). Internal spine/fragment links
  must be resolved safely inside the archive; external links require explicit user confirmation or open safely outside
  the book frame without granting opener access (`rel="noopener noreferrer"`).

### SEC-02: Strict Content Security Policy and remote resource blocking

Opening or reading an EPUB must generate **zero** remote network requests.

- **Mandatory CSP**: Every rendered EPUB document must enforce a strict Content Security Policy (via HTTP response
  header or `<meta http-equiv="Content-Security-Policy">`) containing at minimum:
  ```text
  default-src 'none';
  script-src 'none';
  connect-src 'none';
  object-src 'none';
  frame-src 'none';
  base-uri 'none';
  form-action 'none';
  img-src blob: data:;
  style-src 'unsafe-inline' blob:;
  font-src blob: data:;
  media-src blob:;
  ```
- **No remote subresources**: `http://`, `https://`, protocol-relative (`//`), `ws://`, and `wss://` URLs are forbidden
  in book subresources: `<img>`, `<link rel="stylesheet">`, `<script>`, `<source>`, `<audio>`, `<video>`, `<iframe>`,
  SVG `xlink:href`, and CSS `@import` / `url(...)`. Standard XML namespace URIs (`xmlns`, `xmlns:*`) are non-network
  identifiers and are permitted.

### SEC-03: Archive ingestion limits (ZIP safety)

Before extracting or indexing an EPUB archive, the ingestion layer must validate the ZIP container against hard limits
and enforce uncompressed limits against **actual inflated bytes** (never trusting ZIP header fields alone).

| Limit | Constant (`test/security/contract.ts`) | Maximum value |
|---|---|---|
| Total compressed archive size | `ARCHIVE_LIMITS.maxCompressedBytes` | `104_857_600` (100 MiB) |
| Total uncompressed size across all entries | `ARCHIVE_LIMITS.maxUncompressedBytes` | `262_144_000` (250 MiB) |
| Single entry uncompressed size | `ARCHIVE_LIMITS.maxEntryUncompressedBytes` | `52_428_800` (50 MiB) |
| Compression ratio (uncompressed / compressed) | `ARCHIVE_LIMITS.maxCompressionRatio` | `100` (100:1) |
| Total entry count | `ARCHIVE_LIMITS.maxEntryCount` | `5_000` |

- **Forged header defense**: Decompression must stream or bound output bytes so that an entry whose actual inflated
  size exceeds either its declared header size or the uncompressed limits aborts immediately without exhausting memory.
- **Zero-byte compressed anomaly**: Any entry with `compressedSize === 0` and `uncompressedSize > 0` must be rejected.
- **Unsupported/malformed containers**: Truncated archives, missing End of Central Directory records, out-of-bounds
  offsets, or unsupported compression methods (anything other than `STORE` = 0 or `DEFLATE` = 8) must be rejected.

### SEC-04: Path traversal and entry name validation

Every ZIP entry name and every internal EPUB reference (`META-INF/container.xml` `full-path`, OPF manifest `href`)
must resolve strictly within the archive root.

- **Forbidden entry names**: Reject any archive containing an entry whose name:
  - is empty;
  - contains a `..` path segment (e.g., `../evil.txt`, `OEBPS/../../etc/passwd`);
  - is an absolute path starting with `/` or `\`, or a Windows drive prefix (e.g., `C:\`, `C:/`);
  - contains backslashes (`\`), NUL bytes (`\0`), or ASCII control characters (`0x00`–`0x1F`, `0x7F`);
  - duplicates another entry after path normalization (e.g., `OEBPS/ch1.xhtml` and `OEBPS/./ch1.xhtml`).

### SEC-05: Browser-only API key isolation

Grounded in `PRODUCT.md` ("Private by default" and "Is the reader's own"):

- **Browser-only storage**: The reader's AI API keys live exclusively in the reader's browser storage. Keys must never
  be committed to the repository, embedded in URLs, sent to any Katha server, or written to console/error logs.
- **Off by default**: AI features remain disabled and make zero network requests until the reader explicitly adds a key
  and enables them.
- **Frame isolation**: Because rendered EPUB frames run in a sandboxed opaque origin (SEC-01), book content cannot read
  `localStorage`, `sessionStorage`, `IndexedDB`, cookies, or `window.parent` / `window.top`, and has no `postMessage`
  bridge to read keys or trigger AI requests.
- **Output redaction**: Serialized UI state, error messages, and cross-frame messages must never contain a stored API
  key.

### SEC-06: Prefix-only AI prompts (no-spoiler and data minimization)

Grounded in `PRODUCT.md` ("No spoilers" and "Is the reader's own"):

- **Strict reading-position boundary**: Every AI prompt constructed by Katha may include only book text at or before
  the reader's current reading position (`offset <= readingPosition`). Text from unread paragraphs, later chapters, or
  external summaries must never be included.
- **Suffix invariance**: Given a book prefix `P` and two different unread suffixes `S1` and `S2`, the AI prompt
  generated at `readingPosition = P.length` for `P + S1` must be identical to the prompt generated for `P + S2`.

---

## Verification matrix

Every invariant maps to offline, deterministic fixtures and reusable assertions in `test/security/`:

| Invariant | Source | Offline fixture (`test/security/fixtures.ts`) | Reusable assertion (`test/security/contract.ts`) | Enforcement milestone |
|---|---|---|---|---|
| **SEC-01** Script sandboxing & active content | Untrusted EPUB threat model | `createInlineScriptEpub()`, `createJavascriptLinkEpub()` | `scanEpubContentForThreats()`, `assertSafeIframeSandbox()` | M0 fixtures/contract; M1 sanitizer & iframe renderer |
| **SEC-02** Strict CSP & remote resource blocking | `PRODUCT.md` (Private by default) | `createRemoteResourceEpub()` | `scanEpubContentForThreats()`, `assertStrictEpubCsp()` | M0 fixtures/contract; M1 renderer CSP & resource loader |
| **SEC-03** Archive ingestion limits | Untrusted ZIP threat model | `createZipBombEpub()`, `createForgedSizeEpub()`, `createExcessiveEntriesEpub()` | `validateZipArchive()` | M0 fixtures/contract; M1 EPUB archive ingestion |
| **SEC-04** Path traversal & entry names | Untrusted ZIP threat model | `createPathTraversalEpub()`, `createAbsolutePathEpub()`, `createBackslashTraversalEpub()`, `createDuplicateEntryEpub()` | `validateZipArchive()` | M0 fixtures/contract; M1 EPUB archive ingestion |
| **SEC-05** Browser-only API key isolation | `PRODUCT.md` (Private by default, reader's own) | Synthetic key isolation test cases in `test/security/contract.test.ts` | `assertSafeIframeSandbox()`, `assertKeyNotLeaked()` | M0 contract; M1 frame isolation; M4 AI settings/client |
| **SEC-06** Prefix-only AI prompts | `PRODUCT.md` (No spoilers) | Prefix/suffix boundary test cases in `test/security/contract.test.ts` | `assertPrefixOnlyPrompt()`, `assertPrefixInvariance()` | M0 contract; M4 AI prompt builder |

---

## Running security tests

All security fixtures are generated in memory using Node 22 built-in `node:zlib` and `Buffer` utilities — no binary
EPUB fixtures are committed to the repository and no network access is used.

```sh
npm run check   # runs typecheck, src/**/*.test.ts, test/**/*.test.ts, and build
```

When implementing M1 (EPUB ingestion and rendering) and M4 (AI integration), import the fixture builders from
`test/security/fixtures.ts` and the contract assertions from `test/security/contract.ts` directly in unit and E2E tests
to verify compliance.
