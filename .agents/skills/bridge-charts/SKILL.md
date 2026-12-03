---
name: bridge-charts
description: Update one repository entry in Nautilus Charts, or add one handed off with confirmed values. Use when the change owner asks to update an existing repository entry, or when bridge-specify or bridge-charts-onboard hands off a repository. For a new entry the change owner asks for, use bridge-charts-onboard.
---

# Add or update a repository entry

Use this skill only for repository entries: to update an existing entry, or to add one that `bridge-specify` or [`bridge-charts-onboard`](../bridge-charts-onboard/SKILL.md) hands off. When the change owner asks directly for a new entry, use `bridge-charts-onboard` instead. If the change owner asks for a system or external service, stop and tell them to use Charts' own `charts` skill in the Charts repository. Make no changes or writes. For a direct update request or an agreed handoff from `bridge-specify` or `bridge-charts-onboard`, the request is approval to add or update the entry. Do not ask for a second general confirmation. Ask only for missing details, a possible name match, confirmation of a repository remote, or which repository to handle first when several are named.

## Find Charts

1. Find the `charts` command on `PATH`. When `NAUTILUS_CHARTS` names a checkout, use `node "$NAUTILUS_CHARTS/bin/charts.js"` instead. A missing command means Charts is unavailable.
2. If Charts or its `charts` command is unavailable, explain this and stop without a change.
3. Run `charts catalog list --json` and keep the registered catalog names for this request. If the list is empty, stop and ask the change owner to create or clone a named catalog.
4. For a new repository entry, ask the change owner which listed catalog to use. For an update, find the entry's catalog before changing it.
5. Run commands with `--json` for results. If a `find` command fails, report the error and do not add an entry:

   ```sh
   charts find <text> --catalog <name> --json
   charts add repository <id> --catalog <name> --data '<JSON>' [--local-path <path>] --json
   charts show <id> --json
   charts set <id> --catalog <name> --data '<JSON>' [--local-path <path>] --json
   charts check --catalog <name> --json
   ```

   Use the listed catalog name for each `find`, `add`, `set`, or `check`. Run searches meant to cover all of Charts once per catalog. Exact-ID `show` can omit `--catalog`. Do not read or write entry TOML files or catalog registry files directly. Never stage or commit catalog data.

## Gather and check details

