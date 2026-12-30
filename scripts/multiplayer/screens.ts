// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A lab script reports to the terminal.
/**
 * Walks two people through the built web app in separate browsers and saves screenshots:
 *   node scripts/multiplayer/screens.ts [--dir /tmp/z3-screens] [--port 4320] [--out <folder>]
 * Checks the few things a picture cannot show. Uses the acceptance run's doubles.
 */
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Page } from "playwright-core";

import { openBrowser } from "./browser.ts";
import { joined } from "./checks.ts";
import { type Device, Lab, patience } from "./lab.ts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    dir: { type: "string", default: "/tmp/z3-screens" },
    port: { type: "string", default: "4320" },
    out: { type: "string" },
  },
});
const lab = new Lab(options.dir, Number(options.port));
const out = options.out ?? NodePath.join(options.dir, "screens");
await lab.prepare();
await lab.start();

const { open, shot, failed, close } = await openBrowser(out);
let { environmentId } = await lab.descriptor();
const expect = (what: string, ok: boolean) => {
  if (!ok) throw new Error(`Expected: ${what}`);
  console.log(`   PASS  ${what}`);
};
/** The same view in the dark and on a narrow window. */
const alsoDarkAndNarrow = async (page: Page, name: string) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(500 * patience);
  await shot(page, `${name}-dark`);
  await page.setViewportSize({ width: 420, height: 800 });
  await page.waitForTimeout(500 * patience);
  await shot(page, `${name}-dark-narrow`);
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForTimeout(500 * patience);
  await shot(page, `${name}-narrow`);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(500 * patience);
};
/** A link into a commons asks first whether to use the app. */
const useBrowser = (page: Page) => page.getByRole("button", { name: /^Use the browser/ }).click();
const explore = async (page: Page) => {
  await page.getByRole("button", { name: "Explore", exact: true }).click();
  await page.getByRole("link", { name: "Open environment" }).waitFor();
};
const openEnvironment = async (page: Page) => {
  await explore(page);
  await page.getByRole("link", { name: "Open environment" }).click();
  await page.waitForURL(({ pathname }) => pathname === `/environments/${environmentId}`);
  await page.getByTestId("environment-thread").first().waitFor();
};
/** The offer to add a phone lies over the page's own buttons. */
const openPage = async (person: string) => {
  const page = await open(person);
  await page.addLocatorHandler(page.getByText("Want this on your phone?"), () =>
    page.getByRole("button", { name: "Dismiss notification" }).first().click(),
  );
  return page;
};
const row = (page: Page, title: string, mine = false) =>
  page
    .getByTestId("environment-thread")
    .filter({ hasText: title })
    .and(page.locator(`[data-mine="${mine}"]`));
const followDialog = async (page: Page) => {
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("combobox").fill("Follow a thread");
  await page
    .getByRole("option", { name: /Follow a thread/ })
    .first()
    .click();
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).waitFor();
};
/** The sidebar's own rows, not what the main view says. */
const sidebar = (page: Page) => page.locator('[data-slot="sidebar"]').first();
const threadIn = (page: Page) => decodeURIComponent(new URL(page.url()).pathname.split("/")[2]!);
const composer = (page: Page) => page.locator('[contenteditable="true"]').last();
const send = async (page: Page, text: string) => {
  await composer(page).click();
  await composer(page).pressSequentially(text);
  await page.keyboard.press("Enter");
};
const settle = (device: Device, threadId: ThreadId, type: "thread.settle" | "thread.unsettle") => {
  const commandId = CommandId.make(NodeCrypto.randomUUID());
  return device.dispatch(
    type === "thread.settle"
      ? { type, commandId, threadId }
      : { type, commandId, threadId, reason: "user" },
  );
};
/** By its address: the app opens on a new thread, which can replace one picked right after. */
const openThread = async (page: Page, threadId: ThreadId) => {
  await page.goto(`${lab.origin}/${environmentId}/${threadId}`);
  await page.getByText("The demo starts at nine.").last().waitFor();
  await composer(page).waitFor();
};

