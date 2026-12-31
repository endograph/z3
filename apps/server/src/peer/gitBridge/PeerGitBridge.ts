import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type GitBridgeSendInput,
  type GitBridgeReceiveInput,
  type GitBridgeSendResult,
  type GitBridgeReceiveResult,
  PeerGitCheckoutStatus,
  PeerGitHubResult,
  PEER_LINK_GIT_HUB_CHECKOUT_ROUTE,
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
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as ByteSize from "effect/ByteSize";

import * as McpClientInput from "../../mcp/McpClientInput.ts";
import { LINK_EXPIRES_AT_HEADER } from "../../mcp/McpInvocationContext.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import { branchNameFromHeadRef } from "../../vcs/gitRefs.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { SIGN_IN_REQUIRED, signInAgain } from "../linkAdmission.ts";
import * as PeerLinks from "../PeerLinks.ts";
import { BridgeError, bridgeFailure, checkBranch, makeGit } from "./bridgeGit.ts";
import { approvedRefs, commonsRefs, listRefs, notReachedBy, receivedRefs } from "./bridgeRefs.ts";
import { capNames } from "./flaggedFiles.ts";
import { transfer } from "./gitPipe.ts";
import { isolatedRepository, review, seedAnchors } from "./quarantine.ts";

type Check = Effect.Effect<void, BridgeError>;

/** The thread that calls, for what a call leaves out. */
export interface BridgeCaller {
  readonly projectId: ProjectId;
  /** Its own worktree. Null when it works in the project's main checkout. */
  readonly worktreePath: string | null;
}

export class PeerGitBridge extends Context.Service<
  PeerGitBridge,
  {
    readonly send: (
      input: GitBridgeSendInput,
      check: Check,
      caller: BridgeCaller | undefined,
    ) => Effect.Effect<GitBridgeSendResult, BridgeError>;
    readonly receive: (
      input: GitBridgeReceiveInput,
      check: Check,
      caller: BridgeCaller | undefined,
    ) => Effect.Effect<GitBridgeReceiveResult, BridgeError>;
  }
>()("t3/peer/gitBridge/PeerGitBridge") {}

const HubErrorBody = Schema.Struct({
  error: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
});
const decodeHubErrorBody = Schema.decodeUnknownOption(HubErrorBody);
const decodeCheckoutStatus = Schema.decodeUnknownEffect(PeerGitCheckoutStatus);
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

/** Constant text: anything from the commons in it could be read as an instruction or run by a shell. */
const NEXT_AFTER_RECEIVE =
  "Received for review only. Nothing was published. Getting it onto GitHub or another forge is a separate step that you do here with ordinary git, if the user asked for it and after review: push tipCommit to origin. Quote the branch name, because the commons chose it.";

