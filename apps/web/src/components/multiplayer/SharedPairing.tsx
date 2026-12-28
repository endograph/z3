import { isEnrollmentCode } from "@t3tools/client-runtime/member-enrollment";
import { getPairingTokenFromUrl } from "@t3tools/shared/remote";
import { browserEnroll, browserReturn, memberDevice } from "../../cloud/memberDevice";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { isMemberPairingUrl } from "@t3tools/client-runtime/member-link";
import { buildPairingAppLink } from "@t3tools/shared/remote";
import { T, useGT } from "gt-react";
import { type ReactNode, useState } from "react";

import { Button } from "../ui/button";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";
import { SharedEnvironmentNote } from "./SharedEnvironmentNote";

/**
 * A link into a commons waits here until its person says where to use it, since pairing
 * uses it up. Every other pairing link goes straight on.
 */
export function SharedPairing({ children }: { readonly children: ReactNode }) {
  const gt = useGT();
  const [link] = useState(() => window.location.href);
  const [resume] = useState(browserReturn);
  const code = resume?.code ?? getPairingTokenFromUrl(new URL(link)) ?? "";
  const [inBrowser, setInBrowser] = useState(() => !resume && !isMemberPairingUrl(link));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const join = () => {
    if (!isEnrollmentCode(code)) return setInBrowser(true);
    setBusy(true);
    void browserEnroll(code, resume).catch(() => {
      setBusy(false);
      setFailed(true);
    });
  };
  if (inBrowser) return children;
  return (
    <StandalonePage>
      <StandalonePageHeader
        title={gt`Work here with other people`}
        description={<T>This link lets one of your devices into a commons.</T>}
      />
      <div className="mt-4">
        <SharedEnvironmentNote />
      </div>
      <div className="mt-6 flex flex-wrap gap-2">
        {!resume && (
          <Button
            render={
              <a href={buildPairingAppLink(link).replace(/^t3code:/, "z3:")} rel="noreferrer" />
            }
          >
            {gt`Open in ${{ app: "Z3" }}`}
          </Button>
        )}
        <Button variant="outline" disabled={busy} onClick={join}>
          <T>Continue in browser</T>
        </Button>
        {isEnrollmentCode(code) && window.isSecureContext && (
          <Button
            variant="ghost-muted"
            onClick={() =>
              void memberDevice()
                .identity()
                .then((key) => copyToClipboard(key.id))
                .catch(() => setFailed(true))
            }
          >
            {isCopied ? gt`Copied` : gt`Copy my public key`}
          </Button>
        )}
      </div>
      {failed && (
        <p role="alert">
          <T>Could not verify your invitation. Check the email and public key with the owner.</T>
        </p>
      )}
    </StandalonePage>
  );
}
