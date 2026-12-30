import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  destinationDeepLink,
  destinationLink,
  destinationPath,
  launcherLinkBase,
  type LinkDestination,
  parseDestinationPath,
  parseLauncherLink,
  parseWebDestinationLink,
} from "./destinationLinks.ts";
import {
  buildNewThreadLink,
  parseNewThreadLink,
  parseThreadLinkPrompt,
  promptLinkAppPath,
  promptLinkDeepLink,
  promptLinkRepositoryName,
  type PromptLinkSourceControl,
  sanitizeLinkedPrompt,
  withoutPromptLinkParams,
} from "./promptLinks.ts";
import { hostedThreadLink } from "./threadLinks.ts";

describe("sanitizeLinkedPrompt", () => {
  it("removes characters a reader cannot see and counts them", () => {
    const tagged = "rate me" + String.fromCodePoint(0xe0041, 0xe0042);
    expect(sanitizeLinkedPrompt(`a\u200Bb\u202Ec\uFEFF${tagged}`)).toEqual({
      text: "abcrate me",
      hiddenCharacters: 5,
    });
    expect(sanitizeLinkedPrompt("a\u2028b\u2029c")).toEqual({
      text: "a\nb\nc",
      hiddenCharacters: 0,
    });
  });

  it("keeps the first line's indentation of a multiline prompt", () => {
    expect(sanitizeLinkedPrompt('\n    if ready:\n        print("go")\n')).toEqual({
      text: '    if ready:\n        print("go")',
      hiddenCharacters: 0,
    });
    expect(sanitizeLinkedPrompt("  Rate me  ").text).toBe("Rate me");
  });
});

const noSourceControl: PromptLinkSourceControl = {
  repository: () => null,
  pullRequest: () => null,
};

describe("parseNewThreadLink", () => {
  it("reads a shared prompt with its optional model", () => {
    expect(
      parseNewThreadLink("?prompt=Rate+me&provider=Codex&model=gpt-5", noSourceControl),
    ).toEqual({
      ok: true,
      value: {
        kind: "new",
        prompt: { text: "Rate me", hiddenCharacters: 0 },
        repository: null,
        provider: "codex",
        model: "gpt-5",
      },
    });
  });

  it("expands GitHub short forms and reads full URLs as written", () => {
    const seen: Array<string> = [];
    const recording: PromptLinkSourceControl = {
      repository: (url) => (seen.push(url), null),
      pullRequest: (url) => (seen.push(url), null),
    };
    for (const search of [
      "?prompt=x&repo=octocat/Hello-World.git",
      "?prompt=x&repo=mona_acme/tool",
      "?prompt=x&repo=https://bitbucket.org/a/b",
      "?pr=octocat/Hello-World/4",
      "?pr=octocat/Hello-World%234",
      "?pr=mona_acme/tool%2342",
      "?pr=https://bitbucket.org/a/b/pull-requests/4",
    ]) {
      parseNewThreadLink(search, recording);
    }
    expect(seen).toEqual([
      "https://github.com/octocat/Hello-World",
      "https://github.com/mona_acme/tool",
      "https://bitbucket.org/a/b",
      "https://github.com/octocat/Hello-World/pull/4",
      "https://github.com/octocat/Hello-World/pull/4",
      "https://github.com/mona_acme/tool/pull/42",
      "https://bitbucket.org/a/b/pull-requests/4",
    ]);
  });

  it("refuses links it cannot open safely", () => {
    expect(parseNewThreadLink("?repo=a/b", noSourceControl).ok).toBe(false);
    expect(parseNewThreadLink("?prompt=%E2%80%8B", noSourceControl).ok).toBe(false);
    expect(parseThreadLinkPrompt("?prompt=%E2%80%8B").ok).toBe(false);
    expect(parseNewThreadLink("?prompt=x&repo=a/b", noSourceControl).ok).toBe(false);
    expect(parseNewThreadLink("?pr=a/b/1", noSourceControl).ok).toBe(false);
    expect(parseNewThreadLink(`?prompt=${"x".repeat(8_001)}`, noSourceControl).ok).toBe(false);
    const acceptAll: PromptLinkSourceControl = {
      ...noSourceControl,
      repository: (url) => ({ host: "github.com", path: "a/b", url }),
    };
    for (const owner of ["_foo", "foo_", "a".repeat(40)]) {
      expect(parseNewThreadLink(`?prompt=x&repo=${owner}/tool`, acceptAll).ok, owner).toBe(false);
    }
  });
});

