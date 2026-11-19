---
status: accepted
---

# Commits and branches use the ticket as their scope

A recorded change uses its ticket as the scope in commit headers and default branch names. When no ticket is set, it uses `<ticket key>-0` if Charts resolves a ticket key for the repository; otherwise it uses the change ID. When the scope differs from the change ID, each commit keeps the change ID in a `Change:` trailer.

## Considered options

- **Keep the repository key as the commit and branch scope.** Rejected: repositories can share a ticket project key, and their repository keys do not meet checks that require a tracker ticket.
- **Use the ticket as the change ID.** Rejected: changes without tickets still need unique Logbook IDs, and this would change the Logbook's identity rules.
- **Add a separate scope key.** Rejected: it would duplicate ticket data and would not follow the target repository's ticket rules.
