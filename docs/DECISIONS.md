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

Adopt **`johnfactotum/foliate-js`** as Katha's EPUB rendering engine, isolated behind a thin, Katha-owned TypeScript renderer adapter in `src/renderer/`.

`foliate-js` is **not** installed in this M0 decision PR (`package.json` keeps zero runtime dependencies); installation and concrete adapter integration are deferred to M1. This PR establishes the decision record and the minimal adapter contract in `src/renderer/contract.ts`.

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

### Consequences and Adapter Boundary Rules

1. **Strict isolation inside `src/renderer/`:**
   - Only the concrete adapter implementation inside `src/renderer/` (to be added in M1) may import `foliate-js`.
   - Application UI, IndexedDB storage, read-aloud, and story-analysis modules depend exclusively on the Katha-owned types in `src/renderer/contract.ts`.
2. **Katha-owned responsibilities at the boundary:**
   - **Accessibility & keyboard navigation:** Katha owns outer landmarks, focus management, keyboard shortcuts, theme contrast tokens, and `axe-core` compliance; the adapter must forward and normalize keyboard/focus events across rendered frames.
   - **No-spoiler prefix extraction:** The adapter exposes `readPrefixText(upTo?)` backed by Katha's `extractPrefixText` invariant so that appending text after the reader's current position can never alter previously extracted prefix text.
   - **Position stability:** Reading positions are represented via Katha's `BookPosition` (section index, character offset, and optional CFI) so persistence and restoration remain decoupled from engine-specific formats.
3. **Engine portability:**
   - If `foliate-js` ever becomes unmaintained or fails a future requirement, Katha can replace it by implementing `BookRenderer` and `BookSession` with another engine (or a custom renderer) without rewriting UI, accessibility, read-aloud, or story-analysis code.
4. **Deferred integration:**
   - Installing `foliate-js` and implementing the M1 concrete adapter happen in M1, keeping M0 minimal and `package.json` free of runtime dependencies until needed.