describe("promptLinkRepositoryName", () => {
  it("names a repository off GitHub with its host", () => {
    const repository = (host: string) => ({ host, path: "a/b", url: `https://${host}/a/b` });
    expect(promptLinkRepositoryName(repository("github.com"))).toBe("a/b");
    expect(promptLinkRepositoryName(repository("bitbucket.org"))).toBe("bitbucket.org/a/b");
  });
});

describe("thread links", () => {
  it("reads the prompt and leaves other parameters in place", () => {
    expect(parseThreadLinkPrompt("?prompt=Fix+it")).toEqual({
      ok: true,
      value: { text: "Fix it", hiddenCharacters: 0 },
    });
    expect(parseThreadLinkPrompt("?panel=diff")).toEqual({ ok: true, value: null });
    expect(withoutPromptLinkParams("?prompt=x&panel=diff")).toBe("?panel=diff");
  });
});

describe("link round trips", () => {
  it("builds a link that parses back to the same prompt", () => {
    const link = buildNewThreadLink({
      prompt: "Swear count & rating?",
      repository: {
        host: "bitbucket.org",
        path: "pingdotgg/t3code",
        url: "https://bitbucket.org/pingdotgg/t3code",
      },
      provider: "claudeAgent",
      model: "opus",
    });
    const path = promptLinkAppPath(link);
    expect(path).toBe(new URL(link).pathname + new URL(link).search);
    expect(new URL(link).searchParams.get("repo")).toBe("https://bitbucket.org/pingdotgg/t3code");
    const parsed = parseNewThreadLink(new URL(link).search, {
      ...noSourceControl,
      repository: (url) => ({ host: "bitbucket.org", path: "pingdotgg/t3code", url }),
    });
    expect(parsed.ok && parsed.value.kind === "new" && parsed.value.prompt.text).toBe(
      "Swear count & rating?",
    );
  });

  it("opens a copied thread link in the app at that thread", () => {
    const link = hostedThreadLink({
      environmentId: EnvironmentId.make("env-1"),
      threadId: ThreadId.make("mcp:1"),
    });
    const path = promptLinkAppPath(link);
    expect(path).toBe("/env-1/mcp%3A1");
    const deepLink = promptLinkDeepLink(path!);
    expect(deepLink).toBe("t3code://threads/env-1/mcp%3A1");
    expect(promptLinkAppPath(deepLink)).toBe(path);
  });

  it("maps app scheme and hosted links to in-app paths, and nothing else", () => {
    expect(promptLinkAppPath("t3code://new?prompt=hi")).toBe("/new?prompt=hi");
    expect(promptLinkAppPath("t3code-dev://threads/env-1/thread-1")).toBe("/env-1/thread-1");
    expect(promptLinkAppPath("https://app.t3.codes/env-1/thread-1?prompt=go")).toBe(
      "/env-1/thread-1?prompt=go",
    );
    expect(promptLinkAppPath("https://app.t3.codes/threads/env-1/thread-1")).toBe(
      "/env-1/thread-1",
    );
    expect(promptLinkAppPath("https://app.t3.codes/threads/env-1/thread-1?prompt=go")).toBe(
      "/env-1/thread-1?prompt=go",
    );
    // The web app's own thread route, reloaded, is no link.
    expect(promptLinkAppPath("https://app.t3.codes/env-1/thread-1")).toBeNull();
    expect(promptLinkAppPath("https://app.t3.codes/threads/env-1")).toBeNull();
    expect(promptLinkAppPath("https://app.t3.codes/settings/general")).toBeNull();
    expect(promptLinkAppPath("https://evil.test/new?prompt=hi")).toBeNull();
    expect(promptLinkAppPath("t3code://app/index.html")).toBeNull();
  });

  it("maps links in browsers without URL.canParse, such as Safari before 17", () => {
    const canParse = URL.canParse;
    Reflect.deleteProperty(URL, "canParse");
    try {
      expect(promptLinkAppPath("https://app.t3.codes/new?prompt=hi")).toBe("/new?prompt=hi");
      expect(promptLinkAppPath("https://app.t3.codes/")).toBeNull();
      expect(promptLinkAppPath("not a url")).toBeNull();
    } finally {
      URL.canParse = canParse;
    }
  });
});

