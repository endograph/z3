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
import { useWorkspacePicker } from "./home-list-options";

export const WORKSPACE_ROW_HEIGHT = 60;
const HINT_HEIGHT = 64;

/** The height `WorkspaceList` needs with this many workspaces. */
export function workspaceListHeight(optionCount: number) {
  return WORKSPACE_ROW_HEIGHT * (optionCount + 1) + (optionCount === 0 ? HINT_HEIGHT : 0);
}

function WorkspaceOption(props: {
  readonly label: string;
  readonly commons?: boolean;
  readonly detail?: string;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: props.selected }}
      onPress={props.onPress}
      className="flex-1 flex-row items-center px-4 py-2 active:bg-foreground/8"
      style={{ minHeight: WORKSPACE_ROW_HEIGHT }}
    >
      <View className="flex-1">
        <View className="flex-row items-center gap-1">
          <AppText
            numberOfLines={1}
            className={
              props.selected
                ? "shrink text-base font-semibold text-foreground"
                : "shrink text-base text-foreground"
            }
          >
            {props.label}
          </AppText>
          {props.commons ? (
            <SymbolView name="person.2" size={16} tintColorClassName="accent-foreground" />
          ) : null}
        </View>
        {props.detail ? (
          <AppText numberOfLines={1} className="text-sm text-foreground-muted">
            {props.detail}
          </AppText>
        ) : null}
      </View>
    </Pressable>
  );
}

/** Home and the workspaces. Choosing one shows its chats. */
export function WorkspaceList(props: { readonly onChosen?: () => void }) {
  const gt = useGT();
  const { list, index, update, options } = useWorkspacePicker();
  const choose = (filter: ThreadFilter, serverKey?: string) => {
    void update(applyFilter(list, filter, undefined, serverKey));
    props.onChosen?.();
    showThreadList();
  };
  return (
    <>
      <WorkspaceOption
        label={gt`Home`}
        detail={gt`Me · All projects · All environments`}
        selected={index === 0}
        onPress={() => choose(defaultFilter)}
      />
      {options.map(({ name, filter, serverKey, serverLabel, id, commons }, i) => (
        <View className="flex-row items-center" key={id}>
          <WorkspaceOption
            label={name}
            commons={commons}
            {...(serverLabel ? { detail: serverLabel } : {})}
            selected={index === i + 1}
            onPress={() => choose(filter, serverKey)}
          />
          {serverKey || commons ? null : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Delete ${{ name }}`}
              className="size-12 items-center justify-center active:opacity-50"
              onPress={() => void update(removeWorkspace(list, i))}
            >
              <SymbolView name="trash" size={17} tintColorClassName="accent-foreground-muted" />
            </Pressable>
          )}
        </View>
      ))}
      {options.length === 0 ? (
        <AppText className="px-4 py-2 text-sm text-foreground-muted">{gt`Save filters from Chats to add a workspace.`}</AppText>
      ) : null}
    </>
  );
}
