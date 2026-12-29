#!/usr/bin/env python3
"""Build release-specific T3 server artifacts and patched web clients without
touching a running T3 installation.

The server artifact (server patches, published client) and the web client
(all patches, built from source) are separate caches so a server sync never
waits on the slow web build. An artifact's runtime/client is a symlink: to its
own published copy, or to a cached patched client that `web-activate` swaps in
while the server keeps running (it opens static files per request)."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request

TOOLS = Path(__file__).resolve().parent.parent
ROOT = TOOLS.parent
# Applied in this order, each with the app it changes and the focused tests
# (relative to that app) that cover it; set T3_MCP_TESTS=1 to run them. A patch that no longer fits upstream
# can be switched off here on its own; the builder never applies a disabled
# patch, and the smoke test skips its checks. docs/patches.md lists them all.
PATCHES = {
    'external-mcp': (True, 'server', ['src/mcp/ExternalMcpAccess.test.ts', 'src/mcp/McpHttpServer.test.ts']),
    # Ported to orchestration-v2 on 2026-10-02 (internal message.external.post command).
    'thread-messages': (True, 'server', ['src/mcp/ThreadMessages.test.ts',
                                         'src/orchestration-v2/ExternalMessagePost.test.ts']),
    # Random in snooze menus. A server patch because the server must accept the new
    # `snoozeRandomOption` setting; the desktop app gets the UI from this same patch. Its tests
    # are in client-runtime and apps/web, which the server build doesn't install, so a port
    # runs them by hand (docs/patches.md).
    'snooze-random': (True, 'server', []),
    # Per-thread custom avatars (emoji, Lucide icon, or monogram + color) on all thread rows,
    # synced via upstream `thread.tag.set` (`avatar:*` tags) and settable by agents via the
    # deferred `t3_thread_organize` MCP tool (`set_avatar` / `clear_avatar`). A server patch
    # because the server runs the MCP handler; the desktop app gets the UI from this same patch.
    'thread-avatars': (True, 'server', ['src/mcp/toolkits/thread/threadAvatar.test.ts']),
    # Bots (2026-12-09; replaced sidebar-groups when custom groups were dropped for upstream's
    # thread groups). Stacked on thread-avatars. A `bot` thread tag (legacy
    # `group:bots` is recognised and migrated), `mark_bot` / `unmark_bot` on the deferred
    # `t3_thread_organize` MCP tool, and the desktop Bots section. A server patch because the
    # server runs those MCP actions; the desktop app gets the UI from this same patch. Its
    # contracts test (`packages/contracts/src/botThreads.test.ts`) isn't installed by either
    # build, so a port runs it by hand; its web test runs with reup-button's below.
    'bots': (True, 'server', ['src/mcp/toolkits/thread/threadBot.test.ts']),
    # Several people share one environment and its logins. Stacked on bots. The
    # server enforces who may do what; the desktop app gets the People settings from this
    # same patch. These tests cover the launcher, whose thread is whose, links and what each RPC
    # allows; the lab in scripts/multiplayer covers the rest on Linux.
    'multiplayer': (True, 'server', ['src/process/agentLaunch.test.ts',
                                     'src/multiplayer/SharedThreads.test.ts',
                                     'src/multiplayer/MemberLinks.test.ts',
                                     'src/auth/RpcAuthorization.test.ts']),
    # Client patches change apps/web, built separately from the server. A
    # `web` patch goes into the client served to browsers (`web-sync`) and
    # into the desktop app; a `desktop` patch only into the desktop app
    # (`desktop-prepare`, t3-desktop-update.sh).
    # Tappable links into a commons, on multiplayer. In browsers too, because its
    # owner adds people from the web client of the commons itself. The hosts come from .env (link_hosts below); the
    # iPhone's half is in mobile-multiplayer. A port runs client-runtime's
    # memberLink.test.ts by hand.
    'invitation-links': (True, 'web', []),
    # Stacked on bots (its working tree commits that patch first).
    # Includes the quiet idle look while an update waits. Also runs the web
    # tests of thread-avatars and bots: they are server patches, and the server
    # build doesn't install apps/web.
    'reup-button': (True, 'desktop', ['src/components/sidebar/foxnetReup.test.ts',
                                      'src/components/sidebar/foxnetQuietUpdate.test.ts',
                                      'src/threadAvatars.test.ts',
                                      'src/components/Sidebar.bots.test.ts']),
}
ENABLED = [name for name, (enabled, _, _) in PATCHES.items() if enabled]
SERVER_PATCHES = [name for name in ENABLED if PATCHES[name][1] == 'server']
WEB_PATCHES = [name for name in ENABLED if PATCHES[name][1] == 'web']
DESKTOP_PATCHES = [name for name in ENABLED if PATCHES[name][1] in ('web', 'desktop')]
# Client builds start from a server-patched tree, so server patches come first.
assert ENABLED[:len(SERVER_PATCHES)] == SERVER_PATCHES, 'list server patches before client patches'


# A local ~/.npmrc sets the 7-day supply-chain cooldown (min-release-age=7,
# 2026-10-23). T3 is exempt (2026-10-24):
# a nightly is hours old by design.
# Same for the pnpm install of T3's locked dependencies in toolchain().
NO_COOLDOWN = ['--min-release-age=0']


def server_inputs():
    return SERVER_PATCHES + (['source'] if PATCH_DIR and patch_path('source').exists() else [])


def client_patches(kind):
    """Every patch a `web` (browser) or `desktop` client build applies, in order."""
    extra = WEB_PATCHES if kind == 'web' else DESKTOP_PATCHES
    changes = ['client'] if kind == 'web' else ['client', 'client-desktop']
    return server_inputs() + extra + [name for name in changes if PATCH_DIR and patch_path(name).exists()]


# Original release commits select features per target. Changes on top are
# cumulative diffs, so ordinary development commits need no naming convention.
STACK_DIR = Path.home() / '.t3/z3/patches'
PATCH_DIR = None


def git(*args):
    return subprocess.run(['git', '-C', str(ROOT), *args], check=True, stdout=subprocess.PIPE).stdout


def stack_ref(version):
    if os.environ.get('Z3_STACK'):
        return os.environ['Z3_STACK']
    branch = f'nightly/{version.rsplit(".", 1)[-1]}'
    known = subprocess.run(['git', '-C', str(ROOT), 'show-ref', '-q', '--verify', f'refs/heads/{branch}']).returncode == 0
    return branch if known else 'main'


def stack_commits(ref):
    """(name, commit) for each patch on `ref`, oldest first."""
    matches = git('log', '--first-parent', '--grep=^foxnet: ', '--format=%H %s', '-n', '100', ref)
    tip = next((line.split()[0] for line in matches.decode().splitlines()
                if line.partition(' ')[2].startswith('foxnet: ')), None)
    if not tip:
        raise RuntimeError(f'{ref}: missing Z3 release commits')
    found = []
    for line in git('log', '--first-parent', '-n', '100', '--format=%H %s', tip).decode().splitlines():
        commit, subject = line.split(' ', 1)
        if not subject.startswith('foxnet: '):
            break
        name = subject.removeprefix('foxnet: ')
        if not re.fullmatch(r'[a-z0-9-]+', name):
            raise RuntimeError(f'{ref}: invalid patch name {name!r}')
        found.insert(0, (name, commit))
    names = [name for name, _ in found]
    if not found or len(set(names)) != len(names):
        raise RuntimeError(f'{ref}: expected one "foxnet: <name>" commit per patch on top of upstream, found {names}')
    missing = [name for name in ENABLED if name not in names]
    if missing:
        raise RuntimeError(f'{ref} has no commit for {", ".join(missing)}')
    return found


MOBILE_ONLY = ['apps/mobile', 'apps/mobile-nitro', 'assets/foxnet/z3']


def export_changes(work, base, head, desktop_files):
    # Web changes apply after the invitation and desktop patches. Mobile
    # builds use a checkout and never consume the exported patch files.
    client = ['apps/web', 'packages/client-runtime']
    skip = client + MOBILE_ONLY + [
        'z3', 'desktop', 'docs', 'AGENTS.md', 'README.md', '.gitignore',
        'scripts/port.sh', 'scripts/t3-mcp-*.py', 'scripts/z3-*.sh', 'scripts/tests',
    ]
    exports = [('source', ['.', *(f':(exclude){p}' for p in skip)]),
               ('client', [*client, *(f':(exclude){p}' for p in desktop_files)])]
    # A browser build has no such files to change.
    if desktop_files:
        exports.append(('client-desktop', desktop_files))
    for name, paths in exports:
        diff = git('diff', '--binary', '--no-ext-diff', '--no-textconv', '--no-renames',
                   '--src-prefix=a/', '--dst-prefix=b/', base, head, '--', *paths)
        if diff:
            (work / f't3-{name}.patch').write_bytes(diff)


def select_stack(version):
    """Point patch_path at the stack for `version`, writing its files if needed."""
    global PATCH_DIR
    ref = stack_ref(version)
    head = git('rev-parse', '--verify', f'{ref}^{{commit}}').decode().strip()
    target = STACK_DIR / head
    if not target.is_dir():
        STACK_DIR.mkdir(parents=True, exist_ok=True)
        work = Path(tempfile.mkdtemp(prefix='.export-', dir=STACK_DIR))
        commits = stack_commits(head)
        non_mobile = ['.', *(f':(exclude){p}' for p in MOBILE_ONLY)]
        for name, commit in commits:
            if name not in ENABLED:
                continue
            # Pinned options: these bytes are the build keys. Mobile paths stay
            # out so cross-surface commits never bust server/web caches.
            (work / f't3-{name}.patch').write_bytes(git(
                '-c', 'core.abbrev=11', '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false',
                '-c', 'diff.algorithm=myers', '-c', 'diff.renames=true', 'diff', '--no-ext-diff', '--no-textconv',
                f'{commit}^', commit, '--', *non_mobile))
        if commits[-1][1] != head:
            desktop_files = [path for name, commit in commits if name in DESKTOP_PATCHES and name not in WEB_PATCHES
                             for path in git('diff', '--name-only', '--diff-filter=A', f'{commit}^', commit,
                                             '--', 'apps/web').decode().splitlines()]
            export_changes(work, commits[-1][1], head, desktop_files)
        try:
            work.rename(target)
        except OSError:  # another run wrote the same export first
            shutil.rmtree(work)
    PATCH_DIR = target


def patch_path(name):
    return PATCH_DIR / f't3-{name}.patch'


CACHE = Path(os.environ.get('T3_MCP_CACHE', str(Path.home() / '.t3/foxnet-mcp')))
WEB_CACHE = Path(os.environ.get('T3_WEB_CACHE', str(Path.home() / '.t3/foxnet-web')))
RUNNING = Path.home() / '.t3/foxnet-server-mcp-running'
SERVER_URL = 'http://127.0.0.1:3773'

def stamp(message):
    print(f'[{time.strftime("%H:%M:%S")}] {message}', file=sys.stderr, flush=True)


def run(args, cwd=None, env=None, capture=False):
    args = [str(a) for a in args]
    if capture:
        return subprocess.run(args, cwd=cwd, env=env, check=True, text=True, stdout=subprocess.PIPE).stdout
    # Build steps are timestamped so a slow sync's log shows where the time went.
    stamp('$ ' + ' '.join(os.path.basename(a) if a.startswith('/') else a for a in args))
    started = time.monotonic()
    subprocess.run(args, cwd=cwd, env=env, check=True, text=True, stdout=sys.stderr)
    stamp(f'  took {time.monotonic() - started:.1f}s')


def discard(path, delay=60):
    """Delete a build tree in the background. A source tree with its
    node_modules takes ~25s to delete, which used to hold up the restart; the
    delay keeps it clear of the restart that follows a server build."""
    trash = path.with_name(f'.trash-{path.name.lstrip(".")}-{time.time_ns()}')
    try:
        path.rename(trash)
    except FileNotFoundError:
        return
    sweep([trash], delay)


def sweep(paths, delay=0):
    if paths:
        subprocess.Popen(['/bin/sh', '-c', f'sleep {int(delay)}; exec nice -n 19 rm -rf "$@"', '_', *map(str, paths)],
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         start_new_session=True)


def sweep_stale(cache, keep=None):
    """Trash left by an interrupted delete, and source trees no web build claimed."""
    sweep(list(cache.glob('.trash-*')))
    for handoff in cache.glob('.source-*'):
        if handoff.name != keep:
            discard(handoff, delay=0)


def check_version(version):
    if not re.fullmatch(r'\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?', version):
        raise RuntimeError('An exact T3 release version is required')


RELEASES = 'https://github.com/pingdotgg/t3code/releases/download'


def release_archive(version, destination, platform='darwin-arm64'):
    """Since .3203 the `t3` npm package is only a launcher (bin/t3.mjs) that
    downloads this archive from the GitHub release. It holds what the
    @t3code/t3-darwin-arm64 package used to: client/, node_modules/,
    resource-monitor/ and the compiled t3 binary. Verified like the launcher
    does, against the release's SHA256SUMS."""
    name = f't3-{version}-{platform}.tar.gz'
    verified_archive(f'{RELEASES}/v{version}', name, 'SHA256SUMS', destination)
    return destination


