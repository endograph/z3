"""brand/ and desktop/installer: what Z3 builds rename, their check, version numbers and publishing."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

Z3 = Path(__file__).resolve().parents[2]
INSTALLER = Z3 / 'desktop/installer'


@unittest.skipUnless(shutil.which('node'), 'no node')
class InstallerTests(unittest.TestCase):
    def run_node(self, module, function, *calls):
        script = (f'import {{ {function} as f }} from {json.dumps(str(Z3 / 'brand' / module))};'
                  f'console.log(JSON.stringify({json.dumps(calls)}.map((args) => f(...args))));')
        result = subprocess.run(['node', '--input-type=module', '-e', script], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_renames_the_app_and_not_other_names(self):
        cases = {
            'T3 Code (Nightly) is ready': 'Z3 is ready',
            '<T>Open T3\n  Code</T>': '<T>Open Z3</T>',
            'T3 threads in T3 Connect': 'Z3 threads in T3 Connect',
            'through T3\n  Connect': 'through T3\n  Connect',
            'the T3 team at T3 Tools': 'the T3 team at T3 Tools',
            'T3CODE_HOME, T3CodeThing': 'T3CODE_HOME, T3CodeThing',
            'context: "a T3 Code server" T3 Code': 'context: "a T3 Code server" Z3',
            'const PREFIX = "T3 Code · ";': 'const PREFIX = "T3 Code · ";',
            'Revoke "T3 Code · …" in T3 Code': 'Revoke "T3 Code · …" in Z3',
            'appName: "T3 Code for GitHub"': 'appName: "T3 Code for GitHub"',
            'your T3 account in T3 Code': 'your T3 account in Z3',
            r'"Created\nT3 threads"': r'"Created\nZ3 threads"',
            '`${text}\n\n[T3 Code ${digest}]`': '`${text}\n\n[T3 Code ${digest}]`',
        }
        self.assertEqual(self.run_node('rename.mjs', 'renameSource', *[[text] for text in cases]), list(cases.values()))
        copy = {'T3-Code-Server': 'Z3-Server', 'T3-Connect-Konto': 'T3-Connect-Konto', 'T3-Tools werden': 'Z3-Tools werden', 'T3 スレッドを': 'Z3 スレッドを'}
        self.assertEqual(self.run_node('rename.mjs', 'renameCopy', *[[text] for text in copy]), list(copy.values()))

    def test_check_finds_leftovers_and_names_taken_from_others(self):
        good = ['x="Z3 is an unofficial fork of T3 Code. It is not made, endorsed or supported by T3 Tools Inc."',
                'a={appName:`T3 Code for GitHub`}', 'p=`T3 Code \\u00B7 `', 'GIT_AUTHOR_NAME:`T3 Code`,GIT_COMMITTER_NAME:`T3 Code`']
        bad = ['t=`Open T3 Code`', 't=`T3 threads`', 'a={appName:`Z3 for GitHub`}', 't=`Z3 Connect`', 'p=`Z3 · `']
        with tempfile.TemporaryDirectory() as directory:
            built = Path(directory) / 'built'
            built.mkdir()
            (built / 'good.mjs').write_text('\n'.join(good))
            self.assertEqual(self.run_node('check.mjs', 'check', ['server', str(built)]), [[]])
            for index, text in enumerate(bad):
                (built / f'bad-{index}.mjs').write_text(text)
            shutil.copy2(Z3.parent / 'assets/prod/t3-black-web-favicon.ico', built / 'favicon.ico')
            [problems] = self.run_node('check.mjs', 'check', ['server', str(built)])
        self.assertEqual(sorted(problem.split(':')[0] for problem in problems),
                         [f'bad-{index}.mjs' for index in range(len(bad))] + ['favicon.ico'])

    def test_versions_follow_t3_code_and_always_increase(self):
        with tempfile.TemporaryDirectory() as repo:
            git = lambda *args: subprocess.run(['git', '-c', 'user.email=test@example.invalid', '-c', 'user.name=Test',
                                                *args], cwd=repo, check=True)
            git('init', '-q')
            for tag in ('v0.1.19-nightly.20261230.7005', 'v0.1.19-z3.20261231.1405'):
                git('commit', '-q', '--allow-empty', '-m', tag)
                git('tag', tag)
            script = (f'import {{ checkVersion, newVersion, upstreamVersionOf }} from {json.dumps(str(INSTALLER / "version.mjs"))};'
                      f'const upstream = upstreamVersionOf({json.dumps(repo)}, "HEAD");'
                      'const got = ["2026-12-31T00:00Z", "2026-12-31T09:05Z", "2026-12-31T14:05Z", "2027-01-01T00:07Z"]'
                      '  .map((at) => newVersion(upstream, new Date(at)));'
                      'got.forEach((version) => checkVersion(version, upstream));'
                      'const refused = ["2026.1230.7", "0.1.18-z3.20261231.1", "0.1.19-z3.20261231.0905", upstream]'
                      '  .filter((version) => { try { checkVersion(version, upstream); } catch { return true; } });'
                      'console.log(JSON.stringify([upstream, got, refused.length]));')
            result = subprocess.run(['node', '--input-type=module', '-e', script], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), ['0.1.19-nightly.20261230.7005', [
            '0.1.19-z3.20261231.0', '0.1.19-z3.20261231.905', '0.1.19-z3.20261231.1405', '0.1.19-z3.20270101.7'], 4])

    @unittest.skipUnless(shutil.which('ditto'), 'not a Mac')
    def test_publish_takes_only_a_newer_build_that_updates_from_our_releases(self):
        version = '0.1.19-z3.20261231.1405'
        good = 'owner: endograph\nrepo: z3\nprovider: github\n'
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name, script in {'xcrun': 'exit 0', 'gh': 'case "$*" in *releases/latest*) echo "$LATEST";; *compare*) echo "$COMPARE";;'
                                 ' "release create"*) echo "$*" > "$OUT";; esac'}.items():
                (root / name).write_text(f'#!/bin/sh\n{script}\n')
                (root / name).chmod(0o755)
            (root / 'notes.md').write_text('What is new\n')

            def publish(*options, feed=good, latest='v2026.1230.6', compare='behind'):
                build, out = root / 'build', root / 'out'
                shutil.rmtree(build, ignore_errors=True)
                out.unlink(missing_ok=True)
                resources = build / 'app/Z3.app/Contents/Resources'
                resources.mkdir(parents=True)
                (resources / 'app-update.yml').write_text(feed)
                subprocess.run(['ditto', '-c', '-k', '--keepParent', build / 'app/Z3.app',
                                build / f'Z3-{version}-arm64.zip'], check=True)
                shutil.rmtree(build / 'app')
                for name, text in {'Z3-arm64.dmg': '', 'a.blockmap': '', 'latest-mac.yml': f'version: {version}\n'}.items():
                    (build / name).write_text(text)
                (build / 'SHA256SUMS').write_text(''.join(
                    f'{hashlib.sha256(file.read_bytes()).hexdigest()}  {file.name}\n' for file in sorted(build.iterdir())))
                (build / 'commit').write_text('a' * 40)
                env = {'PATH': f'{root}:{os.environ["PATH"]}', 'GH_TOKEN': 'x', 'OUT': str(out), 'LATEST': latest, 'COMPARE': compare}
                result = subprocess.run(['bash', INSTALLER / 'publish.sh', build, root / 'notes.md', *options], capture_output=True,
                                        text=True, env=env)
                self.assertEqual(result.returncode == 0, out.exists(), result.stderr)
                return out.read_text() if out.exists() else result.stderr

            for latest in ('v2026.1230.6', 'v0.1.19-z3.20261231.905', 'v0.1.9-z3.20270101.1'):
                created = publish(latest=latest)
                self.assertIn(f'release create v{version}', created)
                self.assertIn('--latest', created)
            draft = publish('--draft')
            self.assertIn('--draft', draft)
            self.assertNotIn('--latest', draft)
            for latest in (f'v{version}', 'v0.1.19-z3.20270101.7', 'v0.1.20-z3.20261231.1'):
                self.assertIn('is not higher than', publish(latest=latest))
            for feed in ('provider: generic\nurl: http://localhost:4141\n', good.replace('endograph', 'pingdotgg')):
                self.assertIn('does not update from endograph/z3', publish(feed=feed))
            self.assertIn("not on GitHub's main", publish(compare='diverged'))


if __name__ == '__main__':
    unittest.main()
