import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useState } from "react";
import { useGT, useMessages } from "gt-react";
import { PERSONAL_TOOLS_NOTE } from "@t3tools/client-runtime/member-join";
import type { MemberLinkSource } from "@t3tools/client-runtime/state/member-links";
import { Checkbox } from "../ui/checkbox";
import { Label } from "../ui/label";
import { environmentAtAddressAtom } from "../../state/environmentAtAddress";
import { requestConfirmDialog } from "../../confirmDialog";
import { SharedEnvironmentNote } from "./SharedEnvironmentNote";

type Source = MemberLinkSource & { readonly local: boolean };
export function JoinOptions({
  host,
  sources,
  onChange,
  disabled,
  selected,
}: {
  host: string;
  sources: readonly Source[];
  onChange: (source: Source | null) => void;
  disabled?: boolean;
  selected?: Source | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const [choice, setChoice] = useState<Source | null>(() => sources.find((s) => s.local) ?? null);
  const active = selected === undefined ? choice : selected;
  const commons = AsyncResult.getOrElse(useAtomValue(environmentAtAddressAtom(host)), () => null);
  // Each device signs in there for itself.
  if (commons?.ownSignIn) return null;
  return (
    <div className="grid gap-2">
      {sources.map((source) => (
        <Label key={source.environmentId}>
          <Checkbox
            checked={active?.environmentId === source.environmentId}
            disabled={disabled}
            onCheckedChange={(checked) => {
              const next = checked ? source : null;
              setChoice(next);
              onChange(next);
            }}
          />
          {gt`Add my other devices through ${{ source: source.label }}`}
        </Label>
      ))}
      <p className="text-xs text-muted-foreground">{gt`Devices that can manage this computer can join as you. Agents need approval.`}</p>
      <p className="text-xs text-muted-foreground">{m(PERSONAL_TOOLS_NOTE)}</p>
    </div>
  );
}

export async function confirmCommonsLink(
  message: string,
  host: string,
  sources: readonly Source[],
) {
  let selected: Source | null = sources.find((source) => source.local) ?? null;
  const confirmed = await requestConfirmDialog(message, {
    details: (
      <div className="grid gap-4">
        <SharedEnvironmentNote joining />
        {sources.length > 0 ? (
          <JoinOptions
            host={host}
            sources={sources}
            onChange={(source) => {
              selected = source;
            }}
          />
        ) : null}
      </div>
    ),
  });
  return { confirmed, selected };
}