def verified_archive(base, name, sums_name, destination):
    """Unpack base/name into destination if it matches the checksum list beside
    it, and return the checksum."""
    with urllib.request.urlopen(f'{base}/{sums_name}', timeout=60) as response:
        sums = response.read().decode()
    expected = next((m.group(1).lower() for m in re.finditer(r'^([0-9a-f]{64})\s+\*?(\S+)$', sums, re.M | re.I)
                     if m.group(2) == name), None)
    if not expected:
        raise RuntimeError(f'{name} is not listed in {base}/{sums_name}')
    destination.mkdir(parents=True)
    archive = destination.parent / name
    run(['curl', '-fsSL', '--retry', '3', f'{base}/{name}', '-o', archive])
    digest = hashlib.sha256()
    with archive.open('rb') as file:
        for chunk in iter(lambda: file.read(1 << 20), b''):
            digest.update(chunk)
    if digest.hexdigest() != expected:
        raise RuntimeError(f'checksum mismatch for {name}')
    run(['tar', '-xzf', archive, '-C', destination, '--strip-components=1'])
    archive.unlink()
    return expected


# Cache keys cover the patches each build applies, not this file's text, so
# editing comments, docs or unrelated steps here doesn't rebuild the server
# (and restart it on the next reup). Bump a recipe when a change to this file
# changes what that build produces.
SERVER_RECIPE = 2
CLIENT_RECIPE = 2
# The name and artwork of every build (z3/brand). Not part of the patches, so named here.
BRAND = [*sorted((TOOLS / 'brand').glob('*.mjs')), ROOT / 'assets/foxnet/z3/z3-ios-1024.png',
         *sorted((ROOT / 'assets/foxnet/z3').glob('favicon-*.png'))]


