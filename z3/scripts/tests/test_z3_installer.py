"""brand/ and desktop/installer: what Z3 builds rename, their check, and version numbers."""
import json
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

    def test_versions_always_increase(self):
        script = (f'import {{ nextVersion, VERSION_PATTERN }} from {json.dumps(str(INSTALLER / "version.mjs"))};'
                  'const at = (day, tags) => nextVersion(tags, new Date(day));'
                  'const got = [at("2026-12-28", []), at("2026-12-28", ["v2026.1228.9", "v2026.1228.10"]),'
                  ' at("2027-01-05", ["v2026.1228.10"])];'
                  'console.log(JSON.stringify([got, got.every((version) => VERSION_PATTERN.test(version))]));')
        result = subprocess.run(['node', '--input-type=module', '-e', script], capture_output=True, text=True)
        self.assertEqual(json.loads(result.stdout), [['2026.1228.1', '2026.1228.11', '2027.105.1'], True])


if __name__ == '__main__':
    unittest.main()
