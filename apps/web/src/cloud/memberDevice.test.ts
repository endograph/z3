import { expect, it, onTestFinished, vi } from "vite-plus/test";

const attempt = {
  state: "own",
  jkt: "transport",
  environmentId: "work",
  origin: "https://work.example.com",
  callback: "https://work.example.com/pair",
  expiresAtEpochMs: 300_000,
};

async function returnTo(path: string) {
  const stored = new Map([["z3.member.pending", JSON.stringify({ code: "z3m_auto", attempt })]]);
  const page = {
    location: new URL(path, attempt.origin),
    history: {
      replaceState: (_state: unknown, _title: string, next: string) => {
        page.location = new URL(next, attempt.origin);
      },
    },
  };
  onTestFinished(() => void vi.unstubAllGlobals());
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
  const own = "code=a&state=own&key=transport";
  const mine = await returnTo(`/pair#${own}`);
  expect(mine.address).toBe("/pair?join=1");
  expect(mine.taken).toMatchObject({ code: "z3m_auto", attempt });
  expect(mine.isKept).toBe(false);
  for (const path of [
    "/pair#code=a&state=own",
    "/pair#code=a&state=own&key=other",
    "/pair#code=a&state=other&key=transport",
    `/pair#${own}&state=other`,
    `/pair#${own}&emailJwt=x`,
    "/pair#nonce=own&emailJwt=x&state=own",
    "/pair#code=a",
    `/pair/#${own}`,
  ]) {
    const other = await returnTo(path);
    expect(other, path).toEqual({ address: "/pair", taken: undefined, isKept: true });
  }
  expect((await returnTo("/pair#token=ABC")).address).toBe("/pair#token=ABC");
});