def digest_of(paths, recipe):
    digest = hashlib.sha256(f'recipe {recipe}\n'.encode())
    for path in [*paths, *BRAND]:
        digest.update(path.read_bytes())
    return digest.hexdigest()[:20]


def with_settings(key, settings):
    """The cache key for a build that bakes in `settings`; unchanged without any."""
    if not settings:
        return key
    return hashlib.sha256(json.dumps([key, settings], sort_keys=True).encode()).hexdigest()[:20]


def identity(version):
    check_version(version)
    select_stack(version)
    # Toggling a patch in PATCHES changes the list, so the key.
    key = digest_of([patch_path(name) for name in server_inputs()]
                    + [TOOLS / 'scripts/t3-mcp-smoke.py'], SERVER_RECIPE)
    return version + '-' + with_settings(key, beta_pass())


def build_setting(name):
    """From the environment, else z3/.env (z3/.env.example)."""
    env = TOOLS / '.env'
    saved = re.search(rf'^(?:export )?{name}=(.*)$', env.read_text() if env.is_file() else '', re.M)
    return os.environ.get(name, saved[1] if saved else '').strip().strip('"\'')


def beta_pass():
    """What the private beta bakes into server and client builds. Empty without it."""
    names = ('T3CODE_BETA_PASS_ISSUER', 'T3CODE_BETA_PASS_PUBLIC_KEYS')
    values = {name: value for name in names if (value := build_setting(name))}
    if len(values) == 1:
        raise RuntimeError('Set both ' + ' and '.join(names) + ', or neither: one alone turns the beta gate off')
    return values


def link_hosts():
    """The link hosts for a commons, as the VITE_ settings a client build bakes in. Unset
    ones are left out."""
    hosts = {}
    for name in ('Z3_JOIN_HOST', 'Z3_SHARED_HOST'):
        host = build_setting(name)
        if host and not re.fullmatch(r'[a-z0-9-]+(\.[a-z0-9-]+)+', host):
            raise RuntimeError(f'{name} must be a bare lowercase hostname')
        if host:
            hosts[f'VITE_{name}'] = host
    return hosts


