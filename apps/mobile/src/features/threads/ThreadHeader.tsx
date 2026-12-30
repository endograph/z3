import { watchHint, watchLabel } from "@t3tools/client-runtime/state/thread-watches";
import { appAtomRegistry } from "../../state/atom-registry";
import { threadWatches } from "../../state/threadWatches";
import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { View } from "react-native";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  threadTitleSnoozes,
  threadTitleActions,
  threadTitleDeadline,
} from "@t3tools/client-runtime/state/thread-list";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
} from "../../state/session";
import { useNowAfter } from "../../lib/clock";
import { useThreadListActions } from "../home/useThreadListActions";
import { useViewEnvironment } from "../home/useViewEnvironment";
import { useNavigation } from "@react-navigation/native";
import { useCanFollow } from "../../state/threadFollows";
import { useIsInvited } from "../../state/invitations";
import { canShareThreadAtom } from "../../state/threadSharing";
import { useShareAction } from "../multiplayer/useShareAction";
import { useThreadPersonMenu } from "../multiplayer/useThreadPersonMenu";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import { useThreadListNow } from "./use-thread-list-now";
import { useAtomCommand } from "../../state/use-atom-command";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";
import { useThreadServersMenu } from "./useThreadServersMenu";

const MIN_WIDTH_FOR_SHARE_AND_FILES = 500;

