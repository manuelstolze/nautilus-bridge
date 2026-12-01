---
status: accepted
---

# The onboard skill owns cloning a repository it brings into Charts

When the change owner adds a repository to Charts and it has no local checkout, the `bridge-charts-onboard` skill clones the confirmed remote into a local folder the change owner confirmed, and the clone stays. A local checkout lets the skill draft the description from the README and propose dependencies from the code, and the local path belongs in the Charts entry anyway. `bridge-charts` keeps its "never clone" rule and stays the single writer of repository entries. [Constitution Article IV](../../CONSTITUTION.md#iv-the-bridge-stays-within-its-responsibilities) lists this responsibility; readiness checks still use only temporary shallow clones (ADR 0019).

## Considered options

- **No cloning.** Rejected because without a checkout the change owner clones by hand, and the description and dependencies cannot be drafted.
- **Treat it as covered by the readiness clone.** Rejected because that clone is temporary and shallow, and this one stays at a path the change owner chose.
- **Clone inside `bridge-charts`.** Rejected because the change owner wants the guided fact-gathering kept apart from the write rules.
