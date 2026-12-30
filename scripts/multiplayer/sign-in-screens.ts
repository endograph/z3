// oxlint-disable effecttsgo/node-builtin-import -- A lab script drives a real server and browsers and reports to the terminal.
/**
 * A member and the owner each sign in to Claude and Codex in Settings, and see only their own:
 *   node scripts/multiplayer/sign-in-screens.ts [--dir /tmp/z3-sign-in-screens] [--port 4400] [--out <folder>]
 * MOCKED: the two CLIs. The page and the sign-in it runs are real.
 */
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { Page } from "playwright-core";

import { memberPairingUrl } from "../../packages/client-runtime/src/memberLink.ts";
import { openBrowser } from "./browser.ts";
import { check, finish, joined, section, stopped } from "./checks.ts";
import {
  type Device,
  Lab,
  type Person,
  providers,
  TAILNET,
  takeTailnetAddress,
  until,
} from "./lab.ts";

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
const { open, shot, failed, close } = await openBrowser(
  options.out ?? NodePath.join(options.dir, "screens"),
);
const login = (user: Person, provider: "claude" | "codex") =>
  lab.as(`cat '${lab.folderOf(user, provider)}/login' 2>/dev/null || echo none`);
const signOut = (device: Device, provider: "claude" | "codex") =>
  device.call((client) =>
    client["provider.auth.logout"]({ instanceId: providers[provider].instanceId }),
  );

try {
  const script = await lab.share();
  await script.call((client) =>
    client["server.updateSettings"]({ patch: { environmentName: "Team machine" } }),
  );
  const project = await script.setUp(lab.project);
  await signOut(script, "claude");
  await signOut(script, "codex");
  const alice = await open("alice");
  await alice.goto(`${lab.origin}/pair#token=${(await script.run({ type: "device.link" })).token}`);
  await alice.getByText("sample").first().waitFor();
  const { token } = await script.run({ type: "member.add", name: "Bob" });
  await joined(lab, script, "bob", "Bob");
  const bob = await open("bob");
  await bob.goto(memberPairingUrl(lab.origin, token!));
  await bob.getByRole("button", { name: "Continue in browser" }).click();
  await bob.getByText("sample").first().waitFor();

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

  section("Claude, by Bob");
  await signInButton(bob).click();
  await bob
    .getByRole("menuitem", { name: /Claude subscription/ })
    .click({ timeout: 3_000 })
    .catch(() => {});
  await bob.getByLabel("Paste the code").waitFor();
  await shot(bob, "bob-pastes-a-code");
  await bob.getByLabel("Paste the code").fill("code-of-bob");
  await bob.getByRole("button", { name: "Continue", exact: true }).click();
  await bob.getByText(/Signed in as/).waitFor();
  await shot(bob, "bob-signed-in");
  await shot(alice, "alice-is-not");
  check(
    "Bob is signed in, and Alice is not",
    (await login("bob", "claude")) === "bob" &&
      (await login("alice", "claude")) === "none" &&
      (await signInButton(alice).isVisible()) &&
      (await alice.getByText(/Signed in as/).count()) === 0,
  );

  section("Codex, by Alice");
  await provider(alice, "Codex");
  await provider(bob, "Codex");
  await signInButton(alice).click();
  await alice.getByText("CODE-LAB").waitFor();
  await shot(alice, "alice-gets-a-codex-code");
  check("Bob sees no code of Alice's", (await bob.getByText("CODE-LAB").count()) === 0);
  await lab.as(`echo alice > '${lab.folderOf("alice", "codex")}/approved'`);
  await alice.getByText(/Signed in as/).waitFor();
  check(
    "Alice is signed in, and Bob is not",
    (await login("alice", "codex")) === "alice" &&
      (await login("bob", "codex")) === "none" &&
      (await signInButton(bob).isVisible()),
  );

  section("Alice's work, seen by Bob");
  /** What only a page that knows about other people's accounts would say. */
  const isPlain = async (page: Page) =>
    !/claudeAgent|alice@|\/accounts\/|unknown|unavailable/i.test(
      await page.locator("body").innerText(),
    );
  lab.signIn("alice");
  await script.call((client) => client["server.refreshProviders"]({}));
  const { environmentId } = await lab.descriptor();
  for (const name of ["claude", "codex"] as const) {
    const title = `Alice's ${name} thread`;
    const thread = await script.newThread(project, title, "full-access", name);
    await script.send(thread, "SAY The demo starts at nine.");
    await script.settled(thread);
    await bob.goto(`${lab.origin}/${environmentId}/${thread}`);
    await bob.getByText("The demo starts at nine.").last().waitFor();
    await bob.getByText("Join to work here with your own agent.").waitFor();
    await bob.waitForTimeout(1_000);
    await shot(bob, `bob-reads-alices-${name}-thread`);
    check(
      `Alice's ${name} thread looks like any other, and does not ask Bob to sign in`,
      (await isPlain(bob)) && (await bob.getByText("Open provider setup").count()) === 0,
    );
    await bob.getByRole("button", { name: "Join", exact: true }).click();
    await bob.waitForURL((url) => !decodeURIComponent(url.pathname).includes(thread));
    await bob.locator('[contenteditable="true"]').last().waitFor();
    await bob.waitForTimeout(1_000);
    await shot(bob, `bob-joins-alices-${name}-thread`);
    await bob
      .getByRole("button", { name: /Sonnet|Luna|model/i })
      .last()
      .click();
    await bob.waitForTimeout(1_000);
    await shot(bob, `bob-picks-a-model-beside-alices-${name}`);
    check(`so does Bob's own beside it, with the same model`, await isPlain(bob));
    await bob.keyboard.press("Escape");
  }
  const instanceId = ProviderInstanceId.make("githubCopilot");
  const driver = ProviderDriverKind.make("githubCopilot");
  await script.call((client) =>
    client["server.updateSettings"]({
      patch: {},
      providerInstanceMutation: {
        operation: "upsert",
        instanceId,
        instance: { driver, enabled: true },
      },
    }),
  );
  for (const [page, who] of [
    [alice, "alice"],
    [bob, "bob"],
  ] as const) {
    await page.goto(`${lab.origin}/settings/providers`);
    await page.getByText("Claude").first().waitFor();
    await page.waitForTimeout(1_000);
    await shot(page, `${who}-sees-one-entry-for-each-provider`);
    await page.goto(`${lab.origin}/settings/providers?instanceId=githubCopilot`);
    await page.getByText("GitHub Copilot").first().waitFor();
    await page.waitForTimeout(1_000);
    await shot(page, `${who}-sees-why-copilot-is-off`);
  }

  section("Signing out, by Bob");
  await provider(bob, "Claude");
  await bob
    .getByRole("button", { name: /account|Switch|Manage/i })
    .last()
    .click();
  await bob.getByRole("menuitem", { name: /Sign out/ }).click();
  await bob
    .getByRole("alertdialog")
    .getByRole("button")
    .last()
    .click({ timeout: 5_000 })
    .catch(() => {});
  await signInButton(bob).waitFor();
  await shot(bob, "bob-signed-out");
  await until("the login to go", async () => (await login("bob", "claude")) === "none");
  check("Alice's Codex sign-in stays", (await login("alice", "codex")) === "alice");
  await script.disconnect();
} catch (error) {
  await failed(error);
  stopped(error);
} finally {
  await close();
  await lab.stop();
}
finish(lab);
