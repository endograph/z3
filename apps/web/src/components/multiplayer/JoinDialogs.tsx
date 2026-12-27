import { useAtom, useAtomValue, useAtomSet } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { Invitation } from "@t3tools/client-runtime/member-link";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { JoinInvitation } from "@t3tools/contracts/multiplayer";
import { T, useGT, useMessages, Var } from "gt-react";
import { useRef, useState } from "react";

import { connectPairing } from "~/connection/onboarding";
import {
  type MemberLinkChoice,
  memberLinkOfferAtom,
  type MemberLinkSource,
  openInvitationAtom,
  useLinkAsMember,
  useMemberLinkSource,
} from "~/state/memberLinks";
import { useMultiplayer } from "~/state/multiplayer";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { InvitationDetails } from "./InvitationDetails";
import { MemberLinkOption, useMemberLinkOption } from "./MemberLinkControls";
import { useJoin } from "./useJoin";

/** Links as chosen, and says where to try again. Being a member never depends on it. */
function useLinkChosen() {
  const gt = useGT();
  const linkAsMember = useLinkAsMember();
  return async (choice: MemberLinkChoice, sharedId: EnvironmentId) => {
    const outcome = await linkAsMember(choice, sharedId);
    const source = choice.source.label;
    toastManager.add(
      outcome.kind === "linked"
        ? { type: "success", title: gt`${{ source }} can start work there now` }
        : outcome.kind === "kept"
          ? stackedThreadToast({
              type: "info",
              title: gt`${{ source }} kept the link it already has`,
              description: gt`It was linked in the meantime. Settings → Sharing & access → People shows whether that link is yours.`,
            })
          : stackedThreadToast({
              type: "warning",
              title: gt`${{ source }} is not linked`,
              description: gt`${{ reason: outcome.reason }} You can try again in Settings → Sharing & access → People.`,
            }),
    );
  };
}

/** Accepts invitations inside the app, and offers a link after a shared environment was added. */
export function JoinDialogs() {
  const invitation = useAtomValue(openInvitationAtom);
  const [offered, setOffered] = useAtom(memberLinkOfferAtom);
  if (invitation !== null) {
    return <InvitationDialog key={invitation.token} invitation={invitation} />;
  }
  return offered === null ? null : (
    <LinkOffer key={offered} sharedId={offered} onClose={() => setOffered(null)} />
  );
}