def web_identity(version, kind='web'):
    check_version(version)
    select_stack(version)
    # Every patch the build applies, in order: client patches are made on top
    # of the server ones, and those also touch packages/contracts.
    prefix = 'desktop-' if kind == 'desktop' else ''
    key = digest_of([patch_path(name) for name in client_patches(kind)], CLIENT_RECIPE)
    return version + '-' + prefix + with_settings(key, link_hosts() | beta_pass())


def ready(path):
    try:
        data = json.loads((path / 'manifest.json').read_text())
        runtime = path / 'runtime'
        # The published client, not runtime/client: that symlink may point at
        # a web build that has since been pruned.
        client = runtime / 'client-published' if (runtime / 'client-published').is_dir() else runtime / 'client'
        return (data['validated'] and (runtime / 'bin.mjs').is_file()
                and (client / 'index.html').is_file() and Path(data['node']).is_file())
    except (OSError, ValueError, KeyError):
        return False


def web_ready(path):
    try:
        return (json.loads((path / 'manifest.json').read_text())['validated']
                and (path / 'client/index.html').is_file())
    except (OSError, ValueError, KeyError):
        return False


def require_darwin_arm64():
    # This build uses macOS native assets. Fail explicitly instead of reusing native assets
    # from a different architecture.
    if sys.platform != 'darwin' or os.uname().machine != 'arm64':
        raise RuntimeError('The patched server build currently targets darwin-arm64')


def fetch_source(version, work):
    """The upstream v<version> tag with `patches` applied, at work/source."""
    refs = run(['git', 'ls-remote', 'https://github.com/pingdotgg/t3code.git',
                f'refs/tags/v{version}', f'refs/tags/v{version}^{{}}'], capture=True)
    refs = dict(line.split()[::-1] for line in refs.splitlines())
    sha = refs.get(f'refs/tags/v{version}^{{}}', refs.get(f'refs/tags/v{version}'))
    if not sha or not re.fullmatch('[0-9a-f]{40}', sha):
        raise RuntimeError(f'No upstream source tag for t3@{version}')
    source = work / 'source'
    source.mkdir()
    archive = work / 'source.tgz'
    try:
        run(['curl', '-fsSL', '--retry', '3', f'https://codeload.github.com/pingdotgg/t3code/tar.gz/{sha}', '-o', archive])
        strip = ['--strip-components=1']
    except subprocess.CalledProcessError:
        # codeload rate-limits unauthenticated downloads (429, 2026-11-19). the local
        # upstream clone has the same commit; git objects are content-addressed,
        # so `git archive` of that sha is the same tree.
        clone = ROOT
        if not (clone / '.git').exists():
            raise
        run(['git', 'fetch', '-q', 'upstream', sha], cwd=clone)
        run(['git', 'archive', '--format=tar.gz', '-o', archive, sha], cwd=clone)
        strip = []
    run(['tar', '-xzf', archive, *strip, '-C', source])
    archive.unlink()
    return sha, source


def apply_patches(source, names):
    print(f't3-mcp: patches: {", ".join(names) or "none"}', file=sys.stderr)
    for name in names:
        run(['git', 'apply', '--check', patch_path(name)], cwd=source)
        run(['git', 'apply', patch_path(name)], cwd=source)


def toolchain(source, version, filters):
    """Install locked dependencies with the release's own Node and package manager."""
    # Use the release's Node major and pinned package manager, not the
    # interactive default. The exact runtime is recorded in the manifest.
    pkg = json.loads((source / 'package.json').read_text())
    # Upstream used a caret range (`^24.13.1`) until `.3541` (2026-10-22), then
    # pinned an exact version (`26.12.1`). A pin is used as is; a range means
    # its newest major.
    requirement = pkg['engines']['node']
    node_spec = re.fullmatch(r'(\d+\.\d+\.\d+)', requirement) or re.match(r'\^(\d+)\.', requirement)
    if not node_spec:
        raise RuntimeError('Unrecognized upstream Node requirement; update the builder')
    run(['fnm', 'install', node_spec[1]])
    node = run(['fnm', 'exec', '--using', node_spec[1], 'node', '-p', 'process.execPath'], capture=True).strip()
    env = dict(os.environ, PATH=str(Path(node).parent) + ':' + os.environ['PATH'], CI='true')
    # Source builds use upstream's public production config. Never import a
    # developer's .env or ambient credentials into a distributable artifact.
    for key in list(env):
        if key.startswith(('T3CODE_', 'VITE_', 'EXPO_PUBLIC_')):
            del env[key]
    shutil.copy2(source / '.env.example', source / '.env')
    pm = pkg['packageManager']
    if not re.fullmatch(r'pnpm@\d+\.\d+\.\d+', pm):
        raise RuntimeError('Unrecognized upstream package manager')
    # pnpm re-verifies a changed lockfile against its supply-chain policy: one
    # npm metadata request per package (~2200). Usually ~15s, but 6 min on
    # 2026-10-13 when npm reset sockets. minimumReleaseAge=0 was meant to skip
    # it, but on 2026-10-14 the check still ran (15s) with it set.
    run(['npx', '--yes', pm, 'install', '--frozen-lockfile', '--config.minimum-release-age=0', *filters],
        cwd=source, env=env)
    run([node, 'scripts/update-release-package-versions.ts', version], cwd=source, env=env)
    return node, env


def focused_tests(source, env, app, names):
    # Focused tests are opt-in (T3_MCP_TESTS=1), for when a patch is edited. They
    # test the patches' own logic, which nightlies don't change; a patch that
    # no longer fits upstream fails the bundle build or the smoke test anyway.
    tests = [test for name in names if name in PATCHES for test in PATCHES[name][2]]
    if os.environ.get('T3_MCP_TESTS') == '1' and tests:
        run([source / 'node_modules/.bin/vp', 'test', 'run', *tests], cwd=source / 'apps' / app, env=env)


