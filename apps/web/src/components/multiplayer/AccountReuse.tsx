import type { AssignedAccount, MultiplayerPeople } from "@t3tools/contracts/multiplayer";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Alert, AlertDescription } from "../ui/alert";
import { Checkbox } from "../ui/checkbox";

/** Accounts nobody has now, but someone had. */
export const accountsUsedBefore = (
  people: Pick<MultiplayerPeople, "accounts" | "members" | "servicesUser">,
) =>
  people.accounts.filter(
    ({ osUser }) =>
      osUser !== people.servicesUser &&
      !people.members.some((member) => !member.removed && member.osUser === osUser),
  );

/**
 * Whether the Linux accounts about to be given out still hold what someone left in them. The
 * answer counts only for the accounts and people it was given for.
 */
export function useAccountReuse(
  assigned: ReadonlyArray<AssignedAccount>,
  requested: ReadonlyArray<string>,
) {
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const reused = assigned.filter((account) => requested.includes(account.osUser));
  const key = JSON.stringify(reused);
  const accepted = reused.length > 0 && confirmed === key;
  return {
    reused,
    accepted,
    setAccepted: (accept: boolean) => setConfirmed(accept ? key : null),
    /** The form waits for an answer. */
    undecided: reused.length > 0 && !accepted,
    input: accepted ? { reuseAccounts: reused.map((account) => account.osUser) } : {},
  };
}

export function AccountReuseWarning({
  reuse,
  disabled,
}: {
  readonly reuse: ReturnType<typeof useAccountReuse>;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  if (reuse.reused.length === 0) return null;
  return (
    <Alert variant="warning" size="compact" data-account-reuse>
      <AlertDescription>
        {reuse.reused.map(({ osUser, name }) => (
          <p key={osUser}>
            {name === null
              ? gt`The Linux account ${{ account: osUser }} was used for shared services. Its files and logins are still there.`
              : gt`The Linux account ${{ account: osUser }} was ${{ name }}'s. Their files and logins, such as Claude, Codex and GitHub, are still there.`}
          </p>
        ))}
        <p>
          <T>Whoever gets it next works with them. Use a new account for anyone else.</T>
        </p>
        <label className="flex cursor-pointer items-start gap-2 text-foreground has-data-disabled:cursor-default">
          <Checkbox
            checked={reuse.accepted}
            disabled={disabled}
            onCheckedChange={(checked) => reuse.setAccepted(checked)}
          />
          <T>Give it out again as it is</T>
        </label>
      </AlertDescription>
    </Alert>
  );
}
