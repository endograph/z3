// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A lab script reports to the terminal.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  applyMultiplayerEvent,
  type MultiplayerState,
} from "../../packages/client-runtime/src/state/multiplayer.ts";
import {
  applyThreadFollowsEvent,
  type FollowGraph,
  sourcesOf,
} from "../../packages/client-runtime/src/state/follows.ts";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { MultiplayerEvent } from "@t3tools/contracts/multiplayer";
import type { ThreadFollowsEvent } from "@t3tools/contracts/threadFollows";

import { Device, type Lab, type Person, until } from "./lab.ts";

let failures = 0;
const results: string[] = [];
export const section = (title: string) => console.log(`\n## ${title}`);
export function check(what: string, ok: unknown, detail?: unknown) {
  if (!ok) failures += 1;
  const line = `${ok ? "PASS" : "FAIL"}  ${what}`;
  results.push(line);
  console.log(line);
  if (!ok && detail !== undefined) console.log(`      ${JSON.stringify(detail)?.slice(0, 1500)}`);
}
export const refused = (attempt: Promise<unknown>) =>
  attempt.then(
    () => undefined,
    (error: unknown) => String(error),
  );

/** What the app's sharing state is on this device, folded by the client's own reducer. */
export const sharing = (device: Device) => {
  const events: ReadonlyArray<MultiplayerEvent> = device.watch((client) =>
    client["multiplayer.subscribe"]({}),
  );
  return () => events.reduce<MultiplayerState | null>(applyMultiplayerEvent, null);
};
/** Which threads follow which, folded the same way. */
export const following = (device: Device) => {
  const events: ReadonlyArray<ThreadFollowsEvent> = device.watch((client) =>
    client["threadFollows.subscribe"]({}),
  );
  return (threadId: ThreadId) =>
    sourcesOf(events.reduce<FollowGraph | null>(applyThreadFollowsEvent, null), threadId);
};
export const known = (read: () => MultiplayerState | null) => until("sharing state", read);

export const nameOf = (user: Person) => `${user[0]!.toUpperCase()}${user.slice(1)}`;

/** Adds someone who is signed in to their coding agents, with the link the owner gets for them. */
export async function add(lab: Lab, owner: Device, user: Person) {
  const { token } = await owner.run({ type: "member.add", name: nameOf(user) });
  await joined(lab, owner, user, nameOf(user));
  lab.signIn(user);
  return Device.connect(lab, nameOf(user), (await lab.pair(token!))!);
}

/** Learns who someone the owner added is. */
export async function joined(lab: Lab, owner: Device, user: Person, name: string) {
  const state = sharing(owner);
  const member = await until(name, () =>
    state()?.people.members.find((member) => member.name === name && !member.removed),
  );
  lab.members.set(user, member.id);
}

/** Something threw, so the checks after it never ran. */
export function stopped(error: unknown) {
  failures += 1;
  console.error("FAIL  the run stopped:", error);
}

/** Reports, leaves the results beside the lab, and exits 1 if anything failed. */
export function finish(lab: Lab): never {
  console.log(
    `\n${results.filter((line) => line.startsWith("PASS")).length} passed, ${failures} failed`,
  );
  NodeFS.writeFileSync(NodePath.join(lab.dir, "results.txt"), `${results.join("\n")}\n`);
  process.exit(failures === 0 ? 0 : 1);
}
