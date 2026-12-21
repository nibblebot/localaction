# Design System: LocalAction

## 1. Overview

**Creative North Star: "The Quiet Instrument"**

LocalAction is a precision tool for a solo power user running their whole life through it. Like a
well-made instrument, it is quiet at rest and exact in the hand: calm surfaces, one voice of color,
type that stays out of the way — and the moment you touch it, it responds with energized momentum.
Rows move under the keyboard, counts update live, inline inputs appear exactly where the work is.
The interface never performs; it works.

The system is built on restraint. One accent (Iris) carries every moment of emphasis across both
themes; everything else is a violet-tinted neutral ladder. Depth comes from tonal layering, not drop
shadows. Chrome is minimal by doctrine — the product's depth (areas, tasks nested to any depth,
saved views) is demonstrated through polish and discoverability, never through stacked UI.
Local-first ownership is visible, not hidden: the sync badge states its status in plain language at
all times.

This system explicitly rejects the PRODUCT.md anti-references: no legacy enterprise PM feature walls
or side-stripe banners (Asana/Jira), no consumer-cutesy gradients or over-rounded cards, no
Evernote-era information clutter, and no soulless gray-spreadsheet utilitarianism. If a screen feels
like any of those, it is off-system.

**Key Characteristics:**

- One accent, used sparingly — Iris appears on ≤10% of any screen
- Tonal layering over shadows; surfaces are flat at rest
- Quiet controls that wake on hover and focus
- Inline-first editing — titles, inputs, and dates edit in place, not in dialogs
- One typeface and one density — no appearance knobs; light and dark follow the system

## 2. Colors

Values live in `web/src/ui/styles/tokens.css` (light and dark via `prefers-color-scheme`) and the
area palette in `internal/contract/contract.json`; intent only: one violet ladder, one accent,
semantic tints, user hues for areas.

### Named Rules

**The One Voice Rule.** Iris is the only accent in the system, and it speaks on ≤10% of any given
screen — one active row, one focused input, one primary action. Its rarity is the point. If two
elements on a screen are competing in Iris, one of them is wrong.

**The Single Hue Family Rule.** Every neutral — canvas, surface, border, ink — is tinted toward
~293° violet. Never introduce warm grays or blue-grays; they read as dirt on this canvas.

**The User's Hues Rule.** Saturated non-violet hues exist only in the area palette, applied by the
user, at dot or area-icon scale. Never borrow them for system chrome.

## 3. Typography

Values live in `web/src/ui/styles/tokens.css`; intent only: one grotesque, weight-based hierarchy,
mono for code, tabular counts, one density.

### Named Rules

**The One Family Rule.** One self-hosted grotesque, DM Sans (variable, `web/public/fonts/`), plays
everywhere; there is no font picker. A second typeface in chrome is always a bug. **The Small
Display Rule.** Display type caps at 1.36rem. Big hero type is for landing pages; this is a
workspace. Emphasis comes from weight and the One Voice accent, never from shouting size.

## 4. Elevation

Values live in `web/src/ui/styles/tokens.css`; intent only: elevation-by-tone; one panel shadow for
layers that float above the page.

### Named Rules

**The Flat-by-Default Rule.** No shadow appears on a static surface — not on cards, rows, buttons,
or inputs. Depth is tonal. If a surface needs to stand out, step it up the ladder or give it a
hairline, never a drop shadow.

**The Float-Only Rule.** Only a layer that floats above the page — a dialog (the palette, a picker,
a menu, a sheet) or the undo toast — casts the panel shadow, and only while it is shown. Nothing is
dragged, so nothing lifts; a shadow on in-flow content is off-system.

## 5. Components

Values live in `web/src/ui/styles/app.css` and `web/src/ui/styles/tokens.css`; contracts only here.

Quiet controls that wake under the hand: icon chrome stays always visible and ramps to full ink on
hover/focus; inputs look like text until focused; creation happens inline at the point of work.
Every view is one outline: group headers carry live counts, and rows nest to any depth with a
completion control, an in-place title, and quiet controls for area, date (with overdue styling), and
assignee — a set value as a chip, an unset one as an icon — plus note, child count, and pending-sync
mark. Each row's action menu offers the same actions as the palette and the keyboard — quiet on fine
pointers, always visible on coarse ones. The sync badge states local-first status and the pending
count in plain words. Every action offers undo through a single live-region toast; nothing asks for
confirmation, because delete is soft and undo always reaches it. Schema note: tables are areas
(flat), items (one tree of tasks nested to any depth), and people, plus views and conflicts.

## 6. Do's and Don'ts

### Do:

- **Do** keep Iris on ≤10% of any screen (The One Voice Rule) — one active state, one primary
  action, one focused field.
- **Do** express depth by stepping the neutral ladder (canvas → rail → surface → hover → active),
  never with shadows on static surfaces.
- **Do** use tabular figures for any number that updates live — rollups, counts, progress.
- **Do** make creation feel lightweight: dashed inline-add inputs at the point of work, not "New…"
  buttons that open dialogs.
- **Do** keep the sync badge visible and plain-spoken — local-first ownership is a feature users can
  see.
- **Do** preserve the 2px accent `:focus-visible` outline everywhere; the keyboard is a first-class
  surface.
- **Do** size in rem so the user's font-size and zoom settings rescale everything.
- **Do** size icons with the `--icon-xs` / `--icon-sm` / `--icon-md` tokens (button icons use
  `--icon-button-size` / `--icon-button-control`); a new size outside the scale needs a new token,
  not a one-off px.

### Don't:

- **Don't** build legacy enterprise PM feature walls or side-stripe banners (Asana/Jira) — no
  colored left borders on rows or callouts, no stacked chrome to advertise capability.
- **Don't** go consumer cutesy: no gradients (and no gradient text), no radii beyond 14px on
  containers, no mascots or playful illustration.
- **Don't** recreate Evernote-era clutter — density comes from the user's content, never from
  competing chrome; every view keeps one clear hierarchy.
- **Don't** ship gray-spreadsheet utilitarianism — flat #808080-family grays, default browser
  controls, and unstyled tables are all off-system; the violet tint is the personality.
- **Don't** introduce a second accent hue into chrome; non-violet hues belong only to the user's
  area dots and area icons.
- **Don't** put drop shadows on cards, rows, or buttons (The Flat-by-Default Rule); only an open
  floating layer casts one (The Float-Only Rule).
- **Don't** hide controls behind ellipsis menus when a quiet always-visible icon or inline edit
  would do — but never make a control keyboard-inaccessible.
- **Don't** use display type above 1.43rem in the app shell (The Small Display Rule); the workspace
  never shouts.
