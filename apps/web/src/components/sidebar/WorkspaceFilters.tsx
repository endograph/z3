import { useAtomValue } from "@effect/atom-react";
import {
  activeFilter,
  addFilterGroup,
  editableGroups,
  filterChoices,
  workspaceSaveState,
  type ThreadListFilters,
} from "@t3tools/client-runtime/state/thread-workspaces";
import { useGT } from "gt-react";
import { ChevronDownIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { useProjects } from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { sharedEnvironmentsAtom } from "../../state/multiplayer";
import { ProjectOfflineLabel } from "../ProjectEnvironmentBadge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Menu, MenuTrigger, MenuPopup, MenuCheckboxItem, MenuSearchInput } from "../ui/menu";

function FilterField({
  label,
  row,
  change,
}: {
  label: string;
  row: ReturnType<typeof workspaceSaveState>["sections"][number]["rows"][number];
  change: (id: string) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const items = row.items.filter((item) =>
    item.title.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <div className="grid grid-cols-[7rem_minmax(0,1fr)] items-center gap-2">
      <span className="text-sm text-muted-foreground">{label}</span>
      <Menu
        onOpenChange={(open) => {
          if (!open) setQuery("");
        }}
      >
        <MenuTrigger render={<Button variant="outline" size="sm" aria-label={label} />}>
          <span dir="auto" className="flex-1 truncate text-start">
            {row.value}
          </span>
          <ChevronDownIcon aria-hidden />
        </MenuTrigger>
        <MenuPopup align="start" className="w-[min(21rem,var(--available-width))]">
          {row.items.length > 8 ? (
            <MenuSearchInput
              aria-label={gt`Search`}
              placeholder={gt`Search`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          ) : null}
          {items.map((item) => (
            <MenuCheckboxItem
              key={item.id}
              checked={item.on}
              closeOnClick={false}
              onCheckedChange={() => change(item.id)}
            >
              <span className="flex min-w-0 items-center gap-2">
                <span dir="auto" className="truncate">
                  {item.title}
                </span>
                {item.offline ? <ProjectOfflineLabel /> : null}
              </span>
            </MenuCheckboxItem>
          ))}
          {!items.length ? (
            <div className="p-2 text-sm text-muted-foreground">{gt`No results`}</div>
          ) : null}
        </MenuPopup>
      </Menu>
    </div>
  );
}

export function WorkspaceFilters({
  list,
  onApply,
  onClose,
}: {
  list: ThreadListFilters;
  onApply: (list: ThreadListFilters) => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const [groups, setGroups] = useState(() => editableGroups(activeFilter(list)));
  const choices = filterChoices(
    useEnvironmentIdentities(),
    useProjects(),
    useAtomValue(sharedEnvironmentsAtom),
  );
  const { sections, apply } = workspaceSaveState(list, groups, null, choices, {
    me: gt`Me`,
    everyone: gt`Everyone`,
    allProjects: gt`All projects`,
    allEnvironments: gt`All environments`,
  });
  const labels = [gt`Users`, gt`Environments`, gt`Projects`] as const;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt`Custom filters`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {sections.map((section, index) => (
            <div key={section.key}>
              {index > 0 ? (
                <div className="flex items-center gap-3 py-2 text-xs text-muted-foreground">
                  <div className="h-px flex-1 bg-border" />
                  {gt`OR`}
                  <div className="h-px flex-1 bg-border" />
                </div>
              ) : null}
              <div className="flex flex-col gap-2">
                {section.rows.map((row, i) => (
                  <FilterField
                    key={labels[i]}
                    label={labels[i]!}
                    row={row}
                    change={(id) => setGroups(row.select(id))}
                  />
                ))}
                {sections.length > 1 ? (
                  <div className="flex justify-end">
                    <Button variant="ghost" size="xs" onClick={() => setGroups(section.remove)}>
                      <XIcon />
                      {gt`Remove group`}
                    </Button>
                  </div>
                ) : null}
              </div>
            </div>
          ))}
          <div className="mt-3">
            <Button variant="ghost" size="sm" onClick={() => setGroups(addFilterGroup)}>
              <PlusIcon />
              {gt`Add OR group`}
            </Button>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setGroups(editableGroups())}>{gt`Reset`}</Button>
          <div className="flex-1" />
          <Button variant="outline" onClick={onClose}>{gt`Cancel`}</Button>
          <Button
            onClick={() => {
              onApply(apply());
              onClose();
            }}
          >{gt`Apply`}</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
