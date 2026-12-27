import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { Invitation } from "@t3tools/client-runtime/member-link";
import type { JoinInvitation } from "@t3tools/contracts/multiplayer";
import * as Haptics from "expo-haptics";
import { T, useGT, Var } from "gt-react-native";
import { useEffect, useRef, type ReactNode } from "react";
import { Platform, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { pairEnvironment } from "../../state/use-remote-environment-registry";
import { buildPairingUrl } from "../connection/pairing";
import { parseInvitation } from "./invitation";
import { invitationNavigationUrl } from "./invitationNavigationUrl";
import { useJoin } from "./useJoin";

/** Shows what an invitation is for, and joins only once the person agrees. */
export function JoinEnvironmentSheet({
  route,
}: StaticScreenProps<{ readonly invitation?: string } | undefined>) {
  const link = route.params?.invitation ?? "";
  const invitation = parseInvitation(invitationNavigationUrl(link));
  // Another link opened over this sheet starts over.
  return invitation === null ? (
    <JoinPage>
      <Refused message={null} />
    </JoinPage>
  ) : (
    <JoinInvitationPage key={link} invitation={invitation} />
  );
}

function JoinInvitationPage(props: { readonly invitation: Invitation }) {
  const gt = useGT();
  const navigation = useNavigation();
  const { origin } = props.invitation;
  const mounted = useRef(true);
  const environmentId = useRef<JoinInvitation["environmentId"] | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records unmount so a pairing that settles after the sheet closed does not navigate
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const { state, join, refuse } = useJoin({
    invitation: props.invitation,
    admit: async (credential) => {
      const outcome = await pairEnvironment(
        buildPairingUrl(origin, credential),
        environmentId.current,
      );
      if (!mounted.current) return;
      void Haptics.notificationAsync(
        outcome.ok
          ? Haptics.NotificationFeedbackType.Success
          : Haptics.NotificationFeedbackType.Error,
      );
      if (!outcome.ok) {
        refuse(outcome.error ?? gt`Could not reach the environment. Try the link again.`);
        return;
      }
      if (navigation.canGoBack()) navigation.dispatch(StackActions.popTo("Home"));
      else navigation.dispatch(StackActions.replace("Home"));
    },
  });

  switch (state.step) {
    case "reading":
      return (
        <JoinPage>
          <View className="items-center gap-3 py-8">
            <AppActivityIndicator colorClassName="accent-icon-muted" />
            <Text className="text-sm text-foreground-muted">
              <T>Reading the invitation…</T>
            </Text>
          </View>
        </JoinPage>
      );
    case "invited":
    case "joining":
      return (
        <JoinPage
          title={gt`Join ${{ environment: state.invitation.environment }}`}
          action={
            <Button
              label={gt({ context: "verb, accept an invitation" })`Join`}
              tone="primary"
              fullWidth
              loading={state.step === "joining"}
              onPress={() => {
                environmentId.current = state.invitation.environmentId;
                join();
              }}
            />
          }
        >
          <InvitationDetails invitation={state.invitation} />
        </JoinPage>
      );
    case "waiting":
      return (
        <JoinPage
          title={gt`Waiting for approval`}
          action={<Button label={gt`Stop waiting`} fullWidth onPress={() => navigation.goBack()} />}
        >
          <Text className="text-base leading-normal text-foreground-secondary">
            <T>
              Read this code to the person who invited you. They approve this device once it
              matches.
            </T>
          </Text>
          <View className="items-center rounded-[26px] border-continuous bg-grouped-card px-4 py-6">
            <Text
              selectable
              accessibilityLabel={gt`Code: ${{ code: [...state.code].join(" ") }}`}
              className="font-mono text-4xl tracking-widest text-foreground"
            >
              {state.code}
            </Text>
          </View>
          <View className="flex-row items-center justify-center gap-2">
            <AppActivityIndicator colorClassName="accent-icon-muted" />
            <Text className="shrink text-sm text-foreground-muted">
              <T>This opens by itself once you are let in.</T>
            </Text>
          </View>
        </JoinPage>
      );
    case "refused":
      return (
        <JoinPage>
          <Refused message={state.message} />
        </JoinPage>
      );
  }
}

function Refused(props: { readonly message: string | null }) {
  const gt = useGT();
  return (
    <View accessibilityRole="alert" className="gap-2 py-4">
      <Text className="font-t3-bold text-xl text-foreground">
        <T>This invitation does not work</T>
      </Text>
      <Text className="text-base leading-normal text-foreground-secondary">
        {props.message ?? gt`The link is incomplete. Ask for a new invitation.`}
      </Text>
    </View>
  );
}

function JoinPage(props: {
  readonly title?: string;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        presentation={Platform.OS === "ios" ? "native" : "inline"}
        title={props.title ?? gt`Invitation`}
        onClose={() =>
          navigation.canGoBack()
            ? navigation.goBack()
            : navigation.dispatch(StackActions.replace("Home"))
        }
      />
      <ScrollView
        nestedScrollEnabled
        className="flex-1"
        contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : "never"}
        contentContainerClassName="gap-5 px-5 pt-4 pb-6"
      >
        {props.children}
      </ScrollView>
      {props.action ? (
        <View className="px-5 pt-2" style={{ paddingBottom: Math.max(insets.bottom, 16) }}>
          {props.action}
        </View>
      ) : null}
    </View>
  );
}

