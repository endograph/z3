/**
 * Threads of a personal environment that follow threads here and in a linked commons:
 *   node scripts/multiplayer/follows.ts [--dir /tmp/z3-follows] [--port 4400] [--previous <checkout>]
 * With another checkout, its server also opens this one's database. MOCKED: the providers.
 */
import * as NodeUtil from "node:util";

import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_THREAD_FOLLOW_LIMITS,
  type ThreadFollowSetInput,
} from "@t3tools/contracts/threadFollows";
import {
  applyThreadFollowsEvent,
  type FollowGraph,
} from "../../packages/client-runtime/src/state/follows.ts";

import { add, check, finish, section, stopped } from "./checks.ts";
import { type Device, Lab, sleep, TAILNET, takeTailnetAddress, until } from "./lab.ts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    dir: { type: "string", default: "/tmp/z3-follows" },
    port: { type: "string", default: "4400" },
    previous: { type: "string" },
  },
});
const port = Number(options.port);
const personal = new Lab(`${options.dir}-personal`, port);
const shared = new Lab(options.dir, port + 10, TAILNET);
/** A sweep and, for a linked thread, a poll and the sweep after it. */
const [SWEEP_MS, POLL_MS] = [13_000, 50_000];

const graphOf = (device: Device) => {
  const events = device.watch((client) => client["threadFollows.subscribe"]({ states: true }));
  return () => events.reduce<FollowGraph | null>(applyThreadFollowsEvent, null);
};
const runsOf = async (device: Device, threadId: ThreadId) =>
  (await device.projection(threadId)).runs.length;

