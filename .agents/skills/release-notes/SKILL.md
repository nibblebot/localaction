---
name: release-notes
description:
  Draft the next LocalAction release's CHANGELOG.md section and pick its 0.x.y version from what
  changed since the last tag. Use when the user asks to prepare a release, write or update release
  notes, or choose the next version.
---

Prepare `CHANGELOG.md` for the next release and stop there. Never commit, tag, push, or run
`make release`: publishing is the user's step.

## 1. Find the range

```sh
git fetch -q github --tags
last=$(git describe --tags --abbrev=0 --match 'v[0-9]*')
git log --no-merges --reverse --format='%h %s%n%b' "$last..HEAD"
git diff --stat "$last..HEAD"
gh release view "$last" -R nibblebot/localaction --json body --jq .body
```

Set `$last` again in later commands if your shell does not keep it.

Read the top version section of `CHANGELOG.md`:

- None: add the first one.
- `## Unreleased`: keep its entries and complete them.
- A version with no `vX.Y.Z` tag: that release is still pending. Update that section and recheck its
  version; do not add another.
- A tagged version: add a new section above it. Never edit a tagged version's section.

## 2. Find what users will notice

Commit messages are leads, not evidence: they miss removals and describe work that was later
reverted. Compare the two ends of the range.

- **Removed or changed:** take each feature named in the last release's GitHub notes, in `README.md`
  and `docs/ux.md` at `$last` (`git show "$last:README.md"`), and check that it still works the same
  in the current code. Do this even when no commit mentions it.
- **Interfaces:** diff `docs/contract.md`, `internal/contract/contract.json`,
  `internal/store/migrations/`, `internal/cli/help.go`, `Dockerfile`, and `compose.yaml` for changed
  commands, flags, JSON output, environment variables, API, defaults, ports, and paths. A file that
  did not exist at `$last` had a predecessor: find it with `git ls-tree -r --name-only "$last"` and
  compare against that.
- **Added and fixed:** confirm each candidate in the current code, and that `$last` did not already
  have it. A fix to something that was never released is not a fix for users; leave it out.

Leave out refactors, tests, tooling, and docs.

## 3. Pick the version

From the last tag `v0.Y.Z`, the first match wins:

| Changes since the tag                                                                        | Next version |
| -------------------------------------------------------------------------------------------- | ------------ |
| Anything users must act on or lose: a removal, an incompatible CLI, API, config, data change | `0.(Y+1).0`  |
| A new feature, or a new migration                                                            | `0.(Y+1).0`  |
| Only fixes and small improvements to what exists                                             | `0.Y.(Z+1)`  |
| Nothing users notice                                                                         | No release   |

Go to `1.0.0` only when the user asks. If the user named a version, use it, and say so if this table
disagrees. For no release, say why and leave the file alone.

## 4. Write the section

- Heading: exactly `## X.Y.Z`, no `v` and no date; the release workflow matches it.
- Subsections in this order, leaving out empty ones: `### Breaking changes`, `### New`, `### Fixed`.
  A one-line introduction only when the release has a theme.
- One bullet per change: `- **Short name** — what the user can do or will see now.` Name the exact
  command, flag, or screen. No commit hashes, file names, or internals.
- Each breaking change says what to do about it. When a migration rewrites data that a released
  version could have stored, tell users to back up the database first.

## 5. Check and hand over

Run `make docs-gate` and `scripts/release-notes.sh X.Y.Z`. If formatting fails, run
`web/node_modules/.bin/oxfmt CHANGELOG.md`, then both again.

Reply with:

1. The version and the change that decided it.
2. The section as written.
3. Removals and breaking changes, each with its evidence, asking whether they are intended.
4. Commits you left out that the user might expect to see, and anything you could not confirm.
5. What is left: review, commit, then `make release VERSION=X.Y.Z` on a clean `main`.
