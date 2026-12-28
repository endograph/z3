import { hasJoined, participantsOf } from "@t3tools/client-runtime/state/multiplayer";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";

import { useEnvironmentLabel } from "~/state/environments";
import { useMultiplayer } from "~/state/multiplayer";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { MemberAvatar } from "./MemberAvatar";
import { useParticipation } from "./useParticipation";

const SHOWN_PEOPLE = 4;

/** Who takes part in a shared conversation, with the way out of it or back to the others. */
export function ConversationControls({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const state = useMultiplayer(threadRef.environmentId);
  const { busy, leave } = useParticipation(threadRef);
  const environment = useEnvironmentLabel(threadRef.environmentId);
  if (state === null) return null;
  const people = participantsOf(state, threadRef.threadId);
  const joined = hasJoined(state, threadRef.threadId, state.people.me);
  return (
    <div className="flex shrink-0 items-center gap-1">
      {joined ? null : (
        <Button
          size="xs"
          variant="ghost-muted"
          render={
            <Link
              to="/environments/$environmentId"
              params={{ environmentId: threadRef.environmentId }}
            />
          }
          aria-label={gt`Back to all conversations`}
        >
          <ArrowLeftIcon aria-hidden />
          <span className="max-w-32 truncate max-md:sr-only">
            {environment ?? gt`All conversations`}
          </span>
        </Button>
      )}
      {people.length === 0 ? null : (
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="xs"
                variant="ghost-muted"
                aria-label={gt`People in this conversation: ${{
                  names: people.map((person) => person.name).join(", "),
                }}`}
              />
            }
          >
            <span className="flex -space-x-1.5">
              {people.slice(0, SHOWN_PEOPLE).map((person) => (
                <MemberAvatar key={person.id} member={person} />
              ))}
            </span>
            {people.length > SHOWN_PEOPLE ? <span>+{people.length - SHOWN_PEOPLE}</span> : null}
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuGroup>
              <MenuGroupLabel>
                <T>In this conversation</T>
              </MenuGroupLabel>
              {people.map((person) => (
                <div key={person.id} className="flex items-center gap-2 px-2 py-1 text-sm">
                  <MemberAvatar member={person} />
                  <span className="min-w-0 truncate">{person.name}</span>
                  {person.id === state.people.me ? (
                    <span className="text-xs text-muted-foreground">
                      {gt({ context: "marks yourself in a list of people" })`You`}
                    </span>
                  ) : person.removed ? (
                    <span className="text-xs text-muted-foreground">
                      <T>Removed</T>
                    </span>
                  ) : null}
                </div>
              ))}
            </MenuGroup>
            {joined ? (
              <>
                <MenuSeparator />
                <MenuItem disabled={busy} onClick={() => void leave()}>
                  <T>Leave conversation</T>
                </MenuItem>
              </>
            ) : null}
          </MenuPopup>
        </Menu>
      )}
    </div>
  );
}
