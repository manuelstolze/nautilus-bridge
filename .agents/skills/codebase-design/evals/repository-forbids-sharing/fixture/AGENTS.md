# AGENTS.md

notebook has two packages that ship and version separately: `packages/reader` and `packages/writer`.

- The packages never import each other, not even through relative paths. A helper both need is copied, with a comment naming the file it was copied from. See [ADR 0002](docs/adr/0002-packages-share-no-code.md).
