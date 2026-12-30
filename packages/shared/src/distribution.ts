/** What a build of a fork may keep of T3 Code: its services, and what belongs to its team. */
export type DistributionFeature =
  | "feedback"
  | "serverUpdates"
  | "starPrompt"
  | "telemetry"
  | "triage"
  | "wrapped";

/**
 * Set only in a build of a fork. `z3/brand/brand.mjs` rewrites this file in the build's own copy of
 * the source, so a checkout keeps `null` and behaves as T3 Code does.
 */
export interface Distribution {
  readonly name: string;
  /** The version people see and updates compare. */
  readonly version: string;
  /** The T3 Code release this build is based on. Servers and clients compare this one. */
  readonly upstreamVersion: string;
  /** `owner/repo` that publishes the releases. */
  readonly repository: string;
  readonly serverPublicKey?: string;
  readonly serverInstaller?: string;
  readonly appId: string;
  readonly linkScheme: string;
  /** Folder inside `~/.t3` that holds the data of this app's own server. */
  readonly homeFolder: string;
  /** Folder of the Electron profile, and prefix of the update cache. */
  readonly profileFolder: string;
  readonly notice: string;
  /** Its own store listings, or null where it has none. */
  readonly stores: { readonly ios: string | null; readonly android: string | null };
  readonly features: ReadonlyArray<DistributionFeature>;
}

export const distribution: Distribution | null = null as Distribution | null;

export const distributionReleasesUrl =
  distribution && `https://github.com/${distribution.repository}/releases`;

export const hasFeature = (feature: DistributionFeature): boolean =>
  distribution === null || distribution.features.includes(feature);

export const SERVER_UPDATE_DISABLED_REASON =
  "Z3 can’t update or install its background server yet, so the installed server is unchanged.";

export const hasStoreListing = (platform: "ios" | "android"): boolean =>
  distribution === null || distribution.stores[platform] !== null;
