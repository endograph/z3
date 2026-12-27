import { useAtomValue } from "@effect/atom-react";
import { memberOf } from "@t3tools/client-runtime/state/multiplayer";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { SharedService } from "@t3tools/contracts/multiplayer";
import type { ProjectScript } from "@t3tools/contracts/project";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react";
import { ServerIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useMultiplayer } from "~/state/multiplayer";
import { multiplayerEnvironment } from "~/state/threads";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { useMultiplayerAction } from "./useMultiplayerAction";

/** Commands that run for everyone in the project, whoever started them. */
export function SharedServicesControl({
  threadRef,
  projectId,
  scripts,
}: {
  /** The conversation whose checkout a new one runs in. */
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly scripts: ReadonlyArray<ProjectScript>;
}) {
  const gt = useGT();
  const state = useMultiplayer(threadRef.environmentId);
  const run = useMultiplayerAction(threadRef.environmentId);
  const [command, setCommand] = useState("");
  const [busy, setBusy] = useState(false);
  if (state === null) return null;
  const services = state.people.services.filter((service) => service.projectId === projectId);
  const running = services.filter((service) => service.status === "running").length;
  const start = async (what: { readonly scriptId: string } | { readonly command: string }) => {
    setBusy(true);
    const started = await run({ type: "service.start", threadId: threadRef.threadId, run: what });
    setBusy(false);
    return started !== null;
  };
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            size="xs"
            variant="ghost-muted"
            aria-label={gt`Shared services, ${{ running }} running`}
          />
        }
      >
        <ServerIcon aria-hidden />
        {running > 0 ? <span className="tabular-nums">{running}</span> : null}
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-96">
        <PopoverTitle>
          <T>Shared services</T>
        </PopoverTitle>
        <p className="mt-1 text-xs text-muted-foreground">
          <T>
            One copy runs for everyone, under the project's own account. Anyone here can start or
            stop it.
          </T>
        </p>
        {services.length === 0 ? null : (
          <ul className="mt-3 flex flex-col gap-3">
            {services.map((service) => (
              <ServiceRow
                key={service.id}
                environmentId={threadRef.environmentId}
                service={service}
                startedBy={memberOf(state, service.startedBy)?.name ?? gt`someone`}
              />
            ))}
          </ul>
        )}
        <div className="mt-3 flex flex-col gap-2 border-t border-border/60 pt-3">
          <p className="text-xs text-muted-foreground">
            <T>Start in this conversation's folder</T>
          </p>
          {scripts.length === 0 ? null : (
            <div className="flex flex-wrap gap-1.5">
              {scripts.map((script) => (
                <Button
                  key={script.id}
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void start({ scriptId: script.id })}
                >
                  {script.name}
                </Button>
              ))}
            </div>
          )}
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void start({ command: command.trim() }).then((started) => {
                if (started) setCommand("");
              });
            }}
          >
            <Input
              size="sm"
              font="mono"
              aria-label={gt`Command to run for everyone`}
              placeholder={gt`Or type a command`}
              value={command}
              onChange={(event) => setCommand(event.currentTarget.value)}
            />
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={busy || command.trim() === ""}
            >
              {gt({ context: "verb, start a shared service" })`Start`}
            </Button>
          </form>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function ServiceRow({
  environmentId,
  service,
  startedBy,
}: {
  readonly environmentId: EnvironmentId;
  readonly service: SharedService;
  readonly startedBy: string;
}) {
  const gt = useGT();
  const run = useMultiplayerAction(environmentId);
  const [busy, setBusy] = useState(false);
  const running = service.status === "running";
  const [showsOutput, setShowsOutput] = useState(running);
  const during = async (action: Promise<unknown>) => {
    setBusy(true);
    await action;
    setBusy(false);
  };
  return (
    <li className="flex flex-col gap-1.5" data-service={service.id}>
      <div className="flex items-center gap-2">
        <span
          aria-hidden
          className={cn(
            "size-2 shrink-0 rounded-full",
            running
              ? "bg-success"
              : service.exitCode !== null && service.exitCode !== 0
                ? "bg-destructive"
                : "bg-muted-foreground/40",
          )}
        />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{service.name}</p>
          <p className="truncate text-xs text-muted-foreground">
            {running
              ? gt`Running, started by ${{ name: startedBy }}`
              : service.exitCode === null
                ? gt`Stopped`
                : gt`Ended with code ${{ code: service.exitCode }}`}
          </p>
          <p
            dir="ltr"
            className="font-mono text-2xs text-muted-foreground [overflow-wrap:anywhere]"
          >
            {service.cwd}
          </p>
        </div>
        {running ? (
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => void during(run({ type: "service.stop", serviceId: service.id }))}
          >
            {gt({ context: "verb, stop a shared service" })`Stop`}
          </Button>
        ) : (
          <>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={busy}
              onClick={() => void during(run({ type: "service.dismiss", serviceId: service.id }))}
            >
              {gt({ context: "verb, take an ended service off the list" })`Dismiss`}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void during(run({ type: "service.restart", serviceId: service.id }))}
            >
              {gt({ context: "verb, start a shared service" })`Start`}
            </Button>
          </>
        )}
      </div>
      <div>
        <Button
          size="xs"
          variant="ghost-muted"
          aria-expanded={showsOutput}
          onClick={() => setShowsOutput(!showsOutput)}
        >
          {showsOutput ? gt`Hide output` : gt`Show output`}
        </Button>
      </div>
      {showsOutput ? <ServiceOutput environmentId={environmentId} serviceId={service.id} /> : null}
    </li>
  );
}

function ServiceOutput({
  environmentId,
  serviceId,
}: {
  readonly environmentId: EnvironmentId;
  readonly serviceId: string;
}) {
  const gt = useGT();
  const text = Option.getOrElse(
    AsyncResult.value(
      useAtomValue(multiplayerEnvironment.serviceOutput({ environmentId, input: { serviceId } })),
    ),
    () => "",
  );
  return (
    <pre
      tabIndex={0}
      aria-label={gt`Output`}
      // Reversed, so the newest line stays in view as output arrives.
      className="flex max-h-56 flex-col-reverse overflow-auto rounded-md bg-muted/50 p-2 font-mono text-xs whitespace-pre-wrap"
    >
      <code>{text === "" ? gt`No output yet` : text}</code>
    </pre>
  );
}
