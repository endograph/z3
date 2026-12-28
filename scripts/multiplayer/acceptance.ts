// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- A lab script reports to the terminal.
/**
 * The multiplayer acceptance run over real HTTP and WebSocket clients:
 *   node scripts/multiplayer/acceptance.ts [--dir /tmp/z3-lab] [--port 4310]
 * MOCKED: the provider, gh, the GitHub API and ssh. REAL: the server, everyone's folders, processes,
 * terminals, Git and SQLite.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { sharedTimelineEntries } from "../../packages/client-runtime/src/state/follows.ts";
import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";

import { check, finish, following, known, refused, section, sharing, stopped } from "./checks.ts";
import {
  agentLog,
  as,
  Device,
  folderOf,
  ghLog,
  Lab,
  people,
  processes,
  sleep,
  until,
  type Person,
} from "./lab.ts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    dir: { type: "string", default: "/tmp/z3-lab" },
    port: { type: "string", default: "4310" },
  },
});
const lab = new Lab(options.dir, Number(options.port));
const [alice, bob] = people;

const lastPrompt = async (user: Person | "server") =>
  (await (user === "server" ? lab.serverLog() : agentLog(user))).findLast(
    (entry) => entry.event === "prompt",
  )?.text ?? "";
const launches = async (user: Person) =>
  (await agentLog(user)).filter((entry) => entry.event === "launch" && entry.cwd === lab.project);
const hold = (name: string) => NodePath.join(lab.dir, `release-${name}`);
/** Names whose folder a command runs in. */
const WHO = "RUN cat ~/.who";
const release = (name: string) => NodeFS.writeFileSync(hold(name), "");
const commandId = () => CommandId.make(NodeCrypto.randomUUID());
const follow = (device: Device, threadId: ThreadId, sourceThreadId: ThreadId, on = true) =>
  device.call((client) => client["threadFollows.set"]({ threadId, sourceThreadId, following: on }));
const UPDATES = "<followed_thread_updates>";
const alicesThread = { id: OWNER_MEMBER_ID, name: "Alice" };

