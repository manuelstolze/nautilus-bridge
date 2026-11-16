---
name: bridge-charts
description: Add a system, repository, or external service to the Nautilus Charts catalog. Use when the owner asks to add or register a Charts entry, or bridge-specify hands off an agreed missing repository.
---

# Add a Charts entry

Use this skill when the owner directly asks to add a Charts entry or `bridge-specify` hands off a missing repository after the owner agrees to register it. The direct request is approval to add the entry. Do not ask for a second general confirmation. Ask only for missing details, a possible name match, or confirmation of a repository remote.

## Find Charts

1. Find Charts at `NAUTILUS_CHARTS`, else `$NAUTILUS_HOME/nautilus-charts`. When `NAUTILUS_HOME` is unset, use the default module home from `discoverModules` in `src/shared/modules.ts`, as `bridge-specify` does.
2. If Charts or its `charts` command is unavailable, explain this and stop without a change.
3. Run its `charts` command through the npm script. Use `-s` and `--json` for results. If a `find` command fails, report the error and do not add an entry:

   ```sh
   npm --prefix "$CHARTS" run -s charts -- find <text> --json
   npm --prefix "$CHARTS" run -s charts -- add <type> <id> --data '<JSON>' [--local-path <path>] --json
   ```

   Use `charts find` and `charts add` for all catalog reads and writes. Do not read or write entry TOML files or `local/paths.toml` directly. These files are local and ignored by Git. Never stage or commit catalog data.

## Gather and check details

1. Confirm the type: `system`, `repository`, or `external`. Ask if it is unclear.
2. Get an explicit lowercase kebab-case ID and a description from the owner. Ask for either value when it is missing. Do not make up an ID or repository key, or derive either from a name or path. For a `bridge-specify` handoff, reuse the values that the owner confirmed there. An ID suggested from the last path folder counts as explicit after the owner confirms it.
3. Gather only fields that the owner provides or confirms. Do not send an `id` field in the JSON data. `description` is required. These are the supported fields:
   - **System:** `name`, `description`, `owner`, `status`.
   - **Repository:** `name`, `description`, `key`, `system`, `status`, `owner`, `tags`, `remote`, `default-branch`, `depends-on` (each dependency has an `id` and optional `via`). A local path is optional and is passed as `--local-path`, not in the JSON data.
   - **External:** `name`, `description`, `provider`, `kind`, `status`.
4. If a repository key is included, check it against Charts and the Logbook before adding:

   ```sh
   npm --prefix "$CHARTS" run -s charts -- find "$KEY" --json
   npm --prefix "$LOGBOOK" run -s logbook -- list --json
   ```

   Find Logbook using the same module path rules as `bridge-specify`. Compare exact repository key fields, not text matches. If another repository uses the key in either module, show the conflict and ask the owner for a different key. If Logbook is unavailable, do not add the key; ask the owner to omit it or stop.
5. A repository's local path is optional. Before `charts add`, expand a leading `~` to the owner's home folder and resolve a relative path against the directory the owner means, not the Charts folder. If that directory is unclear, ask. Resolve the path to an absolute path before running the Charts command, and pass only that absolute path as `--local-path`.
6. Use only these status values: `planned`, `active`, `deprecated`, or `archived`. Include tags only when the owner provides or confirms them. Do not keep a fixed tag list in this skill. `charts add` validates tags; if it rejects a tag, report failure and stop. Do not add a dependency unless the owner confirms the dependency and its ID. Do not add a repository key unless the owner provides or confirms it.
7. Search for the ID and the intended name before adding:

   ```sh
   npm --prefix "$CHARTS" run -s charts -- find "$ID" --json
   npm --prefix "$CHARTS" run -s charts -- find "$NAME" --json
   ```

   If `name` is not supplied, search the ID as the name. Check returned records by their ID and name. If any entry has the same ID, show its type and name, then ask the owner for a different ID. Charts IDs are unique across all three entry types. If an entry may already be the requested system, repository, or service, show its type, ID, and name, then ask the owner whether to stop or continue with a distinct ID. Wait for that answer before adding.
8. Before adding a repository remote, inspect its local Git remotes when the repository is available:

   ```sh
   git -C "$LOCAL_PATH" remote -v
   ```

   Never show raw command output or credential text. When a local repository is available, record only a credential-free URL that exactly matches a local Git remote. Show that exact URL and ask the owner to confirm it before adding it. If the matching local remote contains a password or token, do not show or record it; tell the owner that the remote contains credentials and ask them to replace it with a credential-free remote or omit the remote field. When no local repository is available, ask the owner to provide and confirm a remote. Record it if it contains no credentials; a local match is not required in this case. If the owner-provided URL contains credentials, do not show or record it, and tell the owner why. Never guess a remote, connect to it, clone, or fetch.

## Add and report

1. For a handoff from `bridge-specify`, use the already confirmed repository ID, key, and local path. Do not ask for the same general approval again. For a direct request, once the required details and any needed remote confirmation are complete, add the entry without another general confirmation.
2. Build the JSON object only from supported fields and owner-provided or owner-confirmed values. Pass a repository's local path with `--local-path` only when the owner provides or confirms it. Example:

   ```sh
   npm --prefix "$CHARTS" run -s charts -- add repository "$ID" \
     --data '{"description":"Purpose of this repository."}' \
     --local-path "$LOCAL_PATH" --json
   ```
3. Check the `charts add` exit status and result. If it fails, report the error as a failure and stop. After success, run `charts check --json` through the Charts npm script. If the check fails, report the add result and check errors, then stop without claiming overall success. If it passes, run `charts show <id> --json`. If `show` fails or does not return the added ID and type, report failure and stop. On success, report the registered type, ID, key if present, catalog file path returned by `charts add`, and its validation result. If `--local-path` was passed, report that absolute local path separately. If no local path was passed, say that no local path was set. Do not edit catalog files to repair a failed command.
