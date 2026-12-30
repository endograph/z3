#!/usr/bin/env python3
"""What Z3 changes in T3 Code, by feature.

  z3-features.py                 every feature, with its commits and T3 Code files
  z3-features.py FEATURE         one feature in detail
  z3-features.py check [COMMIT]  stop if a commit has no label, or a merge edited a feature it doesn't name

Each commit of ours ends with a `Z3-Feature: <name>[, <name>]` line. The names are in z3/features.json. Its
`commits` list labels commits that landed without one, because main is never rewritten. A merge needs the line
only if its result differs from what Git merges by itself."""
import collections
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
FILE = 'z3/features.json'
# Z3's own releases are tagged v2026.… and later.
RELEASES = ('refs/tags/v0.*', 'refs/tags/v[0-9]*-nightly.*')
# Regenerated in every merge, so an edit there says nothing about a feature.
GENERATED = re.compile(r'/i18n/translations(-z3)?/|(^|/)pnpm-lock\.yaml$')
Commit = collections.namedtuple('Commit', 'sha subject merge labels files')


def git(root, *args):
    return subprocess.run(['git', '-C', str(root), '-c', 'core.quotepath=off', *args], check=True,
                          encoding='utf-8', stdout=subprocess.PIPE).stdout.strip('\n')


def upstream_bases(root, commit):
    """The upstream history in `commit`, newest first, including a merge between releases."""
    tags = git(root, 'for-each-ref', f'--merged={commit}', '--sort=-creatordate', '--format=%(refname)',
               *RELEASES).split()
    upstream = git(root, 'for-each-ref', '--format=%(objectname)', 'refs/remotes/upstream/main')
    if upstream:
        shared = git(root, 'merge-base', commit, upstream)
        if not tags or git(root, 'rev-list', '-1', shared, '--not', *tags):
            return [shared, *tags]
    return tags


def load(root, commit):
    """The feature list as `commit` has it, or None from before there was one."""
    if not git(root, 'ls-tree', '--name-only', commit, '--', FILE):
        return None
    return json.loads(git(root, 'show', f'{commit}:{FILE}'))


def our_commits(root, commit, known):
    """Our commits in `commit`, oldest first. A merge has the files that were edited in it."""
    found = []
    # Python's strip() would take the \x1f of an empty trailer with it.
    log = git(root, 'log', '--reverse', '--topo-order',
              '--format=%H%x1f%P%x1f%s%x1f%(trailers:key=Z3-Feature,valueonly,separator=%x2C)%x1e',
              commit, '--not', *upstream_bases(root, commit))
    for entry in filter(None, (part.strip('\n') for part in log.split('\x1e'))):
        sha, parents, subject, trailer = entry.split('\x1f')
        merge = len(parents.split()) > 1
        files = git(root, 'show', '--format=', '--name-only', *(['--remerge-diff'] if merge else []), sha)
        labels = known['commits'].get(sha) or [name.strip() for name in trailer.split(',') if name.strip()]
        found.append(Commit(sha, subject, merge, labels, files.splitlines()))
    return found


def owners(commits):
    """The features whose own commits changed each file."""
    found = collections.defaultdict(set)
    for commit in commits:
        if not commit.merge:
            for name in commit.files:
                found[name].update(commit.labels)
    return found


def problems(root, commit):
    known = load(root, commit)
    if known is None:
        return []
    commits = our_commits(root, commit, known)
    owner = owners(commits)
    found = []
    for each in commits:
        name = f'{each.sha[:11]} {each.subject}'
        unknown = [label for label in each.labels if label not in known['features']]
        if unknown:
            found.append(f'{name}\n    {", ".join(unknown)} is not in {FILE}')
        if each.merge:
            missed = [file for file in each.files if not GENERATED.search(file) and owner[file]
                      and not owner[file] & set(each.labels)]
            if missed:
                found.append(f'{name}\n    this merge edited files of features it does not name:\n' + '\n'.join(
                    f'      {file} ({", ".join(sorted(owner[file]))})' for file in missed))
        elif not each.labels:
            found.append(f'{name}\n    no Z3-Feature line')
    return found