/** What joining means, before anyone does. */
function InvitationDetails({ invitation }: { readonly invitation: JoinInvitation }) {
  const gt = useGT();
  const { owner } = invitation;
  return (
    <>
      <Text className="text-base leading-normal text-foreground-secondary">
        <T>
          <Var>{owner}</Var> invites you to work together here.
        </T>
      </Text>
      <View className="overflow-hidden rounded-[26px] border-continuous bg-grouped-card">
        <DetailRow label={gt`Environment`} value={invitation.environment} />
        <DetailRow label={gt`Owner`} value={owner} divided />
        <DetailRow label={gt`You join as`} value={invitation.name} divided />
      </View>
      <View className="gap-2.5 px-1">
        <Point>
          <T>You see every project and conversation here, and everyone here sees yours.</T>
        </Point>
        <Point>
          <T>
            You work in the same files. Your agents, logins, approvals and terminals stay your own.
          </T>
        </Point>
        <Point>
          <T>
            Anyone here can stop a running agent. <Var>{owner}</Var> can remove you, and what you
            wrote stays.
          </T>
        </Point>
      </View>
      {invitation.instructions === "" ? null : (
        <View className="gap-2">
          <Text
            accessibilityRole="header"
            className="px-4 font-t3-medium text-sm text-foreground-muted"
          >
            <T>Instructions for agents here</T>
          </Text>
          <View className="rounded-[26px] border-continuous bg-grouped-card px-4 py-3">
            <Text selectable className="text-sm leading-normal text-foreground-secondary">
              {invitation.instructions}
            </Text>
          </View>
        </View>
      )}
      {invitation.requiresApproval ? (
        <Text className="px-1 text-sm leading-normal text-foreground-muted">
          <T>
            <Var>{owner}</Var> approves this device before you get in.
          </T>
        </Text>
      ) : null}
    </>
  );
}

function DetailRow(props: {
  readonly label: string;
  readonly value: string;
  readonly divided?: boolean;
}) {
  return (
    <View className="pl-4">
      {props.divided ? <View className="border-t border-border-subtle" /> : null}
      <View className="min-h-[48px] flex-row items-center gap-4 py-2 pr-4">
        <Text className="text-base text-foreground-muted">{props.label}</Text>
        <Text className="min-w-0 flex-1 text-right text-base text-foreground">{props.value}</Text>
      </View>
    </View>
  );
}

function Point(props: { readonly children: ReactNode }) {
  return (
    <View className="flex-row gap-2.5">
      <Text accessibilityElementsHidden className="text-sm leading-normal text-foreground-muted">
        •
      </Text>
      <Text className="min-w-0 flex-1 text-sm leading-normal text-foreground-secondary">
        {props.children}
      </Text>
    </View>
  );
}
