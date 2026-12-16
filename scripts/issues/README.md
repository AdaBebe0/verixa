# Roadmap → GitHub issues

Turns the 504 roadmap entries in `planning/issues/phase-*.md` into
contributor-ready GitHub issues.

## Why this exists

The roadmap is written for humans: prose, ~142 words per entry. That is the
right format for planning and the wrong one for a contributor who has never
seen the codebase — it says _what_ to build but not where to start, what to
copy, or when to stop.

These scripts expand each entry into a ~750-word issue that answers those
questions, without maintaining a second copy of the roadmap that would drift
from the first within a week.

## Usage

```bash
# Render everything to build/issues/ and read a few before pushing anything
node scripts/issues/build.mjs
node scripts/issues/build.mjs --from 081 --to 100

# See exactly what would be created. This is the default — creating requires --execute
node scripts/issues/push.mjs --limit 200

# Actually create them
node scripts/issues/push.mjs --limit 200 --execute

# Bring existing open issues in line with the current template and roadmap
node scripts/issues/sync.mjs              # dry run
node scripts/issues/sync.mjs --only 371   # one issue
node scripts/issues/sync.mjs --execute
```

## What `push.mjs` guarantees

Bulk-creating issues is easy to do and tedious to undo — there is no "delete
200 issues" button, and each one notifies every watcher. So:

- **Dry run by default.** `--execute` has to be typed.
- **Idempotent.** Existing issues are matched on the hidden
  `<!-- roadmap-id: NNN -->` marker at the end of their body (older issues
  also carry a `[NNN]` title prefix, which still counts) and skipped, so a
  re-run after a failure resumes rather than duplicates. Titles carry no
  roadmap id: GitHub numbers issues itself.
- **Completed work is excluded.** Anything marked `- [x]` in
  `planning/ROADMAP.md` is never created. An open issue for shipped work
  wastes a contributor's evening.
- **Rate limited.** Three seconds between creations, comfortably under
  GitHub's secondary limits. Those are enforced by temporary account blocks
  rather than a documented number, so the cost of going fast is not a failed
  script.
- **Resumable.** `build/issues/pushed.json` maps roadmap ids to issue numbers
  as it goes, and later runs use it to turn dependency references into real
  clickable links.

## Drips Wave format and complexity

Issues follow the Drips Wave issue guide: a description and why it matters, a complexity level,
requirements and context (acceptance criteria, constraints, files to read first), suggested
execution, the changes to implement, how to test and commit with an example commit message, and
the guidelines a pull request is reviewed against, including the exact `Closes #N` line it must
carry.

Each issue gets one `complexity: *` label, mapped from the roadmap estimate. The level sets the
points a contributor earns when the pull request is merged, so it has to match the real scope:

| Roadmap estimate | Label                 | Points |
| ---------------- | --------------------- | ------ |
| XS, S            | `complexity: trivial` | 100    |
| M                | `complexity: medium`  | 150    |
| L, XL            | `complexity: high`    | 200    |

If an estimate is wrong, fix it in the roadmap file and run `sync.mjs`, rather than relabelling
the issue by hand: the next sync would put the old label back.

## What `sync.mjs` changes

`push.mjs` creates issues and never edits them, so template changes and roadmap corrections
never reached issues already on GitHub. `sync.mjs` re-renders every **open** issue whose title
carries a roadmap id and updates its body, its title (when the entry was renamed) and its
complexity label, only where they differ. It never touches closed issues, other labels, or issues
without a roadmap id (bugs and chores, which are written by hand). Like `push.mjs`, it is a dry
run unless `--execute` is given.

## Changing the template

Everything a contributor reads comes from `render.mjs`. Edit it, run
`build.mjs`, and read three or four of the generated files before pushing —
a template mistake is cheap to fix in one file and expensive to fix across
200 issues.

The exemplar paths in `EXEMPLARS` are real files in this repository and are
the most valuable part of each issue. **Verify they still exist** after any
significant refactor: a dead pointer costs a contributor the time to discover
it is dead, and then their confidence in everything else the issue says.
