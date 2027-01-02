# Vendored `foliate-js` Provenance

- **Upstream repository:** `https://github.com/johnfactotum/foliate-js`
- **Pinned commit SHA:** `78914aef4466eb960965702401634c2cb348e9b1`
- **License:** MIT (`LICENSE` in this directory)
  - Bundled `vendor/zip.js` (`@zip.js/zip.js` `2.8.22`, `https://github.com/gildas-lormeau/zip.js`, tag `v2.8.22`, by Gildas Lormeau): BSD-3-Clause, with embedded SJCL crypto code under BSD-2-Clause (`vendor/LICENSE`, approved under `CLAUDE.md`)
- **Architectural reference:** `docs/DECISIONS.md` (ADR 001), `docs/SECURITY.md`

## Vendored Files (EPUB subset)

- `LICENSE` — Upstream MIT license
- `epub.js` — EPUB 2/3 OCF, OPF, NCX, Nav, resource loader, and `transformTarget`
- `epubcfi.js` — EPUB CFI parser/serializer
- `paginator.js` — Reflowable paginated/scrolled custom element (`foliate-paginator`)
- `fixed-layout.js` — Fixed-layout spread custom element (`foliate-fxl`)
- `progress.js` — Section and TOC progress helpers
- `overlayer.js` — Range overlay helper
- `text-walker.js` — DOM text walker helper
- `vendor/LICENSE` — Upstream BSD-3-Clause license for `@zip.js/zip.js` `2.8.22` and BSD-2-Clause notice for embedded SJCL crypto code
- `vendor/zip.js` — Browser ZIP reader used by `makeZipLoader`
- `epub.d.ts`, `fixed-layout.d.ts`, `paginator.d.ts`, `vendor/zip.d.ts` — Katha-authored TypeScript module declarations (not from upstream)

## Local Patches

