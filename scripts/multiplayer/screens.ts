// oxlint-disable effecttsgo/node-builtin-import -- A lab script reports to the terminal.
/**
 * Walks two people through the built web app in separate browsers and saves screenshots:
 *   node scripts/multiplayer/screens.ts [--dir /workspace/z3-screens] [--port 4320] [--out <folder>]
 * Uses the acceptance run's disposable accounts and doubles.
 */
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import type { Page } from "playwright-core";

import { openBrowser } from "./browser.ts";
import { accounts, Lab, patience } from "./lab.ts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    dir: { type: "string", default: "/workspace/z3-screens" },
    port: { type: "string", default: "4320" },
    out: { type: "string" },
  },
});
const lab = new Lab(options.dir, Number(options.port));
const out = options.out ?? NodePath.join(options.dir, "screens");
await lab.prepare();
await lab.start();

const { open, shot, failed, close } = await openBrowser(out);
const composer = (page: Page) => page.locator('[contenteditable="true"]').last();
const send = async (page: Page, text: string) => {
  await composer(page).click();
  await composer(page).pressSequentially(text);
  await page.keyboard.press("Enter");
};
/** The app opens on a new thread, which would replace one picked before it. */
const openPlan = async (page: Page) => {
  await page.goto(lab.origin);
  await page.waitForURL(({ pathname }) => pathname !== "/");
  await composer(page).waitFor();
  await page.getByText("Plan the demo").first().click();
};

try {
  const script = await lab.owner("Lab script");
  const project = await script.setUp(lab.project);
  const thread = await script.newThread(project, "Plan the demo", "approval-required");
  await script.send(thread, "SAY The demo starts at nine.");
  await script.settled(thread);
  const second = await script.newThread(project, "Second topic");
  await script.send(second, "SAY Something else");
  await script.settled(second);

  const alice = await open("alice");
  const link = await script.run({ type: "device.link" });
  await alice.goto(`${lab.origin}/pair#token=${link.token}`);
  await alice.getByText("Plan the demo").first().waitFor();
  await shot(alice, "alice-personal");

  await alice.goto(`${lab.origin}/settings/access`);
  await alice.getByRole("button", { name: "Set up with an agent" }).click();
  await composer(alice).getByText("Help me set up a Linux machine").waitFor();
  await shot(alice, "alice-asks-an-agent-to-prepare-a-machine");

  await alice.goto(`${lab.origin}/settings/access`);
  await alice.getByLabel("Your name").fill("Alice");
  await alice.getByLabel("Your Linux account").fill(accounts.owner);
  await alice.getByLabel("Account for shared services").fill(accounts.services);
  await shot(alice, "alice-turns-on-sharing");
  await alice.getByRole("button", { name: "Turn on sharing" }).click();
  await alice.getByLabel("Name", { exact: true }).fill("Bob");
  await alice.getByLabel("Their Linux account").fill(accounts.member);
  await alice.getByText("Ask me before they get in").click();
  await alice
    .getByLabel("Instructions for agents here")
    .fill("Ask before changing the database schema.");
  await alice.getByRole("button", { name: "Save", exact: true }).click();
  await alice.getByRole("button", { name: "Create invitation" }).click();
  const invitation = await alice.getByLabel("Invitation for Bob").inputValue();
  await shot(alice, "alice-invites-bob");

  const bob = await open("bob");
  await bob.goto(invitation);
  await bob.locator("[data-invitation]").waitFor();
  await shot(bob, "bob-reads-the-invitation");
  await bob.getByRole("button", { name: "Join" }).click();
  const code = await bob.locator("[data-join-code]").innerText();
  await shot(bob, "bob-waits");
  await alice.getByText(code).waitFor();
  await shot(alice, "alice-sees-the-code");
  await alice.getByRole("button", { name: "Approve", exact: true }).click();
  await bob.getByText("My threads").waitFor();
  await shot(bob, "bob-is-in");

  await bob.getByText("All threads").click();
  await bob.getByText("Plan the demo").first().click();
  await bob.getByText("The demo starts at nine.").last().waitFor();
  await shot(bob, "bob-reads-alices-thread");

  await openPlan(alice);
  await send(alice, `HOLD ${lab.dir}/release`);
  await bob.getByText("Working").first().waitFor();
  await send(bob, "RUN id -un");
  await bob.getByText(accounts.member, { exact: true }).last().waitFor();
  await bob.waitForTimeout(1_000 * patience);
  await shot(bob, "bob-works-while-alices-agent-runs");
  await shot(alice, "alice-sees-bobs-turn");
  await bob.getByRole("button", { name: "Inspect" }).last().click();
  await bob.waitForTimeout(3_000 * patience);
  await shot(bob, "bob-inspects-alices-agent");
  await bob.getByRole("button", { name: "Stop Alice's agent" }).click();
  await alice.getByText("Working").first().waitFor({ state: "detached" });
  await shot(alice, "bob-stopped-alices-agent");
  await send(alice, "ASK May I?");
  await bob.getByText("Waiting for Alice").waitFor();
  await shot(bob, "alices-agent-waits-for-alice");
  await alice.getByRole("button", { name: "Approve", exact: true }).click();
  await alice.getByText("Approval answer: yes").waitFor();

  await alice.getByRole("button", { name: /Shared services/ }).click();
  await alice.getByRole("button", { name: "Web", exact: true }).click();
  await alice.getByText(`Listening as ${accounts.services}`).waitFor();
  await shot(alice, "alice-starts-the-service");
  await bob.getByRole("button", { name: /Shared services/ }).click();
  await bob.getByText("Running, started by Alice").waitFor();
  await bob.waitForTimeout(500 * patience);
  await shot(bob, "bob-sees-the-service");
  await bob.getByRole("button", { name: "Stop", exact: true }).click();
  await alice.getByText("Stopped", { exact: true }).waitFor();
  await bob.getByLabel("Command to run for everyone").fill("id -un; exit 3");
  await bob.keyboard.press("Enter");
  await alice.getByText("Ended with code 3").waitFor();
  await shot(alice, "bobs-command-ran-for-everyone");
  await alice.keyboard.press("Escape");
  await bob.keyboard.press("Escape");

  // A shell opened while reading someone else's conversation is the reader's own.
  await bob.getByText("Second topic").first().click();
  await bob.getByText("Something else").last().waitFor();
  await bob.keyboard.press("Control+j");
  await bob.getByRole("button", { name: "Close Terminal" }).waitFor();
  await bob.waitForTimeout(3_000 * patience);
  await bob.keyboard.type("whoami\n");
  await bob.waitForTimeout(2_000 * patience);
  await shot(bob, "bob-opens-his-own-shell");

  await bob.goto(`${lab.origin}/settings/providers`);
  await bob.getByText("Signed in").first().waitFor();
  await shot(bob, "bobs-own-logins");

  await alice.goto(`${lab.origin}/settings/access`);
  await alice.getByRole("button", { name: "Remove", exact: true }).click();
  await alice.waitForTimeout(500 * patience);
  await shot(alice, "alice-removes-bob");
  await alice.getByRole("alertdialog").getByRole("button").last().click();
  await bob.waitForTimeout(5_000 * patience);
  await shot(bob, "bob-is-out");
  await openPlan(alice);
  await alice.getByText("RUN id -un").waitFor();
  await shot(alice, "alice-keeps-the-conversation");
  await script.disconnect();
} catch (error) {
  await failed(error);
} finally {
  await close();
  await lab.stop();
}
process.exit();
