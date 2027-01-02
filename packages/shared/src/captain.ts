import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2TurnItem,
  ThreadCaptain,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { CAPTAIN_ROLE_ITEM_PREFIX, sentMessageFromToolItem } from "./toolOutput.ts";

/*
 * What a captain's chat shows. The app hides the rest from its owner while the thread is a captain,
 * and the owner can look it up. The server never sends it to anyone let into the thread alone, also
 * after the thread stopped being a captain. Both ask here, each with the terms that count for them.
 */

/** Starts the id of a message an outside agent posted into a thread, which its own agent never does. */
export const EXTERNAL_MESSAGE_ID_PREFIX = "message:external-delivery:";

/** Cards only the user can answer, failures, and the user's own Stop: T3 shows these, not the captain. */
const SHOWN_TYPES: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "error",
  "feedback_request",
  "handoff_request",
  "link_request",
  "run_interrupt_request",
  "secret_request",
]);

/** A time in which a thread was a captain. `until` is null while it still is one. */
export interface CaptainTerm {
  readonly from: string;
  readonly until: string | null;
}
type Terms = ReadonlyArray<CaptainTerm>;

/** The term a thread is in now, which is all that counts for its owner. */
export const currentCaptainTerm = (
  captain: Pick<ThreadCaptain, "promotedAt"> | null | undefined,
): Terms => (captain == null ? [] : [{ from: captain.promotedAt, until: null }]);

/** Whether something was written while the thread was a captain. Without a time, it may have been. */
export const isDuringCaptain = (terms: Terms, at: DateTime.Utc | null | undefined): boolean => {
  if (at == null) return terms.length > 0;
  const time = DateTime.toEpochMillis(at);
  return terms.some(
    ({ from, until }) => time >= Date.parse(from) && (until === null || time <= Date.parse(until)),
  );
};

/** The same for an item. One that never started was written at some time before its last change. */
export const isItemDuringCaptain = (
  terms: Terms,
  { startedAt, updatedAt }: Pick<OrchestrationV2TurnItem, "startedAt" | "updatedAt">,
): boolean =>
  startedAt === null
    ? terms.some(({ from }) => DateTime.toEpochMillis(updatedAt) >= Date.parse(from))
    : isDuringCaptain(terms, startedAt);

/** All of an ordinary thread. Of a captain, what people and outside apps wrote and what it sent. */
export function isShownByCaptain(item: OrchestrationV2TurnItem, terms: Terms): boolean {
  if (!isItemDuringCaptain(terms, item)) return true;
  switch (item.type) {
    case "user_message":
      return item.createdBy === "user";
    case "assistant_message":
      return item.messageId.startsWith(EXTERNAL_MESSAGE_ID_PREFIX);
    case "notification":
      return item.source.kind === "comment";
    case "dynamic_tool":
      return item.status === "completed" && sentMessageFromToolItem(item) !== undefined;
    case "system_notice":
      // A move that was undone before the captain heard of it leaves a cancelled marker.
      return item.id.startsWith(CAPTAIN_ROLE_ITEM_PREFIX) && item.status !== "cancelled";
    // A lost session is handed to the same model again, which changes nothing for the user.
    case "handoff":
      return (
        item.fromProviderInstanceIds.some((id) => id !== item.toProviderInstanceId) ||
        item.fromModelSelections?.some(({ model }) => model !== item.toModel) === true
      );
    default:
      return SHOWN_TYPES.has(item.type);
  }
}

/** The same for a message's own record. */
export const isMessageShownByCaptain = (
  message: OrchestrationV2ConversationMessage,
  terms: Terms,
): boolean =>
  !isDuringCaptain(terms, message.createdAt) ||
  (message.role === "user"
    ? message.createdBy === "user"
    : message.id.startsWith(EXTERNAL_MESSAGE_ID_PREFIX));
