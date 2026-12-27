import { type Invitation, requestJoin } from "@t3tools/client-runtime/member-link";
import type { JoinInvitation, JoinRequest, JoinResponse } from "@t3tools/contracts/multiplayer";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";

const POLL_MS = 1_500;
/** Survives a reload while the owner decides; the invitation itself opens only once. */
const CLAIM_KEY = "t3code:multiplayer-claim";

const ask = (origin: string, request: JoinRequest) =>
  Effect.runPromise(requestJoin(origin, request).pipe(Effect.provide(FetchHttpClient.layer)));

export type JoinState =
  | { readonly step: "reading" }
  | { readonly step: "invited"; readonly invitation: JoinInvitation }
  | { readonly step: "joining"; readonly invitation: JoinInvitation }
  | { readonly step: "waiting"; readonly claim: string; readonly code: string }
  | { readonly step: "refused"; readonly message: string };

const savedClaim = (
  origin: string,
  token: string | null,
): Extract<JoinState, { step: "waiting" }> | null => {
  const [at, opened, claim, code] = (sessionStorage.getItem(CLAIM_KEY) ?? "").split(" ");
  return at === origin && (token === null || token === opened) && claim && code
    ? { step: "waiting", claim, code }
    : null;
};

/** Answers an invitation. `admit` gets the pairing credential the environment gives for it. */
export function useJoin(input: {
  readonly origin: string;
  /** Null after a reload, which leaves only a claim that waits for the owner. */
  readonly invitation: Invitation | null;
  readonly admit: (credential: string) => Promise<void>;
}) {
  const gt = useGT();
  const { origin } = input;
  const token = input.invitation?.token ?? null;
  const [state, setState] = useState<JoinState>(
    () =>
      savedClaim(origin, token) ??
      (token === null
        ? {
            step: "refused",
            message: gt`The link is incomplete. Ask for a new invitation.`,
          }
        : { step: "reading" }),
  );
  const refuse = (message: string) => {
    sessionStorage.removeItem(CLAIM_KEY);
    setState({ step: "refused", message });
  };
  const unreachable = () => refuse(gt`Could not reach the environment. Try the link again.`);

  const settle = async (response: JoinResponse) => {
    switch (response.status) {
      case "invited":
        setState({ step: "invited", invitation: response });
        return;
      case "waiting":
        if (token !== null) {
          sessionStorage.setItem(
            CLAIM_KEY,
            `${origin} ${token} ${response.claim} ${response.code}`,
          );
        }
        setState({ step: "waiting", claim: response.claim, code: response.code });
        return;
      case "refused":
        refuse(response.message);
        return;
      case "ready":
        sessionStorage.removeItem(CLAIM_KEY);
        await input.admit(response.credential);
    }
  };

  // Joining waits for a click: reading what the invitation is for does not use it up.
  const read = useEffectEvent(() => {
    if (token === null || state.step !== "reading") return;
    void ask(origin, { invitation: token }).then(settle).catch(unreachable);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server what the invitation is for once the page shows it
  useEffect(() => read(), []);

  const join = () => {
    if (token === null || state.step !== "invited") return;
    setState({ step: "joining", invitation: state.invitation });
    void ask(origin, { token, device: navigator.userAgent.slice(0, 120) })
      .then(settle)
      .catch(unreachable);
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
