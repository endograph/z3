// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- A lab script drives two real servers and reports to the terminal.
/**
 * A person's own environment and a shared one, and the one-way link between them:
 *   node scripts/multiplayer/links.ts [--dir /workspace/z3-links] [--port 4340]
 * T3 Code links over Tailscale or HTTPS, so the shared server gets an address in Tailscale's range
 * on this machine's own loopback interface; nothing leaves the machine. MOCKED: the providers.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { MCP_PEER_LINK_SOFTWARE_ID } from "@t3tools/contracts/auth";
import { CommandId, type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type MemberLinkAccess, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import { PEER_LINK_THREAD_STREAM_ROUTE } from "@t3tools/contracts/peerLink";

import { check, finish, known, refused, section, sharing, stopped } from "./checks.ts";
import {
  accounts,
  agentLog,
  as,
  Device,
  Lab,
  people,
  providers,
  sleep,
  TAILNET,
  takeTailnetAddress,
  until,
} from "./lab.ts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    dir: { type: "string", default: "/workspace/z3-links" },
    port: { type: "string", default: "4340" },
  },
});
const port = Number(options.port);
const personal = new Lab(`${options.dir}-personal`, port);
const shared = new Lab(options.dir, port + 10, TAILNET);
const [alice, bob] = people;
const self = process.env.USER ?? "runner";
const run = NodeUtil.promisify(NodeChildProcess.execFile);

/** The address the shared machine would reach the personal one at; counts what arrives there. */
const arrived: string[] = [];
const gate = NodeHttp.createServer((request, response) => {
  arrived.push(`${request.method} ${request.url}`);
  request.pipe(
    NodeHttp.request(
      {
        host: "127.0.0.1",
        port,
        path: request.url,
        method: request.method,
        headers: { ...request.headers, host: `[${TAILNET}]:${port + 20}` },
      },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      },
    ).on("error", () => response.destroy()),
  );
});
const gateUrl = `http://[${TAILNET}]:${port + 20}`;

const post = (
  origin: string,
  path: string,
  body: object | URLSearchParams,
  headers: Record<string, string> = {},
) =>
  fetch(`${origin}${path}`, {
    method: "POST",
    headers:
      body instanceof URLSearchParams
        ? { "content-type": "application/x-www-form-urlencoded", ...headers }
        : { "content-type": "application/json", ...headers },
    body: body instanceof URLSearchParams ? body : JSON.stringify(body),
  });

const REDIRECT = "http://127.0.0.1/t3code-peer-link";
/** Signs in to `/mcp` one step at a time, as a linking server or another outside agent does. */
async function signIn(decision: object, softwareId: string | undefined, headers = {}) {
  const origin = shared.origin;
  const registered = (await (
    await post(origin, "/oauth/mcp/register", {
      client_name: "Lab client",
      redirect_uris: [REDIRECT],
      ...(softwareId === undefined ? {} : { software_id: softwareId }),
    })
  ).json()) as { client_id: string };
  const verifier = NodeCrypto.randomBytes(32).toString("base64url");
  const resource = `${origin}/mcp`;
  const decided = await post(
    origin,
    "/oauth/mcp/decision",
    {
      authorization: {
        response_type: "code",
        client_id: registered.client_id,
        redirect_uri: REDIRECT,
        code_challenge: NodeCrypto.createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        state: "lab",
        resource,
      },
      decision,
    },
    headers,
  );
  const redirect = decided.ok
    ? ((await decided.json()) as { redirectTo: string }).redirectTo
    : undefined;
  const code = redirect === undefined ? null : new URL(redirect).searchParams.get("code");
  return {
    approved: code !== null,
    exchange: async () => {
      if (code === null) return undefined;
      const response = await post(
        origin,
        "/oauth/mcp/token",
        new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: REDIRECT,
          client_id: registered.client_id,
          code_verifier: verifier,
          resource,
        }),
      );
      return response.ok
        ? ((await response.json()) as { access_token: string }).access_token
        : undefined;
    },
  };
}
const mcpStatus = (origin: string, token: string) =>
  post(
    origin,
    "/mcp",
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "lab", version: "1" },
      },
    },
    { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" },
  ).then((response) => response.status);

