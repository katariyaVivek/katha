# Katha design system

Katha is a book reader. The book is the product, and the interface sits around it. Each rule below aims at one result: a reader opens a panel, does the thing they came for, and goes back to the page without having to stop and work anything out.

All tokens live at the top of `src/style.css` in `:root`. Themes change only colours and the shadow tint. Every size, gap, radius and elevation is shared.

## What changed and why

The changes are listed in order of impact. Each names the principle it serves: Don Norman's affordance, feedback, constraints and mapping, and Steve Krug's "don't make me think".

| Area | Before | After | Why |
| --- | --- | --- | --- |
| **Phone sheets would not scroll** | On phones, the AI settings tab could not be scrolled. Search results, Contents, Notes, Bookmarks and Highlights had the same trap. | Inside a sheet, only the sheet scrolls. Inner boxes grow to full height. | An inner box with `overflow: auto` and `overscroll-behavior: contain` had nothing to scroll inside the sheet, but it still swallowed the swipe. The finger moved and nothing happened, which is a failure of *feedback*. A regression test now covers this. |
| **Status line** | The status line repeated every screen-reader announcement on screen, including each page turn ("Next page, Section 1 of 2, 40%"). | Page turns are announced to screen readers only; the footer already shows the position. Real events (book opened, note saved, Undo) still show. A spoken-only message never moves the page: the line keeps its space and hides its text. | *Feedback* should match the action. A message that narrates what the reader just did is noise (Krug). A floating toast was tried and rejected: it covered the toolbar, and its overlap broke the accessibility scans. |
| **Tabs** | Four tab bars (Contents, Settings, Notes, Who's who) were each styled differently. The tabs looked like separate buttons. | One segmented control: a recessed track with a raised white thumb on the chosen tab. | One look for one behaviour (*consistency*). A raised thumb in a track reads as "pick one of these" at a glance (*mapping*). |
| **Sheet header** | Two bordered text buttons ("Expand", "Close") plus a grab handle. | A grab handle, then a chevron and a × as round 44 px icon buttons with a hairline border. | Two text labels became two familiar symbols, so the row reads at a glance. The border keeps the 3:1 control contrast. The labels remain for screen readers. |
| **Copy** | The illustration hint ran to four lines. The alias appeared three times in Who's who ("Also called Elena", "Other names: Elena" and in the summary). | "Add an image API key in Reading settings, AI tab." Each alias appears once, under *Other names*. | Fewer words to read. Krug: cut half the words, then half again. |
| **Who's who card** | Borders between each block, link wells with hover fills and indented links. | Each card has one divider. Links align with the text, with a soft underline that darkens on hover. | Fewer boxes means fewer things to decode. Alignment on the text edge creates calm. |
| **Settings** | A–/A+ had unequal widths. The full-width "Reset defaults" button was as loud as the settings. The title kept a focus ring after opening. | The stepper is a symmetric button \| value \| button grid. Reset is a secondary button sized to its label. The title has no ring. | Rare, recoverable actions should be less prominent (*hide the ejector seat*). Equal targets make the stepper look symmetric (*mapping*). |
| **Search** | A full-width dark Search button sat under the field, with Clear beside it. | The field and a secondary Search button share one row. Clear is a quiet text button. | Enter already searches, so the field is the primary element. One strong element per panel. |
| **AI privacy note** | A bordered card titled "Before you save a key" appeared before the toggle. | The same text sits on a soft recessed background with no border. | The text still has to be visible: it is consent information. It no longer looks like a warning dialog. |
| **Tabs fit their labels** | Tabs could shrink below their label width, so "Display" or "Timeline" spilled past the tab edge. | Tabs never shrink below their label, and on very narrow screens the track wraps. | A label must sit inside its target, or the target stops reading as one control (*affordance*). |
| **Focus** | A heading focused by script (so screen readers land in the right place) showed a ring to mouse users. | No ring on `tabindex="-1"` headings. Every real control keeps its 2 px ring. | A focus ring on something you cannot act on misleads. Keyboard focus on controls is unchanged. |

## Spacing

The scale is a 4 pt base. Only these values are allowed:

| Token | Value | Typical use |
| --- | --- | --- |
| `--space-1` | 4 px | Icon to label, tight inline gaps |
| `--space-2` | 8 px | Between controls in a row, label to field |
| `--space-3` | 12 px | Inside compact containers, between fields |
| `--space-4` | 16 px | Panel and sheet padding, card padding |
| `--space-5` | 24 px | Between sections |
| `--space-6` | 32 px | Page gutters on wide screens |
| `--space-7` | 48 px | Large page-level separation |

Rules:

- Every `padding`, `margin`, `gap` and `inset` uses a token.
- A hairline nudge is written as `calc(var(--border-width) * n)` and never as a bare pixel value.
- Fixed control sizes snap to the 4 px grid. The touch target is `--target-min` (44 px).
- The stylesheet used 42 distinct raw spacing lengths before this change. It now uses none.

## Type

The scale has 7 sizes, 3 line-heights and 3 weights. Before this change there were 31 sizes, 12 line-heights and 4 weights.

| Token | Size | Use |
| --- | --- | --- |
| `--text-xs` | 12 px | Counters, badges, captions |
| `--text-sm` | 14 px | Labels, secondary text, panel body |
| `--text-md` | 16 px | Controls, body UI text |
| `--text-lg` | 18 px | Panel titles |
| `--text-xl` | 20 px | Section titles |
| `--text-2xl` | 24 px | Library headings |
| `--text-display` | 32–40 px (fluid) | Library page title |

| Token | Value | Use |
| --- | --- | --- |
| `--leading-tight` | 1.25 | Headings, buttons, single lines |
| `--leading-snug` | 1.4 | Labels, short UI paragraphs |
| `--leading-normal` | 1.5 | UI paragraphs. Book text uses the reader's own line-spacing setting. |

Weights:

- 400 (`--weight-regular`) for body text and serif headings.
- 500 (`--weight-medium`) for controls and labels.
- 600 (`--weight-semibold`) for small emphasis only.

The 700 weight is retired: at UI sizes it shouted.

Faces:

- UI text uses the system sans.
- Headings use Georgia, the gentle serif.
- Book text uses the reader's chosen font.
- The one relative size left is `0.875em` inside book content, kept on purpose so it scales with the reader's font size.

## Radius

| Token | Value | Use |
| --- | --- | --- |
| `--radius-sm` | 4 px | Tabs inside a track, badges |
| `--radius-md` | 8 px | Buttons, fields, cards, menus (the default `--radius`) |
| `--radius-lg` | 12 px | Popovers, the floating toolbar |
| `--radius-xl` | 16 px | Top corners of the bottom sheet (`--sheet-radius`) |
| `--radius-pill` | 999 px | Icon buttons, chips |

A nested radius should be the outer radius minus the padding between them. For example, an 8 px track with 4 px padding holds a 4 px tab.

## Elevation

There are three levels plus the sheet. Each is built from `--shadow-rgb` and `--shadow-k`, so every theme tints its own shadows:

- Dark themes deepen them (`k` = 2.6).
- Sepia warms them.
- High-contrast and forced-colours modes turn them off and rely on borders.

| Token | Use |
| --- | --- |
| `--elevation-1` | Raised thumb in a segmented control |
| `--elevation-2` | Menus, popovers, the floating bar |
| `--elevation-3` | Dialogs |
| `--elevation-sheet` | The bottom sheet (shadow cast upward) |

Buttons and fields have no shadow. Depth is reserved for things that float above the page.

## Interaction states

The same state looks the same on every control:

| State | Treatment |
| --- | --- |
| Hover | `--state-hover`: the foreground at 6 % over the surface |
| Selected (`aria-pressed` / `aria-expanded`) | `--state-selected-bg` (accent) with `--state-selected-fg`. A solid fill is required here: a selected toolbar button must differ from an idle one by at least 4.5:1 in every theme. A selected tab (`aria-selected`) uses the raised thumb instead (see Segmented control). |
| Focus | 2 px `--focus-ring` with a 2 px offset, on `:focus-visible` only |
| Disabled | `--state-disabled-opacity` (0.5) and the `not-allowed` cursor. A disabled item that needs explaining gets one line of hint text. |

Motion: `--motion-fast` (120 ms) and `--motion-base` (200 ms) are for things that move, such as sheets. Colour changes on buttons are instant: a fading colour makes a control look half-selected, and accessibility scans would measure the in-between colour. Under `prefers-reduced-motion`, all motion collapses to near zero.

## Components

**Button variants:**

| Variant | Look | Use |
| --- | --- | --- |
| Primary | Filled with the accent | At most one per view, e.g. Open book |
| Secondary | Soft fill, hairline border | Default actions |
| Quiet | No fill, no border, secondary text | A secondary action next to a stronger one, e.g. Clear beside Search |
| Icon | 44 × 44, pill radius, transparent with a hairline border | Sheet header |

All variants are at least 44 px tall.

**Segmented control:**

- A `surface-strong` track with 4 px padding and `radius-md`.
- Tabs of equal width, at least 36 px tall, `text-sm` medium.
- The selected tab is a raised `surface-elevated` thumb with `elevation-1`.
- In high contrast, the selected tab is accent-filled instead.

**Bottom sheet (phones):**

- A grab handle and an icon-button header.
- One scroll container, `.bottom-sheet-content`. Nothing inside it may scroll on its own axis.

**Status line:**

- Sits in the page flow above the book and never covers the toolbar or the text.
- Shows events the reader needs to know about. Narration of what they just did (page turns) is spoken but not shown.

## Icons

- 20 × 20 grid (`--icon-size`), drawn in `currentColor`.
- Outline strokes 1.75 px wide, with round caps and joins and no fills.
- Each icon sits optically centred in a 44 px target.
- An icon never stands alone as the only label of a control that has no tooltip. The control carries an `aria-label`.
- The set lives in `src/ui/icons.ts` and now includes `close`, `chevron-up` and `chevron-down` for the sheet header.

## Rules for new work

1. Use a token first. If no token fits, the design is probably wrong. Change the design before you add a value.
2. Give each view one strong element. Everything else is secondary or quiet.
3. Delete before you add. A label that repeats what an icon, heading or nearby text already says goes.
4. Inside a sheet, only the sheet scrolls.
5. Interactive things look interactive, and nothing else does.