def check(root, commit='HEAD'):
    """Raises if a commit of ours can't be traced to a feature."""
    found = problems(root, commit)
    if found:
        raise RuntimeError('These commits do not say which Z3 feature they belong to:\n\n  ' + '\n  '.join(found) +
                           f'\n\nEnd the message with "Z3-Feature: <name>[, <name>]". The names are in {FILE};\n'
                           'add a new feature there in the same commit. For a commit already on main, add its full\n'
                           f'hash to `commits` in {FILE} instead.')


def pre_push(root, lines):
    """Git's pre-push hook: checks what goes to main and nothing else."""
    for line in lines:
        _, sha, remote, _ = line.split()
        if remote == 'refs/heads/main' and sha.strip('0'):
            check(root, sha)


def report(root, feature=None, commit='HEAD'):
    known = load(root, commit)
    if known is None:
        raise RuntimeError(f'{commit} has no {FILE}')
    if feature and feature not in known['features']:
        raise RuntimeError(f'{feature} is not a feature. {FILE} has: {", ".join(known["features"])}')
    base = upstream_bases(root, commit)[0]
    differs = dict(reversed(line.split('\t')) for line in
                   git(root, 'diff', '--no-renames', '--name-status', base, commit).splitlines())
    commits = our_commits(root, commit, known)
    owner = owners(commits)

    def files(name):
        mine = [file for file in sorted(differs) if name in owner[file]]
        return [file for file in mine if differs[file] != 'A'], [file for file in mine if differs[file] == 'A']

    if feature:
        changed, new = files(feature)
        print(f'{feature}: {known["features"][feature]}\n\nCommits')
        for each in commits:
            if feature in each.labels:
                print(f'  {each.sha[:11]} {each.subject}')
        print(f'\nT3 Code files it changes ({len(changed)}; + shared with other features)')
        for file in changed:
            others = sorted(owner[file] - {feature})
            print(f'  {file}' + (f'  + {", ".join(others)}' if others else ''))
        print(f'\nFiles of its own ({len(new)})')
        for file in new:
            print(f'  {file}')
        for each in commits:
            edited = [file for file in each.files if feature in owner[file]] if each.merge else []
            if edited:
                print(f'\nEdited in merge {each.sha[:11]} ({len(edited)}): git show --remerge-diff {each.sha[:11]}')
                for file in edited:
                    print(f'  {file}')
        return
    print(f'{commit} on T3 Code {base.removeprefix("refs/tags/v")}\n')
    print(f'{"feature":<18}{"commits":>8}{"T3 files":>10}{"own files":>11}')
    for name in known['features']:
        changed, new = files(name)
        count = sum(name in each.labels and not each.merge for each in commits)
        print(f'{name:<18}{count:>8}{len(changed):>10}{len(new):>11}')
    total = sum(status != 'A' for status in differs.values())
    print(f'\n{total} T3 Code files changed and {len(differs) - total} added. A file can belong to several features.')
    for each in commits:
        if each.merge and each.files:
            print(f'Merge {each.sha[:11]} edited {len(each.files)} files by hand: {", ".join(each.labels) or "no label"}')
    loose = [file for file in differs if not owner[file]]
    if loose:
        print(f'\nIn no feature ({len(loose)}), changed only in a merge or in a commit without a label:')
        for file in loose:
            print(f'  {file}')


def main(args):
    try:
        if args[:1] == ['check']:
            check(ROOT, *args[1:2])
        elif args[:1] == ['pre-push']:
            pre_push(ROOT, sys.stdin)
        elif args and args[0].startswith('-'):
            print(__doc__)
        else:
            report(ROOT, *args[:1])
    except RuntimeError as error:
        sys.exit(f'z3-features: {error}')


if __name__ == '__main__':
    main(sys.argv[1:])
