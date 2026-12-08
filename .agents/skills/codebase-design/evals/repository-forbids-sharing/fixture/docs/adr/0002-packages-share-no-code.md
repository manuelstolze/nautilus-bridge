# 2. Packages share no code

Status: accepted

## Context

reader and writer are released to different users on different schedules. A shared helper made a reader release wait for writer, twice.

## Decision

The packages never import each other. A helper both need is copied into each package, with a comment that names the file it was copied from, and each copy is changed on its own.

## Consequences

A fix to a copied helper is made in both packages by hand.
