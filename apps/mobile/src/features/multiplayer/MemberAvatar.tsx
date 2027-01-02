import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";

export function MemberAvatar({ name }: { readonly name: string }) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="size-6 items-center justify-center rounded-full bg-fuchsia-500/14"
    >
      <Text className="font-t3-medium text-2xs text-adaptive-fuchsia-600-300">
        {[...name][0]?.toUpperCase()}
      </Text>
    </View>
  );
}
