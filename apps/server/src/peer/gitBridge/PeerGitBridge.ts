import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type GitBridgeSendInput,
  type GitBridgeReceiveInput,
  type GitBridgeSendResult,
  type GitBridgeReceiveResult,
  PeerGitHubResult,
  PEER_LINK_GIT_HUBS_ROUTE,
  PEER_LINK_GIT_HUB_MATERIALIZE_ROUTE,
} from "@t3tools/contracts/peerLink";
import { cloneUrlForProtocol, withoutRemoteUrlCredentials } from "@t3tools/shared/cloneUrl";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as ByteSize from "effect/ByteSize";

import * as McpClientInput from "../../mcp/McpClientInput.ts";
import { LINK_EXPIRES_AT_HEADER } from "../../mcp/McpInvocationContext.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import * as PeerLinks from "../PeerLinks.ts";
import { BridgeError, bridgeFailure, checkBranch, makeGit } from "./bridgeGit.ts";
import { transfer } from "./gitPipe.ts";
import { isolatedRepository, review, seedAnchors } from "./quarantine.ts";

type Check = Effect.Effect<void, BridgeError>;

export class PeerGitBridge extends Context.Service<
  PeerGitBridge,
  {
    readonly send: (
      input: GitBridgeSendInput,
      check: Check,
    ) => Effect.Effect<GitBridgeSendResult, BridgeError>;
    readonly receive: (
      input: GitBridgeReceiveInput,
      check: Check,
    ) => Effect.Effect<GitBridgeReceiveResult, BridgeError>;
  }
>()("t3/peer/gitBridge/PeerGitBridge") {}

const HubErrorBody = Schema.Struct({
  error: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
});
const decodeHubErrorBody = Schema.decodeUnknownOption(HubErrorBody);
const encodeApproval = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

function hubErrorMessage(status: number, route: string, code?: string): string {
  if (status === 401) {
    return "The commons link session is unauthorized or expired. Relink the commons and retry.";
  }
  if (status === 403) {
    return "A full-access link to a commons with links enabled is required.";
  }
  switch (code) {
    case "project_deleted":
      return "This commons project was deleted. Pass a new linkedProjectId to send it again.";
    case "identity_mismatch":
      return "Repository identity or Git object format differs from this commons hub.";
    case "cannot_adopt":
      return "Cannot adopt an existing non-bridge project on the commons.";
    case "destination_not_empty":
      return "The destination directory on the commons already exists and is not empty.";
    case "invalid_origin":
      return "The repository origin URL is not a credential-free HTTPS URL.";
    case "origin_mismatch":
      return "The commons checkout origin did not resolve to its local Git hub.";
    default:
      return route === PEER_LINK_GIT_HUBS_ROUTE
        ? "Hub refused. Verify the project is bridge-managed, the repository identity and object format match, and the destination is empty."
        : "The seed reached the hub but checkout failed. Check the destination and retry the same send.";
  }
}

