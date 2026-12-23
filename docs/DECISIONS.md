# Architectural Decisions

This document records Katha's significant architectural decisions in chronological order.

---

## ADR 001: Adopt `foliate-js` behind a thin Katha renderer adapter

- **Status:** Accepted
- **Date:** 2026-12-18
- **Milestone:** M0 (Foundations) — [`ROADMAP.md`](../ROADMAP.md)

### Context

Katha is a server-free, browser-only e-book reader and installable PWA ([`CLAUDE.md`](../CLAUDE.md), [`PRODUCT.md`](../PRODUCT.md)). Before starting Milestone M1 (opening and reading EPUB books), M2 (accessibility and read-aloud), and M3 (no-spoiler character analysis), we must choose an EPUB rendering foundation that meets three non-negotiable constraints:

1. **Product and test-suite targets ([`PRODUCT.md`](../PRODUCT.md), [`docs/TEST_SUITES.md`](TEST_SUITES.md)):**
   - Render valid EPUB 2 and EPUB 3 books: reflowable and fixed layout, paginated and scrolled modes, right-to-left (RTL) and vertical text, footnotes, tables, images, SVG, MathML, and embedded fonts.
   - Pass at least 60% of automated W3C EPUB 3 reading-system tests (211 tests) in M1.
   - Pass at least 80% of DAISY / epubtest.org accessibility test book criteria with zero `axe-core` violations across themes (WCAG 2.2 AA floor) in M2.
   - Support read-aloud with sentence and word highlighting across chapters, and strict no-spoiler text extraction limited to the prefix before the reader's current position.
2. **Runtime and dependency policy ([`CLAUDE.md`](../CLAUDE.md)):**
   - Everything runs in the browser with no server.
   - Every third-party dependency must be actively maintained and licensed under MIT, Apache 2.0, BSD, or ISC.
3. **Long-term portability:**
   - Katha's UI, accessibility layer, read-aloud engine, and no-spoiler story analysis must not couple directly to a third-party engine's internal APIs.

### Decision

Adopt **`johnfactotum/foliate-js`** (pinned to a specific commit SHA, e.g. `78914aef4466eb960965702401634c2cb348e9b1`, or vendored as an audited snapshot) as Katha's EPUB rendering engine, isolated behind a thin, Katha-owned TypeScript renderer adapter in `src/renderer/`.

`foliate-js` is vendored in M1 as an audited EPUB snapshot at pinned commit `78914aef4466eb960965702401634c2cb348e9b1` inside `src/renderer/vendor/foliate-js/` (`package.json` keeps zero runtime dependencies), behind the concrete `FoliateBookRenderer` adapter (`src/renderer/foliate-adapter.ts`) and public boundary (`src/renderer/index.ts`), with the four-layer defense-in-depth security pipeline (`src/renderer/zip-validator.ts`, `src/renderer/sanitizer.ts`, and `index.html`) reconciled with [`docs/SECURITY.md`](SECURITY.md).

### Candidates Evaluated

