"""Every commit on main has to say which feature it belongs to."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


SCRIPTS = Path(__file__).resolve().parents[1]
OLD, NEW = 'v0.1.0-nightly.20260101.1', 'v0.1.0-nightly.20260102.2'


class FeatureTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.git('init', '-q', '-b', 'main')
        for key, value in {'user.email': 'test@example.invalid', 'user.name': 'Test',
                           'core.hooksPath': os.devnull}.items():
            self.git('config', key, value)
        self.commit('upstream', shared='one\n')
        self.git('tag', OLD)
        self.git('switch', '-q', '-c', 'upstream')
        self.commit('upstream, which has no label', shared='theirs\n')
        self.git('tag', NEW)
        self.git('switch', '-q', 'main')
        self.commit('feat: tide\n\nZ3-Feature: tide', shared='ours\n', known={'tide': 'Tide', 'bots': 'Bots'})
        spec = importlib.util.spec_from_file_location('features', SCRIPTS / 'z3-features.py')
        self.features = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.features)

    def git(self, *args, check=True):
        return subprocess.run(['git', *args], cwd=self.root, check=check, text=True,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL).stdout.strip()

    def commit(self, message, known=None, commits=None, **files):
        for name, content in files.items():
            (self.root / name).write_text(content)
        if known:
            (self.root / 'z3').mkdir(exist_ok=True)
            (self.root / 'z3/features.json').write_text(json.dumps({'features': known, 'commits': commits or {}}))
        self.git('add', '-A')
        self.git('commit', '-qm', message)
        return self.git('rev-parse', 'HEAD')

    def refused(self, reason):
        with self.assertRaisesRegex(RuntimeError, reason):
            self.features.check(self.root)

    def test_a_commit_needs_a_known_feature(self):
        self.features.check(self.root)
        self.commit('fix: a typo\n\nZ3-Feature: tied', other='x')
        self.refused('tied is not in')

    def test_a_commit_that_landed_without_a_label_gets_one_in_the_list(self):
        sha = self.commit('fix: no label', other='x')
        self.refused('no Z3-Feature line')
        self.commit('docs: label it\n\nZ3-Feature: bots', known={'tide': 'Tide', 'bots': 'Bots'},
                    commits={sha: ['bots']})
        self.features.check(self.root)

    def test_a_merge_names_the_features_it_edited(self):
        self.git('merge', '-q', NEW, check=False)
        self.commit('merge\n\nZ3-Feature: bots', shared='both\n')
        self.refused(r'shared \(tide\)')
        self.git('commit', '-q', '--amend', '-m', 'merge\n\nZ3-Feature: tide')
        self.features.check(self.root)

    def test_a_merge_without_edits_needs_no_label(self):
        self.git('switch', '-q', '-c', 'side', 'HEAD~1')
        self.commit('fix: elsewhere\n\nZ3-Feature: bots', other='x')
        self.git('switch', '-q', 'main')
        self.git('merge', '-q', '--no-edit', 'side')
        self.features.check(self.root)

    def test_only_merged_upstream_history_between_tags_is_exempt(self):
        self.git('switch', '-q', 'upstream')
        pin = self.commit('upstream before its next nightly', other='one')
        self.commit('upstream after the pin', other='two')
        self.git('update-ref', 'refs/remotes/upstream/main', 'upstream')
        self.git('switch', '-q', 'main')
        self.git('merge', '-q', pin, check=False)
        self.commit('merge\n\nZ3-Feature: tide', shared='both\n')
        self.features.check(self.root)
        self.assertEqual(self.features.upstream_bases(self.root, 'HEAD')[0], pin)
        self.commit('unlabeled local change', other='three')
        self.refused('unlabeled local change')

    def test_only_a_push_to_main_is_checked(self):
        sha = self.commit('wip', other='x')
        self.features.pre_push(self.root, [f'refs/heads/wip {sha} refs/heads/wip {"0" * 40}'])
        self.features.pre_push(self.root, [f'(delete) {"0" * 40} refs/heads/main {sha}'])
        with self.assertRaisesRegex(RuntimeError, 'no Z3-Feature line'):
            self.features.pre_push(self.root, [f'refs/heads/wip {sha} refs/heads/main {"0" * 40}'])


if __name__ == '__main__':
    unittest.main()
