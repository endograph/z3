import { pageWorkspace } from "@t3tools/client-runtime/state/thread-workspaces";
import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { PanResponder, View } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { useThreadWorkspaces } from "./home-list-options";

export function WorkspaceTitle({ children }: { children: ReactNode }) {
  const gt = useGT();
  const { list, index, update } = useThreadWorkspaces();
  const pager = PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) =>
      Boolean(list.saved?.length) && Math.abs(g.dx) > 9 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
    onPanResponderRelease: (_, g) => {
      const next = pageWorkspace(list, g.dx, g.dy);
      if (next !== list) void update(next);
    },
  });
  return (
    <View className="min-h-11 flex-1 flex-row items-center gap-2" {...pager.panHandlers}>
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
