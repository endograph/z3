import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { t3AcpPromptWithInstructions } from "@t3tools/provider-core/server/orchestrationInstructions";
import {
  FOLLOW_TURN_TEXT,
  formatFollowedUpdates,
} from "../../apps/server/src/orchestration-v2/followedUpdates.ts";

/** What followed threads said since the turn before, oldest first. T3's own formatter quotes it. */
export const Followed = Schema.Array(
  Schema.Struct({
    title: Schema.String,
    /** Defaults to one id for every update. */
    threadId: Schema.optional(ThreadId),
    environment: Schema.optional(Schema.Struct({ id: EnvironmentId, label: Schema.String })),
    role: Schema.Literals(["user", "assistant"]),
    person: Schema.optional(Schema.String),
    text: Schema.String,
  }),
);

const FOLLOWED_THREAD_ID = ThreadId.make("6d1f0c3a-52b7-4e8e-9a41-c7b2e05d9f16");
export const withFollowed = (
  followed: typeof Followed.Type | undefined,
  turn: number,
  userText: string,
) => {
  if (followed === undefined) return userText;
  const day = String(turn + 1).padStart(2, "0");
  const news = formatFollowedUpdates(
    followed.map(({ threadId = FOLLOWED_THREAD_ID, person = null, ...update }, at) => ({
      ...update,
      id: `followed-${turn}-${at}`,
      threadId,
      person,
      createdAt: `2026-12-${day}T09:${String(at).padStart(2, "0")}:00.000Z`,
    })),
    `7c9e2b40-3f5d-4a18-8e6b-${String(turn).padStart(12, "0")}`,
  );
  return `${news}\n\n${userText || FOLLOW_TURN_TEXT}`;
};

export const withAcpPrompt = (plainText: string) =>
  t3AcpPromptWithInstructions({
    prompt: plainText,
    state: {
      interactionMode: "default",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
    },
  });