def brand(node, env, *args):
    run([node, TOOLS / 'brand/brand.mjs', *args], env=env)


def check_brand(node, env, kind, output, source):
    run([node, TOOLS / 'brand/check.mjs', kind, output, '--source', source], env=env)


def build(version, destination):
    require_darwin_arm64()
    CACHE.mkdir(parents=True, exist_ok=True)
    sweep_stale(CACHE, keep=handoff_path(version).name)
    work = Path(tempfile.mkdtemp(prefix='.build-', dir=CACHE))
    try:
        stamp(f't3-mcp: building {version}; work/log context: {work}')
        sha, source = fetch_source(version, work)
        apply_patches(source, server_inputs())
        node, env = toolchain(source, version, ['--filter=t3...', '--filter=@t3tools/scripts...'])
        server = source / 'apps/server'
        focused_tests(source, env, 'server', SERVER_PATCHES)
        journal = work / 'brand-journal'
        brand(node, env, 'server', source, '--version', version, '--journal', journal)
        # No full typecheck: upstream CI already checks each release, and a
        # whole-server tsc costs ~2 minutes on the build host.
        run([source / 'node_modules/.bin/vp', 'run', 'build:bundle'], cwd=server,
            env=dict(env, **beta_pass()))
        artifact = work / 'artifact'
        artifact.mkdir()
        # Retain an untouched published installation for diagnostics/rollback.
        published = artifact / 'published'
        run(['npm', 'install', '--prefix', published, '--no-audit', '--no-fund', *NO_COOLDOWN, f't3@{version}'], env=env)
        platform = published / 'node_modules/@t3code/t3-darwin-arm64'
        legacy = published / 'node_modules/t3/dist'
        if not platform.is_dir() and not (legacy / 'client').is_dir():
            platform = release_archive(version, published / 'release')
        runtime = artifact / 'runtime'
        shutil.copytree(server / 'dist', runtime)
        check_brand(node, env, 'server', runtime, source)
        # The web build starts from this tree and applies more patches to it.
        brand(node, env, 'restore', source, '--journal', journal)
        if platform.is_dir():
            published_client = platform / 'client'
            shutil.copytree(platform / 'node_modules', runtime / 'node_modules', symlinks=False)
            shutil.copytree(platform / 'resource-monitor', runtime / 'resource-monitor')
        elif (legacy / 'client').is_dir():
            published_client = legacy / 'client'
            shutil.copytree(published / 'node_modules', runtime / 'node_modules', symlinks=False)
            if (legacy / 'resource-monitor').exists():
                shutil.copytree(legacy / 'resource-monitor', runtime / 'resource-monitor')
        else:
            raise RuntimeError('Unsupported published T3 layout; refusing activation')
        # The server serves runtime/client; web-activate repoints this symlink.
        shutil.copytree(published_client, runtime / 'client-published')
        (runtime / 'client').symlink_to('client-published')
        actual = run([node, runtime / 'bin.mjs', '--version'], env=env, capture=True).strip()
        if actual != f't3 v{version}':
            raise RuntimeError(f'Built version mismatch: {actual}')
        run([sys.executable, TOOLS / 'scripts/t3-mcp-smoke.py', node, runtime, ','.join(SERVER_PATCHES)], env=env)
        (artifact / 'manifest.json').write_text(json.dumps({
            'version': version, 'source': sha,
            'patches': {name: hashlib.sha256(patch_path(name).read_bytes()).hexdigest() for name in server_inputs()},
            'identity': destination.name, 'node': node, 'validated': True,
        }, indent=2) + '\n')
        if destination.name != identity(version):
            raise RuntimeError('Build inputs changed during preparation; rerun sync')
        artifact.rename(destination)
        stamp(f't3-mcp: validated {destination}')
        if ENABLED != SERVER_PATCHES:
            # The web build starts from this tree (server patches applied,
            # dependencies installed) instead of fetching and installing again.
            (work / 'handoff.json').write_text(json.dumps({'source': sha, 'identity': destination.name}) + '\n')
            discard(handoff_path(version), delay=0)
            work.rename(handoff_path(version))
    finally:
        discard(work)


def handoff_path(version):
    return CACHE / f'.source-{version}'


def claim_source(version, work):
    """The server build's tree for `version`, moved into `work`, or None."""
    handoff = handoff_path(version)
    try:
        meta = json.loads((handoff / 'handoff.json').read_text())
        # Only a tree built from the current server patches and builder.
        if meta['identity'] != identity(version):
            return None
        handoff.rename(work / 'handoff')
    except (OSError, ValueError, KeyError):
        return None
    stamp(f't3-web: reusing the server build\'s source tree ({handoff})')
    return meta['source'], work / 'handoff/source'


LICENSES_IMPORT = 'import { thirdPartyLicensesPlugin } from "../../scripts/lib/third-party-licenses";'


def skip_licenses_plugin(source):
    """Stub out the client's third-party-licenses plugin. Its output is
    overwritten by the published client's copy below, and it took 147s of a
    512s build on 2026-10-15 under load."""
    config = source / 'apps/web/vite.config.ts'
    text = config.read_text()
    if LICENSES_IMPORT not in text:
        stamp('t3-web: licenses plugin import not found; building with it')
        return
    config.write_text(text.replace(LICENSES_IMPORT, 'const thirdPartyLicensesPlugin = '
                                   '(_options: unknown) => ({ name: "foxnet:skipped-third-party-licenses" });'))


