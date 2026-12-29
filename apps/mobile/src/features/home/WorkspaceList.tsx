import {
  applyFilter,
  defaultFilter,
  removeWorkspace,
  type ThreadFilter,
} from "@t3tools/client-runtime/state/thread-workspaces";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { showThreadList } from "../layout/workspace/show-thread-list";
import { useThreadWorkspaces } from "./home-list-options";

export const WORKSPACE_ROW_HEIGHT = 60;
const HINT_HEIGHT = 64;

/** The height `WorkspaceList` needs with this many saved workspaces. */
export function workspaceListHeight(savedCount: number) {
  return WORKSPACE_ROW_HEIGHT * (savedCount + 1) + (savedCount === 0 ? HINT_HEIGHT : 0);
}

function WorkspaceOption(props: {
  readonly label: string;
  readonly detail?: string;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: props.selected }}
      onPress={props.onPress}
      className="flex-1 flex-row items-center gap-3 px-4 py-2 active:bg-foreground/8"
      style={{ minHeight: WORKSPACE_ROW_HEIGHT }}
    >
      <SymbolView
        name={props.selected ? "checkmark.circle.fill" : "circle"}
        size={21}
        tintColorClassName={props.selected ? "accent-primary-text" : "accent-foreground-muted"}
      />
      <View className="flex-1">
        <AppText numberOfLines={1} className="text-base text-foreground">
          {props.label}
        </AppText>
        {props.detail ? (
          <AppText numberOfLines={1} className="text-sm text-foreground-muted">
            {props.detail}
          </AppText>
        ) : null}
      </View>
    </Pressable>
  );
}

/** Default and the saved workspaces. Choosing one shows its chats. */
export function WorkspaceList(props: { readonly onChosen?: () => void }) {
  const gt = useGT();
  const { list, index, update } = useThreadWorkspaces();
  const saved = list.saved ?? [];
  const choose = (filter: ThreadFilter) => {
    void update(applyFilter(list, filter));
    props.onChosen?.();
    showThreadList();
  };
  return (
    <>
      <WorkspaceOption
        label={gt`Default`}
        detail={gt`Me · All projects · All environments`}
        selected={index === 0}
        onPress={() => choose(defaultFilter)}
      />
      {saved.map(({ name, filter }, i) => (
        <View className="flex-row items-center" key={name}>
          <WorkspaceOption label={name} selected={index === i + 1} onPress={() => choose(filter)} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Delete ${{ name }}`}
            className="size-12 items-center justify-center active:opacity-50"
            onPress={() => void update(removeWorkspace(list, i))}
          >
            <SymbolView name="trash" size={17} tintColorClassName="accent-foreground-muted" />
          </Pressable>
        </View>
      ))}
      {saved.length === 0 ? (
        <AppText className="px-4 py-2 text-sm text-foreground-muted">{gt`Save filters from Chats, then swipe the title to switch workspaces.`}</AppText>
      ) : null}
    </>
  );
}
