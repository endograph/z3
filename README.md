# z3

A customized build of [T3 Code](https://github.com/pingdotgg/t3code), kept as a
small stack of patches that is rebased onto upstream's nightlies.

- Source: the [`current`](../../tree/current) branch, one commit per patch.
- Tools: this branch. `scripts/port.sh` ports the stack to a new release,
  `scripts/t3-mcp-build.py` builds the server and desktop client (macOS arm64), and
  `scripts/z3-mobile-*.sh` build the iOS app.
- What the patches do: [`docs/patches.md`](docs/patches.md).

This is a personal build, not affiliated with T3 Tools. T3 Code is MIT licensed;
its `LICENSE` is on the source branches, and the tools here use the same terms.
