import { cn } from "../lib/utils";

/** Neon on any background, so it needs no dark tile. `small` has shorter tails and thicker lines. */
export function Z3Mark(props: {
  readonly small?: boolean;
  readonly className?: string | undefined;
  readonly alt?: string;
}) {
  return (
    <img
      src={props.small ? "/z3-mark-small.svg" : "/z3-mark.svg"}
      alt={props.alt ?? ""}
      draggable={false}
      // Rows dim their one-color icons, which would turn this one gray.
      className={cn(
        "object-contain",
        props.className,
        "opacity-100 brightness-100 light:brightness-100",
      )}
    />
  );
}
