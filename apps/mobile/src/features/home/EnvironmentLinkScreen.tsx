import { useAtomValue } from "@effect/atom-react";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent } from "react";

import { LoadingScreen } from "../../components/LoadingScreen";
import { environmentCatalog } from "../../connection/catalog";
import { mobilePreferencesAtom } from "../../state/preferences";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import {
  ThreadRouteButton,
  ThreadRouteFallbackLayout,
  ThreadRouteMessage,
} from "../threads/ThreadRouteScreen";
import { useViewEnvironment } from "./useViewEnvironment";

/** Where a link to an environment arrives. It goes on to that environment's threads. */
export function EnvironmentLinkScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: string }>) {
  const gt = useGT();
  const navigation = useNavigation();
  const viewEnvironment = useViewEnvironment();
  const { onSetEnvironmentEnabled } = useRemoteConnections();
  const environmentId = EnvironmentId.make(route.params.environmentId);
  // Undefined until the saved environments load.
  const entry = useAtomValue(environmentCatalog.catalogValueAtom, (catalog) =>
    catalog.isReady ? (catalog.entries.get(environmentId) ?? null) : undefined,
  );
  // The list's other filters are kept, so they have to be read first.
  const filtersLoaded = useAtomValue(
    mobilePreferencesAtom,
    (preferences) => !AsyncResult.isInitial(preferences) && !preferences.waiting,
  );
  const opens = filtersLoaded && entry?.enabled === true;
  const open = useEffectEvent(() => viewEnvironment(environmentId));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a link can arrive before the saved environments load, and moves the navigator on once they have
  useEffect(() => {
    if (opens) open();
  }, [opens]);

  const title = gt`Environment`;
  if (entry === undefined || entry?.enabled === true) {
    return (
      <ThreadRouteFallbackLayout title={title}>
        <LoadingScreen
          message={gt`Opening environment…`}
          messagePlacement="above-spinner"
          embedded
        />
      </ThreadRouteFallbackLayout>
    );
  }
  if (entry === null) {
    return (
      <ThreadRouteMessage
        header={title}
        title={gt`Environment not added`}
        detail={gt`This app is not connected to the environment this link leads to. Add it to see its threads.`}
      >
        <ThreadRouteButton
          tone="primary"
          label={gt`Add environment`}
          onPress={() => navigation.navigate("ConnectionsNew", { linked: environmentId })}
        />
      </ThreadRouteMessage>
    );
  }
  return (
    <ThreadRouteMessage
      header={title}
      title={gt`${{ environment: entry.target.label }} is switched off`}
      detail={gt`Turn it on to see its threads.`}
    >
      <ThreadRouteButton
        tone="primary"
        label={gt({ context: "switch an environment on" })`Turn on`}
        onPress={() => void onSetEnvironmentEnabled(environmentId, true)}
      />
    </ThreadRouteMessage>
  );
}