def build_web(version, destination, published_client, kind='web'):
    """The `kind` patched client for `version`, finished with the release's published client files."""
    patches = client_patches(kind)
    extra = patches[len(server_inputs()):]
    require_darwin_arm64()
    WEB_CACHE.mkdir(parents=True, exist_ok=True)
    sweep_stale(WEB_CACHE)
    work = Path(tempfile.mkdtemp(prefix='.build-', dir=WEB_CACHE))
    try:
        stamp(f't3-web: building the {version} client; work/log context: {work}')
        claimed = claim_source(version, work)
        if claimed:
            sha, source = claimed
            apply_patches(source, extra)
        else:
            sha, source = fetch_source(version, work)
            apply_patches(source, patches)
        node, env = toolchain(source, version, ['--filter=@t3tools/web...', '--filter=@t3tools/scripts...'])
        focused_tests(source, env, 'web', extra)
        brand(node, env, kind, source, '--version', version)
        skip_licenses_plugin(source)
        # Release builds ship the client without sourcemaps.
        run([source / 'node_modules/.bin/vp', 'build'], cwd=source / 'apps/web',
            env=dict(env, T3CODE_WEB_SOURCEMAP='false', **link_hosts(), **beta_pass()))
        out = work / 'web'
        client = out / 'client'
        shutil.copytree(source / 'apps/web/dist', client, ignore=shutil.ignore_patterns('.vite'))
        check_brand(node, env, kind, client, source)
        # What only the release has, such as its licenses. Its icons and manifest are
        # T3 Code's, and index.html names its own hashed assets.
        for item in published_client.iterdir():
            if item.is_file() and not (client / item.name).exists():
                shutil.copy2(item, client / item.name)
        # Keep the published chunks too, so a tab loaded before the swap can
        # still lazy-load its routes. Hashed names; ours win a collision.
        for item in (published_client / 'assets').iterdir():
            if not (client / 'assets' / item.name).exists():
                shutil.copy2(item, client / 'assets' / item.name)
        index = client / 'index.html'
        html = index.read_text()
        for asset in re.findall(r'(?:src|href)="/(assets/[^"]+)"', html):
            if not (client / asset).is_file():
                raise RuntimeError(f'index.html references a missing asset: {asset}')
        (out / 'manifest.json').write_text(json.dumps({
            'version': version, 'source': sha,
            'patches': {name: hashlib.sha256(patch_path(name).read_bytes()).hexdigest() for name in patches},
            'kind': kind, 'identity': destination.name, 'validated': True,
        }, indent=2) + '\n')
        if destination.name != web_identity(version, kind):
            raise RuntimeError('Build inputs changed during preparation; rerun web sync')
        out.rename(destination)
        stamp(f't3-web: validated {destination}')
    finally:
        discard(work)


def locked(cache):
    cache.mkdir(parents=True, exist_ok=True)
    lock = (cache / '.build.lock').open('w')
    fcntl.flock(lock, fcntl.LOCK_EX)
    return lock


def prepare(version):
    destination = CACHE / identity(version)
    with locked(CACHE):
        if not ready(destination):
            if destination.exists():
                raise RuntimeError(f'Incomplete cached artifact: {destination}; inspect before removing')
            build(version, destination)
    return destination


def web_prepare(version, artifact):
    published_client = artifact / 'runtime/client-published'
    if not published_client.is_dir():
        raise RuntimeError(f'{artifact} predates the server/web split; run reup t3 servers first')
    return prepare_client(version, published_client)


def prepare_client(version, published_client, kind='web'):
    destination = WEB_CACHE / web_identity(version, kind)
    with locked(WEB_CACHE):
        if not web_ready(destination):
            if destination.exists():
                raise RuntimeError(f'Incomplete cached web build: {destination}; inspect before removing')
            build_web(version, destination, published_client, kind)
    return destination


def desktop_prepare(version):
    """The patched client for the desktop app of `version`. The desktop app
    bundles the same client the npm release publishes (checked file for file
    on .3118), so this is a web build with the desktop patch set; it needs a
    published client to finish the build with, from a server artifact for
    `version` if available, else from npm."""
    if not DESKTOP_PATCHES:
        raise RuntimeError('No desktop patches are enabled; the desktop app would be unchanged')
    destination = WEB_CACHE / web_identity(version, 'desktop')
    if web_ready(destination):
        return destination
    for artifact in sorted(CACHE.glob(f'{version}-*')):
        if (artifact / 'runtime/client-published').is_dir():
            return prepare_client(version, artifact / 'runtime/client-published', 'desktop')
    check_version(version)
    WEB_CACHE.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix='.published-', dir=WEB_CACHE))
    try:
        run(['npm', 'install', '--prefix', work, '--no-audit', '--no-fund', *NO_COOLDOWN, f't3@{version}'])
        for client in (work / 'node_modules/@t3code/t3-darwin-arm64/client', work / 'node_modules/t3/dist/client'):
            if client.is_dir():
                return prepare_client(version, client, 'desktop')
        return prepare_client(version, release_archive(version, work / 'release') / 'client', 'desktop')
    finally:
        discard(work)


# The shared, multi-person server runs on Linux, so this turns the validated
# server build into one for Linux. The bundle is plain JavaScript; its native
# modules and Node come from upstream's and Node's own Linux archives. Its web client
# is built from the patched source, because the published one lacks what the server
# patches add (joining, People).
LINUX_CACHE = Path(os.environ.get('T3_LINUX_CACHE', str(Path.home() / '.t3/foxnet-linux')))
LINUX_RECIPE = 1
LINUX_ELF_MACHINE = {'arm64': 0xB7, 'x64': 0x3E}
LAUNCHER = """#!/bin/sh
here=$(dirname "$(dirname "$(readlink -f "$0")")")
exec "$here/node/bin/node" "$here/runtime/bin.mjs" "$@"
"""


