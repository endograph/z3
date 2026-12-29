import * as NodeNet from "node:net";
import * as NodeSink from "@effect/platform-node/NodeSink";
import * as NodeStream from "@effect/platform-node/NodeStream";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { PEER_LINK_GIT_HUB_STREAM_ROUTE, type PeerGitService } from "@t3tools/contracts/peerLink";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Socket from "effect/socket/Socket";
import type { ResolvedPeerLink } from "../PeerLinks.ts";
import { BridgeError, bridgeFailure, type Git } from "./bridgeGit.ts";

export const STREAM_IDLE_TIMEOUT_MS = Duration.toMillis(Duration.minutes(5));
export const STREAM_MAX_DURATION = Duration.hours(4);

/** Completes with a BridgeError if no stream bytes move for `idleMs`. */
export const idleWatchdog = Effect.fn("GitBridge.idleWatchdog")(
  function* (lastActivity: Ref.Ref<number>, idleMs = STREAM_IDLE_TIMEOUT_MS) {
    const now = yield* Clock.currentTimeMillis;
    const last = yield* Ref.get(lastActivity);
    if (now - last >= idleMs) {
      return yield* new BridgeError({
        message: "The Git bridge stream timed out waiting for data.",
      });
    }
  },
  Effect.repeat(Schedule.spaced("15 seconds")),
);

const listen = Effect.fn("GitBridge.listen")(function* () {
  const server = yield* Effect.acquireRelease(
    Effect.sync(() => NodeNet.createServer({ allowHalfOpen: true })),
    (listener) =>
      Effect.sync(() => {
        listener.close();
      }),
  );
  return yield* Effect.callback<{ server: NodeNet.Server; port: number }, BridgeError>((resume) => {
    server.once("error", (cause) =>
      resume(Effect.fail(bridgeFailure("Cannot bind the temporary Git listener.")(cause))),
    );
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string")
        return resume(Effect.fail(new BridgeError({ message: "No Git listener address." })));
      resume(Effect.succeed({ server, port: address.port }));
    });
  });
});

// git:// starts with one pkt-line naming the service and path. Only the bytes after it belong to Git.
const accept = (server: NodeNet.Server, service: PeerGitService, nonce: string) =>
  Effect.callback<NodeNet.Socket, BridgeError>((resume) => {
    let socket: NodeNet.Socket | undefined;
    const reject = () => {
      socket?.destroy();
      resume(Effect.fail(new BridgeError({ message: "Invalid local Git handshake." })));
    };
    server.once("connection", (client) => {
      server.close();
      socket = client;
      client.once("error", reject);
      client.once("end", reject);
      let header = Buffer.alloc(0);
      const read = (bytes: Buffer) => {
        header = Buffer.concat([header, bytes]);
        if (header.length < 4) return;
        const prefix = header.toString("ascii", 0, 4);
        const size = Number.parseInt(prefix, 16);
        if (!/^[0-9a-f]{4}$/i.test(prefix) || size < 5 || size > 1024) return reject();
        if (header.length < size) return;
        if (!header.subarray(4, size).toString().startsWith(`${service} /${nonce}/\0`))
          return reject();
        client.pause();
        client.off("data", read).off("end", reject);
        if (header.length > size) client.unshift(header.subarray(size));
        resume(Effect.succeed(client));
      };
      client.on("data", read);
    });
    return Effect.sync(() => {
      socket?.destroy();
    });
  }).pipe(Effect.timeout("10 seconds"));

export const binaryFrames = (reader: Socket.Reader) =>
  Stream.fromPull(Effect.succeed(reader.pull)).pipe(
    Stream.filter((frame) => typeof frame !== "string"),
  );

export const transfer = Effect.fn("GitBridge.transfer")(function* (
  git: Git,
  cwd: string,
  peer: ResolvedPeerLink,
  projectId: ProjectId,
  args: readonly string[],
) {
  const service = args.includes("push") ? "git-receive-pack" : "git-upload-pack";
  const nonce = SecureRandom.randomHexUnsafe(32);
  const { server, port } = yield* listen();
  const route = PEER_LINK_GIT_HUB_STREAM_ROUTE.replace(":projectId", projectId);
  const remote = yield* Socket.makeWebSocket(
    `${peer.url.replace(/^http/, "ws")}${route}?service=${service}`,
    {
      headers: { authorization: `Bearer ${peer.token}` },
      openTimeout: "30 seconds",
    },
  ).pipe(Effect.provide(NodeWS.layerWebSocketConstructor));
  const lastActivity = yield* Ref.make(yield* Clock.currentTimeMillis);
  const touch = Clock.currentTimeMillis.pipe(Effect.flatMap((now) => Ref.set(lastActivity, now)));
  const pump = Effect.gen(function* () {
    const local = yield* Effect.acquireRelease(
      accept(server, service, nonce),
      (socket) =>
        Effect.sync(() => {
          socket.destroy();
        }),
      { interruptible: true },
    );
    yield* touch;
    const reader = yield* remote.reader;
    const writer = yield* remote.writer;
    const send = NodeStream.fromReadable({
      evaluate: () => local,
      closeOnDone: false,
      chunkSize: 1,
    }).pipe(
      Stream.tap(() => touch),
      Stream.runForEach(writer.write),
      Effect.andThen(Effect.never),
    );
    const receive = binaryFrames(reader).pipe(
      Stream.tap(() => touch),
      Stream.catchTags({
        SocketError: (error) =>
          error.reason._tag === "SocketCloseError" && error.reason.code === 1000
            ? Stream.empty
            : Stream.fail(error),
      }),
      Stream.run(
        NodeSink.fromWritable({
          evaluate: () => local,
          onError: bridgeFailure("Local Git failed to read the transfer."),
        }),
      ),
    );
    yield* Effect.raceFirst(Effect.raceFirst(send, receive), idleWatchdog(lastActivity));
  }).pipe(
    Effect.scoped,
    Effect.andThen(Effect.never),
    Effect.mapError(
      bridgeFailure(
        service === "git-receive-pack"
          ? "The Git push was interrupted. Packs cannot resume. Retry the send or use a direct or Tailscale route for large seeds."
          : "The Git bridge stream closed unexpectedly.",
      ),
    ),
  );
  return yield* git(cwd, ["-c", "protocol.git.allow=always", "-c", "protocol.version=0", ...args], {
    env: {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.git://127.0.0.1:${port}/${nonce}/.insteadOf`,
      GIT_CONFIG_VALUE_0: "t3bridge:",
    },
    timeout: STREAM_MAX_DURATION,
  }).pipe(Effect.raceFirst(pump));
}, Effect.scoped);