| Candidate | License | Actively Maintained | Browser-Only (No Server) | W3C EPUB 3 & DAISY Readiness | Read-Aloud & No-Spoiler Prefix Fit | Verdict |
|---|---|---|---|---|---|---|
| **`johnfactotum/foliate-js`** | MIT | Yes | Yes (reads local EPUBs in-browser) | High: modern EPUB 2/3, reflowable & fixed layout, RTL/vertical, CFI, footnotes, SVG/MathML, embedded fonts | Strong: exposes rendered DOM, CFI navigation, search/range APIs, and annotation hooks for highlighting and prefix slicing | **Selected** (behind adapter) |
| **Custom browser-native renderer** | MIT (Katha-owned) | Owned by Katha | Yes | Low initially: re-implementing ZIP/OCF, OPF 2/3, NCX/Nav, CFI, CSS pagination, fixed-layout spreads, and RTL/vertical layout delays M1–M2 substantially | Complete control, but months of engine work before reaching >= 60% W3C and >= 80% DAISY targets | Rejected (too slow to reach compliance) |
| **`futurepress/epub.js`** | BSD-2-Clause | **No** (see `futurepress/epub.js` issue #1406) | Yes | Moderate for older EPUBs, with unresolved EPUB 3 and modern browser layout issues | CFI and section hooks exist, but unmaintained internals create ongoing risk | Rejected (fails active maintenance rule) |
| **`readium/web`** | BSD-3-Clause | Yes | **Partial / Friction** (expects a Readium Web Publication Manifest, typically served by a server or Readium CLI) | High when paired with a Readium streamer/manifest server | Good navigation primitives, but adopting it in a server-free PWA requires building and maintaining a client-side EPUB-to-RWPM packager/streamer | Rejected (poor fit for server-free PWA) |

#### License and maintenance verification (`CLAUDE.md`)

- **`foliate-js`**: MIT license (approved), actively maintained, pure browser ES modules with no server dependency. **Passes all `CLAUDE.md` checks.**
- **Custom renderer**: Owned by Katha (MIT), browser-only, no external dependency risk, but duplicates substantial standards work that `foliate-js` already solves.
- **`epub.js`**: BSD-2-Clause (approved license), browser-only, but **fails** the active-maintenance requirement; community maintenance concerns and stalled releases are documented in `futurepress/epub.js` issue #1406.
- **`readium/web`**: BSD-3-Clause (approved license) and actively maintained, but its architecture centers on a Readium Web Publication Manifest (RWPM) typically served over HTTP by a server or the Readium CLI. Supporting local `.epub` files in a server-free browser PWA would require building a custom in-browser streamer/manifest layer, adding significant complexity before M1 can start.

### How `foliate-js` Satisfies Product and Test-Suite Requirements

- **EPUB 2 & EPUB 3 fidelity (`PRODUCT.md`, W3C 211 tests):** `foliate-js` parses OCF/OPF/NCX/EPUB 3 Navigation Documents directly in the browser and renders both reflowable and fixed-layout publications in paginated or scrolled views, providing a fast path to the M1 target (>= 60% automated W3C EPUB 3 pass rate).
- **International typography and rich content:** Renders browser-native HTML/CSS/SVG/MathML inside managed document frames, preserving embedded `@font-face` fonts, tables, images, RTL (`dir="rtl"`), vertical writing modes (`writing-mode: vertical-rl`), and EPUB 3 `epub:type="noteref"` / footnote semantics for pop-up display.
- **Accessibility (WCAG 2.2 AA and DAISY / epubtest.org):** Because `foliate-js` renders real semantic HTML into DOM documents rather than `<canvas>` bitmaps, headings, lists, tables, `alt` text, `lang` attributes, and page-list navigation remain exposed to assistive technologies and testable via Playwright's accessibility tree and `axe-core` (supporting the M2 target of >= 80% DAISY pass rate and zero axe violations).
- **Read-aloud sentence and word highlighting:** `foliate-js` exposes section DOM documents, CFI locators, and annotation/overlayer APIs, allowing Katha to map Web Speech API (or EPUB Media Overlays) utterance boundaries to DOM `Range` highlights across chapters.
- **No-spoiler prefix extraction:** `foliate-js` exposes ordered spine sections and CFI/DOM positions so Katha's adapter can extract plain text strictly for sections prior to the active section plus the text up to the reader's current offset in the active section—never exposing later text to M3–M5 analysis.

### Security Architecture and Defense-in-Depth Pipeline

#### Upstream `foliate-js` Iframe Behavior

At pinned commit `78914aef4466eb960965702401634c2cb348e9b1`, both of `foliate-js`'s built-in renderers—`paginator.js:L242-L251` (reflowable content) and `fixed-layout.js:L84-L93` (fixed-layout spreads)—render EPUB resources into same-origin `blob:` `<iframe>` elements configured with `sandbox="allow-same-origin allow-scripts"` and directly read and manipulate `iframe.contentDocument`.

As upstream `foliate-js` explicitly warns in its `README.md` Security section, `blob:` URLs inherit the parent application's origin and combining `allow-same-origin` with `allow-scripts` renders the HTML `iframe` sandbox attribute ineffective as a standalone security boundary. Because Katha treats every EPUB archive as untrusted input ([`docs/SECURITY.md`](SECURITY.md)), Katha cannot rely on `iframe` sandboxing alone and instead enforces a four-layer defense-in-depth security pipeline in M1 before any EPUB content is rendered.

#### Four-Layer M1 Security Pipeline

1. **Layer 1 — Browser-side ZIP pre-validation (before `makeZipLoader`):**
   - Before passing raw archive bytes to `foliate-js`'s `makeZipLoader` (`view.js`), Katha's ingestion layer in `src/renderer/` validates the entire ZIP container in the browser against **SEC-03** (`ARCHIVE_LIMITS`: max compressed size, max total/per-entry uncompressed size enforced on actual inflated bytes via bounded decompression, max compression ratio, max entry count, forged header defense, and supported compression methods) and **SEC-04** (rejecting empty names, `..` traversal segments, absolute paths, Windows drive prefixes, backslashes, control characters, and duplicate normalized entry paths).
   - Archives failing any SEC-03 or SEC-04 check are rejected before `foliate-js` opens or extracts them.

2. **Layer 2 — DOM-based XHTML, SVG, and CSS sanitization (via `book.transformTarget`):**
   - Katha hooks into `foliate-js`'s `book.transformTarget` (`data` event) to sanitize every XHTML, HTML, SVG, and CSS resource **before** `foliate-js` creates `blob:` URLs.
   - Using DOM-based parsing and serialization (never regex-only filtering), the sanitizer strips `<script>` elements (in HTML, XHTML, and SVG), inline `on*` event handler attributes, `<object>`, `<embed>`, `<applet>`, `<base>`, `<meta http-equiv="refresh">`, dangerous URI schemes (`javascript:`, `vbscript:`, and executable `data:` URIs such as `data:text/html`), and all remote subresource URLs (`http://`, `https://`, protocol-relative `//`, `ws://`, `wss://` across HTML/SVG resource attributes and CSS `@import` / `url(...)`). Standard XML namespace declarations (`xmlns`, `xmlns:*`) are preserved.

3. **Layer 3 — Per-document CSP injection (via `book.transformTarget`):**
   - Within the same `book.transformTarget` (`data` event) pipeline, Katha injects a `<meta http-equiv="Content-Security-Policy">` element into every rendered XHTML and SVG document (before `blob:` URL creation) enforcing the **SEC-02** policy:
     ```text
     default-src 'none'; script-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; img-src blob: data:; style-src 'unsafe-inline' blob:; font-src blob: data:; media-src blob:
     ```
   - This enforces `script-src 'none'` and `connect-src 'none'` directly inside the browser engine even though `foliate-js` sets `allow-scripts` on the `<iframe>` element.

4. **Layer 4 — Root application CSP (`index.html`, implemented in M1):**
   - `index.html:L7-L10` includes `frame-src blob:` and `media-src blob:` so `foliate-js` can mount sanitized `blob:` chapter frames and embedded book media, while keeping `script-src 'self'`, `style-src 'self'`, `connect-src 'self'`, `object-src 'none'`, `base-uri 'self'`, and `form-action 'self'` completely intact (verified by `e2e/privacy.spec.ts`).

#### Residual Risk and Mitigation

- **Residual risk:** Because `foliate-js` renders `blob:` documents with `sandbox="allow-same-origin allow-scripts"`, a simultaneous bypass of **both** Layer 2 (DOM-based sanitization) and Layer 3 (per-document `script-src 'none'` CSP) would allow untrusted EPUB script execution in Katha's origin, exposing browser storage (`localStorage`, `sessionStorage`, `IndexedDB`, and M4 AI API keys).
- **Mitigation and verification:** Both independent layers (DOM sanitization and browser-enforced `script-src 'none'` + `connect-src 'none'` CSP) must hold on every rendered document, backed by automated M1 Playwright E2E tests against hostile EPUB fixtures (defined in [`docs/SECURITY.md`](SECURITY.md)). Keeping `foliate-js` strictly isolated behind `src/renderer/contract.ts` ensures Katha can adopt a stronger browser isolation primitive or swap rendering engines later without rewriting the application.

### Consequences and Adapter Boundary Rules

1. **Strict isolation inside `src/renderer/`:**
   - Only the concrete adapter implementation inside `src/renderer/` (to be added in M1) may import `foliate-js` (pinned by commit SHA or vendored).
   - Application UI, IndexedDB storage, read-aloud, and story-analysis modules depend exclusively on the Katha-owned types in `src/renderer/contract.ts`.
2. **Katha-owned responsibilities at the boundary:**
   - **Security pipeline:** Katha owns browser-side ZIP pre-validation (SEC-03/SEC-04), `book.transformTarget` DOM sanitization (SEC-01/SEC-02), and per-document CSP injection (SEC-02) inside `src/renderer/`, verified by both unit tests and M1 Playwright isolation tests.
   - **Accessibility & keyboard navigation:** Katha owns outer landmarks, focus management, keyboard shortcuts, theme contrast tokens, and `axe-core` compliance; the adapter must forward and normalize keyboard/focus events across rendered frames.
   - **No-spoiler prefix extraction:** The adapter exposes `readPrefixText(upTo?)` backed by Katha's `extractPrefixText` invariant so that appending text after the reader's current position can never alter previously extracted prefix text.
   - **Position stability:** Reading positions are represented via Katha's `BookPosition` (section index, character offset, and optional CFI) so persistence and restoration remain decoupled from engine-specific formats.
3. **Engine portability:**
   - If `foliate-js` ever becomes unmaintained, fails a future requirement, or a stronger browser isolation primitive becomes available (e.g., an opaque-origin rendering model that preserves full EPUB 3 and accessibility fidelity), Katha can replace it by implementing `BookRenderer` and `BookSession` with another engine (or a custom renderer) without rewriting UI, accessibility, read-aloud, or story-analysis code.
4. **M1 integration status:**
   - The audited `foliate-js` snapshot (`src/renderer/vendor/foliate-js/`), `FoliateBookRenderer` adapter (`src/renderer/foliate-adapter.ts`), browser-side ZIP pre-validator (`src/renderer/zip-validator.ts`), DOM/CSS sanitizer & per-document CSP injector (`src/renderer/sanitizer.ts`), IndexedDB library store (`src/storage/library-db.ts`), `index.html` root CSP update, and `test/security/contract.ts` defense-in-depth assertions are implemented in M1 while keeping `package.json` free of runtime npm dependencies.
