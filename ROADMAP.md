# Roadmap

Each milestone is done only when every box is checked **and its scores are in `scores/baseline.json`**. Work on the
lowest unfinished milestone first; a later milestone's work may start only where it does not wait on an earlier one.
Tick a box in the PR that completes it. Outside test suites and how they are scored are in
[`docs/TEST_SUITES.md`](docs/TEST_SUITES.md).

## M0: Foundations

- [x] Choose the EPUB rendering approach (own renderer, or an MIT/Apache/BSD-licensed engine such as foliate-js) and
      record why in `docs/DECISIONS.md`
- [x] The suite harness: `npm run suites:fetch` downloads every outside suite at a pinned commit into `.suites/`
      (never committed), and `npm run scores` writes `scores/latest.json`
- [x] A Project Gutenberg sample library of five public-domain novels for tests and demos, fetched, not committed

## M1: Opens and reads any book

- [x] Open an EPUB from the file picker or by drag and drop; books kept in the browser (IndexedDB) for next time
- [x] Paginated and scrolled modes; font, size, line spacing, margins, themes (light, sepia, dark, high contrast)
- [x] Table of contents, footnotes as pop-ups, search in the book, bookmarks and highlights
- [x] The reading position is never lost (reload, close, crash), down to the sentence
- [x] Installable PWA that works offline
- [x] Score: **W3C EPUB 3 reading-system tests** at least 60% of the tests that have an automated check, and each
      automated check listed with the test it covers

## M2: Works for blind and low-vision readers

- [x] Every control reachable and usable from the keyboard and with a screen reader (tested through the accessibility
      tree in Playwright)
- [x] Read-aloud with sentence and word highlight, speed, voice, across chapters, with media session controls
- [x] Book semantics exposed: headings, lists, tables, image descriptions, language changes, page-list navigation
- [x] Score: **DAISY / epubtest.org accessibility test books**: at least 80% of their pass criteria checked
      automatically and passing
- [x] Score: zero axe-core violations on every screen, in every theme

## M3: Who's who (no AI)

- [x] Find the characters in the text read so far: names, titles, nicknames merged ("Elizabeth", "Lizzy",
      "Miss Bennet")
- [x] Attribute each quotation to its speaker with rules alone (explicit "said X", turn-taking, addressee cues)
- [x] Tap a name: who they are so far, first appearance, last appearance, how they relate to others
- [x] The no-spoiler guarantee as a test: analysis of a prefix never changes when text after it is added
- [x] Score: **PDNC speaker accuracy** on its public-domain novels, reported per novel and overall; and character
      list recall against PDNC's `character_info.csv`

## M4: Who's who with the reader's AI

- [x] Settings › AI: the reader adds their own key (Anthropic first), stored only in the browser; off by default
- [x] AI improves speaker attribution and character descriptions, sent only the text up to the reader's position
- [x] Recorded AI answers (fixtures) make every test deterministic and free in CI; a live evaluation runs only when the
      selected provider API key secret exists
- [ ] Score: PDNC speaker accuracy with AI above the rule-based score

## M5: Draws the story

- [x] Relationship map that grows as the reader reads, readable by a screen reader as a list
- [x] Family tree where the book has families; timeline of events read so far
- [x] Illustration of the current scene from the reader's image model, marked as AI-made, with alt text
- [ ] Score: relationship map edges agree with PDNC addressee pairs at least 70%

## M6: Polish

- [x] Lighthouse 95+ for performance, accessibility, best practices and PWA on the reading screen
- [x] Opening a 1 MB EPUB shows the first page in under one second on CI's machine
- [x] Published to GitHub Pages from `main`
