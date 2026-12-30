import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import { launcherLinkBase } from "@t3tools/shared/destinationLinks";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import { parseUrl } from "@t3tools/shared/url";
import * as Atom from "effect/reactivity/Atom";
import * as Equal from "effect/Equal";

import type { EnvironmentPresentation } from "../connection/presentation.ts";
import { directAddressKind } from "../connection/routes.ts";
import { type linkableMachines, savedAddresses } from "../linkRequest.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import { reachableMachine } from "./memberLinks.ts";
import { inviteAddress } from "./threadSharing.ts";

/**
 * Where to send other people, most preferred first: the address this page came from, those the
 * client connects through, then what the machine reports. Tailnet addresses go last, because they
 * name the machine and open only for people in its tailnet.
 */
export function shareAddresses(input: {
  readonly environmentId: EnvironmentId;
  readonly presentation: EnvironmentPresentation | null;
  readonly connect: Parameters<typeof linkableMachines>[0]["connect"];
  /** Where this page came from, if the environment's own server serves it. */
  readonly served?: string | undefined;
}): ReadonlyArray<string> {
  const { presentation } = input;
  const reportedTailnet = new Set(
    (presentation?.serverConfig?.directEndpoints ?? []).flatMap((endpoint) =>
      endpoint.kind === "tailnet" ? (parseUrl(endpoint.httpBaseUrl)?.origin ?? []) : [],
    ),
  );
  const others: string[] = [];
  const tailnet: string[] = [];
  for (const address of new Set([
    ...(input.served === undefined ? [] : [input.served]),
    ...(presentation === null ? [] : savedAddresses(presentation.entry)),
    ...(reachableMachine(input.environmentId, presentation, input.connect)?.urls ?? []),
  ])) {
    const url = parseUrl(address);
    if (url === null) continue;
    const kind = directAddressKind(url.hostname, reportedTailnet.has(url.origin));
    if (kind !== "loopback") (kind === "tailnet" ? tailnet : others).push(address);
  }
  return [...others, ...tailnet];
}

/**
 * What a copied link starts with: a commons' own address, else the launcher on `linkHost`, else
 * null for `destinationLink` to fall back. Only a commons is for others to open, so a personal
 * machine's address never gets into a link.
 */
export function copyLinkBase(input: {
  readonly config: { readonly environment: Pick<ServerConfig["environment"], "commons"> } | null;
  /** From `shareAddresses`. */
  readonly urls: ReadonlyArray<string>;
  readonly linkHost: string | undefined;
}): string | null {
  if (input.config?.environment.commons === true) {
    const url = parseUrl(inviteAddress(input.urls, "").url);
    if (url?.protocol === "https:" && !isLocalLoopbackHost(url.hostname)) return url.origin;
  }
  return input.linkHost ? launcherLinkBase(input.linkHost) : null;
}

export function createCopyLinkAtoms(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly presentationAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentPresentation | null>;
  readonly relayDiscoveryAtom: Atom.Atom<{
    readonly environments: Parameters<typeof linkableMachines>[0]["connect"];
  }>;
  readonly linkHost: string | undefined;
  /** The environment whose server also serves this page, and where. */
  readonly servedAtom?: Atom.Atom<{
    readonly environmentId: EnvironmentId;
    readonly origin: string;
  } | null>;
}) {
  const servedOrigin = (get: Atom.AtomContext, environmentId: EnvironmentId) => {
    const served = input.servedAtom === undefined ? null : get(input.servedAtom);
    return served?.environmentId === environmentId ? served.origin : undefined;
  };
  const addressesAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      shareAddresses({
        environmentId,
        presentation: get(input.presentationAtom(environmentId)),
        connect: get(input.relayDiscoveryAtom).environments,
        served: servedOrigin(get, environmentId),
      }),
    ).pipe(Atom.withEquality(Equal.equals), Atom.withLabel(`share-addresses:${environmentId}`)),
  );
  return {
    /** See `shareAddresses`. */
    addressesAtom,
    /** The first part of links to an environment and its threads, for `destinationLink`. */
    baseAtom: Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get) =>
        copyLinkBase({
          config: get(input.presentationAtom(environmentId))?.serverConfig ?? null,
          urls: get(addressesAtom(environmentId)),
          linkHost: input.linkHost,
        }),
      ).pipe(Atom.withLabel(`copy-link-base:${environmentId}`)),
    ),
    /** Origins of the saved environments, whose own links open in this app. */
    originsAtom: Atom.make((get): ReadonlyArray<string> => [
      ...new Set(
        [...get(input.catalogValueAtom).entries.keys()].flatMap((environmentId) =>
          [servedOrigin(get, environmentId) ?? "", ...get(addressesAtom(environmentId))].flatMap(
            (url) => parseUrl(url)?.origin ?? [],
          ),
        ),
      ),
    ]).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("copy-link-origins")),
  };
}
