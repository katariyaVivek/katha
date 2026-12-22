# Outside test suites

Katha's quality is measured by suites written by others, so "better" is a number, not an opinion. Suites are
downloaded at a pinned commit into `.suites/` (git-ignored) by `npm run suites:fetch`; they are never copied into this
repository. Scores go to `scores/latest.json`; `scores/baseline.json` on `main` holds the best scores so far, and CI
fails any change that lowers one (`npm run scores:check`).

| Suite | Source | License | Measures | Score |
|---|---|---|---|---|
| W3C EPUB 3 reading-system tests | github.com/w3c/epub-tests (`tests/`, 211 tests) | W3C Software and Document License | That books render as the EPUB 3.3 spec requires | `w3c.passRate`: passing automated checks ÷ tests with an automated check, and `w3c.covered`: tests with an automated check ÷ all tests |
| DAISY accessibility test books (used by epubtest.org) | github.com/daisy/epub-accessibility-tests (`content/`) | see the repository | Screen-reader, read-aloud, navigation and semantics support | `daisy.passRate`, `daisy.covered`, as above |
| Project Dialogism Novel Corpus (PDNC) | github.com/Priya22/project-dialogism-novel-corpus (`data/`, 28 novels) | CC BY 4.0 | Who speaks each quotation; the characters of each novel | `pdnc.speakerAccuracy` (overall and per novel), `pdnc.characterRecall` |
| LitBank | github.com/dbamman/litbank | CC BY 4.0 | Character mentions and coreference in 100 novels | `litbank.entityF1` (from M3 on, optional) |
| axe-core | npm `@axe-core/playwright` | MPL 2.0 | Accessibility violations per screen | `axe.violations` (lower is better) |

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
Katha's pass rate next to theirs in `docs/SCORES.md` whenever `w3c.passRate` changes.

## Rules

- A check must test what the suite's test describes, not a shortcut that passes it. A test the harness cannot check
  automatically is counted as not covered, never as passed.
- PDNC is used for measuring, never for building: no speaker, name or alias from PDNC may be written into Katha's code
  or data, and no tuning may look at a novel's answers more than once per change. Keep three PDNC novels as a held-out
  set (`AnneOfGreenGables`, `PrideAndPrejudice`, `TheSignOfTheFour`) that only the score job reads.
- Credit: PDNC (Vishnubhotla, Hammond and Hirst, LREC 2022) and LitBank (Bamman et al.) are cited in `README.md`.
