// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A lab script reports to the terminal.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { chromium, type Page } from "playwright-core";

import { patience } from "./lab.ts";

/** Separate browsers for separate people, and numbered screenshots of what they see. */
export async function openBrowser(out: string) {
  NodeFS.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  const pages = new Map<string, Page>();
  let step = 0;
  const shot = async (page: Page, name: string) => {
    step += 1;
    await page.screenshot({
      path: NodePath.join(out, `${String(step).padStart(2, "0")}-${name}.png`),
    });
    console.log(`${step}. ${name}`);
  };
  return {
    shot,
    open: async (person: string) => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000 * patience);
      page.on("pageerror", (error) => console.log(`page error: ${error.message}`));
      pages.set(person, page);
      return page;
    },
    /** What everyone saw when the walk stopped. */
    failed: async (error: unknown) => {
      for (const [person, page] of pages) await shot(page, `failed-${person}`);
      console.log(String(error));
      process.exitCode = 1;
    },
    close: () => browser.close(),
  };
}
