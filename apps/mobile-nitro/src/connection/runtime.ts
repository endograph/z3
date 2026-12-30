import * as ClientState from "@t3tools/client-runtime/state/client-state";
import { pauseUpdateGroups } from "@t3tools/client-runtime/state/grouped-updates";
import { Connection } from "@t3tools/client-runtime/connection";
import { layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";
import { PullRequestDiffLoader } from "@t3tools/client-runtime/state/pull-requests";
import { ShellSnapshotLoader } from "@t3tools/client-runtime/state/shell";
import {
  BoundedThreadSnapshotLoader,
  ThreadHistoryController,
} from "@t3tools/client-runtime/state/threads";
import * as Layer from "effect/Layer";
import * as Atom from "effect/reactivity/Atom";
import { Platform } from "nitro-ui-core";

import * as Crypto from "../platform/crypto.ts";
import { currentAppState, onAppStateChange } from "../platform/deviceSignals.ts";
import { markStartupPhase } from "../platform/startupTrace.ts";
import * as NitroWebSocket from "../platform/webSocket.ts";
import { betaPass } from "./betaPass.ts";
import * as BackgroundActivity from "./backgroundActivity.ts";
import * as ConnectionPlatform from "./platform.ts";
import * as Relay from "./relay.ts";
import * as ConnectionStorage from "./storage.ts";

const layerHost = Layer.mergeAll(
  NitroWebSocket.layer,
  layerRemoteHttpClient(betaPass.fetch),
  Crypto.layer,
  ConnectionStorage.layer,
  ConnectionPlatform.layer,
);

const layerHostWithRelay = Relay.layer.pipe(Layer.provideMerge(layerHost));

export const serverConfigOptions = {
  omitKeybindings: true,
  sparseSettings: true,
  usageLimitSources: true,
  hostPressure: true,
  usageLimitsCommand: true,
  providerCatalogsOnDemand: true,
  providerCatalogDigests: true,
  providerStatusDeltas: true,
  modelCapabilityProfiles: true,
} as const;

const layerClientState = ClientState.layer();

// Background-work leases ride on the environment connections, like apps/mobile's.
const layerConnection = layerClientState.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      BackgroundActivity.layerReporter,
      ShellSnapshotLoader.layer,
      BoundedThreadSnapshotLoader.layer,
      PullRequestDiffLoader.layer,
      ThreadHistoryController.layer,
    ),
  ),
  Layer.provideMerge(
    Connection.layerWithOptions({
      routeOrder: Platform.OS === "android" ? "saved" : "responsive",
      ...serverConfigOptions,
      // A socket opened with headers cannot answer a commons that asks for the beta pass.
      directWebSocketHeaders: betaPass.status() === "off",
      pingInterval: "10 seconds",
      // The default 15 s leaves a ping 5 s for its reply, too short on a weak mobile signal.
      pingTimeout: "20 seconds",
      onInitialConfig: () => markStartupPhase("Initial server config decoded"),
    }),
  ),
  Layer.provideMerge(Layer.mergeAll(layerHostWithRelay, BackgroundActivity.layerObserver)),
);

if (Platform.OS === "android") {
  // Android stops JS timers in the background, where a queued message still waits to be sent.
  pauseUpdateGroups(currentAppState() === "background");
  onAppStateChange((state) => pauseUpdateGroups(state === "background"));
}

export const connectionAtomRuntime = Atom.runtime(layerConnection);

/** The relay client alone, for account queries (T3 Connect's registered servers). */
export const relayAtomRuntime = Atom.runtime(layerHostWithRelay.pipe(Layer.orDie));
