import { watchLabel } from "@t3tools/client-runtime/state/thread-watches";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { msg } from "gt-react";
import type { MessageResolver } from "../i18n/messages";
import type {
  SidebarThreadMenuState,
  ThreadActionMenuId,
  ThreadActionMenuState,
} from "./threadActionMenu.logic";

type Items = ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>;

export function avatarAction(hasAvatar: boolean | undefined, resolve: MessageResolver): Items {
  return hasAvatar === undefined
    ? []
    : [
        {
          id: "avatar:set",
          label: hasAvatar ? resolve(msg("Change avatar…")) : resolve(msg("Set avatar…")),
        },
      ];
}

export function botActions(
  isBot: boolean | undefined,
  resolve: MessageResolver,
  place?: SidebarThreadMenuState["botPlace"],
): Items {
  return [
    ...(isBot === undefined
      ? []
      : [
          {
            id: "bot:toggle" as const,
            label: isBot ? resolve(msg("Unmark as bot")) : resolve(msg("Mark as bot")),
          },
        ]),
    ...(place && !(place.first && place.last)
      ? [
          {
            id: "bot:up" as const,
            label: resolve(msg("Move up")),
            disabled: place.first,
          },
          {
            id: "bot:down" as const,
            label: resolve(msg("Move down")),
            disabled: place.last,
          },
        ]
      : []),
  ];
}

function watchAction(
  watching: boolean | null | undefined,
  resolve: MessageResolver,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  return watching == null
    ? []
    : [{ id: watching ? "unwatch" : "watch", label: resolve(watchLabel(watching)) }];
}

const INVITED_ACTIONS: ReadonlySet<ThreadActionMenuId> = new Set([
  "find",
  "popout",
  "watch",
  "unwatch",
  "view-environment",
  "copy-thread",
]);

const READER_ACTIONS: ReadonlySet<ThreadActionMenuId> = new Set([
  "find",
  "popout",
  "new-thread-on-branch",
  "watch",
  "unwatch",
  "follow",
  "view-environment",
  "copy-thread",
  "copy",
  "project-settings",
]);

export function readerActions(menuItems: Items, state: ThreadActionMenuState) {
  const offered = state.isInvited ? INVITED_ACTIONS : state.isSomeoneElses ? READER_ACTIONS : null;

  return offered === null ? menuItems : menuItems.filter(({ id }) => offered.has(id));
}

export function sidebarSharingActions(
  state: SidebarThreadMenuState,
  resolve: MessageResolver,
): Items {
  return [
    ...(state.canShare ? [{ id: "share" as const, label: resolve(msg("Share…")) }] : []),
    ...(state.canContinueElsewhere
      ? [
          {
            id: "continue-elsewhere" as const,
            label: resolve(msg("Continue on another machine…")),
            // A move waits for nothing: the server refuses one while a turn runs.
            disabled: state.isRunning,
          },
        ]
      : []),
    ...watchAction(state.watching, resolve),
    ...(state.canFollow
      ? [{ id: "follow" as const, label: resolve(msg("Follow a thread…")) }]
      : []),
    { id: "view-environment", label: resolve(msg("View environment")) },
  ];
}

export function sharingActions(state: ThreadActionMenuState, resolve: MessageResolver): Items {
  return [
    ...watchAction(state.watching, resolve),
    ...(state.canFollow
      ? [{ id: "follow" as const, label: resolve(msg("Follow a thread…")), icon: "link" }]
      : []),
    ...(state.canShare
      ? [{ id: "share" as const, label: resolve(msg("Share…")), icon: "user-plus" }]
      : []),
  ];
}
