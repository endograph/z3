// oxlint-disable effecttsgo/node-builtin-import -- A lab script drives real servers and browsers and reports to the terminal.
/**
 * Sharing a new machine and inviting someone without leaving a thread, and who may not ask for it:
 *   node scripts/multiplayer/ask-screens.ts [--dir /workspace/z3-ask-screens] [--port 4380] [--out <folder>]
 * The agent double says and runs what a real agent would after reading `t3_sharing_read`.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import type { TurnItemId } from "@t3tools/contracts/baseSchemas";

import { openBrowser } from "./browser.ts";
import { check, finish, known, refused, section, sharing, stopped } from "./checks.ts";
import { accounts, agentLog, Device, Lab, TAILNET, takeTailnetAddress, until } from "./lab.ts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    dir: { type: "string", default: "/workspace/z3-ask-screens" },
    port: { type: "string", default: "4380" },
    out: { type: "string" },
  },
});
const run = NodeUtil.promisify(NodeChildProcess.execFile);
const port = Number(options.port);
const self = process.env.USER ?? "runner";
const personal = new Lab(`${options.dir}-personal`, port);
const shared = new Lab(options.dir, port + 10, TAILNET);
const REPO = NodePath.resolve(import.meta.dirname, "../..");

const tool = (name: string, input: object) => `TOOL ${name} ${JSON.stringify(input)}`;
const ASK = "t3_sharing_request";

await takeTailnetAddress();
await shared.prepare();
await personal.prepare();
await run("sudo", ["-n", "chown", "-R", self, personal.project]);
await shared.start();
await personal.start();
const { open, shot, failed, close } = await openBrowser(
  options.out ?? NodePath.join(options.dir, "screens"),
);

try {
  const { environmentId: sharedId } = await shared.descriptor();
  const { environmentId: personalId } = await personal.descriptor();
  const host = await shared.owner("The machine's console");
  await host.call((client) =>
    client["server.updateSettings"]({ patch: { environmentName: "Family machine" } }),
  );
  const project = await host.setUp(shared.project);
  const hostState = sharing(host);
  const home = await personal.owner("Alice's script");
  await home.call((client) =>
    client["server.updateSettings"]({ patch: { environmentName: "Alice's laptop" } }),
  );
  const homeProject = await home.setUp(personal.project);

  /** One turn of the agent in `threadId`, and what it said. */
  const turn = async (device: Device, threadId: Parameters<Device["send"]>[0], text: string) => {
    const { length } = (await device.projection(threadId)).runs;
    await device.send(threadId, text);
    return device.settled(threadId, length + 1);
  };
  /** Answers a card, and waits for the agent to have heard. */
  const answered = async (threadId: Parameters<Device["send"]>[0], press: () => Promise<void>) => {
    const { length } = (await home.projection(threadId)).runs;
    await press();
    await home.settled(threadId, length + 1);
  };
  const machine = {
    environmentId: sharedId,
    host: {
      url: shared.origin,
      ownerName: "Alice",
      ownerAccount: accounts.owner,
      servicesAccount: accounts.services,
    },
    invite: { name: "Bob", account: accounts.member, requiresApproval: true },
    reason: "The machine is ready: three accounts, one folder for the project.",
  };

  section("What an agent cannot have shared");
  const other = await home.newThread(homeProject, "Attempts");
  const own = await turn(home, other, tool(ASK, { ...machine, environmentId: personalId }));
  check("the environment it runs in", own.includes("stays the user's alone"), own);
  const unnamed = await turn(home, other, tool(ASK, { ...machine, environmentId: undefined }));
  check("a machine it did not identify", unnamed.includes("Pass environmentId"), unnamed);
  const doubled = await turn(
    home,
    other,
    tool(ASK, { ...machine, invite: { name: "Bob", account: accounts.owner } }),
  );
  check("two people in one account", doubled.includes("account of their own"), doubled);
  const plain = await turn(
    home,
    other,
    tool(ASK, { ...machine, host: { ...machine.host, url: "http://machine.example" } }),
  );
  check("an address that carries the code in the clear", plain.includes("https"), plain);
  const used = await refused(
    home.run({
      type: "share",
      name: "Alice",
      osUser: accounts.owner,
      servicesUser: accounts.services,
      expectUnused: true,
    }),
  );
  check("an environment someone already works in", used?.includes("already works"), { used });
  check(
    "none of these left a card behind",
    (await home.projection(other)).turnItems.every((item) => item.type !== "link_request"),
  );

  section("One request in a thread");
  const thread = await home.newThread(homeProject, "Share an environment with Bob");
  const guide = await turn(
    home,
    thread,
    ["Can you set up a new shared environment and invite Bob?", tool("t3_sharing_read", {})].join(
      "\n",
    ),
  );
  check(
    "the agent reads that nobody shares this one, and how to prepare another",
    guide.includes('"shared":false') && guide.includes("Prepare a separate Linux machine"),
    guide,
  );
  const asked = await turn(home, thread, `SAY The machine is ready.\n${tool(ASK, machine)}`);
  const pairingFile = /"pairingFile":"([^"]+)"/.exec(asked)?.[1] ?? "";
  check("it gets a file for the pairing code and no code", pairingFile !== "", asked);

  const alice = await open("alice");
  await alice.goto(
    `${personal.origin}/pair#token=${(await home.run({ type: "device.link" })).token}`,
  );
  await alice.getByText("Share an environment with Bob").first().click();
  const card = alice.locator("[data-sharing-request]").last();
  await card.locator("[data-member-link-option]").waitFor();
  await shot(alice, "the-card-in-the-thread");
  const shown = await card.innerText();
  check(
    "the card names the machine, the accounts and the person",
    [shared.origin, accounts.owner, accounts.member, accounts.services].every((part) =>
      shown.includes(part),
    ),
    shown,
  );
  check(
    "it offers to let her own agents work there",
    await card.getByRole("checkbox").first().isChecked(),
  );
  const go = card.getByRole("button", { name: "Share and create invitation" });
  await go.click();
  await card.getByRole("alert").waitFor();
  await shot(alice, "before-the-agent-brought-the-code");
  check(
    "nothing is shared before the code is there",
    (await card.getByRole("alert").innerText()).includes("has not brought") &&
      (await known(hostState)).people.shared === false,
  );

  const pairing = `node ${REPO}/apps/server/src/bin.ts pair --ttl 1h --base-dir ${shared.home}`;
  const wrote = await turn(home, thread, `RUN cd ${REPO} && ${pairing} > "${pairingFile}"`);
  const code = /token=([\w-]+)/.exec(NodeFS.readFileSync(pairingFile, "utf8"))?.[1] ?? "";
  check("the agent hands the code over unseen", code !== "" && !wrote.includes(code), wrote);

  await go.click();
  const invitation = alice.locator("[data-open-invitation]");
  await invitation.waitFor();
  const link = await invitation.getByRole("textbox").first().inputValue();
  await shot(alice, "the-link-only-she-sees");
  const token = /token=([\w-]+)/.exec(link)?.[1] ?? "";
  check(
    "one press shared the machine and made the invitation",
    link.startsWith(`${shared.origin}/join#token=`) &&
      hostState()?.people.shared === true &&
      hostState()?.people.invites.length === 1,
    { link, people: hostState()?.people },
  );
  const links = await until("the link of her own", async () => {
    const list = (await home.call((client) => client["peerLinks.list"]({}))).links;
    return list.length > 0 && list;
  });
  check("and linked her laptop to it as herself", links[0]?.environmentId === sharedId, links);
  check("her laptop's own environment stays personal", !(await sharedBy(home)));
  check("the code's file is gone", !NodeFS.existsSync(pairingFile));

  section("The invitation, from the same card");
  const bob = await open("bob");
  await bob.goto(link);
  await bob.getByRole("button", { name: "Join", exact: true }).click();
  const joinCode = (await bob.locator("[data-join-code]").innerText()).trim();
  await invitation.getByText(joinCode).waitFor();
  await shot(alice, "bob-is-at-the-door");
  await invitation.getByRole("button", { name: "Approve" }).click();
  await bob.getByText("sample").first().waitFor();
  await invitation.waitFor({ state: "detached" });
  await shot(alice, "done-in-the-thread");
  await shot(bob, "bob-is-in");
  const bobId = (await until("Bob", () =>
    hostState()?.people.members.find((member) => member.name === "Bob"),
  ))!.id;

  section("Nothing secret stayed behind");
  const { stdout: found } = await run("bash", [
    "-c",
    `grep -rlaF -e "$1" -e "$2" "$3" "$HOME/.agent-double" || true`,
    "scan",
    code,
    token,
    personal.home,
  ]);
  check("neither code is in her database, logs or agent's memory", found === "", { found });
  const told =
    (await agentLog(self)).findLast(
      (entry) => entry.event === "prompt" && entry.text.includes(sharedId),
    )?.text ?? "";
  check(
    "the agent hears that it is done, and no address of the invitation",
    told.includes("is now a shared environment") && !told.includes("/join"),
    told,
  );

  section("Someone for an environment that is shared already");
  await home.settled(thread);
  await host.run({ type: "member.remove", memberId: bobId });
  await turn(home, thread, tool(ASK, { invite: { name: "Carol", account: accounts.member } }));
  const again = alice.locator("[data-sharing-request]").last();
  await again.getByText("Invite Carol to Family machine").waitFor();
  const create = again.getByRole("button", { name: "Create invitation" });
  const warned = await again.innerText();
  check("Bob's old account is not given out silently", await create.isDisabled(), warned);
  await shot(alice, "carol-would-get-bobs-account");
  await again.getByRole("checkbox").last().click();
  await answered(thread, () => create.click());
  await invitation.waitFor();
  check(
    "it is once she says so",
    (await until("the invitation", () =>
      hostState()?.people.invites.find((invite) => invite.name === "Carol"),
    )) !== undefined,
  );
  const first = hostState()!.people.invites[0]!.id;
  await alice.reload();
  await alice.getByRole("button", { name: "Create a new link" }).waitFor();
  await shot(alice, "after-a-reload-the-link-is-gone");
  await invitation.getByRole("checkbox").last().click();
  await alice.getByRole("button", { name: "Create a new link" }).click();
  await invitation.getByRole("textbox").first().waitFor();
  const carols = await until("the new link's invitation", () => {
    const { invites } = hostState()!.people;
    return invites.length === 1 && invites[0]!.id !== first && invites[0]!.id;
  });
  check("a new link replaces the one she asked to replace", true);

  await turn(home, thread, tool(ASK, { invite: { name: "Dave", account: accounts.member } }));
  await again.getByText("Invite Dave to Family machine").waitFor();
  await again.getByText("There already is an invitation for this Linux account").waitFor();
  await again.getByRole("checkbox").last().click();
  await shot(alice, "dave-would-end-carols-invitation");
  check(
    "a card for the same account shows Carol's invitation and waits for her to settle it",
    (await create.isDisabled()) &&
      (await again.getByRole("button", { name: "Revoke" }).count()) === 1,
    await again.innerText(),
  );
  await answered(thread, () => again.getByRole("button", { name: "Decline" }).click());
  check(
    "Carol's invitation is as it was",
    hostState()?.people.invites.length === 1 && hostState()?.people.invites[0]?.id === carols,
    hostState()?.people.invites,
  );

  section("A machine that this app knows already");
  const elsewhere = `http://[${TAILNET}]:${port + 19}`;
  await turn(
    home,
    thread,
    tool(ASK, {
      ...machine,
      host: { ...machine.host, url: elsewhere },
      invite: { name: "Mallory", account: "mallory" },
    }),
  );
  await again.getByText(elsewhere).first().waitFor();
  await again.getByRole("alert").waitFor();
  await shot(alice, "not-the-machine-it-says");
  check(
    "a card that names it with another address does nothing",
    (await go.last().isDisabled()) &&
      (await again.getByRole("alert").innerText()).includes("nothing was shared"),
    await again.innerText(),
  );
  await answered(thread, () => again.getByRole("button", { name: "Let the agent fix it" }).click());
  check(
    "the agent hears why, and nobody was invited",
    ((await agentLog(self)).findLast((entry) => entry.event === "prompt")?.text ?? "").includes(
      "already has the environment",
    ) && hostState()?.people.invites.length === 1,
    hostState()?.people.invites,
  );

  section("Every open invitation");
  await turn(home, thread, tool(ASK, {}));
  await again.getByText("Invitations to Family machine").waitFor();
  await shot(alice, "every-open-invitation");
  await again.getByRole("button", { name: "Decline" }).click();
  await host.run({ type: "invite.revoke", inviteId: hostState()!.people.invites[0]!.id });

  section("Who may not ask");
  const admitted = await host.run({
    type: "invite",
    name: "Bob",
    osUser: accounts.member,
    requiresApproval: false,
    ttlMinutes: 10,
    reuseAccounts: [accounts.member],
  });
  const b = await Device.connect(
    shared,
    "Bob's device",
    (await shared.pair((await shared.join({ token: admitted.token! })).credential!))!,
  );
  const bobs = await b.newThread(project, "Bob's agent");
  const invite = { invite: { name: "Mallory", account: "mallory" } };
  const member = await turn(b, bobs, tool(ASK, invite));
  check("a member's agent", member.includes("only its owner"), member);
  const reading = await turn(b, bobs, tool("t3_sharing_read", {}));
  check(
    "who can still ask who is in, and sees no invitations or past accounts",
    reading.includes('"Alice"') &&
      reading.includes('"invitations":[]') &&
      reading.includes('"accountsUsedBefore":[]'),
    reading,
  );
  const memberOpens = await refused(
    b.run({ type: "host.open", turnItemId: "turn-item:any" as TurnItemId }),
  );
  check("a member, for a code", memberOpens?.includes("Only the owner"), { memberOpens });
  const owners = await host.newThread(project, "Alice's agent there");
  const nested = await turn(host, owners, tool(ASK, { ...machine, environmentId: personalId }));
  check(
    "the owner's agent in a shared environment, for another machine",
    nested.includes("shared already"),
    nested,
  );
  await turn(
    home,
    other,
    tool("delegate_task", {
      task: tool(ASK, invite),
      target: { environmentId: sharedId, projectId: project },
    }),
  );
  const child = await until(
    "the linked work",
    async () =>
      /"threadId":"([^"]+)"/.exec(
        (await home.projection(other)).messages.findLast((message) =>
          message.text.includes('"remoteChild":{'),
        )?.text ?? "",
      )?.[1],
  );
  const linked = await host.settled(child as typeof other);
  check("work that came over a link", /linked|another environment/i.test(linked), linked);
  check(
    "none of them left a card",
    hostState()?.people.invites.length === 0 &&
      (await agentLog(accounts.member)).length > 0 &&
      (await b.projection(bobs)).turnItems.every((item) => item.type !== "link_request"),
  );

  await Promise.all([host.disconnect(), home.disconnect(), b.disconnect()]);
} catch (error) {
  await failed(error);
  stopped(error);
} finally {
  await close();
  await personal.stop();
  await shared.stop();
}
finish(shared);

async function sharedBy(device: Device) {
  return (await known(sharing(device))).people.shared;
}
