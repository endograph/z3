import { commonsThreadScope } from "@t3tools/client-runtime/member-join";
import { useCommonsLabel } from "~/state/environments";
import { useAtomValue } from "@effect/atom-react";
import type { FollowDirection } from "@t3tools/client-runtime/state/follows";
import { memberThreadOf, otherMemberOf } from "@t3tools/client-runtime/state/multiplayer";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { DialogWindow } from "../DialogWindow";
import { ThreadLinkPicker } from "../ThreadLinkPicker";
import { newThreadId } from "~/lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "~/providerInstances";
import { useProjects, useThreadShell, useVisibleThreadShells } from "~/state/entities";
import {
  readEnvironmentProviders,
  useEnvironment,
  useEnvironmentLabel,
} from "~/state/environments";
import { useMultiplayer, useMyThreads, useIsSomeoneElses } from "~/state/multiplayer";
import {
  followThreadDialog,
  readFollowNeedsAcceptance,
  useFollowCommands,
  useFollowEnvironments,
  useFollowsAct,
  useThreadFollows,
} from "~/state/threadFollows";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { AcceptFollowDialog } from "./AcceptFollowDialog";

export function FollowThreadDialogHost() {
  const request = useAtomValue(followThreadDialog.atom);
  if (request === null) return null;
  const close = () => followThreadDialog.close(request);
  return (
    <DialogWindow key={request.id} onWindowClosed={close}>
      <FollowThreadDialog threadRef={request.threadRef} onClose={close} />
    </DialogWindow>
  );
}

/** The other end of the new follow: a thread, or a project to start one in. */
type Choice = Pick<ScopedThreadRef, "threadId"> | { readonly project: EnvironmentProject };