try {
  /** Two threads that were worked in, as either kind of environment has them. */
  const begin = async (device: Device) => {
    const project = await device.setUp(lab.project);
    const thread = await device.newThread(project, "Plan the demo", "approval-required");
    await device.send(thread, "SAY The demo starts at nine.");
    await device.settled(thread);
    const second = await device.newThread(project, "Second topic");
    await device.send(second, "SAY Something else");
    await device.settled(second);
    return { project, thread };
  };
  let script = await lab.owner("Lab script");
  await begin(script);

  let alice = await openPage("alice");
  const link = await script.run({ type: "device.link" });
  await alice.goto(`${lab.origin}/pair#token=${link.token}`);
  await alice.getByText("Plan the demo").first().waitFor();
  await shot(alice, "alice-personal");
  await alice.goto(`${lab.origin}/environments/${environmentId}`);
  await row(alice, "Second topic", true).waitFor();
  await shot(alice, "alice-personal-environment-page");

  await row(alice, "Second topic", true).click();
  await composer(alice).waitFor();
  await followDialog(alice);
  await alice.getByRole("option", { name: /Plan the demo/ }).waitFor();
  await shot(alice, "alice-follows-a-thread-of-her-own");
  await alice.getByRole("option", { name: /Plan the demo/ }).click();
  await alice.getByRole("button", { name: "Followed threads" }).waitFor();
  await alice.getByText("The demo starts at nine.").last().waitFor();
  await alice.waitForTimeout(500 * patience);
  await alsoDarkAndNarrow(alice, "alice-sees-what-was-said-there");
  await alice.getByRole("button", { name: "Followed threads" }).click();
  await alice.getByRole("button", { name: "Unfollow Plan the demo" }).waitFor();
  await alice.waitForTimeout(500 * patience);
  await shot(alice, "alice-sees-what-it-follows");
  await alice.keyboard.press("Escape");
  await send(alice, "CONTEXT");
  await alice.getByText("I remember 1 messages").waitFor();
  const told = lab.agentLog(null).findLast((entry) => entry.event === "prompt")!.text;
  expect(
    "in a personal environment, the agent reads what the followed thread said",
    told.includes("<followed_threads ") && told.includes("nine"),
  );

  await alice.goto(`${lab.origin}/settings/access`);
  await alice.getByRole("button", { name: "Set up with an agent" }).waitFor();
  await alice.waitForTimeout(500 * patience);
  await shot(alice, "alice-reads-what-sharing-is");
  await alice.getByRole("button", { name: "Set up with an agent" }).click();
  await composer(alice).getByText("Help me set up a T3 Code commons").waitFor();
  await shot(alice, "alice-asks-an-agent-to-prepare-a-machine");
  await script.disconnect();
  await alice.context().close();
  await lab.stop();

  await lab.prepare();
  script = await lab.share();
  ({ environmentId } = await lab.descriptor());
  const { project, thread } = await begin(script);
  // The first is the oldest, so a list of the latest reaches it last.
  for (let index = 30; index > 0; index -= 1) {
    const threadId = await script.newThread(project, `Settled topic ${index}`);
    await settle(script, threadId, "thread.settle");
  }

  // What the owner is called until they say otherwise.
  await script.run({ type: "name.set", name: "Owner" });
  alice = await openPage("alice");
  const again = await script.run({ type: "device.link" });
  await alice.goto(`${lab.origin}/pair#token=${again.token}`);
  await useBrowser(alice);
  await alice.getByText("Plan the demo").first().waitFor();
  await alice.goto(`${lab.origin}/settings/access`);
  await alice.getByRole("button", { name: "More actions for Owner" }).click();
  await alice.getByRole("menuitem", { name: "Change name" }).click();
  await alice.getByLabel("Your name").fill("Alice");
  await alice.getByLabel("Your name").press("Enter");
  await alice.getByLabel("Your name").waitFor({ state: "detached" });
  await alice
    .getByLabel("Instructions for agents here")
    .fill("Ask before changing the database schema.");
  await alice.getByRole("button", { name: "Save", exact: true }).last().click();
  await alice.getByRole("button", { name: "Share", exact: true }).click();
  const share = alice.getByRole("dialog", { name: /^Share / });
  await share.getByLabel("Name", { exact: true }).fill("Bob");
  await alice.waitForTimeout(500 * patience);
  await shot(alice, "alice-adds-bob");
  await share.getByRole("button", { name: "Add person" }).click();
  const invitation = await share.getByLabel("Link for Bob").inputValue();
  await share.getByText("Not connected yet").waitFor();
  await alice.waitForTimeout(500 * patience);
  await shot(alice, "alice-gets-a-link-for-bob");
  await alsoDarkAndNarrow(alice, "alice-gets-a-link-for-bob");

  await joined(lab, script, "bob", "Bob");
  lab.signIn("bob");
  const bob = await openPage("bob");
  await bob.goto(invitation);
  await bob.getByRole("heading", { name: /^Welcome to / }).waitFor();
  await shot(bob, "bob-opens-the-link");
  await bob.setViewportSize({ width: 420, height: 800 });
  await shot(bob, "bob-opens-the-link-narrow");
  await bob.setViewportSize({ width: 1280, height: 800 });
  await useBrowser(bob);
  await row(bob, "Plan the demo").waitFor();
  await bob.waitForTimeout(1_000 * patience);
  await shot(bob, "bob-is-in");
  await share.getByLabel("Link for Bob").waitFor({ state: "detached" });
  await share.getByRole("button", { name: "Done" }).click();
  await alice.getByRole("button", { name: "Create link" }).click();
  await alice.getByText("Only for your own devices").waitFor();
  await alice.waitForTimeout(500 * patience);
  await shot(alice, "alice-is-told-whose-link-that-is");
  await alice.keyboard.press("Escape");
  expect(
    "Bob's sidebar has only his own threads",
    (await sidebar(bob).getByText("Plan the demo").count()) === 0,
  );

  await explore(bob);
  await shot(bob, "bob-picks-an-environment");
  await bob.getByRole("button", { name: "Back", exact: true }).click();
  await openEnvironment(bob);
  await row(bob, "Plan the demo").waitFor();
  await shot(bob, "bob-sees-every-thread");
  await alsoDarkAndNarrow(bob, "bob-sees-every-thread");
  await bob.getByRole("searchbox", { name: "Search threads" }).fill("nine");
  await row(bob, "Second topic").waitFor({ state: "detached" });
  await row(bob, "Plan the demo").waitFor();
  await shot(bob, "bob-searches-what-was-said");
  await bob.getByRole("searchbox", { name: "Search threads" }).fill("");
  await row(bob, "Second topic").waitFor();
  await bob.getByRole("button", { name: /Filter by person/ }).click();
  await bob.getByRole("menuitemradio", { name: "Alice" }).waitFor();
  await shot(bob, "bob-filters-by-person");
  await bob.getByRole("menuitemradio", { name: "Alice" }).click();
  await bob.waitForURL(({ search }) => search.includes("person="));
  await bob.keyboard.press("Escape");
  await row(bob, "Second topic").waitFor();
  const countThreads = () => bob.getByTestId("environment-thread").count();
  const opened = await countThreads();
  await bob.getByRole("button", { name: "Settled", exact: true }).click();
  await bob.getByRole("button", { name: "Show more" }).waitFor();
  const firstPage = (await countThreads()) - opened;
  await bob.getByRole("button", { name: "Show more" }).click();
  await row(bob, "Settled topic 30").waitFor();
  expect("Show more lists the rest of what is settled", firstPage === 25);
  await bob.getByRole("button", { name: "Show more" }).waitFor({ state: "detached" });
  expect("and then there is no more", (await countThreads()) - opened === 30);
  await shot(bob, "bob-reads-further-back-in-settled");
  await openEnvironment(bob);

  await row(bob, "Plan the demo").click();
  await bob.getByText("The demo starts at nine.").last().waitFor();
  await bob.getByText("Join to work here with your own agent.").waitFor();
  expect("there is nothing to write in before joining", (await composer(bob).count()) === 0);
  await shot(bob, "bob-reads-alices-thread");
  await alsoDarkAndNarrow(bob, "bob-reads-alices-thread");
  await followDialog(bob);
  await shot(bob, "bob-can-also-only-follow-it");
  await bob.keyboard.press("Escape");
  await bob.getByRole("link", { name: "Back to all threads" }).click();
  await row(bob, "Plan the demo").click();
  await bob.getByText("Join to work here with your own agent.").waitFor();

  await bob.getByRole("button", { name: "Join", exact: true }).click();
  await composer(bob).waitFor();
  await bob.waitForURL(() => threadIn(bob) !== thread);
  await bob.getByText("The demo starts at nine.").last().waitFor();
  await sidebar(bob).getByText("Plan the demo").first().waitFor();
  await shot(bob, "bob-joined-and-has-not-written");
  await alsoDarkAndNarrow(bob, "bob-joined-and-has-not-written");
  const bobThread = ThreadId.make(threadIn(bob));
  await openEnvironment(bob);
  await row(bob, "Plan the demo", true).waitFor();
  await alsoDarkAndNarrow(bob, "threads-that-follow-each-other");
  await shot(bob, "threads-that-follow-each-other");
  await row(bob, "Plan the demo").click();
  await bob.getByText("You work beside it in your own thread.").waitFor();
  await shot(bob, "bob-reads-it-again-and-has-his-own");
  await bob.getByRole("button", { name: "Open your thread" }).click();
  await bob.waitForURL(() => threadIn(bob) === bobThread);

  await openThread(alice, thread);
  await send(alice, `HOLD ${lab.dir}/release`);
  await bob.getByText("Working").first().waitFor();
  await send(bob, "RUN echo for $T3_PERSON_NAME");
  await bob.getByText("for Bob", { exact: true }).last().waitFor();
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
  await script.settled(thread, 3);

  await settle(script, thread, "thread.settle");
  await bob.getByText("settled their thread").waitFor();
  await alice.waitForTimeout(1_000 * patience);
  await shot(bob, "alice-settled-and-bob-has-not");
  await shot(alice, "alice-settled-her-own");
  expect(
    "Alice settling leaves Bob's thread open",
    (await script.projection(bobThread)).thread.settledAt === null,
  );
  await settle(script, thread, "thread.unsettle");
  await bob.getByText("settled their thread").waitFor({ state: "detached" });

  await openEnvironment(bob);
  await script.send(thread, "SAY Alice's agent has news.");
  await script.settled(thread, 4);
  await bob.waitForTimeout(2_000 * patience);
  await shot(bob, "bob-has-something-new");
  await sidebar(bob).getByText("Plan the demo").first().click();
  await bob.getByText("Alice's agent has news.").last().waitFor();
  await openEnvironment(bob);
  await bob.waitForTimeout(1_000 * patience);
  await shot(bob, "bob-has-read-it");
  await row(bob, "Plan the demo", true).click();
  await composer(bob).waitFor();

  await composer(bob).click();
  await bob.keyboard.press("Control+j");
  await bob.getByRole("button", { name: "Close Terminal" }).waitFor();
  await bob.waitForTimeout(3_000 * patience);
  await bob.keyboard.type("echo for $T3_PERSON_NAME; git config user.email\n");
  await bob.waitForTimeout(2_000 * patience);
  await shot(bob, "bob-opens-his-own-shell");

  await bob.goto(`${lab.origin}/settings/providers`);
  await bob.getByText("Signed in").first().waitFor();
  await shot(bob, "bob-sees-the-shared-logins");

  await alice.goto(`${lab.origin}/settings/access`);
  await alice.getByRole("button", { name: "More actions for Bob" }).click();
  await alice.getByRole("menuitem", { name: "Remove", exact: true }).click();
  await alice.waitForTimeout(500 * patience);
  await shot(alice, "alice-removes-bob");
  await alice.getByRole("alertdialog").getByRole("button").last().click();
  await bob.waitForTimeout(5_000 * patience);
  await shot(bob, "bob-is-out");
  await openThread(alice, thread);
  await alice.getByText("RUN echo for $T3_PERSON_NAME").first().waitFor();
  await shot(alice, "alice-keeps-what-was-said");
  await openEnvironment(alice);
  await script.disconnect();
  await lab.stop();
  await alice.getByText("This is the list from when it was last in sync").waitFor();
  await shot(alice, "the-environment-is-offline");
  await alsoDarkAndNarrow(alice, "the-environment-is-offline");
} catch (error) {
  await failed(error);
} finally {
  await close();
  await lab.stop();
}
process.exit();