1. Get an explicit lowercase kebab-case repository ID and a description from the change owner. Ask for either value when it is missing. Never make up a repository ID or derive one from a name or path. Do not make up a repository key either; when one is needed and the change owner gives none, suggest one as in [Suggest a repository key](#suggest-a-repository-key). For a handoff from `bridge-specify` or `bridge-charts-onboard`, reuse the values that the change owner confirmed there. An ID suggested from the last path folder counts as explicit after the change owner confirms it.
2. Gather only fields that the change owner provides or confirms. Do not send an `id` field in the JSON data. `description` is required. Supported repository fields are `name`, `description`, `key`, `system`, `status`, `owner`, `tags`, `remote`, `default-branch`, `depends-on` (each dependency has an `id` and optional `via`), and `ticket-key`. Include `ticket-key` only when the change owner provides or confirms it. A local path is optional and is passed as `--local-path`, not in the JSON data.
3. If a repository key is included, check that it has the form in [ADR 0003](../../../docs/adr/0003-change-ids-use-a-repository-key.md), then check it against every Charts catalog and the Logbook before adding. A key the change owner gives with another form is refused; ask for another one. A key from [Suggest a repository key](#suggest-a-repository-key) has passed these checks and needs only the change owner's confirmation. Run the `find` command once for each name from `charts catalog list --json`:

   ```sh
   charts find "$KEY" --catalog <name> --json
   logbook list --json
   ```

   Find the `logbook` command using the same PATH and override rules as `bridge-specify`. A missing command means Logbook is unavailable. Compare exact repository key fields, not text matches. If another repository uses the key in either module, show the conflict and ask the change owner for a different key. If Logbook is unavailable, do not add the key; ask the change owner to omit it or stop.

   `ticket-key` names the tracker project key; include it only when the change owner provides or confirms it, skip uniqueness checks against Charts and the Logbook because keys may be shared, and let `charts add --catalog <name>` check its form; report any rejection as a failure.

4. A repository's local path is optional. Before `charts add --catalog <name>`, expand a leading `~` to the change owner's home folder and resolve a relative path against the directory they mean, not the Charts folder. If that directory is unclear, ask. Resolve the path to an absolute path before running the Charts command, and pass only that absolute path as `--local-path`.
5. Use only these status values: `planned`, `active`, `deprecated`, or `archived`. Include tags only when the change owner provides or confirms them. Do not keep a fixed tag list in this skill. `charts add --catalog <name>` validates tags; if it rejects a tag, report failure and stop. Do not add a dependency unless the change owner confirms the dependency and its ID. Do not add a repository key unless the change owner provides it or confirms one from [Suggest a repository key](#suggest-a-repository-key).
6. Search for the ID and the intended name in every catalog before adding. Run each `find` once per catalog:

   ```sh
   charts find "$ID" --catalog <name> --json
   charts find "$NAME" --catalog <name> --json
   ```

   If `name` is not supplied, search the ID as the name. Check returned records by their ID and name. If any entry has the same ID, show its type and name, then ask the change owner for a different ID. Charts IDs are unique across all entry types. If an entry may already be the requested repository, show its type, ID, and name, then ask the change owner whether to stop or continue with a distinct ID. Wait for that answer before adding.
7. Before adding a repository remote, inspect its local Git remotes when the repository is available:

   ```sh
   git -C "$LOCAL_PATH" remote -v
   ```

   Never show raw command output or credential text. When a local repository is available, record only a credential-free URL that exactly matches a local Git remote. Show that exact URL and ask the change owner to confirm it before adding it. If the matching local remote contains a password or token, do not show or record it; tell the change owner that the remote contains credentials and ask them to replace it with a credential-free remote or omit the remote field. When no local repository is available, ask the change owner to provide and confirm a remote. Record it if it contains no credentials; a local match is not required in this case. If the URL the change owner provided contains credentials, do not show or record it, and tell them why. Never guess a remote, connect to it, clone, or fetch.

## Suggest a repository key

Use this section when a repository key is needed and the change owner gives none. The rule is in [ADR 0003](../../../docs/adr/0003-change-ids-use-a-repository-key.md): an uppercase letter followed by 2 to 4 uppercase letters or digits, with 3 characters preferred.

1. Build 3-letter candidates from the repository name or ID: the initials of its words, then its first consonants, for example `nautilus-bridge` → `NBR`. Build candidates of 4 or 5 characters only when no fitting 3-letter candidate is free.
2. Check each candidate in every Charts catalog and in the Logbook. Run `charts catalog list --json`, then once per catalog and candidate:

   ```sh
   charts find <key> --catalog <name> --json
   logbook list --json
   ```

   Run `logbook list --json` once for all candidates. A candidate is free when no repository `key` field in Charts equals it and no Logbook change ID for another repository starts with `<key>-`. If Charts is unavailable, check only the Logbook and tell the change owner that the Charts check could not run. If the Logbook is unavailable, suggest no key.
3. Offer the first free candidate as a suggestion, with up to two free alternatives. Wait for the change owner's answer: only their confirmation makes the key usable. Until then, record, add, or pass on no key. If they give a different key, check it as a key they gave.
4. Never suggest a repository ID this way, and never suggest a key for an entry that already has one; the Bridge never replaces a key.

## Add and report

1. For a handoff from `bridge-specify` or `bridge-charts-onboard`, use the already confirmed repository ID, key, local path, and other values. Do not ask for the same general approval again.
2. Build the JSON object only from supported fields and values the change owner provides or confirms. Pass the selected `--catalog` name. Pass a repository's local path with `--local-path` only when the change owner provides or confirms it. Example:

   ```sh
   charts add repository "$ID" --catalog "$CATALOG" \
     --data '{"description":"Purpose of this repository."}' \
     --local-path "$LOCAL_PATH" --json
   ```
3. Check the `charts add --catalog "$CATALOG"` exit status and result. If it fails, report the error as a failure and stop. After success, run `charts check --catalog "$CATALOG" --json`. If the check fails, report the add result and check errors, then stop without claiming overall success. If it passes, run `charts show <id> --json`. If `show` fails or does not return the added ID and type, report failure and stop. On success, report `repository <id>`, key if present, and its validation result. If `resolved_ticket_key` from `charts show --json` is not `null`, also report `ticket key <resolved_ticket_key> (from <ticket_key_source>)`, for example `ticket key ABC (from system)`. If `--local-path` was passed, report that absolute local path separately. If no local path was passed, say that no local path was set. Do not edit catalog files to repair a failed command.

## Update an entry

1. Handle one repository per request. When the request names several repositories, ask which one to update first and wait. Run `charts catalog list --json`, then search the chosen ID once in each catalog with `charts find <id> --catalog <name> --json`. Use the matching catalog for the update and run `charts show <id> --json`. If Charts has no entry with that ID, stop. If the ID names a system or external service, stop and direct the change owner to Charts' own `charts` skill. Stop for any other non-repository entry.
2. Change only fields the change owner names or confirms, and the local path. Follow the relevant rules in **Gather and check details** (steps 2, 4, 5, and 7): use confirmed dependency IDs and allowed status values, include tags only when provided or confirmed, check and confirm a remote before using it, keep credentials out, and resolve a provided local path to an absolute path. Do not rename IDs or remove fields or entries; direct those requests to Charts' own `charts` skill. Do not ask for another general confirmation.
3. Add a repository key only when the entry has none. When the change owner gives none, suggest one as in [Suggest a repository key](#suggest-a-repository-key). Check that a key the change owner gives has the form in [ADR 0003](../../../docs/adr/0003-change-ids-use-a-repository-key.md), and check it with `charts find <key> --catalog <name> --json` once per catalog and `logbook list --json`. Compare exact repository `key` fields in all results. If another repository uses the key, ask for a different key. If the Logbook is unavailable, do not add the key; ask the change owner to omit it or stop. If the entry already has a key and the request names a different one, refuse because the Bridge never replaces a key; do not run a set command.
4. Build the `--data` JSON from only the confirmed fields to change. Pass a confirmed absolute local path with `--local-path`. Run these commands in order:

   ```sh
   charts set <id> --catalog "$CATALOG" --data '<JSON>' [--local-path <path>] --json
   charts check --catalog "$CATALOG" --json
   charts show <id> --json
   ```

5. Check each command's exit status and result. If `set` fails, report the error and stop. If `check` fails, report the `set` result and validation errors, then stop without claiming success. If the final `show` fails or does not return the same repository ID and type, report failure and stop. On success, report the fields in `changed` from the `set` result, or that nothing changed, and its `validation` result. Report the absolute local path separately when one was set. Never edit catalog files to repair a failed command.
