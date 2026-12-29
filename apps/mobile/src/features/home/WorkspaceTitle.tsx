import { useNavigation } from "@react-navigation/native";
import { workspaceLabel } from "@t3tools/client-runtime/state/thread-workspaces";
import { useGT } from "gt-react-native";
import { CompactBrandTitle } from "../../components/CompactBrandTitle";
import { WorkspaceConnectionTitle } from "./WorkspaceConnectionTitle";
import { Pressable, View } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { useThreadWorkspaces } from "./home-list-options";

export function WorkspaceTitle(props: {
  onOpenEnvironments: () => void;
  accessibilityLabel?: string;
  maxWidth?: number;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { list } = useThreadWorkspaces();
  const label = workspaceLabel(list, { home: gt`Home`, custom: gt`Custom` });
  return (
    <View className="h-11 shrink flex-row items-center gap-2" style={{ maxWidth: props.maxWidth }}>
      <CompactBrandTitle
        {...(props.accessibilityLabel
          ? { accessibilityLabel: props.accessibilityLabel, allowFontScaling: false }
          : {})}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Open Workspaces`}
        accessibilityValue={{ text: label }}
        onPress={() => navigation.navigate("Workspaces")}
        className="h-11 shrink flex-row items-center gap-1 active:opacity-50"
      >
        <AppText numberOfLines={1} className="shrink text-lg font-semibold text-foreground">
          {label}
        </AppText>
        <SymbolView name="chevron.down" size={13} tintColorClassName="accent-foreground-muted" />
      </Pressable>
      <WorkspaceConnectionTitle iconOnly brand={null} onPress={props.onOpenEnvironments} />
    </View>
  );
}
