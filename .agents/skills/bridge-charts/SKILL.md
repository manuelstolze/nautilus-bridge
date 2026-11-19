---
name: bridge-charts
description: Add or update one repository entry in Nautilus Charts. Use when the change owner asks to register or update a repository, or bridge-specify hands off an agreed missing key or local path.
---

# Add or update a repository entry

Use this skill only for repository entries. If the change owner asks for a system or external service, stop and tell them to use Charts' own `charts` skill in the Charts repository. Make no changes and do not run `charts add` or `charts set`. For a direct repository request or an agreed handoff from `bridge-specify`, the request is approval to add or update the entry. Do not ask for a second general confirmation. Ask only for missing details, a possible name match, confirmation of a repository remote, or which repository to handle first when several are named.

## Find Charts

1. Find Charts at `NAUTILUS_CHARTS`, else `$NAUTILUS_HOME/nautilus-charts`. When `NAUTILUS_HOME` is unset, use the default module home from `discoverModules` in `src/shared/modules.ts`, as `bridge-specify` does.
2. If Charts or its `charts` command is unavailable, explain this and stop without a change.
3. Run its `charts` command through the npm script. Use `-s` and `--json` for results. If a `find` command fails, report the error and do not add an entry:

   ```sh
   npm --prefix "$CHARTS" run -s charts -- find <text> --json
   npm --prefix "$CHARTS" run -s charts -- add repository <id> --data '<JSON>' [--local-path <path>] --json
   npm --prefix "$CHARTS" run -s charts -- show <id> --json
   npm --prefix "$CHARTS" run -s charts -- set <id> --data '<JSON>' [--local-path <path>] --json
   npm --prefix "$CHARTS" run -s charts -- check --json
   ```

   Use `charts find`, `charts show`, `charts add`, `charts set`, and `charts check` for catalog reads, writes, and validation. Do not read or write entry TOML files or `local/paths.toml` directly. These files are local and ignored by Git. Never stage or commit catalog data.

## Gather and check details

1. Get an explicit lowercase kebab-case repository ID and a description from the change owner. Ask for either value when it is missing. Do not make up an ID or repository key, or derive either from a name or path. For a `bridge-specify` handoff, reuse the values that the change owner confirmed there. An ID suggested from the last path folder counts as explicit after the change owner confirms it.
2. Gather only fields that the change owner provides or confirms. Do not send an `id` field in the JSON data. `description` is required. Supported repository fields are `name`, `description`, `key`, `system`, `status`, `owner`, `tags`, `remote`, `default-branch`, `depends-on` (each dependency has an `id` and optional `via`), and `ticket-key`. Include `ticket-key` only when the change owner provides or confirms it. A local path is optional and is passed as `--local-path`, not in the JSON data.
3. If a repository key is included, check it against Charts and the Logbook before adding:

   ```sh
   npm --prefix "$CHARTS" run -s charts -- find "$KEY" --json
   npm --prefix "$LOGBOOK" run -s logbook -- list --json
   ```

   Find Logbook using the same module path rules as `bridge-specify`. Compare exact repository key fields, not text matches. If another repository uses the key in either module, show the conflict and ask the change owner for a different key. If Logbook is unavailable, do not add the key; ask the change owner to omit it or stop.

   `ticket-key` names the tracker project key; include it only when the change owner provides or confirms it, skip uniqueness checks against Charts and the Logbook because keys may be shared, and let `charts add` check its form; report any rejection as a failure.

4. A repository's local path is optional. Before `charts add`, expand a leading `~` to the change owner's home folder and resolve a relative path against the directory they mean, not the Charts folder. If that directory is unclear, ask. Resolve the path to an absolute path before running the Charts command, and pass only that absolute path as `--local-path`.
5. Use only these status values: `planned`, `active`, `deprecated`, or `archived`. Include tags only when the change owner provides or confirms them. Do not keep a fixed tag list in this skill. `charts add` validates tags; if it rejects a tag, report failure and stop. Do not add a dependency unless the change owner confirms the dependency and its ID. Do not add a repository key unless the change owner provides or confirms it.
6. Search for the ID and the intended name before adding:

   ```sh
   npm --prefix "$CHARTS" run -s charts -- find "$ID" --json
   npm --prefix "$CHARTS" run -s charts -- find "$NAME" --json
   ```

   If `name` is not supplied, search the ID as the name. Check returned records by their ID and name. If any entry has the same ID, show its type and name, then ask the change owner for a different ID. Charts IDs are unique across all entry types. If an entry may already be the requested repository, show its type, ID, and name, then ask the change owner whether to stop or continue with a distinct ID. Wait for that answer before adding.
