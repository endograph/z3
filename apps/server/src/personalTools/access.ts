// Which of a member's own servers a thread in a commons may use. Whoever owns the thread decides,
// whatever started its turn. The session manager asks when it hands servers out, and the endpoint
// asks for every request and before every result.
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type { ServerSettings as ServerSettingsValue } from "@t3tools/contracts/settings";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";

import * as McpGateway from "../mcp/McpGateway.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import { BetaGate } from "../multiplayer/BetaGate.ts";
import * as MultiplayerStore from "../multiplayer/MultiplayerStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PersonalToolsRelay from "./PersonalToolsRelay.ts";

export const NO_PERSONAL_SERVERS: ReadonlyMap<string, string> = new Map();

/** The owner's servers a thread can use, by name, with the link session each comes from. */
export const personalServersOf = Effect.fn("PersonalTools.personalServersOf")(function* (
  store: MultiplayerStore.MultiplayerStore["Service"],
  relay: PersonalToolsRelay.PersonalToolsRelay["Service"],
  gate: BetaGate["Service"],
  settings: ServerSettingsValue,
  thread: Pick<OrchestrationV2AppThread, "id" | "projectId" | "toolOverrides">,
) {
  if (!store.isShared() || thread.projectId === null) return NO_PERSONAL_SERVERS;
  const offers = relay.offered(thread.projectId);
  if (offers.length === 0) return NO_PERSONAL_SERVERS;
  const { memberId } = yield* store.memberThread(thread.id);
  if (!(yield* gate.admits(MultiplayerStore.memberSubject(memberId)))) return NO_PERSONAL_SERVERS;
  // One the commons has by that name keeps it, switched off or not.
  const configured = resolveProjectSettings(settings, thread.projectId).settings.mcpServers;
  const servers = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const { sessionId, names } of offers) {
    const link = store.linkSession(sessionId);
    if (link?.memberId !== memberId || !(yield* store.isLinkActive(link))) continue;
    for (const name of names) {
      if (Object.hasOwn(configured, name) || thread.toolOverrides?.mcpServers?.[name] === false) {
        continue;
      }
      // Two of their computers have one by that name, and nothing says which account they mean.
      if (servers.has(name)) ambiguous.add(name);
      servers.set(name, sessionId);
    }
  }
  for (const name of ambiguous) servers.delete(name);
  return servers;
});

/** What a session credential may use under this name now; "unknown" when no session holds it. */
export const personalAccess = Effect.fn("PersonalTools.access")(function* (
  bearer: string,
  server: string,
) {
  const scope = yield* (yield* McpSessionRegistry.McpSessionRegistry).resolve(bearer);
  if (scope === undefined) return "unknown" as const;
  const given = yield* (yield* McpGateway.McpGateway).personal(scope, server);
  if (given === undefined) return undefined;
  const thread = yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadShell(
    scope.thread.threadId,
  );
  if (thread === null || thread.projectId === null || thread.deletedAt !== null) return undefined;
  const servers = yield* personalServersOf(
    yield* MultiplayerStore.MultiplayerStore,
    yield* PersonalToolsRelay.PersonalToolsRelay,
    yield* BetaGate,
    yield* (yield* ServerSettings.ServerSettingsService).getSettings,
    thread,
  );
  return servers.get(server) === given
    ? { linkSessionId: given, projectId: thread.projectId, threadId: thread.id }
    : undefined;
});
