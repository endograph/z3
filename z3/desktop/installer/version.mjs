import * as NodeChildProcess from "node:child_process";

import { releaseVersionPattern } from "../../../packages/shared/src/serverRelease.ts";

const core = (version) => version.split("-")[0];

/** The T3 Code release `commit` is based on. Z3's own releases have v0.… tags too. */
export function upstreamVersionOf(repo, commit) {
  const releases = ["--match=v0.*", "--match=v[0-9]*-nightly.*", "--exclude=*-z3.*"];
  const args = ["describe", "--tags", "--abbrev=0", ...releases, commit];
  return NodeChildProcess.execFileSync("git", args, { cwd: repo, encoding: "utf8" })
    .trim()
    .slice(1);
}

/**
 * T3 Code's version, then the date and time of the build in UTC: 0.1.19-z3.20261231.1405. A later
 * build is always higher, tagged or not. Updates compare it as semver, so no part starts with 0.
 */
export function newVersion(upstreamVersion, now = new Date()) {
  const digits = now.toISOString().replaceAll(/\D/gu, "");
  return `${core(upstreamVersion)}-z3.${digits.slice(0, 8)}.${Number(digits.slice(8, 12))}`;
}

export function checkVersion(version, upstreamVersion) {
  if (!releaseVersionPattern.test(version) || core(version) !== core(upstreamVersion))
    throw new Error(`${version} is not a version like ${newVersion(upstreamVersion)}`);
}
