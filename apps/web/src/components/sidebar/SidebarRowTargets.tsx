import { resolveThreadProviderStack } from "@t3tools/client-runtime/state/models";
import { type ComponentProps } from "react";
import type { SidebarThreadSummary } from "../../types";
import { cn } from "~/lib/utils";
import { hasModKey, useModKeyHeld } from "~/shortcutModifierState";
import { SidebarGroup } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { type SidebarRowItemId, type SidebarRowLayout } from "./sidebarRowLayout";
import type { SidebarProviderEntry } from "./SidebarThreadRow";

export type SidebarRowPage = "project" | "provider" | "environment";
/** Holds the rows, whose parts show that they are clickable while ⌘/Ctrl is held. */
export function SidebarRowTargetsGroup(props: ComponentProps<typeof SidebarGroup>) {
  return <SidebarGroup {...props} data-row-targets={useModKeyHeld() || undefined} />;
}

/** A part of a row that opens its own page on ⌘/Ctrl-click. Any other click is the row's. */
export function RowPageTarget({
  onOpen,
  className,
  onClick,
  ...props
}: ComponentProps<"span"> & { readonly onOpen: (() => void) | undefined }) {
  return (
    <span
      {...props}
      className={cn(
        onOpen &&
          // The hit area reaches the neighboring items without moving them.
          "relative after:absolute after:-inset-x-1 after:-inset-y-0.5 after:rounded-sm empty:after:hidden in-data-row-targets:cursor-pointer in-data-row-targets:hover:text-foreground in-data-row-targets:hover:after:bg-foreground/10",
        className,
      )}
      onClick={(event) => {
        if (onOpen && hasModKey(event)) {
          event.preventDefault();
          event.stopPropagation();
          onOpen();
          return;
        }
        onClick?.(event);
      }}
    />
  );
}

/** An icon that opens its page. With a label, it names what the row does not write out. */
export function NamedIconTarget({
  label,
  children,
  ...target
}: ComponentProps<typeof RowPageTarget> & { readonly label: string | null }) {
  return label === null ? (
    <RowPageTarget {...target}>{children}</RowPageTarget>
  ) : (
    <SharedTooltipTrigger
      render={<RowPageTarget {...target} role="img" aria-label={label} />}
      side="top"
      label={label}
    >
      {children}
    </SharedTooltipTrigger>
  );
}

export function rowProviderNames(
  thread: SidebarThreadSummary,
  entries: ReadonlyMap<string, SidebarProviderEntry>,
) {
  const [providerName, ...earlierProviderNames] = resolveThreadProviderStack(thread)
    .map((instanceId) => entries.get(instanceId)?.displayName)
    .toReversed();
  const handedOffFrom = earlierProviderNames
    .filter((name) => name !== undefined && name !== providerName)
    .toReversed()
    .join(", ");

  return { providerName, handedOffFrom };
}
export function sidebarBadgeLayout(
  layout: SidebarRowLayout,
  card: boolean,
  hasStatusSlotControls: boolean,
) {
  // On a card's top line without text to shorten, badges give way when crowded, dropping whole
  // parts by wrapping: the issue (its key shortens first), a pull request with its number, then the
  // subagents. The shrink factors are far apart because losing even a fraction of a pixel wraps a
  // badge that still fits.
  const topLineShortens = layout.top.some(
    (token) =>
      token.id === "title" ||
      token.id === "projectName" ||
      ((token.id === "environment" || token.id === "branch") && token.form !== "compact"),
  );
  const givesWay = (id: SidebarRowItemId) =>
    card && !topLineShortens && layout.top.some((token) => token.id === id);
  const topSpacerIndex = layout.top.findIndex((token) => token.id === "spacer");
  const badgesTrailTopLine =
    topSpacerIndex !== -1 &&
    layout.top
      .slice(topSpacerIndex)
      .some(({ id }) => id === "subagents" || id === "pullRequest" || id === "issues");
  // Such badges must not move or give way under the pointer, so the row controls always have their
  // room. Badges a custom layout puts right of a spacer would show that room as a hole.
  const reservesControls = hasStatusSlotControls && card && !topLineShortens && !badgesTrailTopLine;
  return { givesWay, reservesControls, badgesTrailTopLine };
}
