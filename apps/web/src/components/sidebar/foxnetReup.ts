import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { useAtomValue } from "@effect/atom-react";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../../connection/catalog";
import { serverEnvironment } from "../../state/server";

/**
 * foxnet patch. This app is re-signed, so it can't install its own updates,
 * and T3's server updates would drop fox's server patches. foxnet keeps a
 * paused scheduled task with this title on fox. Each run starts an agent
 * thread in the foxnet project that reups T3 everywhere. When the task
 * exists, the update button runs it instead of T3's updater.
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
    restart for one. Provider-only updates keep T3's own flow. */
export function shouldRequestFoxnetReup({
  hasTask,
  localUpdate,
  restartingServers,
}: {
  readonly hasTask: boolean;
  readonly localUpdate: boolean;
  readonly restartingServers: number;
}): boolean {
  return hasTask && (localUpdate || restartingServers > 0);
}

export function foxnetReupTooltip(version: string | null): string {
  return `Reup T3${version ? ` to ${version}` : ""}\nAsks an agent on fox to rebuild and deploy the patched servers and this app`;
}

export function foxnetReupConfirmationMessage(version: string | null): string {
  return [
    `Ask an agent on fox to reup T3${version ? ` to ${version}` : ""}?`,
    "It starts a new thread in foxnet that updates fox, zack-pytorch and this app. Restarting fox's server stops turns running there, and this app quits and reopens when its build installs.",
  ].join("\n\n");
}
