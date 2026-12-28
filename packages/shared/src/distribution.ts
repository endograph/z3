/**
 * Set only in a public build of a fork. `z3/desktop/installer/build.mjs` rewrites this file in its own
 * clean clone, so every other build keeps `null` and behaves as T3 Code does.
 */
export interface Distribution {
  readonly name: string;
  /** The version people see and updates compare. */
  readonly version: string;
  /** The T3 Code release this build is based on. Servers and clients compare this one. */
  readonly upstreamVersion: string;
  /** `owner/repo` that publishes the releases. */
  readonly repository: string;
  readonly appId: string;
  readonly linkScheme: string;
  /** Folder inside `~/.t3` that holds the data of this app's own server. */
  readonly homeFolder: string;
  /** Folder of the Electron profile, and prefix of the update cache. */
  readonly profileFolder: string;
  readonly notice: string;
}

export const distribution: Distribution | null = null as Distribution | null;

export const distributionReleasesUrl =
  distribution && `https://github.com/${distribution.repository}/releases`;
