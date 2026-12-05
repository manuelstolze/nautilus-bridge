# Offer knowledge to the Library

Read this when "After approval" in `SKILL.md` names it. Run it only after the change owner has approved the specification and plan and `logbook approve` succeeds for a recorded change, or after the frontmatter approval for an unrecorded change. Skip the offer when "Look up knowledge" in `SKILL.md` found no Library or no shelves. Then continue with the tasks in `SKILL.md`.

1. Ask the change owner one question about drafting Library entries from this change, using the usable shelves from "Look up knowledge". With two or more, offer one `yes on <shelf>` choice for each usable shelf, plus `no`. With one, ask yes or no in one line and use that shelf. The shelf of the yes is the chosen shelf. When they decline, write nothing and show no alert; continue with the tasks.
2. List every candidate item of lasting knowledge found while clarifying the change, such as facts about the target repository or answers from the change owner. Give each a proposed type and lowercase kebab-case ID.
3. Leave out items that live only in the change documents and items that a Library entry already covers. Check the second against the results of "Look up knowledge" first, and search again with `library find <keyword> --json` only for topics it did not cover, never without text or a filter.
4. Draft every remaining candidate on the chosen shelf. Do not ask which candidates to keep. Choose each entry's type and sections. Give it frontmatter with a one-line `summary`, and `repositories: <repository-id>` with the repository ID from "Prepare" when it is about the target repository. Pass the whole entry on stdin. Do not write a temporary file into the target repository:

   ```sh
   library add <type> <id> --shelf <chosen shelf> --json <<'EOF'
   <whole entry>
   EOF
   ```

   When `library add` refuses the entry because a section is missing or unknown for its type, fix the sections as its error names them and run it once more. When it still exits non-zero, show its error to the change owner, skip that item, and continue with the rest. When the error says the entry was written but not committed, tell the change owner that the draft is on the shelf without a commit and leave the fix to them.
5. Show the change owner the drafts that succeeded, and no alert when none did:

   `> ℹ️ **Drafted for the Library:** <shelf/id>, … — waiting in the Library's review queue.`

Never approve an entry. Only the owner approves it, in the Library's review.
