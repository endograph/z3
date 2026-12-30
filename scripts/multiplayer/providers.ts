// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date -- A lab script reports to the terminal.
/**
 * Two people's agents, each on their own sign-ins, through T3 Code's own Codex and Claude adapters:
 *   node scripts/multiplayer/providers.ts [--dir /tmp/z3-providers] [--port 4330]
 * MOCKED: the two CLIs. REAL: the adapters, their processes and signals.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { CommandId, MessageId, type RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderAuthState } from "@t3tools/contracts/providerSetup";

import { add, check, finish, refused, section, stopped } from "./checks.ts";
import {
  type AgentRecord,
  type Device,
  Lab,
  people,
  type Person,
  PLANTED,
  providers,
  until,
} from "./lab.ts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    dir: { type: "string", default: "/tmp/z3-providers" },
    port: { type: "string", default: "4330" },
  },
});
const lab = new Lab(options.dir, Number(options.port));
const [alice, bob] = people;
const PROVIDERS = ["codex", "claude"] as const satisfies ReadonlyArray<keyof typeof providers>;

const hold = (name: string) => NodePath.join(lab.dir, `release-${name}`);
const release = (name: string) => NodeFS.writeFileSync(hold(name), "");
const running = (user: Person, command: string) =>
  lab.processes(user).filter((entry) => entry.includes(command)).length;
const id = () => CommandId.make(NodeCrypto.randomUUID());
const runningRun = (device: Device, threadId: ThreadId) =>
  until("a running turn", async () =>
    (await device.projection(threadId)).runs.find((run) => run.status === "running"),
  );
const interrupt = (device: Device, threadId: ThreadId, runId: RunId) =>
  device.call((client) =>
    client["orchestration.dispatchCommand"]({
      type: "run.interrupt",
      commandId: id(),
      threadId,
      runId,
      holdQueue: true,
    }),
  );
const stop = (device: Device, threadId: ThreadId) =>
  device.call((client) =>
    client["orchestration.dispatchCommand"]({ type: "thread.stop", commandId: id(), threadId }),
  );
const ended = (device: Device, threadId: ThreadId, runId: RunId) =>
  until("the turn to end", async () => {
    const run = (await device.projection(threadId)).runs.find((entry) => entry.id === runId);
    return run?.completedAt !== null && run;
  });
const prompted = (user: Person, provider: string, text: string) =>
  until(`${user}'s ${provider}`, () =>
    lab
      .agentLog(user)
      .some(
        (entry) =>
          entry.event === "prompt" && entry.provider === provider && entry.text.includes(text),
      ),
  );
/** Names whom an agent works for, and whom `claude` and `codex` are signed in as where it runs. */
const WHO = "RUN echo for $T3_PERSON_NAME: $(claude whoami) $(codex whoami)";
const whoIs = (user: Person) =>
  `for ${people.find((person) => person.user === user)!.name}: claude=${user} codex=${user}`;

