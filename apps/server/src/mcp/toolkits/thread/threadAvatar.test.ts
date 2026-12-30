import {
  decodeThreadAvatarTag,
  encodeThreadAvatarTag,
  listThreadAvatarTags,
  resolveThreadAvatarFromTags,
} from "@t3tools/contracts/threadAvatarTag";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import * as fs from "node:fs";
import * as path from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as ServerConfig from "../../../config.ts";
import {
  normalizeThreadAvatarSvg,
  resolveThreadAvatarAssetPath,
  saveThreadAvatarDataUrl,
} from "../../../assets/ThreadAvatarStore.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../../../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const layerThreadToolkit = McpHttpServer.layerThreadToolkit.pipe(
  Layer.provide(Layer.mock(ThreadSearch.ThreadSearch)({})),
  Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
  Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
  Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
  Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
  Layer.provide(
    Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
  ),
);

const declaredFailure = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text" ? JSON.parse(text.text) : undefined;
};

const threadId = ThreadId.make("avatar-test-thread");
const projectId = ProjectId.make("avatar-test-project");
const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("avatar-test-env"),
  requestNamespace: "avatar-test-session",
  thread: {
    threadId,
    providerSessionId: "avatar-test-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
};
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "avatar-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "avatar-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

describe("threadAvatarTag codec", () => {
  it("round-trips emoji, lucide, monogram, and asset avatars", () => {
    const cases = [
      { kind: "emoji", emoji: "🦊" },
      { kind: "lucide", name: "bot", color: "blue" },
      { kind: "monogram", text: "FX", color: "orange" },
      { kind: "asset", assetId: "0123456789abcdef.svg" },
      { kind: "asset", assetId: "fedcba9876543210.icns" },
    ] as const;
    for (const avatar of cases) {
      const encoded = encodeThreadAvatarTag(avatar);
      expect(encoded).not.toBeNull();
      expect(decodeThreadAvatarTag(encoded!)).toEqual(avatar);
    }
  });

  it("ignores non-avatar or malformed tags and prefers the latest valid avatar tag", () => {
    expect(decodeThreadAvatarTag("private")).toBeNull();
    expect(decodeThreadAvatarTag("avatar:lucide:notacolor:bot")).toBeNull();
    expect(decodeThreadAvatarTag("avatar:lucide:blue:Not Valid")).toBeNull();
    expect(decodeThreadAvatarTag("avatar:asset:../etc/passwd.svg")).toBeNull();
    expect(decodeThreadAvatarTag("avatar:asset:0123456789abcdef.html")).toBeNull();
    expect(
      resolveThreadAvatarFromTags([
        "private",
        "avatar:emoji:🦊",
        "avatar:lucide:invalid:bot",
        "avatar:asset:0123456789abcdef.svg",
      ]),
    ).toEqual({ kind: "asset", assetId: "0123456789abcdef.svg" });
    expect(listThreadAvatarTags(["ops", "avatar:emoji:🦊", "avatar:lucide:blue:bot"])).toEqual([
      "avatar:emoji:🦊",
      "avatar:lucide:blue:bot",
    ]);
  });

  it("rejects lucide names that would exceed the 64-character ThreadTag limit", () => {
    expect(
      encodeThreadAvatarTag({
        kind: "lucide",
        color: "emerald",
        name: "a".repeat(50),
      }),
    ).toBeNull();
  });

  it("normalizes inline SVG by adding missing xmlns and rejects non-SVG text", () => {
    const normalized = normalizeThreadAvatarSvg('<svg viewBox="0 0 24 24"><circle r="10"/></svg>');
    expect(normalized).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(normalizeThreadAvatarSvg("<div>not svg</div>")).toBeNull();
  });
});

