"""Development commits and release rehearsals in a disposable repository."""
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch


SCRIPTS = Path(__file__).resolve().parents[1]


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
        self.commit('upstream', 'base', 'original')
        self.git('tag', 'v1.0.0')
        self.commit('foxnet: sample', 'apps/server/sample', 'initial')
        self.commit('fix: update sample', 'apps/server/sample', 'updated')
        self.commit('feat: client', 'apps/web/new', 'browser')
        self.commit('docs: notes', 'z3/README.md', 'notes')

    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.root, text=True).strip()

    def commit(self, message, filename, content):
        file = self.root / filename
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(content)
        self.git('add', filename)
        self.git('commit', '-qm', message)

    def test_build_includes_ordinary_commits_in_the_right_targets(self):
        spec = importlib.util.spec_from_file_location('builder', SCRIPTS / 't3-mcp-build.py')
        builder = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(builder)
        builder.ROOT = self.root
        builder.STACK_DIR = self.root.parent / 'patches'
        builder.ENABLED = builder.SERVER_PATCHES = ['sample']
        builder.WEB_PATCHES = []
        with patch.dict(os.environ, Z3_STACK='main'):
            builder.select_stack('1.0.0')
        self.assertEqual(builder.server_inputs(), ['sample', 'source'])
        self.assertEqual(builder.client_patches('web'), ['sample', 'source', 'client'])
        checkout = self.root.parent / 'build'
        self.git('worktree', 'add', '--detach', '-q', str(checkout), 'v1.0.0')
        builder.apply_patches(checkout, builder.server_inputs())
        self.assertEqual((checkout / 'apps/server/sample').read_text(), 'updated')
        self.assertFalse((checkout / 'apps/web/new').exists())
        builder.apply_patches(checkout, ['client'])
        self.assertEqual((checkout / 'apps/web/new').read_text(), 'browser')
        self.assertFalse((checkout / 'z3').exists())

    def test_mobile_paths_stay_out_of_exported_feature_patches(self):
        self.git('switch', '-q', '--detach', 'v1.0.0')
        for filename, content in [('apps/server/feature', 'srv'), ('apps/mobile/feature', 'ios')]:
            file = self.root / filename
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text(content)
            self.git('add', filename)
        self.git('commit', '-qm', 'foxnet: feature')
        self.commit('foxnet: mobile-only', 'apps/mobile/only', 'ios-only')
        head = self.git('rev-parse', 'HEAD')
        spec = importlib.util.spec_from_file_location('builder', SCRIPTS / 't3-mcp-build.py')
        builder = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(builder)
        builder.ROOT = self.root
        builder.STACK_DIR = self.root.parent / 'patches-mobile'
        builder.ENABLED = builder.SERVER_PATCHES = ['feature']
        builder.WEB_PATCHES = []
        with patch.dict(os.environ, Z3_STACK=head):
            builder.select_stack('1.0.0')
        self.assertFalse(builder.patch_path('mobile-only').exists())
        self.assertNotIn('apps/mobile', builder.patch_path('feature').read_text())
        checkout = self.root.parent / 'build-mobile'
        self.git('worktree', 'add', '--detach', '-q', str(checkout), 'v1.0.0')
        builder.apply_patches(checkout, builder.server_inputs())
        self.assertEqual((checkout / 'apps/server/feature').read_text(), 'srv')
        self.assertFalse((checkout / 'apps/mobile/feature').exists())

    def test_port_rebases_a_candidate_and_leaves_development_alone(self):
        before = self.git('rev-parse', 'main')
        self.git('switch', '-q', '--detach', 'v1.0.0')
        self.commit('new upstream', 'base', 'next')
        self.git('tag', 'v1.0.1')
        self.git('switch', '-q', 'main')
        self.git('remote', 'add', 'upstream', str(self.root))
        script = self.root / 'z3/scripts/port.sh'
        script.parent.mkdir(parents=True)
        script.write_bytes((SCRIPTS / 'port.sh').read_bytes())
        subprocess.run(['bash', script, '1.0.1'], check=True, cwd=self.root,
                       env=dict(os.environ, Z3_PORT_TREE=str(self.root.parent / 'candidate')))
        self.assertEqual(self.git('rev-parse', 'HEAD'), before)
        self.assertEqual(self.git('show', 'nightly/1:base'), 'next')
        self.assertEqual(self.git('show', 'nightly/1:apps/server/sample'), 'updated')
        self.git('merge-base', '--is-ancestor', 'v1.0.1', 'nightly/1')
