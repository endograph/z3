import { useNavigation } from "@react-navigation/native";
import { applyFilter, defaultFilter } from "@t3tools/client-runtime/state/thread-workspaces";
import { useGT } from "gt-react-native";
import { CompactBrandTitle } from "../../components/CompactBrandTitle";
import { WorkspaceConnectionTitle } from "./WorkspaceConnectionTitle";
import { Pressable, View } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import { AppText } from "../../components/ui/AppText";
import { useWorkspacePicker } from "./home-list-options";

export function WorkspaceTitle(props: {
  onOpenEnvironments: () => void;
  accessibilityLabel?: string;
  maxWidth?: number;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { list, index, update, options, selected } = useWorkspacePicker();
  const home = gt`Home`;
  const label = selected?.name ?? (index === 0 ? home : gt`Custom`);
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
          ...options.map((workspace, i) => ({
            id: workspace.id,
            ...(workspace.commons ? { image: "person.2" } : {}),
            title: workspace.name,
            ...(workspace.serverLabel ? { subtitle: workspace.serverLabel } : {}),
            state: index === i + 1 ? ("on" as const) : ("off" as const),
          })),
          { id: "manage", title: gt`Workspaces`, image: "slider.horizontal.3" },
        ]}
        onPressAction={({ nativeEvent: { event: id } }) => {
          if (id === "manage") return navigation.navigate("Workspaces");
          const workspace = options.find((item) => item.id === id);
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
          {selected?.commons ? (
            <SymbolView name="person.2" size={16} tintColorClassName="accent-foreground" />
          ) : null}
          <SymbolView name="chevron.down" size={13} tintColorClassName="accent-foreground-muted" />
        </Pressable>
      </Menu>
      <WorkspaceConnectionTitle iconOnly brand={null} onPress={props.onOpenEnvironments} />
    </View>
  );
}