const make = Effect.gen(function* () {
  const digest = yield* Digest.Digest;
  const git = yield* makeGit;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const links = yield* PeerLinks.PeerLinks;
  const projects = yield* ProjectService.ProjectService;
  const identities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const vcs = yield* GitVcsDriver.GitVcsDriver;
  const http = yield* links.transport;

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
          message:
            response.status === 401 && code === SIGN_IN_REQUIRED
              ? signInAgain(peer.link.label)
              : hubErrorMessage(response.status, route, code),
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

  /** What the commons checkout has not pushed. Undefined when the commons cannot say: it is older or unreachable. */
  const unpushedCommits = Effect.fn("PeerGitBridge.unpushedCommits")(
    function* (peer: PeerLinks.ResolvedPeerLink, projectId: ProjectId, branch: string) {
      const response = yield* HttpClient.withScope(http).execute(
        HttpClientRequest.get(
          peer.url + PEER_LINK_GIT_HUB_CHECKOUT_ROUTE.replace(":projectId", projectId),
        ).pipe(
          HttpClientRequest.setHeader("authorization", "Bearer " + peer.token),
          HttpClientRequest.setUrlParam("branch", branch),
        ),
      );
      if (response.status !== 200) return undefined;
      return (yield* response.json.pipe(Effect.flatMap(decodeCheckoutStatus))).unpushedCommits;
    },
    Effect.scoped,
    Effect.timeout("15 seconds"),
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(16384)),
    Effect.orElseSucceed(() => undefined),
  );

  const disableHooks = Effect.fn("PeerGitBridge.disableHooks")(function* (cwd: string) {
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

  /** Where the calling thread works, if Git has that registered as a worktree of this project. */
  const callerCheckout = Effect.fn("PeerGitBridge.callerCheckout")(function* (
    project: { readonly id: ProjectId; readonly workspaceRoot: string },
    caller: BridgeCaller | undefined,
  ) {
    if (caller?.projectId !== project.id) return undefined;
    if (caller.worktreePath === null) return project.workspaceRoot;
    const registered = yield* vcs
      .findWorktreePath(project.workspaceRoot, caller.worktreePath)
      .pipe(Effect.orElseSucceed(() => null));
    return registered ?? undefined;
  });

  /**
   * The project on the commons that this repository was sent to or received from. A record holds an
   * ID that a caller here once passed or that was derived, so the commons cannot redirect a call.
   */
  const recordedProjectId = Effect.fn("PeerGitBridge.recordedProjectId")(function* (
    cwd: string,
    environmentId: EnvironmentId,
  ) {
    const prefixes = [commonsRefs(environmentId), receivedRefs(environmentId)];
    const recorded = new Set<string>();
    for (const { name } of yield* listRefs(git, cwd, ...prefixes)) {
      const prefix = prefixes.find((known) => name.startsWith(known + "/"))!;
      const [linkedProject, branch] = name.slice(prefix.length + 1).split("/");
      if (linkedProject && branch) recorded.add(linkedProject);
    }
    if (recorded.size > 1)
      return yield* new BridgeError({
        message: `This repository has more than one project on that commons. Pass linkedProjectId, one of: ${capNames([...recorded]).join(", ")}`,
      });
    const [only] = recorded;
    return only === undefined ? undefined : ProjectId.make(only);
  });

  const open = Effect.fn("PeerGitBridge.open")(function* (
    input: GitBridgeSendInput | GitBridgeReceiveInput,
    caller: BridgeCaller | undefined,
    operation: "send" | "receive",
  ) {
    const projectId = input.projectId ?? caller?.projectId;
    if (projectId === undefined)
      return yield* new BridgeError({
        message: "Pass projectId. Only a thread in a project has a default one.",
      });
    const project = Option.getOrUndefined(yield* projects.getById(projectId));
    if (!project) return yield* new BridgeError({ message: "Unknown local project." });
    const cwd = project.workspaceRoot;
    const checkout = yield* callerCheckout(project, caller);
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
    const namedProjectId =
      input.linkedProjectId ?? (yield* recordedProjectId(cwd, input.linkedEnvironmentId));
    const linkedProjectId =
      namedProjectId ??
      ProjectId.make(
        Hex.encode(yield* digest.digest(Digest.sha256, new TextEncoder().encode(projectId))),
      );
    const linkStamp = String(DateTime.toEpochMillis(peer.link.linkedAt));
    const prefix = commonsRefs(input.linkedEnvironmentId);
    const sent = `${prefix}/${linkedProjectId}`;
    const approved = `${approvedRefs(input.linkedEnvironmentId)}/${linkStamp}/${linkedProjectId}`;
    const received = `${receivedRefs(input.linkedEnvironmentId)}/${linkedProjectId}`;

    const knownRefs = listRefs(git, cwd, sent, received).pipe(
      Effect.map((refs) => {
        const byOid = new Map<string, string>();
        for (const { name, oid } of refs) if (!byOid.has(oid)) byOid.set(oid, name);
        return { refs: [...byOid.values()], oids: [...byOid.keys()] };
      }),
    );

    const list = Effect.fn("PeerGitBridge.list")(function* (dir: string) {
      const remote = yield* transfer(git, dir, peer, linkedProjectId, [
        "ls-remote",
        "--heads",
        "--",
        "t3bridge:",
      ]).pipe(
        Effect.mapError((error) =>
          namedProjectId !== undefined || operation === "send"
            ? error
            : new BridgeError({
                message: `${error.message} This repository has no record of a project on that commons, so its default ID was tried. If the project has another, find it with t3_project_list there and pass linkedProjectId.`,
                cause: error,
              }),
        ),
      );
      return remote.split("\n").flatMap((line) => {
        const [oid, branch] = line.split("\trefs/heads/");
        return oid && branch ? [{ oid, branch }] : [];
      });
    });

    const findUnreceived = Effect.fn("PeerGitBridge.findUnreceived")(function* (
      heads: readonly { readonly oid: string; readonly branch: string }[],
      knownOids: readonly string[],
    ) {
      const known = new Set(knownOids);
      const unknown = heads.filter((head) => !known.has(head.oid));
      if (unknown.length === 0) return [];
      const found = yield* git(cwd, ["cat-file", "--batch-check=%(objecttype) %(objectname)"], {
        stdin: unknown.map((head) => head.oid).join("\n") + "\n",
      });
      const present = new Set(
        found.split("\n").flatMap((line) => (line.startsWith("commit ") ? [line.slice(7)] : [])),
      );
      // A tip that is here and an ancestor of a shared or received commit holds no unreceived work.
      const beyond = yield* notReachedBy(git, cwd, [...present], knownOids);
      return unknown
        .filter((head) => !present.has(head.oid) || beyond.has(head.oid))
        .map((head) => head.branch);
    });

    const commit = (ref: string) =>
      git(checkout ?? cwd, ["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"]);

    // Hash branch names into a single ref segment so `feature` and `feature/login` never collide.
    const branchKey = Effect.fn("PeerGitBridge.branchKey")(function* (name: string) {
      return Hex.encode(yield* digest.digest(Digest.sha256, new TextEncoder().encode(name)));
    });

    return {
      project,
      cwd,
      checkout,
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

  /** Undefined on a detached HEAD. */
  const checkedOutBranch = Effect.fn("PeerGitBridge.checkedOutBranch")(function* (cwd: string) {
    const ref = yield* git(cwd, ["symbolic-ref", "--quiet", "HEAD"], { allowMissing: true });
    return branchNameFromHeadRef(ref) ?? undefined;
  });

  /** The default branch of origin as last fetched. A repository can lack the ref that names it. */
  const originDefault = Effect.fn("PeerGitBridge.originDefault")(function* (cwd: string) {
    const remote = "refs/remotes/origin/";
    const named = yield* git(cwd, ["symbolic-ref", "--quiet", remote + "HEAD"], {
      allowMissing: true,
    });
    for (const ref of [named, remote + "main", remote + "master"]) {
      const oid = ref.startsWith(remote) ? yield* readExactRef(cwd, ref) : "";
      if (oid) return [{ label: ref.slice("refs/remotes/".length), oids: [oid] }];
    }
    return [];
  });

  const send = Effect.fn("PeerGitBridge.send")(
    function* (input: GitBridgeSendInput, check: Check, caller: BridgeCaller | undefined) {
      const {
        project,
        cwd,
        checkout,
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
      } = yield* open(input, caller, "send");
      // Never the main checkout's branch for a thread that works elsewhere: a send can't be
      // retracted, and one that fast-forwards an approved branch asks nobody.
      const current =
        input.branch ?? (checkout === undefined ? undefined : yield* checkedOutBranch(checkout));
      if (!current)
        return yield* new BridgeError({
          message:
            "Pass branch. It defaults to the branch checked out where the calling thread works, and this caller has none in this project.",
        });
      const branch = yield* checkBranch(git, cwd, current);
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
        project.id,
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
      const worktree = yield* git(cwd, ["for-each-ref", "--format=%(worktreepath)", source]);
      if (
        worktree &&
        (yield* git(worktree, ["status", "--porcelain"], { maxBytes: 1, truncate: true }).pipe(
          // The worktree's folder can be gone.
          Effect.orElseSucceed(() => ""),
        ))
      )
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
      if (result.materialized)
        warnings.push(
          "Only the commons hub has the new commits. The existing checkout there stays behind until someone runs git pull in it.",
        );
      const noHooks = yield* disableHooks(cwd);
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
        unreceivedBranches: capNames(unreceivedBranches),
        unreceivedBranchCount: unreceivedBranches.length,
      };
    },
    Effect.scoped,
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
    Effect.mapError(bridgeFailure("Cannot send this project to the linked commons.")),
  );

  const receive = Effect.fn("PeerGitBridge.receive")(
    function* (input: GitBridgeReceiveInput, check: Check, caller: BridgeCaller | undefined) {
      const { branch, baseRef } = input;
      const {
        cwd,
        checkout,
        objects,
        format,
        linkedProjectId,
        peer,
        prefix,
        sent,
        received,
        knownRefs,
        list,
        findUnreceived,
        commit,
        branchKey,
      } = yield* open(input, caller, "receive");
      yield* checkBranch(git, cwd, branch);
      const head = yield* git(checkout ?? cwd, ["rev-parse", "--verify", "HEAD^{commit}"]);
      const bases =
        baseRef === undefined
          ? [
              { label: "HEAD", oids: [head] },
              ...(yield* originDefault(cwd)),
              {
                label: "commits sent from here",
                oids: (yield* listRefs(git, cwd, sent)).map(({ oid }) => oid),
              },
            ].filter(({ oids }) => oids.length > 0)
          : [{ label: baseRef, oids: [yield* commit(baseRef)] }];
      const receivedAnchor = `${received}/${yield* branchKey(branch)}`;
      const previousTip = (yield* readExactRef(cwd, receivedAnchor)) || undefined;
      const { refs: anchorRefs, oids: anchorOids } = yield* knownRefs;
      // Keep the quarantine strictly isolated from the local object store during fetch so
      // thin-pack resolution cannot pull unshared private objects from alternates.
      const quarantineDir = yield* isolatedRepository(git, format);
      yield* seedAnchors(git, quarantineDir, cwd, anchorRefs);
      const [heads, unpushed] = yield* Effect.all(
        [list(quarantineDir), unpushedCommits(peer, linkedProjectId, branch)],
        { concurrency: 2 },
      );
      if (!heads.some((known) => known.branch === branch))
        return yield* new BridgeError({
          message: `${
            typeof unpushed === "number"
              ? "The commons checkout has this branch, but its hub does not."
              : "The commons hub does not have this branch."
          } Someone there must commit and run git push origin <branch>, which goes to the hub and not to GitHub. Then receive again. Branches on the hub (${heads.length}): ${capNames(heads.map((known) => known.branch)).join(", ")}`,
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
      const summary = yield* review(git, quarantineDir, objects, {
        trusted: bases.flatMap(({ oids }) => oids),
        previousTip,
      });
      yield* check;
      const noHooks = yield* disableHooks(cwd);
      const localRef = prefix + "/" + summary.tipCommit;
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
      // Never cleaned up: the commons can rewrite a branch, and then this may hold the only copy.
      yield* git(cwd, [...noHooks, "update-ref", "--no-deref", "--stdin"], {
        stdin: `update ${localRef} ${summary.tipCommit}\nupdate ${receivedAnchor} ${summary.tipCommit}\n`,
      });
      const unreceivedBranches = yield* findUnreceived(heads, [...anchorOids, summary.tipCommit]);
      const warnings: string[] = [];
      if (unpushed === undefined)
        warnings.push(
          "Could not check the commons checkout for commits that were not pushed to its hub. It may run an older version of Z3.",
        );
      else if (unpushed)
        warnings.push(
          `The commons checkout has commits on this branch that were not pushed to its hub (${unpushed}). They are not included. Someone there must push them to origin, then receive again.`,
        );
      return {
        ...summary,
        linkedProjectId,
        branch,
        localRef,
        comparedWith: bases.map(({ label }) => label),
        unreceivedBranches: capNames(unreceivedBranches),
        unreceivedBranchCount: unreceivedBranches.length,
        warnings,
        next: NEXT_AFTER_RECEIVE,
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
