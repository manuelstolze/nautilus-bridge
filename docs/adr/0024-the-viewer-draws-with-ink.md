---
status: partly superseded by ADR 0025
---

# The viewer draws with Ink

Partly replaces ADR 0011, which kept the Bridge at two runtime dependencies, `marked` and `beautiful-mermaid`.

The change viewer draws its screens with Ink, a terminal UI framework for Node with flexbox layout, and React, which Ink builds on. Both are runtime dependencies at exact versions, so an update is a deliberate change. The viewer was moving towards a modern terminal UI with tabs, badges, and list and detail layouts. The hand-written panel layer measured, clipped, and placed every panel itself, so each new screen would have grown that layout code. Ink gives the layout, and the Bridge keeps only its own parts: a panel, a tab bar, a badge, a stacked bar, a selected row, and the help and warning lines.

The Bridge stays plain TypeScript that Node runs directly. Ink components are written with `React.createElement`, without JSX and without a build step, because Node's type stripping rejects JSX. The viewer uses only the 16 ANSI colours, reverse video, bold, and dim, so it follows the terminal's theme, and its panels keep the terminal background. Markdown and Mermaid still render through `marked` and `beautiful-mermaid` into styled lines, which Ink shows as they are.

## Considered options

- **Keep the hand-written panel layer.** Rejected: every new screen and layout would grow the code that measures, clips, and places panels.
- **OpenTUI.** Rejected: on Node it needs `--experimental-ffi`, it is before 1.0, and it ships native binaries.
- **A viewer in Rust with ratatui.** Rejected: it adds a second toolchain to the Bridge, and Rust has no Mermaid renderer to replace `beautiful-mermaid`.

## Consequences

- The Bridge has four direct runtime dependencies. Ink and React bring about 40 packages with them, among them the Yoga layout engine as WebAssembly.
- The viewer loads Ink only after its startup checks pass, so a viewer that cannot start reports it without loading the layout engine.
- Ink writes its own escape sequences: it splits combined style codes and redraws only the lines that change. Tests read styles per character instead of comparing escape sequences.
- 256-colour and truecolor codes, panel background fills, and mouse input stay out of the viewer.