const codeFrom = async (lab: Lab, token: string, purpose: object) =>
  (
    (await (
      await post(lab.origin, "/api/auth/pairing-token", purpose, {
        authorization: `Bearer ${token}`,
      })
    ).json()) as { credential: string }
  ).credential;

const tool = (name: string, input: object) => `TOOL ${name} ${JSON.stringify(input)}`;
const promptsOf = async (user: string) =>
  (await agentLog(user)).filter((entry) => entry.event === "prompt");

try {
  await takeTailnetAddress();
  await new Promise<void>((resolve) => gate.listen(port + 20, TAILNET, resolve));
  await shared.prepare();
  await personal.prepare();
  await run("sudo", ["-n", "chown", "-R", self, personal.project]);
  await shared.start();
  await personal.start();
  const personalId = (await personal.descriptor()).environmentId;
  const { environmentId: sharedId } = await shared.descriptor();

  const home = await personal.owner("Bob's laptop app");
  const homeProject = await home.setUp(personal.project);
  const work = await home.newThread(homeProject, "On the laptop");
  let a = await shared.owner("A");
  const project = await a.setUp(shared.project);
  const linkFrom = (code: string, access: MemberLinkAccess, expected: EnvironmentId = sharedId) =>
    home.call((client) =>
      client["peerLinks.link"]({
        url: shared.origin,
        pairingCode: code,
        access,
        expectedEnvironmentId: expected,
        expectedLabel: "the shared environment",
      }),
    );
  const personalLinks = async () =>
    (await home.call((client) => client["peerLinks.list"]({}))).links;
  const beginLink = async (device: Device, access: MemberLinkAccess = "approval-required") =>
    (
      await device.run({
        type: "link.begin",
        environmentId: personalId,
        label: "Bob's laptop",
        access,
      })
    ).token!;

  section("Before sharing");
  const codeForShared = () =>
    codeFrom(personal, home.token, { purpose: "peer-link", access: "auto" });
  const outward = async (code: string) =>
    a.call((client) =>
      client["peerLinks.link"]({ url: gateUrl, pairingCode: code, access: "auto" }),
    );
  await outward(await codeForShared());
  check("a personal environment links outward, through the counted address", arrived.length > 0);
  const share = () =>
    a.run({
      type: "share",
      name: "Alice",
      osUser: accounts.owner,
      servicesUser: accounts.services,
    });
  const heldBack = await refused(share());
  check("an environment with an outgoing link cannot be shared", heldBack?.includes("linked to"), {
    heldBack,
  });
  await a.call((client) => client["peerLinks.unlink"]({ environmentId: personalId }));
  const earlier = await (
    await signIn(
      {
        _tag: "pairing-code",
        access: "auto",
        code: await codeFrom(shared, a.token, { access: "auto" }),
      },
      undefined,
    )
  ).exchange();
  check("an outside agent signs in", (await mcpStatus(shared.origin, earlier!)) === 200);
  await share();
  check(
    "once shared, that agent is refused",
    (await mcpStatus(shared.origin, earlier!)) === 401,
    await mcpStatus(shared.origin, earlier!),
  );
  const settled = arrived.length;

  section("Joining");
  await a.run({ type: "instructions.set", text: "Reply in formal English." });
  const invite = async () =>
    (
      await a.run({
        type: "invite",
        name: "Bob",
        osUser: accounts.member,
        requiresApproval: false,
        ttlMinutes: 10,
        // B comes back to their own account after being removed.
        reuseAccounts: [accounts.member],
      })
    ).token!;
  const invitation = await invite();
  const preview = await shared.join({ invitation });
  check(
    "the invitation says what it is for before it is used",
    preview.status === "invited" &&
      preview.environmentId === sharedId &&
      preview.owner === "Alice" &&
      preview.instructions === "Reply in formal English.",
    preview,
  );
  const admit = async (token: string) =>
    (await shared.pair((await shared.join({ token })).credential!))!;
  const bobToken = await admit(invitation);
  let b = await Device.connect(shared, "B", bobToken);
  let bState = sharing(b);
  let aState = sharing(a);
  const bobId = (await known(bState)).people.me;
  let b2 = await Device.connect(
    shared,
    "B2",
    (await shared.pair((await b.run({ type: "device.link" })).token!))!,
  );
  check(
    "joining on two devices links nothing by itself",
    (await personalLinks()).length === 0 && bState()!.people.links.length === 0,
  );

  section("Codes that must not link");
  const unbound = await codeFrom(shared, a.token, { purpose: "peer-link", access: "auto" });
  check("one from the owner's own controls", await refused(linkFrom(unbound, "auto")));
  check("a malformed one", await refused(linkFrom("NOT-A-CODE", "auto")));
  check(
    "one asked for with less access",
    await refused(linkFrom(await beginLink(b, "read-only"), "auto")),
  );
  check(
    "one asked for with everything",
    await refused(beginLink(b, "full-access" as MemberLinkAccess)),
  );
  check(
    "one brought by an outside agent",
    !(
      await signIn(
        { _tag: "pairing-code", access: "auto", code: await beginLink(b, "auto") },
        undefined,
      )
    ).approved,
  );
  check(
    "an approval in the owner's browser",
    !(
      await signIn(
        { _tag: "browser-session", access: "auto", csrfToken: "x" },
        MCP_PEER_LINK_SOFTWARE_ID,
        { authorization: `Bearer ${a.token}` },
      )
    ).approved,
  );
  const kept = await beginLink(b);
  const elsewhere = await refused(linkFrom(kept, "approval-required", personalId));
  check("one for an address that answers as another environment", elsewhere, { elsewhere });
  const unreachable = await refused(
    home.call((client) =>
      client["peerLinks.link"]({
        url: `http://[${TAILNET}]:9`,
        pairingCode: kept,
        access: "approval-required",
        expectedEnvironmentId: sharedId,
      }),
    ),
  );
  check("one for an address nobody answers, with the reason", unreachable?.includes("reach"), {
    unreachable,
  });
  check(
    "none of them cost B their membership or left a link",
    (await personalLinks()).length === 0 &&
      (await b.projection(await a.newThread(project, "Still here"))).messages.length === 0,
  );

  section("One link, one way");
  const linked = await linkFrom(kept, "approval-required");
  check("the code still worked after those", linked.environmentId === sharedId, linked);
  check("it works once", await refused(linkFrom(kept, "approval-required")));
  const linkShown = await until("B's link", () => bState()?.people.links[0]);
  check(
    "B's devices see it, with its access",
    linkShown.environmentId === personalId &&
      linkShown.access === "approval-required" &&
      (await until("B2", () => sharing(b2)).then((read) => known(read))).people.links.length === 1,
    linkShown,
  );
  await sleep(500);
  check("A does not", aState()?.people.links.length === 0, aState()?.people.links);
  check(
    "the laptop reaches the shared environment",
    (await personalLinks())[0]?.status === "reachable",
  );
  await linkFrom(await beginLink(b), "approval-required");
  await sleep(500);
  check(
    "linking again replaces the link",
    bState()?.people.links.length === 1 && (await personalLinks()).length === 1,
    bState()?.people.links,
  );

  // Two apps of B's that joined at once, or one whose approval took a while.
  const late = await Promise.all(
    [await beginLink(b, "read-only"), await beginLink(b, "auto")].map((code, at) =>
      refused(
        home.call((client) =>
          client["peerLinks.link"]({
            url: shared.origin,
            pairingCode: code,
            access: at === 0 ? "read-only" : "auto",
            expectedEnvironmentId: sharedId,
            keepExisting: true,
          }),
        ),
      ),
    ),
  );
  await sleep(500);
  check(
    "a link offered while joining never replaces the one that is there",
    late.every((reason) => reason !== undefined) &&
      bState()?.people.links.length === 1 &&
      bState()?.people.links[0]?.access === "approval-required" &&
      (await personalLinks())[0]?.status === "reachable",
    { late, links: bState()?.people.links },
  );

  section("Work started from the laptop");
  let turns = 0;
  const ask = async (text: string) => {
    await home.send(work, text);
    turns += 1;
    return home.settled(work, turns);
  };
  const delegate = (task: string, target: object = {}) =>
    tool("delegate_task", {
      task,
      target: { environmentId: sharedId, projectId: project, model: "default", ...target },
    });
  /** The thread the last delegation started over there. */
  const remoteThread = async (): Promise<ThreadId> => {
    const { messages } = await home.projection(work);
    const answer = messages.findLast((message) => message.text.includes('"remoteChild":{'));
    if (answer === undefined) throw new Error(`Not delegated: ${messages.at(-1)?.text}`);
    return JSON.parse(answer.text).remoteChild.threadId;
  };
  const started = await ask(delegate("RUN id -un # marker-one"));
  const child = await remoteThread();
  const childAnswer = await b.settled(child);
  check("it runs in the shared environment as B", childAnswer.trim() === bob.user, {
    childAnswer,
    started,
  });
  const childThread = (await b.projection(child)).thread;
  check("with the access B chose", childThread.runtimeMode === "approval-required", childThread);
  check(
    "it is B's thread for everyone",
    aState()?.threads.get(child)?.memberId === bobId,
    aState()?.threads.get(child),
  );
  check(
    "nobody else's account or login was used",
    (await promptsOf(alice.user)).length === 0 &&
      (await promptsOf(self)).every((entry) => !/^RUN id -un # marker-one/m.test(entry.text)),
  );
  turns += 1;
  check(
    "the laptop's agent gets the result",
    await until("the result", async () =>
      (await promptsOf(self)).some(
        (entry) => entry.text.includes(bob.user) && !entry.text.includes("TOOL"),
      ),
    ).catch(() => false),
    (await promptsOf(self)).map((entry) => entry.text.slice(-400)),
  );
  await home.settled(work, turns);

  section("Questions and approvals stay with B");
  const pendingIn = (device: Device, threadId: ThreadId) =>
    until("a request", async () =>
      (await device.projection(threadId)).runtimeRequests.find(
        (request) => request.status === "pending",
      ),
    );
  const respond = (device: Device, threadId: ThreadId, requestId: string, answer: object) =>
    device.call((client) =>
      client["orchestration.dispatchCommand"]({
        type: "runtime-request.respond",
        commandId: CommandId.make(NodeCrypto.randomUUID()),
        threadId,
        requestId: requestId as never,
        ...answer,
      }),
    );
  for (const [kind, task, target, answer, expected] of [
    ["approval", "ASK May I? # marker-approval", {}, () => ({ decision: "accept" }), "yes"],
    [
      "question",
      "QUESTION Which colour marker-question",
      { providerInstanceId: providers.claude.instanceId, model: providers.claude.model },
      (question: string) => ({ answers: { [question]: "Green" } }),
      "Green",
    ],
  ] as const) {
    await ask(delegate(task, target));
    const threadId = await remoteThread();
    const request = await pendingIn(b, threadId);
    const before = (await promptsOf(self)).length;
    await sleep(6_000);
    check(
      `${kind}: B sees it on the shared environment`,
      (await pendingIn(b2, threadId)).id === request.id,
    );
    check(
      `${kind}: the laptop's agent is not woken to answer it`,
      (await promptsOf(self)).length === before,
      (await promptsOf(self)).slice(before).map((entry) => entry.text.slice(-600)),
    );
    const given = answer(
      JSON.stringify(request).match(/"questionId":"([^"]+)"/)?.[1] ??
        JSON.stringify(
          (await b.projection(threadId)).turnItems.find(
            (item) => item.type === "user_input_request",
          ),
        )?.match(/"questions":\[\{"id":"([^"]+)"/)?.[1] ??
        "",
    );
    check(`${kind}: A cannot answer it`, await refused(respond(a, threadId, request.id, given)));
    await respond(b2, threadId, request.id, given);
    const final = await b.settled(threadId);
    check(`${kind}: B answers from another device`, final.includes(expected), { final, given });
    turns += 1;
    await until("the result", async () =>
      (await promptsOf(self)).slice(before).some((entry) => entry.text.includes(expected)),
    ).catch(() => undefined);
    check(
      `${kind}: only then does the laptop hear the result`,
      (await promptsOf(self)).slice(before).some((entry) => entry.text.includes(expected)),
      (await promptsOf(self)).slice(before).map((entry) => entry.text.slice(-600)),
    );
    await home.settled(work, turns);
  }

  section("What the link cannot do");
  check(
    "ask for another device's or link's sign-in",
    (await refused(
      home
        .call((client) =>
          client["peerLinks.pairClient"]({ environmentId: sharedId } as never).pipe(
            (effect) => effect,
          ),
        )
        .then((result) => {
          if (JSON.stringify(result).includes("credential")) return result;
          throw new Error(JSON.stringify(result));
        }),
    )) !== undefined,
  );
  check(
    "or start a further link",
    (await refused(
      home
        .call((client) => client["peerLinks.pairLink"]({ environmentId: sharedId, access: "auto" }))
        .then((result) => {
          if (JSON.stringify(result).includes("credential")) return result;
          throw new Error(JSON.stringify(result));
        }),
    )) !== undefined,
  );
  const remoteServers = await ask(
    tool("t3_mcp_server_update", {
      environmentId: sharedId,
      name: "from-afar",
      server: { command: "true" },
    }),
  );
  check(
    "or change the shared environment's MCP servers",
    !remoteServers.includes('"servers"'),
    remoteServers,
  );

  section("Settings stay the owner's");
  const own = await b.newThread(project, "B's agent");
  const owners = await a.newThread(project, "A's agent");
  let bTurns = 0;
  const asB = async (text: string) => {
    await b.send(own, text);
    bTurns += 1;
    return b.settled(own, bTurns);
  };
  for (const [what, input] of [
    ["t3_mcp_server_update", { name: "planted", server: { command: "true" } }],
    ["t3_mcp_server_update", { projectId: project, name: "planted", server: { command: "true" } }],
    ["t3_environment_preferences_update", { enableProviderUpdateChecks: false }],
    ["t3_theme_set", { appearance: "dark" }],
  ] as const) {
    const answered = await asB(tool(what, input));
    check(
      `B's full-access agent cannot ${what}${"projectId" in input ? " for a project" : ""}`,
      answered.includes("only its owner"),
      answered,
    );
  }
  await a.send(
    owners,
    tool("t3_mcp_server_update", {
      name: "lab-tools",
      server: { command: "/bin/cat", args: [], eager: true },
    }),
  );
  const changed = await a.settled(owners);
  check("the owner's can", changed.includes("lab-tools"), changed);
  const toolsOf = async (device: Device, user: string) => {
    const thread = await device.newThread(project, `Tools of ${user}`);
    await device.send(thread, "SAY hello");
    await device.settled(thread);
    return (await agentLog(user)).findLast((entry) => entry.event === "tools")?.text ?? "";
  };
  const [aTools, bTools] = [await toolsOf(a, alice.user), await toolsOf(b, bob.user)];
  check(
    "a server saved in Settings reaches the owner's agent and not B's",
    aTools.includes("lab-tools") && !bTools.includes("lab-tools") && bTools.includes("t3-code"),
    { aTools, bTools },
  );

  section("Nothing goes out of the shared environment");
  const attempts = async (when: string) => {
    const code = await codeForShared();
    const rpc = {
      link: await refused(outward(code)),
      list: await a.call((client) => client["peerLinks.list"]({})),
      names: await a.call((client) => client["peerLinks.names"]({})),
      read: await a
        .call((client) =>
          client["peerLinks.threadHistoryPage"]({
            environmentId: personalId,
            threadId: work,
            cursor: "x",
          }),
        )
        .catch(String),
      pair: await a
        .call((client) =>
          client["peerLinks.pairLink"]({ environmentId: personalId, access: "auto" }),
        )
        .catch(String),
    };
    const move = await refused(
      a.call((client) =>
        client["threadHandoff.start"]({ threadId: owners, environmentId: personalId }),
      ),
    );
    const byAgent: Record<string, string> = {};
    for (const [device, threadId, who] of [
      [a, owners, "A"],
      [b, own, "B"],
    ] as const) {
      for (const [name, input] of [
        ["t3_environment_link", { url: gateUrl, pairingCode: code, access: "auto" }],
        ["t3_environment_links", {}],
        ["t3_thread_list", { environmentId: personalId }],
        ["t3_thread_read", { environmentId: personalId, threadId: work }],
        ["t3_thread_send", { environmentId: personalId, threadId: work, message: "hi" }],
        ["t3_thread_handoff", { environmentId: personalId }],
        ["delegate_task", { task: "SAY hi", target: { environmentId: personalId } }],
      ] as const) {
        const runs = (await device.projection(threadId)).runs.length;
        await device.send(threadId, tool(name, input));
        byAgent[`${who} ${name}`] = await device.settled(threadId, runs + 1);
      }
    }
    const cli = await shared
      .cli(["environment", "link", gateUrl, "--pairing-code", code, "--access", "auto"])
      .catch((error: unknown) => `refused: ${String(error)}`);
    check(
      `${when}: the app, both agents and the CLI are refused`,
      rpc.link?.includes("shared") &&
        cli.startsWith("refused") &&
        move !== undefined &&
        rpc.list.links.length === 0,
      { rpc, cli, move },
    );
    check(
      `${when}: agents are told so, or not offered the tool`,
      Object.values(byAgent).every((answer) =>
        /' not found|turned off on this machine|environment is shared/.test(answer),
      ),
      byAgent,
    );
    check(`${when}: no request reached the laptop`, arrived.length === settled, {
      arrived: arrived.slice(settled),
      byAgent,
    });
  };
  await attempts("while running");

  section("Across a restart, and unlinking");
  await Promise.all([a.disconnect(), b.disconnect(), b2.disconnect()]);
  await shared.stop();
  await shared.start();
  a = await shared.owner("A");
  b = await Device.connect(shared, "B", bobToken);
  b2 = await Device.connect(
    shared,
    "B2",
    (await shared.pair((await b.run({ type: "device.link" })).token!))!,
  );
  [aState, bState] = [sharing(a), sharing(b)];
  check("the link survives", (await known(bState)).people.links.length === 1);
  turns = (await home.projection(work)).runs.length;
  await ask(delegate("RUN id -un # marker-restart"));
  const later = await remoteThread();
  check("and still works as B", (await b.settled(later)).trim() === bob.user);
  turns += 1;
  await home.settled(work, turns);
  await attempts("after a restart");
  await home.call((client) => client["peerLinks.unlink"]({ environmentId: sharedId }));
  await until("the link to go", () => bState()?.people.links.length === 0);
  check("unlinking on the laptop ends it here", (await personalLinks()).length === 0);
  await b.disconnect();
  b = await Device.connect(shared, "B", bobToken);
  bState = sharing(b);
  await sleep(3_000);
  check(
    "and reconnecting does not bring it back",
    (await known(bState)).people.links.length === 0 && (await personalLinks()).length === 0,
  );

  section("Removing B between approval and sign-in");
  const pendingCode = await beginLink(b, "auto");
  const half = await signIn(
    { _tag: "pairing-code", access: "auto", code: await beginLink(b, "auto") },
    MCP_PEER_LINK_SOFTWARE_ID,
  );
  check("the link was approved", half.approved);
  await a.run({ type: "member.remove", memberId: bobId });
  check("its session is refused", (await half.exchange()) === undefined);
  check("and so is a code B still held", await refused(linkFrom(pendingCode, "auto")));

  section("Removing B during live work");
  await Promise.all([b.disconnect(), b2.disconnect()]);
  b = await Device.connect(shared, "B", await admit(await invite()));
  b2 = await Device.connect(
    shared,
    "B2",
    (await shared.pair((await b.run({ type: "device.link" })).token!))!,
  );
  bState = sharing(b);
  const again = (await known(bState)).people.me;
  check("B joins again as a new member", again !== bobId && again !== OWNER_MEMBER_ID);
  await linkFrom(await beginLink(b, "auto"), "auto");
  const raw = (await (
    await signIn(
      { _tag: "pairing-code", access: "auto", code: await beginLink(b, "auto") },
      MCP_PEER_LINK_SOFTWARE_ID,
    )
  ).exchange())!;
  check("a second session of B's is let in", (await mcpStatus(shared.origin, raw)) === 200);
  const never = NodePath.join(shared.dir, "release-never");
  turns = (await home.projection(work)).runs.length;
  await ask(delegate(`HOLD ${never} # marker-live`));
  const live = await remoteThread();
  await until("B's agent", async () =>
    (await promptsOf(bob.user)).some((entry) => entry.text.includes("marker-live")),
  );
  const stream = await fetch(`${shared.origin}${PEER_LINK_THREAD_STREAM_ROUTE}?thread=${live}`, {
    headers: { authorization: `Bearer ${raw}` },
  });
  let streamed = false;
  let streamEnded = false;
  const reading = (async () => {
    for await (const _ of stream.body!) streamed = true;
  })()
    .catch(() => {})
    .then(() => (streamEnded = true));
  await until("the thread stream", () => streamed);
  const seen = home.watch((client) =>
    client["peerLinks.subscribeThread"]({ environmentId: sharedId, threadId: live }),
  );
  await until("the laptop's own reading", () => seen.length > 0);
  await a.run({ type: "member.remove", memberId: again });
  await until("both devices to be cut off", () => b.closed && b2.closed, 15);
  check("both devices are cut off", true);
  check(
    "the open thread stream ends",
    await until("the stream to end", () => streamEnded, 10).catch(() => false),
  );
  void reading;
  check("the link's session is refused", (await mcpStatus(shared.origin, raw)) === 401);
  check(
    "no process of B's is left",
    (await as("root", `pgrep -u ${bob.user} -a || true`)) === "",
    await as("root", `pgrep -u ${bob.user} -a || true`),
  );
  const denied = await home
    .call((client) =>
      client["peerLinks.threadHistoryPage"]({
        environmentId: sharedId,
        threadId: live,
        cursor: "x",
      }),
    )
    .catch(String);
  check("the laptop can no longer read there", typeof denied === "string", denied);
  const prompts = (await promptsOf(bob.user)).length;
  await home.settled(work, turns + 1).catch(() => {});
  turns = (await home.projection(work)).runs.length;
  const after = await ask(delegate("RUN id -un # marker-after"));
  await sleep(2_000);
  check(
    "or start work there",
    (await promptsOf(bob.user)).length === prompts &&
      (await promptsOf(alice.user)).every(
        (entry) => !/^RUN id -un # marker-after/m.test(entry.text),
      ),
    after,
  );
  check(
    "A still sees B's thread, attributed",
    aState()?.threads.get(live)?.memberId === again &&
      (await a.projection(live)).messages.length > 0,
  );
  check(
    "no request ever reached the laptop from the shared environment",
    arrived.length === settled,
    {
      arrived: arrived.slice(settled),
    },
  );
  await Promise.all([a.disconnect(), home.disconnect()]);
} catch (error) {
  stopped(error);
} finally {
  await Promise.all([shared.stop(), personal.stop()]);
  gate.close();
}
finish(shared);