describe("plain links to threads and environments", () => {
  const environment = (id: string): LinkDestination => ({
    kind: "environment",
    environmentId: EnvironmentId.make(id),
  });
  const thread = (id: string, threadId: string): LinkDestination => ({
    kind: "thread",
    environmentId: EnvironmentId.make(id),
    threadId: ThreadId.make(threadId),
  });
  const launcher = launcherLinkBase("links.example");
  const origins = ["https://commons.example/"];

  it("carries any id through every form, escaped once", () => {
    for (const destination of [
      environment("env-1"),
      environment("env.1 (home)"),
      thread("env-1", "thread-1"),
      thread("a/b", "thread:delegated/mcp%3A1."),
      thread("ünïcode 🎉", "what?#[x]'s!~*"),
    ]) {
      const path = destinationPath(destination);
      expect(path.slice(1)).toMatch(/^[a-z]+(?:\/(?:[A-Za-z0-9_-]|%[0-9A-F]{2})+){1,2}$/);
      expect(parseDestinationPath(path)).toEqual(destination);
      expect(parseLauncherLink(destinationLink(destination, launcher))).toEqual(destination);
      const onCommons = destinationLink(destination, "https://commons.example");
      expect(parseWebDestinationLink(onCommons, origins)).toEqual(destination);
      expect(parseWebDestinationLink(onCommons, [])).toBeNull();
      // The launcher copies the path into the app link as it is.
      const deepLink = destinationDeepLink(destination);
      expect(deepLink).toBe(`z3:/${path}`);
      const appPath = promptLinkAppPath(deepLink)!;
      expect(appPath).toBe(path.replace("/threads/", "/"));
      expect(promptLinkAppPath(`t3code:/${path}`)).toBe(appPath);
      expect(promptLinkAppPath(destinationLink(destination, launcher))).toBe(appPath);
      expect(promptLinkDeepLink(appPath, "z3")).toBe(deepLink);
    }
  });

  it("falls back to the hosted app for a thread and the installed app for an environment", () => {
    expect(destinationLink(thread("env.1", "t1"), null)).toBe(
      "https://app.t3.codes/threads/env%2E1/t1",
    );
    expect(destinationLink(thread("env-1", "t1"), null, "https://preview.example")).toBe(
      "https://preview.example/threads/env-1/t1",
    );
    expect(destinationLink(environment("env.1"), null)).toBe("z3://environments/env%2E1");
  });

  it("reads nothing but a destination", () => {
    for (const path of [
      "",
      "/",
      "//evil.example",
      "/threads/env-1",
      "/threads/env-1/",
      "/threads/env-1/t1/",
      "/threads/env-1/t1/extra",
      "/threads/env-1/t1?prompt=go",
      "/threads/env-1/t1#token=x",
      "/threads/%2E%2E/t1",
      "/threads/env-1/%2E",
      "/threads/env-1/%zz",
      "/threads/env-1/%C3",
      "/threads/env-1/%2e",
      "/threads/%20/t1",
      "/threads/../t1",
      "/environments",
      "/environments/env-1/add",
      "/environments/%2E%2E",
      `/environments/${"a".repeat(601)}`,
      "/settings/general",
      "/pair",
    ]) {
      expect(parseDestinationPath(path), path).toBeNull();
      expect(promptLinkAppPath(`https://links.example/open#${path}`), path).toBeNull();
      expect(parseWebDestinationLink(`https://commons.example${path}`, origins), path).toBeNull();
    }
    for (const href of [
      "http://links.example/open#/environments/env-1",
      "https://user@links.example/open#/environments/env-1",
      "https://links.example/open?x=1#/environments/env-1",
      "https://links.example/open/#/environments/env-1",
      "https://links.example/other#/environments/env-1",
      "javascript://links.example/open#/environments/env-1",
    ]) {
      expect(parseLauncherLink(href), href).toBeNull();
      expect(promptLinkAppPath(href), href).toBeNull();
    }
    for (const href of [
      "https://user@commons.example/environments/env-1",
      "https://commons.example/environments/env-1?",
      "https://commons.example/environments/env-1#",
      "https://commons.example:8443/environments/env-1",
    ]) {
      expect(parseWebDestinationLink(href, origins), href).toBeNull();
    }
    expect(promptLinkAppPath("z3://environments/env-1?prompt=go")).toBeNull();
    expect(promptLinkAppPath("z3://environments")).toBeNull();
    expect(promptLinkAppPath("z3://environments/env-1/add")).toBeNull();
  });
});
