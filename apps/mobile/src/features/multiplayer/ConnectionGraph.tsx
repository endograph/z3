import {
  connectionLayout,
  type ConnectionKind,
  type FollowRow,
  type groupConnections,
} from "@t3tools/client-runtime/state/follows";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";
import Svg, { Path, G } from "react-native-svg";
import { AppText } from "../../components/ui/AppText";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { useQuietThreadShell } from "../../state/entities";
import { useOpenThread } from "../threads/thread-inspector-navigation";

function Neighbor({ row, kind, color }: { row: FollowRow; kind: ConnectionKind; color: string }) {
  const gt = useGT();
  const shell = useQuietThreadShell(row.other);
  const openThread = useOpenThread();
  const label =
    kind === "joined"
      ? gt`Joined`
      : kind === "follows"
        ? gt({ context: "heading above the threads this thread follows" })`Follows`
        : gt({ context: "heading above the threads that follow this one" })`Followed by`;
  return (
    <Pressable
      accessibilityRole="link"
      disabled={!shell}
      onPress={() => openThread(row.other)}
      className="h-full justify-center rounded-xl border border-border bg-secondary px-2 active:opacity-60 disabled:opacity-60"
    >
      <AppText numberOfLines={1} className="text-xs font-t3-medium" style={{ color }}>
        {label}
      </AppText>
      <AppText numberOfLines={2} className="text-sm font-t3-medium text-foreground">
        {shell?.title || row.title || gt`Untitled thread`}
      </AppText>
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
  const title = useQuietThreadShell(threadRef)?.title || gt`Untitled thread`;
  const { colorScheme } = useControlTheme();
  const colors =
    colorScheme === "dark"
      ? { joined: "#be9aff", follows: "#69baff", followedBy: "#53dbad" }
      : { joined: "#7040b6", follows: "#1560a4", followedBy: "#097057" };
  const { width, height, nodeWidth, centerX, centerY, nodes } = connectionLayout(groups, true);
  const position = (x: number, y: number) => ({
    width: `${(100 * nodeWidth) / width}%` as const,
    left: `${(100 * (x - nodeWidth / 2)) / width}%` as const,
    top: y - 34,
    height: 68,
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
        {nodes.map((node) => (
          <G key={node.key} stroke={colors[node.kind]}>
            <Path d={node.path} opacity={0.65} />
            {node.arrows.map((transform) => (
              <Path key={transform} transform={transform} d="M-3 -4 1 0 -3 4" />
            ))}
          </G>
        ))}
      </Svg>
      <View
        className="absolute justify-center rounded-xl bg-foreground px-2"
        style={position(centerX, centerY)}
      >
        <AppText numberOfLines={3} className="text-center text-sm font-t3-medium text-background">
          {title}
        </AppText>
      </View>
      {nodes.map((node) => (
        <View className="absolute" key={node.key} style={position(node.x, node.y)}>
          <Neighbor row={node.row} kind={node.kind} color={colors[node.kind]} />
        </View>
      ))}
    </View>
  );
}