export function ThreadHeader(props: {
  readonly thread?: EnvironmentThreadShell;
  readonly title: string;
  readonly subtitle: string;
  readonly subtitleAccent?: boolean;
  readonly gitControls: ThreadGitControlsProps;
  readonly activityMenu?: AppBarMenu | null;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly cwd: string | null;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const isInvited = useIsInvited(environmentId);
  const gitControlsMenu = useThreadGitMenuDefinition(props.gitControls);
  const gitMenu = isInvited ? null : gitControlsMenu;
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const denied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const thread = !denied && serverConfig ? props.thread : undefined;
  const triage = useThreadListActions();
  const [customFor, setCustomFor] = useState<string | null>(null);
  const listNow = useThreadListNow(thread ? [thread] : []);
  const gateNow = useNowAfter(threadTitleDeadline(thread ?? null));
  const now = new Date(Math.max(Date.parse(listNow), gateNow)).toISOString();
  const menu = thread && threadTitleActions(thread, now);
  const snoozeKey = thread && menu?.snooze ? `${environmentId}:${thread.id}` : null;
  if (customFor !== null && customFor !== snoozeKey) setCustomFor(null);
  const titleMenu: AppBarMenuItem[] = [];
  if (thread && menu && serverConfig) {
    const pin = menu.pin;
    titleMenu.push({
      id: pin,
      ...(pin === "pinThread"
        ? { title: gt({ context: "verb, thread action" })`Pin`, icon: "pin" }
        : { title: gt({ context: "verb, thread action" })`Unpin`, icon: "pin.slash" }),
      onPress: () => void triage[pin](thread),
    });
    if (snoozeKey) {
      const date = new Date(now);
      const choices = threadTitleSnoozes(
        date,
        {
          presets: serverConfig.settings.snoozePresets,
          random: serverConfig.settings.snoozeRandomOption,
        },
        m,
      );
      titleMenu.push({
        id: `${snoozeKey}:${date.toDateString()}`,
        title: gt`Snooze until`,
        icon: "clock",
        items: [
          ...choices.map(({ pick, ...item }) => ({
            ...item,
            onPress: () => {
              const until = pick();
              if (until) void triage.snoozeThread(thread, until);
              else
                Dialog.alert(
                  gt`Could not snooze thread`,
                  gt`That snooze time has passed. Choose another time.`,
                );
            },
          })),
          {
            id: "custom",
            title: gt({ context: "custom snooze time" })`Custom…`,
            onPress: () => setCustomFor(snoozeKey),
          },
        ],
      });
    }
    const id = menu.primary;
    const settle = { title: gt({ context: "verb, thread action" })`Settle`, icon: "checkmark" };
    const action =
      id === "unsnoozeThread"
        ? { title: gt`Wake thread`, icon: "clock" }
        : id === "unsettleThread"
          ? {
              title: gt({ context: "verb, thread action" })`Un-settle`,
              icon: "arrow.uturn.backward",
            }
          : settle;
    titleMenu.push({ id, ...action, onPress: () => void triage[id](thread) });
    if (menu.settleSnoozed) {
      titleMenu.push({
        id: "settleThread",
        ...settle,
        onPress: () => void triage.settleThread(thread),
      });
    }
  }
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const ref = { environmentId, threadId: ThreadId.make(String(props.gitControls.threadId)) };
  const serversMenu = useThreadServersMenu(ref, terminalMenu !== null && !isInvited);
  const threadRef = props.draft || !ref.threadId ? null : ref;
  const actions: AppBarAction[] = [];
  const shareAction = useShareAction(threadRef);
  if (shareAction) actions.push(shareAction);
  // On a phone, the number of people and the files button together leave no room for the title.
  const filesInMenu =
    shareAction !== null &&
    gitMenu !== null &&
    panes.contentPaneWidth < MIN_WIDTH_FOR_SHARE_AND_FILES;
  const files = props.hasThreadCwd
    ? {
        label: filesVisible ? gt`Close files` : gt`Open files`,
        icon: "folder" as const,
        disabled: !props.gitControls.canOpenFiles,
        onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
      }
    : null;
  if (files && !filesInMenu) {
    const { label, ...action } = files;
    actions.push({
      ...action,
      accessibilityLabel: label,
      selected: filesVisible,
      separateBackground: false,
    });
  }
  if (props.cwd && serverConfig?.availableEditors.includes("devin")) {
    actions.push({
      accessibilityLabel: gt`Open in ${{ editor: "Devin" }}`,
      icon: "desktopcomputer",
      subtitle: serverConfig.environment.label,
      overflowOnly: true,
      disabled: !canOperate,
      onPress: async () => {
        if (!props.cwd || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
          return;
        const result = await openInEditor({
          environmentId,
          input: { cwd: props.cwd, editor: "devin" },
        });
        if (AsyncResult.isFailure(result)) {
          Dialog.alert(gt`Open in ${{ editor: "Devin" }}`, atomCommandFailureMessage(result, m));
        }
      },
    });
  }
  const menuItems: AppBarMenuItem[] = [];
  if (files && filesInMenu) {
    const { label, ...item } = files;
    menuItems.push({ ...item, id: "thread-files", title: label });
  }
  if (props.activityMenu) menuItems.push(...props.activityMenu.items);
  const threadMenu =
    gitMenu && menuItems.length > 0
      ? { ...gitMenu, items: [...menuItems, ...gitMenu.items] }
      : (gitMenu ?? props.activityMenu);
  const watching = useAtomValue(threadWatches.watching(threadRef));
  if (watching !== null)
    titleMenu.push({
      id: "thread-watch",
      title: m(watchLabel(watching)),
      subtitle: watching ? undefined : m(watchHint),
      icon: watching ? "eye.slash" : "eye",
      onPress: () => appAtomRegistry.set(threadWatches.status(ref), watching ? "unwatch" : "watch"),
    });
  const navigation = useNavigation();
  const canFollow = useCanFollow(threadRef);
  if (canFollow)
    titleMenu.push({
      id: "thread-follows",
      title: gt`Followed threads`,
      icon: "link",
      onPress: () => navigation.navigate("ThreadFollows", ref),
    });
  const canShare = useAtomValue(canShareThreadAtom(threadRef?.environmentId ?? null));
  if (canShare)
    titleMenu.push({
      id: "thread-share",
      title: gt`Share…`,
      icon: "person.badge.plus",
      onPress: () => navigation.navigate("ShareThread", ref),
    });
  const viewEnvironment = useViewEnvironment();
  if (threadRef)
    titleMenu.push({
      id: "view-environment",
      title: gt`View environment`,
      icon: "server.rack",
      onPress: () => viewEnvironment(environmentId),
    });
  const personMenu = useThreadPersonMenu(ref);
  if (personMenu) titleMenu.push(personMenu);
  const menus = [
    threadMenu,
    terminalMenu && serversMenu
      ? { ...terminalMenu, items: [...terminalMenu.items, serversMenu] }
      : terminalMenu,
  ].filter((menu): menu is AppBarMenu => menu != null);

  const bar = (
    <AppBar
      title={props.title}
      titleMenu={{ items: titleMenu, paneWidth: panes.contentPaneWidth }}
      subtitle={props.subtitle}
      subtitleAccent={props.subtitleAccent}
      onBackToList={goBack}
      backInSplitView={
        props.onReturnToThread
          ? {
              accessibilityLabel: gt`Return to chat`,
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      actions={actions}
      menus={menus}
      hideBottomBorder
    />
  );
  if (!thread || !customFor || customFor !== snoozeKey) return bar;
  return (
    <>
      {bar}
      <View style={{ position: "absolute", top: 0, left: 0, right: 0, height: 1 }}>
        <CustomSnoozeSheet
          onClose={() => setCustomFor(null)}
          onSnooze={(until) => void triage.snoozeThread(thread, until)}
        />
      </View>
    </>
  );
}
