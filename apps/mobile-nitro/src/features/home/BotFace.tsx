import {
  type BotStatusDot,
  resolveBotStatusDot,
} from "@t3tools/client-runtime/state/thread-activity";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { BOT_ROW_DOT } from "@t3tools/shared/statusSizing";
import { View } from "nitro-ui-renderer";

import { ThreadFace } from "../../ui/ThreadFace.tsx";
import { type Theme, useTheme } from "../../ui/theme.ts";

const DOT_COLOR: Record<BotStatusDot, (theme: Theme) => string> = {
  input: (theme) => theme.input,
  attention: (theme) => theme.warning,
  failed: (theme) => theme.danger,
  unread: (theme) => theme.online,
  working: (theme) => theme.working,
  waiting: (theme) => theme.muted,
};
const DOT_SIZE = BOT_ROW_DOT.size + BOT_ROW_DOT.ring * 2;

/** A bot's face with its status dot. `background` is what the dot's ring blends into. */
export function BotFace(props: {
  readonly thread: EnvironmentThreadShell;
  readonly project: EnvironmentProject | undefined;
  readonly size: number;
  readonly background: string;
}) {
  const theme = useTheme();
  const dot = resolveBotStatusDot(props.thread);
  return (
    <View layout={{ width: props.size, height: props.size }}>
      <ThreadFace thread={props.thread} project={props.project} size={props.size} />
      {dot === null ? null : (
        <View
          layout={{
            position: "absolute",
            right: -BOT_ROW_DOT.ring,
            bottom: -BOT_ROW_DOT.ring,
            width: DOT_SIZE,
            height: DOT_SIZE,
            borderWidth: BOT_ROW_DOT.ring,
          }}
          style={{
            background: DOT_COLOR[dot](theme),
            borderColor: props.background,
            cornerRadius: DOT_SIZE / 2,
          }}
        />
      )}
    </View>
  );
}
