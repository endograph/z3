import { useMotion, WorkspacePages } from "./workspace-motion";
import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { PanResponder, View } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { useThreadWorkspaces } from "./home-list-options";

export function WorkspaceTitle({ children }: { children: ReactNode }) {
  const motion = useMotion();
  const { list, index, update } = useThreadWorkspaces();
  const pager = PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) =>
      Boolean(list.saved?.length) && Math.abs(g.dx) > 9 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
    onPanResponderMove: (_, g) => motion?.move(list, g.dx),
    onPanResponderRelease: (_, g) => motion?.finish(list, g.dx, g.dy, update),
    onPanResponderTerminate: () => motion?.finish(list, 0, 0, update),
  });
  return (
    <View className="h-11 flex-1 flex-row" {...pager.panHandlers}>
      <WorkspacePages index={index} title>
        <PageLabel>{children}</PageLabel>
      </WorkspacePages>
    </View>
  );
}
function PageLabel({ children }: { children: ReactNode }) {
  const gt = useGT();
  const { index, list } = useThreadWorkspaces();
  return (
    <View className="flex-1 flex-row items-center gap-2">
      {index === 0 ? (
        children
      ) : (
        <AppText numberOfLines={1} className="shrink text-lg font-bold text-foreground">
          {list.saved?.[index - 1]?.name ?? gt`Filters`}
        </AppText>
      )}
      {list.saved?.length ? (
        <AppText className="text-xs text-foreground-muted">
          {index < 0 ? "" : index + 1 + "/" + (list.saved.length + 1)}
        </AppText>
      ) : null}
    </View>
  );
}