describe("t3_thread_organize avatar actions", () => {
  it.effect(
    "sets, replaces, deduplicates, and clears avatars including inline SVG and image files",
    () => {
      let tags: Array<string> = ["ops"];
      const dispatched: Array<OrchestrationV2ServerCommand> = [];
      return Effect.gen(function* () {
        const server = yield* McpServer.McpServer;
        const config = yield* ServerConfig.ServerConfig;
        const call = (args: Record<string, unknown>) =>
          server
            .callTool({ name: "t3_thread_organize", arguments: args })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              Effect.provideService(McpSchema.McpServerClient, client),
            );

        // Missing avatar fails cleanly.
        const missing = yield* call({ action: "set_avatar" });
        expect(declaredFailure(missing)).toMatchObject({ code: "invalid_request" });

        // Set emoji avatar on calling thread (threadId omitted).
        const setEmoji = yield* call({
          action: "set_avatar",
          avatar: { kind: "emoji", emoji: "🦊" },
        });
        expect(setEmoji.isError).toBe(false);
        expect(setEmoji.structuredContent).toEqual({ sequence: 1 });
        expect(tags).toEqual(["ops", "avatar:emoji:🦊"]);

        // Setting the same avatar again is a no-op.
        const sameAgain = yield* call({
          action: "set_avatar",
          avatar: { kind: "emoji", emoji: "🦊" },
        });
        expect(sameAgain.isError).toBe(false);
        expect(sameAgain.structuredContent).toEqual({ sequence: 0 });
        expect(dispatched).toHaveLength(1);

        // Inline SVG without xmlns is normalized, persisted content-addressed, and tagged.
        const setSvg = yield* call({
          action: "set_avatar",
          avatar: {
            kind: "svg",
            svg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#f97316"/></svg>',
          },
        });
        expect(setSvg.isError).toBe(false);
        expect(tags).toHaveLength(2);
        const svgTag = tags[1]!;
        expect(svgTag).toMatch(/^avatar:asset:[a-f0-9]{16}\.svg$/);
        const svgAssetId = svgTag.slice("avatar:asset:".length);
        const svgFilePath = resolveThreadAvatarAssetPath(config.stateDir, svgAssetId)!;
        expect(fs.readFileSync(svgFilePath, "utf8")).toContain(
          'xmlns="http://www.w3.org/2000/svg"',
        );

        // Invalid SVG is rejected cleanly.
        const badSvg = yield* call({
          action: "set_avatar",
          avatar: { kind: "svg", svg: "<script>alert(1)</script>" },
        });
        expect(declaredFailure(badSvg)).toMatchObject({ code: "invalid_request" });

        // Relative workspace image file (.png) is copied into thread-avatars and replaces the SVG tag.
        const workspaceDir = path.join(config.stateDir, "mock-workspace");
        fs.mkdirSync(workspaceDir, { recursive: true });
        const pngBytes = Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "base64",
        );
        fs.writeFileSync(path.join(workspaceDir, "bot.png"), pngBytes);
        const setFile = yield* call({
          action: "set_avatar",
          avatar: { kind: "file", path: "bot.png" },
        });
        expect(setFile.isError).toBe(false);
        expect(tags).toHaveLength(2);
        expect(tags[0]).toBe("ops");
        expect(tags[1]).toMatch(/^avatar:asset:[a-f0-9]{16}\.png$/);

        // Data URL helper also stores supported formats cleanly.
        const uploadedId = saveThreadAvatarDataUrl(
          config.stateDir,
          "icon.png",
          `data:image/png;base64,${pngBytes.toString("base64")}`,
        );
        expect(uploadedId).toMatch(/^[a-f0-9]{16}\.png$/);

        // Clearing removes avatar tags while preserving unrelated tags.
        const cleared = yield* call({ action: "clear_avatar" });
        expect(cleared.isError).toBe(false);
        expect(tags).toEqual(["ops"]);

        // Clearing again when already empty is a no-op.
        const beforeNoop = dispatched.length;
        const clearedAgain = yield* call({ action: "clear_avatar" });
        expect(clearedAgain.isError).toBe(false);
        expect(clearedAgain.structuredContent).toEqual({ sequence: 0 });
        expect(dispatched).toHaveLength(beforeNoop);
      }).pipe(
        Effect.provide(
          layerThreadToolkit.pipe(
            Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
            Layer.provide(NodeCrypto.layer),
            Layer.provide(
              Layer.effect(
                ProjectService.ProjectService,
                Effect.gen(function* () {
                  const config = yield* ServerConfig.ServerConfig;
                  return ProjectService.ProjectService.of({
                    getById: () =>
                      Effect.succeed(
                        Option.some({
                          id: projectId,
                          workspaceRoot: path.join(config.stateDir, "mock-workspace"),
                        } as never),
                      ),
                  } as never);
                }),
              ),
            ),
            Layer.provide(
              Layer.mock(ThreadManagement.ThreadManagementService)({
                getThreadShell: () =>
                  Effect.succeed({
                    id: threadId,
                    projectId,
                    providerInstanceId: ProviderInstanceId.make("codex"),
                    runtimeMode: "auto",
                    interactionMode: "default",
                    archivedAt: null,
                    activeRunId: RunId.make("active-run"),
                    pendingBackgroundTasks: [],
                    deletedAt: null,
                    tags,
                  } as never),
                getProjectThreadRecords: () =>
                  Effect.succeed({
                    thread: {
                      id: threadId,
                      projectId,
                      worktreePath: null,
                      runtimeMode: "auto",
                      interactionMode: "default",
                      deletedAt: null,
                      tags,
                    },
                  } as never),
                dispatch: (command: OrchestrationV2ServerCommand) =>
                  Effect.sync(() => {
                    dispatched.push(command);
                    if (command.type === "thread.tag.set") {
                      tags = command.tagged
                        ? tags.includes(command.tag)
                          ? tags
                          : [...tags, command.tag]
                        : tags.filter((tag) => tag !== command.tag);
                    }
                    return { sequence: dispatched.length } as never;
                  }),
              }),
            ),
            Layer.provideMerge(
              ServerConfig.layerTest(process.cwd(), { prefix: "t3-thread-avatar-test-" }),
            ),
            Layer.provide(NodeServices.layer),
          ),
        ),
      );
    },
  );
});
