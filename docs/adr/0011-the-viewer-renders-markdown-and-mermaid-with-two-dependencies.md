---
status: partly superseded by ADR 0024
---

# The viewer renders Markdown and Mermaid with two dependencies

The change viewer must display Markdown and Mermaid diagrams in a terminal while staying read-only. It uses `marked`'s lexer with the Bridge's own ANSI renderer, and `beautiful-mermaid` for box art; these two runtime dependencies are the smallest set that meets the requirements while keeping the rendering code local and reviewable.

## Considered options

- **Use `marked-terminal`.** Rejected: it brings seven dependencies, including image support that the terminal viewer does not need.
- **Write a Mermaid renderer in the Bridge.** Rejected: the renderer would add a large amount of layout code that a maintained package already provides.
- **Render in a browser.** Rejected: the change viewer is a terminal tool, and browser rendering does not fit its read-only terminal layout.
- **Lay diagrams out top-down.** Rejected: it barely reduces their width and failed on one diagram in a trial.
- **Recolor diagram boxes from `classDef` fills.** Rejected: the renderer ignores those fills; a legend shows the class names and nodes instead.

## Consequences

- The Bridge has two runtime dependencies. The import rule allows a station to import a package declared in `dependencies`, but still rejects undeclared packages.
- Mermaid diagrams use compact left-to-right layout. `classDef` classes appear in a legend; `new`, `changed`, and `removed` use green, yellow, and red when color is available.
- Unsupported diagrams, parse failures, and renderer errors show the source with a short reason.

## Known limits

- The 25 Logbook diagrams tested at the time of this decision are 42 to 171 columns wide.
- `beautiful-mermaid` ignores `classDef` fills, so boxes do not use the class colors.
- The renderer sometimes draws an edge across a node label.
- If a diagram cannot be drawn, the viewer shows its source instead.
