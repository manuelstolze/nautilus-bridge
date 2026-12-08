# 4. The supervisor owns time limits

Status: accepted

## Context

Tools such as eslint and tsc run for very different times on different projects. Limits set in code were either too short for large projects or too long to help.

## Decision

toolbox sets no time limits in code: no `timeout` options and no timers that end a tool. The build supervisor enforces one limit for the whole command and reports it.

## Consequences

A tool that hangs is ended by the supervisor, not by toolbox.