const make = Effect.gen(function* () {
  const digest = yield* Digest.Digest;
  const git = yield* makeGit;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const links = yield* PeerLinks.PeerLinks;
  const projects = yield* ProjectService.ProjectService;
  const identities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const http = yield* HttpClient.HttpClient;

  const post = Effect.fn("PeerGitBridge.post")(
    function* (peer: PeerLinks.ResolvedPeerLink, route: string, body: unknown) {
      const response = yield* HttpClient.withScope(http).execute(
        HttpClientRequest.post(peer.url + route).pipe(
          HttpClientRequest.setHeader("authorization", "Bearer " + peer.token),
          HttpClientRequest.bodyJsonUnsafe(body),
        ),
      );
      const renewed = Option.flatMap(
        Option.fromNullishOr(response.headers[LINK_EXPIRES_AT_HEADER]),
        DateTime.make,
      );
      if (Option.isSome(renewed)) yield* links.recordExpiry(peer.link.environmentId, renewed.value);
      if (response.status !== 200) {
        const parsed = Option.flatMap(yield* response.json.pipe(Effect.option), decodeHubErrorBody);
        const code = Option.getOrUndefined(parsed)?.error;
        return yield* new BridgeError({
          ...(code ? { code } : {}),
          message: hubErrorMessage(response.status, route, code),
        });
      }
      return yield* response.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(PeerGitHubResult)),
      );
    },
    Effect.scoped,
    Effect.timeout("10 minutes"),
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(16384)),
    Effect.mapError(bridgeFailure("The commons did not return a valid Git bridge response.")),
  );

  const open = Effect.fn("PeerGitBridge.open")(function* (
    input: GitBridgeSendInput | GitBridgeReceiveInput,
  ) {
    const project = Option.getOrUndefined(yield* projects.getById(input.projectId));
    if (!project) return yield* new BridgeError({ message: "Unknown local project." });
    const cwd = project.workspaceRoot;
    const peer = yield* links.resolve(input.linkedEnvironmentId);
    if (peer.capabilities.linkGitBridge !== true || peer.link.access !== "full-access") {
      return yield* new BridgeError({
        message: "Use a full-access link to a commons supporting Git bridge.",
      });
    }
    const [objects, format, shallow, promisor] = yield* Effect.all([
      git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]),
      git(cwd, ["rev-parse", "--show-object-format"]),
      git(cwd, ["rev-parse", "--is-shallow-repository"]),
      git(
        cwd,
        [
          "config",
          "--get-regexp",
          "^(remote\\..*\\.(promisor|partialclonefilter)|extensions\\.partialclone)$",
        ],
        { allowMissing: true },
      ),
    ]);
    if (shallow !== "false" || promisor || !(format === "sha1" || format === "sha256")) {
      return yield* new BridgeError({
        message: "Use a complete Git checkout. Shallow and partial clones are unsupported.",
      });
    }
    if (/[\r\n]/.test(objects)) {
      return yield* new BridgeError({ message: "Invalid Git object directory." });
    }
    const linkedProjectId =
      input.linkedProjectId ??
      ProjectId.make(
        Hex.encode(yield* digest.digest(Digest.sha256, new TextEncoder().encode(input.projectId))),
      );
    const linkStamp = String(DateTime.toEpochMillis(peer.link.linkedAt));
    const prefix = `refs/t3code/commons/${input.linkedEnvironmentId}`;
    const sent = `${prefix}/${linkedProjectId}`;
    const approved = `refs/t3code/approved/${input.linkedEnvironmentId}/${linkStamp}/${linkedProjectId}`;
    const received = `refs/t3code/received/${input.linkedEnvironmentId}/${linkedProjectId}`;

    const knownRefs = Effect.gen(function* () {
      const refs = yield* git(cwd, [
        "for-each-ref",
        "--format=%(refname)%00%(objectname)%00%(symref)",
        sent + "/",
        received + "/",
      ]);
      const byOid = new Map<string, string>();
      for (const line of refs ? refs.split("\n") : []) {
        const [refname, oid, symref] = line.split("\0");
        if (refname && oid && !symref && !byOid.has(oid)) byOid.set(oid, refname);
      }
      return { refs: [...byOid.values()], oids: [...byOid.keys()] };
    });

    const list = Effect.fn("PeerGitBridge.list")(function* (dir: string) {
      const remote = yield* transfer(git, dir, peer, linkedProjectId, [
        "ls-remote",
        "--heads",
        "--",
        "t3bridge:",
      ]);
      return remote.split("\n").flatMap((line) => {
        const [oid, branch] = line.split("\trefs/heads/");
        return oid && branch ? [{ oid, branch }] : [];
      });
    });

    const findUnreceived = Effect.fn("PeerGitBridge.findUnreceived")(function* (
      heads: readonly { readonly oid: string; readonly branch: string }[],
      knownOids: readonly string[],
    ) {
      const knownSet = new Set(knownOids);
      const unreceived: string[] = [];
      for (const head of heads) {
        if (knownSet.has(head.oid)) continue;
        // If the tip exists locally and is already an ancestor of a known shared/received commit,
        // it contains no unreceived work.
        const presentLocally = yield* git(cwd, ["cat-file", "-e", `${head.oid}^{commit}`]).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (!presentLocally || knownOids.length === 0) {
          unreceived.push(head.branch);
          continue;
        }
        const ahead = yield* git(cwd, ["rev-list", "-n", "1", head.oid, "--not", ...knownOids], {
          allowMissing: true,
        });
        if (ahead) unreceived.push(head.branch);
      }
      return unreceived;
    });

    const commit = (ref: string) =>
      git(cwd, ["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"]);

    // Hash branch names into a single ref segment so `feature` and `feature/login` never collide.
    const branchKey = Effect.fn("PeerGitBridge.branchKey")(function* (name: string) {
      return Hex.encode(yield* digest.digest(Digest.sha256, new TextEncoder().encode(name)));
    });

    const disableHooks = Effect.gen(function* () {
      const hooks = yield* git(
        cwd,
        ["config", "-z", "--name-only", "--get-regexp", "^hook\\..*\\.(command|event)$"],
        { allowMissing: true },
      );
      return hooks
        .split("\0")
        .filter(Boolean)
        .flatMap((key) => ["-c", key.replace(/\.[^.]+$/, ".enabled=false")]);
    });

    return {
      project,
      cwd,
      objects,
      format,
      linkedProjectId,
      peer,
      prefix,
      sent,
      approved,
      received,
      knownRefs,
      list,
      findUnreceived,
      commit,
      branchKey,
      disableHooks,
    };
  });

  const readExactRef = (cwd: string, refname: string) =>
    git(cwd, ["for-each-ref", "--format=%(refname)%00%(objectname)%00%(symref)", refname]).pipe(
      Effect.map(
        (refs) =>
          refs
            .split("\n")
            .map((line) => line.split("\0"))
            .find(([name, , symbolic]) => name === refname && !symbolic)?.[1] ?? "",
      ),
    );

  const send = Effect.fn("PeerGitBridge.send")(
    function* (input: GitBridgeSendInput, check: Check) {
      const {
        project,
        cwd,
        objects,
        format,
        linkedProjectId,
        peer,
        sent,
        approved,
        knownRefs,
        list,
        findUnreceived,
        branchKey,
        disableHooks,
      } = yield* open(input);
      const branch = yield* checkBranch(
        git,
        cwd,
        input.branch ?? (yield* git(cwd, ["symbolic-ref", "--short", "HEAD"])),
      );
      const target = yield* checkBranch(git, cwd, input.targetBranch ?? branch);
      const source = "refs/heads/" + branch;
      const approvedOid = yield* git(cwd, ["show-ref", "--hash", "--verify", source]);
      const targetKey = yield* branchKey(target);
      const anchor = sent + "/" + targetKey;
      const approvalRef = approved + "/" + targetKey;
      const [previous, approvedForLink] = yield* Effect.all([
        readExactRef(cwd, anchor),
        readExactRef(cwd, approvalRef),
      ]);
      const key = "git-bridge-send";
      const state = encodeApproval([
        input.projectId,
        input.linkedEnvironmentId,
        linkedProjectId,
        branch,
        target,
        approvedOid,
      ]);
      const reply = yield* McpClientInput.answered(key);
      if (reply && (reply.answer !== "accepted" || reply.state !== state))
        return yield* new BridgeError({
          message: "Send approval declined or no longer matches this commit.",
        });
      // Approval is bound to the current link instance (linkedAt) so unlinking and relinking
      // withdraws prior send approval automatically.
      if (!approvedForLink && !reply) {
        const answer = yield* McpClientInput.askApproval({
          key,
          state,
          message: `Send ${project.title} (${cwd}) ${branch} → ${target} at ${approvedOid} to ${peer.link.label} (${input.linkedEnvironmentId})? All commons members will see the full reachable history. This cannot be retracted. Future fast-forward sends to this branch will not ask again.`,
        });
        if (answer !== "accepted")
          return yield* new BridgeError({
            message:
              answer === "asked"
                ? "Waiting for approval."
                : "Send approval was declined or unavailable.",
          });
      }
      if (previous)
        yield* git(cwd, ["merge-base", "--is-ancestor", previous, approvedOid]).pipe(
          Effect.mapError(
            (cause) =>
              new BridgeError({
                message:
                  "This send is not a fast-forward of the approved branch. Choose a different targetBranch.",
                cause,
              }),
          ),
        );
      yield* check;
      if ((yield* git(cwd, ["show-ref", "--hash", "--verify", source])) !== approvedOid)
        return yield* new BridgeError({
          message: "The branch changed during approval. Retry send.",
        });
      const identity = yield* identities.resolve(cwd, { refresh: true });
      const remote = identity?.origin?.remoteUrl ?? identity?.locator.remoteUrl;
      const converted = remote
        ? cloneUrlForProtocol(withoutRemoteUrlCredentials(remote), "https")?.split(/[?#]/)[0]
        : undefined;
      const url = converted && /^https:\/\//i.test(converted) ? converted : undefined;
      const repoKey = identity?.origin?.canonicalKey ?? identity?.canonicalKey;
      const warnings: string[] = [];
      if (yield* git(cwd, ["status", "--porcelain"], { maxBytes: 1, truncate: true }))
        warnings.push("Uncommitted changes were excluded.");
      const dir = yield* isolatedRepository(git, format);
      yield* fs.writeFileString(path.join(dir, "objects", "info", "alternates"), objects + "\n");
      if (yield* git(dir, ["ls-tree", approvedOid, "--", ".gitmodules"]))
        warnings.push("Submodules are not transferred.");
      if (
        yield* git(
          dir,
          [
            "grep",
            "-l",
            "-E",
            "filter[[:space:]]*=[[:space:]]*lfs",
            approvedOid,
            "--",
            ".gitattributes",
            ":(glob)**/.gitattributes",
          ],
          { allowMissing: true },
        )
      ) {
        warnings.push("Git LFS pointers only. LFS objects are not transferred.");
      }
      const result = yield* post(peer, PEER_LINK_GIT_HUBS_ROUTE, {
        projectId: linkedProjectId,
        canonicalRemoteUrl: url,
        repoKey,
        objectFormat: format,
        title: input.title ?? project.title,
        destinationPath: input.destinationPath,
      });
      if (result.projectId !== linkedProjectId)
        return yield* new BridgeError({ message: "The commons returned a different project." });
      yield* check;
      yield* transfer(git, dir, peer, linkedProjectId, [
        "push",
        "--no-follow-tags",
        "--no-recurse-submodules",
        "--no-verify",
        "--",
        "t3bridge:",
        approvedOid + ":refs/heads/" + target,
      ]);
      if (!result.materialized) {
        const done = yield* post(
          peer,
          PEER_LINK_GIT_HUB_MATERIALIZE_ROUTE.replace(":projectId", linkedProjectId),
          { branch: target },
        );
        if (!done.materialized || done.projectId !== linkedProjectId)
          return yield* new BridgeError({ message: "Checkout was not confirmed." });
      }
      const noHooks = yield* disableHooks;
      const anchorUpdate = previous
        ? `update ${anchor} ${approvedOid} ${previous}`
        : `create ${anchor} ${approvedOid}`;
      const approvalUpdate = approvedForLink
        ? `update ${approvalRef} ${approvedOid} ${approvedForLink}`
        : `create ${approvalRef} ${approvedOid}`;
      yield* git(cwd, [...noHooks, "update-ref", "--no-deref", "--stdin"], {
        stdin: `${anchorUpdate}\n${approvalUpdate}\n`,
      });
      const { oids } = yield* knownRefs;
      const listed = yield* list(dir).pipe(Effect.option);
      let unreceivedBranches: string[] = [];
      if (Option.isSome(listed)) {
        unreceivedBranches = yield* findUnreceived(listed.value, oids);
      } else {
        warnings.push("Send succeeded, but listing other branches on the commons hub failed.");
      }
      return {
        linkedProjectId,
        branch: target,
        tipCommit: approvedOid,
        seeded: !result.materialized,
        warnings,
        unreceivedBranches,
      };
    },
    Effect.scoped,
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
    Effect.mapError(bridgeFailure("Cannot send this project to the linked commons.")),
  );

  const receive = Effect.fn("PeerGitBridge.receive")(
    function* (input: GitBridgeReceiveInput, check: Check) {
      const { branch, baseRef } = input;
      const {
        cwd,
        objects,
        format,
        linkedProjectId,
        peer,
        prefix,
        received,
        knownRefs,
        list,
        findUnreceived,
        commit,
        branchKey,
        disableHooks,
      } = yield* open(input);
      yield* checkBranch(git, cwd, branch);
      const base = yield* commit(baseRef ?? "HEAD");
      const { refs: anchorRefs, oids: anchorOids } = yield* knownRefs;
      // Keep the quarantine strictly isolated from the local object store during fetch so
      // thin-pack resolution cannot pull unshared private objects from alternates.
      const quarantineDir = yield* isolatedRepository(git, format);
      yield* seedAnchors(git, quarantineDir, cwd, anchorRefs);
      const heads = yield* list(quarantineDir);
      if (!heads.some((head) => head.branch === branch))
        return yield* new BridgeError({
          message: `Branch missing. Push it with git push origin <branch> on the commons. Available branches: ${heads
            .slice(0, 50)
            .map((head) => head.branch)
            .join(", ")}`,
        });
      yield* transfer(git, quarantineDir, peer, linkedProjectId, [
        "-c",
        "fetch.fsckObjects=true",
        "-c",
        "transfer.fsckObjects=true",
        "fetch",
        "--no-tags",
        "--no-recurse-submodules",
        "--",
        "t3bridge:",
        `refs/heads/${branch}:refs/heads/incoming`,
      ]);
      const summary = yield* review(git, quarantineDir, objects, base);
      yield* check;
      const noHooks = yield* disableHooks;
      const operationId = SecureRandom.uuidV4Unsafe();
      const localRef = prefix + "/" + operationId;
      yield* git(
        cwd,
        [
          ...noHooks,
          "fetch",
          "--no-tags",
          "--no-write-fetch-head",
          "--no-recurse-submodules",
          "--",
          quarantineDir,
          summary.tipCommit,
        ],
        { env: { GIT_ALLOW_PROTOCOL: "file" } },
      );
      const receivedAnchor = `${received}/${yield* branchKey(branch)}`;
      yield* git(cwd, [...noHooks, "update-ref", "--no-deref", "--stdin"], {
        stdin:
          `create ${localRef} ${summary.tipCommit}\n` +
          `update ${receivedAnchor} ${summary.tipCommit}\n`,
      });
      const unreceivedBranches = yield* findUnreceived(heads, [...anchorOids, summary.tipCommit]);
      return {
        ...summary,
        branch,
        localRef,
        unreceivedBranches,
      };
    },
    Effect.scoped,
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
    Effect.mapError(bridgeFailure("Cannot receive this branch for review.")),
  );

  return PeerGitBridge.of({ send, receive });
});
export const layer = Layer.effect(PeerGitBridge, make);
