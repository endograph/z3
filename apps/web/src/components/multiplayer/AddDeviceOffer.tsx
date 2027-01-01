import {
  isMemberLinkUsed,
  isSignInLink,
  newMemberLink,
  type NewMemberLink,
} from "@t3tools/client-runtime/member-people";
import { memberPairingUrl } from "@t3tools/client-runtime/member-link";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type MultiplayerPeople, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import { useLocation } from "@tanstack/react-router";
import { SIGN_IN_WITH_INVITED_EMAIL } from "@t3tools/client-runtime/own-sign-in";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { usePrimaryEnvironment } from "../../state/environments";
import { useMultiplayer, useOwnSignIn } from "../../state/multiplayer";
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
import { toastManager } from "../ui/toast";
import { endOffer, readOffer } from "./addDeviceOfferStorage";
import { MemberLinkCode } from "./MemberLinkCode";
import { sharedPairingUrl } from "./pairingLinks";
import { useMultiplayerAction } from "./useMultiplayerAction";
import { commonsAppLink, isHandheld, readClientOs } from "./z3App";

/** Waits for the Welcome page, whose own buttons a toast would cover. */
export function AddDeviceOffer() {
  const [offered] = useState(readOffer);
  const welcomed = useClientSettings((settings) => settings.onboardingCompletedAt !== null);
  const isWelcome = useLocation({ select: (location) => /^\/welcome\/?$/.test(location.pathname) });
  return offered && welcomed && !isWelcome ? <Offer /> : null;
}

function Offer() {
  const environment = usePrimaryEnvironment();
  const environmentId = environment?.environmentId ?? null;
  const people = useMultiplayer(environmentId)?.people;
  if (environmentId === null || people === undefined) return null;
  // No link can be made then, and the toast would cover the button to sign in again.
  if (environment?.connection.signInRequired) return null;
  // The owner's own link needs a device that may manage people.
  if (people.me === OWNER_MEMBER_ID && !people.canManage) return null;
  return <OfferedDevice environmentId={environmentId} people={people} />;
}

function OfferedDevice({
  environmentId,
  people,
}: {
  readonly environmentId: EnvironmentId;
  readonly people: MultiplayerPeople;
}) {
  const gt = useGT();
  const run = useMultiplayerAction(environmentId);
  const [handheld] = useState(() => isHandheld(readClientOs()));
  const [link, setLink] = useState<NewMemberLink | null>(null);
  const [open, setOpen] = useState(false);
  const title = handheld
    ? gt`Want to use the app or another device?`
    : gt`Want this on your phone?`;
  const accept = handheld ? gt`Add another device` : gt`Add your phone`;

  const makeLink = useEffectEvent(async () => {
    const action = { type: "device.link" } as const;
    const name = people.members.find((member) => member.id === people.me)?.name ?? "";
    const result = await run(action);
    const created = result && newMemberLink(people, name, action, result);
    if (!created) return;
    endOffer();
    setLink(created);
    setOpen(true);
  });

  const offering = link === null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps one toast up until the offer is taken or dismissed
  useEffect(() => {
    if (!offering) return;
    let active = true;
    let asked = false;
    const id = toastManager.add({
      type: "info",
      title,
      timeout: 0,
      actionProps: {
        children: accept,
        "aria-haspopup": "dialog",
        onClick: () => {
          if (!active || asked) return;
          asked = true;
          void makeLink().finally(() => {
            asked = false;
          });
        },
      },
      onClose: () => {
        if (active) endOffer();
      },
    });
    return () => {
      active = false;
      toastManager.close(id);
    };
  }, [offering, title, accept]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{accept}</DialogTitle>
          <DialogDescription>
            {handheld ? (
              <T>Use this link where you want to work.</T>
            ) : (
              <T>Point your phone's camera at this code.</T>
            )}
          </DialogDescription>
        </DialogHeader>
        {link === null ? null : (
          <DeviceLink
            environmentId={environmentId}
            link={link}
            used={isMemberLinkUsed(people, link)}
            handheld={handheld}
          />
        )}
        <DialogFooter>
          <Button onClick={() => setOpen(false)}>
            <T>Done</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function DeviceLink({
  environmentId,
  link,
  used,
  handheld,
}: {
  readonly environmentId: EnvironmentId;
  readonly link: NewMemberLink;
  readonly used: boolean;
  readonly handheld: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const ownSignIn = useOwnSignIn(environmentId);
  const pairingUrl = memberPairingUrl(window.location.origin, link.token);
  const url = sharedPairingUrl(pairingUrl);
  const appLink = commonsAppLink(pairingUrl, readClientOs());
  return (
    <DialogPanel>
      <div className="flex flex-col items-center gap-4">
        {used ? (
          <p role="status" className="text-sm">
            <T>Your other device is in.</T>
          </p>
        ) : (
          <MemberLinkCode
            url={url}
            scannable={!handheld}
            copyLabel={gt`Copy device link`}
            note={
              ownSignIn ? (
                m(SIGN_IN_WITH_INVITED_EMAIL)
              ) : isSignInLink(link.token) ? (
                <T>Sign in there with the email or key you were invited with.</T>
              ) : (
                <T>
                  It is only for you: it signs in as you. It works once and expires soon. You can
                  make another one in Settings, Sharing & access.
                </T>
              )
            }
          >
            {appLink === null ? null : (
              <Button variant="outline" render={<a href={appLink} rel="noreferrer" />}>
                <T>Open the app here</T>
              </Button>
            )}
          </MemberLinkCode>
        )}
      </div>
    </DialogPanel>
  );
}
