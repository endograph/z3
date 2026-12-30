import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { useAtomValue } from "@effect/atom-react";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { distribution } from "@t3tools/shared/distribution";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../../connection/catalog";
import { serverEnvironment } from "../../state/server";

/**
 * A re-signed app can't install its own updates, and T3's would drop the server's patches. Where a
 * scheduled task has this title, the update button runs it and an agent does the update.
 */
export const FOXNET_REUP_TASK_TITLE = "foxnet reup";

export interface FoxnetReupTask {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
}

export function findFoxnetReupTask(tasks: ReadonlyArray<ScheduledTask>): ScheduledTask | undefined {
  return tasks.find((task) => task.title === FOXNET_REUP_TASK_TITLE);
}

const foxnetReupTaskAtom = Atom.make((get): FoxnetReupTask | null => {
  for (const environmentId of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
    const list = AsyncResult.value(
      get(serverEnvironment.scheduledTasksLive({ environmentId, input: {} })),
    );
    if (Option.isNone(list)) continue;
    const task = findFoxnetReupTask(list.value.tasks);
    if (task) return { environmentId, task };
  }
  return null;
}).pipe(Atom.withLabel("foxnet-reup-task"));

export function useFoxnetReupTask(): FoxnetReupTask | null {
  return useAtomValue(foxnetReupTaskAtom);
}

/** The button asks for a reup when this app has an update or a server would
    restart for one. Provider-only updates keep T3's own flow. Z3 looks for neither, since both
    would install T3 Code, so there it always asks. */
export function shouldRequestFoxnetReup({
  hasTask,
  localUpdate,
  restartingServers,
}: {
  readonly hasTask: boolean;
  readonly localUpdate: boolean;
  readonly restartingServers: number;
}): boolean {
  return hasTask && (distribution !== null || localUpdate || restartingServers > 0);
}

export function foxnetReupTooltip(version: string | null): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- only where the developer's own task exists
  return `Reup Z3${version ? ` to ${version}` : ""}\nAsks an agent on fox to rebuild and deploy the patched servers and this app`;
}

export function foxnetReupConfirmationMessage(version: string | null): string {
  return [
    `Ask an agent on fox to reup Z3${version ? ` to ${version}` : ""}?`,
    "It starts a new thread in foxnet that updates fox, zack-pytorch and this app. Restarting fox's server stops turns running there, and this app quits and reopens when its build installs.",
  ].join("\n\n");
}
