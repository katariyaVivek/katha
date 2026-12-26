# CLAUDE.md

Guidance for coding agents working on Katha. `AGENTS.md` points here; keep this the one copy.

Katha is built by autonomous agents. Read [`PRODUCT.md`](PRODUCT.md) for what it is and the rules that never bend,
[`ROADMAP.md`](ROADMAP.md) for what to do next, and [`docs/TEST_SUITES.md`](docs/TEST_SUITES.md) for how it is
measured.

## Stack

TypeScript (strict), Vite, Vitest, Playwright with axe-core, Node 22. A web app and installable PWA with no server:
everything runs in the browser. Dependencies must be MIT, Apache 2.0, BSD or ISC licensed and actively maintained;
add one only when it saves real work, and say why in the PR. Dev-only MPL-2.0 exceptions (`@axe-core/playwright`,
`axe-core`, and `lightningcss` platform binaries) are explicitly allowlisted in `scripts/check-licenses.mjs` and
rejected if used as runtime dependencies.

## Module layout

- **`index.html`**: Minimal HTML shell holding the `<head>` (including the strict Content-Security-Policy and
  `no-referrer` meta tags), skip link, `<main id="app" tabindex="-1">`, and `/src/main.ts` entry script.
- **`src/renderer/`**: EPUB renderer boundary (`index.ts`, `contract.ts`), security pipeline (`zip-validator.ts`,
  `sanitizer.ts`), sentence anchoring (`sentence-anchor.ts`), vendored `vendor/foliate-js/`, and the `foliate-js`
  adapter composed from focused modules:
  - `foliate-adapter.ts` — thin `FoliateBookRenderer` entry point composing the modules below
  - `foliate-loader.ts` — archive validation, `FoliateLoader`, metadata normalization, `inspectEpubMetadata`
  - `foliate-toc.ts` — TOC tree normalization, spine fallback, and href/label helpers
  - `foliate-styles.ts` — reader content stylesheet `blob:` lifecycle and `<head>` injection
  - `foliate-scroll.ts` — scrolled-mode scrolling and keyboard scroll routing
  - `foliate-position.ts` — initial CFI resolution, `relocate` tracking, and no-spoiler `readPrefixText`
  - `foliate-navigation.ts` — section, href/fragment, and page navigation
  - `foliate-lifecycle.ts` — custom element mounting, frame titles, chapter link handling, and session teardown
- **`src/ui/`**: DOM-rendered UI modules mounted inside `<main id="app">`:
  - `app-controller.ts` — coordinates stores, renderer sessions, view transitions, and persistence hooks
  - `status-region.ts` — `#page-heading`, `#status-region`, and `#error-region` live banners
  - `library-view.ts` — `#library-view` dropzone, file picker, and saved book list
  - `reader-view.ts` — `#reader-view` composition, TOC open state, and reader keyboard shortcuts
  - `reader-toolbar.ts` — reader navigation, TOC toggle, and layout selector toolbar
  - `toc-panel.ts` — `#toc-panel` landmark, nested TOC rendering, and active-item synchronization
  - `reader-viewport.ts` — `#reader-viewport` book content region
- **`src/storage/`**: Local IndexedDB library store (including browser-only AI settings), reading position store, and reading preferences.
- **`src/ai/`**: Optional AI story-analysis provider contract (`types.ts`) and deterministic offline recorded-fixture provider (`fixture-provider.ts`) backed by `test/fixtures/ai/`.

## Commands

```sh
npm ci
npm run check         # typecheck, unit tests, license check, build: what CI's first job runs
npm run deps:licenses # offline package-lock.json license check (run by check)
npm run deps:audit    # npm audit --audit-level=moderate (needs network; run in CI)
npm run e2e           # Playwright and axe on the built app
npm run samples:fetch # Project Gutenberg sample EPUBs into .samples/ (needs network; -- --force to re-fetch)
npm run suites:fetch  # outside suites into .suites/ (needs network)
npm run scores        # writes scores/latest.json
npm run scores:clean  # removes stale .scores/*.json files from earlier local runs
npm run scores:check  # fails if any score is below scores/baseline.json
npm run scores:report # updates docs/SCORES.md PDNC report from scores/baseline.json
```

## Working rules

- **CI green is the only way into `main`.** Every PR passes `check`, `e2e` and `scores`. Never skip, delete or weaken a
  test, a check or a score to get green; fix the code.
- **Scores only go up.** When a PR raises a score, it updates `scores/baseline.json` in the same PR. A PR that lowers
  one is not merged, whatever else it adds.
- **Tests come with the change.** A feature comes with tests for it; a bug fix with a test that fails without it.
  Tests never use the network: suites come from `.suites/`, AI answers from recorded fixtures in `test/fixtures/ai/`.
- **No spoilers is a tested property.** Anything derived from the story is computed from the text before the reader's
  position only, and a test proves that adding later text changes nothing already shown.
- **Accessible first.** Every UI change is checked with the keyboard and the accessibility tree in Playwright and
  passes axe with zero violations, in every theme.
- **One piece of work per PR,** small enough to review in ten minutes, with a description saying what changed for the
  reader, why, and which scores moved. Update `ROADMAP.md` boxes and `docs/` in the same PR.
- **Before opening a PR,** check open PRs: never open one that changes a file another open PR changes; base it on the
  latest `main`.
- **Secrets never enter the repository.** The reader's API keys live only in their browser.