try {
  await lab.prepare();
  const a = await lab.share();
  const project = await a.setUp(lab.project);
  await a.run({ type: "instructions.set", text: "Reply in formal English." });
  const b = await add(lab, a, "bob");

  section("Each person's own sign-ins");
  const listed = async (device: Device) =>
    (await device.call((client) => client["server.refreshProviders"]({}))).providers;
  const seen = async (device: Device, provider: "codex" | "claude") =>
    (await listed(device)).find((entry) => entry.instanceId === providers[provider].instanceId);
  /** Someone's app on a provider's page: what it shows, and what its buttons send. */
  const page = (device: Device, provider: "codex" | "claude") => {
    const { instanceId } = providers[provider];
    const states: ReadonlyArray<ProviderAuthState> = device.watch((client) =>
      client["provider.auth.subscribe"]({ instanceId }),
    );
    const at = (phase: ProviderAuthState["phase"], flowId?: string | null) =>
      until(`${device.label}'s ${provider} sign-in to be ${phase}`, () =>
        states.findLast(
          (state) => state.phase === phase && (flowId === undefined || state.flowId === flowId),
        ),
      );
    return {
      at,
      states,
      start: async () => {
        const { flowId } = await device.call((client) =>
          client["provider.auth.start"]({ instanceId, callbackMode: "client" }),
        );
        return at("waiting", flowId);
      },
      signOut: () => device.call((client) => client["provider.auth.logout"]({ instanceId })),
      paste: (flowId: string, code: string) =>
        device.call((client) =>
          client["provider.auth.complete"]({ instanceId, flowId, callbackUrl: code }),
        ),
    };
  };
  for (const provider of ["codex", "claude"] as const) {
    const [forA, forB] = [await seen(a, provider), await seen(b, provider)];
    check(
      `${provider}: each sees their own account, under the same id and name`,
      forA?.auth.email === `alice@${provider}.invalid` &&
        forB?.auth.email === `bob@${provider}.invalid` &&
        forA.displayName === forB.displayName &&
        [forA, forB].every((entry) => entry.auth.status === "authenticated"),
      [forA, forB],
    );
  }
  const aClaude = page(a, "claude");
  const bClaude = page(b, "claude");
  const bCodex = page(b, "codex");
  await bClaude.signOut();
  check(
    "B signs out of Claude, and A stays signed in",
    (await seen(b, "claude"))?.auth.status === "unauthenticated" &&
      (await seen(a, "claude"))?.auth.email === "alice@claude.invalid",
  );
  const without = await b.newThread(project, "Signed out", "full-access", "claude");
  await b.send(without, "SAY should not run");
  await b.settled(without);
  const failed = await b.projection(without);
  check(
    "B's turn then fails instead of using A's account, or the one in the default folder",
    failed.runs.at(-1)?.status === "failed" && !JSON.stringify(failed).includes("is done"),
    failed.runs.at(-1),
  );
  const joinedA = await a.newThread(project, "A goes on", "full-access", "claude");
  await a.send(joinedA, WHO);
  check(
    "A's work goes on meanwhile",
    (await a.settled(joinedA)).includes("for Alice: claude=alice codex=alice"),
    await a.settled(joinedA),
  );
  const forB = await bClaude.start();
  await bClaude.paste(forB.flowId!, "code-of-bob");
  await bClaude.at("succeeded");
  check(
    "B signs in from Settings, and A's page shows none of it",
    (await seen(b, "claude"))?.auth.email === "bob@claude.invalid" &&
      aClaude.states.every((state) => state.flowId === null),
    aClaude.states,
  );
  await b.send(without, WHO);
  check(
    "and B's next turn works with it",
    (await b.settled(without, 2)).includes(whoIs("bob")),
    await b.settled(without, 2),
  );
  await bCodex.signOut();
  const device = await bCodex.start();
  check(
    "Codex shows a code for the browser, from Codex's own sign-in",
    device.interaction?.type === "deviceCode" && device.interaction.userCode === "CODE-LAB",
    device,
  );
  NodeFS.writeFileSync(NodePath.join(lab.folderOf("bob", "codex"), "approved"), "bob");
  await bCodex.at("succeeded");
  check(
    "which signs in B alone",
    (await seen(b, "codex"))?.auth.email === "bob@codex.invalid" &&
      (await seen(a, "codex"))?.auth.email === "alice@codex.invalid",
  );

  section("Work that starts other work");
  for (const [owner, user] of [
    [a, "alice"],
    [b, "bob"],
  ] as const) {
    const thread = await owner.newThread(project, `Work of ${user}`);
    const { text } = await owner.shell(thread, lab.project, "claude whoami; codex whoami");
    check(
      `${user}'s terminal has their sign-ins`,
      text.includes(`claude=${user}`) && text.includes(`codex=${user}`),
      text,
    );
    const nested = await owner.newThread(project, "Codex inside", "full-access", "codex");
    check(
      `so do claude and codex when ${user}'s Codex runs them`,
      (await owner.answer(nested, WHO)).includes(whoIs(user)),
    );
    await owner.answer(thread, `DELEGATE ${WHO} #delegated`);
    await until("the delegated turn", () =>
      lab
        .agentLog(user)
        .some((entry) => entry.event === "prompt" && /^RUN .* #delegated$/m.test(entry.text)),
    );
    const { scheduledTaskId } = JSON.parse(
      await owner.answer(
        thread,
        `TOOL schedule_task ${JSON.stringify({ prompt: `${WHO} #scheduled`, schedule: { type: "interval", everyMs: 86_400_000 }, bindToCurrentThread: false })}`,
      ),
    ) as { readonly scheduledTaskId: string };
    await owner.answer(
      thread,
      `TOOL run_scheduled_task_now ${JSON.stringify({ taskId: scheduledTaskId })}`,
    );
    const scheduled = await until("the scheduled turn", () =>
      lab
        .agentLog(user)
        .find((entry) => entry.event === "prompt" && /^RUN .* #scheduled$/m.test(entry.text)),
    ).catch(() => undefined);
    check(`${user}'s delegated and scheduled work uses them`, scheduled?.login === user, scheduled);
    await owner.dispatch({
      type: "thread.metadata.update",
      commandId: id(),
      threadId: thread,
      regenerateTitle: true,
    });
    const titled = await until("the title", async () => {
      const { title } = (await owner.projection(thread)).thread;
      return title !== `Work of ${user}` && title;
    }).catch(String);
    check(`${user}'s thread is named by their own agent`, titled === `By ${user}`, titled);
    NodeFS.writeFileSync(NodePath.join(lab.project, `${user}.txt`), user);
    const progress = owner.watch((client) =>
      client["git.runStackedAction"]({
        actionId: NodeCrypto.randomUUID(),
        cwd: lab.project,
        action: "commit",
        threadId: thread,
        projectId: project,
      }),
    );
    await until("the commit", () =>
      progress.some((event) => event.kind === "action_finished" || event.kind === "action_failed"),
    );
    const commit = await lab.as(`git -C '${lab.project}' log -1 --format=%s`);
    check(`and so is ${user}'s commit`, commit === `By ${user}`, { commit, progress });
  }
  const forked = ThreadId.make(NodeCrypto.randomUUID());
  await b.dispatch({
    type: "thread.fork",
    createdBy: "user",
    creationSource: "web",
    commandId: id(),
    sourceThreadId: joinedA,
    targetThreadId: forked,
    sourcePoint: { type: "latest_stable" },
  });
  await b.send(forked, WHO);
  const fork = await b.settled(forked, (await b.projection(forked)).runs.length);
  const asked = lab.agentLog("bob").findLast((entry) => entry.event === "prompt")?.text ?? "";
  const forkedThread = JSON.stringify(await b.projection(forked));
  check(
    "B's fork of A's thread runs with B's sign-ins, and is told what was said",
    fork.includes(whoIs("bob")) && asked.includes("for Alice: claude=alice"),
    { fork, asked },
  );
  check(
    "and never tried A's session",
    !/could not fork|no conversation found/i.test(forkedThread),
    /.{200}could not fork.{200}/i.exec(forkedThread)?.[0],
  );

  section("Usage");
  await a.call((client) =>
    client["server.updateSettings"]({
      patch: {},
      providerInstanceMutation: {
        operation: "upsert",
        instanceId: providers.claude.instanceId,
        instance: { driver: ProviderDriverKind.make("claudeAgent"), usageAccess: "allowed" },
      },
    }),
  );
  const today = new Date().toISOString().slice(0, 10) as never;
  const tokens = async (from: Device) => {
    const summary = await from.call((client) =>
      client["server.getUsageSummary"]({
        sinceDay: today,
        untilDay: today,
        timeZone: "UTC",
        awaitRefresh: true,
      }),
    );
    return summary.buckets.map((bucket) => bucket.totals.uncachedInputTokens % 1000);
  };
  const turnsOf = (user: Person) =>
    lab
      .agentLog(user)
      .filter((entry) => entry.event === "prompt" && entry.provider === "claude" && entry.login);
  const [usedByA, usedByB] = [await tokens(a), await tokens(b)];
  check(
    "each sees what their own Claude account used",
    usedByA.reduce((sum, count) => sum + count, 0) === turnsOf("alice").length * 5 &&
      usedByB.reduce((sum, count) => sum + count, 0) === turnsOf("bob").length * 3,
    { usedByA, usedByB, a: turnsOf("alice").length, b: turnsOf("bob").length },
  );

  section("Coding agents that cannot keep people apart");
  const unsupported = ProviderInstanceId.make("someAgent");
  await a.call((client) =>
    client["server.updateSettings"]({
      patch: {},
      providerInstanceMutation: {
        operation: "upsert",
        instanceId: unsupported,
        instance: {
          displayName: "Some agent",
          driver: ProviderDriverKind.make("acpRegistry"),
          enabled: true,
          config: { source: "local", commandPath: "/bin/false", commandArgs: [] },
        },
      },
    }),
  );
  await a.call((client) =>
    client["server.updateSettings"]({
      patch: {},
      providerInstanceMutation: {
        operation: "upsert",
        instanceId: ProviderInstanceId.make("githubCopilot"),
        instance: { driver: ProviderDriverKind.make("githubCopilot"), enabled: true },
      },
    }),
  );
  for (const person of [a, b]) {
    const all = await until("the settings to apply", async () => {
      const list = await listed(person);
      return list.some((entry) => entry.instanceId === unsupported) && list;
    });
    const others = all.filter(
      ({ driver }) => !["claudeAgent", "codex", "antigravity", "cursor"].includes(driver),
    );
    check(
      `${person.label} sees every other one as unavailable, with the reason`,
      others.length > 5 &&
        others.every(
          (entry) =>
            entry.availability === "unavailable" && entry.unavailableReason?.includes("commons"),
        ),
      others.map(({ driver, availability, unavailableReason }) => [
        driver,
        availability,
        unavailableReason,
      ]),
    );
    const blocked = await person.newThread(project, "Unsupported");
    const outcome = await refused(
      person.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: id(),
        messageId: MessageId.make(NodeCrypto.randomUUID()),
        threadId: blocked,
        text: "SAY no",
        attachments: [],
        modelSelection: { instanceId: unsupported, model: "default" },
        deliveryIntent: "auto",
        dispatchMode: { type: "start_immediately" },
      }),
    );
    console.log(`      ${outcome}`);
    check(
      `${person.label} cannot work with one`,
      outcome !== undefined ||
        (await until("the turn to end", async () => {
          const run = (await person.projection(blocked)).runs.at(-1);
          return run?.completedAt !== null && run;
        }).then((run) => run?.status === "failed")),
      outcome,
    );
  }

  section("What signing in does not open up");
  const instanceId = providers.codex.instanceId;
  const denied = {
    install: await refused(b.call((client) => client["provider.install.start"]({ instanceId }))),
    method: await refused(
      b.call((client) => client["provider.auth.removeMethod"]({ instanceId, methodId: "x" })),
    ),
    settings: await refused(
      b.call((client) =>
        client["server.updateSettings"]({ patch: { enableProviderUpdateChecks: false } }),
      ),
    ),
  };
  check(
    "a member still cannot install, remove or set up providers",
    Object.values(denied).every((reason) => reason?.includes("scope")),
    denied,
  );

  for (const provider of PROVIDERS) {
    section(`${provider}: alternating turns`);
    const thread = await a.newThread(project, `With ${provider}`, "full-access", provider);
    const opening = `${WHO} # first with ${provider}`;
    await a.send(thread, opening);
    const first = await a.settled(thread);
    check("A's turn runs for A", first.includes(whoIs("alice")), first);
    const own = (await b.run({ type: "thread.join", threadId: thread })).threadId!;
    await b.send(own, opening);
    const second = await b.settled(own);
    check("B's turn runs for B, with B's sign-ins", second.includes(whoIs("bob")), second);
    await a.send(thread, "SAY third");
    await a.settled(thread, 2);
    await b.send(own, "SAY fourth");
    check("they keep alternating", (await b.settled(own, 2)).includes("fourth"));

    const asked = (user: Person, text: string) =>
      lab
        .agentLog(user)
        .find(
          (entry) =>
            entry.event === "prompt" && entry.provider === provider && entry.text.includes(text),
        )?.text ?? "";
    const instructions = "Reply in formal English.";
    check(
      "each agent gets the environment's instructions with its first prompt, once",
      asked(alice.user, opening).split(instructions).length === 2 &&
        asked(bob.user, opening).split(instructions).length === 2 &&
        !asked(alice.user, "SAY third").includes(instructions) &&
        !asked(bob.user, "SAY fourth").includes(instructions),
      [
        asked(alice.user, opening),
        asked(alice.user, "SAY third"),
        asked(bob.user, "SAY fourth"),
      ].map((text) => text.slice(0, 400)),
    );

    section(`${provider}: turns at the same time`);
    await a.send(thread, `HOLD ${hold(`${provider}-a`)}\n${WHO}`);
    await b.send(own, `HOLD ${hold(`${provider}-b`)}\n${WHO}`);
    const [aRun] = await Promise.all([runningRun(a, thread), runningRun(b, own)]);
    await Promise.all([
      prompted(alice.user, provider, `${provider}-a`),
      prompted(bob.user, provider, `${provider}-b`),
    ]);
    check(
      "both agents work at once, each with its own processes",
      running(alice.user, "sleep 100000") > 0 && running(bob.user, "sleep 100000") > 0,
      { alice: lab.processes(alice.user), bob: lab.processes(bob.user) },
    );
    release(`${provider}-b`);
    check("B's ends first", (await b.settled(own, 3)).includes("for Bob"));
    check(
      "A's still runs",
      (await a.projection(thread)).runs.find((run) => run.id === aRun.id)?.completedAt === null,
    );

    section(`${provider}: stopping`);
    check("B cannot stop A's whole thread", await refused(stop(b, thread)));
    await interrupt(b, thread, aRun.id);
    const interrupted = await ended(a, thread, aRun.id);
    check("B stops A's running turn", interrupted.status === "interrupted", interrupted);
    await until("A's command to end", () => running(alice.user, "sleep 100000") === 0, 20);
    await a.send(thread, WHO);
    check("A's next turn works", (await a.settled(thread, 4)).includes("for Alice"));

    await a.send(thread, `HOLD ${hold(`${provider}-never`)}`);
    const last = await runningRun(a, thread);
    await prompted(alice.user, provider, `${provider}-never`);
    await stop(a, thread);
    await ended(a, thread, last.id);
    check(
      "A's own Stop ends what the agent ran",
      await until("the command to end", () => running(alice.user, "sleep 100000") === 0, 20).catch(
        () => false,
      ),
      lab.processes(alice.user),
    );
  }

  section("Removal and shutdown");
  const theirs = [];
  for (const provider of PROVIDERS) {
    const thread = await a.newThread(project, `Ending ${provider}`, "full-access", provider);
    const own = (await b.run({ type: "thread.join", threadId: thread })).threadId!;
    await b.send(own, `HOLD ${hold("removed")}`);
    await prompted(bob.user, provider, "release-removed");
    await a.send(thread, `HOLD ${hold("shutdown")}`);
    await prompted(alice.user, provider, "release-shutdown");
    theirs.push(own);
  }
  const bobFolder = lab.folderOf("bob", "claude");
  await a.run({ type: "member.remove", memberId: lab.memberOf("bob") });
  check(
    "removing B ends their agents' work",
    await until("B's work to end", () => running(bob.user, "sleep 100000") === 0, 20).catch(
      () => false,
    ),
    lab.processes(bob.user),
  );
  const last = await Promise.all(
    theirs.map((threadId) =>
      until("the turn to end", async () => {
        const run = (await a.projection(threadId)).runs.at(-1);
        return run?.completedAt !== null && run?.status;
      }),
    ),
  );
  check(
    "and their turns",
    last.every((status) => status === "interrupted"),
    last,
  );
  check(
    "A's agents go on",
    running(alice.user, "sleep 100000") === PROVIDERS.length,
    lab.processes(alice.user),
  );
  check(
    "B's sign-ins are deleted, and A's stay",
    !NodeFS.existsSync(NodePath.dirname(bobFolder)) &&
      PROVIDERS.every((provider) => NodeFS.existsSync(`${lab.folderOf("alice", provider)}/login`)),
  );
  const everything = lab.log("agent") as unknown as ReadonlyArray<AgentRecord>;
  check(
    "the sign-ins planted in the default folders and in the server's environment were never used",
    everything.length > 50 && everything.every((entry) => entry.login !== PLANTED),
    everything.find((entry) => entry.login === PLANTED),
  );
  check(
    "and nobody's agent ever ran with someone else's",
    people.every(({ user }) =>
      lab.agentLog(user).every((entry) => entry.login === null || entry.login === user),
    ),
  );
  await a.disconnect();
  await lab.stop();
  check(
    "stopping the server ends every agent",
    await until(
      "the agents to end",
      () => lab.processes(alice.user).length + lab.processes(bob.user).length === 0,
      20,
    ).catch(() => false),
    [lab.processes(alice.user), lab.processes(bob.user)],
  );
  await b.disconnect();
} catch (error) {
  stopped(error);
} finally {
  await lab.stop();
}
finish(lab);
