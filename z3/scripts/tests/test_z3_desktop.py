"""desktop/boot.cjs against a fake Electron: Z3 shares nothing with vanilla T3 Code."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

BOOT = Path(__file__).resolve().parents[2] / 'desktop/boot.cjs'

ELECTRON = '''
const calls = (globalThis.calls = {});
const record = (name) => (...args) => { (calls[name] ||= []).push(args); };
exports.app = {
  setPath: record("setPath"), setName: record("setName"), on: record("on"),
  setAboutPanelOptions: record("about"), setAsDefaultProtocolClient: record("protocol"),
  emit: record("emit"),
};
exports.Menu = { buildFromTemplate: record("menu") };
exports.dialog = { showMessageBox: record("box"), showErrorBox: record("error") };
exports.ipcMain = { on: (channel, listener) => { calls[channel] = listener; } };
'''

# What T3's own main process does, as far as the identity goes.
MAIN = '''
const { app, Menu, dialog, ipcMain } = require("electron");
app.setPath("userData", "/vanilla"); app.setPath("logs", "/logs"); app.setName("T3 Code (Nightly)");
app.setAboutPanelOptions({ applicationName: "T3 Code (Nightly)", applicationVersion: "1" });
app.setAsDefaultProtocolClient("t3code");
app.emit("open-url", {}, "z3://pair?x=1");
app.emit("open-url", {}, "z3://attest#nonce=a&emailJwt=b");
Menu.buildFromTemplate([{ label: "T3 Code (Nightly)", submenu: [{ label: "About T3 Code (Nightly)" }] }]);
dialog.showErrorBox("T3 Code could not start", "x");
ipcMain.on("desktop:get-app-branding", (event) => { event.returnValue = { baseName: "T3 Code", stage: "n" }; });
const event = {}; calls["desktop:get-app-branding"](event);
console.log(JSON.stringify({ ...calls, home: process.env.T3CODE_HOME, branding: event.returnValue }));
'''


class BootTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which('node'), 'no node')
    def test_identity(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'node_modules/electron').mkdir(parents=True)
            (root / 'node_modules/electron/index.js').write_text(ELECTRON)
            shutil.copy2(BOOT, root / 'boot.cjs')
            (root / 'main.cjs').write_text(MAIN)
            (root / 'package.json').write_text(json.dumps({'name': 't3code', 'z3Main': 'main.cjs'}))
            result = subprocess.run(['node', root / 'boot.cjs'], capture_output=True, text=True,
                                    env={'HOME': '/h', 'PATH': str(Path(shutil.which('node')).parent)})
        self.assertEqual(result.returncode, 0, result.stderr)
        got = json.loads(result.stdout)
        self.assertEqual(got['home'], '/h/.t3/z3-app')
        self.assertEqual(got['setPath'], [['userData', '/h/Library/Application Support/z3'], ['logs', '/logs']])
        self.assertEqual(got['setName'], [['Z3']])
        self.assertEqual(got['about'][0][0]['applicationName'], 'Z3')
        self.assertEqual(got['protocol'], [['z3']])
        self.assertEqual(got['emit'][0][2], 't3code://pair?x=1')
        self.assertEqual(got['emit'][1][2],
                         't3code://pair?pairingUrl=z3%3A%2F%2Fattest%23nonce%3Da%26emailJwt%3Db')
        self.assertEqual(got['menu'], [[[{'label': 'Z3', 'submenu': [{'label': 'About Z3'}]}]]])
        self.assertEqual(got['error'][0][0], 'Z3 could not start')
        self.assertEqual(got['branding'], {'baseName': 'Z3', 'displayName': 'Z3', 'stage': 'n'})


if __name__ == '__main__':
    unittest.main()
