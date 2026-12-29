"""The client half of the builder: symlink swap, status, and browser vs desktop builds."""
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]


def load_builder(web_cache):
    os.environ['T3_WEB_CACHE'] = str(web_cache)
    spec = importlib.util.spec_from_file_location('t3_mcp_build', ROOT / 'scripts/t3-mcp-build.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class HandoffTests(unittest.TestCase):
    """The server build hands its source tree to the web build; trees are deleted in the background."""
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        os.environ['T3_MCP_CACHE'] = str(self.root / 'mcp')
        self.addCleanup(os.environ.pop, 'T3_MCP_CACHE')
        self.builder = load_builder(self.root / 'web')
        self.work = self.root / 'web/.build-x'
        self.work.mkdir(parents=True)

    def handoff(self, version, identity):
        tree = self.builder.handoff_path(version)
        (tree / 'source').mkdir(parents=True)
        (tree / 'handoff.json').write_text(json.dumps({'source': 'a' * 40, 'identity': identity}))
        return tree

    def test_web_build_claims_the_matching_tree(self):
        tree = self.handoff('1.2.3', self.builder.identity('1.2.3'))
        sha, source = self.builder.claim_source('1.2.3', self.work)
        self.assertEqual((sha, source), ('a' * 40, self.work / 'handoff/source'))
        self.assertTrue(source.is_dir())
        self.assertFalse(tree.exists())

    def test_tree_from_other_build_inputs_is_not_claimed(self):
        tree = self.handoff('1.2.3', '1.2.3-stale')
        self.assertIsNone(self.builder.claim_source('1.2.3', self.work))
        self.assertIsNone(self.builder.claim_source('9.9.9', self.work))
        self.assertTrue(tree.is_dir())

    def test_discard_moves_the_tree_aside_at_once(self):
        tree = self.handoff('1.2.3', 'x')
        self.builder.discard(tree, delay=0)
        self.assertFalse(tree.exists())
        self.builder.discard(tree)  # already gone: no error
        for _ in range(50):
            if not list(tree.parent.iterdir()):
                break
            subprocess.run(['sleep', '0.1'])
        self.assertEqual(list(tree.parent.iterdir()), [])


class ActivationTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.builder = load_builder(self.root / 'web')
        self.artifact = self.root / 'artifact'
        runtime = self.artifact / 'runtime'
        (runtime / 'client-published').mkdir(parents=True)
        (runtime / 'client-published/index.html').write_text('published')
        (runtime / 'client').symlink_to('client-published')
        (self.artifact / 'manifest.json').write_text(json.dumps({'version': '1.2.3'}))

    def test_without_web_patches_the_published_client_is_expected(self):
        self.builder.WEB_PATCHES = []
        self.assertEqual(self.builder.web_status(self.artifact), 'published client (no web patches enabled)')
        self.builder.web_activate(self.artifact, self.root / 'old/client')
        self.assertIn('stale overlay', self.builder.web_status(self.artifact))

    def test_activate_swaps_and_restores_the_served_client(self):
        # As if a browser patch were enabled (none is since 2026-10-14).
        self.builder.WEB_PATCHES = list(self.builder.DESKTOP_PATCHES[:1]) or ['sidebar-groups']
        web = self.root / 'web' / self.builder.web_identity('1.2.3') / 'client'
        web.mkdir(parents=True)
        (web / 'index.html').write_text('patched')
        client = self.artifact / 'runtime/client'
        self.assertTrue(self.builder.web_activate(self.artifact, web))
        self.assertEqual((client / 'index.html').read_text(), 'patched')
        self.assertEqual(self.builder.web_status(self.artifact), 'patched client (current)')
        self.assertFalse(self.builder.web_activate(self.artifact, web))
        self.builder.web_activate(self.artifact, 'published')
        self.assertEqual((client / 'index.html').read_text(), 'published')
        self.assertIn('not active', self.builder.web_status(self.artifact))

    def test_artifact_ready_even_when_its_web_build_is_pruned(self):
        node = self.root / 'node'
        node.touch()
        (self.artifact / 'runtime/bin.mjs').touch()
        (self.artifact / 'manifest.json').write_text(json.dumps({'version': '1.2.3', 'validated': True,
                                                                 'node': str(node)}))
        self.builder.web_activate(self.artifact, self.root / 'gone/client')
        self.assertTrue(self.builder.ready(self.artifact))

    def test_combined_build_layout_is_refused(self):
        client = self.artifact / 'runtime/client'
        client.unlink()
        client.mkdir()
        with self.assertRaises(RuntimeError):
            self.builder.web_activate(self.artifact, 'published')
        self.assertIn('predates', self.builder.web_status(self.artifact))


class ClientKindTests(unittest.TestCase):
    """Browser and desktop client builds apply different patch sets and never share a cache entry."""
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.builder = load_builder(Path(temp.name))

    def test_server_patches_come_first_in_every_kind(self):
        servers = self.builder.SERVER_PATCHES
        for kind in ('web', 'desktop'):
            patches = self.builder.client_patches(kind)
            self.assertEqual(patches[:len(servers)], servers)
        self.assertEqual(self.builder.client_patches('desktop')[len(servers):], self.builder.DESKTOP_PATCHES)

    def test_desktop_identity_is_separate(self):
        version = '0.0.46-nightly.20261014.3132'
        web, desktop = self.builder.web_identity(version), self.builder.web_identity(version, 'desktop')
        self.assertNotEqual(web, desktop)
        self.assertTrue(desktop.startswith(version + '-desktop-'))


class LinkHostTests(unittest.TestCase):
    """The link hosts for a commons are baked into a client build, so they are part of its key."""
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.builder = load_builder(Path(temp.name) / 'web')

    def test_hosts_change_every_client_key_and_not_the_servers(self):
        version, keys, servers = '1.2.3', [], set()
        for hosts in (('', ''), ('join.example.test', ''), ('join.example.test', 'shared.example.test')):
            with patch.dict(os.environ, Z3_JOIN_HOST=hosts[0], Z3_SHARED_HOST=hosts[1]):
                keys += [self.builder.web_identity(version), self.builder.web_identity(version, 'desktop')]
                servers.add(self.builder.identity(version))
        self.assertEqual((len(set(keys)), len(servers)), (6, 1))

    def test_hosts_reach_vite_only_when_set_and_bare(self):
        with patch.dict(os.environ, Z3_JOIN_HOST='join.example.test', Z3_SHARED_HOST=''):
            self.assertEqual(self.builder.link_hosts(), {'VITE_Z3_JOIN_HOST': 'join.example.test'})
        for bad in ('https://join.example.test', 'join.example.test/join', 'join.example.test:8443'):
            with patch.dict(os.environ, Z3_JOIN_HOST=bad), self.assertRaises(RuntimeError):
                self.builder.link_hosts()

    def test_beta_values_change_every_key_and_come_as_a_pair(self):
        issuer = {'T3CODE_BETA_PASS_ISSUER': 'https://beta.example.test'}
        both = issuer | {'T3CODE_BETA_PASS_PUBLIC_KEYS': 'pem'}
        keys = set()
        for values in ({}, both):
            # Over any real values in z3/.env.
            with patch.dict(os.environ, dict.fromkeys(both, '') | values):
                self.assertEqual(self.builder.beta_pass(), values)
                keys |= {self.builder.identity('1.2.3'), self.builder.web_identity('1.2.3')}
        self.assertEqual(len(keys), 4)
        with patch.dict(os.environ, dict.fromkeys(both, '') | issuer), self.assertRaises(RuntimeError):
            self.builder.beta_pass()


if __name__ == '__main__':
    unittest.main()
