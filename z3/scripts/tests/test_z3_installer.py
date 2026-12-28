"""desktop/installer: what a public build renames, and its version numbers."""
import json
from pathlib import Path
import shutil
import subprocess
import unittest

INSTALLER = Path(__file__).resolve().parents[2] / 'desktop/installer'


@unittest.skipUnless(shutil.which('node'), 'no node')
class InstallerTests(unittest.TestCase):
    def run_node(self, module, function, *calls):
        script = (f'import {{ {function} as f }} from {json.dumps(str(INSTALLER / module))};'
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
        }
        self.assertEqual(self.run_node('brand.mjs', 'renameSource', *[[text] for text in cases]), list(cases.values()))
        copy = {'T3-Code-Server': 'Z3-Server', 'T3-Connect-Konto': 'T3-Connect-Konto', 'T3-Tools werden': 'Z3-Tools werden', 'T3 スレッドを': 'Z3 スレッドを'}
        self.assertEqual(self.run_node('brand.mjs', 'renameCopy', *[[text] for text in copy]), list(copy.values()))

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
