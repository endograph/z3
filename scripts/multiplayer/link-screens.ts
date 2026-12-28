// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- A lab script reports to the terminal.
/**
 * Joins a shared environment from inside a person's own web app, links it, and saves screenshots:
 *   node scripts/multiplayer/link-screens.ts [--dir /workspace/z3-link-screens] [--port 4360] [--out <folder>]
 * The shared server is only reachable through a proxy that can refuse just the link.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { openBrowser } from "./browser.ts";
import { check, finish, section, sharing, stopped } from "./checks.ts";
import { accounts, Lab, patience, TAILNET, takeTailnetAddress, until } from "./lab.ts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    dir: { type: "string", default: "/workspace/z3-link-screens" },
    port: { type: "string", default: "4360" },
    out: { type: "string" },
  },
});
const run = NodeUtil.promisify(NodeChildProcess.execFile);
const port = Number(options.port);
const personal = new Lab(`${options.dir}-personal`, port);
const shared = new Lab(options.dir, port + 10);
const origin = `http://[${TAILNET}]:${port + 20}`;

let refuseLinks = true;
/** How the shared machine can be reached. Slow answers come one by one, so a sync can be seen. */
let network: "up" | "slow" | "down" = "up";
const SLOW_MS = 1_200;
const sockets = new Set<NodeNet.Socket>();
const setNetwork = (next: typeof network) => {
  network = next;
  for (const socket of sockets) socket.destroy();
};
const proxy = NodeHttp.createServer((request, response) => {
  if (network === "down") {
    request.destroy();
    return;
  }
  if (refuseLinks && request.url?.startsWith("/oauth/mcp/")) {
    response.writeHead(503).end();
    return;
  }
  request.pipe(
    NodeHttp.request(
      {
        host: shared.host,
        port: port + 10,
        path: request.url,
        method: request.method,
        headers: request.headers,
      },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      },
    ).on("error", () => response.destroy()),
  );
}).on("upgrade", (request, socket: NodeNet.Socket, head) => {
  if (network === "down") {
    socket.destroy();
    return;
  }
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
  const upstream = NodeNet.connect(port + 10, shared.host, () => {
    const headers = Array.from({ length: request.rawHeaders.length / 2 }, (_, index) =>
      request.rawHeaders.slice(index * 2, index * 2 + 2).join(": "),
    );
    upstream.write(`GET ${request.url} HTTP/1.1\r\n${headers.join("\r\n")}\r\n\r\n`);
    upstream.write(head);
    if (network === "slow") {
      let due = 0;
      upstream.on("data", (data) => {
        due = Math.max(due, performance.now()) + SLOW_MS;
        setTimeout(() => socket.write(data), due - performance.now());
      });
    } else {
      upstream.pipe(socket);
    }
    socket.pipe(upstream);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});

await takeTailnetAddress();
await shared.prepare();
await personal.prepare();
await run("sudo", ["-n", "chown", "-R", process.env.USER ?? "runner", personal.project]);
await shared.start();
await personal.start();
await new Promise<void>((resolve) => proxy.listen(port + 20, TAILNET, resolve));
const { open, shot, failed, close } = await openBrowser(
  options.out ?? NodePath.join(options.dir, "screens"),
);

try {
  const alice = await shared.owner("Alice's script");
  const people = sharing(alice);
  const project = await alice.setUp(shared.project);
  await alice.run({
    type: "share",
    name: "Alice",
    osUser: accounts.owner,
    servicesUser: accounts.services,
  });
  await alice.run({ type: "instructions.set", text: "Say what you changed, and why." });
  const home = await personal.owner("Bob's script");
  for (const [device, environmentName] of [
    [alice, "Team machine"],
    [home, "Bob's laptop"],
  ] as const) {
    await device.call((client) => client["server.updateSettings"]({ patch: { environmentName } }));
  }
  await home.setUp(personal.project);
  const links = async () => (await home.call((client) => client["peerLinks.list"]({}))).links;
  const signIn = async (name: string) => {
    const page = await open(name);
    await page.goto(
      `${personal.origin}/pair#token=${(await home.run({ type: "device.link" })).token}`,
    );
    await page.getByText("sample").first().waitFor();
    return page;
  };
  const add = async (page: Awaited<ReturnType<typeof open>>, url: string) => {
    await page.goto(`${personal.origin}/settings/connections`);
    await page.getByRole("button", { name: "Add environment" }).first().click();
    const host = page.getByRole("dialog").getByRole("textbox").first();
    await host.waitFor();
    await host.fill(url);
  };

  section("Joining inside the app");
  const bob = await signIn("bob");
  const { token } = await alice.run({
    type: "invite",
    name: "Bob",
    osUser: accounts.member,
    requiresApproval: true,
    ttlMinutes: 10,
  });
  const guest = await open("guest");
  await guest.goto(`${origin}/join#token=${token}`);
  await guest.locator("[data-invitation]").waitFor();
  await shot(guest, "the-invitation-in-a-browser");
  check(
    "the environment's own page guesses no environment to link",
    (await guest.locator("[data-member-link-option]").count()) === 0,
  );
  await add(bob, `${origin}/join#token=${token}`);
  await bob.locator("[data-invitation]").waitFor();
  const option = bob.locator("[data-member-link-option]");
  await option.waitFor();
  await bob.waitForTimeout(500 * patience);
  await shot(bob, "bob-reads-the-invitation");
  const read = await bob.locator("[data-invitation]").innerText();
  check(
    "it names the owner and gives the instructions",
    read.includes("Alice") && read.includes("Say what you changed, and why."),
    read,
  );
  check(
    "linking is offered and on, with every action approved",
    (await option.getByRole("checkbox").isChecked()) &&
      (await option.innerText()).includes("Supervised"),
    await option.innerText(),
  );
  await bob.getByRole("button", { name: "Join", exact: true }).click();
  const code = await bob.locator("[data-join-code]").innerText();
  await shot(bob, "bob-waits-inside-his-app");
  const invite = await until("the waiting device", () =>
    people()?.people.invites.find((entry) => entry.claim?.code === code),
  );
  await alice.run({ type: "invite.answer", inviteId: invite.id, approve: true, code });
  await bob.getByText("is not linked").waitFor();
  await shot(bob, "bob-is-in-without-a-link");
  check("a refused link leaves the membership", (await links()).length === 0);

  section("Trying the link again");
  const { environmentId: sharedId } = await shared.descriptor();
  const { environmentId: personalId } = await personal.descriptor();
  await bob.goto(`${personal.origin}/settings/access?machine=${sharedId}`);
  await bob.getByRole("button", { name: "Link", exact: true }).click();
  await bob.getByText("Not linked:").waitFor();
  await bob.getByText("Not linked:").scrollIntoViewIfNeeded();
  await shot(bob, "bob-sees-why-in-settings");
  refuseLinks = false;
  await bob.getByRole("button", { name: "Retry", exact: true }).click();
  await bob.getByRole("button", { name: "Unlink", exact: true }).waitFor();
  await shot(bob, "bob-is-linked");
  const linked = await links();
  check(
    "one link, to the shared environment, with the default access",
    linked.length === 1 &&
      linked[0]?.environmentId === sharedId &&
      linked[0].access === "approval-required",
    linked,
  );
  check(
    "the shared environment's own controls offer no link outward",
    (await bob.getByText("Linked environments").count()) === 0,
  );
  await bob.goto(`${personal.origin}/settings/access?machine=${personalId}`);
  await bob.getByText("Bob's script").first().waitFor();
  await shot(bob, "bobs-own-environment-stays-personal");
  await bob.goto(`${personal.origin}/settings/access?machine=${sharedId}`);
  await bob.getByRole("button", { name: "Unlink", exact: true }).click();
  await bob
    .getByRole("alertdialog")
    .getByRole("button")
    .last()
    .click({ timeout: 5_000 })
    .catch(() => {});
  await bob.getByRole("button", { name: "Link", exact: true }).waitFor();
  check("unlinking ends it", (await links()).length === 0);

  section("Another app of Bob's");
  const own = people()!.people.members.find((member) => member.name === "Bob")!;
  const other = await signIn("bob-again");
  const { token: pairing } = await alice.run({ type: "device.link", memberId: own.id });
  await add(other, `${origin}/pair#token=${pairing}`);
  await other.getByRole("dialog").getByRole("button", { name: "Add environment" }).click();
  await other.getByText("You joined a shared environment").waitFor();
  await other.waitForTimeout(500 * patience);
  await shot(other, "bob-is-offered-a-link");
  await other.locator("[data-member-link-option]").getByRole("checkbox").click();
  await other.getByRole("button", { name: "Done", exact: true }).click();
  await other.getByText("You joined a shared environment").waitFor({ state: "detached" });
  check("declining links nothing", (await links()).length === 0);

  section("Both environments in the sidebar");
  for (const [title, text] of [
    ["Plan the demo", "SAY The demo starts at nine."],
    ["Check the numbers", "SAY They add up."],
    ["Write the invitation", "SAY Here is a draft."],
  ] as const) {
    const thread = await alice.newThread(project, title);
    await alice.send(thread, text);
    await alice.settled(thread);
  }
  const row = bob.getByTestId("environments-row");
  const listed = bob.getByTestId("environment-thread");
  const mine = bob.locator('[data-testid="environment-thread"][data-mine="true"]');
  const openShared = async () => {
    await row.click();
    await bob.getByRole("menuitem", { name: "Team machine" }).click();
    await listed.first().waitFor();
  };
  const both = async (name: string) => {
    await shot(bob, name);
    await bob.emulateMedia({ colorScheme: "dark" });
    await bob.waitForTimeout(500 * patience);
    await shot(bob, `${name}-dark`);
    await bob.emulateMedia({ colorScheme: "light" });
    await bob.waitForTimeout(500 * patience);
  };
  await bob.goto(personal.origin);
  await bob.getByText("2 environments").waitFor();
  await row.click();
  await bob.getByRole("menuitem", { name: "Team machine" }).waitFor();
  await both("bob-picks-one-of-two-environments");
  await bob.keyboard.press("Escape");
  await openShared();
  await listed.filter({ hasText: "Plan the demo" }).click();
  await bob.getByRole("button", { name: "Join", exact: true }).click();
  await bob.locator('[contenteditable="true"]').last().waitFor();
  check(
    "joining gives Bob a thread",
    await until(
      "Bob's thread",
      () => [...(people()?.threads.values() ?? [])].some((thread) => thread.memberId === own.id),
      30,
    ),
  );
  await openShared();
  await mine.waitFor();
  await both("bob-has-joined-one-of-three");

  setNetwork("down");
  await row.getByText("Reconnecting").waitFor();
  await shot(bob, "the-shared-one-is-reconnecting");
  await row.getByText("1 offline").waitFor();
  check("offline keeps the list", (await listed.count()) === 4);
  await both("the-shared-one-is-offline");
  await bob.reload();
  await bob.getByText("This is the list from when it was last in sync").waitFor();
  await mine.waitFor();
  check("a restarted app still has the list", (await listed.count()) === 4);
  await listed.filter({ hasText: "Check the numbers" }).click();
  check(
    "someone else's thread cannot be joined while offline",
    await bob.getByRole("button", { name: "Join", exact: true }).isDisabled(),
  );
  await shot(bob, "offline-there-is-no-joining");
  await openShared();
  await row.click();
  await bob.getByRole("menuitem", { name: "Team machine" }).waitFor();
  await shot(bob, "the-picker-says-which-is-offline");
  await bob.keyboard.press("Escape");
  setNetwork("slow");
  await row.getByText("Syncing").waitFor();
  await shot(bob, "the-shared-one-is-syncing");
  setNetwork("up");
  await row.getByText(/Reconnecting|Syncing|offline/).waitFor({ state: "detached" });
  check("back in sync, the row says nothing more", true);

  await alice.disconnect();
  await home.disconnect();
} catch (error) {
  await failed(error);
  stopped(error);
} finally {
  await close();
  proxy.close();
  await personal.stop();
  await shared.stop();
}
finish(shared);