function InvitationDialog({ invitation }: { readonly invitation: Invitation }) {
  const gt = useGT();
  const m = useMessages();
  const setInvitation = useAtomSet(openInvitationAtom);
  const connect = useAtomCommand(connectPairing, { reportFailure: false });
  const linkChosen = useLinkChosen();
  // The answer can arrive long after the click, once the owner approves.
  const choice = useRef<{ link: MemberLinkChoice | null; sharedId: EnvironmentId } | null>(null);
  const { state, join, refuse } = useJoin({
    origin: invitation.origin,
    invitation,
    admit: async (credential) => {
      const chosen = choice.current;
      const result = await connect({
        host: invitation.origin,
        pairingCode: credential,
        ...(chosen === null ? {} : { expectedEnvironmentId: chosen.sharedId }),
      });
      if (result._tag === "Failure") {
        const error = squashAtomCommandFailure(result);
        if (!isAtomCommandInterrupted(result)) {
          refuse(
            thrownErrorMessage(error, m) ??
              gt`Could not reach the environment. Try the link again.`,
          );
        }
        return;
      }
      setInvitation(null);
      toastManager.add({ type: "success", title: gt`You joined` });
      if (chosen !== null && chosen.link !== null) await linkChosen(chosen.link, result.value);
    },
  });
  const close = () => setInvitation(null);
  const busy = state.step === "joining";
  return (
    <Dialog open onOpenChange={(open) => (open || busy ? undefined : close())}>
      <DialogPopup className="max-w-lg">
        {state.step === "invited" || state.step === "joining" ? (
          <InvitationStep
            invitation={state.invitation}
            busy={busy}
            onCancel={close}
            onJoin={(link) => {
              choice.current = { link, sharedId: state.invitation.environmentId };
              join();
            }}
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>
                {state.step === "reading" ? (
                  <T>Reading the invitation…</T>
                ) : state.step === "waiting" ? (
                  <T>Waiting for approval</T>
                ) : (
                  <T>This invitation does not work</T>
                )}
              </DialogTitle>
              <DialogDescription>
                {state.step === "waiting" ? (
                  <T>
                    Read this code to the person who invited you. They approve this device once it
                    matches.
                  </T>
                ) : state.step === "refused" ? (
                  state.message
                ) : (
                  invitation.origin
                )}
              </DialogDescription>
            </DialogHeader>
            {state.step === "waiting" ? (
              <DialogPanel>
                <p className="font-mono text-3xl tracking-widest" data-join-code>
                  {state.code}
                </p>
              </DialogPanel>
            ) : null}
            <DialogFooter variant="bare">
              <Button variant="outline" onClick={close}>
                {state.step === "waiting" ? <T>Stop waiting</T> : <T>Close</T>}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}

interface InvitationStepProps {
  readonly invitation: JoinInvitation;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onJoin: (link: MemberLinkChoice | null) => void;
}

function InvitationStep(props: InvitationStepProps) {
  const source = useMemberLinkSource(props.invitation.environmentId);
  return source === null ? (
    <InvitationForm {...props} link={null} />
  ) : (
    <InvitationFormWithLink {...props} source={source} />
  );
}

function InvitationFormWithLink({
  source,
  ...props
}: InvitationStepProps & { readonly source: MemberLinkSource }) {
  const option = useMemberLinkOption(props.invitation.environmentId, source);
  return <InvitationForm {...props} link={option} />;
}

function InvitationForm({
  invitation,
  busy,
  onCancel,
  onJoin,
  link,
}: InvitationStepProps & { readonly link: ReturnType<typeof useMemberLinkOption> | null }) {
  const gt = useGT();
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>
            Join <Var>{invitation.environment}</Var>
          </T>
        </DialogTitle>
        <DialogDescription>
          <T>
            <Var>{invitation.owner}</Var> invites you to work together here.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-4">
          <InvitationDetails invitation={invitation} />
          {link === null ? null : (
            <MemberLinkOption option={link} memberName={invitation.name} disabled={busy} />
          )}
        </div>
      </DialogPanel>
      <DialogFooter variant="bare">
        <Button variant="outline" disabled={busy} onClick={onCancel}>
          <T>Cancel</T>
        </Button>
        <Button disabled={busy} onClick={() => onJoin(link?.choice ?? null)}>
          {gt({ context: "verb, accept an invitation" })`Join`}
        </Button>
      </DialogFooter>
    </>
  );
}

function LinkOffer({
  sharedId,
  onClose,
}: {
  readonly sharedId: EnvironmentId;
  readonly onClose: () => void;
}) {
  const source = useMemberLinkSource(sharedId);
  const people = useMultiplayer(sharedId)?.people;
  const me = people?.members.find((member) => member.id === people.me);
  if (source === null || me === undefined) return null;
  return (
    <LinkOfferDialog sharedId={sharedId} source={source} memberName={me.name} onClose={onClose} />
  );
}

function LinkOfferDialog({
  sharedId,
  source,
  memberName,
  onClose,
}: {
  readonly sharedId: EnvironmentId;
  readonly source: MemberLinkSource;
  readonly memberName: string;
  readonly onClose: () => void;
}) {
  const option = useMemberLinkOption(sharedId, source);
  const linkChosen = useLinkChosen();
  const [busy, setBusy] = useState(false);
  // Nothing to decide, so nothing to ask.
  if (option.standing.kind === "unknown" || option.standing.kind === "linked") return null;
  return (
    <Dialog open onOpenChange={(open) => (open || busy ? undefined : onClose())}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>You joined a shared environment</T>
          </DialogTitle>
          <DialogDescription>
            <T>You can change this later in Settings → Sharing & access → People.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <MemberLinkOption option={option} memberName={memberName} disabled={busy} />
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button
            disabled={busy}
            onClick={async () => {
              if (option.choice !== null) {
                setBusy(true);
                await linkChosen(option.choice, sharedId);
              }
              onClose();
            }}
          >
            <T>Done</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
