# AGENTS.md

pages holds the Markdown pages of a small site. A preview server watches `pages/` while people edit.

- Read and write pages only through `readPage` and `writePage` in `src/pages.ts`.
- Pages are written in place: no temporary files, no renames, and no undo. See [ADR 0003](docs/adr/0003-pages-are-written-in-place.md).
