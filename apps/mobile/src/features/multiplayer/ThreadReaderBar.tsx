import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { View } from "react-native";
import { JoinBar } from "./JoinBar";
import { InvitedBar } from "./InvitedBar";
import { useIsInvited } from "../../state/invitations";
import { useOtherPersonsThread } from "./useMultiplayer";

export function useThreadReader(
  environmentId: ScopedThreadRef["environmentId"],
  threadRef: ScopedThreadRef | null,
) {
  const otherPerson = useOtherPersonsThread(threadRef);
  const isInvited = useIsInvited(environmentId);
  // Other threads and the queue are outside a single-thread invitation.
  return {
    otherPerson,
    isInvited,
    readOnly: isInvited || otherPerson !== null,
    agentThreadRef: isInvited ? null : threadRef,
  };
}
export function ThreadReaderBar({
  reader,
  threadRef,
  contentMaxWidth,
  composerBottomInset,
  connected,
}: {
  readonly reader: ReturnType<typeof useThreadReader>;
  readonly threadRef: ScopedThreadRef;
  readonly contentMaxWidth: number | undefined;
  readonly composerBottomInset: number;
  readonly connected: boolean;
}) {
  const { otherPerson, isInvited } = reader;
  return (
    <View
      className="self-center px-3 pt-1.5"
      style={{
        width: "100%",
        maxWidth: contentMaxWidth,
        paddingBottom: composerBottomInset + 6,
      }}
    >
      {otherPerson !== null && !isInvited ? (
        <JoinBar name={otherPerson.name} threadRef={threadRef} />
      ) : (
        <InvitedBar threadRef={threadRef} connected={connected} />
      )}
    </View>
  );
}
