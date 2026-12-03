---
name: bridge-charts-onboard
description: Guide the change owner through adding a new repository, system, or external entry to Nautilus Charts. Use when the change owner asks to ingest, register, onboard, or add a new Charts entry, or bridge-specify hands off a repository that is not in Charts. Not for updating an existing entry.
---

# Onboard a new Charts entry

This skill gathers the facts for one new Charts entry, proposes its field values, gets them confirmed in one round, and hands off the write. It never writes catalog files, and it never stages or commits catalog data. It never updates an existing entry: for that, stop and direct the change owner to [`bridge-charts`](../bridge-charts/SKILL.md).

Handle one entry per request. When the request names several, ask which one to handle first and wait.

## Find Charts

Find the `charts` command and the registered catalogs as [`bridge-charts`](../bridge-charts/SKILL.md#find-charts) describes, and follow its command rules there. Run every search meant to cover all of Charts once per catalog from `charts catalog list --json`. Find the `logbook` command the same way `bridge-specify` does.

## Pick the catalog and type

1. Ask the change owner which listed catalog the new entry goes into, unless they named one.
2. Settle the entry type: `repository`, `system`, or `external`. Ask when the request does not make it clear.
3. Get the new entry's ID from the change owner. For a repository, also get its remote or its local path, and ask for a repository key. Never make up an ID.

## Find sibling entries

A *sibling entry* is an existing Charts entry similar to the new one. Its fields are the starting point for the proposals.

Search in this order, and stop at the first step that finds any sibling entry:

1. **Remote group path.** Take the new remote's group path, such as `group/subgroup` from `git@gitlab.example.com:group/subgroup/repo.git`. Search it once per catalog with `charts find "<group path>" --catalog <name> --json` and keep the entries whose `remote` has the same group path.
2. **Local parent folder.** Take the parent folder of the new local path. For each repository in each catalog, read its `local_path` with `charts show <id> --json`, and keep the entries whose local path has the same parent folder.
3. **Catalog and system.** When the change owner named a system, run `charts find --catalog <chosen catalog> --system <system> --json` and keep its repositories, or its systems and externals for a new system or external.

Skip a step that lacks its input, such as step 1 without a remote. From the sibling entries, propose `system`, `owner`, `ticket-key`, `default-branch`, and `depends-on`. When the sibling entries disagree on a field, show the values with the entries they come from and propose none.

When no step finds a sibling entry, ask the change owner to name an entry to copy from, and use it as the only sibling entry. If they name none, continue without sibling proposals.

## Read or clone the repository

Skip this section for a system or external.

When the repository has a local checkout:

- Draft the description only from its `README` or `catalog-info.yaml`.
- Propose dependencies only from code in the checkout that reads another Charts entry, such as a Terraform data source that reads another entry's resources. Name the file and line for each, and the Charts ID it points to.

Mark the description and every dependency as proposals. Neither is recorded until the change owner confirms it.

When the repository has no local checkout:

1. Propose the sibling entries' local parent folder as the clone target. Without sibling entries, or when their parent folders differ, ask the change owner for the folder.
2. Show the remote and the target folder, and ask the change owner to confirm both. Clone only after that confirmation, only the confirmed remote, and only into the proposed or the confirmed folder:

   ```sh
   git clone "$REMOTE" "$PARENT_FOLDER/<repository folder>"
   ```

3. Then read the clone as a local checkout. The clone stays; it becomes the entry's local path ([Constitution Article IV](../../../CONSTITUTION.md#iv-the-bridge-stays-within-its-responsibilities), ADR 0033).

Clone nothing without confirmation. Fetch from, push to, or contact no remote other than that one clone. Never show or record a URL with credentials in it: when a remote or a local Git remote holds a password or token, say that it holds credentials and ask the change owner for a credential-free remote.

## Check ID and key

1. Search the ID once per catalog with `charts find "$ID" --catalog <name> --json` and compare exact IDs. If any entry has it, show its type and name and stop. For an existing entry, direct the change owner to `bridge-charts`. Charts IDs are unique across all entry types.
2. When the change owner supplied a repository key, check that it has the form in [ADR 0003](../../../docs/adr/0003-change-ids-use-a-repository-key.md); if it does not, ask for another key. Then check it once per catalog with `charts find "$KEY" --catalog <name> --json` and against `logbook list --json`. Compare exact repository `key` fields. Report every conflict with the entry or change that holds the key, and ask the change owner for another key or to leave it out. If the Logbook is unavailable, ask the change owner to leave the key out or stop.

When the change owner supplied no key, suggest one through [Suggest a repository key](../bridge-charts/SKILL.md#suggest-a-repository-key) and show it in **Confirm in one round** as a suggestion. Only the change owner's confirmation makes the key usable; without it, leave the key out.

## Confirm in one round

Show every proposed value at once, in one list:

- the catalog, type, and ID
- for a repository: name, description, key, remote, local path, `system`, `owner`, `ticket-key`, `default-branch`, `depends-on`, status, and tags
- for each value, where it comes from: the change owner, a named sibling entry, the README or `catalog-info.yaml`, a named file in the code, or the key suggestion

Ask the change owner to confirm, change, or drop each value in one answer. Apply their changes without a second round, unless a changed ID or key needs the check in **Check ID and key** again. Never record a value the change owner has not confirmed: leave it out.

## Hand off

1. For a repository, load [`bridge-charts`](../bridge-charts/SKILL.md) and add the entry with the confirmed values. The confirmation is the approval: do not ask for a second general approval. `bridge-charts` reports the result.
2. For a system or external, hand the confirmed values to Charts' own skill at `nautilus-charts/.agents/skills/charts/SKILL.md`, in the Charts repository.
3. Never write, stage, or commit catalog files yourself. When the handoff fails, report its error and stop.
4. When `bridge-specify` handed off the repository, return to it after the handoff.
