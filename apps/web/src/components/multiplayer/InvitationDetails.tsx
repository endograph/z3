import type { JoinInvitation } from "@t3tools/contracts/multiplayer";
import { T, useGT, Var } from "gt-react";

/** What joining means, before anyone does. */
export function InvitationDetails({ invitation }: { readonly invitation: JoinInvitation }) {
  const gt = useGT();
  return (
    <div className="space-y-4 text-sm" data-invitation>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5">
        <dt className="text-muted-foreground">
          <T>Environment</T>
        </dt>
        <dd className="truncate">{invitation.environment}</dd>
        <dt className="text-muted-foreground">
          <T>Owner</T>
        </dt>
        <dd className="truncate">{invitation.owner}</dd>
        <dt className="text-muted-foreground">
          <T>You join as</T>
        </dt>
        <dd className="truncate">{invitation.name}</dd>
      </dl>
      <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
        <li>
          <T>You see every project and conversation here, and everyone here sees yours.</T>
        </li>
        <li>
          <T>
            You work in the same files. Your agents, logins, approvals and terminals stay your own.
          </T>
        </li>
        <li>
          <T>
            Anyone here can stop a running agent. <Var>{invitation.owner}</Var> can remove you, and
            what you wrote stays.
          </T>
        </li>
      </ul>
      {invitation.instructions === "" ? null : (
        <section aria-label={gt`Instructions for agents here`}>
          <h2 className="font-medium">
            <T>Instructions for agents here</T>
          </h2>
          <p className="mt-1 max-h-48 overflow-y-auto rounded-md bg-muted/50 p-2.5 whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
            {invitation.instructions}
          </p>
        </section>
      )}
      {invitation.requiresApproval ? (
        <p className="text-muted-foreground">
          <T>
            <Var>{invitation.owner}</Var> approves this device before you get in.
          </T>
        </p>
      ) : null}
    </div>
  );
}
