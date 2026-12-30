import { useNavigation } from "@react-navigation/native";
import {
  applyFilter,
  defaultFilter,
  workspaceLabel,
} from "@t3tools/client-runtime/state/thread-workspaces";
import { useGT } from "gt-react-native";
import { CompactBrandTitle } from "../../components/CompactBrandTitle";
import { WorkspaceConnectionTitle } from "./WorkspaceConnectionTitle";
import { Pressable, View } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import { AppText } from "../../components/ui/AppText";
import { useThreadWorkspaces } from "./home-list-options";

export function WorkspaceTitle(props: {
  onOpenEnvironments: () => void;
  accessibilityLabel?: string;
  maxWidth?: number;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { list, index, update } = useThreadWorkspaces();
  const home = gt`Home`;
  const label = workspaceLabel(list, { home, custom: gt`Custom` });
  const saved = (list.saved ?? []).map((workspace) => ({
    id: workspace.serverKey ? "server:" + workspace.serverKey : "local:" + workspace.name,
    workspace,
  }));
  return (
    <View className="h-11 shrink flex-row items-center gap-2" style={{ maxWidth: props.maxWidth }}>
      <CompactBrandTitle
        {...(props.accessibilityLabel
          ? { accessibilityLabel: props.accessibilityLabel, allowFontScaling: false }
          : {})}
      />
      <Menu
        style={{ flexShrink: 1 }}
        actions={[
          { id: "home", title: home, state: index === 0 ? "on" : "off" },
          ...saved.map(({ id, workspace }, i) => ({
            id,
            title: workspace.name,
            ...(workspace.serverLabel ? { subtitle: workspace.serverLabel } : {}),
            state: index === i + 1 ? ("on" as const) : ("off" as const),
          })),
          { id: "manage", title: gt`Workspaces`, image: "slider.horizontal.3" },
        ]}
        onPressAction={({ nativeEvent: { event: id } }) => {
          if (id === "manage") return navigation.navigate("Workspaces");
          const workspace = saved.find((item) => item.id === id)?.workspace;
          if (!workspace && id !== "home") return;
          void update(
            applyFilter(list, workspace?.filter ?? defaultFilter, undefined, workspace?.serverKey),
          );
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Open Workspaces`}
          accessibilityValue={{ text: label }}
          className="h-11 shrink flex-row items-center gap-1 active:opacity-50"
        >
          <AppText numberOfLines={1} className="shrink text-lg font-semibold text-foreground">
            {label}
          </AppText>
          <SymbolView name="chevron.down" size={13} tintColorClassName="accent-foreground-muted" />
        </Pressable>
      </Menu>
      <WorkspaceConnectionTitle iconOnly brand={null} onPress={props.onOpenEnvironments} />
    </View>
  );
}
