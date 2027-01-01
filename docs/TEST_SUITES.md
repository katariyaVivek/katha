# Outside test suites

Katha's quality is measured by suites written by others, so "better" is a number, not an opinion. Suites are
downloaded at a pinned commit into `.suites/` (git-ignored) by `npm run suites:fetch`; they are never copied into this
repository. Scores go to `scores/latest.json`; `scores/baseline.json` on `main` holds the best scores so far, and CI
fails any change that lowers one (`npm run scores:check`).

| Suite | Source | License | Measures | Score |
|---|---|---|---|---|
| W3C EPUB 3 reading-system tests | github.com/w3c/epub-tests (`tests/`, 211 tests) | W3C Software and Document License | That books render as the EPUB 3.3 spec requires | `w3c.passRate`: passing automated checks ÷ tests with an automated check, and `w3c.covered`: tests with an automated check ÷ all tests |
| DAISY accessibility test books (used by epubtest.org) | github.com/daisy/epub-accessibility-tests (`content/`) | see the repository | Screen-reader, read-aloud, navigation and semantics support | `daisy.passRate`, `daisy.covered`, as above |
| Project Dialogism Novel Corpus (PDNC) | github.com/Priya22/project-dialogism-novel-corpus (`data/`, 28 novels) | CC BY 4.0 | Who speaks each quotation; the characters of each novel; speaker-addressee relationship pairs | `pdnc.speakerAccuracy` (overall and per novel), `pdnc.characterRecall`, `pdnc.characterPrecision`, `pdnc.characterF1`, `pdnc.mapEdgeAgreement` |
| LitBank | github.com/dbamman/litbank | CC BY 4.0 | Character mentions and coreference in 100 novels | `litbank.entityF1` (from M3 on, optional) |
| axe-core | npm `@axe-core/playwright` | MPL 2.0 | Accessibility violations and scan coverage per screen | `axe.violations` (lower is better), `axe.scans` (higher is better) |

## Suite manifest (`scripts/suites.json`)

`scripts/suites.json` lists every outside suite fetched by `npm run suites:fetch` (`scripts/suites-fetch.mjs`). It must
be a non-empty plain JSON object mapping each suite directory name to its repository URL and pinned commit SHA:

```json
{
  "w3c-epub-tests": {
    "repo": "https://github.com/w3c/epub-tests",
    "commit": "a5cbe27869c1dcf5c93f28852d89f735a38e14c7"
  }
}
```

- **Suite names** must match `^[A-Za-z0-9][A-Za-z0-9._-]*$` with no `..`, path separators, whitespace, or control
  characters so checkouts stay strictly inside `.suites/`.
- **`repo`** must be an `https://` URL in CLI mode.
- **`commit`** must be an exact 40-character lowercase hexadecimal Git SHA.
- `npm run suites:fetch` initializes `.suites/<name>/`, skips suites already at their pinned commit, recovers cleanly
  if an earlier fetch left an empty `.git` directory, performs a shallow fetch (`--depth 1`) and forced checkout of
  `FETCH_HEAD`, and verifies that `HEAD` matches the pinned SHA. `.suites/` is git-ignored and never committed.

## Score files (`.scores/*.json`, `scores/latest.json`, `scores/baseline.json`)

Each suite runner writes its metrics to a JSON file in `.scores/*.json` (git-ignored). Every score file is validated by
`scripts/score-schema.mjs` and must be a plain JSON object mapping metric names to finite numeric values and directions:

```json
{
  "axe.violations": {
    "value": 0,
    "better": "lower"
  },
  "axe.scans": {
    "value": 116,
    "better": "higher"
  }
}
```

- **`value`** must be a finite JSON number.
- **`better`** must be `"higher"` or `"lower"`.
- `npm run scores` (`scripts/scores.mjs`) validates every `.scores/*.json` file in sorted filename order, rejects
  duplicate metric keys across files, and writes the merged map to `scores/latest.json` (git-ignored).
- `npm run scores:check` (`scripts/check-scores.mjs`) compares `scores/latest.json` against `scores/baseline.json` and
  fails if any baseline metric is missing, changes direction, or regresses. In pull-request CI, `--base-ref` also
  verifies that `scores/baseline.json` did not remove metrics, flip directions, or lower scores relative to the base
  branch unless `--allow-baseline-drop` is explicitly enabled.

## How to compare with other readers

`epub-tests/reports/*.json` holds the W3C results of Apple Books, Google Play Books, Kobo, Thorium and others. Report
Katha's pass rate next to theirs in [`docs/SCORES.md`](SCORES.md) whenever `w3c.passRate` changes (`npm run scores:w3c:report`).

## Automated W3C EPUB 3 check inventory (`scripts/w3c-checks.mjs`)

`npm run scores:w3c` (`scripts/w3c-run.mjs`) rebuilds `dist/` before starting `vite preview` (pass `--skip-build` to reuse an existing `dist/index.html`, as CI does immediately after `npm run e2e`), packages each covered test directory under `.suites/w3c-epub-tests/tests/<id>`
in memory (`mimetype` stored uncompressed first, remaining files deflated), opens it in Katha through headless Chromium with
loopback-only networking (blocking service workers and non-loopback HTTP/WebSocket traffic, and failing any check that triggers blocked outbound requests), and evaluates the explicit per-test assertion registered in `scripts/w3c-checks.mjs`. The three
`xx-*` template directories (`xx-epub-template`, `xx-lay-pp-template`, `xx-lay-roll-template`) are excluded from the total
denominator, leaving **206** non-template W3C tests at pinned commit `a5cbe27869c1dcf5c93f28852d89f735a38e14c7`. Every non-template test not listed below is recorded as `not_covered` and never counted as passed. For example,
`pub-external-links_consent` (`mailto:` handoff) remains `not_covered` because headless Chromium cannot launch or
observe an OS email client; Katha's `#external-link-dialog` consent gating for `mailto:` links is covered in
`e2e/external-links.spec.ts`.

