// oxlint-disable effecttsgo/node-builtin-import -- A lab script drives a real server and browsers and reports to the terminal.
/**
 * Two people sign in and out of Claude and Codex with the buttons in Settings, each as themselves:
 *   node scripts/multiplayer/sign-in-screens.ts [--dir /workspace/z3-sign-in-screens] [--port 4400] [--out <folder>]
 * MOCKED: the two CLIs. The page, the sign-in it runs, the accounts and their homes are real.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import type { Page } from "playwright-core";

import { openBrowser } from "./browser.ts";
import { check, finish, section, stopped } from "./checks.ts";
import { accounts, as, Lab, TAILNET, takeTailnetAddress, until } from "./lab.ts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    dir: { type: "string", default: "/workspace/z3-sign-in-screens" },
    port: { type: "string", default: "4400" },
    out: { type: "string" },
  },
});
// Not loopback, so the page signs in as one on another computer does.
const lab = new Lab(options.dir, Number(options.port), TAILNET);

await takeTailnetAddress();
await lab.prepare();
for (const user of [accounts.owner, accounts.member])
  await as(user, "rm -f ~/.agent-double/login ~/.agent-double/approved");
await lab.start();
const { open, shot, failed, close } = await openBrowser(
  options.out ?? NodePath.join(options.dir, "screens"),
);
const loginOf = (user: string) =>
  as(user, "stat -c %U ~/.agent-double/login 2>/dev/null || echo none");
const serverLogin = () =>
  NodeFS.readFileSync(NodePath.join(process.env.HOME!, ".agent-double/login"), "utf8");

try {
  const script = await lab.owner("Lab script");
  await script.call((client) =>
    client["server.updateSettings"]({ patch: { environmentName: "Team machine" } }),
  );
  await script.setUp(lab.project);
  await script.run({
    type: "share",
    name: "Alice",
    osUser: accounts.owner,
    servicesUser: accounts.services,
  });
  const alice = await open("alice");
  await alice.goto(`${lab.origin}/pair#token=${(await script.run({ type: "device.link" })).token}`);
  await alice.getByText("sample").first().waitFor();
  const { token } = await script.run({
    type: "invite",
    name: "Bob",
    osUser: accounts.member,
    requiresApproval: false,
    ttlMinutes: 10,
  });
  const bob = await open("bob");
  await bob.goto(`${lab.origin}/join#token=${token}`);
  await bob.getByRole("button", { name: "Join", exact: true }).click();
  await bob.getByText("sample").first().waitFor();
  await bob.waitForURL((url) => !url.pathname.startsWith("/join"));

  const provider = async (page: Page, name: "Codex" | "Claude") => {
    const instanceId = name === "Codex" ? "codex" : "claudeAgent";
    await page.goto(`${lab.origin}/settings/providers?instanceId=${instanceId}`);
    await page.getByRole("heading", { name: "Account", exact: true, level: 3 }).waitFor();
  };
  const signInButton = (page: Page) =>
    page.getByRole("button", { name: "Sign in", exact: true }).first();

  section("Both signed out");
  await provider(alice, "Claude");
  await provider(bob, "Claude");
  await signInButton(bob).waitFor();
  await shot(bob, "bob-can-sign-in");
  check(
    "Bob gets the button, and nothing else to change",
    (await bob.getByText("Limited permissions").count()) === 1 &&
      (await signInButton(bob).isEnabled()),
  );

  section("Claude, both at once");
  for (const page of [alice, bob]) {
    await signInButton(page).click();
    const subscription = page.getByRole("menuitem", { name: /Claude subscription/ });
    await subscription.click({ timeout: 3_000 }).catch(() => {});
    await page.getByLabel("Paste the code").waitFor();
  }
  await shot(bob, "bob-pastes-his-code");
  await bob.getByLabel("Paste the code").fill("code-of-bob");
  await bob.getByRole("button", { name: "Continue", exact: true }).click();
  await bob.getByText(/Signed in as/).waitFor();
  await shot(bob, "bob-is-signed-in");
  check(
    "Bob is signed in, in his own home, and Alice is still asked",
    (await loginOf(accounts.member)) === accounts.member &&
      (await loginOf(accounts.owner)) === "none" &&
      (await alice.getByLabel("Paste the code").isVisible()),
  );
  await shot(alice, "alice-is-still-asked");
  await alice.getByRole("button", { name: "Cancel sign-in" }).click();
  await signInButton(alice).waitFor();

  section("Codex, for Alice");
  await provider(alice, "Codex");
  await signInButton(alice).click();
  await alice.getByText(`CODE-${accounts.owner.toUpperCase()}`).waitFor();
  await shot(alice, "alice-gets-a-codex-code");
  await as(accounts.owner, "touch ~/.agent-double/approved");
  await alice.getByText(/Signed in as/).waitFor();
  await shot(alice, "alice-is-signed-in");
  check("Alice's login is in her own home", (await loginOf(accounts.owner)) === accounts.owner);

  section("Signing out");
  const menu = bob.getByRole("button", { name: /account|Switch|Manage/i }).last();
  await menu.click();
  await bob.getByRole("menuitem", { name: /Sign out/ }).click();
  await bob
    .getByRole("alertdialog")
    .getByRole("button")
    .last()
    .click({ timeout: 5_000 })
    .catch(() => {});
  await signInButton(bob).waitFor();
  await shot(bob, "bob-signed-out");
  await until("Bob's login to go", async () => (await loginOf(accounts.member)) === "none");
  check(
    "Alice and the server's own account are untouched",
    (await loginOf(accounts.owner)) === accounts.owner && serverLogin() === "server-login",
  );
  await script.disconnect();
} catch (error) {
  await failed(error);
  stopped(error);
} finally {
  await close();
  await lab.stop();
}
finish(lab);
