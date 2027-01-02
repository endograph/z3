import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  resolveThreadListRowStatus,
  threadHasUnseenCompletion,
} from "@t3tools/client-runtime/state/thread-list";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { resolveThreadProviderInstance } from "../threads/thread-provider-instance";
import { threadRowStatusLabel } from "../threads/thread-list-items";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { ProviderInstanceIcon } from "../../components/ProviderIcon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useAtomValue } from "@effect/atom-react";
import { followReach } from "../../state/threadFollows";
import {
  connectionLayout,
  type ConnectionKind,
  type FollowRow,
  type groupConnections,
} from "@t3tools/client-runtime/state/follows";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";
import Svg, { Path, G } from "react-native-svg";
import { AppText } from "../../components/ui/AppText";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { useQuietThreadShell, useProject } from "../../state/entities";
import { useReturnToThread } from "../threads/thread-inspector-navigation";

function ThreadContext({ thread }: { thread: EnvironmentThreadShell }) {
  const m = useMessages();
  const { environmentId, projectId } = thread;
  const project = useProject({ environmentId, projectId });
  const { machineByEnvironmentId, providersByEnvironmentId } = useAtomValue(
    threadListEnvironmentsAtom,
  );
  const providers = providersByEnvironmentId.get(environmentId);
  const provider = resolveThreadProviderInstance(providers, thread);
  const iconUrl = providers?.find(
    (p) =>
      p.instanceId === (thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId),
  )?.iconUrl;
  const status = resolveThreadListRowStatus(thread);
  const label = threadRowStatusLabel(status, {
    goalActive: thread.goal?.status === "active",
    unread: status === "ready" && threadHasUnseenCompletion(thread),
  });
  return (
    <View className="h-4 flex-row items-center gap-1">
      {project ? (
        <ProjectFavicon
          environmentId={environmentId}
          projectTitle={project.title}
          workspaceRoot={project.workspaceRoot}
          projectIcon={project.projectIcon}
          faviconPath={project.faviconPath}
          size={14}
        />
      ) : null}
      {provider ? (
        <ProviderInstanceIcon
          provider={provider.driverKind}
          displayName={provider.displayName}
          accentColor={provider.accentColor}
          showBadge={provider.showBadge}
          iconUrl={iconUrl}
          size={12}
        />
      ) : null}
      <EnvironmentMachineSymbol
        kind={machineByEnvironmentId.get(environmentId) ?? "server"}
        size={13}
        tintColorClassName="accent-icon-muted"
      />
      {label ? (
        <View className="ml-auto shrink flex-row items-center gap-0.5">
          <SymbolView
            name={label.icon}
            size={12}
            tintColorClassName={label.iconTintClassName}
            type="monochrome"
          />
          {label.label ? (
            <AppText
              numberOfLines={1}
              className={`shrink text-[11px] font-t3-medium ${label.className}`}
            >
              {m(label.label)}
            </AppText>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function Neighbor({ row, kind }: { row: FollowRow; kind: ConnectionKind }) {
  const gt = useGT();
  const shell = useQuietThreadShell(row.other);
  const openThread = useReturnToThread();
  const label =
    kind === "joined"
      ? gt`Joined`
      : kind === "follows"
        ? gt({ context: "heading above the threads this thread follows" })`Follows`
        : gt({ context: "heading above the threads that follow this one" })`Followed by`;
  return (
    <Pressable
      accessibilityLabel={label + ", " + (shell?.title || row.title || gt`Untitled thread`)}
      accessibilityRole="link"
      disabled={!shell}
      onPress={() => openThread(row.other)}
      className="h-full pt-1.5 gap-1 rounded-xl border border-border bg-secondary px-2 active:opacity-60 disabled:opacity-60"
    >
      {shell ? <ThreadContext thread={shell} /> : null}
      <AppText numberOfLines={2} className="text-sm leading-4 font-t3-medium text-foreground">
        {shell?.title || row.title || gt`Untitled thread`}
      </AppText>
    </Pressable>
  );
}

function Satellite({ target }: { target: ScopedThreadRef }) {
  const shell = useQuietThreadShell(target);
  const openThread = useReturnToThread();
  const gt = useGT();
  const dot = <View className="size-2 rounded-full bg-foreground-muted" />;
  if (!shell) return dot;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={shell.title || gt`Untitled thread`}
      onPress={() => openThread(target)}
      className="size-6 items-center justify-center active:opacity-60"
    >
      {dot}
    </Pressable>
  );
}

export function ConnectionGraph({
  threadRef,
  groups,
}: {
  threadRef: ScopedThreadRef;
  groups: ReturnType<typeof groupConnections>;
}) {
  const gt = useGT();
  const nearby = useAtomValue(followReach.neighborhoodAtom(threadRef));
  const current = useQuietThreadShell(threadRef);
  const title = current?.title || gt`Untitled thread`;
  const { colorScheme, colors: theme } = useControlTheme();
  const colors =
    colorScheme === "dark"
      ? { joined: "#be9aff", follows: "#69baff", followedBy: "#53dbad" }
      : { joined: "#7040b6", follows: "#1560a4", followedBy: "#097057" };
  const { width, height, nodeWidth, centerX, centerY, nodes, bridges, satellites } =
    connectionLayout(groups, true, nearby);
  const position = (x: number, y: number) => ({
    width: `${(100 * nodeWidth) / width}%` as const,
    left: `${(100 * (x - nodeWidth / 2)) / width}%` as const,
    top: y - 32,
    height: 64,
  });
  return (
    <View style={{ height }}>
      <Svg
        width="100%"
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        fill="none"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <G stroke={theme["--color-foreground-muted"]} strokeWidth={1.2}>
          {satellites.map((dot) => (
            <G key={dot.key}>
              <Path d={dot.path} opacity={0.55} />
              {dot.arrows.map((transform) => (
                <Path key={transform} transform={transform} d="M-2 -2.5 0 0 -2 2.5" />
              ))}
            </G>
          ))}
        </G>
        {[...bridges, ...nodes].map((node) => (
          <G key={node.key} stroke={colors[node.kind]}>
            <Path d={node.path} opacity={0.65} />
            {node.arrows.map((transform) => (
              <Path key={transform} transform={transform} d="M-3 -4 1 0 -3 4" />
            ))}
          </G>
        ))}
      </Svg>
      {satellites.map((dot) => (
        <View
          key={dot.key}
          className="absolute size-6 items-center justify-center"
          style={{ left: `${(100 * dot.x) / width}%`, marginLeft: -12, top: dot.y - 12 }}
        >
          <Satellite target={dot.ref} />
        </View>
      ))}
      <View
        className="absolute pt-1 gap-1 rounded-xl border-2 border-foreground bg-secondary px-2"
        style={position(centerX, centerY)}
      >
        {current ? <ThreadContext thread={current} /> : null}
        <AppText numberOfLines={2} className="text-sm leading-4 font-t3-bold text-foreground">
          {title}
        </AppText>
      </View>
      {nodes.map((node) => (
        <View className="absolute" key={node.key} style={position(node.x, node.y)}>
          <Neighbor row={node.row} kind={node.kind} />
        </View>
      ))}
    </View>
  );
}
