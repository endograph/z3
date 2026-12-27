// oxlint-disable effecttsgo/node-builtin-import -- A lab script reports to the terminal.
/**
 * Whose account an agent runs under, through T3 Code's own Codex, Claude and ACP adapters:
 *   node scripts/multiplayer/providers.ts [--dir /workspace/z3-providers] [--port 4330]
 * MOCKED: the three CLIs. REAL: the adapters, their launchers, sudo, accounts and signals.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { conversationThreadId } from "../../packages/client-runtime/src/state/multiplayer.ts";
import { CommandId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";

import type { ProviderAuthState } from "@t3tools/contracts/providerSetup";

import { check, finish, known, refused, section, sharing, stopped } from "./checks.ts";
import { accounts, agentLog, as, Device, Lab, people, providers, until } from "./lab.ts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    dir: { type: "string", default: "/workspace/z3-providers" },
    port: { type: "string", default: "4330" },
  },
});
const run = NodeUtil.promisify(NodeChildProcess.execFile);
const lab = new Lab(options.dir, Number(options.port));
const [alice, bob] = people;
const PROVIDERS = ["codex", "claude", "agent"] as const satisfies ReadonlyArray<
  keyof typeof providers
>;

const hold = (name: string) => NodePath.join(lab.dir, `release-${name}`);
const release = (name: string) => as(bob.user, `touch '${hold(name)}'`);
const processes = (user: string) => as("root", `pgrep -u ${user} -a || true`);
const gone = (user: string) =>
  until(`${user}'s processes to end`, async () => (await processes(user)) === "", 20).then(
    () => true,
    () => false,
  );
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
const prompted = (user: string, provider: string, text: string) =>
  until(`${user}'s ${provider}`, async () =>
    (await agentLog(user)).some(
      (entry) =>
        entry.event === "prompt" && entry.provider === provider && entry.text.includes(text),
    ),
  );

try {
  await lab.prepare();
  await lab.start();
  const a = await lab.owner("A");
  const project = await a.setUp(lab.project);
  await a.run({
    type: "share",
    name: "Alice",
    osUser: accounts.owner,
    servicesUser: accounts.services,
  });
  await a.run({ type: "instructions.set", text: "Reply in formal English." });
  const invite = await a.run({
    type: "invite",
    name: "Bob",
    osUser: accounts.member,
    requiresApproval: false,
    ttlMinutes: 10,
  });
  const joined = await lab.join({ token: invite.token! });
  const b = await Device.connect(lab, "B", (await lab.pair(joined.credential!))!);
  const bState = sharing(b);
  await known(bState);

  section("Whose login a provider reports");
  const serverLogin = NodePath.join(process.env.HOME!, ".agent-double/login");
  NodeFS.rmSync(serverLogin);
  await as(bob.user, "mv ~/.agent-double/login ~/.agent-double/away");
  const refresh = (device: Device) =>
    device.call((client) => client["server.refreshProviders"]({}));
  const seen = async (device: Device, provider: "codex" | "claude") => {
    const { providers: listed } = await refresh(device);
    return listed.find((entry) => entry.instanceId === providers[provider].instanceId);
  };
  for (const provider of ["codex", "claude"] as const) {
    const [forA, forB] = [await seen(a, provider), await seen(b, provider)];
    check(
      `${provider}: A is signed in though the server's own account is not`,
      forA?.status === "ready" && forA.auth.email === `${alice.user}@${provider}.invalid`,
      forA,
    );
    check(
      `${provider}: B is signed out and sees nothing of A's login`,
      forB?.auth.status === "unauthenticated" &&
        !JSON.stringify(forB).includes(alice.user) &&
        forB.setup?.isPersonal === true,
      forB,
    );
  }
  const updates = b.watch((client) => client["subscribeServerConfig"]({}));
  await as(bob.user, "mv ~/.agent-double/away ~/.agent-double/login");
  check(
    "B's sign-in shows without asking",
    await until(
      "B's new login",
      () =>
        JSON.stringify(updates).includes(`${bob.user}@codex.invalid`) &&
        JSON.stringify(updates).includes(`${bob.user}@claude.invalid`),
      150,
    ).catch(() => false),
  );
  check("and A's never reached B", !JSON.stringify(updates).includes(`${alice.user}@c`));
  NodeFS.writeFileSync(serverLogin, "server-login");

  section("Signing in from Settings");
  type Auth = ProviderAuthState;
  /** One person's app on a provider's page: what it shows, and what its buttons send. */
  const page = (device: Device, provider: "codex" | "claude") => {
    const { instanceId } = providers[provider];
    const states: ReadonlyArray<Auth> = device.watch((client) =>
      client["provider.auth.subscribe"]({ instanceId }),
    );
    const at = (phase: Auth["phase"], flowId?: string | null) =>
      until(`${device.label}'s ${provider} sign-in to be ${phase}`, () =>
        states.findLast(
          (state) => state.phase === phase && (flowId === undefined || state.flowId === flowId),
        ),
      );
    return {
      states,
      at,
      start: async (methodId?: string) => {
        const { flowId } = await device.call((client) =>
          client["provider.auth.start"]({
            instanceId,
            callbackMode: "client",
            ...(methodId === undefined ? {} : { methodId }),
          }),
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
  const loginOf = (user: string) =>
    as(user, "stat -c %U ~/.agent-double/login 2>/dev/null || echo none");
  const signedOut = async (device: Device, provider: "codex" | "claude") =>
    (await seen(device, provider))?.auth.status === "unauthenticated";
  const [aClaude, bClaude] = [page(a, "claude"), page(b, "claude")];
  const [aCodex, bCodex] = [page(a, "codex"), page(b, "codex")];

  const idle = await b.newThread(project, "B's session", "full-access", "claude");
  const busy = await a.newThread(project, "A's session", "full-access", "claude");
  await b.send(idle, "SAY open");
  await b.settled(idle);
  await a.send(busy, `HOLD ${hold("sign-out")}\nSAY kept`);
  await prompted(alice.user, "claude", "release-sign-out");
  await bClaude.signOut();
  check(
    "B signs out, and A's login and running agent stay",
    (await loginOf(bob.user)) === "none" &&
      (await loginOf(alice.user)) === alice.user &&
      (await processes(alice.user)).includes("sleep 100000") &&
      !(await processes(bob.user)).includes("claude") &&
      NodeFS.existsSync(serverLogin),
    { b: await loginOf(bob.user), a: await loginOf(alice.user), run: await processes(bob.user) },
  );
  check("B's page says so at once", await signedOut(b, "claude"));
  await release("sign-out");
  check("A's turn ends as if nothing happened", (await a.settled(busy)).includes("kept"));
  await aCodex.signOut();
  check(
    "A signs out too",
    (await loginOf(alice.user)) === "none" && (await signedOut(a, "codex")),
    await loginOf(alice.user),
  );

  const [forA, forB] = await Promise.all([aClaude.start(), bClaude.start()]);
  check(
    "both sign in to Claude at once, each on a page of their own",
    forA.authorizationUrl?.endsWith(`for-${alice.user}`) &&
      forB.authorizationUrl?.endsWith(`for-${bob.user}`) &&
      !JSON.stringify(bClaude.states).includes(`for-${alice.user}`) &&
      !JSON.stringify(aClaude.states).includes(`for-${bob.user}`),
    { forA, forB },
  );
  check(
    "B cannot answer A's sign-in",
    await refused(bClaude.paste(forA.flowId!, "code-of-somebody")),
  );
  await bClaude.paste(forB.flowId!, "code-of-bob");
  await bClaude.at("succeeded");
  check(
    "B's code signs in B alone, in B's home",
    (await loginOf(bob.user)) === bob.user && (await loginOf(alice.user)) === "none",
  );
  await aClaude.paste(forA.flowId!, "wrong");
  const wrong = await aClaude.at("failed");
  check("a refused code says so", wrong.message?.includes("could not finish"), wrong);
  const device = await aCodex.start();
  check(
    "Codex shows A a code for the browser, from Codex's own sign-in",
    device.interaction?.type === "deviceCode" &&
      device.interaction.userCode === `CODE-${alice.user.toUpperCase()}`,
    device,
  );
  await as(alice.user, "touch ~/.agent-double/approved");
  await aCodex.at("succeeded");
  check(
    "and signs in A, in A's home",
    (await loginOf(alice.user)) === alice.user &&
      (await seen(a, "codex"))?.auth.email === `${alice.user}@codex.invalid`,
  );
  await bCodex.signOut();
  const key = await bCodex.start("apiKey");
  await b.call((client) =>
    client["provider.auth.respond"]({
      instanceId: providers.codex.instanceId,
      flowId: key.flowId!,
      interactionId: "apiKey",
      response: { type: "credentials", values: { apiKey: "sk-lab-key" } },
    }),
  );
  await bCodex.at("succeeded");
  check("B signs in to Codex with a key", (await loginOf(bob.user)) === bob.user);
  const launches = async (user: string) =>
    (await agentLog(user)).filter((entry) => entry.event.startsWith("sign-"));
  check(
    "the server's account neither signed in nor out",
    (await launches(process.env.USER ?? "runner")).length === 0 &&
      NodeFS.readFileSync(serverLogin, "utf8") === "server-login",
  );
  const { stdout: kept } = await run("grep", ["-rlaF", "sk-lab-key", lab.home]).catch(() => ({
    stdout: "",
  }));
  check("nor does T3 Code keep what they typed", kept === "", kept);

  section("What signing in does not open up");
  const instanceId = providers.codex.instanceId;
  const profile = {
    registration: { clientId: "oaiapp_lab" },
    credentials: {
      clientId: "oaiapp_lab",
      accessToken: "lab-access",
      refreshToken: null,
      idToken: "lab-id",
      issuer: "https://auth.openai.com",
      expiresAt: 4_000_000_000_000,
      earliestRefreshAt: null,
      scopes: [],
      subject: "lab",
      email: null,
    },
  };
  for (const [who, device] of [
    ["B", b],
    ["the owner", a],
  ] as const) {
    check(
      `${who} cannot bring in or take out a ChatGPT login that T3 Code would keep`,
      (await refused(
        device.call((client) =>
          client["provider.chatgpt.reconnect-profile"]({ instanceId, methodId: "chatgpt" }),
        ),
      )) &&
        (await refused(
          device.call((client) =>
            client["provider.chatgpt.import-profile"]({ instanceId, profile }),
          ),
        )),
    );
  }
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
    "B still cannot install, remove or set up providers",
    Object.values(denied).every((reason) => reason?.includes("scope")),
    denied,
  );
  check(
    "an agent whose login T3 Code cannot place offers no sign-in",
    (await refresh(b)).providers.find((entry) => entry.instanceId === providers.agent.instanceId)
      ?.setup?.canAuthenticate !== true,
  );

  for (const provider of PROVIDERS) {
    section(`${provider}: alternating turns`);
    const thread = await a.newThread(project, `With ${provider}`, "full-access", provider);
    await a.send(thread, "RUN id -un; echo $HOME");
    const first = await a.settled(thread);
    check("A's turn runs as A", first.includes(`${alice.user}\n/home/${alice.user}`), first);
    await b.send(thread, "RUN id -un; echo $HOME");
    const own = await until("B's own thread", () => {
      const found = conversationThreadId(bState()!, thread);
      return found !== thread && found;
    });
    const second = await b.settled(own);
    check("B's turn runs as B", second.includes(`${bob.user}\n/home/${bob.user}`), second);
    await a.send(thread, "SAY third");
    await a.settled(thread, 2);
    await b.send(thread, "SAY fourth");
    check("they keep alternating", (await b.settled(own, 2)).includes("fourth"));

    const asked = async (user: string, text: string) =>
      (await agentLog(user)).find(
        (entry) =>
          entry.event === "prompt" && entry.provider === provider && entry.text.includes(text),
      )?.text ?? "";
    const instructions = "Reply in formal English.";
    check(
      "each agent gets the environment's instructions with its first prompt, once",
      (await asked(alice.user, "echo $HOME")).split(instructions).length === 2 &&
        (await asked(bob.user, "echo $HOME")).split(instructions).length === 2 &&
        !(await asked(alice.user, "SAY third")).includes(instructions) &&
        !(await asked(bob.user, "SAY fourth")).includes(instructions),
      await asked(bob.user, "echo $HOME"),
    );

    section(`${provider}: turns at the same time`);
    await a.send(thread, `HOLD ${hold(`${provider}-a`)}\nRUN id -un`);
    await b.send(thread, `HOLD ${hold(`${provider}-b`)}\nRUN id -un`);
    const [aRun] = await Promise.all([runningRun(a, thread), runningRun(b, own)]);
    await Promise.all([
      prompted(alice.user, provider, `${provider}-a`),
      prompted(bob.user, provider, `${provider}-b`),
    ]);
    check(
      "both agents work at once, each with its own processes",
      (await processes(alice.user)).includes("sleep 100000") &&
        (await processes(bob.user)).includes("sleep 100000"),
      { alice: await processes(alice.user), bob: await processes(bob.user) },
    );
    await release(`${provider}-b`);
    check("B's ends first, as B", (await b.settled(own, 3)).includes(bob.user));
    check(
      "A's still runs",
      (await a.projection(thread)).runs.find((run) => run.id === aRun.id)?.completedAt === null,
    );

    section(`${provider}: stopping`);
    check("B cannot stop A's whole thread", await refused(stop(b, thread)));
    await interrupt(b, thread, aRun.id);
    const interrupted = await ended(a, thread, aRun.id);
    check("B stops A's running turn", interrupted.status === "interrupted", interrupted);
    await until(
      "A's command to end",
      async () => !(await processes(alice.user)).includes("sleep 100000"),
      20,
    );
    await a.send(thread, "RUN id -un");
    check("A's next turn works", (await a.settled(thread, 4)).includes(alice.user));

    await a.send(thread, `HOLD ${hold(`${provider}-never`)}`);
    const own2 = await runningRun(a, thread);
    await prompted(alice.user, provider, `${provider}-never`);
    await stop(a, thread);
    await ended(a, thread, own2.id);
    check(
      "A's own Stop ends what the agent ran",
      await until(
        "the command to end",
        async () => !(await processes(alice.user)).includes("sleep 100000"),
        20,
      ).catch(() => false),
      await processes(alice.user),
    );

    section(`${provider}: missing login`);
    await as(bob.user, "mv ~/.agent-double/login ~/.agent-double/away");
    const before = {
      alice: (await agentLog(alice.user)).filter((entry) => entry.event === "prompt").length,
      server: (await agentLog(process.env.USER ?? "runner")).length,
    };
    await b.send(thread, "SAY should not run");
    await b.settled(own, 4);
    const failed = (await b.projection(own)).runs.at(-1);
    check("without a login B's turn fails", failed?.status === "failed", failed);
    check(
      "and ran on nobody else's",
      (await agentLog(alice.user)).filter((entry) => entry.event === "prompt").length ===
        before.alice &&
        (await agentLog(process.env.USER ?? "runner"))
          .slice(before.server)
          .every((entry) => entry.event !== "prompt"),
    );
    await as(bob.user, "mv ~/.agent-double/away ~/.agent-double/login");
  }

  section("Identities over the whole run");
  for (const [person, other] of [
    [alice, bob],
    [bob, alice],
  ] as const) {
    const log = await agentLog(person.user);
    const uid = Number(await as(person.user, "id -u"));
    const launches = log.filter((entry) => entry.event === "launch");
    check(
      `${person.user}: every launch has the account's uid, home and login`,
      launches.length > 0 &&
        launches.every(
          (entry) =>
            entry.user === person.user &&
            entry.uid === uid &&
            entry.home === `/home/${person.user}` &&
            (entry.login === null || entry.login === `${person.user}-login`),
        ),
      launches,
    );
    check(
      `${person.user}: no launch saw the server's secrets`,
      launches.every((entry) => entry.secrets.length === 0),
      launches.map((entry) => entry.secrets),
    );
    const theirs = new Set((await agentLog(other.user)).map((entry) => entry.session));
    check(
      `${person.user}: no provider session is shared with ${other.user}`,
      log.every((entry) => entry.session === undefined || !theirs.has(entry.session)),
    );
  }
  check(
    "the server's own account never ran a prompt",
    (await agentLog(process.env.USER ?? "runner")).every((entry) => entry.event !== "prompt"),
    await agentLog(process.env.USER ?? "runner"),
  );

  section("Removal and shutdown");
  for (const provider of PROVIDERS) {
    const thread = await a.newThread(project, `Ending ${provider}`, "full-access", provider);
    await b.send(thread, `HOLD ${hold("removed")}`);
    await prompted(bob.user, provider, "release-removed");
    await a.send(thread, `HOLD ${hold("shutdown")}`);
    await prompted(alice.user, provider, "release-shutdown");
  }
  await a.run({ type: "member.remove", memberId: (await known(bState)).people.me });
  check("removing B ends every process of theirs", await gone(bob.user), await processes(bob.user));
  check(
    "A's three agents go on",
    (await processes(alice.user)).split("sleep 100000").length === 4,
    await processes(alice.user),
  );
  await a.disconnect();
  await lab.stop();
  check(
    "stopping the server ends every process of A's",
    await gone(alice.user),
    await processes(alice.user),
  );
  await b.disconnect();
} catch (error) {
  stopped(error);
} finally {
  await lab.stop();
}
finish(lab);