function FollowThreadDialog({
  threadRef,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId, threadId } = threadRef;
  const m = useMessages();
  const commonsLabel = useCommonsLabel(environmentId);
  const isOthers = useIsSomeoneElses(threadRef);
  const title = useThreadShell(threadRef)?.title || gt`Untitled thread`;
  const rows = useThreadFollows(threadRef);
  const canFollow = useFollowEnvironments(threadRef, "follows");
  const canBeFollowedFrom = useFollowEnvironments(threadRef, "followed");
  // Only its person decides what a thread follows, so someone else's can just be followed.
  const picksDirection = !isOthers && canFollow.length > 0;
  const [chosenDirection, setDirection] = useState<FollowDirection>("follows");
  const direction = picksDirection ? chosenDirection : "followed";
  const environments = direction === "follows" ? canFollow : canBeFollowedFrom;
  const [chosenEnvironment, setEnvironment] = useState<EnvironmentId | null>(null);
  // Someone else's thread is mostly followed from where this person works.
  const own = useMyThreads(useVisibleThreadShells());
  const place =
    chosenEnvironment !== null && environments.includes(chosenEnvironment)
      ? chosenEnvironment
      : (environments.find((id) => isOthers && own.some((thread) => thread.environmentId === id)) ??
        environments[0]);
  const placeState = useMultiplayer(place ?? null);
  const [followerPlace, sourcePlace] =
    direction === "follows" ? [environmentId, place] : [place, environmentId];
  const commands = useFollowCommands(followerPlace ?? environmentId);
  const createThread = useAtomCommand(threadEnvironment.create);
  const follower = useEnvironment(followerPlace ?? null)?.serverConfig;
  const canAct = useFollowsAct(followerPlace ?? environmentId);
  const [chosenAct, setAct] = useState(false);
  const act = canAct && chosenAct;
  const [pending, setPending] = useState(false);
  const [toAccept, setToAccept] = useState<Choice | null>(null);
  const [placeLabel, sourceLabel] = [
    useEnvironmentLabel(place ?? null),
    useEnvironmentLabel(sourcePlace ?? null),
  ];
  const pickedTitle = useThreadShell(
    toAccept !== null && "threadId" in toAccept && place !== undefined
      ? { environmentId: place, threadId: toAccept.threadId }
      : null,
  )?.title;

  const follow = async (choice: Choice, accept: boolean): Promise<boolean> => {
    if (followerPlace === undefined || sourcePlace === undefined) return false;
    let other = "threadId" in choice ? choice.threadId : undefined;
    if ("project" in choice) {
      const { project } = choice;
      const settings = follower?.settings;
      const providers = readEnvironmentProviders(followerPlace);
      const defaults = settings && resolveProjectSettings(settings, project.id, project).settings;
      const modelSelection =
        defaults?.defaultModelSelection ??
        (providers && settings
          ? resolveProjectDefaultProviderModelSelection(providers, settings, project.id)
          : null);
      if (!defaults || !modelSelection) return false;
      const created = newThreadId();
      const result = await createThread({
        environmentId: followerPlace,
        input: {
          threadId: created,
          projectId: project.id,
          title,
          modelSelection,
          runtimeMode: defaults.defaultRuntimeMode,
        },
      });
      if (result._tag === "Failure") return false;
      other = created;
    }
    if (other === undefined) return false;
    const done = await commands.set({
      ...(direction === "follows"
        ? { threadId, sourceThreadId: other }
        : { threadId: other, sourceThreadId: threadId }),
      ...(sourcePlace === followerPlace ? {} : { sourceEnvironmentId: sourcePlace }),
      following: true,
      act,
      ...(accept ? { accept: true } : {}),
    });
    if (done && "project" in choice) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams({ environmentId: followerPlace, threadId: other }),
      });
    }
    return done;
  };
  const pick = async (choice: Choice) => {
    if (
      followerPlace !== undefined &&
      sourcePlace !== undefined &&
      readFollowNeedsAcceptance(sourcePlace, followerPlace)
    ) {
      setToAccept(choice);
      return;
    }
    setPending(true);
    const done = await follow(choice, false);
    setPending(false);
    if (done) onClose();
  };

  if (toAccept !== null && followerPlace !== undefined) {
    return (
      <AcceptFollowDialog
        source={sourceLabel ?? gt`this environment`}
        follower={followerPlace}
        title={direction === "follows" ? pickedTitle || gt`Untitled thread` : title}
        act={act}
        onAccept={() => follow(toAccept, true)}
        onClose={onClose}
      />
    );
  }
  const linked = new Set(
    (direction === "follows" ? rows?.follows : rows?.followedBy)?.flatMap(({ other }) =>
      other.environmentId === place ? [other.threadId] : [],
    ),
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {picksDirection ? (
              <T>Follow a thread</T>
            ) : (
              <T>
                Follow “<Var>{title}</Var>”
              </T>
            )}
          </DialogTitle>
          <DialogDescription>
            {direction === "follows" ? (
              <T>
                This thread’s agent reads what is asked and answered in the thread you pick, the
                next time it works.
              </T>
            ) : (
              <T>
                The agent of the thread you pick reads what is asked and answered here, the next
                time it works.
              </T>
            )}
          </DialogDescription>
          {picksDirection ? (
            <ToggleGroup
              aria-label={gt`Which thread follows`}
              className="mt-2 w-full *:flex-1"
              value={[direction]}
              onValueChange={([next]) => {
                if (next === "follows" || next === "followed") setDirection(next);
              }}
            >
              <Toggle value="follows">
                <T>This thread follows</T>
              </Toggle>
              <Toggle value="followed">
                <T>This thread is followed by</T>
              </Toggle>
            </ToggleGroup>
          ) : null}
          {direction === "follows" && commonsLabel ? (
            <p className="text-xs text-muted-foreground">{m(commonsThreadScope(commonsLabel))}</p>
          ) : null}
          {place !== undefined && environments.length > 1 ? (
            <Select
              value={place}
              onValueChange={(next) => {
                if (next !== null) setEnvironment(next);
              }}
            >
              <SelectTrigger size="sm" className="mt-2" aria-label={gt`Environment`}>
                <SelectValue>{placeLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup alignItemWithTrigger={false}>
                {environments.map((id) => (
                  <SelectItem key={id} value={id}>
                    <EnvironmentName environmentId={id} />
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          {place === undefined || !canAct ? null : (
            <label className="mt-3 flex items-center justify-between gap-4">
              <span className="flex min-w-0 flex-col">
                <span className="text-sm">
                  <T>Start work on news</T>
                </span>
                <span className="text-xs text-muted-foreground">
                  <T>News starts work by itself, within a daily budget.</T>
                </span>
              </span>
              <Switch size="sm" checked={act} onCheckedChange={setAct} />
            </label>
          )}
        </DialogHeader>
        {place === undefined ? (
          <p className="px-6 pb-6 text-sm text-muted-foreground">
            <T>
              No environment connected here is linked to this one. Link them in Settings, under
              Environments, to follow this thread from there.
            </T>
          </p>
        ) : (
          <>
            <ThreadLinkPicker
              key={`${direction}:${place}`}
              environmentId={place}
              pending={pending}
              linkedLabel={gt({
                context: "marks a thread that is followed already",
              })`Following`}
              canPick={(thread) =>
                (thread.id !== threadId || place !== environmentId) &&
                (direction === "follows" ||
                  placeState === null ||
                  memberThreadOf(placeState, thread.id).memberId === placeState.people.me)
              }
              personOf={(thread) => otherMemberOf(placeState, thread.id)?.name}
              isLinked={(thread) => linked.has(thread.id)}
              onSelect={(other) => void pick({ threadId: other })}
            />
            {direction === "followed" ? (
              <NewFollower
                environmentId={place}
                disabled={pending}
                onPick={(project) => void pick({ project })}
              />
            ) : null}
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}

const EnvironmentName = ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
  useEnvironmentLabel(environmentId);

/** Starts a thread that follows, in a project of the chosen environment. */
function NewFollower({
  environmentId,
  disabled,
  onPick,
}: {
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly onPick: (project: EnvironmentProject) => void;
}) {
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const [only] = projects;
  if (only === undefined) return null;
  const label = (
    <>
      <PlusIcon aria-hidden />
      <T>New thread that follows it</T>
    </>
  );
  return (
    <div className="border-t p-2">
      {projects.length === 1 ? (
        <Button
          size="sm"
          variant="ghost"
          className="w-full justify-start"
          disabled={disabled}
          onClick={() => onPick(only)}
        >
          {label}
        </Button>
      ) : (
        <Menu>
          <MenuTrigger
            disabled={disabled}
            render={<Button size="sm" variant="ghost" className="w-full justify-start" />}
          >
            {label}
          </MenuTrigger>
          <MenuPopup align="start">
            {projects.map((project) => (
              <MenuItem key={project.id} onClick={() => onPick(project)}>
                <span dir="auto" className="min-w-0 truncate">
                  {project.title}
                </span>
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      )}
    </div>
  );
}