def linux_identity(version, arch='arm64'):
    inputs = f'recipe {LINUX_RECIPE}\n{identity(version)}\n{web_identity(version)}\n'
    return f'{version}-linux-{arch}-{hashlib.sha256(inputs.encode()).hexdigest()[:20]}'


def linux_ready(path):
    try:
        return (json.loads((path / 'manifest.json').read_text())['identity'] == path.name
                and (path / 'runtime/bin.mjs').is_file() and (path / 'runtime/client/index.html').is_file()
                and (path / 'node/bin/node').is_file())
    except (OSError, ValueError, KeyError):
        return False


def foreign_binaries(root, arch='arm64'):
    """Files under root with macOS code, or Linux code for another processor. Upstream's own
    Linux archive has a few Windows files in node-pty that nothing opens; those are let be."""
    macho = {bytes.fromhex(magic) for magic in ('cffaedfe', 'cefaedfe', 'feedfacf', 'feedface', 'cafebabe', 'cafebabf')}
    machine = LINUX_ELF_MACHINE[arch]
    found = []
    for path in sorted(root.rglob('*')):
        if path.is_symlink() or not path.is_file():
            continue
        with path.open('rb') as file:
            head = file.read(20)
        if head[:4] in macho or head[:4] == b'\x7fELF' and int.from_bytes(head[18:20], 'little') != machine:
            found.append(path)
    return found


def tree_digest(root):
    """One checksum over every file's path, mode and contents, to check a copy against."""
    digest = hashlib.sha256()
    for path in sorted(root.rglob('*')):
        name = path.relative_to(root).as_posix()
        if path.is_symlink():
            digest.update(f'{name} -> {os.readlink(path)}\n'.encode())
        elif path.is_file():
            executable = 'x' if path.stat().st_mode & 0o100 else '-'
            digest.update(f'{name} {executable} {hashlib.sha256(path.read_bytes()).hexdigest()}\n'.encode())
    return digest.hexdigest()


def linux_prepare(version, arch='arm64'):
    """A self-contained server directory for Linux: bin/t3, its Node, runtime/. The
    smoke test can't run here; run it on the Linux machine (docs/patches.md)."""
    server = prepare(version)
    client = web_prepare(version, server) / 'client'
    destination = LINUX_CACHE / linux_identity(version, arch)
    with locked(LINUX_CACHE):
        if linux_ready(destination):
            return destination
        if destination.exists():
            raise RuntimeError(f'Incomplete cached Linux build: {destination}; inspect before removing')
        built = json.loads((server / 'manifest.json').read_text())
        work = Path(tempfile.mkdtemp(prefix='.build-', dir=LINUX_CACHE))
        try:
            stamp(f't3-linux: assembling {version}; work: {work}')
            archives = {}
            release = work / 'release'
            name = f't3-{version}-linux-{arch}.tar.gz'
            archives[name] = verified_archive(f'{RELEASES}/v{version}', name, 'SHA256SUMS', release)
            artifact = work / 'artifact'
            artifact.mkdir()
            node_version = run([built['node'], '--version'], capture=True).strip()
            name = f'node-{node_version}-linux-{arch}.tar.gz'
            archives[name] = verified_archive(f'https://nodejs.org/dist/{node_version}', name, 'SHASUMS256.txt',
                                              artifact / 'node')
            shutil.rmtree(artifact / 'node/include')
            runtime = artifact / 'runtime'
            native = ('node_modules', 'resource-monitor')
            # client* are the published client and the symlink that selects a client.
            shutil.copytree(server / 'runtime', runtime,
                            ignore=lambda folder, names: [n for n in names if Path(folder) == server / 'runtime'
                                                          and n in (*native, 'client', 'client-published')])
            for part in native:
                shutil.copytree(release / part, runtime / part, symlinks=False)
            shutil.copytree(client, runtime / 'client')
            (artifact / 'bin').mkdir()
            (artifact / 'bin/t3').write_text(LAUNCHER)
            (artifact / 'bin/t3').chmod(0o755)
            foreign = foreign_binaries(artifact, arch)
            if foreign:
                raise RuntimeError(f'not {arch} Linux: ' + ', '.join(str(p.relative_to(artifact)) for p in foreign))
            checksum = tree_digest(artifact)
            (artifact / 'manifest.json').write_text(json.dumps({
                'version': version, 'source': built['source'], 'stack': PATCH_DIR.name, 'patches': built['patches'],
                'identity': destination.name, 'server': server.name, 'web': client.parent.name,
                'node': node_version, 'archives': archives, 'tree': checksum,
            }, indent=2) + '\n')
            if destination.name != linux_identity(version, arch):
                raise RuntimeError('Build inputs changed during preparation; rerun it')
            artifact.rename(destination)
            stamp(f't3-linux: assembled {destination}')
        finally:
            discard(work, delay=0)
    return destination


def latest_nightly():
    """The newest nightly that is both on npm (the servers) and released with
    a macOS arm64 DMG (the desktop app), so every "reup" targets one version.
    npm's `nightly` tag and the GitHub release can land minutes apart."""
    with urllib.request.urlopen('https://api.github.com/repos/pingdotgg/t3code/releases?per_page=20',
                                timeout=20) as response:
        releases = json.loads(response.read())
    for release in releases:
        tag = release['tag_name']
        if release['draft'] or 'nightly' not in tag or not tag.startswith('v'):
            continue
        version = tag[1:]
        if not any(asset['name'] == f'T3-Code-{version}-arm64.dmg' for asset in release['assets']):
            continue
        published = subprocess.run(['npm', 'view', f't3@{version}', 'version'], text=True,
                                   stdout=subprocess.PIPE, stderr=subprocess.DEVNULL).stdout.strip()
        if published == version:
            return version
    raise RuntimeError('No recent nightly is both on npm and released with a macOS DMG')


