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
