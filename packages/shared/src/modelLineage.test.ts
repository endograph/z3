import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { replacesModel, selectionOnModel } from "./modelLineage.ts";

describe("replacesModel", () => {
  it.each([
    ["claudeAgent", "claude-opus-5-6", "claude-opus-5-7"],
    ["claudeAgent", "claude-opus-5", "claude-opus-5-6"],
    ["claudeAgent", "claude-opus-4-8", "claude-opus-5"],
    ["claudeAgent", "claude-opus-5-9", "claude-opus-5-10"],
    ["codex", "gpt-6-sol", "gpt-6.2-sol"],
    ["codex", "gpt-5.6-luna", "gpt-6-luna"],
  ])("%s: %s gives way to %s", (driver, from, to) => {
    expect(replacesModel(driver, from, to)).toBe(true);
    expect(replacesModel(driver, to, from)).toBe(false);
  });

  it.each([
    ["claudeAgent", "claude-opus-5-6", "claude-opus-5-6"],
    ["claudeAgent", "claude-opus-5-6", "claude-sonnet-6"],
    ["claudeAgent", "claude-opus-4-20250514", "claude-opus-5-6"],
    ["claudeAgent", "claude-opus-5-6", "claude-opus-5-7-preview"],
    ["claudeAgent", "opus", "claude-opus-5-7"],
    ["codex", "gpt-6.2-sol", "gpt-6.3-astra"],
    ["codex", "gpt-5.5", "gpt-6.2-sol"],
    ["codex", "gpt-5.4-mini", "gpt-6-mini"],
    ["codex", "gpt-5.3-codex-spark", "gpt-5.4-codex-spark"],
    ["antigravity", "gemini-3.7-flash-high", "gemini-3.8-flash-high"],
    ["cursor", "claude-opus-5-6", "claude-opus-5-7"],
  ])("%s: %s does not give way to %s", (driver, from, to) => {
    expect(replacesModel(driver, from, to)).toBe(false);
  });
});

it("keeps the options the new model has", () => {
  const instanceId = ProviderInstanceId.make("claudeAgent");
  expect(
    selectionOnModel(
      {
        instanceId,
        model: "claude-opus-5-6",
        options: [
          { id: "effort", value: "high" },
          { id: "fastMode", value: true },
        ],
      },
      "claude-opus-5-7",
      {
        optionDescriptors: [
          {
            id: "effort",
            label: "Reasoning",
            type: "select",
            options: [{ id: "high", label: "High" }],
          },
        ],
      },
    ),
  ).toEqual({
    instanceId,
    model: "claude-opus-5-7",
    options: [{ id: "effort", value: "high" }],
  });
});
