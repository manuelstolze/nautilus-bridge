---
status: accepted
---

# Watcher settings are per-machine and live

The watcher limits are per-machine settings, read while the watcher runs, and their start flags are removed from `bridge watch` and `bridge view`. `bridge settings` changes them, and a live watcher reloads them before its next step; this keeps one source of truth while the viewer remains read-only (ADR 0012) and the change owner can control the watcher from any terminal (ADR 0034).