| W3C Test ID | Group | Automated Check Verifies |
|---|---|---|
| `cnt-xhtml-support` | `cnt` | Verifies an XHTML spine content document renders its expected body text inside the chapter frame. |
| `cnt-svg-embedded` | `cnt` | Verifies an inline `<svg>` embedded in an XHTML document renders its `.fil0` `<path>` graphics with non-zero geometry, red fill, and visible painted pixels. |
| `cnt-svg-support` | `cnt` | Verifies a standalone SVG spine content document (`content_001.svg`) renders an `<svg>` (either as document root or inside a SEC-02 CSP XHTML wrapper) with graphics elements and non-zero dimensions. |
| `cnt-svg-css` | `cnt` | Verifies CSS rules inside a standalone SVG spine document apply computed fill/stroke styles to `.fil0`. |
| `cnt-svg-css-inclusion` | `cnt` | Verifies XHTML `<style>` CSS rules apply to an inline `<svg>` element (`.fil0` receives `#star` fill and green stroke). |
| `cnt-svg-css-reference` | `cnt` | Verifies an `<img src="img/001.svg">` referenced SVG renders solid green on canvas and remains isolated from host XHTML `.fil0` CSS rules. |
| `cnt-mathml-support` | `cnt` | Verifies Presentation MathML `<math>` and `<msup>` render with superscript `<mn>` raised above base `<mi>`. |
| `cnt-css-fonts_ot` | `cnt` | Verifies OpenType (`.otf`) `@font-face` loads via `document.fonts` and applies to `.font-opentype`. |
| `cnt-css-fonts_tt` | `cnt` | Verifies TrueType (`.ttf`) `@font-face` loads via `document.fonts` and applies to `.font-truetype`. |
| `cnt-css-fonts_woff` | `cnt` | Verifies WOFF (`.woff`) `@font-face` loads via `document.fonts` and applies to `.font-woff`. |
| `cnt-css-fonts_woff2` | `cnt` | Verifies WOFF2 (`.woff2`) `@font-face` loads via `document.fonts` and applies to `.font-woff2`. |
| `css-epub-line-break` | `css` | Verifies `-epub-line-break` (`auto`, `loose`, `normal`, `strict`) updates line breaks around `々` and `ぁ` with zero horizontal viewport overflow. |
| `css-epub-text-align-last` | `css` | Verifies `-epub-text-align-last` (`auto`, `start`, `end`, `left`, `right`, `center`, `justify`) via last-line bounding box geometry against its container. |
| `css-epub-text-combine-horizontal` | `css` | Verifies `-epub-text-combine-horizontal` and legacy `-epub-text-combine` render combined digit pairs horizontally within a single vertical character advance. |
| `css-epub-text-emphasis` | `css` | Verifies `-epub-text-emphasis-style`, `-color`, and `-position` paint visible emphasis marks, blue color, and under/left/right placement via screenshot comparison against property-off references. |
| `css-epub-text-orientation` | `css` | Verifies `-epub-text-orientation` (`mixed`, `upright`, `sideways`, `sideways-right`) via vertical-rl Range geometry and screenshot comparison against `mixed`. |
| `css-epub-text-underline-position` | `css` | Verifies `-epub-text-underline-position` (`auto`, `under`, `under left`, `under right`) alters rendered underline placement across horizontal and vertical sections via screenshot comparison. |
| `css-epub-text-transform` | `css` | Verifies `text-transform: -epub-fullwidth` renders Latin characters (`123456abcdef`) with full-width character advance in vertical mode. |
| `css-epub-word-break` | `css` | Verifies `-epub-word-break` (`normal`, `keep-all`, `break-all`) via rendered line-wrap counts and mid-word break positions. |
| `css-epub-writing-mode` | `css` | Verifies `-epub-writing-mode` (`horizontal-tb`, `vertical-rl`, `vertical-lr`) via inline character progression and column/block progression across all 3 sections. |
| `nav-access` | `nav` | Verifies opening `#toc-panel` exposes the single TOC link (`Test passes if you can see this link`). |
| `nav-activation` | `nav` | Verifies clicking `Click to access 2nd content document` in `#toc-list` navigates to `content_002.xhtml`. |
| `nav-non-text_img` | `nav` | Verifies an image-only TOC link uses its `<img>` `alt` text (`Description of the Abbey of Sénanque`) instead of raw `href` and navigates to `senanque.xhtml`. |
| `nav-non-text_img_title` | `nav` | Verifies an image-only TOC link prefers `<img>` `alt` (`Description of the Abbey of Sénanque`) over `title` (`Image of the Abbey`) and navigates to `senanque.xhtml`. |
| `nav-spine_in-spine` | `nav` | Verifies both TOC links are accessible in `#toc-list` when the navigation document is included in the spine. |
| `nav-spine_in-spine-hidden-toc-css` | `nav` | Verifies a `display: none` TOC item is hidden in the spine nav document while both links remain visible in `#toc-list`. |
| `nav-spine_in-spine-hidden-toc-html` | `nav` | Verifies a `hidden` TOC item is hidden in the spine nav document while both links remain visible in `#toc-list`. |
| `nav-spine_in-spine-no-list-style` | `nav` | Verifies spine nav `<ol>` renders `list-style-type: lower-greek` while `#toc-list` disregards it (`list-style-type: none`). |
| `nav-spine_not-in-spine` | `nav` | Verifies `content_001.xhtml` opens and both TOC links remain accessible in `#toc-list` when the navigation document is omitted from the spine. |
| `ocf-package_arbitrary` | `ocf` | Verifies `META-INF/container.xml` selects the package in `FOO/BAR/package.opf` rather than `EPUB/` or `OEBPS/`. |
| `ocf-package_multiple` | `ocf` | Verifies the reading system uses the first `<rootfile>` entry in `META-INF/container.xml`. |
| `ocf-metainf-inc` | `ocf` | Verifies an extra non-reserved file in `META-INF/` is ignored without error. |
| `ocf-metainf-manifest` | `ocf` | Verifies `META-INF/manifest.xml` is ignored so only the single package spine item (`Section 1 of 1`) is accessible. |
| `ocf-url_manifest` | `ocf` | Verifies a manifest item located in an arbitrary subfolder (`EPUB/foo/content_001.xhtml`) opens. |
| `ocf-url_relative` | `ocf` | Verifies a manifest item resolved relative to a package in `foo/BAR/baz.opf` opens. |
| `ocf-url_link-relative` | `ocf` | Verifies a relative `../media/imgs/monastery.jpg` image link resolves and loads. |
| `ocf-url_link-path-absolute` | `ocf` | Verifies a container-root path-absolute `/media/imgs/monastery.jpg` image link resolves and loads. |
| `ocf-url_link-leaking-relative` | `ocf` | Verifies a relative link with excess `../` segments (`../../../../media/imgs/monastery.jpg`) resolves to the container root and loads. |
| `ocf-font_obfuscation` | `ocf` | Verifies an obfuscated TrueType font (`Lobster.ttf`) de-obfuscates, loads via `document.fonts`, and applies to `.font-truetype`. |
| `ocf-font_obfuscation_bis` | `ocf` | Verifies an obfuscated TrueType font using a mismatched publication identifier does not load via `document.fonts` on `.font-truetype`. |
| `ocf-zip-comp` | `ocf` | Verifies an OCF ZIP container using non-Deflate compression (BZIP2) is rejected with an explicit unsupported compression error alert. |
| `ocf-zip-mult` | `ocf` | Verifies a multi-disk OCF ZIP container (non-zero EOCD disk number) is rejected with an explicit malformed archive error alert. |
| `pkg-spine-order` | `pkg` | Steps through all 4 spine items and verifies exact spine order (`first`, `second`, `third`, `last`) rather than filename or manifest order. |
| `pkg-spine-order-svg` | `pkg` | Steps through all 4 SVG spine items and verifies exact order (`Page 1` through `Page 4`). |
| `pkg-spine-duplicate-item-rendering` | `pkg` | Verifies duplicate `<itemref>` entries in the spine each mount a fresh chapter frame (`Section 1 of 4` through `Section 4 of 4`) and disable `#next-section` only at the final duplicate. |
| `pkg-spine-duplicate-item-ui` | `pkg` | Verifies duplicate `<itemref>` entries in the spine can each be independently bookmarked (`Section 2 of 4`, `Section 3 of 4`, `Section 4 of 4`) and clicking each bookmark jumps to its exact duplicate section. |
| `pkg-spine-unknown` | `pkg` | Verifies an unknown property on a spine `<itemref>` is ignored and the EPUB opens cleanly. |
| `pkg-manifest-unknown` | `pkg` | Verifies an unknown property on a manifest `<item>` is ignored and the EPUB opens cleanly. |
| `pkg-meta-unknown` | `pkg` | Verifies an unknown property on a package `<meta>` element is ignored and the EPUB opens cleanly. |
| `pkg-collections-unknown` | `pkg` | Verifies a `<collection>` with an unknown role is ignored and the EPUB opens cleanly. |
| `pkg-version-backward` | `pkg` | Verifies an EPUB whose package `version` attribute is less than `3.0` (`version="0"`) still opens. |
| `pkg-title-order` | `pkg` | Verifies the reader UI heading uses the first `<dc:title>` (`pkg-title-order`) rather than later titles. |
| `pkg-creator-order` | `pkg` | Verifies the library UI displays all five creators (`Dave Cramer`, `Wendy Reid`, `Dan Lazin`, `Ivan Herman`, `Brady Duga`) in strict order. |
| `pkg-meta-whitespace` | `pkg` | Verifies leading, trailing, and excess internal whitespace (including tabs and newlines) in package metadata is collapsed to single spaces and the expected title renders. |
| `pkg-lang_but_not_content` | `pkg` | Verifies `<q>` and chapter text render and content document does not inherit `xml:lang="fr"` or French `«`/`»` quotes from the package document. |
| `pkg-dir_but_not_content` | `pkg` | Verifies content document does not inherit `dir="rtl"` from the package document (`direction` remains `ltr`). |
| `pkg-dir-auto_root-rtl` | `pkg` | Verifies explicit `dir="auto"` on `<dc:title>` overrides `<package dir="rtl">` in `#page-heading` and the library card. |
| `pkg-dir-auto_root-unset` | `pkg` | Verifies explicit `dir="auto"` on `<dc:title>` applies `dir="auto"` to `#page-heading` and the library card. |
| `pkg-dir_creator-rtl` | `pkg` | Verifies `<dc:creator dir="rtl">` renders the creator span with `dir="rtl"` and computed `rtl` direction in the library card. |
| `pkg-dir_rtl-root-ltr` | `pkg` | Verifies `<dc:title dir="rtl">` overrides `<package dir="ltr">` with `dir="rtl"` and computed `rtl` direction. |
| `pkg-dir_rtl-root-unset` | `pkg` | Verifies `<dc:title dir="rtl">` with unset root `dir` applies `dir="rtl"` and computed `rtl` direction. |
| `pkg-dir_unset-root-rtl` | `pkg` | Verifies `<dc:title>` without `dir` inherits `dir="rtl"` from `<package dir="rtl">`. |
| `pkg-dir_unset-root-unset` | `pkg` | Verifies `<dc:title>` without `dir` or ancestor `dir` omits the `dir` attribute and keeps default `ltr` direction. |
| `pkg-spine-progression-default` | `pkg` | Verifies omitted `page-progression-direction` with `dc:language="ar"` infers RTL reflowable pagination and `ArrowLeft`/`ArrowRight` navigation. |
| `pkg-spine-progression-pre-paginated` | `pkg` | Verifies a pre-paginated publication with `page-progression-direction="ltr"` and RTL chapter content holds at page 1 on `ArrowLeft`, steps strictly forward through pages 1–4 via `ArrowRight`, and reverses through exact prior spreads via `ArrowLeft`. |
| `pkg-spine-progression_ltr` | `pkg` | Verifies explicit `page-progression-direction="ltr"` uses LTR reflowable pagination and `ArrowRight`/`ArrowLeft` navigation. |
| `pkg-spine-progression_rtl` | `pkg` | Verifies explicit `page-progression-direction="rtl"` uses RTL reflowable pagination and `ArrowLeft`/`ArrowRight` navigation. |
| `pkg-spine-duplicate-item-hyperlink` | `pkg` | Verifies clicking a hyperlink to a duplicated spine item navigates to the first duplicate (`Section 2 of 4`) and steps forward through two more fresh duplicate frames (`Section 3` and `Section 4 of 4`). |
| `pkg-spine-nonlinear-activation` | `pkg` | Verifies clicking an XHTML link to a `linear="no"` spine item opens the non-linear document. |
| `pkg-unique-id` | `pkg` | Verifies two publications sharing the same `dc:identifier` (`pkg-unique-id` and `pkg-unique-id_duplicate`) are stored and displayed independently in the library. |
| `pkg-manifest-unlisted-resource` | `pkg` | Verifies chapter content and `<img>` render while an image (`red.png`) omitted from the OPF manifest is NOT loaded or displayed. |
| `pss-support` | `pss` | Verifies clicking `a[href="#the_note"]` (`epub:type="noteref"`) opens `#footnote-dialog` with the expected `<aside epub:type="footnote">` text. |
| `pss-support_ignore-title` | `pss` | Verifies page 1 opens `#footnote-dialog` for `<aside epub:type="footnote">` while page 2 ignores `<title epub:type="footnote">` and keeps `#footnote-dialog` hidden. |
| `pub-cmt-avif` | `pub` | Verifies an AVIF image (`img/001.avif`) loads and decodes with non-zero natural dimensions. |
| `pub-cmt-gif` | `pub` | Verifies a GIF image (`img/001.gif`) loads and decodes with non-zero natural dimensions. |
| `pub-cmt-jpeg` | `pub` | Verifies a JPEG image (`img/001.jpg`) loads and decodes with non-zero natural dimensions. |
| `pub-cmt-jxl` | `pub` | Verifies a JPEG XL image (`img/001.jxl`) loads and decodes with non-zero natural dimensions. |
| `pub-cmt-mp3` | `pub` | Verifies an MP3 `<audio>` element (`aud/001.mp3`) decodes and plays muted from a `blob:` source (`readyState >= 2`, `currentTime > 0`, `decodedBytes > 0`, `error === null`). |
| `pub-cmt-mp4` | `pub` | Verifies an MP4/AAC `<audio>` element (`aud/001.m4a`) decodes and plays muted from a `blob:` source (`readyState >= 2`, `currentTime > 0`, `decodedBytes > 0`, `error === null`). |
| `pub-cmt-opus` | `pub` | Verifies an Opus `<audio>` element (`aud/001.opus`) decodes and plays muted from a `blob:` source (`readyState >= 2`, `currentTime > 0`, `decodedBytes > 0`, `error === null`). |
| `pub-cmt-png` | `pub` | Verifies a PNG image (`img/001.png`) loads and decodes with non-zero natural dimensions. |
| `pub-cmt-svg` | `pub` | Verifies a referenced SVG image (`img/001.svg`) loads and decodes with non-zero natural dimensions. |
| `pub-cmt-webp` | `pub` | Verifies a WebP image (`img/001.webp`) loads and decodes with non-zero natural dimensions. |
| `pub-data-urls_browsing-context` | `pub` | Verifies a `data:` URL `<img>` renders inline inside the chapter frame without navigating the top-level browsing context. |
| `pub-data-urls_top-level-content` | `pub` | Verifies a `data:` URL SVG `<img>` renders inline inside page 1 of a fixed-layout document rather than opening as a top-level content document. |
| `pub-external-links` | `pub` | Verifies clicking the external `https://` anchor opens `#external-link-dialog` for consent without opening a popup, cancels cleanly without opening a popup, and on confirm opens a real browser popup targeting the expected URL with `window.opener === null` (fulfilled locally via the runner's per-check synthetic document allowlist). |
| `pub-file-urls` | `pub` | Verifies `file://` URL iframes in content are stripped or blocked with zero `file:` frames in `page.frames()` and zero inaccessible or populated child iframes. |
| `pub-xml-non-validating_comment` | `pub` | Verifies a commented-out `<itemref idref="nav"/>` in the OPF spine is ignored (`Section 1 of 2`, starting at `content_001.xhtml`). |
| `pub-xml-non-validating_unclosed` | `pub` | Verifies an XHTML document with an unclosed `<p>` tag produces an XML `parsererror` or the `MalformedXhtmlError` reader alert. |
| `pub-xml-names` | `pub` | Verifies an XHTML document with an invalid element name (`<p::p>`) produces an XML `parsererror` or the `MalformedXhtmlError` reader alert. |
| `pub-xml-external-id` | `pub` | Verifies an XHTML document referencing an external XML entity (`&xxe;`) renders without resolving the external entity failure text. |
| `pub-foreign_image` | `pub` | Verifies a manifest fallback from an unsupported PSD image (`p009-star.psd`) to `Snowflake.png` displays the fallback image. |
| `pub-foreign_json-spine` | `pub` | Verifies a manifest fallback for a JSON spine item displays the fallback XHTML content. |
| `pub-foreign_xml-spine` | `pub` | Verifies a manifest fallback for an `application/xml` spine item displays the fallback XHTML content. |
| `pub-foreign_xml-suffix-spine` | `pub` | Verifies a manifest fallback for an `application/dtc+xml` spine item displays the fallback XHTML content. |
| `scr-support` | `scr` | Verifies whether spine-level inline JavaScript executes and updates `#scripting_support` to the pass message. |
| `scr-support-fallback` | `scr` | Verifies that when scripting is unsupported, the reading system displays the scripted content fallback document. |
| `scr-readingsystem-support` | `scr` | Verifies whether `navigator.epubReadingSystem` is exposed to spine-level scripts. |
| `sec-untrusted-consent_network` | `sec` | Verifies chapter content renders while remote CSS/JS resources in an untrusted EPUB are not fetched or applied without reader consent. |
| `sec-untrusted-consent_scripting` | `sec` | Verifies inline, external, and iframe scripts in an untrusted EPUB do not execute without reader consent. |
| `fxl-page-spread-break` | `fxl` | Verifies `page-spread-left` and `page-spread-right` take precedence over CSS `page-break-before`, rendering two flush 2-page synthetic spreads. |
| `fxl-page-spread-center` | `fxl` | Verifies `rendition:page-spread-center` displays Page 1 horizontally centered alone, followed by a 2-page synthetic spread. |
| `lay-fxl-layout-default` | `lay` | Verifies omitted `rendition:layout` defaults to reflowable `<foliate-paginator>` and reflows text height on viewport resize. |
| `lay-fxl-layout-pre-paginated` | `lay` | Verifies `rendition:layout=pre-paginated` displays all 4 spine items as fixed 900x600 pages in spine order. |
| `lay-fxl-layout-pre-paginated-spreads` | `lay` | Verifies pre-paginated synthetic spreads display consecutive pages side-by-side with a flush 0px gap. |
| `lay-fxl-orientation-default` | `lay` | Verifies omitted `rendition:orientation` defaults to `auto` and renders upright with no CSS rotation transform in both landscape (1280x800) and portrait (600x1000) viewports. |
| `lay-fxl-orientation-landscape` | `lay` | Verifies `rendition:orientation=landscape` renders unrotated in landscape (1280x800), applies a 90-degree CSS rotation transform with swapped unclipped bounding-box dimensions in portrait (600x1000), and restores upright geometry in landscape. |
| `lay-viewport-meta-prop` | `lay` | Verifies all 4 pages ignore non-dimension viewport meta tokens (`initial-scale`, `user-scalable`, `maximum-scale`) and scale unobstructed via fixed-layout zoom controls. |
| `lay-fxl-spread-auto` | `lay` | Verifies `rendition:spread=auto` displays flush 2-page synthetic spreads in landscape (1280x800) and single pages in portrait (600x1000). |
| `lay-fxl-spread-default` | `lay` | Verifies omitted `rendition:spread` defaults to `auto`, displaying flush 2-page spreads in landscape and single pages in portrait. |
| `lay-fxl-spread-both` | `lay` | Verifies `rendition:spread=both` maintains flush 2-page synthetic spreads in both landscape (1280x800) and portrait (600x1000). |
| `lay-fxl-spread-landscape` | `lay` | Verifies `rendition:spread=landscape` displays flush 2-page synthetic spreads in landscape (1280x800) and single pages in portrait (600x1000). |
| `lay-fxl-spread-none` | `lay` | Verifies `rendition:spread=none` displays every spine item individually and centered without synthetic spreads. |
| `lay-fxl-page-spread-left` | `lay` | Verifies `page-spread-left` places Page 2 on the left half of the synthetic spread. |
| `lay-fxl-page-spread-right` | `lay` | Verifies `page-spread-right` places Page 1 on the right half of the synthetic spread. |
| `lay-fxl-page-spread-combined` | `lay` | Verifies adjacent `page-spread-left` (Page 2) and `page-spread-right` (Page 3) spine items pair in a flush synthetic spread. |
| `lay-fxl-xhtml-icb` | `lay` | Verifies XHTML content outside the 900x600 viewport ICB is clipped with zero visible red overflow pixels. |
| `lay-fxl-xhtml-icb_multi` | `lay` | Verifies per-page XHTML ICB dimensions clip red overflow on Page 1 (900x600) and reveal the red band on Page 2 (1400x600). |
| `lay-fxl-svg-icb_multi` | `lay` | Verifies per-page SVG `viewBox` ICB clips the green star band on Page 2 (900x600) and reveals it on Page 3 (1200x600). |
| `lay-fxl-xhtml-icb_invalid_meta` | `lay` | Verifies valid `width` and `height` tokens are extracted despite invalid trailing viewport meta tokens, clipping red overflow on both pages. |
| `lay-fxl-xhtml-icb_multi_declarations` | `lay` | Verifies only the first `<meta name="viewport">` tag is retained on Page 2, matching Page 1 at 1000x600 with identical geometry and red band. |
| `lay-fxl-xhtml-icb_units` | `lay` | Verifies length units (`px`, `mm`) in viewport declarations are ignored as pixels, matching Page 1 at 1000x600 with identical geometry and red band. |
| `lay-fxl-xhtml-icb_repeated-in-meta` | `lay` | Verifies first-wins resolution for repeated `width`/`height` keys inside a single viewport meta tag, clipping red overflow at 900x600 on both pages. |
| `lay-fxl-xhtml-icb_device_sizes` | `lay` | Verifies `width=device-width, height=device-height` sizes the ICB to the host viewport, exposes the red overflow band, and updates dynamically on resize. |
| `lay-pp-layout-default` | `lay` | Verifies omitted `rendition:layout` defaults to reflowable `<foliate-paginator>` and reflows text height on viewport resize. |
| `lay-pp-layout-pre-paginated` | `lay` | Verifies `rendition:layout=pre-paginated` displays all 4 spine items as fixed 900x600 pages in spine order. |
| `lay-pp-layout-pre-paginated-spreads` | `lay` | Verifies pre-paginated synthetic spreads display consecutive pages side-by-side with a flush 0px gap. |
| `lay-pp-page-spread-combined` | `lay` | Verifies adjacent `page-spread-left` (Page 2) and `page-spread-right` (Page 3) spine items pair in a flush synthetic spread. |
| `lay-pp-page-spread-left` | `lay` | Verifies `page-spread-left` places Page 2 on the left half of the synthetic spread. |
| `lay-pp-page-spread-right` | `lay` | Verifies `page-spread-right` places Page 1 on the right half of the synthetic spread. |
| `lay-pp-spread-none` | `lay` | Verifies `rendition:spread=none` displays every spine item individually and centered without synthetic spreads. |
| `lay-pp-svg-icb_multi` | `lay` | Verifies per-page SVG `viewBox` ICB clips the green star band on Page 2 (900x600) and reveals it on Page 3 (1200x600). |
| `lay-pp-xhtml-icb` | `lay` | Verifies XHTML content outside the 900x600 viewport ICB is clipped with zero visible red overflow pixels. |
| `lay-pp-xhtml-icb_invalid_meta` | `lay` | Verifies valid `width` and `height` tokens are extracted despite invalid trailing viewport meta tokens, clipping red overflow on both pages. |
| `lay-pp-xhtml-icb_multi` | `lay` | Verifies per-page XHTML ICB dimensions clip red overflow on Page 1 (900x600) and reveal the red band on Page 2 (1400x600). |
| `lay-pp-xhtml-icb_multi_declarations` | `lay` | Verifies only the first `<meta name="viewport">` tag is retained on Page 2, matching Page 1 at 1000x600 with identical geometry and red band. |
| `lay-pp-xhtml-icb_repeated-in-meta` | `lay` | Verifies first-wins resolution for repeated `width`/`height` keys inside a single viewport meta tag, clipping red overflow at 900x600 on both pages. |
| `lay-pp-xhtml-icb_units` | `lay` | Verifies length units (`px`, `mm`) in viewport declarations are ignored as pixels, matching Page 1 at 1000x600 with identical geometry and red band. |
| `lay-pp-embedded-images` | `lay` | Verifies a pre-paginated XHTML book renders its centered Title image and flush 2-page embedded-image spreads with valid natural dimensions. |
| `lay-pp-embedded-images-svg` | `lay` | Verifies a pre-paginated SVG-wrapped image book renders its centered Title image and flush 2-page SVG `<image>` spreads with painted pixels. |
| `lay-pp-images-in-spine` | `lay` | Verifies direct raster PNG spine items render inside `STRICT_EPUB_CSP` XHTML wrappers with natural fixed-layout dimensions and painted pixels instead of text fallbacks. |
| `lay-pp-images-mixed` | `lay` | Verifies a mixed pre-paginated spine renders XHTML pages (Title, A+B, E+F) and direct spine PNG pages (C+D) in order with `STRICT_EPUB_CSP` and valid dimensions. |
| `lay-pkg-flow-paginated` | `lay` | Verifies package-level `rendition:flow=paginated` opens in paginated mode (`<foliate-paginator flow="paginated">`) with columnized layout and advances pages horizontally via `PageDown`. |
| `lay-pkg-flow-scrolled-doc` | `lay` | Verifies package-level `rendition:flow=scrolled-doc` opens in single-document scrolled mode (`<foliate-paginator flow="scrolled">`), navigates chapters via `#next-section`, and scrolls vertically (> 20px) via `PageDown`. |
| `lay-pkg-flow-scrolled-continuous` | `lay` | Verifies package-level `rendition:flow=scrolled-continuous` stacks multiple spine documents in a single continuous scroll surface (`<foliate-roll mode="continuous">`). |
| `lay-reflow-align-x-center` | `lay` | Verifies spine-level `rendition:align-x-center` horizontally centers the section content within the viewport in reflowable layout. |
| `lay-roll-embedded-images` | `lay` | Verifies EPUB 3.4 `rendition:layout=roll` renders XHTML-embedded image spine items stacked vertically with zero vertical gap and locks layout/zoom controls. |
| `lay-roll-embedded-images-svg` | `lay` | Verifies EPUB 3.4 `rendition:layout=roll` renders SVG-wrapped image spine items stacked vertically with zero vertical gap and non-zero painted geometry. |
| `lay-roll-images-in-spine` | `lay` | Verifies EPUB 3.4 `rendition:layout=roll` renders direct raster image spine items wrapped with `STRICT_EPUB_CSP` stacked vertically with zero vertical gap. |
| `lay-roll-images-mixed` | `lay` | Verifies EPUB 3.4 `rendition:layout=roll` renders a mixed spine of XHTML-embedded images and direct raster PNG spine items stacked vertically with zero vertical gap. |
| `fxl-spine-overrides_behave-as-global` | `fxl` | Verifies a pre-paginated book renders Page 1 in `<foliate-fxl>` at 1000x600 ICB and switches to `<foliate-paginator>` on Page 2 (`rendition:layout-reflowable`) with viewport resize reflow (1280x800 to 600x1000). |
| `fxl-spine-overrides_behave-as-global-bis` | `fxl` | Verifies a reflowable book switches from `<foliate-paginator>` to a centered 1000x600 `<foliate-fxl>` Page 2 (`rendition:layout-pre-paginated rendition:spread-none`) with non-null viewport geometry, then returns to `<foliate-paginator>` on Page 3 with viewport resize reflow. |
| `fxl-spine-overrides_duplicate` | `fxl` | Verifies first-wins resolution on duplicate layout tokens (`rendition:layout-reflowable rendition:layout-pre-paginated`), rendering Page 1 in `<foliate-fxl>` (1000x600 ICB) and Page 2 in `<foliate-paginator>` with viewport resize reflow. |
| `lay-page-layout-both` | `lay` | Verifies a mixed book with global `rendition:layout=pre-paginated` renders Page 1 and Page 3 in `<foliate-fxl>` (900x600 ICB) and switches to `<foliate-paginator>` on Page 2 (`rendition:layout-reflowable`) with viewport resize reflow (1280x800 to 600x1000). |
| `lay-page-layout-both-spread` | `lay` | Verifies mixed pre-paginated (900x600 ICB) and reflowable spine sections enforce non-null bounding boxes and honor both `page-spread-left` and LTR 2-column `page-spread-right` synthetic spread placement across engine transitions. |
| `lay-rendition-flow-pre-pag` | `lay` | Verifies `rendition:flow=scrolled-continuous` keeps reflowable content 1 & 4 in `<foliate-paginator flow="scrolled">` with viewport resize reflow while rendering pre-paginated content 2 & 3 as discrete 900x600 `<foliate-fxl>` pages. |
| `lay-pp-spine-overrides_behave-as-global` | `lay` | Verifies an EPUB 3.4 pre-paginated book renders Page 1 in `<foliate-fxl>` (1000x600 ICB) and switches to `<foliate-paginator>` on Page 2 (`rendition:layout-reflowable`) with viewport resize reflow. |
| `lay-pp-spine-overrides_behave-as-global-bis` | `lay` | Verifies an EPUB 3.4 reflowable book switches from `<foliate-paginator>` to a centered 1000x600 `<foliate-fxl>` Page 2 (`rendition:layout-pre-paginated rendition:spread-none`) with non-null viewport geometry, then returns to `<foliate-paginator>` on Page 3 with viewport resize reflow. |
| `lay-pp-spine-overrides_image-only-pp` | `lay` | Verifies a pre-paginated image-only XHTML Page 1 renders in `<foliate-fxl>` (1000x600 ICB) with a loaded `<img>` and >= 500 painted non-white pixels before switching to reflowable `<foliate-paginator>` on Page 2 with viewport resize reflow. |
| `lay-pp-spine-overrides_image-only-reflow` | `lay` | Verifies a reflowable book switches to a centered 1000x600 `<foliate-fxl>` image-only XHTML Page 2 with a loaded `<img>` and >= 500 painted non-white pixels, then returns to `<foliate-paginator>` on Page 3 with viewport resize reflow. |
| `lay-pp-spine-overrides_image-spine-pp` | `lay` | Verifies a direct raster image spine Page 1 renders in `<foliate-fxl>` (1000x600 ICB) with `STRICT_EPUB_CSP`, a loaded `<img>`, and >= 500 painted non-white pixels before switching to reflowable `<foliate-paginator>` on Page 2 with viewport resize reflow. |
| `lay-pp-spine-overrides_image-spine-reflow` | `lay` | Verifies a reflowable book switches to a centered 1000x600 `<foliate-fxl>` direct raster image spine Page 2 with `STRICT_EPUB_CSP`, a loaded `<img>`, and >= 500 painted non-white pixels, then returns to `<foliate-paginator>` on Page 3 with viewport resize reflow. |
| `mol-css` | `mol` | Verifies `media:playback-active-class` (`rendered-with-mo`) styles inactive text gray (`rgb(158, 158, 158)`) on `<html>`, `media:active-class` (`active-item`) styles the active span green (`rgb(13, 146, 95)` / `rgb(241, 241, 220)`), and stopping removes both classes. |
| `mol-audio` | `mol` | Verifies Media Overlays obey `clipBegin` and `clipEnd`, play muted `blob:` audio, and return to `idle` with overlay classes cleared when the final clip ends. |
| `mol-audio-no-clipbegin` | `mol` | Verifies omitted `clipBegin` defaults to `0` and `timeupdate` advances cleanly to subsequent SMIL clips without stalling. |
| `mol-audio-no-clipend` | `mol` | Verifies omitted `clipEnd` plays until the end of the audio track and transitions cleanly to `idle` with overlay classes removed. |
| `mol-audio-exceeding-clipend` | `mol` | Verifies `clipEnd` exceeding audio duration advances to the next audio file on `ended` and on `next()` across multi-audio SMIL entries. |
| `mol-ignore` | `mol` | Verifies the Moby Dick extract renders cleanly without unintended Media Overlays styling or audio interference when Media Overlays are inactive. |
| `mol-timing-synchronization_svg` | `mol` | Verifies reflowable standalone SVG Media Overlays (`mobydick.svg`) load `style.css` via `@import`, apply `rendered-with-mo` on both `<html>` and `<svg>` and `active-item` on `#first`, verify live unpaused `blob:` audio progression before seeking past `#first` to advance `#first` to `#second`, and clear classes on stop. |
| `mol-timing-synchronization_svg-fxl` | `mol` | Verifies fixed-layout (`pre-paginated`) SVG Media Overlays mount `<foliate-fxl>`, load `style.css` via `@import`, apply `rendered-with-mo` and `active-item`, verify live unpaused `blob:` audio progression before seeking past `#first` to advance `#first` to `#second`, and clear classes on stop. |
| `mol-timing-synchronization` | `mol` | Verifies reflowable XHTML Media Overlays start playback via `#read-aloud-toggle`, advance real `blob:` audio `currentTime`, automatically transition active highlights across distinct `<par>` elements without manual step fallback, and clean up on stop. |
| `mol-timing-synchronization_fxl` | `mol` | Verifies fixed-layout (`pre-paginated`) Media Overlays mount `<foliate-fxl>`, advance real `blob:` audio, and turn pages/spreads across `page_001.xhtml#first`, `page_002.xhtml#second`, and `page_003.xhtml#third`. |
| `mol-timing-synchronization_multiple_audio` | `mol` | Verifies reflowable Media Overlays transition cleanly from `mobydick_1.mp3` (`#first`..`#third`) to a new `blob:` audio instance for `mobydick_2.mp3` (`#fourth`) with real playback progression. |
| `mol-timing-synchronization_multiple_audio-fxl` | `mol` | Verifies fixed-layout (`pre-paginated`) Media Overlays in `<foliate-fxl>` transition cleanly from `mobydick_1.mp3` (`#first`..`#third`) to `mobydick_2.mp3` (`#fourth`) with real playback progression. |
| `mol-support_xhtml` | `mol` | Verifies reflowable XHTML Media Overlays apply `rendered-with-mo` and `active-item`, advance real `blob:` audio `currentTime`, automatically transition highlights across `<par>` elements without manual step fallback, and clear classes on stop. |
| `mol-support_xhtml-fxl` | `mol` | Verifies fixed-layout (`pre-paginated`) XHTML Media Overlays mount `<foliate-fxl>`, apply `rendered-with-mo` and `active-item`, advance real `blob:` audio `currentTime`, automatically transition highlights without manual step fallback, and clear classes on stop. |
| `mol-support_xhtml-load` | `mol` | Verifies reflowable shared-SMIL multi-document Media Overlays advance from `mobydick_1.xhtml` into `mobydick_2.xhtml#c01p0002` and start directly at `#c01p0002` when playback is initiated on `mobydick_2.xhtml`. |
| `mol-support_xhtml-load-fxl` | `mol` | Verifies fixed-layout (`pre-paginated`) shared-SMIL multi-document Media Overlays in `<foliate-fxl>` advance from `mobydick_1.xhtml` into `mobydick_2.xhtml#c01p0002` and start directly at `#c01p0002` on `mobydick_2.xhtml`. |
| `mol-support_xhtml-load-next` | `mol` | Verifies reflowable separate-SMIL Media Overlays automatically switch from `mobydick_1.xhtml` (`mobydick_1.smil`) to `mobydick_2.xhtml#c01p0002` (`mobydick_2.smil`) without interrupting playback. |
| `mol-support_xhtml-load-next-fxl` | `mol` | Verifies fixed-layout (`pre-paginated`) separate-SMIL Media Overlays in `<foliate-fxl>` automatically switch from `mobydick_1.xhtml` (`mobydick_1.smil`) to `mobydick_2.xhtml#c01p0002` (`mobydick_2.smil`). |
| `mol-navigation` | `mol` | Verifies clicking `Chapter 2` in `#toc-list` during active Media Overlays playback switches from `ch1.xhtml` (`ch1.smil`) to `ch2.xhtml` (`ch2.smil`) with a new audio track and active highlights in `ch2.xhtml`. |

## Automated DAISY accessibility check inventory (`scripts/daisy-checks.mjs`)

`npm run scores:daisy` (`scripts/daisy-run.mjs`) rebuilds `dist/` before starting `vite preview` (pass `--skip-build`
to reuse an existing `dist/index.html`, as CI does immediately after `npm run scores:w3c -- --skip-build`), dynamically
discovers all **120** `<li class="test">` pass criteria across the **12** pinned unpacked EPUB 3 books under
`.suites/daisy-accessibility/content/` at commit `72c4c4f1977eff0f5c360faa16f276dbce8d2525` by parsing each book's
navigation document (`EPUB/xhtml/nav.xhtml`, `EPUB/Text/nav.xhtml`, or `EPUB/Text/index.xhtml`), asserts that the
discovered corpus contains exactly **12** books and **120** criteria before building or scoring, packages each covered
book directory in memory via `packageEpubDirectory` (`scripts/w3c-zip.mjs`), opens it in Katha through headless
Chromium with loopback-only networking (blocking service workers and non-loopback HTTP/WebSocket traffic, and failing
any check that triggers blocked outbound requests), and writes schema-validated `daisy.passRate` and `daisy.covered`
metrics to `.scores/daisy.json`. Any stale `.scores/daisy.json` is deleted before scoring begins, and every discovered
criterion not listed below (including OS/hardware-level checks, external screen-reader cursor tests, and Advanced /
Experimental books not yet supported) is recorded as `not_covered` and never counted as passed.

**Web Speech stub disclosure (`installDeterministicSpeechStub`):** Headless Chromium ships without OS speech engines or
system voices, so **25** of the **96** automated checks below (24 Read Aloud checks plus `reading-1510`) attach
`installDeterministicSpeechStub` (`scripts/daisy-checks.mjs`) via `page.addInitScript`, replacing
`window.speechSynthesis` and `window.SpeechSynthesisUtterance` with synthetic voices (`DEFAULT_STUB_VOICES` or
per-check voice arrays) and `window.__daisySpeechStub.finishCurrent()` for deterministic utterance advancement. Voice
selection checks therefore verify Katha's voice-matching and utterance-configuration logic against stub-injected voices
rather than OS speech engines.

| DAISY Criterion ID | Book | Automated Check Verifies |
|---|---|---|
| `file-110` | `epub30-test-0301` | Verifies Katha launches directly into the accessible `#library-view` with an `"Open EPUB file"` button and no account/login gate. |
| `file-210` | `epub30-test-0301` | Verifies sideloading `epub30-test-0301` opens `#reader-view` with the book title heading and rendered initial spine document. |
| `file-310` | `epub30-test-0301` | Verifies returning to `#library-view` lists the opened book and re-opens it cleanly on activation. |
| `nav-005` | `epub30-test-0301` | Verifies `#toc-list` renders the nested content hierarchy matching the book's TOC structure. |
| `nav-010` | `epub30-test-0301` | Verifies selecting `"Navigation Test"` under `"Supplemental Content"` in `#toc-list` navigates to `#link-target-1` and returns via its backlink to `#link-target-1a`. |
| `nav-110` | `epub30-test-0301` | Verifies the `Pages` tab (`#page-list`) lists all 10 hard-coded EPUB `page-list` entries and Go-to-Page (`#page-jump-input`) jumps to page 5. |
| `nav-210` | `epub30-test-0301` | Verifies clicking `#next-section` in paginated mode advances `#section-indicator` and clicking `#prev-section` returns to the initial position. |
| `nav-310` | `epub30-test-0301` | Verifies `#nav-310` loads in the chapter frame and Katha exposes current book title (`#page-heading`), section position (`#section-indicator`), and non-empty live navigation status (`#status-region`). |
| `nav-410` | `epub30-test-0301` | Verifies searching `"Taj Mahal"` in `#search-panel` returns 2 results, jumps to the 2nd match (`#link-target-2`), and returns via its backlink (`#link-target-2a`). |
| `nav-510` | `epub30-test-0301` | Verifies moving across the chapter boundary from `Basic-functionality-tests.xhtml` into `supplement.xhtml` without using the TOC. |
| `anno-010` | `epub30-test-0301` | Verifies adding a bookmark at `Highlights, Notes and Bookmarks` toggles `#bookmark-toggle` to `aria-pressed="true"`. |
| `anno-110` | `epub30-test-0301` | Verifies reviewing `#bookmarks-list`, closing and reopening `#bookmarks-panel`, and selecting a saved bookmark to return to its chapter. |
| `anno-210` | `epub30-test-0301` | Verifies adding a multi-line note on a selected passage via `#highlights-panel` saves and displays it in `#highlights-list`. |
| `anno-310` | `epub30-test-0301` | Verifies reviewing saved notes in `#highlights-list`, closing/reopening `#highlights-panel`, and navigating back to the annotated section. |
| `reading-210` | `epub30-test-0302` | Verifies logical reading order in the Chromium AXTree (`getChapterAXNodes`) places Paragraph 1 before Paragraph 2 in `#reading-210` despite CSS float visual reordering. |
| `reading-310` | `epub30-test-0302` | Verifies image `#img267` decodes (`complete === true`, `naturalWidth > 0`) and exposes its full alternate text in both the DOM and Chromium AXTree (`getChapterAXNodes`). |
| `reading-420` | `epub30-test-0302` | Verifies activating the `epub:type="noteref"` footnote link in `#reading-420` opens `#footnote-dialog` with note content and closes cleanly via `Escape`. |
| `reading-710` | `epub30-test-0302` | Verifies clicking the internal hyperlink in `#reading-710` navigates to `supplement.xhtml#link-target-1` and activating Katha's `#history-back` go-back control returns to `#link-target-1a`. |
| `reading-1210` | `epub30-test-0302` | Verifies the `Headings` tab (`#headings-list`) and `#next-heading-button`/`#prev-heading-button` advance and return active heading state without using the TOC. |
| `reading-1310` | `epub30-test-0302` | Verifies the `Begin`..`End` passage in `#reading-1310` is selectable (`user-select` not `none`) and yields the expected text via `window.getSelection()`. |
| `reading-1510` | `epub30-test-0302` | Verifies inline `lang`/`xml:lang` attributes (`de`, `fr`, `it`) in `#reading-1510` are preserved and Read Aloud switches utterance language and voice across `de`, `fr`, `it`, and back to `en-US` against stub-injected synthetic voices (`installDeterministicSpeechStub`). |
| `visual-010` | `epub30-test-0303` | Verifies increasing and decreasing font size via `#typography-panel` scales headings, paragraphs, and list items uniformly in `#sample-text`. |
| `visual-110` | `epub30-test-0303` | Verifies switching `#typography-theme` (`light` to `dark`) updates both foreground and background colors in reader content. |
| `visual-310` | `epub30-test-0303` | Verifies selecting the `high-contrast` theme applies distinct high-contrast computed foreground and background colors to UI and book content while keeping `#visual-710 img` present and un-inverted (`filter: none`). |
| `visual-410` | `epub30-test-0303` | Verifies magnifying root UI font size (`200%`) scales multiple toolbar and panel controls uniformly with zero horizontal overflow. |
| `visual-510` | `epub30-test-0303` | Verifies switching `#typography-font` between `serif` and `sans-serif` updates computed `fontFamily` on chapter body content. |
| `visual-550` | `epub30-test-0303` | Verifies block and inline MathML in `#visual-550` render, scale in height with font size changes, and adopt dark theme colors. |
| `ReadAloud-010` | `epub30-test-0304` | Verifies activating `#read-aloud-toggle` initiates text-to-speech playback and speaks book content. |
| `ReadAloud-110` | `epub30-test-0304` | Verifies pausing and resuming Read Aloud via `#read-aloud-toggle` stays at the same utterance text, index, and highlight without restarting or skipping, then advances sequentially. |
| `ReadAloud-210` | `epub30-test-0304` | Verifies Read Aloud advances continuously across multiple sequential utterances until explicitly stopped via `#read-aloud-stop`. |
| `ReadAloud-310` | `epub30-test-0304` | Verifies Read Aloud speaks Paragraph 1 before Paragraph 2 in `#ReadAloud-310` despite CSS float visual order. |
| `ReadAloud-350` | `epub30-test-0304` | Verifies whether Read Aloud announces the image `alt` text for `#img267` in `#ReadAloud-350`. |
| `ReadAloud-400` | `epub30-test-0304` | Verifies changing `#read-aloud-voice` updates `SpeechSynthesisUtterance.voice` on subsequent playback against stub-injected synthetic voices (`installDeterministicSpeechStub`). |
| `ReadAloud-410` | `epub30-test-0304` | Verifies increasing and decreasing `#read-aloud-rate` (`1.5x` -> `0.75x`) updates `SpeechSynthesisUtterance.rate`. |
| `ReadAloud-510` | `epub30-test-0304` | Verifies Read Aloud segments headings and following paragraphs in `#ReadAloud-510` into separate utterances. |
| `ReadAloud-610` | `epub30-test-0304` | Verifies Read Aloud visually highlights spoken text (`[data-katha-read-aloud="true"]`) and moves the highlight as playback advances. |
| `extdescription-010` | `epub30-test-0350` | Verifies `<details>`/`<summary>` below the image starts collapsed, expands on activation to reveal the extended description, and collapses again. |
| `extdescription-020` | `epub30-test-0350` | Verifies activating `"Follow for extended description"` opens the separate XHTML description file and its backlink returns to `#extdescription-020`. |
| `mathml-010` | `epub30-test-0360` | Verifies block MathML in `#mathml-010` renders as a block with stacked `<mfrac>` geometry and lowered `<msub>` subscript layout (`inspectMathMLFractionGeometry`). |
| `mathml-020` | `epub30-test-0360` | Verifies inline MathML in `#mathml-020` renders inline with stacked `<mfrac>` geometry and lowered `<msub>` subscript layout (`inspectMathMLFractionGeometry`). |
| `math-image-030` | `epub30-test-0360` | Verifies the block math image in `#math-image-030` loads with `alt` text followed by a collapsed `<details>`/`<summary>` that reveals native MathML on expansion. |
| `math-image-040` | `epub30-test-0360` | Verifies the inline math image in `#math-image-040` loads with `alt` text while commented-out MathML remains hidden. |
| `reading-010` | `epub30-test-0302` | Verifies Read Aloud starts at `#reading-010` when initiated from the navigated section position ("read from here"), not the top of the chapter. |
| `reading-110` | `epub30-test-0302` | Verifies stopping Read Aloud and restarting resumes at the last spoken utterance (`#reading-110`) rather than resetting to the start of the chapter. |
| `reading-510` | `epub30-test-0302` | Verifies TTS segments headings, paragraphs, and list items in `#reading-510` into distinct utterances so speech pauses naturally at block boundaries. |
| `visual-710` | `epub30-test-0303` | Verifies the SVG image in `#visual-710` enlarges proportionally when reading font size increases without clipping or horizontal overflow. |
| `AdvancedReadAloud-200` | `epub30-test-0370` | Verifies Read Aloud switches utterance language and voice automatically for inline `de`, `fr`, and `it` phrases and returns to `en-US` against stub-injected synthetic voices (`installDeterministicSpeechStub`). |
| `AdvancedReadAloud-400` | `epub30-test-0370` | Verifies standalone image alternate text (`#img267`) is spoken when `#read-aloud-announce-images` is enabled and skipped when unchecked. |
| `AdvancedReadAloud-600` | `epub30-test-0370` | Verifies changing `#read-aloud-highlight-style` updates the live Read Aloud highlight background color (including disabling highlight). |
| `AdvancedReadAloud-800` | `epub30-test-0370` | Verifies Read Aloud speaks both block and inline MathML expressions in `#AdvancedReadAloud-800` with full mathematical structure. |
| `history-010` | `epub30-test-exp-01` | Verifies following links to footnote, endnote (via dialog), glossary, and bibliography entries and returning directly to `#history-010`. |
| `history-020` | `epub30-test-exp-01` | Verifies searching `"Apollo 13"`, jumping to a match in `Sample Text`, and returning directly to `#history-020` via `#history-back`. |
| `history-030` | `epub30-test-exp-01` | Verifies jumping to page 20 via the page list and returning directly to `#history-030` via `#history-back`. |
| `history-040` | `epub30-test-exp-01` | Verifies navigating via the Table of Contents to `Sample Text` and returning directly to `#history-040` via `#history-back`. |
| `history-050` | `epub30-test-exp-01` | Verifies branching navigation history (`Contents -> Index -> Frontmatter -> Back -> Introduction`) unwinds cleanly back to `#history-050`. |
| `Exp02-0010` | `epub30-test-exp-02` | Verifies Read Aloud selects matching language voices across all 6 inline languages (`de`, `fr`, `it`, `zh`, `hi`, `ru`) and returns to `en-US` against 7 stub-injected synthetic voices (`installDeterministicSpeechStub`) rather than OS speech engines. |
| `Exp02-0020` | `epub30-test-exp-02` | Verifies Read Aloud announces missing voices for unsupported inline languages (`de`), leaves `utterance.voice = null` with `lang` preserved, and continues in `en-US` against a stub-injected English-only voice list (`installDeterministicSpeechStub`) rather than OS speech engines. |
| `Exp02-0030` | `epub30-test-exp-02` | Verifies `#Exp02-0030` image alt text is spoken between surrounding paragraphs when enabled and skipped when `#read-aloud-announce-images` is unchecked. |
| `Exp02-0040` | `epub30-test-exp-02` | Verifies Read Aloud speaks both display (`sigma`, `square root`, `fraction`, `sum`) and inline (`phi`, `square root of 5`, `over 2`) MathML in `#Exp02-0040`. |
| `MOA-BASIC-010` | `epub30-test-0320` | Verifies Media Overlays availability is announced on open, starting playback highlights the synchronized SMIL element, and pausing stops cleanly. |
| `MOA-BASIC-020` | `epub30-test-0320` | Verifies pausing (`aria-pressed="mixed"`) and resuming Media Overlay playback continues at the exact active SMIL phrase. |
| `MOA-BASIC-030` | `epub30-test-0320` | Verifies closing the book to the library and reopening restores and resumes Media Overlay playback at the exact saved SMIL phrase. |
| `MOA-NAV-010` | `epub30-test-0320` | Verifies Next Phrase and Previous Phrase controls step through paragraph, sentence, and word-level SMIL highlights (`#MOA-NAV-010-3`..`#MOA-NAV-010-6`) and back. |
| `MOA-NAV-020` | `epub30-test-0320` | Verifies moving to the previous section (`Alt+[`) from `#MOA-NAV-020` moves Media Overlay playback into `#MOA-NAV-010`. |
| `MOA-NAV-030` | `epub30-test-0320` | Verifies moving to the next section (`Alt+]`) from `#MOA-NAV-030` moves Media Overlay playback into `#MOA-NAV-040`. |
| `MOA-NAV-040` | `epub30-test-0320` | Verifies jumping to page 3 via the print page-list during Media Overlay playback synchronizes MO at `#page3`. |
| `MOA-NAV-050` | `epub30-test-0320` | Verifies clicking `#next-section` in paginated mode during Media Overlay playback advances `foliate-paginator.page` (or section) and moves the active MO highlight into the visible destination viewport. |
| `MOA-NAV-060` | `epub30-test-0320` | Verifies clicking `#prev-section` in paginated mode during Media Overlay playback decreases `foliate-paginator.page` (or section) and moves the active MO highlight into the visible destination viewport. |
| `MOA-NAV-070` | `epub30-test-0320` | Verifies moving from `#MOA-NAV-070` to `#MOA-NAV-080` during Media Overlay playback synchronizes the visible highlight inside `#MOA-NAV-080`. |
| `MOA-NAV-080` | `epub30-test-0320` | Verifies setting a bookmark during Media Overlay playback on `#MOA-NAV-080`, navigating away to `Basic Tests`, and returning via Bookmarks resumes MO inside `#MOA-NAV-080`. |
| `MOA-NAV-090` | `epub30-test-0320` | Verifies jumping via TOC to `Section Navigation, Part 2` during Media Overlay playback starts synchronized MO inside the destination chapter. |
| `MOA-NAV-100` | `epub30-test-0320` | Verifies unattended continuous Media Overlay playback in paginated mode automatically increments `foliate-paginator.page` and moves the highlight onto the new page via natural `HTMLAudioElement` `timeupdate` events (accelerated via test-only `installMediaOverlayPlaybackRateHook`, without clicking `#read-aloud-next`) while `#read-aloud-toggle` remains `aria-pressed="true"`. |
| `math-010` | `epub30-test-0330` | Verifies the MathML fallback image in `#math-010` renders visibly and is exposed in the Chromium AXTree with its full descriptive `alt` text. |
| `math-060` | `epub30-test-0330` | Verifies inline MathML in `#math-060` renders inline with stacked `<mfrac>` geometry and lowered `<msub>` subscript layout. |
| `math-070` | `epub30-test-0330` | Verifies block MathML in `#math-070` renders with stacked `<mfrac>` geometry and lowered `<msub>` subscript layout. |
| `math-080` | `epub30-test-0330` | Verifies `#math-080` exposes SVG `alt` + `aria-details` in the AXTree, expands the `DisclosureTriangle`, and renders the nested MathML. |
| `math-090` | `epub30-test-0330` | Verifies `#math-090` renders native MathML, exposes `MathMLMath` without the fallback image in the AXTree, and speaks MathML without `<annotation-xml>` fallback. |
| `math-150` | `epub30-test-0330` | Verifies Read Aloud speaks the `#math-150` MathML expression with its fraction and subscript structure. |
| `extdesc-010` | `epub30-test-0340` | Verifies the Chromium AXTree exposes `role=image` with `details="image1-extended-desc"` on the `<figure>` image in `#extdesc-010`. |
| `extdesc-020` | `epub30-test-0340` | Verifies keyboard activation on `img[aria-details]` inside `<figure>` moves focus into `#image1-extended-desc` inside `<figcaption>`. |
| `extdesc-030` | `epub30-test-0340` | Verifies the `DisclosureTriangle` inside `<figcaption>` toggles `expanded` (`false -> true -> false`), grows/shrinks in height, and keeps focus on `<summary>`. |
| `extdesc-040` | `epub30-test-0340` | Verifies the Chromium AXTree exposes `role=image` with `details="image2-extended-desc"` on the standalone image in `#extdesc-040`. |
| `extdesc-050` | `epub30-test-0340` | Verifies keyboard activation on `img[aria-details="image2-extended-desc"]` moves focus to the adjacent extended description. |
| `extdesc-060` | `epub30-test-0340` | Verifies the standalone `DisclosureTriangle` (`#image2-extended-desc`) toggles `expanded` cleanly and keeps focus on `<summary>`. |
| `extdesc-070` | `epub30-test-0340` | Verifies the Chromium AXTree exposes `role=image` with `details="image1-extended-desc"` for the end-of-chapter description in `#extdesc-070`. |
| `extdesc-080` | `epub30-test-0340` | Verifies keyboard activation on `img[aria-details]` moves focus to the end-of-chapter `#image1-extended-desc`. |
| `extdesc-090` | `epub30-test-0340` | Verifies following text link `#image1-link` moves focus to `#image1-extended-desc` and its backlink returns focus to `#image1-link`. |
| `extdesc-100` | `epub30-test-0340` | Verifies following image link `#image2-link` moves focus to `#image2-extended-desc` and its backlink returns focus to `#image2-link`. |
| `extdesc-110` | `epub30-test-0340` | Verifies the Chromium AXTree computes the image's full accessible description from the `<aside>` inside `<figcaption>`. |
| `extdesc-120` | `epub30-test-0340` | Verifies the Chromium AXTree computes the image's full accessible description from the end-of-chapter `<aside>`. |
| `extdesc-150` | `epub30-test-0340` | Verifies block decorative image (`role="presentation"`, `alt=""`) is omitted from the AXTree (`0` image nodes) and skipped seamlessly by Read Aloud. |
| `extdesc-160` | `epub30-test-0340` | Verifies inline decorative graphic (`role="presentation"`, `alt=""`) is omitted from the AXTree (`0` image nodes) and skipped seamlessly by Read Aloud. |
| `extdesc-170` | `epub30-test-0340` | Verifies expanding the long `<details>` in `#extdesc-170` reveals full content in both scrolled and paginated views with the End-of-Chapter heading unclipped. |
| `extdesc-180` | `epub30-test-0340` | Verifies expanding and collapsing `<details>` in both scrolled and paginated views leaves zero leftover whitespace or blank pages. |
| `extdesc-220` | `epub30-test-0340` | Verifies cross-document extended description link jumps directly to `#image3-extended-desc` and its backlink returns to `#extdesc-220`. |
| `extdesc-230` | `epub30-test-0340` | Verifies cross-document extended description link jumps directly to `#image3-extended-desc` and its backlink returns to `#extdesc-230`. |

The remaining **24** criteria stay `not_covered` because they require an external screen reader/assistive technology, OS/store installer, or untrusted EPUB scripting that Katha intentionally blocks: `file-010` (app-store / OS download), `reading-610` (external screen-reader table cell/row/column navigation), `reading-810`..`reading-1110` (external screen-reader cursor navigation by character/word/line/paragraph), `reading-1410` (external AT MathML speech and sub-expression navigation), `visual-210` (OS high-contrast/display-brightness setting), `Exp02-0050`..`Exp02-0060` (SSML/PLS speech-engine lexicons unsupported by Web Speech API), `math-020` / `math-030` / `math-040` / `math-050` / `math-100` / `math-110` / `math-120` / `math-130` / `math-140` (external AT MathML speech, sub-expression navigation, highlighting, and braille/screen-reader modes that cannot be honestly verified in headless Chromium), and `extdesc-130`..`extdesc-140` / `extdesc-190`..`extdesc-210` (AT-only hidden description browsing and scripted progressive enhancement blocked by Katha's no-script CSP).

## Project Dialogism Novel Corpus (PDNC) runner (`scripts/pdnc-run.mjs`)

`npm run scores:pdnc` (`scripts/pdnc-run.mjs`) imports Katha's pure TypeScript analysis entry point
(`src/analysis/index.ts`) directly in Node 22 via native type-stripping (zero extra build step, zero network calls,
zero AI models). It evaluates all **28** pinned PDNC novels under `.suites/pdnc/data/` at commit
`e507a27b89a85c1e9710a897ad0b3f5a9ad73dc4` (**37,131** quotations and **1,228** characters total), resolves ground-truth
and predicted speakers against each novel's `character_info.csv` (`Main Name` and `Aliases`), validates the output with
`scripts/score-schema.mjs`, and writes `.scores/pdnc.json` once at the end. Any stale `.scores/pdnc.json` is deleted
before scoring begins, and the file is written atomically only if both rule-based scoring and offline AI fixture replay
complete cleanly across all 28 novels (a failure in either phase leaves no partial `.scores/pdnc.json` on disk).

### Metrics (`better: "higher"`)

- **`pdnc.speakerAccuracy`**, **`pdnc.speakerAccuracy.dev`**, **`pdnc.speakerAccuracy.heldOut`**: micro-averaged
  quotation speaker accuracy across all 28 novels, the 25 development novels, and the 3 held-out novels.
- **`pdnc.speakerAccuracy.ai`**, **`pdnc.speakerAccuracy.ai.dev`**, **`pdnc.speakerAccuracy.ai.heldOut`**: micro-averaged
  quotation speaker accuracy across all 28 novels, the 25 development novels, and the 3 held-out novels after running
  Katha's chapter-by-chapter AI story refinement (`src/ai/story-refinement.ts`) offline from complete recorded fixtures
  in `scores/fixtures/pdnc/`. Omitted when zero fixtures are recorded or when fallback occurs.
- **`pdnc.speakerAccuracy.<NovelSlug>`**: per-novel quotation speaker accuracy for each of the 28 PDNC novels.
- **`pdnc.characterRecall`**, **`pdnc.characterRecall.dev`**, **`pdnc.characterRecall.heldOut`**: micro-averaged
  character recall against `character_info.csv` (`Main Name` or any listed alias matched by a discovered character)
  across all 28 novels, the 25 development novels, and the 3 held-out novels.
- **`pdnc.characterPrecision`**, **`pdnc.characterPrecision.dev`**, **`pdnc.characterPrecision.heldOut`**: micro-averaged
  cluster-level character precision (unique valid discovered clusters divided by total discovered clusters) across all 28
  novels, the 25 development novels, and the 3 held-out novels. A discovered character cluster counts as valid only when
  its normalized `mainName` and `aliases` resolve to exactly one distinct ground-truth character ID, and each canonical
  ground-truth character ID counts at most once; clusters matching zero characters (noise), multiple characters
  (conflation), or an already-matched ground-truth character (additional duplicate/split clusters) remain in the
  denominator and count as false positives.
- **`pdnc.characterF1`**, **`pdnc.characterF1.dev`**, **`pdnc.characterF1.heldOut`**: harmonic mean of
  `pdnc.characterPrecision` and `pdnc.characterRecall` across overall, development, and held-out splits.
- **`pdnc.mapEdgeAgreement`**, **`pdnc.mapEdgeAgreement.dev`**, **`pdnc.mapEdgeAgreement.heldOut`**: micro-averaged
  Sørensen–Dice F1 agreement between undirected `'talks-to'` relationship map edges
  (`buildRelationshipMap({ ..., kinds: ['talks-to'] })`) and unique unordered PDNC speaker-addressee pairs from
  `quotation_info.csv` (`2 × agreeingEdges / (totalTalksToMapEdges + totalAddresseePairs)`), evaluated across all 28
  novels, the 25 development novels, and the 3 held-out novels. Co-appearance (`'appears-with'`) and kinship/role
  (`'explicit'`) remain separate edge types in the relationship map and are excluded from this score so that
  speaker-to-addressee edges are compared like with like against PDNC addressee pairs. A `'talks-to'` edge agrees only
  when both endpoints resolve to distinct, unambiguous ground-truth character clusters whose canonical pair appears in
  the novel's ground-truth speaker-addressee pairs.

### Development vs. held-out split

- **Development novels (25 novels; 34,025 quotations, 1,006 characters)** — used for local evaluation and rule tuning:
  `AHandfulOfDust`, `APassageToIndia`, `ARoomWithAView`, `AlicesAdventuresInWonderland`, `DaisyMiller`, `Emma`,
  `HardTimes`, `HowardsEnd`, `MansfieldPark`, `NightAndDay`, `NorthangerAbbey`, `OliverTwist`, `Persuasion`,
  `SenseAndSensibility`, `TheAgeOfInnocence`, `TheAwakening`, `TheGambler`, `TheInvisibleMan`, `TheManWhoWasThursday`,
  `TheMysteriousAffairAtStyles`, `ThePictureOfDorianGray`, `TheSportOfTheGods`, `TheSunAlsoRises`,
  `WhereAngelsFearToTread`, `WinnieThePooh`.
- **Held-out novels (3 novels; 3,106 quotations, 222 characters)** — evaluated only by the score runner and never used
  for tuning:
  `AnneOfGreenGables`, `PrideAndPrejudice`, `TheSignOfTheFour`.

### Split reporting and tuning rules

- Tune rules and heuristics exclusively against the **25 development novels** (`pdnc.speakerAccuracy.dev`,
  `pdnc.characterRecall.dev`, `pdnc.characterPrecision.dev`, `pdnc.characterF1.dev`, and `pdnc.mapEdgeAgreement.dev`).
- Never inspect or tune on held-out novel annotations (`AnneOfGreenGables`, `PrideAndPrejudice`, `TheSignOfTheFour`);
  only the score runner reads them to report `pdnc.speakerAccuracy.heldOut`, `pdnc.characterRecall.heldOut`,
  `pdnc.characterPrecision.heldOut`, `pdnc.characterF1.heldOut`, `pdnc.mapEdgeAgreement.heldOut`, and overall scores.
- `npm run check:pdnc -- --require-corpus` enforces zero leakage of PDNC novel slugs, titles, `.suites/pdnc` paths, or
  distinctive character names into application code (`src/`, `public/`, `index.html`, `test/` outside `test/scores/`,
  and `e2e/` outside `e2e/scores/`).
- `npm run scores:report` (`scripts/scores-report.mjs`) regenerates the PDNC section of [`docs/SCORES.md`](SCORES.md)
  from `scores/baseline.json` (pass `-- --check` to verify it has not drifted).

### PDNC AI evaluation, recorded fixtures, and live workflow (`scripts/pdnc-ai.mjs`, `scripts/pdnc-record-ai.mjs`)

Katha evaluates optional AI speaker refinement on all 28 PDNC novels (25 development, 3 held-out) using the same
story-refinement pipeline as the reader (`src/ai/story-refinement.ts`):

1. **Chapter-by-chapter no-spoiler evaluation (`scripts/pdnc-ai.mjs`)**: Each novel is segmented deterministically into
   contiguous chapters (`splitNovelIntoChapters`). For every chapter, only the text up to that chapter's end
   (`novelText.slice(0, chapter.endOffset)`) is analyzed by rules and passed to `buildChapterAiAnalysisRequest`. Only
   `high`-confidence rule speakers and addressees are locked; unattributed, `low`-confidence, and `medium`-confidence
   quotations (such as pronoun tags and action beats) are eligible for AI refinement via `validateAndFilterAiResponse`
   and `mergeAiAnalysisWithRules`, falling back to the rule attribution whenever AI returns `null` or omits a quote.
2. **Recorded fixtures (`scores/fixtures/pdnc/`)**: `npm run scores:pdnc:record` (`scripts/pdnc-record-ai.mjs`) runs the
   selected text AI provider (`--provider <id>`, default `anthropic`, supporting `anthropic`, `openai`, `google`,
   `openrouter`, `groq`, `mistral`, `deepseek`, `xai`, `together`, and `local`; omitting `--model` resolves each
   provider's catalog default from `src/ai/text-provider-catalog.ts`) chapter by chapter with explicit `maxTokens`
   (`8192`) and `timeoutMs` (`90_000`) overrides, bounded exponential-backoff retries on transient `RATE_LIMIT`,
   `OVERLOADED`, and `TIMEOUT` errors, and optional `--resume` support (reloading valid existing `<NovelSlug>.json`
   fixtures and skipping chapters whose `requestKey` is already recorded). Default Anthropic fixtures live directly under
   `scores/fixtures/pdnc/<NovelSlug>.json` (with `scores/fixtures/pdnc/manifest.json`), while additional providers write
   to `scores/fixtures/pdnc/<provider>/<NovelSlug>.json`. Only the validated structured `AiStoryAnalysisResponse` per
   chapter is saved, keyed by novel slug, chapter number, and `computeAiRequestKey(request)`. Every file is checked by
   `assertFixtureContainsNoSecrets` so no API key or secret header can ever be written. Fixtures must come from real
   model runs—never hand-written.
3. **Free, offline CI replay (strict by default when fixtures exist)**: CI's `scores` job runs `npm run scores:pdnc`,
   which replays recorded fixtures through `createFixtureAiProvider` with zero network calls and writes `.scores/pdnc.json`
   once at the end only after both rule-based and AI phases finish cleanly (deleting any stale `.scores/pdnc.json` first).
   AI metrics (`pdnc.speakerAccuracy.ai*` and `pdnc.mapEdgeAgreement.ai*`, plus per-provider
   `pdnc.speakerAccuracy.ai.<provider>.*` and `pdnc.mapEdgeAgreement.ai.<provider>.*` for any discovered
   `scores/fixtures/pdnc/<provider>/` subdirectories) are emitted **only** when backed by complete recorded fixtures
   (at least one replayed AI chapter and zero chapter fallbacks); when zero fixtures exist, those AI keys are omitted.
   Whenever a provider directory (default `scores/fixtures/pdnc/` or any `scores/fixtures/pdnc/<provider>/`) contains
   recorded fixtures, strict fixture validation is enabled by default so CI fails with an error naming the novel,
   chapter, and stale `requestKey` if any chapter fixture is missing or out of date (leaving no `.scores/pdnc.json` on
   disk). Pass `--strict-fixtures` (optionally paired with `--provider <id>`, default `anthropic`) to require complete
   recorded fixtures for the target provider even if zero fixtures exist yet. Pass `--allow-fixture-fallback` for
   partial local or workflow recording runs (cannot be combined with `--strict-fixtures`); partial-fallback providers
   still omit incomplete AI metrics from `.scores/pdnc.json`. `npm run scores:check` fails if any rule-based or
   recorded AI score drops below `scores/baseline.json`.
4. **Manual live evaluation workflow (`.github/workflows/pdnc-ai-eval.yml`)**: Triggered strictly by `workflow_dispatch`
   (never on `pull_request` or `push`), with `permissions: {}` at the workflow level, concurrency protection, and a
   180-minute `live-eval` job timeout. When the selected provider's repository secret (`ANTHROPIC_API_KEY`,
   `OPENAI_API_KEY`, `GEMINI_API_KEY` or `GOOGLE_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `MISTRAL_API_KEY`,
   `DEEPSEEK_API_KEY`, `XAI_API_KEY`, or `TOGETHER_API_KEY`) is absent, both the workflow and `npm run scores:pdnc:record`
   exit cleanly with `skipped: no key`. To record real fixtures across all 28 novels and close Milestone 4 or benchmark
   another provider:
   - The repository owner ensures the selected provider's repository secret is configured and dispatches **PDNC AI Live
     Evaluation** (`provider`: choice of `anthropic` [default], `openai`, `google`, `openrouter`, `groq`, `mistral`,
     `deepseek`, `xai`, or `together`; `model`: optional, empty uses the provider's catalog default from
     `src/ai/text-provider-catalog.ts`; `novels`: empty for all 28 novels, or a comma-separated subset for a partial
     test/resume run; optional `resume: true` to continue from existing valid fixtures).
   - The `live-eval` job (`permissions: { contents: read }`, `timeout-minutes: 180`, `persist-credentials: false`) maps
     only the selected provider's secret into the step environment (never echoed or logged), records real model fixtures
     via `npm run scores:pdnc:record -- --provider <provider>` (adding `--model`, `--novels`, and `--resume` only when
     set), and verifies offline replay via `npm run scores:pdnc -- --strict-fixtures --provider <provider>` on full runs
     (or `npm run scores:pdnc -- --allow-fixture-fallback --provider <provider>` when `inputs.novels` is non-empty).
   - **Full runs only (`inputs.novels` empty)**: `scripts/pdnc-record-ai.mjs --apply-replayed-scores --provider <provider>`
     reads `.scores/pdnc.json` and raises `pdnc.speakerAccuracy.ai` (or `.ai.<provider>`) and `pdnc.mapEdgeAgreement.ai`
     (or `.ai.<provider>`) overall/dev/held-out entries in `scores/baseline.json` (raise-only; if neither speaker
     accuracy nor map edge agreement beats rule-based overall, it records that clearly in the step summary and leaves
     `scores/baseline.json`, `docs/SCORES.md`, and `ROADMAP.md` unchanged), regenerates `docs/SCORES.md`, and for the
     default `anthropic` provider ticks the M4 speaker accuracy box in `ROADMAP.md` when AI beats rule-based on both dev
     and held-out novels and ticks the M5 map edge agreement box when dev and held-out both reach at least 70%.
   - **Partial runs (`inputs.novels` non-empty)**: The workflow skips `--apply-replayed-scores`, writes a clear
     partial-run notice to the step summary, and uploads the recorded fixtures without modifying `scores/baseline.json`,
     `docs/SCORES.md`, or `ROADMAP.md`.
   - `scores/fixtures/pdnc`, `scores/baseline.json`, `docs/SCORES.md`, `ROADMAP.md`, and `.scores/pdnc-ai-report.md`
     (when generated) are checked with `scripts/pdnc-record-ai.mjs --verify-no-secrets --provider <provider>` and
     uploaded as a workflow artifact.
   - The final `publish-fixtures` job (the only job granted `permissions: { contents: write }`) re-runs
     `--verify-no-secrets` over `scores/fixtures/pdnc`, `scores/baseline.json`, `docs/SCORES.md`, `ROADMAP.md`, and the
     artifact's `.scores/pdnc-ai-report.md` (when present) before committing, then commits and pushes those changes using
     the default `GITHUB_TOKEN` to a new branch `pdnc-ai-fixtures/<run id>` (never pushing to `main` and never opening a
     PR automatically). The repository owner opens or merges the pull request from `pdnc-ai-fixtures/<run id>` after
     normal `pull_request` CI and the **CI passed** gate succeed.
   Prompt design and tuning must never inspect or tune on the 3 held-out novels.

## 1 MB EPUB open-latency CI gate (`npm run bench:open`)

`npm run bench:open` (`scripts/bench-open.mjs`) is both a CI gate in the `scores` job (`.github/workflows/ci.yml`) and a
local performance benchmark that measures how fast Katha opens a realistic ~1 MB EPUB 3 from action to first visible,
readable page on the Pages build (`vite build --mode pages`, served locally under `/katha/` in Playwright's Chromium).

- **CI execution order**: runs `npm run bench:open -- --skip-build --skip-lighthouse --assert-max-ms=1000` after
  `npm run build:pages` (and after `scores:w3c`, `scores:daisy`, and `scores:pdnc`, which rely on the root-base `dist/`
  build) and before `npm run scores`.
- **Generated fixture**: synthesized in memory at runtime (no large binary checked into the repo) — 1,060,412 bytes
  (~1.01 MiB / 1035.6 KiB) with 40 XHTML chapters, 12 deterministic 168×168 RGB PNGs, 2 CSS stylesheets, OPF package,
  and EPUB 3 `nav.xhtml`.
- **Measurement**: uses User Timing marks (`katha:open-start` → `katha:first-page-rendered`, measured via
  `katha:open-to-first-page` on `requestAnimationFrame` after `showReaderView`) plus visible chapter text verification
  inside the chapter iframe (no fixed sleeps). Runs 5 iterations by default and writes `reports/bench-open.json`
  (git-ignored), logging median, worst, and all per-run timings.
- **CLI flags** (`scripts/bench-open.mjs`):
  - `--runs N` / `--runs=<N>`: number of benchmark iterations (default `5`).
  - `--skip-build`: reuse the existing `dist/` Pages build.
  - `--skip-lighthouse`: skip the Lighthouse open-book timespan step (used in CI where `npm run lighthouse` already runs
    separately).
  - `--assert-max-ms=<N>` / `--assert-max-ms N`: require both cold import and library reopen medians to be strictly under
    `<N>` ms (CI uses `--assert-max-ms=1000`), write `.scores/bench-open.json`, and exit non-zero if either median reaches
    or exceeds `<N>` ms. Local invocations without `--assert-max-ms` keep diagnostic exit-0 behavior and do not write
    `.scores/bench-open.json`.
- **Deterministic baseline metric** (`.scores/bench-open.json` → `scores/latest.json`, checked against
  `scores/baseline.json`):
  - `benchOpen.underOneSecond`: `1` when both cold import and library reopen medians are strictly under 1000 ms, else `0`.
    Recording a binary threshold-pass metric rather than raw millisecond timings avoids false CI drift failures under
    `scripts/check-scores.mjs`'s strict `EPSILON = 1e-9` comparison.
- **What it reports** (median, worst, and per-run timings across runs):
  1. Cold import of the 1 MB EPUB (`#epub-file-input`)
  2. Library reopen of the 1 MB EPUB from IndexedDB
  3. Lighthouse "open book" timespan on the 1 MB EPUB (Performance score and Total Blocking Time; skipped with
     `--skip-lighthouse`)

### Before / after optimization measurements

Measured on the same headless Chromium build (5 runs for `npm run bench:open`; single run for `npm run lighthouse` on the
bundled Harbor Light fixture):

| Benchmark / Metric | Before (median / worst) | After (median / worst) |
| --- | --- | --- |
| 1 MB EPUB cold import (`katha:open-to-first-page`) | 170.2 ms / 187.0 ms | 158.5 ms / 162.7 ms |
| 1 MB EPUB library reopen (`katha:open-to-first-page`) | 93.5 ms / 95.7 ms | 79.2 ms / 93.0 ms |
| 1 MB EPUB Lighthouse open-book timespan — Performance | 68 / 65 | 81 / 79 |
| 1 MB EPUB Lighthouse open-book timespan — Total Blocking Time | 532.2 ms / 587.7 ms | 292.3 ms / 344.5 ms |
| Harbor Light (`npm run lighthouse`) — Library screen Performance | 98 | 100 |
| Harbor Light (`npm run lighthouse`) — Open book timespan Performance | 83 (TBT 370 ms, reflow 37 ms, CLS 0.065) | 98 (TBT 110 ms, reflow 0 ms, CLS 0) |
| Harbor Light (`npm run lighthouse`) — Reading screen A11y / BP / PWA | 100 / 100 / 100 | 100 / 100 / 100 |

## Lighthouse 95+ CI gate (`npm run lighthouse`)

The CI `scores` job (`.github/workflows/ci.yml`) gates Milestone 6's Lighthouse 95+ requirement on the GitHub Pages
bundle (`vite build --mode pages`, served locally under `/katha/`), auditing the realistic 1 MB EPUB 3 fixture
(`The Saltwater Almanac`, shared with `scripts/bench-open.mjs`: 40 chapters, 12 PNG plates, 2 CSS stylesheets):

- **CI execution order**: runs `npm run build:pages` and
  `npm run lighthouse -- --skip-build --assert-min=95 --assert-categories=libraryPerformance,accessibility,bestPractices,pwa --runs=3`
  after `npm run scores:w3c -- --skip-build`, `npm run scores:daisy -- --skip-build`, and `npm run scores:pdnc` (so
  those suites share the default `./` `dist/` build) and before `npm run scores`.
- **CLI flags** (`scripts/lighthouse-run.mjs`):
  - `--skip-build`: reuse the existing `dist/` Pages build.
  - `--assert-min[=<N>]`: fail with a non-zero exit code if any asserted step category drops below `<N>` (defaults to
    `95` when omitted). Local `npm run lighthouse` without `--assert-min` keeps diagnostic exit-0 behavior while still
    writing `reports/lighthouse-report.{json,md}` and `.scores/lighthouse.json`.
  - `--assert-categories=<list>`: optional comma-separated subset of categories (`performance`, `libraryPerformance`,
    `accessibility`, `bestPractices`, `pwa`) to enforce with `--assert-min`. Omitting this flag asserts all categories.
    Categories omitted from `--assert-categories` are deterministically recorded as `0` in `.scores/lighthouse.json`
    (while their true median scores remain in `reports/lighthouse-report.{json,md}`), so noisy unasserted measurements
    cannot flip a `0` baseline to `1` on a lucky run under `scores:check`. CI currently enforces
    `libraryPerformance,accessibility,bestPractices,pwa` at 95+ while keeping `lighthouse.performance.min95` at `0` in
    `scores/baseline.json` until 1 MB EPUB open-book Total Blocking Time is reliably reduced to 95+ Performance.
  - `--runs=<N>`: repeat the 3-step flow + live-Chromium PWA audit `N` times (default `1`), taking the **median**
    Performance score across runs (selecting the representative run closest to the median open-book Performance score
    for detail sections) while taking the minimum (`worstScore`) for deterministic categories (Accessibility, Best
    Practices, PWA).
- **Deterministic baseline metrics** (`.scores/lighthouse.json` → `scores/latest.json`, checked against
  `scores/baseline.json`):
  - `lighthouse.performance.min95` (`1` when `performance` is asserted and both Library navigation and 1 MB EPUB Open-book timespan median Performance are `>= 95`, else `0`; currently `0` in `scores/baseline.json` because CI omits `performance` from `--assert-categories` while reporting the true open-book median in the Markdown report)
  - `lighthouse.libraryPerformance.min95` (`1` when Library navigation median Performance is `>= 95`, else `0`)
  - `lighthouse.accessibility.min95` (`1` when both Library navigation and Reading screen snapshot Accessibility are `>= 95`, else `0`)
  - `lighthouse.bestPractices.min95` (`1` when Library, Open-book, and Reading screen Best Practices are all `>= 95`, else `0`)
  - `lighthouse.pwa.min95` (`1` when the live-Chromium PWA audit score is `>= 95`, else `0`)
  - Missing or `null` category scores always evaluate as `0` (failure). Recording binary threshold-pass metrics rather
    than raw Performance integers avoids false CI drift failures under `scripts/check-scores.mjs`'s strict
    `EPSILON = 1e-9` comparison.

## Rules

- A check must test what the suite's test describes, not a shortcut that passes it. A test the harness cannot check
  automatically is counted as not covered, never as passed.
- PDNC is used for measuring, never for building: no speaker, name or alias from PDNC may be written into Katha's code
  or data, and no tuning may look at a novel's answers more than once per change. Tuning uses the 25 development novels
  only; keep the three held-out novels (`AnneOfGreenGables`, `PrideAndPrejudice`, `TheSignOfTheFour`) read only by the
  score runner.
- Credit: PDNC (Vishnubhotla, Hammond and Hirst, LREC 2022) and LitBank (Bamman et al.) are cited in `README.md`.
