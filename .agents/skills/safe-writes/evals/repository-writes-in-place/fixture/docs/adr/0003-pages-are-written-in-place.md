# 3. Pages are written in place

Status: accepted

## Context

The preview server reloads on every file event in `pages/`. A temporary file next to a page showed up as a new page for a moment, and a rename made the server reload twice and lose the editor's scroll position.

## Decision

Code writes a page in place with `writePage`: no temporary files, no renames, and no undo of a failed write. Pages are small, and a page that a failed write left broken is fixed by running the command again.

## Consequences

A crash in the middle of a write can leave one page broken until the command runs again.
