"""The Linux build: which files it refuses, and the checksum a copy is checked against."""
import importlib.util
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('t3_mcp_build', ROOT / 'scripts/t3-mcp-build.py')
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


def elf(machine):
    return b'\x7fELF\x02\x01\x01' + bytes(9) + (3).to_bytes(2, 'little') + machine.to_bytes(2, 'little')


class LinuxTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_only_target_linux_code_is_accepted(self):
        (self.root / 'ours.node').write_bytes(elf(0xB7))
        (self.root / 'bin.mjs').write_text('#!/usr/bin/env node\n')
        self.assertEqual(builder.foreign_binaries(self.root), [])
        (self.root / 'mac.node').write_bytes(bytes.fromhex('cffaedfe') + bytes(16))
        (self.root / 'intel.node').write_bytes(elf(0x3E))
        self.assertEqual([p.name for p in builder.foreign_binaries(self.root)], ['intel.node', 'mac.node'])
        self.assertEqual([p.name for p in builder.foreign_binaries(self.root, 'x64')], ['mac.node', 'ours.node'])

    def test_tree_digest_covers_contents_names_and_modes(self):
        file = self.root / 'a'
        file.write_text('one')
        file.chmod(0o644)
        seen = {builder.tree_digest(self.root)}
        file.chmod(0o755)
        seen.add(builder.tree_digest(self.root))
        file.write_text('two')
        seen.add(builder.tree_digest(self.root))
        file.rename(self.root / 'b')
        seen.add(builder.tree_digest(self.root))
        self.assertEqual(len(seen), 4)

    def test_linux_builds_have_their_own_identity(self):
        version = '0.0.46-nightly.20261014.3132'
        self.assertTrue(builder.linux_identity(version).startswith(version + '-linux-arm64-'))
        self.assertTrue(builder.linux_identity(version, 'x64').startswith(version + '-linux-x64-'))


if __name__ == '__main__':
    unittest.main()
