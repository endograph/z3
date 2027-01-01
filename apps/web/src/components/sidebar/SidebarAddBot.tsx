import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { sidebarBotsThreadKey } from "~/sidebarBots";
import { readThreadShell, useQuietThreadShells } from "~/state/entities";
import { useConnectedEnvironmentIds, useEnvironmentLabel } from "~/state/environments";
import { readCanOperateThread, readIsSomeoneElses, useMyThreads } from "~/state/multiplayer";
import { ThreadLinkPicker } from "../ThreadLinkPicker";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

/** Picks a thread to make a bot. Its button stands where the bots go until this person has one. */
export function SidebarAddBot(props: {
  readonly botThreadKeys: ReadonlySet<string>;
  readonly showsButton: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onAdd: (thread: EnvironmentThreadShell) => void;
}) {
  const connected = useConnectedEnvironmentIds();
  const own = useMyThreads(useQuietThreadShells());
  const isBot = (thread: EnvironmentThreadShell) =>
    props.botThreadKeys.has(sidebarBotsThreadKey(thread));
  const environments = connected.filter((id) => own.some((thread) => thread.environmentId === id));
  if (environments.length === 0) return null;
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.showsButton && !own.some(isBot) ? (
        <DialogTrigger
          render={
            <button
              type="button"
              data-sidebar-row="bots:add"
              className="mx-0.5 mb-1 flex h-8 w-[calc(100%-4px)] cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
            />
          }
        >
          <PlusIcon aria-hidden className="size-3.5 shrink-0" />
          <T>Add a bot</T>
        </DialogTrigger>
      ) : null}
      <DialogPopup className="max-w-md">
        <AddBotPicker
          environments={environments}
          isBot={isBot}
          onPick={(thread) => {
            props.onOpenChange(false);
            props.onAdd(thread);
          }}
        />
      </DialogPopup>
    </Dialog>
  );
}

function AddBotPicker(props: {
  readonly environments: ReadonlyArray<EnvironmentId>;
  readonly isBot: (thread: EnvironmentThreadShell) => boolean;
  readonly onPick: (thread: EnvironmentThreadShell) => void;
}) {
  const gt = useGT();
  const [chosen, setChosen] = useState<EnvironmentId | null>(null);
  const place =
    chosen !== null && props.environments.includes(chosen) ? chosen : props.environments[0]!;
  const placeLabel = useEnvironmentLabel(place);
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Add a bot</T>
        </DialogTitle>
        <DialogDescription>
          <T>Bots get an avatar and are pinned to the top for easy access.</T>
        </DialogDescription>
        {props.environments.length > 1 ? (
          <Select
            value={place}
            onValueChange={(next) => {
              if (next !== null) setChosen(next);
            }}
          >
            <SelectTrigger size="sm" className="mt-2" aria-label={gt`Environment`}>
              <SelectValue>{placeLabel}</SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              {props.environments.map((id) => (
                <SelectItem key={id} value={id}>
                  <EnvironmentName environmentId={id} />
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : null}
      </DialogHeader>
      <ThreadLinkPicker
        key={place}
        environmentId={place}
        pending={false}
        canPick={(thread) => {
          const ref = scopeThreadRef(thread.environmentId, thread.id);
          return !props.isBot(thread) && !readIsSomeoneElses(ref) && readCanOperateThread(ref);
        }}
        isLinked={() => false}
        onSelect={(threadId) => {
          const thread = readThreadShell(scopeThreadRef(place, threadId));
          if (thread) props.onPick(thread);
        }}
      />
    </>
  );
}

const EnvironmentName = ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
  useEnvironmentLabel(environmentId);
