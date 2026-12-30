import { hasFeature } from "@t3tools/shared/distribution";
import { msg } from "gt-i18n";
import { translatableDetail } from "../errors/translatable.ts";
import {
  CLIENT_CAPABILITIES_QUERY_PARAM,
  HTTP_USAGE_LIMIT_SOURCES_CAPABILITY,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
  type ExecutionEnvironmentDescriptor,
} from "@t3tools/contracts/environment";
import { withSearchParams } from "@t3tools/shared/url";

import { ConnectionBlockedError } from "./model.ts";

export function orchestrationProtocolCompatibilityError(
  descriptor: ExecutionEnvironmentDescriptor,
): ConnectionBlockedError | null {
  // Servers shipped before negotiation use the original wire protocol.
  const serverProtocolVersion = descriptor.orchestrationProtocolVersion ?? 1;
  if (serverProtocolVersion === ORCHESTRATION_PROTOCOL_VERSION) {
    return null;
  }
  return serverProtocolVersion > ORCHESTRATION_PROTOCOL_VERSION
    ? new ConnectionBlockedError({
        reason: "unsupported",
        ...translatableDetail(
          msg`This client is not supported by this server. Update your app or use a compatible release to connect to ${{ host: descriptor.label }}.`,
        ),
      })
    : new ConnectionBlockedError({
        reason: "unsupported",
        ...translatableDetail(
          msg`This client requires a newer server. Update T3 Code on ${{ host: descriptor.label }} to connect.`,
        ),
        ...(canSelfUpdate(descriptor.capabilities) ? { serverUpdateRequired: true } : {}),
      });
}

// Stock servers advertise triage. Z3 predates the update guard, but advertises multiplayer
// even on personal servers. A branded client needs positive evidence before replacing a host.
export function allowsServerUpdate(
  capabilities: ExecutionEnvironmentDescriptor["capabilities"] | undefined,
): boolean {
  return hasFeature("serverUpdates") || (capabilities !== undefined && canSelfUpdate(capabilities));
}

export function canSelfUpdate({
  serverSelfUpdate,
  desktopAppUpdate,
  z3Version,
  triage,
  multiplayer,
}: ExecutionEnvironmentDescriptor["capabilities"]): boolean {
  return (
    (hasFeature("serverUpdates") ||
      z3Version !== undefined ||
      (triage === true && multiplayer !== true)) &&
    serverSelfUpdate !== undefined &&
    (serverSelfUpdate !== "desktop-managed" || desktopAppUpdate === true)
  );
}

export function appendOrchestrationProtocol(socketUrl: string): string {
  return withSearchParams(socketUrl, {
    [ORCHESTRATION_PROTOCOL_QUERY_PARAM]: String(ORCHESTRATION_PROTOCOL_VERSION),
    [CLIENT_CAPABILITIES_QUERY_PARAM]: [
      SETTINGS_SECRET_REFERENCES_CAPABILITY,
      HTTP_USAGE_LIMIT_SOURCES_CAPABILITY,
    ].join(","),
  });
}
