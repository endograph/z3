"""brand/ and desktop/installer: what Z3 builds rename, their check, version numbers and publishing."""
import hashlib
import json
import os
import re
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

    def acme(self, root):
        folder = root / 'Acme Desk'
        shutil.copytree(Z3.parent / 'assets/foxnet/z3', folder)
        config = json.loads((folder / 'brand.json').read_text())
        config.update(name='Acme Desk', wordmark='acme', appId='com.example.acmedesk',
                      iosBundleId='com.example.acmedesk.phone', linkScheme='acme-desk',
                      repository='example/acme-desk', automationEmail='robot@example.invalid', testFlightUrl=None)
        (folder / 'brand.json').write_text(json.dumps(config))
        return folder, dict(os.environ, Z3_BRANDING_DIR=str(folder))

    def test_checks_identity_and_art_before_building(self):
        with tempfile.TemporaryDirectory() as directory:
            folder, env = self.acme(Path(directory))
            file = folder / 'brand.json'
            good = json.loads(file.read_text())

            def check():
                return subprocess.run(['node', Z3 / 'brand/config.mjs', 'digest'], env=env,
                                      text=True, capture_output=True)

            digest = check()
            self.assertEqual(digest.returncode, 0, digest.stderr)
            (folder / '.DS_Store').touch()
            (folder / 'app-icon.icon/Assets/.DS_Store').touch()
            self.assertEqual(check().stdout, digest.stdout)
            schemes = ('z3', 'bad://', 't3code', 't3code-dev', 't3codeother', 'ssh', 'config', 'cache',
                       'http', 'file', 'mailto', 'matrix', 'ms-acme', 'a' * 41)
            for key, value in [*(('linkScheme', scheme) for scheme in schemes), ('appId', 'codes.foxnet.z3'),
                               ('iosBundleId', 'dev.foxnet.z3'), ('appId', 'bad..id'), ('name', ''), ('name', 'a' * 57),
                               *(('privacyUrl', url) for url in (
                                   None, '', 'http://example.invalid', 'https://', 'https://user@example.invalid/p',
                                   'https://example.invalid/"+x+"', 'https://example.invalid/${x}', 'https://example.invalid/a b')),
                               ('desktopReleaseUrl', 'http://example.invalid'),
                               ('desktopReleaseUrl', 'https://user@example.invalid/mac'),
                               ('desktopReleaseUrl', 'https://example.invalid/mac?token=x')]:
                file.write_text(json.dumps(good | {key: value}))
                result = check()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(key, result.stderr)
            file.write_text(json.dumps(good))
            mark = folder / 'mark.svg'
            mark.write_text('<svg/>')
            self.assertNotEqual(check().stdout, digest.stdout)
            mark.unlink()
            self.assertIn('mark.svg', check().stderr)

    def test_custom_brand_refuses_missing_substitutions_and_legacy_builds(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            _, env = self.acme(root)
            script = '''
                import assert from "node:assert/strict";
                import { brandIdentity } from "./z3/brand/identity.mjs";
                assert.throws(() => brandIdentity("apps/server/src/cloud/bootService.ts", '"Z3"'),
                              /bootService.ts: expected text not found/);
                assert.throws(() => brandIdentity("apps/server/src/os-jank.ts", 'newHome'),
                              /os-jank.ts: expected text not found/);
            '''
            subprocess.run(['node', '--input-type=module', '-e', script], env=env, cwd=Z3.parent, check=True)
            for command in (['node', Z3 / 'desktop/identity.mjs'], ['bash', Z3 / 'desktop/icon.sh', root / 'out']):
                result = subprocess.run(command, env=env, text=True, capture_output=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('only supports Z3', result.stderr)

    def test_external_brand(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            folder, env = self.acme(root)
            tree = root / 'source'
            tree.mkdir()
            # Exercise both halves of the real step, including the GT source hashes and artwork.
            archive = root / 'inputs.tar'
            subprocess.run(['git', 'archive', '-o', archive, 'HEAD', '--', 'packages', 'apps/web',
                            'apps/desktop', 'apps/server', 'apps/mobile', 'apps/mobile-nitro/src',
                            'assets/dev', 'assets/prod', 'assets/foxnet', 'scripts/build-desktop-artifact.ts'],
                           cwd=Z3.parent, check=True)
            subprocess.run(['tar', '-xf', archive, '-C', tree], check=True)
            for app in ('apps/mobile', 'apps/web', 'apps/desktop', 'scripts'):
                (tree / app / 'node_modules').symlink_to(Z3.parent / app / 'node_modules')
            for mark in ('mark.svg', 'mark-small.svg'):
                (folder / mark).write_text('<svg><title>Acme</title></svg>')
            shutil.copyfile(folder / 'favicon-32.png', folder / 'mark-small.png')
            (folder / 'app-icon.icon/Assets/.DS_Store').touch()
            journal = root / 'journal'

            def apply(target):
                subprocess.run(['node', Z3 / 'brand/brand.mjs', target, tree, '--journal', journal],
                               env=env, check=True, stdout=subprocess.DEVNULL)

            def read(file):
                return (tree / file).read_text()

            file = folder / 'brand.json'
            base = 'https://downloads.example.invalid/mac'
            file.write_text(json.dumps(json.loads(file.read_text()) | {
                'desktopReleaseUrl': base, 'privacyUrl': 'https://example.invalid/privacy?a=1&b=2'}))
            apply('installer')
            self.assertFalse((tree / 'apps/desktop/resources/app-icon.icon/Assets/.DS_Store').exists())
            record = read('packages/shared/src/distribution.ts')
            for value in ['Acme Desk is an unofficial fork of T3 Code.', 'T3 Tools Inc.', 'com.example.acmedesk',
                          '"homeFolder": "acme-desk-app"', '"profileFolder": "acme-desk"', '"linkScheme": "acme-desk"']:
                self.assertIn(value, record)
            self.assertIn('Acme-Desk-', read('scripts/build-desktop-artifact.ts'))
            self.assertIn('T3: { ...t3, workflow }', read('apps/server/src/workflows/WorkflowRuntime.ts'))
            self.assertIn('acme-desk-server', read('apps/server/src/cloud/bootService.ts'))
            self.assertIn('".acme-desk"', read('apps/server/src/os-jank.ts'))
            self.assertIn('acme-desk-mark.svg', read('apps/web/index.html'))
            self.assertIn('Acme', read('apps/web/public/acme-desk-mark-small.svg'))
            callback = subprocess.run(
                ['node', '--input-type=module', '-e', 'import { SIGN_IN_CALLBACK } from '
                 f"{json.dumps(str(tree / 'packages/shared/src/signInCallback.ts'))}; console.log(SIGN_IN_CALLBACK)"],
                capture_output=True, text=True, check=True)
            self.assertEqual(callback.stdout.strip(), 'acme-desk://attest')
            # The web client a server carries offers the app of the same name, at its own scheme.
            links = read('apps/web/src/components/multiplayer/z3App.ts')
            self.assertIn('COMMONS_APP_NAME = "Acme Desk"', links)
            self.assertIn('isForZ3 ? "acme-desk"', read('packages/shared/src/remote.ts'))
            self.assertIn('Open in Acme Desk', read('apps/web/src/components/multiplayer/SharedPairing.tsx'))
            self.assertIn('"https://example.invalid/privacy?a=1&b=2"', read('apps/web/src/legalLinks.ts'))
            self.assertIn('label: window.desktopBridge ? "Acme-Desk-Desktop" : "Acme-Desk-Web"',
                          read('apps/web/src/cloud/memberDevice.ts'))
            self.assertIn('In Acme Desk öffnen', read('apps/web/src/i18n/translations/de.json'))
            self.assertIn(f'{base}/Acme-Desk-arm64.dmg', links)
            self.assertIn(f'distribution && "{base}/"', record)
            self.assertIn('{"provider":"generic","url":"' + base + '/","channel":"latest"}',
                          read('scripts/build-desktop-artifact.ts'))
            updates = read('apps/web/src/components/desktopUpdate.logic.ts')
            self.assertIn('return distributionReleasesUrl ??', updates)
            self.assertNotIn('/tag/v', updates)
            self.assertEqual(updates.count('return desktopReleaseRepositoryUrl(repository);'), 2)
            # No credentials, network or real publisher, even if the guard regresses.
            (root / 'gh').write_text('#!/bin/sh\ntouch "$CALLED"\nexit 1\n')
            (root / 'gh').chmod(0o755)
            refusal = subprocess.run(['bash', INSTALLER / 'publish.sh', root, file],
                                     env=env | {'PATH': f'{root}:{env["PATH"]}', 'CALLED': str(root / 'called')},
                                     text=True, capture_output=True)
            self.assertNotEqual(refusal.returncode, 0)
            self.assertIn('Refusing to publish', refusal.stderr)
            self.assertFalse((root / 'called').exists())
            self.assertIn('string | null = null;', links)
            self.check_brand_sources(tree, ('apps/web', 'apps/desktop', 'apps/server', 'packages'))
            apply('restore')
            apply('mobile')
            self.assertIn('github.com/example/acme-desk/commit/', read('packages/client-runtime/src/appCommit.ts'))
            self.assertFalse((tree / 'assets/foxnet/z3/app-icon.icon/Assets/.DS_Store').exists())
            config = read('apps/mobile/app.config.ts')
            self.assertIn('scheme: "acme-desk"', config)
            self.assertIn('iosBundleIdentifier: "com.example.acmedesk.phone"', config)
            self.assertIn('WORDMARK = "acme"', read('apps/mobile/src/components/CompactBrandTitle.tsx'))
            self.assertEqual((tree / 'apps/mobile/assets/z3-mark-small.png').read_bytes(),
                             (folder / 'mark-small.png').read_bytes())
            self.check_brand_sources(tree, ('apps/mobile', 'apps/mobile-nitro/src', 'packages'))

    def check_brand_sources(self, tree, roots):
        # Nobody may read "Z3" anywhere, translations and agent instructions included. What stays is
        # lowercase or part of an identifier: stored keys, token types, headers, code prefixes, the
        # version track, the archive protocol and the onz3.app service.
        name = re.compile(r'(?<!\w)Z3(?!\w)', re.ASCII)
        leftover = re.compile(r'endograph/z3|4YENB7yH|foxnet\.z3|@z3\.invalid|[/.]z3-mark.*svg|'
                              r'\bz3://|\bz3[|]|[|]z3\)|"z3:"|["`]Z3["`]|Z3-arm64|'
                              r'(?<!foxnet/)\.z3(?:/|")|(?:scheme|WORDMARK|product)[: =]+"z3"')
        for root in roots:
            for file in (tree / root).rglob('*'):
                if file.suffix not in ('.ts', '.tsx', '.html', '.webmanifest', '.svg', '.mjs', '.cjs', '.json',
                                       '.md', '.css', '.swift'):
                    continue
                if '.test' in file.name or file.is_symlink() or not file.is_file():
                    continue
                text = file.read_text()
                match = name.search(text) or leftover.search(text)
                if match:
                    self.fail(f'{file.relative_to(tree)} still contains {match[0]}')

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
                                 ' "auth status"*) echo work; echo owner;; "auth token"*) echo "$4";;'
                                 ' *permissions.push*) [ "$GH_TOKEN" = owner ] && echo true || echo false;;'
                                 ' "release create"*) echo "$GH_TOKEN $*" > "$OUT";; esac'}.items():
                (root / name).write_text(f'#!/bin/sh\n{script}\n')
                (root / name).chmod(0o755)
            (root / 'notes.md').write_text('What is new\n')

            def publish(*options, feed=good, latest='v2026.1230.6', compare='behind', token='x'):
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
                env = {'PATH': f'{root}:{os.environ["PATH"]}', 'GH_TOKEN': token, 'OUT': str(out), 'LATEST': latest, 'COMPARE': compare}
                result = subprocess.run(['bash', INSTALLER / 'publish.sh', build, root / 'notes.md', *options], capture_output=True,
                                        text=True, env=env)
                self.assertEqual(result.returncode == 0, out.exists(), result.stderr)
                return out.read_text() if out.exists() else result.stderr

            for latest in ('v2026.1230.6', 'v0.1.19-z3.20261231.905', 'v0.1.9-z3.20270101.1'):
                created = publish(latest=latest)
                self.assertIn(f'release create v{version}', created)
                self.assertIn('--latest', created)
            self.assertTrue(publish(token='').startswith('owner release create'))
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
