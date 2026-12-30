import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    T3CODE_IOS_PERSONAL_TEAM: process.env.TEST_STANDALONE,
    T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID: "example.app",
    Z3_JOIN_HOST: process.env.Z3_JOIN_HOST,
    Z3_SHARED_HOST: process.env.Z3_SHARED_HOST,
    T3CODE_BETA_PASS_ISSUER: process.env.T3CODE_BETA_PASS_ISSUER,
    T3CODE_BETA_PASS_PUBLIC_KEYS: process.env.T3CODE_BETA_PASS_PUBLIC_KEYS,
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.t3tools.t3code"],
  ["production", "com.t3tools.t3code"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // Copied thread links open this app only while app.t3.codes lists it.
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
  expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
});

it("signs only the configured invitation domains for the standalone iOS build", async () => {
  vi.stubEnv("TEST_STANDALONE", "1");
  vi.stubEnv("Z3_JOIN_HOST", "");
  vi.stubEnv("Z3_SHARED_HOST", "");
  expect((await loadConfig("production")).ios?.associatedDomains).toEqual([]);
  vi.stubEnv("Z3_JOIN_HOST", "links.example");
  vi.stubEnv("Z3_SHARED_HOST", "work.example");
  const app = await loadConfig("production");
  expect(app.ios?.associatedDomains).toEqual(["applinks:links.example", "applinks:work.example"]);
  expect(app.extra).toMatchObject({ joinHost: "links.example", sharedHost: "work.example" });
});

it("never builds without the beta gate because one of its values is missing", async () => {
  for (const [issuer, keys] of [
    ["https://auth.example.com", " "],
    ["", "pem"],
  ]) {
    vi.stubEnv("T3CODE_BETA_PASS_ISSUER", issuer);
    vi.stubEnv("T3CODE_BETA_PASS_PUBLIC_KEYS", keys);
    await expect(loadConfig("production")).rejects.toThrow("T3CODE_BETA_PASS_PUBLIC_KEYS");
  }
  vi.stubEnv("T3CODE_BETA_PASS_PUBLIC_KEYS", "");
  expect((await loadConfig("production")).extra?.betaPass).toBeUndefined();
});
