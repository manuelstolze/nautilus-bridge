---
status: accepted
---

# Review is a separate step, not the implementation agent's

Partly replaces ADR 0010, in which the implementation agent opened the merge request once every check passed and no code review finding was open.

No implementation agent reviews its own branch. The delegation prompt is the same for every harness type: it contains no code review, ends the report with the warning that code review is not automated yet, and the agent opens the draft merge request once its checks pass. Until a separate review step exists, the change owner reviews each merge request against the approved specification.

Three reasons led to this. A review by the agent that wrote the code is the weakest form of review, because it shares the author's blind spots. The harness types were inconsistent: a Claude agent reviewed its branch while a Pi agent only showed the warning, so a merge request's quality depended on the harness type. And an independent review step, separate from the implementation agent, is planned, so the self-review would be replaced anyway.

## Considered options

- **Keep Claude's self-review.** Rejected: the review stays weak, and the harness types stay inconsistent.
- **Add a self-review for Pi.** Rejected: both harness types would then do the weakest form of review, and the work would be replaced by the independent review step.
