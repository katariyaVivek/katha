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
| **Rendered book frame** | Defense-in-depth restricted (`foliate-js` same-origin `blob:` `<iframe>`) | Rendered book chapters and footnotes sanitized via `book.transformTarget` and locked down with a strict per-document CSP before `blob:` URL creation (see [ADR 001](DECISIONS.md)) |
| **Katha application shell** | Trusted (browser-only) | Main window UI, IndexedDB book/position store, browser-only AI key store, browser-side ZIP pre-validator, `src/renderer/` adapter |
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

### SEC-01: EPUB script neutralization and defense-in-depth isolation

Untrusted EPUB content must never execute scripts or hijack navigation.

- **M1 `foliate-js` defense-in-depth model ([ADR 001](DECISIONS.md)):**
  - Katha renders EPUBs in M1 using `johnfactotum/foliate-js` isolated behind `src/renderer/contract.ts`. Upstream `paginator.js:L242-L251` and `fixed-layout.js:L84-L93` create same-origin `blob:` `<iframe>` elements with `sandbox="allow-same-origin allow-scripts"` so the engine can read `iframe.contentDocument` for pagination, accessibility, CFI locators, and selection ranges.
  - Because `allow-same-origin` combined with `allow-scripts` renders the `iframe` `sandbox` attribute ineffective on its own (as noted in `foliate-js`'s `README.md` Security section), Katha enforces zero script execution through two independent browser-enforced layers before any `blob:` URL is created:
    1. **DOM-based active content sanitization (`book.transformTarget` `data` event):** Every XHTML, HTML, SVG, and CSS resource is parsed, sanitized via DOM manipulation (never regex-only), and re-serialized before `foliate-js` creates `blob:` URLs.
    2. **Strict per-document CSP injection (`book.transformTarget` `data` event):** Every rendered XHTML and SVG document receives an injected `<meta http-equiv="Content-Security-Policy">` header enforcing `script-src 'none'` and `connect-src 'none'` (SEC-02).
  - Rendered frames must still never permit top-level navigation, form submission, or popups (`allow-top-navigation`, `allow-top-navigation-by-user-activation`, `allow-forms`, `allow-popups` remain forbidden; per-document CSP enforces `frame-src 'none'`, `base-uri 'none'`, `form-action 'none'`, and `object-src 'none'`).
- **No script execution (active content neutralization):** EPUB scripting is disabled by default. The `book.transformTarget` DOM sanitizer must strip `<script>` elements (in HTML, XHTML, and SVG), inline event handler attributes (`on*`), `<object>`, `<embed>`, `<applet>`, `<base>`, and `<meta http-equiv="refresh">`.
- **Safe links only:** Navigation attributes (`href`, `src`, `action`, `formaction`, `xlink:href`) must reject `javascript:`, `vbscript:`, and executable `data:` URIs (such as `data:text/html`). Internal spine/fragment links must be resolved safely inside the archive; external links require explicit user confirmation or open safely outside the book frame without granting opener access (`rel="noopener noreferrer"`).
- **Explicit residual risk & long-term portability:** Because `foliate-js` uses same-origin `blob:` iframes with `allow-same-origin allow-scripts`, a simultaneous bypass of **both** the DOM sanitizer and the per-document `script-src 'none'` CSP would execute code in Katha's origin. Katha mitigates this by enforcing both independent layers on every resource, verifying zero script execution and zero storage access in M1 Playwright E2E tests against hostile EPUB fixtures, and isolating `foliate-js` behind `src/renderer/contract.ts` so Katha can adopt a stronger browser isolation primitive or swap renderers in the future.
- **M0 → M1 contract transition (completed in M1):** `test/security/contract.ts` enforces `FORBIDDEN_SANDBOX_TOKENS` (`allow-top-navigation`, `allow-top-navigation-by-user-activation`, `allow-forms`, `allow-popups`) and `assertSafeIframeSandbox()` validates Katha's defense-in-depth pipeline (requiring a strict per-document CSP whenever `allow-same-origin` or `allow-scripts` is present), backed by live browser Playwright verification in `e2e/epub-security.spec.ts`.

### SEC-02: Strict Content Security Policy and remote resource blocking

Opening or reading an EPUB must generate **zero** remote network requests.

- **Mandatory per-document CSP (injected via `book.transformTarget`):** Every rendered XHTML and SVG document must enforce a strict Content Security Policy injected as `<meta http-equiv="Content-Security-Policy">` via `foliate-js`'s `book.transformTarget` (`data` event) before `blob:` URLs are created, containing at minimum:
  ```text
  default-src 'none';
  script-src 'none';
  connect-src 'none';
  object-src 'none';
  frame-src 'none';
  base-uri 'none';
  form-action 'none';
  img-src blob: data:;
  style-src blob:;
  font-src blob: data:;
  media-src blob:;
  ```
- **No remote subresources:** Both the `book.transformTarget` DOM/CSS sanitizer and the per-document CSP forbid `http://`, `https://`, protocol-relative (`//`), `ws://`, and `wss://` URLs in book subresources: `<img>`, `<link rel="stylesheet">`, `<script>`, `<source>`, `<audio>`, `<video>`, `<iframe>`, SVG `xlink:href`, and CSS `@import` / `url(...)`. Standard XML namespace URIs (`xmlns`, `xmlns:*`) are non-network identifiers and are permitted.
- **Root application CSP (`index.html`, updated in M4 and M5):** `index.html:L8-L11` sets `style-src 'self' blob:`, `frame-src blob:`, and `media-src blob:` to allow sanitized `foliate-js` chapter frames, `blob:` stylesheets (including rewritten inline EPUB styles), and embedded media, and narrows external `connect-src` exclusively to the exact optional BYO-key AI and image provider origins (`connect-src 'self' https://api.anthropic.com https://api.openai.com https://generativelanguage.googleapis.com https://api.stability.ai`, with no wildcards) while keeping `script-src 'self'`, `object-src 'none'`, `base-uri 'self'`, and `form-action 'self'` intact and forbidding `'unsafe-inline'` across all directives (verified by `e2e/privacy.spec.ts` and `src/ai/image-providers.test.ts`). Generated scene illustrations are decoded in the browser and displayed strictly via `blob:` URLs (already permitted by `img-src 'self' blob: data:`). Rendered book frames (`STRICT_EPUB_CSP`) remain locked to `connect-src 'none'`.
- **What is sent where (optional BYO-key endpoints, off by default):**
  - `https://api.anthropic.com` (Settings › AI): when enabled by the reader, sends only chapter text up to the reader's position and rule-based characters/quotations for story analysis; key sent only in the `x-api-key` header.
  - `https://api.openai.com` (Settings › AI › Illustrations, OpenAI): when enabled by the reader, sends only the short spoiler-free scene description built from text up to the reader's position plus style hint and output size (`POST /v1/images/generations`), or a lightweight `GET /v1/models` on "Test key"; key sent only in the `Authorization: Bearer` header.
  - `https://generativelanguage.googleapis.com` (Settings › AI › Illustrations, Google Imagen): when enabled by the reader, sends only the short spoiler-free scene description plus style hint and aspect ratio (`POST /v1beta/models/<model>:predict`), or `GET /v1beta/models` on "Test key"; key sent only in the `x-goog-api-key` header (never in query strings or URLs).
  - `https://api.stability.ai` (Settings › AI › Illustrations, Stability AI): when enabled by the reader, sends only the short spoiler-free scene description plus style hint and aspect ratio (`POST /v2beta/stable-image/generate/{core,ultra}`), or `GET /v1/user/account` on "Test key"; key sent only in the `Authorization: Bearer` header.
  - Never sent to any provider: the EPUB archive/book file, unread text past the reader's current position, or keys in URLs, logs, errors, or exports.

### SEC-03: Archive ingestion limits (ZIP safety)

Before extracting or indexing an EPUB archive—and specifically **before** passing archive bytes to `foliate-js`'s `makeZipLoader` (`view.js`)—Katha's browser-side ZIP pre-validator in `src/renderer/` must validate the ZIP container against hard limits and enforce uncompressed limits against **actual inflated bytes** (never trusting ZIP header fields alone).

| Limit | Constant (`test/security/contract.ts`) | Maximum value |
|---|---|---|
| Total compressed archive size | `ARCHIVE_LIMITS.maxCompressedBytes` | `104_857_600` (100 MiB) |
| Total uncompressed size across all entries | `ARCHIVE_LIMITS.maxUncompressedBytes` | `262_144_000` (250 MiB) |
| Single entry uncompressed size | `ARCHIVE_LIMITS.maxEntryUncompressedBytes` | `52_428_800` (50 MiB) |
| Compression ratio (uncompressed / compressed) | `ARCHIVE_LIMITS.maxCompressionRatio` | `100` (100:1) |
| Total entry count | `ARCHIVE_LIMITS.maxEntryCount` | `5_000` |
| Control XML entry uncompressed size (`META-INF/*.xml`, OPF, `nav`, `ncx`, SMIL media overlays) | `ARCHIVE_LIMITS.maxControlXmlBytes` | `2_097_152` (2 MiB) |
| Container `<rootfile>` count | `ARCHIVE_LIMITS.maxRootfiles` | `16` |
| OPF `<manifest>` `<item>` count | `ARCHIVE_LIMITS.maxManifestItems` | `5_000` |
| OPF `<spine>` `<itemref>` count | `ARCHIVE_LIMITS.maxSpineItems` | `5_000` |

- **Forged header defense**: Decompression must stream or bound output bytes so that an entry whose actual inflated
  size exceeds either its declared header size or the uncompressed limits aborts immediately without exhausting memory.
- **Zero-byte compressed anomaly**: Any entry with `compressedSize === 0` and `uncompressedSize > 0` must be rejected.
- **Unsupported/malformed containers**: Truncated archives, missing End of Central Directory records, out-of-bounds
  offsets, or unsupported compression methods (anything other than `STORE` = 0 or `DEFLATE` = 8) must be rejected.

### SEC-04: Path traversal and entry name validation

Every ZIP entry name (validated by Katha's browser-side ZIP pre-validator before `foliate-js`'s `makeZipLoader` opens the archive) and every internal EPUB reference (`META-INF/container.xml` `full-path`, OPF manifest `href`) must resolve strictly within the archive root.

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
- **Defense-in-depth isolation of book content**: Because M1 renders books via `foliate-js` same-origin `blob:` iframes (`allow-same-origin allow-scripts`), Katha prevents untrusted EPUB content from reading `localStorage`, `sessionStorage`, `IndexedDB`, cookies, or stored API keys through the four-layer pipeline:
  1. Browser-side ZIP pre-validation before `makeZipLoader` (SEC-03, SEC-04).
  2. DOM-based sanitization via `book.transformTarget` stripping all `<script>`, `on*` handlers, active embeds, dangerous URIs, and remote URLs (SEC-01, SEC-02).
  3. Per-document `<meta http-equiv="Content-Security-Policy">` injection enforcing `script-src 'none'` and `connect-src 'none'` (SEC-02).
  4. Root `index.html` CSP preserving `script-src 'self'` and `connect-src 'self' https://api.anthropic.com https://api.openai.com https://generativelanguage.googleapis.com https://api.stability.ai` (with book frames still enforcing `connect-src 'none'`), and no `postMessage` bridge exposing keys or AI requests to rendered book frames.
- **Residual risk**: Because `foliate-js` shares the parent origin for `blob:` frames, a simultaneous bypass of both DOM sanitization and per-document `script-src 'none'` CSP would allow book content to read browser storage (`localStorage`, `IndexedDB`) and stored API keys. This risk is bounded by enforcing both independent layers, verifying storage/key isolation in M1 Playwright E2E tests against hostile EPUBs, and keeping `foliate-js` behind `src/renderer/contract.ts` so Katha can move to opaque-origin isolation if a stronger browser primitive becomes available.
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

Every invariant maps to offline, deterministic fixtures, reusable unit assertions in `test/security/`, and M1 browser-level Playwright verification tests:

| Invariant | Source | Offline fixture (`test/security/fixtures.ts`) | Unit assertion (`test/security/contract.ts`) | M1 Playwright E2E verification | Enforcement milestone |
|---|---|---|---|---|---|
| **SEC-01** Script neutralization & defense-in-depth isolation | Untrusted EPUB threat model | `createInlineScriptEpub()`, `createJavascriptLinkEpub()` | `scanEpubContentForThreats()`, `assertSafeIframeSandbox()` (M0; updated in M1 for defense-in-depth) | Open both fixtures in Katha; assert zero script execution (`__kathaPwned`, `__kathaOnError`, `__kathaSvgPwned` undefined, no dialogs/alerts, sanitized DOM) | M0 fixtures/contract; M1 `book.transformTarget` sanitizer, per-doc CSP & Playwright E2E |
| **SEC-02** Strict CSP & remote resource blocking | `PRODUCT.md` (Private by default) | `createRemoteResourceEpub()` | `scanEpubContentForThreats()`, `assertStrictEpubCsp()` | Open fixture under Playwright offline network guard; assert injected per-doc CSP meta tag and **zero** remote network requests | M0 fixtures/contract; M1 `book.transformTarget` CSP injection, `index.html` CSP & Playwright E2E |
| **SEC-03** Archive ingestion limits | Untrusted ZIP threat model | `createZipBombEpub()`, `createForgedSizeEpub()`, `createExcessiveEntriesEpub()`, `createOversizedOpfEpub()`, `createExcessiveSpineItemsEpub()` | `validateZipArchive()` | Attempt to open each fixture in Katha; assert rejection before `foliate-js` `makeZipLoader` runs | M0 fixtures/contract; M1 browser-side ZIP pre-validator |
| **SEC-04** Path traversal & entry names | Untrusted ZIP threat model | `createPathTraversalEpub()`, `createAbsolutePathEpub()`, `createBackslashTraversalEpub()`, `createDuplicateEntryEpub()` | `validateZipArchive()` | Attempt to open each fixture in Katha; assert rejection before `foliate-js` `makeZipLoader` runs | M0 fixtures/contract; M1 browser-side ZIP pre-validator |
| **SEC-05** Browser-only API key isolation | `PRODUCT.md` (Private by default, reader's own) | `createInlineScriptEpub()`, `createJavascriptLinkEpub()`, `createRemoteResourceEpub()`, synthetic key isolation cases in `test/security/contract.test.ts` | `assertSafeIframeSandbox()` (M0), `assertKeyNotLeaked()` | Seed sentinel API keys in `localStorage` and `IndexedDB`, open all three hostile EPUB fixtures, and assert zero script execution, zero remote requests, and zero read/mutation/exfiltration of browser storage or sentinel keys | M0 contract; M1 defense-in-depth Playwright E2E; M4 AI settings/client |
| **SEC-06** Prefix-only AI prompts | `PRODUCT.md` (No spoilers) | Prefix/suffix boundary test cases in `test/security/contract.test.ts` | `assertPrefixOnlyPrompt()`, `assertPrefixInvariance()` | M4 E2E verifying AI requests never transmit text past `readingPosition` | M0 contract; M4 AI prompt builder |

### M1 Playwright verification requirements

Before M1 EPUB rendering is considered complete, Playwright E2E tests must load the hostile EPUB fixtures from `test/security/fixtures.ts` (`createInlineScriptEpub()`, `createJavascriptLinkEpub()`, and `createRemoteResourceEpub()`) through the real `foliate-js` adapter in a built browser context and assert all three properties:

1. **Zero script execution (SEC-01):**
   - Opening `createInlineScriptEpub()` and `createJavascriptLinkEpub()` (including clicking sanitized links/buttons inside the rendered chapter) executes zero inline `<script>`, SVG `<script>`, `on*` event handler, or `javascript:` URI payloads.
   - Sentinel globals (`window.__kathaPwned`, `window.__kathaOnError`, `window.__kathaSvgPwned`) remain `undefined` in both the rendered `<iframe>` and the parent window, no `dialog` events (`alert`/`confirm`/`prompt`) fire, and no `<script>` or `on*` attributes survive in the rendered `iframe.contentDocument`.
2. **Zero remote network requests (SEC-02):**
   - Opening `createRemoteResourceEpub()` (as well as `createInlineScriptEpub()` and `createJavascriptLinkEpub()`) under Playwright's offline network guard produces **zero** blocked or external requests (`http://`, `https://`, `ws://`, `wss://`).
   - Every rendered chapter `iframe.contentDocument` contains the injected `<meta http-equiv="Content-Security-Policy">` matching `assertStrictEpubCsp()`.
3. **Zero access to browser storage or API keys (SEC-05):**
   - Before opening `createInlineScriptEpub()`, `createJavascriptLinkEpub()`, and `createRemoteResourceEpub()`, the test seeds a sentinel API key into both `localStorage` and `IndexedDB`.
   - After rendering and interacting with each hostile book, the test asserts that the sentinel API key is unchanged in storage, never appears in the rendered book DOM, console output, or `postMessage` traffic (`assertKeyNotLeaked()`), and triggers zero outbound network attempts.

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
