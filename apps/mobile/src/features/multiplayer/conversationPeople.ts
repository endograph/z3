import { hasJoined, participantsOf } from "@t3tools/client-runtime/state/multiplayer";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react-native";
import { useState } from "react";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { useMultiplayer, useMultiplayerAction } from "./useMultiplayer";

/** Who takes part in a thread, for its header's subtitle. Null in a personal environment. */
export function useConversationPeople(ref: ScopedThreadRef | null): string | null {
  const gt = useGT();
  const state = useMultiplayer(ref?.environmentId ?? null);
  if (state === null || ref === null) return null;
  const { me } = state.people;
  return (
    participantsOf(state, ref.threadId)
      .map((person) =>
        person.id === me ? gt({ context: "marks yourself in a list of people" })`You` : person.name,
      )
      .join(", ") || null
  );
}

/** The thread's people, with the way in and out of the conversation, for its title menu. */
export function useConversationMenu(ref: ScopedThreadRef): AppBarMenuItem | null {
  const gt = useGT();
  const state = useMultiplayer(ref.environmentId);
  const run = useMultiplayerAction(ref.environmentId);
  const [busy, setBusy] = useState(false);
  if (state === null || ref.threadId === "") return null;
  const { me, canManage } = state.people;
  const joined = hasJoined(state, ref.threadId, me);
  const people = participantsOf(state, ref.threadId);
  const setJoined = async () => {
    setBusy(true);
    await run({ type: "participation.set", threadId: ref.threadId, joined: !joined });
    setBusy(false);
  };
  const items: AppBarMenuItem[] = people.map((person) => ({
    id: `conversation-person:${person.id}`,
    title: person.name,
    icon: "person",
    subtitle:
      person.id === me
        ? gt({ context: "marks yourself in a list of people" })`You`
        : person.removed
          ? gt`Removed`
          : undefined,
    disabled: true,
    onPress: () => {},
  }));
  items.push({
    id: joined ? "conversation-leave" : "conversation-join",
    title: joined
      ? gt`Leave conversation`
      : gt({ context: "verb, take part in this conversation" })`Join`,
    icon: joined ? "rectangle.portrait.and.arrow.right" : "person.badge.plus",
    subtitle: canManage ? gt`Invite or remove people on web or desktop` : undefined,
    disabled: busy,
    onPress: () => void setJoined(),
  });
  return {
    id: "conversation-people",
    title: gt`People`,
    icon: "person.2",
    items,
  };
}
