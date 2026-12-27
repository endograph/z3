import { type Invitation, requestJoin } from "@t3tools/client-runtime/member-link";
import type { JoinInvitation, JoinRequest, JoinResponse } from "@t3tools/contracts/multiplayer";
import * as Device from "expo-device";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useState } from "react";

const POLL_MS = 1_500;
const DEVICE_LIMIT = 120;

const ask = (origin: string, request: JoinRequest) =>
  Effect.runPromise(requestJoin(origin, request).pipe(Effect.provide(FetchHttpClient.layer)));

// oxlint-disable-next-line t3code/no-untranslated-copy -- device name shown to the environment's owner
const deviceName = () => (Device.modelName?.trim() || "Mobile device").slice(0, DEVICE_LIMIT);

export type JoinState =
  | { readonly step: "reading" }
  | { readonly step: "invited"; readonly invitation: JoinInvitation }
  | { readonly step: "joining"; readonly invitation: JoinInvitation }
  | { readonly step: "waiting"; readonly claim: string; readonly code: string }
  | { readonly step: "refused"; readonly message: string };

/**
 * Claims that wait for the owner, by invitation: a link opens only once, so opening it again
 * must go on waiting. Kept in memory, as a claim is a credential.
 */
const waitingClaims = new Map<string, Extract<JoinState, { step: "waiting" }>>();

/** Answers an invitation. `admit` gets the pairing credential the environment gives for it. */
export function useJoin(input: {
  readonly invitation: Invitation;
  readonly admit: (credential: string) => Promise<void>;
}) {
  const gt = useGT();
  const { origin, token } = input.invitation;
  const claimKey = `${origin} ${token}`;
  const [state, setState] = useState<JoinState>(
    () => waitingClaims.get(claimKey) ?? { step: "reading" },
  );
  const refuse = (message: string) => {
    waitingClaims.delete(claimKey);
    setState({ step: "refused", message });
  };
  const unreachable = () =>
    setState({
      step: "refused",
      message: gt`Could not reach the environment. Try the link again.`,
    });

  const settle = async (response: JoinResponse) => {
    switch (response.status) {
      case "invited":
        setState({ step: "invited", invitation: response });
        return;
      case "waiting": {
        const waiting = { step: "waiting", claim: response.claim, code: response.code } as const;
        waitingClaims.set(claimKey, waiting);
        setState(waiting);
        return;
      }
      case "refused":
        refuse(response.message);
        return;
      case "ready":
        waitingClaims.delete(claimKey);
        await input.admit(response.credential);
    }
  };

  // Joining waits for a tap: reading what the invitation is for does not use it up.
  const read = useEffectEvent((stopped: () => boolean) => {
    if (state.step !== "reading") return;
    void ask(origin, { invitation: token }).then(
      (response) => (stopped() ? undefined : settle(response)),
      () => (stopped() ? undefined : unreachable()),
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server what the invitation is for once the sheet shows it
  useEffect(() => {
    let stopped = false;
    read(() => stopped);
    return () => {
      stopped = true;
    };
  }, []);

  const join = () => {
    if (state.step !== "invited") return;
    setState({ step: "joining", invitation: state.invitation });
    void ask(origin, { token, device: deviceName() }).then(settle).catch(unreachable);
  };

  const claim = state.step === "waiting" ? state.claim : null;
  const poll = useEffectEvent((waiting: string, stopped: () => boolean) =>
    ask(origin, { claim: waiting }).then(
      (response) => (stopped() ? undefined : settle(response).catch(unreachable)),
      // The next poll asks again.
      () => {},
    ),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server for the owner's answer until it arrives
  useEffect(() => {
    if (claim === null) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      timer = setTimeout(async () => {
        await poll(claim, () => stopped);
        if (!stopped) next();
      }, POLL_MS);
    };
    next();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [claim]);

  return { state, join, refuse };
}