def served(artifact):
    """What artifact/runtime/client points at: 'published', a web build dir, or None (old layout)."""
    link = artifact / 'runtime/client'
    if not link.is_symlink():
        return None
    target = os.readlink(link)
    return 'published' if target == 'client-published' else target


def web_activate(artifact, client):
    """Point artifact/runtime/client at `client` (a web build's client dir, or 'published')."""
    link = artifact / 'runtime/client'
    if not link.is_symlink():
        raise RuntimeError(f'{artifact} predates the server/web split; run reup t3 servers first')
    target = 'client-published' if client == 'published' else str(client)
    if os.readlink(link) == target:
        return False
    temporary = link.with_name('.client.tmp')
    temporary.unlink(missing_ok=True)
    temporary.symlink_to(target)
    os.replace(temporary, link)
    return True


def web_status(artifact):
    version = json.loads((artifact / 'manifest.json').read_text())['version']
    current = served(artifact)
    if current is None:
        return 'combined build (predates the server/web split)'
    if not WEB_PATCHES:
        return 'published client (no web patches enabled)' + ('' if current == 'published' else '; stale overlay')
    if current == 'published':
        return 'published client; patched client not active'
    wanted = WEB_CACHE / web_identity(version) / 'client'
    return 'patched client (current)' if Path(current) == wanted else f'patched client (stale: {current})'


def live():
    """The artifact the live launchd server was started from, or None."""
    try:
        marker = json.loads(RUNNING.read_text())
        command = run(['ps', '-p', str(int(marker['pid'])), '-o', 'command='], capture=True).strip()
        artifact = Path(marker['artifact'])
        return artifact if str(artifact / 'runtime/bin.mjs') in command else None
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError):
        return None


def fetch(path):
    with urllib.request.urlopen(SERVER_URL + path, timeout=10) as response:
        return response.status, response.read()


def web_sync(published=False):
    # The server may move to another release while the client builds; follow it.
    for _ in range(3):
        artifact = live()
        if artifact is None:
            raise RuntimeError('This host is not running a foxnet-built T3 server; run reup t3 servers')
        version = json.loads((artifact / 'manifest.json').read_text())['version']
        if published or not WEB_PATCHES:
            changed = web_activate(artifact, 'published')
            print(f't3-web: serving the published {version} client' + ('' if changed else ' (already)'))
            return
        print(f't3-web: running t3@{version}; preparing the patched client ...')
        client = web_prepare(version, artifact) / 'client'
        if live() != artifact:
            print('t3-web: the server changed during the build; retrying for the new one')
            continue
        changed = web_activate(artifact, client)
        # The swap is live once the server serves our index.html and its entry chunk.
        expected = (client / 'index.html').read_bytes()
        status, body = fetch('/')
        entry = re.search(rb'<script type="module"[^>]*src="(/assets/[^"]+)"', body)
        if status != 200 or body != expected or not entry or fetch(entry[1].decode())[0] != 200:
            raise RuntimeError('The server did not serve the patched client after the swap; '
                               'run t3-web-update.sh --published to roll back')
        print(f't3-web: serving the patched {version} client' + (' (already)' if not changed else '')
              + '; browsers pick it up on reload')
        return
    raise RuntimeError('the server kept changing; rerun the web sync')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['prepare', 'path', 'stack', 'check', 'running', 'web-prepare', 'web-cached',
                                           'web-activate', 'web-status', 'web-sync', 'desktop-prepare',
                                           'latest-nightly', 'web-patches', 'desktop-cached', 'linux-prepare'])
    parser.add_argument('args', nargs='*')
    parser.add_argument('--published', action='store_true', help='web-sync: serve the published client')
    parser.add_argument('--linux-arch', choices=LINUX_ELF_MACHINE, default='arm64',
                        help='linux-prepare: target CPU (default: arm64)')
    args = parser.parse_args()
    if args.action == 'web-sync':
        web_sync(args.published)
        return
    if args.action == 'latest-nightly':
        print(latest_nightly())
        return
    if args.action == 'web-patches':
        sys.exit(0 if WEB_PATCHES else 1)
    if args.action == 'web-status':
        artifact = Path(args.args[0]) if args.args else live()
        print(web_status(artifact) if artifact else 'no foxnet-built server is running')
        return
    if args.action == 'web-activate':
        artifact, client = Path(args.args[0]), args.args[1]
        web_activate(artifact, client)
        return
    version = args.args[0]
    if args.action == 'stack':
        check_version(version)
        select_stack(version)
        print(f'{stack_ref(version)} {PATCH_DIR}')
        return
    if args.action == 'desktop-cached':
        destination = WEB_CACHE / web_identity(version, 'desktop')
        if not DESKTOP_PATCHES or not web_ready(destination):
            sys.exit(1)
        print(destination / 'client')
        return
    if args.action == 'web-cached':
        destination = WEB_CACHE / web_identity(version)
        if not WEB_PATCHES or not web_ready(destination):
            sys.exit(1)
        print(destination / 'client')
        return
    if args.action == 'web-prepare':
        print(web_prepare(version, Path(args.args[1])) / 'client')
        return
    if args.action == 'desktop-prepare':
        print(desktop_prepare(version) / 'client')
        return
    if args.action == 'linux-prepare':
        print(linux_prepare(version, args.linux_arch))
        return
    destination = CACHE / identity(version)
    if args.action == 'running':
        sys.exit(0 if live() == destination and ready(destination) else 1)
    if args.action == 'path':
        print(destination)
        return
    if args.action == 'check':
        print('ready' if ready(destination) else 'needs build')
        return
    print(prepare(version))


if __name__ == '__main__':
    try:
        main()
    except (RuntimeError, subprocess.CalledProcessError, OSError) as error:
        print(f't3-mcp: {error}', file=sys.stderr)
        sys.exit(1)