7. Before adding a repository remote, inspect its local Git remotes when the repository is available:

   ```sh
   git -C "$LOCAL_PATH" remote -v
   ```

   Never show raw command output or credential text. When a local repository is available, record only a credential-free URL that exactly matches a local Git remote. Show that exact URL and ask the change owner to confirm it before adding it. If the matching local remote contains a password or token, do not show or record it; tell the change owner that the remote contains credentials and ask them to replace it with a credential-free remote or omit the remote field. When no local repository is available, ask the change owner to provide and confirm a remote. Record it if it contains no credentials; a local match is not required in this case. If the URL the change owner provided contains credentials, do not show or record it, and tell them why. Never guess a remote, connect to it, clone, or fetch.

## Add and report

1. For a handoff from `bridge-specify`, use the already confirmed repository ID, key, and local path. Do not ask for the same general approval again. For a direct request, once the required details and any needed remote confirmation are complete, add the entry without another general confirmation.
2. Build the JSON object only from supported fields and values the change owner provides or confirms. Pass a repository's local path with `--local-path` only when the change owner provides or confirms it. Example:

   ```sh
   npm --prefix "$CHARTS" run -s charts -- add repository "$ID" \
     --data '{"description":"Purpose of this repository."}' \
     --local-path "$LOCAL_PATH" --json
   ```
3. Check the `charts add` exit status and result. If it fails, report the error as a failure and stop. After success, run `charts check --json` through the Charts npm script. If the check fails, report the add result and check errors, then stop without claiming overall success. If it passes, run `charts show <id> --json`. If `show` fails or does not return the added ID and type, report failure and stop. On success, report the registered repository ID, key if present, catalog file path returned by `charts add`, and its validation result. If `resolved_ticket_key` from `charts show --json` is not `null`, also report `ticket key <resolved_ticket_key> (from <ticket_key_source>)`, for example `ticket key ABC (from system)`. If `--local-path` was passed, report that absolute local path separately. If no local path was passed, say that no local path was set. Do not edit catalog files to repair a failed command.

## Update an entry

1. Handle one repository per request. When the request names several repositories, ask which one to update first and wait. Run `charts show <id> --json` for the chosen ID. If Charts has no entry with that ID, stop. If the ID names a system or external service, stop and direct the change owner to Charts' own `charts` skill. Stop for any other non-repository entry.
2. Change only fields the change owner names or confirms, and the local path. Follow the relevant rules in **Gather and check details** (steps 2, 4, 5, and 7): use confirmed dependency IDs and allowed status values, include tags only when provided or confirmed, check and confirm a remote before using it, keep credentials out, and resolve a provided local path to an absolute path. Do not rename IDs or remove fields or entries; direct those requests to Charts' own `charts` skill. Do not ask for another general confirmation.
3. Add a repository key only when the entry has none. Check the proposed key with `charts find <key> --json` and `logbook list --json`. Compare exact repository `key` fields in both results. If another repository uses the key, ask for a different key. If the Logbook is unavailable, do not add the key; ask the change owner to omit it or stop. If the entry already has a key and the request names a different one, refuse because the Bridge never replaces a key; do not run `charts set`.
4. Build the `--data` JSON from only the confirmed fields to change. Pass a confirmed absolute local path with `--local-path`. Run these commands in order:

   ```sh
   npm --prefix "$CHARTS" run -s charts -- set <id> --data '<JSON>' [--local-path <path>] --json
   npm --prefix "$CHARTS" run -s charts -- check --json
   npm --prefix "$CHARTS" run -s charts -- show <id> --json
   ```

5. Check each command's exit status and result. If `set` fails, report the error and stop. If `check` fails, report the `set` result and validation errors, then stop without claiming success. If the final `show` fails or does not return the same repository ID and type, report failure and stop. On success, report the fields in `changed` from the `set` result, or that nothing changed, and its `validation` result. Report the absolute local path separately when one was set. Never edit catalog files to repair a failed command.