1. `paginator.js`: Converted the shadow-root inline `<style>` tag in `Paginator.constructor()` to a `CSSStyleSheet` attached via `this.#root.adoptedStyleSheets = [sheet]` (matching upstream `fixed-layout.js:L49-L50`) so Katha's strict root `style-src 'self'` CSP produces zero violations.
2. `paginator.js`: Set a default `title="Book content"` attribute on `View`'s `#iframe` and added `View.setTitle()` / `Paginator.setFrameTitle()` (persisting `#frameTitle` across `#createView()` calls) so the chapter iframe inside the closed shadow root always exposes a descriptive accessible name (WCAG 4.1.2).
3. `paginator.js`: Added `tabindex="-1"` on the shadow-root `#container` to prevent Chromium's Keyboard Focusable Scrollers from inserting an unstyled duplicate tab stop or dropping focus to `BODY` in link-free chapters, and added `Paginator.scrollContent()` to scroll `#container` along the active writing-mode axis in scrolled flow mode while honoring `prefers-reduced-motion` without triggering automatic chapter turns or the 100ms `#locked` delay (WCAG 2.1.1).
4. `epub.js`: Added OPF manifest `fallback` attribute parsing and cycle-safe `Resources.resolveFallback(item, isSupported)` item-predicate resolution for non-core or `properties="scripted"` spine items in `EPUB.init()` (falling back to non-scripted core spine items when scripting is disabled, or returning `rawItem` when no non-scripted fallback exists) and unsupported subresources in `Loader.loadItem()` (including `image/jxl` in `SUPPORTED_RESOURCE_MEDIA_TYPES`); replaced the silent `text/html` downgrade on `DOMParser` `parsererror` in `Loader.loadReplaced()` with a thrown `Error` so malformed XHTML is reported rather than silently repaired.
5. `paginator.js`: Removed the `.catch()` in `Paginator.#goTo()` that swallowed `section.load()` rejections into `{}` so malformed XHTML and section-load failures propagate to callers and surface in `#error-region` without corrupting `#index`.
6. `fixed-layout.js`: Set a default `title="Book content"` attribute on each `iframe` in `FixedLayout.#createFrame()` and added `FixedLayout.setFrameTitle()` (persisting `#frameTitle` and updating active and in-flight shadow-root iframes) so fixed-layout chapter iframes inside the closed shadow root always expose a descriptive accessible name (WCAG 4.1.2).
7. `paginator.js`: Fixed scrolled-mode race conditions where `Paginator.scrollContent()` could be a no-op if called before `ResizeObserver` expanded a view initially opened while hidden, or could be snapped back to `0` by async `ResizeObserver`/`fonts.ready` `#scrollToAnchor()` calls because `#justAnchored` was armed even when `#scrollTo()` did not move the scroll position and `#pendingScrollTarget` was not tracked across in-flight scrolls.
8. `fixed-layout.js`: Updated `parseViewport()` and `getViewport()` to use first-wins key resolution instead of `Object.fromEntries()` and allow optional whitespace around `=` (fixing repeated viewport keys per EPUB 3.3 FXL ICB rules); updated `FixedLayout.#createFrame()` and `FixedLayout.#render()` to preserve symbolic `device-width` and `device-height` tokens and resolve them dynamically from `this.getBoundingClientRect()` so `ResizeObserver` updates frame geometry smoothly on viewport resize.
9. `paginator.js`: Tracked `#loaded` on `View` and guarded `setStylesImportant()`, `View.render()`, `View.setImageSize()`, `View.expand()`, `View.destroy()`, `Paginator.render()`, `Paginator.#mediaQueryListener`, and `Paginator.setStyles()` async callbacks against unloaded views or `null` `document`, `documentElement`, or `body` so `ResizeObserver` or async font/media/style callbacks firing while an XHTML chapter iframe is mid-load or detached do not throw `TypeError: Cannot destructure property 'style' of ... as it is null` or render an unloaded iframe.
10. `epub.js`: Replaced the backtracking XML processing instruction `href` regex and `srcset` attribute regex in `Loader.loadReplaced()` with single-pass O(N) linear scanners (`scanXmlPiHrefs` / `replaceXmlPiHrefs` enforcing ASCII whitespace token boundaries, case-sensitive standalone `href`, and matching quote delimiters; `scanSrcsetUrls` / `replaceSrcsetUrls` mirroring the WHATWG HTML 4.8.4.2.1 three-state descriptor tokenizer while preserving surrounding whitespace, commas, and descriptors) to prevent pre-sanitization ReDoS and `data-href` false matches.
11. `epub.js`: Added a `#pending` in-flight load map in `Loader.loadItem()` (skipping `#pending` for circular `parents.includes(href)` loads, clearing entries in `finally`, falling through if an entry is evicted before a waiter resumes, and clearing `#pending` alongside `#cache` in `Loader.destroy()`) so concurrent loads of shared resources reuse one promise and one `blob:` URL without leaking URLs or resetting `#refCount`; fixed `Loader.ref()` to increment `#refCount` directly when `parent === undefined` without writing `undefined` into `#children` so repeated top-level loads maintain accurate reference counts.
12. `epub.js`: Replaced the unbounded recursive `hasNavMediaDescendant()` and `collectNavNodeText()` NAV label helpers with explicit iterative stacks bounded by `maxDepth` and `maxNodes` aligned with `NAV_LIMITS` (threaded from `parseNav()` through `getNavLabel()`), preventing `RangeError: Maximum call stack size exceeded` on deeply nested elements inside depth-1 NAV anchors.
13. `paginator.js`: Reduced open-book Total Blocking Time and forced reflows by (a) returning a boolean from `View.render()` so `Paginator.render()` does not call `#scrollToAnchor()` a second time when `View.expand()` already invoked `onExpand()`, (b) deduplicating no-op `ResizeObserver` `Paginator.render(false)` passes via `#lastRenderKey` (reset in `#createView()` and `attributeChangedCallback()`), (c) suppressing the premature `onExpand` `#scrollToAnchor()` during `View.load()` inside `#display()`, removing the redundant `display: none` -> `block` toggle in `View.load()`, and yielding one macrotask between `view.load()` and overlayer/anchor relocation, (d) short-circuiting `#getVisibleRange()` to `makeRange(doc, doc.body, 0, 0)` when `this.size <= 0` (hidden container), avoiding `this.viewSize` when `anchor === 0` in scrolled mode, and deferring no-op `reason === 'anchor'` `#afterScroll()` dispatches (cancelled on newer scroll/`#display()`/`destroy()`) to a macrotask, and (e) batching `getComputedStyle()` reads before `setStylesImportant()` writes in `View.setImageSize()`.

## Adapter Isolation

Per `docs/DECISIONS.md` (ADR 001), only modules inside `src/renderer/` may import from `src/renderer/vendor/foliate-js/`. All other application code depends exclusively on `src/renderer/contract.ts`.
