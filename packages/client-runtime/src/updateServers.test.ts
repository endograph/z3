import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Distribution from "@t3tools/shared/distribution";
import { describe, expect, it, vi } from "vite-plus/test";

import { environmentUpdateView } from "./environmentPage.ts";
import {
  findServerUpdates,
  serverUpdatesKey,
  updateServers,
  updateServersResultText,
  type UpdatableMachine,
} from "./updateServers.ts";

function machine(
  id: string,
  serverVersion: string,
  overrides: Partial<UpdatableMachine> & { readonly selfUpdate?: "boot-service" | null } = {},
): UpdatableMachine {
  const { selfUpdate = "boot-service", ...rest } = overrides;
  return {
    environmentId: EnvironmentId.make(id),
    label: id,
    serverConfig: {
      environment: {
        serverVersion,
        capabilities: {
          repositoryIdentity: true,
          ...(selfUpdate === null ? {} : { serverSelfUpdate: selfUpdate }),
        },
      } as NonNullable<UpdatableMachine["serverConfig"]>["environment"],
    },
    connected: true,
    canMaintain: true,
    updateState: { status: "idle" },
    ...rest,
  };
}

describe("updateServers", () => {
  it("compares Z3 releases independently of the T3 versions in the same fleet", async () => {
    const host = machine("signed", "2.0.0");
    const environment = host.serverConfig!.environment;
    const signed = {
      ...host,
      serverConfig: {
        environment: {
          ...environment,
          capabilities: { ...environment.capabilities, z3Version: "0.1.19-z3.20261229.1" },
        },
        z3Update: { phase: "idle" as const, latest: "0.1.19-z3.20261229.2" },
      },
    };
    const findUpdate = vi.fn(async (_version: string) => null);
    const found = await findServerUpdates([signed, machine("stock", "2.0.0")], {
      findUpdate,
      errorText: () => "",
    });
    expect(findUpdate.mock.calls).toEqual([["2.0.0"]]);
    expect(found.plan).toEqual([
      {
        environmentId: host.environmentId,
        label: host.label,
        targetVersion: "0.1.19-z3.20261229.2",
        skipWhenBusy: true,
      },
    ]);
    expect(found.issues).toEqual([]);
  });

  it("does not look up or report Z3 hosts while checking a stock server", async () => {
    using _features = vi.spyOn(Distribution, "hasFeature").mockReturnValue(false);
    const z3 = machine("commons", "1.0.0");
    const stock = machine("stock", "2.0.0");
    const host = (machine: UpdatableMachine, multiplayer: boolean) => {
      const environment = machine.serverConfig!.environment;
      return {
        ...machine,
        serverConfig: {
          environment: {
            ...environment,
            capabilities: { ...environment.capabilities, triage: true, multiplayer },
          },
        },
      };
    };
    const protectedHost = host(z3, true);
    const allowed = host(stock, false);
    const fleet = [z3, protectedHost, machine("no-update", "3.0.0", { selfUpdate: null }), allowed];
    const findUpdate = vi.fn(async (_version: string) => "2.1.0");
    const found = await findServerUpdates(fleet, { findUpdate, errorText: () => "" });
    expect(findUpdate.mock.calls).toEqual([["2.0.0"]]);
    expect(found.issues).toEqual([]);
    expect(found.plan.map((entry) => entry.label)).toEqual(["stock"]);
    expect(serverUpdatesKey(fleet)).toBe(serverUpdatesKey([allowed]));
    const view = environmentUpdateView({
      config: protectedHost.serverConfig,
      connected: true,
      outdated: false,
      check: { fromVersion: "1.0.0", targetVersion: "2.1.0" },
      checking: false,
      checkError: "stale",
      update: z3.updateState,
      accessNote: "permission denied",
    });
    expect(view.offer).toBeNull();
    expect(view.note).toBeNull();
  });

  it("moves each server along its own channel and reports the ones it could not update", async () => {
    const newest: Record<string, string | null> = {
      "2.0.0": "2.1.0",
      "2.1.0": null,
      "2.2.0-nightly.20261201.1": "2.2.0-nightly.20261202.1",
    };
    const asked: string[][] = [];
    const result = await updateServers(
      [
        machine("stable", "2.0.0"),
        machine("nightly", "2.2.0-nightly.20261201.1"),
        machine("current", "2.1.0"),
        machine("offline", "2.0.0", { connected: false }),
        machine("manual", "2.0.0", { selfUpdate: null }),
        machine("viewer", "2.0.0", { canMaintain: false }),
        machine("fails", "2.0.0"),
        machine("raced", "2.0.0"),
      ],
      {
        findUpdate: async (version) => newest[version] ?? null,
        confirm: async (servers) => {
          asked.push(servers.map(({ label, targetVersion }) => `${label} ${targetVersion}`));
          return true;
        },
        // Another client updated this one while the question was open.
        runningVersion: (environmentId) => (environmentId === "raced" ? "2.1.0" : "2.0.0"),
        update: async ({ label }) =>
          label === "fails" || label === "raced" ? "not a newer version" : null,
        errorText: String,
      },
    );

    expect(asked.map((servers) => servers.toSorted())).toEqual([
      ["fails 2.1.0", "nightly 2.2.0-nightly.20261202.1", "raced 2.1.0", "stable 2.1.0"],
    ]);
    expect(result?.updated).toBe(2);
    expect(updateServersResultText(result!)).toMatchObject({
      summary: "Updated 2 servers.",
      problem: "3 servers were not updated",
    });
    expect(result?.issues.map(({ label }) => label).toSorted()).toEqual([
      "fails",
      "manual",
      "viewer",
    ]);
  });
});
