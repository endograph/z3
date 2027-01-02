import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2TurnItem,
  ThreadCaptain,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { CAPTAIN_ROLE_ITEM_PREFIX, sentMessageFromToolItem } from "./toolOutput.ts";

/*
 * What a captain's chat shows. The app hides the rest from its owner, who can look it up, and the
 * server never sends it to anyone let into the thread alone, so both ask here.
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

type Captain = Pick<ThreadCaptain, "promotedAt">;

/** Whether the thread was still an ordinary one, whose chat hides nothing. */
export const isBeforeCaptain = (
  { promotedAt }: Captain,
  at: DateTime.Utc | null | undefined,
): boolean => at != null && DateTime.toEpochMillis(at) < Date.parse(promotedAt);

/** Everything from before the promotion, then what people and outside apps wrote and what it sent. */
export function isShownByCaptain(item: OrchestrationV2TurnItem, captain: Captain): boolean {
  if (isBeforeCaptain(captain, item.startedAt ?? item.updatedAt)) return true;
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
  captain: Captain,
): boolean =>
  isBeforeCaptain(captain, message.createdAt) ||
  (message.role === "user"
    ? message.createdBy === "user"
    : message.id.startsWith(EXTERNAL_MESSAGE_ID_PREFIX));
