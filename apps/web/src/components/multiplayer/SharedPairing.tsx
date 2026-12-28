import { isMemberPairingUrl } from "@t3tools/client-runtime/member-link";
import { buildPairingAppLink } from "@t3tools/shared/remote";
import { T, useGT } from "gt-react";
import { type ReactNode, useState } from "react";

import { Button } from "../ui/button";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";
import { SharedEnvironmentNote } from "./SharedEnvironmentNote";

/**
 * A link into a shared environment waits here until its person says where to use it, since pairing
 * uses it up. Every other pairing link goes straight on.
 */
export function SharedPairing({ children }: { readonly children: ReactNode }) {
  const gt = useGT();
  const [link] = useState(() => window.location.href);
  const [inBrowser, setInBrowser] = useState(() => !isMemberPairingUrl(link));
  if (inBrowser) return children;
  return (
    <StandalonePage>
      <StandalonePageHeader
        title={gt`Work here with other people`}
        description={<T>This link lets one of your devices into a shared environment.</T>}
      />
      <div className="mt-4">
        <SharedEnvironmentNote />
      </div>
      <div className="mt-6 flex flex-wrap gap-2">
        <Button
          render={
            <a href={buildPairingAppLink(link).replace(/^t3code:/, "z3:")} rel="noreferrer" />
          }
        >
          {gt`Open in ${{ app: "Z3" }}`}
        </Button>
        <Button variant="outline" onClick={() => setInBrowser(true)}>
          <T>Continue in browser</T>
        </Button>
      </div>
    </StandalonePage>
  );
}
