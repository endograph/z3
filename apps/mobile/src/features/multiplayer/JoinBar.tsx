import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ReadOnlyComposerBar } from "../threads/ReadOnlyComposerBar";
import { useOpenJoinedThread } from "./useOpenJoinedThread";

export function JoinBar({
  threadRef,
  name,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly name: string;
}) {
  const { label, busy, onPress } = useOpenJoinedThread(threadRef);
  return (
    <ReadOnlyComposerBar>
      <View accessible className="min-w-0 flex-1 gap-0.5 py-1">
        <Text numberOfLines={1} className="font-t3-bold text-sm text-foreground">
          {name}
        </Text>
        <Text className="font-sans text-xs text-foreground-secondary">
          <T>Read-only</T>
        </Text>
      </View>
      <Button tone="primary" size="compact" label={label} loading={busy} onPress={onPress} />
    </ReadOnlyComposerBar>
  );
}
