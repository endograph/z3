// oxlint-disable effecttsgo/node-builtin-import -- A lab script reports to the terminal.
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
const proxy = NodeHttp.createServer((request, response) => {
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
}).on("upgrade", (request, socket, head) => {
  const upstream = NodeNet.connect(port + 10, shared.host, () => {
    const headers = Array.from({ length: request.rawHeaders.length / 2 }, (_, index) =>
      request.rawHeaders.slice(index * 2, index * 2 + 2).join(": "),
    );
    upstream.write(`GET ${request.url} HTTP/1.1\r\n${headers.join("\r\n")}\r\n\r\n`);
    upstream.write(head);
    upstream.pipe(socket);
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
  await alice.setUp(shared.project);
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
