// oxlint-disable effecttsgo/node-builtin-import -- A lab script drives a real server and browsers and reports to the terminal.
/**
 * Two people sign in and out of Claude and Codex with the buttons in Settings, each as themselves:
 *   node scripts/multiplayer/sign-in-screens.ts [--dir /tmp/z3-sign-in-screens] [--port 4400] [--out <folder>]
 * MOCKED: the two CLIs. The page, the sign-in it runs and everyone's folders are real.
 */
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import type { Page } from "playwright-core";

import { openBrowser } from "./browser.ts";
import { check, finish, movedIn, section, stopped } from "./checks.ts";
import { as, Lab, TAILNET, takeTailnetAddress, until, type Person } from "./lab.ts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    dir: { type: "string", default: "/tmp/z3-sign-in-screens" },
    port: { type: "string", default: "4400" },
    out: { type: "string" },
  },
});
// Not loopback, so the page signs in as one on another computer does.
const lab = new Lab(options.dir, Number(options.port), TAILNET);

await takeTailnetAddress();
await lab.prepare();
await lab.start();
const { open, shot, failed, close } = await openBrowser(
  options.out ?? NodePath.join(options.dir, "screens"),
);
const loginOf = (user: Person) => as(user, "cat ~/.agent-double/login 2>/dev/null || echo none");
const signOut = (user: Person) => as(user, "rm ~/.agent-double/login");

try {
  const script = await lab.owner("Lab script");
  await script.call((client) =>
    client["server.updateSettings"]({ patch: { environmentName: "Team machine" } }),
  );
  await script.setUp(lab.project);
  await lab.share(script);
  await signOut("alice");
  const alice = await open("alice");
  await alice.goto(`${lab.origin}/pair#token=${(await script.run({ type: "device.link" })).token}`);
  await alice.getByText("sample").first().waitFor();
  const { token } = await script.run({
    type: "invite",
    name: "Bob",
    requiresApproval: false,
    ttlMinutes: 10,
  });
  const bob = await open("bob");
  await bob.goto(`${lab.origin}/join#token=${token}`);
  await bob.getByRole("button", { name: "Join in browser" }).click();
  await bob.getByText("sample").first().waitFor();
  await bob.waitForURL((url) => !url.pathname.startsWith("/join"));
  await movedIn(lab, script, "bob", "Bob");
  await signOut("bob");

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
    "Bob is signed in, in his own folder, and Alice is still asked",
    (await loginOf("bob")) === "bob-login" &&
      (await loginOf("alice")) === "none" &&
      (await alice.getByLabel("Paste the code").isVisible()),
  );
  await shot(alice, "alice-is-still-asked");
  await alice.getByRole("button", { name: "Cancel sign-in" }).click();
  await signInButton(alice).waitFor();

  section("Codex, for Alice");
  await provider(alice, "Codex");
  await signInButton(alice).click();
  await alice.getByText("CODE-ALICE").waitFor();
  await shot(alice, "alice-gets-a-codex-code");
  await as("alice", "touch ~/.agent-double/approved");
  await alice.getByText(/Signed in as/).waitFor();
  await shot(alice, "alice-is-signed-in");
  check("Alice's login is in her own folder", (await loginOf("alice")) === "alice-login");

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
  await until("Bob's login to go", async () => (await loginOf("bob")) === "none");
  check(
    "Alice stays signed in, and the server itself never was",
    (await loginOf("alice")) === "alice-login" &&
      (await lab.serverLog()).every((entry) => !entry.event.startsWith("sign-")),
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
