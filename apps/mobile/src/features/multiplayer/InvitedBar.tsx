import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { watchLabel } from "@t3tools/client-runtime/state/thread-watches";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { IconButton } from "../../components/ui/IconButton";
import { appAtomRegistry } from "../../state/atom-registry";
import { useLinkAsMember, useOwnLinkSource } from "../../state/memberLinks";
import { followReach } from "../../state/threadFollows";
import { threadWatches } from "../../state/threadWatches";
import { ReadOnlyComposerBar } from "../threads/ReadOnlyComposerBar";

/** Stands where the composer would in a thread this person was invited to. */
export function InvitedBar({
  threadRef,
  connected,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly connected: boolean;
}) {
  const m = useMessages();
  const watching = useAtomValue(threadWatches.status(threadRef));
  return (
    <ReadOnlyComposerBar>
      <View accessible className="min-w-0 flex-1 gap-0.5 py-1">
        <Text className="font-t3-bold text-sm text-foreground">
          <T>Shared with you</T>
        </Text>
        <Text className="font-sans text-xs text-foreground-secondary">
          <T>You can read this thread, not write in it.</T>
        </Text>
      </View>
      {watching === null ? null : (
        <IconButton
          icon={watching ? "eye.slash" : "eye"}
          accessibilityLabel={m(watchLabel(watching))}
          onPress={() =>
            appAtomRegistry.set(threadWatches.status(threadRef), watching ? "unwatch" : "watch")
          }
        />
      )}
      {connected ? <FollowFromOwnButton threadRef={threadRef} /> : null}
    </ReadOnlyComposerBar>
  );
}

/** Links this person's own environment first, where nothing links it to this one yet. */
function FollowFromOwnButton({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const navigation = useNavigation();
  const source = useOwnLinkSource();
  const linkAsMember = useLinkAsMember();
  const isLinked = useAtomValue(followReach.environmentsAtom(threadRef, "followed")).length > 0;
  const [busy, setBusy] = useState(false);
  if (!isLinked && source === null) return null;
  const follow = async () => {
    if (!isLinked && source !== null) {
      setBusy(true);
      const outcome = await linkAsMember(
        { source, access: "read-only", replaces: false },
        threadRef.environmentId,
      );
      setBusy(false);
      if (outcome.kind === "failed") {
        Dialog.alert(gt`Could not link ${{ environment: source.label }}`, outcome.reason);
        return;
      }
      if (!navigation.isFocused()) return;
    }
    navigation.navigate("ThreadFollows", threadRef);
  };
  return (
    <Button
      size="compact"
      label={gt({ context: "verb, short label of a button" })`Follow…`}
      accessibilityLabel={gt`Follow with one of my threads…`}
      loading={busy}
      onPress={() => void follow()}
    />
  );
}