try {
  await lab.prepare();
  await lab.start();

  section("Personal environment");
  let a = await lab.owner("A");
  let project = await a.setUp(lab.project);
  let aState = sharing(a);
  check("sharing is off in a new environment", (await known(aState)).people.shared === false);
  const personal = await a.newThread(project, "Before sharing");
  await a.send(personal, WHO);
  check(
    "an ordinary turn uses the server's own logins",
    (await a.settled(personal)).includes("server"),
  );

  section("Following in a personal environment");
  let aFollows = following(a);
  const research = await a.newThread(project, "Research");
  const writing = await a.newThread(project, "Writing");
  await a.send(research, "SAY The deadline is Friday.");
  await a.settled(research);
  await follow(a, writing, research);
  await until("the follow", () => aFollows(writing).includes(research));
  await sleep(500);
  check("following starts nothing", (await a.projection(writing)).runs.length === 0);
  await a.send(writing, "SAY noted");
  await a.settled(writing);
  const informed = await lastPrompt("server");
  check(
    "the next turn's agent reads what was asked and answered there",
    informed.includes(`"Research": ${research}`) &&
      informed.includes('[Agent in "Research"') &&
      informed.indexOf(UPDATES) < informed.indexOf("SAY noted"),
    informed,
  );
  check(
    "but the thread itself keeps only what was typed",
    (await a.projection(writing)).messages.every((message) => !message.text.includes(UPDATES)),
  );
  await a.send(writing, "SAY more");
  await a.settled(writing, 2);
  check("nothing is delivered twice", !(await lastPrompt("server")).includes(UPDATES));
  await follow(a, research, writing);
  await follow(a, research, writing);
  await a.send(research, "SAY It moved to Monday.");
  await a.settled(research, 2);
  await sleep(1_000);
  check(
    "two threads that follow each other do not wake each other",
    (await a.projection(writing)).runs.length === 2 &&
      (await a.projection(research)).runs.length === 2,
  );
  check(
    "a thread cannot follow itself or one it cannot find here",
    (await refused(follow(a, writing, writing)))?.includes("cannot follow itself") &&
      (await refused(follow(a, writing, ThreadId.make("elsewhere"))))?.includes(
        "in its own environment",
      ),
  );
  await a.send(writing, 'TOOL t3_thread_follow {"action":"list"}');
  const own = JSON.parse(await a.settled(writing, 3)) as {
    readonly threadId: string;
    readonly follows: ReadonlyArray<unknown>;
    readonly followedBy: ReadonlyArray<unknown>;
  };
  check(
    "an agent sees what its own thread follows",
    own.threadId === writing &&
      NodeUtil.isDeepStrictEqual(own.follows, [{ threadId: research, title: "Research" }]) &&
      own.followedBy.length === 1,
    own,
  );
  await a.send(
    writing,
    `TOOL t3_thread_follow ${JSON.stringify({ action: "unfollow", sourceThreadId: research })}`,
  );
  await a.settled(writing, 4);
  await until("the end of the follow", () => aFollows(writing).length === 0);
  await a.dispatch({ type: "thread.delete", commandId: commandId(), threadId: writing });
  await until("the other follow to go", () => aFollows(research).length === 0);
  check("its agent can unfollow, and deleting a thread ends its follows", true);

  section("A shared environment is new");
  await a.disconnect();
  await lab.stop();
  await lab.emptyAccount();
  const inUse = await lab.refusesToServe("--shared");
  check(
    "one that someone works in cannot become shared",
    inUse?.includes("Someone already works in"),
    inUse,
  );
  await lab.prepare();
  const withLogins = await lab.refusesToServe("--shared");
  check(
    "nor can one whose account holds logins, which are named",
    withLogins?.includes("must hold no logins") && withLogins.includes("account/.gh-double"),
    withLogins,
  );
  await lab.emptyAccount();
  NodeFS.chmodSync(lab.accountHome, 0o700);
  const writable = await lab.refusesToServe("--shared");
  check(
    "or where work could leave some",
    writable?.includes(`sudo chown root: ${lab.accountHome}`),
    writable,
  );
  await lab.start();
  a = await lab.owner("A");
  check(
    "a refusal shares nothing",
    (await known(sharing(a))).people.shared === false &&
      (await refused(a.run({ type: "member.add", name: "Bob" })))?.includes("not shared"),
  );
  await a.disconnect();
  await lab.stop();
  a = await lab.share();
  project = await a.setUp(lab.project);
  aState = sharing(a);
  aFollows = following(a);
  check(
    "once started for sharing it is shared, with the name the owner gave",
    (await known(aState)).people.members[0]?.name === "Alice" && aState()!.people.shared,
    aState()?.people,
  );
  const modeOf = (path: string) => (NodeFS.statSync(path).mode & 0o777).toString(8);
  check("the owner's folder is theirs alone", modeOf(folderOf(alice.user).home) === "700");

  section("Membership");
  const addBob = async () => (await a.run({ type: "member.add", name: "Bob" })).token!;
  const lost = await addBob();
  const added = await until("B's entry", () =>
    aState()?.people.members.find((member) => member.name === "Bob"),
  );
  check("someone added is listed, and not connected yet", added.devices === 0, added);
  const { token: sent, expiresAt } = await a.run({ type: "device.link", memberId: added.id });
  const hours = (Date.parse(expiresAt!) - Date.now()) / 3_600_000;
  check("their link lasts a day", hours > 23 && hours <= 24, hours);
  check("a new link ends the one before", (await lab.pair(lost)) === undefined);
  await a.disconnect();
  await lab.stop();
  await lab.start();
  a = await lab.owner("A");
  aState = sharing(a);
  aFollows = following(a);
  check(
    "it is still shared without the flag, and the link still works",
    (await known(aState)).people.shared,
  );
  const bobToken = (await lab.pair(sent!))!;
  check("a link pairs once", (await lab.pair(sent!)) === undefined);
  let b = await Device.connect(lab, "B", bobToken);
  let bState = sharing(b);
  const bobId = (await known(bState)).people.me;
  await lab.moveIn("bob", bobId);
  check(
    "B is a member of their own, and shows as connected",
    bobId === added.id &&
      (await until("B's device", () =>
        aState()?.people.members.some((member) => member.id === bobId && member.devices === 1),
      )),
  );

  const link = await b.run({ type: "device.link" });
  const b2Token = (await lab.pair(link.token!))!;
  let b2 = await Device.connect(lab, "B2", b2Token);
  let b2State = sharing(b2);
  check("a second device is the same person", (await known(b2State)).people.me === bobId);
  check("a device link pairs once", (await lab.pair(link.token!)) === undefined);
  check(
    "the member cannot add people, or link another person's device",
    (await refused(b.run({ type: "member.add", name: "Eve" }))) &&
      (await refused(b.run({ type: "device.link", memberId: OWNER_MEMBER_ID }))),
  );
  check(
    "the member cannot remove people",
    await refused(b.run({ type: "member.remove", memberId: OWNER_MEMBER_ID })),
  );
  check(
    "the member cannot change server settings",
    await refused(b.call((client) => client["server.updateSettings"]({ patch: {} }))),
  );

  section("Someone else's thread");
  const shared = await a.newThread(project, "Plan the demo", "approval-required");
  await a.send(shared, "SAY The demo starts at nine.");
  await a.settled(shared);
  const found = await b.call((client) =>
    client["orchestration.searchThreads"]({ query: "demo", limit: 20 }),
  );
  check("B finds A's thread", JSON.stringify(found).includes(shared), found);
  const read = await b.projection(shared);
  check(
    "B reads it",
    read.messages.some((message) => message.text.includes("nine")),
  );
  const visitedAt = async () => (await a.projection(shared)).thread.lastVisitedAt;
  const beforeVisit = await visitedAt();
  await b.dispatch({
    type: "thread.visit",
    commandId: commandId(),
    threadId: shared,
    visitedAt: new Date().toISOString(),
  });
  check(
    "reading marks nothing as read for A and starts no agent",
    NodeUtil.isDeepStrictEqual(await visitedAt(), beforeVisit) &&
      (await launches(bob.user)).length === 0,
    { beforeVisit, launches: await launches(bob.user) },
  );
  const plans = await a.newThread(project, "Plans");
  const settle = (device: Device, threadId: ThreadId) =>
    device.dispatch({ type: "thread.settle", commandId: commandId(), threadId });
  const others = {
    message: b.send(shared, "SAY from B"),
    settle: settle(b, shared),
    rename: b.dispatch({
      type: "thread.metadata.update",
      commandId: commandId(),
      threadId: shared,
      title: "B's title",
    }),
    delete: b.dispatch({ type: "thread.delete", commandId: commandId(), threadId: shared }),
    follow: follow(b, shared, plans),
    shell: b.call((client) =>
      client["terminal.open"]({ threadId: shared, terminalId: "b", cwd: lab.project }),
    ),
  };
  const refusals = Object.fromEntries(
    await Promise.all(
      Object.entries(others).map(async ([name, attempt]) => [name, await refused(attempt)]),
    ),
  ) as Record<string, string | undefined>;
  check(
    "B cannot write in it, change it, choose what it follows or open a shell there",
    Object.values(refusals).every((refusal) => refusal !== undefined) &&
      (await a.projection(shared)).messages.length === read.messages.length,
    refusals,
  );
  check(
    "and is told to join",
    refusals.message?.includes("This thread belongs to Alice. Join it"),
    refusals.message,
  );
  const stoppable = await a.newThread(project, "Stopped by B");
  await a.send(stoppable, `HOLD ${hold("stopped")}`);
  const running = await until("A's run", async () =>
    (await a.projection(stoppable)).runs.find((run) => run.status === "running"),
  );
  await b.dispatch({
    type: "run.interrupt",
    commandId: commandId(),
    threadId: stoppable,
    runId: running.id,
  });
  await a.settled(stoppable);
  check(
    "B can stop the run in it",
    (await a.projection(stoppable)).runs[0]?.status === "interrupted",
  );

  section("Joining");
  let bFollows = following(b);
  let b2Follows = following(b2);
  const join = async (device: Device, threadId: ThreadId) =>
    (await device.run({ type: "thread.join", threadId })).threadId!;
  const [bobThread, sameThread] = await Promise.all([join(b, shared), join(b2, shared)]);
  await until("B2 to see it", () => b2Follows(bobThread).includes(shared));
  const untouched = await b.projection(bobThread);
  check(
    "joining gives B one thread of their own, in the same folder, with its title",
    bobThread !== shared &&
      sameThread === bobThread &&
      bState()!.threads.get(bobThread)?.memberId === bobId &&
      untouched.messages.length === 0 &&
      untouched.thread.title === "Plan the demo" &&
      untouched.thread.worktreePath === read.thread.worktreePath,
    { bobThread, thread: untouched.thread },
  );
  check(
    "the two follow each other, and no agent starts",
    aFollows(shared).includes(bobThread) &&
      aFollows(bobThread).includes(shared) &&
      (await launches(bob.user)).length === 0,
  );
  check(
    "joining again opens it, also from B's own side",
    (await join(b, shared)) === bobThread && (await join(b, bobThread)) === bobThread,
  );
  const viaAgent = await b.newThread(project, "Joins for B");
  await b.send(
    viaAgent,
    `TOOL t3_thread_follow ${JSON.stringify({ action: "join", sourceThreadId: shared })}`,
  );
  const agentJoined = await b.settled(viaAgent);
  check("B's agent joins the same way", agentJoined.includes(bobThread), agentJoined);
  await b.send(
    viaAgent,
    `TOOL t3_thread_follow ${JSON.stringify({ action: "unfollow", threadId: shared, sourceThreadId: bobThread })}`,
  );
  const meddled = await b.settled(viaAgent, 2);
  check(
    "but cannot choose what A's thread follows",
    meddled.includes("belongs to someone else") && aFollows(shared).includes(bobThread),
    meddled,
  );

  section("One checkout, two people's threads");
  const elsewhere = NodePath.join(lab.dir, "second-checkout");
  await as(
    bob.user,
    `cd '${lab.project}' && git worktree add -q -b second-checkout '${elsewhere}' && git branch spare`,
  );
  const moved = await a.newThread(project, "In a worktree");
  const beside = await join(b, moved);
  await a.dispatch({
    type: "thread.metadata.update",
    commandId: commandId(),
    threadId: moved,
    branch: "second-checkout",
    worktreePath: elsewhere,
  });
  const besideAgain = await join(b, moved);
  await b.send(besideAgain, "RUN pwd");
  const inMoved = await b.settled(besideAgain);
  check(
    "once A's thread moved, joining gives B one where it is now",
    besideAgain !== beside && inMoved.trim().endsWith(elsewhere),
    inMoved,
  );
  await a.send(moved, "SAY here");
  await a.settled(moved);
  const switchBranch = (device: Device) =>
    device.call((client) => client["vcs.switchRef"]({ cwd: elsewhere, refName: "spare" }));
  const removeWorktree = (device: Device) =>
    device.call((client) =>
      client["vcs.removeWorktree"]({ cwd: lab.project, path: elsewhere, force: true }),
    );
  const restore = async (device: Device, threadId: ThreadId) => {
    const { checkpoints } = await device.projection(threadId);
    const checkpoint = checkpoints[0];
    if (checkpoint === undefined) throw new Error("No checkpoint to restore");
    return device.dispatch({
      type: "checkpoint.rollback",
      commandId: commandId(),
      threadId,
      scopeId: checkpoint.scopeId,
      checkpointId: checkpoint.id,
      restoreFiles: true,
    });
  };
  for (const [name, busy, busyThread, other, otherThread] of [
    ["B", a, moved, b, besideAgain],
    ["A", b, besideAgain, a, moved],
  ] as const) {
    await busy.send(busyThread, `HOLD ${hold(`busy-${name}`)}`);
    await until("the agent", async () =>
      (await busy.projection(busyThread)).runs.some((run) => run.status === "running"),
    );
    const switched = await refused(switchBranch(other));
    check(
      `${name} cannot switch the branch under the other's running agent`,
      switched?.includes("still working in this checkout"),
      switched,
    );
    release(`busy-${name}`);
    await busy.settled(busyThread, 2);
    const restored = await refused(restore(other, otherThread));
    check(
      `${name} cannot restore files the other works on`,
      restored?.includes("another thread"),
      restored,
    );
  }
  await b.dispatch({ type: "thread.delete", commandId: commandId(), threadId: besideAgain });
  const removedByB = await refused(removeWorktree(b));
  const last = await join(b, moved);
  await a.dispatch({ type: "thread.delete", commandId: commandId(), threadId: moved });
  const removedByA = await refused(removeWorktree(a));
  check(
    "neither can remove a worktree the other's thread still uses",
    [removedByA, removedByB].every((refusal) => refusal?.includes("still used by a thread")),
    { removedByA, removedByB },
  );
  await until("the follow to go", () => bFollows(last).length === 0);
  check(
    "A can delete their thread, and B's stays",
    (await b.projection(last)).thread.deletedAt === null,
  );
  await b.dispatch({ type: "thread.delete", commandId: commandId(), threadId: last });
  const unused = await refused(removeWorktree(a));
  check(
    "once nobody uses it, it can be removed",
    unused === undefined && !NodeFS.existsSync(elsewhere),
    unused,
  );

  section("Each person's own list");
  const listed = await a.newThread(project, "Settled apart");
  await a.send(listed, "SAY one");
  await a.settled(listed);
  const bListed = await join(b, listed);
  const isSettled = async (threadId: ThreadId) =>
    (await a.projection(threadId)).thread.settledAt !== null;
  await settle(b, bListed);
  check(
    "settling B's own thread leaves A's alone",
    (await isSettled(bListed)) && !(await isSettled(listed)),
  );
  await a.send(listed, "SAY two");
  await a.settled(listed, 2);
  check("A's new turn does not reopen it for B", await isSettled(bListed));
  await settle(a, listed);
  const quiet = sharedTimelineEntries(await b.projection(listed), alicesThread);
  check(
    "B's timeline says that A settled",
    quiet.filter((entry) => entry.activity.type === "settled").length === 1,
    quiet,
  );

  section("Two agents at once");
  await a.send(shared, `HOLD ${hold("a")}\nSAY Alice's agent finished.`);
  await until("A's agent", async () => (await lastPrompt(alice.user)).includes("HOLD"));
  await b.send(bobThread, `${WHO}\nCONTEXT`);
  const bobAnswer = await b.settled(bobThread);
  check("B's agent runs as B", bobAnswer.startsWith(bob.user), bobAnswer);
  check(
    "B's turn ends while A's still runs",
    (await a.projection(shared)).runs.some((run) => run.completedAt === null),
  );
  check(
    "B's agent got A's earlier message and answer",
    /followed_thread_updates[\s\S]*Alice's agent in "Plan the demo"[\s\S]*nine/.test(
      await lastPrompt(bob.user),
    ),
    await lastPrompt(bob.user),
  );
  const activity = sharedTimelineEntries(await b.projection(shared), alicesThread);
  check("B sees A's agent working", activity.at(-1)?.activity.type === "working", activity.at(-1));
  release("a");
  check("A's turn then ends", (await a.settled(shared, 2)).includes("finished"));
  const timeline = sharedTimelineEntries(await a.projection(bobThread), { id: bobId, name: "Bob" });
  check(
    "A's timeline has B's message and answer once each",
    timeline.filter((entry) => entry.author === "person").length === 1 &&
      timeline.filter((entry) => entry.author === "agent").length === 1,
    timeline,
  );
  check(
    "each agent has its person's folder and login, and is labelled with them and its thread",
    (
      await Promise.all(
        [alice, bob].map(async ({ user }) =>
          (await launches(user)).every(
            (entry) =>
              entry.home === folderOf(user).home &&
              entry.person === folderOf(user).memberId &&
              entry.thread !== undefined &&
              entry.login === `${user}-login`,
          ),
        ),
      )
    ).every(Boolean),
    [await launches(alice.user), await launches(bob.user)],
  );
  check(
    "no agent sees the server's environment secrets",
    [...(await launches(alice.user)), ...(await launches(bob.user))].every(
      (entry) => entry.secrets.length === 0,
    ),
    (await launches(bob.user)).map((entry) => entry.secrets),
  );

  await a.send(shared, "CONTEXT");
  const aContext = await a.settled(shared, 3);
  check(
    "A's agent hears about B's turn next time",
    /followed_thread_updates[\s\S]*Bob in /.test(await lastPrompt(alice.user)),
    await lastPrompt(alice.user),
  );
  await a.send(shared, "SAY again");
  await a.settled(shared, 4);
  check(
    "updates are delivered once",
    !(await lastPrompt(alice.user)).includes("followed_thread_updates"),
    await lastPrompt(alice.user),
  );
  void aContext;

  const before = (await launches(bob.user)).length;
  await follow(b, bobThread, shared, false);
  await until("the end of the follow", () => bFollows(bobThread).length === 0);
  await a.send(shared, "SAY while unfollowed");
  await a.settled(shared, 5);
  await b.send(bobThread, "CONTEXT");
  const alone = await b.settled(bobThread, 2);
  check(
    "unfollowing keeps the thread and its session, and ends the updates",
    alone.includes("remember 1 messages") &&
      (await launches(bob.user)).length === before &&
      !(await lastPrompt(bob.user)).includes("followed_thread_updates"),
    { alone, prompt: await lastPrompt(bob.user) },
  );
  await follow(b, bobThread, shared);

  section("Instructions for every agent");
  const [formal, brief] = ["Reply in formal English.", "Reply in one sentence."];
  const ruled = await a.newThread(project, "With instructions");
  let turns = 0;
  const told = async (device: Device, text: string) => {
    await device.send(ruled, text);
    turns += 1;
    await device.settled(ruled, turns);
    return lastPrompt(alice.user);
  };
  await a.run({ type: "instructions.set", text: formal });
  check("only the owner sets them", await refused(b.run({ type: "instructions.set", text: "" })));
  check("a first prompt has them", (await told(a, "SAY one")).includes(formal));
  check("the next does not repeat them", !(await told(a, "SAY two")).includes(formal));
  await a.run({ type: "instructions.set", text: brief });
  check("a change is delivered", (await told(a, "SAY three")).includes(brief));
  await told(a, "/compact");
  check("and again once the context was compacted", (await told(a, "SAY four")).includes(brief));
  await a.run({ type: "instructions.set", text: "" });

  section("Reconnect, restart and compaction");
  await b.disconnect();
  await a.send(shared, "SAY Said while Bob was away.");
  await a.settled(shared, 6);
  b = await Device.connect(lab, "B", bobToken);
  bState = sharing(b);
  bFollows = following(b);
  await known(bState);
  check(
    "a reconnected device sees what it missed",
    (await b.projection(shared)).messages.some((message) => message.text.includes("away")),
  );
  await Promise.all([a.disconnect(), b.disconnect(), b2.disconnect()]);
  await lab.stop();
  await lab.start();
  a = await lab.owner("A");
  b = await Device.connect(lab, "B", bobToken);
  b2 = await Device.connect(lab, "B2", b2Token);
  [aState, bState, b2State] = [sharing(a), sharing(b), sharing(b2)];
  [aFollows, bFollows, b2Follows] = [following(a), following(b), following(b2)];
  await Promise.all([known(aState), known(bState), known(b2State)]);
  await until("the follows", () => bFollows(bobThread).includes(shared));
  check(
    "sharing, whose threads are whose and what follows what survive a restart",
    bState()!.threads.get(bobThread)?.memberId === bobId && (await join(b, shared)) === bobThread,
  );
  check("history survives", (await b.projection(bobThread)).messages.length >= 4);
  await b.send(bobThread, "CONTEXT");
  const afterRestart = await b.settled(bobThread, 3);
  check(
    "B's agent resumes its session",
    afterRestart.includes("remember 2 messages"),
    afterRestart,
  );
  check(
    "and is told what it missed",
    (await lastPrompt(bob.user)).includes("away"),
    await lastPrompt(bob.user),
  );
  await b.send(bobThread, "/compact");
  await b.settled(bobThread, 4);
  check(
    "/compact reaches the agent bare",
    (await lastPrompt(bob.user)).trim() === "/compact",
    await lastPrompt(bob.user),
  );
  await b.send(bobThread, "CONTEXT");
  const compacted = await b.settled(bobThread, 5);
  check("B's context is compacted", compacted.includes("remember 1 messages"), compacted);
  await a.send(shared, "CONTEXT");
  const uncompacted = await a.settled(shared, 7);
  check("A's is not", uncompacted.includes("remember 6 messages"), uncompacted);

  section("Forking");
  const forked = ThreadId.make(NodeCrypto.randomUUID());
  await b.dispatch({
    type: "thread.fork",
    createdBy: "user",
    creationSource: "web",
    commandId: commandId(),
    sourceThreadId: shared,
    targetThreadId: forked,
    sourcePoint: { type: "latest_stable" },
  });
  await b.send(forked, WHO);
  const fork = await b.settled(forked, (await b.projection(forked)).runs.length);
  check(
    "B forks A's thread into one of their own, which runs as B",
    fork.includes(bob.user) && (await known(bState)).threads.get(forked)?.memberId === bobId,
    { fork, thread: bState()!.threads.get(forked) },
  );

  section("Shells, Git and GitHub");
  const identify = "echo home=$HOME; git config user.email; gh auth token";
  const aShell = await a.shell(shared, lab.project, identify);
  const bShell = await b.shell(bobThread, lab.project, identify);
  check(
    "A's shell is A",
    [`home=${folderOf(alice.user).home}`, alice.email, `token-of-${alice.user}`].every((text) =>
      aShell.text.includes(text),
    ),
    aShell.text,
  );
  check(
    "B's shell is B",
    [`home=${folderOf(bob.user).home}`, bob.email, `token-of-${bob.user}`].every((text) =>
      bShell.text.includes(text),
    ),
    bShell.text,
  );
  check(
    "B cannot type into A's shell",
    await refused(
      b.call((client) => client["terminal.write"]({ ...aShell.terminal, data: "whoami\r" })),
    ),
  );

  await as(
    bob.user,
    `cd '${lab.project}' && git checkout -q -b bob-change && echo 'From Bob' > bob.txt`,
  );
  const progress = b.watch((client) =>
    client["git.runStackedAction"]({
      actionId: NodeCrypto.randomUUID(),
      cwd: lab.project,
      action: "commit_push",
      commitMessage: "Add Bob's file",
      threadId: bobThread,
      projectId: project,
    }),
  );
  await until("B's push", () =>
    progress.some((event) => event.kind === "action_finished" || event.kind === "action_failed"),
  );
  const commit = await as(
    bob.user,
    `git -C '${lab.dir}/origin.git' log -1 --format='%an <%ae> %cn' bob-change`,
  ).catch(String);
  check("B's button commits and pushes as B", commit === `${bob.name} <${bob.email}> ${bob.name}`, {
    commit,
    progress,
  });
  check(
    "the push used B's ssh",
    lab
      .log("ssh")
      .some(
        (entry) => entry.service === "git-receive-pack" && entry.home === folderOf(bob.user).home,
      ) && !lab.log("ssh").some((entry) => entry.home === lab.accountHome),
    lab.log("ssh"),
  );
  await b.send(
    bobThread,
    'TOOL pull_request_create {"title":"Bob\'s change","body":"Adds a file."}',
  );
  const created = await b.settled(bobThread, 6);
  const opened = lab
    .log("github")
    .filter((entry) => entry.method === "POST" && String(entry.path).endsWith("/pulls"));
  check(
    "the pull request is opened by B's GitHub login",
    opened.length === 1 && opened[0]?.login === bob.user,
    { opened, created },
  );

  await a.send(shared, "RUN git config user.email && gh auth token");
  const aGit = await a.settled(shared, 8);
  check(
    "A's agent has A's Git and GitHub identity",
    aGit.includes(alice.email) && aGit.includes(`token-of-${alice.user}`),
    aGit,
  );

  section("Delegated work");
  await b.send(bobThread, "DELEGATE RUN cat ~/.who #delegated");
  const delegated = await b.settled(bobThread, 7);
  const child = await until("the delegated turn", async () => {
    const entry = (await agentLog(bob.user)).findLast(
      (record) =>
        record.event === "prompt" &&
        record.text.includes("RUN cat ~/.who #delegated") &&
        !record.text.includes("DELEGATE"),
    );
    return entry;
  }).catch(() => undefined);
  check("B's delegated task runs as B", child?.user === bob.user, delegated);
  const scheduler = await b.newThread(project, "B's schedule");
  await b.send(
    scheduler,
    'TOOL schedule_task {"prompt":"RUN cat ~/.who #scheduled","schedule":{"type":"interval","everyMs":86400000},"bindToCurrentThread":false}',
  );
  const { scheduledTaskId } = JSON.parse(await b.settled(scheduler)) as {
    readonly scheduledTaskId: string;
  };
  await b.send(
    scheduler,
    `TOOL run_scheduled_task_now ${JSON.stringify({ taskId: scheduledTaskId })}`,
  );
  const started = await b.settled(scheduler, 2);
  const scheduledRun = await until("the scheduled turn", async () =>
    [...(await agentLog(alice.user)), ...(await agentLog(bob.user))].find(
      (entry) => entry.event === "prompt" && /^RUN cat .* #scheduled$/m.test(entry.text),
    ),
  ).catch(() => undefined);
  check("B's scheduled task runs as B", scheduledRun?.user === bob.user, {
    scheduledRun,
    started,
  });

  const helpersIn = (log: Awaited<ReturnType<typeof agentLog>>) =>
    log.filter((entry) => entry.provider.endsWith("-helper")).length;
  const helpersBefore = helpersIn(await lab.serverLog());
  await as(bob.user, `cd '${lab.project}' && echo 'More' >> bob.txt`);
  const written = b.watch((client) =>
    client["git.runStackedAction"]({
      actionId: NodeCrypto.randomUUID(),
      cwd: lab.project,
      action: "commit",
      threadId: bobThread,
      projectId: project,
    }),
  );
  await until("B's commit", () =>
    written.some((event) => event.kind === "action_finished" || event.kind === "action_failed"),
  );
  check(
    "the model that writes B's commit message is B's",
    helpersIn(await agentLog(bob.user)) > 0 && helpersIn(await lab.serverLog()) === helpersBefore,
    { bob: helpersIn(await agentLog(bob.user)), helpersBefore, written },
  );

  section("Approvals");
  await a.send(shared, "ASK May I?");
  const pending = await until("A's approval", async () =>
    (await a.projection(shared)).runtimeRequests.find((request) => request.status === "pending"),
  );
  const answer = (device: Device) =>
    device.call((client) =>
      client["orchestration.dispatchCommand"]({
        type: "runtime-request.respond",
        commandId: CommandId.make(NodeCrypto.randomUUID()),
        threadId: shared,
        requestId: pending.id,
        decision: "accept",
      }),
    );
  check("B cannot answer for A", await refused(answer(b)));
  check(
    "B's timeline shows that A's agent waits",
    sharedTimelineEntries(await b.projection(shared), alicesThread).at(-1)?.activity.type ===
      "waiting",
  );
  await answer(a);
  check("A answers", (await a.settled(shared, 9)).includes("yes"));

  section("Missing login");
  await as(
    bob.user,
    "mv ~/.agent-double/login ~/.agent-double/login.away; mv ~/.gh-double/token ~/.gh-double/token.away",
  );
  const aLaunches = (await agentLog(alice.user)).length;
  await b.send(bobThread, "SAY should not run");
  const projection = await until("B's failed turn", async () => {
    const current = await b.projection(bobThread);
    const run = current.runs.at(-1);
    return run?.completedAt !== null && run?.status !== "completed" && current;
  }).catch(() => undefined);
  check(
    "without a login B's turn fails",
    projection?.runs.at(-1)?.status === "failed",
    projection?.runs.at(-1),
  );
  check("and nothing ran on A's", (await agentLog(alice.user)).length === aLaunches);
  const ghBefore = lab.log("github").length;
  const noGh = await refused(
    b.call((client) => client["git.resolvePullRequest"]({ cwd: lab.project, reference: "1" })),
  );
  check(
    "without gh B's GitHub request is refused, not sent as someone else",
    noGh !== undefined &&
      lab
        .log("github")
        .slice(ghBefore)
        .every((entry) => entry.login === bob.user),
    { noGh, sent: lab.log("github").slice(ghBefore) },
  );
  await as(
    bob.user,
    "mv ~/.agent-double/login.away ~/.agent-double/login; mv ~/.gh-double/token.away ~/.gh-double/token",
  );

  section("Logins in the account's home");
  const restart = async () => {
    await Promise.all([a.disconnect(), b.disconnect(), b2.disconnect()]);
    await lab.stop();
    await lab.start();
    a = await lab.owner("A");
    b = await Device.connect(lab, "B", bobToken);
    b2 = await Device.connect(lab, "B2", b2Token);
    [aState, bState] = [sharing(a), sharing(b)];
    await Promise.all([known(aState), known(bState)]);
  };
  const netrc = NodePath.join(lab.accountHome, ".netrc");
  NodeFS.chmodSync(lab.accountHome, 0o700);
  NodeFS.writeFileSync(netrc, "machine lab.invalid login server password invented");
  NodeFS.chmodSync(lab.accountHome, 0o500);
  await restart();
  const prompts = async () =>
    [...(await agentLog(alice.user)), ...(await agentLog(bob.user))].filter(
      (entry) => entry.event === "prompt",
    ).length;
  const promptsThen = await prompts();
  const held = await a.newThread(project, "While a login is there");
  await Promise.all([refused(b.send(bobThread, "SAY not here")), refused(a.send(held, "SAY no"))]);
  await until("the refusals", async () =>
    (await Promise.all([a.projection(held), b.projection(bobThread)])).every(({ runs }) =>
      runs.every((run) => run.completedAt !== null),
    ),
  );
  check(
    "a login found there at start holds back everyone's work, and the owner reads why",
    (await prompts()) === promptsThen && aState()!.people.problem?.includes(netrc),
    aState()!.people,
  );
  NodeFS.chmodSync(lab.accountHome, 0o700);
  NodeFS.rmSync(netrc);
  NodeFS.chmodSync(lab.accountHome, 0o500);
  await restart();
  await b.send(bobThread, "SAY back again");
  check(
    "once it is gone and T3 Code starts again, work goes on",
    (await b.settled(bobThread, 1)).includes("back again"),
  );

  section("Removing B mid-turn");
  await b.send(bobThread, `HOLD ${hold("never")}`);
  await until("B's agent", async () => (await lastPrompt(bob.user)).includes("never"));
  await a.run({ type: "member.remove", memberId: bobId });
  await until("both devices to be cut off", () => b.closed && b2.closed, 15);
  check("both of B's devices are disconnected", true);
  check(
    "neither can reconnect",
    (await Device.ticket(lab, bobToken)) === undefined &&
      (await Device.ticket(lab, b2Token)) === undefined,
  );
  check("no process of B's is left", processes(bob.user).length === 0, processes(bob.user));
  const interrupted = await until("B's turn to end", async () => {
    const run = (await a.projection(bobThread)).runs.at(-1);
    return run?.completedAt !== null && run;
  }).catch(() => undefined);
  check("B's turn is over", interrupted !== undefined);
  const removed = (await until("the removal", () =>
    aState()?.people.members.find((member) => member.id === bobId && member.removed),
  ))!;
  check(
    "A keeps B's attributed history",
    removed.name === "Bob" && (await a.projection(bobThread)).messages.length > 4,
  );
  const promptsBefore = (await agentLog(bob.user)).length;
  await refused(a.send(bobThread, "SAY as A"));
  await sleep(3_000);
  check("nobody can start B's agent again", (await agentLog(bob.user)).length === promptsBefore);
  check("A goes on", (await a.settled(shared, 9)).length > 0);

  check(
    "gh ran for each person under their own label",
    [
      ...(await ghLog(alice.user)).map((entry) => [entry, alice.user] as const),
      ...(await ghLog(bob.user)).map((entry) => [entry, bob.user] as const),
    ].every(([entry, user]) => entry.user === folderOf(user).memberId),
  );

  section("Adding B again");
  const again = await lab.pair(await addBob());
  const newId = (await until("B's new entry", () =>
    aState()!.people.members.find((member) => member.name === "Bob" && !member.removed),
  ))!.id;
  check(
    "B starts over with an empty folder, and the old one is kept",
    again !== undefined &&
      newId !== bobId &&
      NodeFS.readdirSync(NodePath.join(lab.home, "people", newId, ".ssh")).length === 0 &&
      (await agentLog(bob.user)).length === promptsBefore,
    { newId },
  );
  await a.disconnect();
} catch (error) {
  stopped(error);
} finally {
  await lab.stop();
}
finish(lab);
