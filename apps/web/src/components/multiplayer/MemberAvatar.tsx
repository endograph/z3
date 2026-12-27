import type { Member } from "@t3tools/contracts/multiplayer";
import { cn } from "~/lib/utils";

export function MemberAvatar({
  member,
  className,
}: {
  readonly member: Pick<Member, "name">;
  readonly className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-5 shrink-0 select-none items-center justify-center rounded-full bg-guest-surface text-2xs font-medium text-guest-foreground ring-1 ring-background",
        className,
      )}
    >
      {[...member.name][0]?.toUpperCase()}
    </span>
  );
}
