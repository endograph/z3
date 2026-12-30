/** What the Share windows of a thread and of a commons are made of. */
import { T, useGT } from "gt-react";
import { type ReactNode, useId } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { MemberAvatar } from "./MemberAvatar";

export function ShareSection({
  title,
  children,
}: {
  readonly title: ReactNode;
  readonly children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h3 id={id} className="text-sm font-medium text-foreground">
        {title}
      </h3>
      {children}
    </section>
  );
}

export const PeopleList = ({ children }: { readonly children: ReactNode }) => (
  <ul className="flex flex-col gap-3">{children}</ul>
);

/** One person, or a link that lets someone in. `children` are what goes below the row. */
export function PersonRow({
  name,
  email,
  isMe = false,
  status,
  actions,
  children,
}: {
  readonly name: string;
  readonly email?: string | undefined;
  readonly isMe?: boolean;
  readonly status: ReactNode;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  return (
    <li className="flex flex-col gap-2">
      <div className="flex min-h-9 items-center gap-2.5">
        <MemberAvatar member={{ name }} className="size-7 text-xs" />
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 items-baseline gap-2 text-sm">
            <bdi className="truncate font-medium">{name}</bdi>
            {isMe ? (
              <span className="shrink-0 text-muted-foreground">
                {gt({ context: "marks yourself in a list of people" })`You`}
              </span>
            ) : null}
          </p>
          <p className="text-xs text-muted-foreground">
            {email === undefined ? null : (
              <>
                <bdi data-broadcast-private className="wrap-anywhere">
                  {email}
                </bdi>
                {" · "}
              </>
            )}
            {status}
          </p>
        </div>
        {actions}
      </div>
      {children}
    </li>
  );
}

export const ShareWarning = ({ children }: { readonly children: ReactNode }) => (
  <Alert variant="warning">
    <AlertDescription>{children}</AlertDescription>
  </Alert>
);

export function LinkField({ label, url }: { readonly label: string; readonly url: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <div className="flex items-center gap-2">
      <Input
        data-broadcast-field
        readOnly
        size="sm"
        font="mono"
        aria-label={label}
        value={url}
        onFocus={(event) => event.currentTarget.select()}
      />
      <Button size="sm" variant="outline" onClick={() => copyToClipboard(url)}>
        {isCopied ? gt`Copied` : gt({ context: "verb, copy a link" })`Copy`}
      </Button>
    </div>
  );
}

/** Only while nothing but this computer can reach the environment. */
export const LocalOnly = () => (
  <ShareWarning>
    <T>
      This link opens on this computer only. To let others in, turn on network access or T3 Connect
      in Settings, under Environments.
    </T>
  </ShareWarning>
);
