# Z3 builds and upstream updates

## Branches and builds

Develop on `main` or a branch off it. Land each feature or fix as one commit that explains what
must stay true. Between rewrites, merge upstream releases.

## What Z3 changes

`git diff $(git merge-base upstream/main main) main` is everything Z3 changes. `z3/features.json` lists the features, and
`z3/scripts/z3-features.py` ties the two together: for each feature, its commits, the T3 Code files it
changes and what was edited in merges. `z3-features.py <feature>` has the details. Look there before a
merge, and when upstream builds its own version of something.

Every commit of ours ends with the features it belongs to, usually one:

```
Z3-Feature: workspaces
```

A new feature goes into `z3/features.json` in the same commit. A merge needs the line only if its result
differs from what Git merges by itself, and must name a feature for every file edited in it.

Git’s pre-push hook checks this for pushes to `main`. Fix missing labels before landing.

## Rewriting the stack

Only rewrite on the maintainer's explicit request. Fetch both remotes, record the exact
`origin/main` tip as `old` and tag it under a fresh `history/<date>-<name>` before replacing it.
Choose the agreed commit on upstream `main` as the base. Integrate any upstream changes separately
first so the rewrite itself can preserve every file.

In an isolated worktree, make a linear branch from that base. Fold fixes and hand edits from
`git show --remerge-diff` into their features. Keep each feature's clients, tests, texts and docs
together. Check each commit and run `z3/scripts/z3-features.py check` at the tip.
Require `git diff --exit-code "$old" HEAD` to show identical files. Publish the backup tag to
`origin`, then replace main with
`git push --force-with-lease=refs/heads/main:"$old" origin HEAD:refs/heads/main`.
If the lease fails, account for the new work before trying again.
