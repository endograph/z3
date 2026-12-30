import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  createMemberProfile,
  memberHandle,
  type MemberProfileRef,
  watchingLabel,
} from "@t3tools/client-runtime/state/thread-watches";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";

import { environmentSummaries } from "~/state/presentation";
import { environmentThreadShells, multiplayerEnvironment, threadFollows } from "~/state/threads";
import { threadWatches } from "~/state/threadWatches";
import { textDirection } from "~/textDirection";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";

const selectedMember = Atom.make<MemberProfileRef | null>(null);
const profileAtom = createMemberProfile({
  connectedEnvironmentIdsAtom: environmentSummaries.connectedEnvironmentIdsAtom,
  ...multiplayerEnvironment,
  graphAtom: threadFollows.graphAtom,
  shellAtom: environmentThreadShells.visibleThreadShellAtom,
  watches: threadWatches.rowsAtom,
});

export function MemberPill({
  member,
  name,
  unread,
}: {
  member: MemberProfileRef;
  name: string;
  unread: boolean;
}) {
  const select = useAtomSet(selectedMember);
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      className="inline-flex h-5 max-w-[45%] min-w-0 shrink items-center gap-1 rounded-full bg-primary/10 px-2 text-xs font-medium text-primary hover:bg-primary/20 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        select(member);
      }}
    >
      {unread ? <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" /> : null}
      <bdi className="truncate">{memberHandle(name)}</bdi>
    </button>
  );
}

export function MemberProfileDialog({ onOpen }: { onOpen: (ref: ScopedThreadRef) => void }) {
  const [member, select] = useAtom(selectedMember);
  if (!member) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) select(null);
      }}
    >
      <DialogPopup className="max-w-md">
        <Profile
          member={member}
          onOpen={(ref) => {
            select(null);
            onOpen(ref);
          }}
        />
      </DialogPopup>
    </Dialog>
  );
}

function Profile({
  member,
  onOpen,
}: {
  member: MemberProfileRef;
  onOpen: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const person = useAtomValue(profileAtom(member));
  const groups = person
    ? ([
        [m(watchingLabel), person.watching],
        [gt`Followed threads`, person.links],
        [gt`Shared threads`, person.shared],
      ] as const)
    : [];
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <bdi className="break-words">{person?.handle ?? gt`People`}</bdi>
        </DialogTitle>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-4">
          {groups.map(([title, items]) => (
            <section key={title}>
              <h3 className="px-2 py-1 text-xs font-medium text-muted-foreground">
                {title} · {items.length}
              </h3>
              {items.map((row) => (
                <button
                  key={row.key}
                  type="button"
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-accent"
                  onClick={() => onOpen(row.ref)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate" dir={textDirection(row.title)}>
                      {row.title || gt`Untitled thread`}
                    </span>
                    {"detail" in row ? (
                      <span
                        className="block truncate text-xs text-muted-foreground"
                        dir={textDirection(row.detail)}
                      >
                        ↳ {row.detail}
                      </span>
                    ) : null}
                  </span>
                  <ChevronRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
                </button>
              ))}
            </section>
          ))}
        </div>
      </DialogPanel>
    </>
  );
}
