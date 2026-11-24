---
status: accepted
---

# The viewer uses its own palette

Partly replaces ADR 0024, in its rule that the viewer writes only the 16 ANSI colours, follows the terminal's theme, and draws no background fills.

The change viewer draws with one fixed palette based on gruvbox dark, defined in `src/stations/viewer/ui/palette.ts`, and separates its areas with background fills instead of box borders: filled strips for the tab bar and status bar, surface shades for columns and cards, pills for statuses, and a filled selected row. The 16 ANSI colours could not draw surfaces: on the change owner's gruvbox dark terminal, ANSI black is the background, so every surface shade collapsed into it, and the boxed panels made the viewer look like a plain text tool rather than a modern app.

The viewer picks its colour depth from the environment once at start: 24-bit when `COLORTERM` is `truecolor` or `24bit`, the 256 colours when `TERM` contains `256color`, and the 16 ANSI colours otherwise. Each palette colour maps to the nearest colour of that depth: the exact value, the nearest of the 6×6×6 cube and the grey ramp, or a fixed table of the 16 colours. `NO_COLOR` turns all colours and text styles off; pills become words in brackets and fills become spaces.

## Considered options

- **Keep the 16 ANSI colours and the terminal's theme.** Rejected: surfaces cannot be drawn on a theme whose black is its background, and the viewer stays a bordered text tool.
- **A light and a dark palette with detection.** Rejected for now: the change owner uses one dark theme, and detecting the terminal background is unreliable across terminals and multiplexers.

## Consequences

- The viewer no longer follows the terminal's theme. A light terminal shows the dark palette.
- In terminals with only 16 colours, surface shades may collapse into the same colour. Pills, the selected row, and the accent still read.
- Every surface and strip pads to its full width, so no terminal background shows between fills.
