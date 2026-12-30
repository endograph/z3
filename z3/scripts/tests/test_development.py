"""Which commit a build uses, which release it may be built as, and what changes its key."""
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch


SCRIPTS = Path(__file__).resolve().parents[1]
OLD, NEW = '0.1.0-nightly.20260101.1', '0.1.0-nightly.20260102.2'


class DevelopmentTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / 'repo'
        self.root.mkdir()
        self.git('init', '-q', '-b', 'main')
        self.git('config', 'user.email', 'test@example.invalid')
        self.git('config', 'user.name', 'Test')
        self.git('config', 'core.hooksPath', os.devnull)
        self.commit('upstream', 'apps/server/base', 'one')
        self.git('tag', f'v{OLD}')
        self.git('switch', '-q', '-c', 'upstream')
        self.commit('upstream', 'apps/server/base', 'two')
        self.git('tag', f'v{NEW}')
        self.commit('upstream', 'apps/server/base', 'three')
        self.git('update-ref', 'refs/remotes/upstream/main', 'upstream')
        self.git('switch', '-q', 'main')
        self.commit('feat: ours', 'apps/server/ours', 'ours')
        self.git('tag', 'v2026.101.1')
        self.git('tag', 'v0.1.0-z3.20260103.1405')
        spec = importlib.util.spec_from_file_location('builder', SCRIPTS / 't3-mcp-build.py')
        self.builder = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.builder)
        self.builder.ROOT = self.root

    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.root, text=True).strip()

    def commit(self, message, filename, content):
        file = self.root / filename
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(content)
        self.git('add', filename)
        self.git('commit', '-qm', message)

    def refused(self, version, commit, reason):
        with self.assertRaisesRegex(RuntimeError, reason):
            self.builder.upstream_release(version, commit)

    def test_release_is_read_from_a_merged_and_from_a_rebased_history(self):
        self.assertEqual(self.builder.upstream_release(OLD, 'main'), self.git('rev-parse', f'v{OLD}'))
        self.refused(NEW, 'main', f'does not contain T3 Code {NEW}')
        self.git('switch', '-q', '-c', 'merged')
        self.git('merge', '-q', '--no-edit', f'v{NEW}')
        self.git('switch', '-q', '-c', 'rebased', 'main')
        self.git('rebase', '-q', '--onto', f'v{NEW}', f'v{OLD}')
        for branch in ('merged', 'rebased'):
            self.assertEqual(self.builder.upstream_release(NEW, branch), self.git('rev-parse', f'v{NEW}'))
            self.refused(OLD, branch, f'contains T3 Code {NEW}')
        self.assertEqual(self.builder.input_key('merged', 'server'), self.builder.input_key('rebased', 'server'))

    def test_upstream_between_two_releases_is_refused(self):
        self.git('merge', '-q', '--no-edit', 'upstream')
        self.refused(NEW, 'main', '1 upstream commits after')
        with patch.dict(os.environ, Z3_CHECKED_UPSTREAM=self.git('rev-parse', 'upstream~1')):
            self.refused(NEW, 'main', '1 upstream commits after')
        with patch.dict(os.environ, Z3_CHECKED_UPSTREAM=self.git('rev-parse', 'upstream')):
            self.assertEqual(self.builder.upstream_release(NEW, 'main'), self.git('rev-parse', f'v{NEW}'))

    def test_a_release_branch_wins_over_main_and_the_override_over_both(self):
        with patch.dict(os.environ):
            os.environ.pop('Z3_STACK', None)
            self.assertEqual(self.builder.z3_ref(NEW), 'main')
            self.git('branch', 'nightly/2')
            self.assertEqual(self.builder.z3_ref(NEW), 'nightly/2')
            os.environ['Z3_STACK'] = 'HEAD'
            self.assertEqual(self.builder.z3_ref(NEW), 'HEAD')

    def test_only_what_a_build_is_made_from_changes_its_key(self):
        changes = {
            'apps/server/src/a.ts': {'server', 'web'}, 'packages/shared/src/a.ts': {'server', 'web'},
            'pnpm-lock.yaml': {'server', 'web'}, 'apps/web/src/a.ts': {'web'},
            'packages/client-runtime/src/a.ts': {'web'}, 'apps/server/src/a.test.ts': set(),
            'apps/mobile/a.ts': set(), 'apps/mobile-nitro/a.ts': set(), 'apps/desktop/a.ts': set(),
            'docs/a.md': set(), 'README.md': set(), 'z3/scripts/a.py': set(),
        }
        keys = {kind: self.builder.input_key('main', kind) for kind in ('server', 'web')}
        for path, expected in changes.items():
            self.commit('change', path, 'new')
            now = {kind: self.builder.input_key('main', kind) for kind in keys}
            self.assertEqual({kind for kind in keys if now[kind] != keys[kind]}, expected, path)
            keys = now

    def test_a_build_gets_the_files_of_the_commit(self):
        self.commit('vendor', '.repos/other/file', 'reference')
        (self.root / 'apps/server/ours').write_text('not committed')
        work = self.root.parent / 'work'
        work.mkdir()
        source = self.builder.export_source('main', work)
        self.assertEqual((source / 'apps/server/ours').read_text(), 'ours')
        self.assertFalse((source / '.repos').exists())
