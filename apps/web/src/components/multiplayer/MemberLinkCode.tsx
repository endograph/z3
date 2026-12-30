import { isSignInLink, type NewMemberLink } from "@t3tools/client-runtime/member-people";
import { T, useGT } from "gt-react";
import type { ReactNode } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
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
import { QRCodeSvg } from "../ui/qr-code";

/** A link into a commons, to scan or to copy. */
export function MemberLinkCode({
  url,
  scannable = true,
  copyLabel,
  children,
  note,
}: {
  readonly url: string;
  readonly scannable?: boolean;
  /** Names what the link does: a plain "Copy link" is one that lets nobody in. */
  readonly copyLabel: string;
  readonly children?: ReactNode;
  readonly note: ReactNode;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <>
      {scannable ? (
        <QRCodeSvg
          value={url}
          size={176}
          marginSize={2}
          level="M"
          title={gt`Code with your link`}
        />
      ) : null}
      <div className="flex flex-wrap justify-center gap-2">
        {children}
        <Button variant="outline" onClick={() => copyToClipboard(url)}>
          {isCopied ? gt`Copied` : copyLabel}
        </Button>
      </div>
      <p className="text-center text-xs text-muted-foreground">{note}</p>
    </>
  );
}

export function MemberLinkDialog({
  link,
  url,
  mine,
  open,
  onOpenChange,
}: {
  readonly link: NewMemberLink;
  readonly url: string;
  readonly mine: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{mine ? gt`Add a device` : gt`Link for ${{ name: link.name }}`}</DialogTitle>
          <DialogDescription>
            {mine ? (
              <T>Point your phone's camera at this code.</T>
            ) : (
              <T>Let them scan this code, or send them the link.</T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col items-center gap-4">
            <MemberLinkCode
              url={url}
              copyLabel={mine ? gt`Copy device link` : gt`Copy invitation link`}
              note={
                isSignInLink(link.token) ? (
                  <T>Sign in with the invited email or public key.</T>
                ) : mine ? (
                  <T>It is only for you: it signs in as you. It works once and expires soon.</T>
                ) : (
                  <T>It pairs one device, once. Send it to that person only.</T>
                )
              }
            />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)}>
            <T>Done</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
