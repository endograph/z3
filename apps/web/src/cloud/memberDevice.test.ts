import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const attempt = {
  state: "own",
  attempt: "attempt",
  jkt: "transport",
  environmentId: "work",
  origin: "https://work.example.com",
  callback: "https://work.example.com/pair",
  expiresAtEpochMs: 300_000,
};
const LINK = `z3e_${"a".repeat(43)}`;
const INVITATION = `z3t_${"a".repeat(43)}`;
const OWN = "code=a&state=own&key=transport";

beforeEach(() => void vi.useFakeTimers({ now: 0 }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function returnTo(path: string, pending: unknown = { code: "z3m_auto", attempt }) {
  const stored = new Map([["z3.member.pending", JSON.stringify(pending)]]);
  const page = {
    location: new URL(path, attempt.origin),
    history: {
      replaceState: (_state: unknown, _title: string, next: string) => {
        page.location = new URL(next, attempt.origin);
      },
    },
  };
  vi.stubGlobal("window", page);
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    removeItem: (key: string) => stored.delete(key),
  });
  const { browserReturn, forwardBrowserReturn } = await import("./memberDevice");
  forwardBrowserReturn();
  const { pathname, search, hash } = page.location;
  return { address: pathname + search + hash, taken: browserReturn(), isKept: stored.size === 1 };
}

it("takes only the return of the sign-in this tab started, and clears every other", async () => {
  const mine = await returnTo(`/pair#${OWN}`);
  expect(mine.taken).toMatchObject({ code: "z3m_auto", attempt });
  expect(mine.isKept).toBe(false);
  for (const path of [
    "/pair#code=a&state=own",
    "/pair#code=a&state=own&key=other",
    "/pair#code=a&state=other&key=transport",
    `/pair#${OWN}&state=other`,
    "/pair#nonce=own&emailJwt=x",
    "/pair#code=a",
    `/pair/#${OWN}`,
  ]) {
    const other = await returnTo(path);
    expect(other, path).toEqual({ address: "/pair", taken: undefined, isKept: true });
  }
  expect((await returnTo("/pair#token=ABC")).address).toBe("/pair#token=ABC");
});

it("goes on where the sign-in can start again with the same link", async () => {
  for (const [code, address] of [
    ["z3m_auto", "/pair?join=1"],
    ["z3:sign-in", "/pair"],
    [LINK, `/pair#token=${LINK}&shared=1`],
    [INVITATION, `/pair#token=${INVITATION}`],
  ])
    expect((await returnTo(`/pair#${OWN}`, { code, attempt })).address).toBe(address);
});

it("drops a sign-in from before an update, and one that is over", async () => {
  const challenge = { nonce: "own", challengeToken: "signed" };
  const { attempt: _, ...older } = attempt;
  for (const pending of [
    { code: LINK, challenge },
    { code: LINK, attempt: older },
  ])
    expect(await returnTo(`/pair#${OWN}&nonce=own&emailJwt=x`, pending)).toEqual({
      address: "/pair",
      taken: undefined,
      isKept: false,
    });
  expect((await returnTo("/settings")).isKept).toBe(true);
  vi.setSystemTime(attempt.expiresAtEpochMs);
  expect((await returnTo("/settings")).isKept).toBe(false);
  // It still says that it took too long.
  expect((await returnTo(`/pair#${OWN}`)).taken).toBeDefined();
});