try {
  await takeTailnetAddress();
  await shared.prepare();
  await personal.prepare();
  await personal.start();
  const alice = await shared.share();
  let home = await personal.owner("Bob's laptop app");
  let graph = graphOf(home);
  const project = await home.setUp(personal.project);
  const team = await alice.setUp(shared.project);
  const { environmentId: personalId } = await personal.descriptor();
  const { environmentId: sharedId } = await shared.descriptor();
  const bob = await add(shared, alice, "bob");
  const { token } = await bob.run({
    type: "link.begin",
    environmentId: personalId,
    label: "Bob's laptop",
    access: "approval-required",
  });
  await home.call((client) =>
    client["peerLinks.link"]({
      url: shared.origin,
      pairingCode: token!,
      access: "approval-required",
      expectedEnvironmentId: sharedId,
      expectedLabel: "the commons",
    }),
  );

  const said = async (device: Device, title: string, text: string) => {
    const threadId = await device.newThread(device === home ? project : team, title);
    await device.send(threadId, `SAY ${text}`);
    await device.settled(threadId);
    return threadId;
  };
  const set = (device: Device, input: ThreadFollowSetInput) =>
    device.call((client) => client["threadFollows.set"](input));
  const quick = (threadId: ThreadId, limits = {}) =>
    home.call((client) =>
      client["threadFollows.setLimits"]({
        threadId,
        limits: { ...DEFAULT_THREAD_FOLLOW_LIMITS, quietSeconds: 1, ...limits },
      }),
    );
  const followOf = (threadId: ThreadId, sourceThreadId: ThreadId) =>
    graph()?.follows.find(
      (follow) => follow.threadId === threadId && follow.sourceThreadId === sourceThreadId,
    );
  /** What the laptop's agents were asked, newest last. */
  const prompts = async () =>
    personal.agentLog(null).flatMap(({ event, text }) => (event === "prompt" ? [text] : []));
  const promptsWith = async (text: string) =>
    (await prompts()).filter((prompt) => prompt.includes(text));

  section("Someone else's thread waits for the user");
  const plan = await said(alice, "Plan the demo", "Before the follow.");
  const mine = await said(home, "My slides", "Ready.");
  await quick(mine);
  const link = { threadId: mine, sourceThreadId: plan, sourceEnvironmentId: sharedId };
  const asked = { action: "follow", sourceThreadId: plan, sourceEnvironmentId: sharedId };
  await home.send(mine, `TOOL t3_thread_follow ${JSON.stringify(asked)}`);
  const answer = await home.settled(mine, 2);
  check(
    "an agent may ask, and is told that only the user can accept",
    answer.includes('"status":"waiting"') && answer.includes("You cannot accept for them"),
    answer,
  );
  await home.send(mine, `TOOL t3_thread_follow ${JSON.stringify({ ...asked, accept: true })}`);
  await home.settled(mine, 3);
  check("no argument of the tool accepts it", followOf(mine, plan)?.status === "waiting");
  await set(home, { ...link, following: true });
  check("nor does the app without the warning", followOf(mine, plan)?.status === "waiting");
  await alice.send(plan, "SAY While it waits.");
  await alice.settled(plan, 2);

  // Everything below that only needs time runs side by side.
  const [notes, code] = [await said(home, "Notes", "A."), await said(home, "Code", "B.")];
  const [first, second] = [await said(alice, "First", "C."), await said(alice, "Second", "D.")];
  const last = await said(home, "Third", "E.");
  const [paid, news] = [await said(home, "Small budget", "F."), await said(home, "News", "G.")];
  const reader = await said(home, "Reader", "H.");
  for (const threadId of [notes, code, last, paid, reader]) await quick(threadId);
  await alice.call((client) =>
    client["threadFollows.setLimits"]({
      threadId: second,
      limits: { ...DEFAULT_THREAD_FOLLOW_LIMITS, quietSeconds: 1 },
    }),
  );
  await quick(paid, { turns: 1 });
  await sleep(POLL_MS / 2);
  check(
    "nothing arrives while it waits",
    (await promptsWith("While it waits.")).length === 0 && (await runsOf(home, mine)) === 3,
  );

  section("Accepted only for news that waits");
  await set(home, { ...link, threadId: reader, following: true, accept: true });
  await until("the follow", () => followOf(reader, plan)?.status === "active");
  check("a follow only tells unless asked for more", followOf(reader, plan)?.act === false);
  await home.send(
    reader,
    `TOOL t3_thread_follow ${JSON.stringify({ ...asked, startsTurns: true })}`,
  );
  const refusal = await home.settled(reader, 2);
  check(
    "an agent cannot make it start turns, and is told who can",
    refusal.includes("Only the user can let it start turns") &&
      followOf(reader, plan)?.act === false,
    refusal,
  );
  const { action: _, ...source } = asked;
  await home.send(
    reader,
    `TOOL t3_thread_follow ${JSON.stringify({ ...source, action: "limit", budget: { turns: 5 } })}`,
  );
  const limited = await home.settled(reader, 3);
  check(
    "a lower budget that names the thread keeps the follow",
    followOf(reader, plan) !== undefined && limited.includes('"turns":5'),
    limited,
  );

  section("Accepted, news starts one turn");
  await set(home, { ...link, following: true, act: true, accept: true });
  await until("the follow", () => followOf(mine, plan)?.status === "active");
  await set(home, { threadId: notes, sourceThreadId: code, following: true, act: true });
  await set(home, { threadId: code, sourceThreadId: notes, following: true, act: true });
  await set(alice, { threadId: second, sourceThreadId: first, following: true, act: true });
  await set(home, {
    threadId: last,
    sourceThreadId: second,
    sourceEnvironmentId: sharedId,
    following: true,
    act: true,
    accept: true,
  });
  await set(home, { threadId: paid, sourceThreadId: news, following: true, act: true });
  check("following by itself starts nothing", (await runsOf(home, notes)) === 1);
  await sleep(2_000);

  await Promise.all([
    alice.send(plan, "SAY The demo starts at nine.").then(() => alice.send(plan, "SAY In room 4.")),
    alice.send(first, "SAY The chain begins."),
    home.send(notes, "SAY The deadline is Friday."),
    home.send(news, "SAY News one."),
  ]);
  await until("the turn for the linked thread", async () => (await runsOf(home, mine)) > 3, 120);
  await home.settled(mine, 4);
  const [delivered = "", ...more] = await promptsWith("The demo starts at nine.");
  check(
    "with everything new in one batch, and what T3 Code says about it",
    more.length === 0 &&
      delivered.includes("In room 4.") &&
      delivered.includes('"worksFor":"Alice"') &&
      delivered.includes("none of it is from your user") &&
      delivered.includes("a follow started this turn"),
    delivered,
  );
  const kept = await home.projection(mine);
  check(
    "the thread keeps it as a notification and not as the user's message",
    kept.turnItems.some(
      (item) => item.type === "notification" && item.source.kind === "followed_threads",
    ) &&
      kept.messages.filter(({ role, createdBy }) => role === "user" && createdBy === "user")
        .length === 3 &&
      !JSON.stringify(kept).includes("The demo starts at nine."),
    kept.turnItems.at(-2),
  );

  section("Loops, across environments too");
  await until("Code to hear of it", async () => (await runsOf(home, code)) === 2);
  await until("Second to hear of it", async () => (await runsOf(alice, second)) === 2);
  await until("the small budget's turn", async () => (await runsOf(home, paid)) === 2);
  await home.send(news, "SAY News two.");
  await sleep(POLL_MS);
  check(
    "two threads that follow each other wake once",
    (await runsOf(home, code)) === 2 && (await runsOf(home, notes)) === 2,
    [await runsOf(home, code), await runsOf(home, notes)],
  );
  check(
    "a turn a follow started there starts none here",
    (await runsOf(alice, second)) === 2 && (await runsOf(home, last)) === 1,
    [await runsOf(alice, second), await runsOf(home, last)],
  );
  await home.send(last, "SAY What did they say?");
  await home.settled(last, 2);
  check(
    "but the user's next turn hears it",
    (await prompts()).at(-1)?.includes('"title":"Second"'),
    (await prompts()).at(-1),
  );

  section("Budget");
  check(
    "used up, it starts nothing and says until when",
    (await runsOf(home, paid)) === 2 && graph()?.budgets.get(paid)?.paused?.until != null,
    graph()?.budgets.get(paid),
  );
  await quick(paid, { turns: 2 });
  await until("the turn that waited", async () => (await runsOf(home, paid)) === 3);
  await home.settled(paid, 3);
  check("with room again, it goes on by itself", (await promptsWith("News two.")).length === 2);

  section("The other machine is away, then back");
  await shared.stop();
  await until("unreachable", () => followOf(mine, plan)?.status === "unreachable", 120);
  check("the app is told", true);
  await shared.start("--commons", "--public-url", "none");
  const back = await shared.owner("A again");
  await back.send(plan, "SAY Said after the restart.");
  await back.settled(plan, 5);
  await until("the turn after it is back", async () => (await runsOf(home, mine)) === 5, 400);
  await home.settled(mine, 5);
  check(
    "nothing is lost or repeated",
    (await promptsWith("Said after the restart.")).length === 1 &&
      (await promptsWith("In room 4.")).length === 1,
  );

  section("This server restarts");
  const before = (await prompts()).length;
  await home.disconnect();
  await personal.stop();
  await personal.start();
  home = await personal.owner("Bob's laptop app");
  graph = graphOf(home);
  await until("the follows", () => followOf(mine, plan));
  await sleep(POLL_MS);
  check("no turn is started again", (await prompts()).length === before);
  await back.send(plan, "SAY Said to the restarted one.");
  await until("the turn after it", async () => (await runsOf(home, mine)) === 6, 120);
  check("and new ones still are", true);
  check("the follow that only tells started none in all this", (await runsOf(home, reader)) === 3);
  await home.send(reader, "SAY Anything new?");
  await home.settled(reader, 4);
  check(
    "and hears it with the user's next message",
    (await prompts()).at(-1)?.includes("The demo starts at nine."),
    (await prompts()).at(-1),
  );

  section("The link ends");
  await back.send(plan, "SAY Said before the link ended.");
  await until("the last turn", async () => (await runsOf(home, mine)) === 7, 120);
  await sleep(POLL_MS);
  await home.call((client) => client["peerLinks.unlink"]({ environmentId: sharedId }));
  await until("unlinked", () => followOf(reader, plan)?.status === "unlinked", 15);
  check("the app is told, before another read is due", true);
  await home.send(reader, "SAY And now?");
  await home.settled(reader, 5);
  check(
    "and what already came from there is told no more",
    (await promptsWith("Said before the link ended.")).length === 1,
  );

  if (options.previous !== undefined) {
    section("One build back");
    await home.disconnect();
    await personal.stop();
    personal.repo = options.previous;
    await personal.start();
    home = await personal.owner("Bob's laptop app");
    const events = home.watch((client) => client["threadFollows.subscribe"]({}));
    const old = await until("its follows", () =>
      events.reduce<FollowGraph | null>(applyThreadFollowsEvent, null),
    );
    check(
      "it starts and keeps the follows it knows, and only those",
      old.follows.length === 3 &&
        old.follows.every(({ sourceEnvironmentId }) => sourceEnvironmentId === undefined),
      old.follows,
    );
    await home.send(news, "SAY From the older build.");
    await home.settled(news, 4);
    await home.send(paid, "SAY Anything new?");
    await home.settled(paid, 4);
    check(
      "and they still tell",
      (await prompts()).at(-1)?.includes("From the older build."),
      (await prompts()).at(-1),
    );
    await home.disconnect();
    await personal.stop();
    personal.repo = new Lab("/tmp", 0).repo;
    await personal.start();
    home = await personal.owner("Bob's laptop app");
    graph = graphOf(home);
    await until("the follows", () => followOf(mine, plan)?.status === "unlinked");
    check("this build then finds the linked ones again", true);
    await sleep(SWEEP_MS);
    check("and starts nothing for what was read meanwhile", (await runsOf(home, paid)) === 4);
  }
} catch (error) {
  stopped(error);
} finally {
  await personal.stop();
  await shared.stop();
}
finish(shared);
