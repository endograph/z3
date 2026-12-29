import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { describe, expect, it } from "vite-plus/test";

import {
  FOXNET_REUP_TASK_TITLE,
  findFoxnetReupTask,
  foxnetReupConfirmationMessage,
  foxnetReupTooltip,
  shouldRequestFoxnetReup,
} from "./foxnetReup";

const task = (title: string) => ({ id: title, title }) as unknown as ScheduledTask;

describe("findFoxnetReupTask", () => {
  it("finds the task by its title", () => {
    expect(findFoxnetReupTask([task("nightly digest"), task(FOXNET_REUP_TASK_TITLE)])?.id).toBe(
      FOXNET_REUP_TASK_TITLE,
    );
    expect(findFoxnetReupTask([task("nightly digest")])).toBeUndefined();
  });
});

describe("shouldRequestFoxnetReup", () => {
  it("asks for a reup when this app or a server would update", () => {
    expect(
      shouldRequestFoxnetReup({ hasTask: true, localUpdate: true, restartingServers: 0 }),
    ).toBe(true);
    expect(
      shouldRequestFoxnetReup({ hasTask: true, localUpdate: false, restartingServers: 1 }),
    ).toBe(true);
  });

  it("keeps T3's flow for provider-only updates and without the task", () => {
    expect(
      shouldRequestFoxnetReup({ hasTask: true, localUpdate: false, restartingServers: 0 }),
    ).toBe(false);
    expect(
      shouldRequestFoxnetReup({ hasTask: false, localUpdate: true, restartingServers: 2 }),
    ).toBe(false);
  });
});

describe("foxnet reup copy", () => {
  it("names the version when it is known", () => {
    expect(foxnetReupTooltip("0.0.46-nightly.20261016.3170")).toMatch(
      /^Reup Z3 to 0\.0\.46-nightly\.20261016\.3170\n/,
    );
    expect(foxnetReupTooltip(null)).toMatch(/^Reup Z3\n/);
    expect(foxnetReupConfirmationMessage(null)).toMatch(/^Ask an agent on fox to reup Z3\?/);
  });
});
