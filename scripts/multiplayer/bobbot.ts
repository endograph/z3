// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-fetch -- A local command-line client for a private loopback connection.
import * as NodeFSP from "node:fs/promises";
import * as NodeStreamConsumers from "node:stream/consumers";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { hostedThreadLink } from "@t3tools/shared/threadLinks";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Device, Lab } from "./lab.ts";
import { known, sharing } from "./checks.ts";

const [action, first, second, ...rest] = process.argv.slice(2);
const directory = NodePath.join(NodeOS.homedir(), ".local", "share", "z3-bobbot");
const file = NodePath.join(directory, "session.json");
const Session = Schema.Struct({
  port: Schema.Number,
  environment: Schema.String,
  token: Schema.String,
});
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Session));

const decodeDescriptor = Schema.decodeUnknownSync(Schema.Struct({ environmentId: Schema.String }));

async function target(port: number, environment: string) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid port");
  const lab = new Lab(directory, port);
  const descriptor = await fetch(lab.origin + "/.well-known/t3/environment", {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  const actual = decodeDescriptor(await descriptor.json());
  if (actual.environmentId !== environment) throw new Error("Wrong environment. Check the tunnel.");
  return lab;
}

async function accept(port: number, environment: string) {
  const lab = await target(port, environment);
  await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
  const handle = await NodeFSP.open(file, "wx", 0o600);
  try {
    const credential = (await NodeStreamConsumers.text(process.stdin)).trim();
    const token = await lab.pair(credential);
    if (!token) throw new Error("Invitation refused");
    await handle.writeFile(JSON.stringify({ port, environment, token }));
  } catch (error) {
    await NodeFSP.unlink(file);
    throw error;
  } finally {
    await handle.close();
  }
}

async function main() {
  if (action === "forget") {
    await NodeFSP.unlink(file);
    return;
  }
  if (action === "accept") {
    if (!first || !second)
      throw new Error("Expected accept PORT ENVIRONMENT_ID and a token on stdin");
    await accept(Number(first), second);
  }
  const session = decode(await NodeFSP.readFile(file, "utf8"));
  const lab = await target(session.port, session.environment);
  const bot = await Device.connect(lab, "Bobbot", session.token);
  try {
    const state = await known(sharing(bot));
    const { me, members, shared } = state.people;
    if (!shared || me === OWNER_MEMBER_ID || members.find((p) => p.id === me)?.name !== "Bobbot") {
      throw new Error("Expected the Bobbot member of a commons");
    }
    const link = (threadId: ThreadId) =>
      hostedThreadLink(
        { environmentId: EnvironmentId.make(session.environment), threadId },
        lab.origin,
      );
    if (action === "accept" || action === "list") {
      const item = Option.getOrThrow(
        await bot.call((client) => Stream.runHead(client["orchestration.subscribeShell"]({}))),
      );
      if (item.kind !== "snapshot") throw new Error("No shell snapshot");
      return {
        projects: item.snapshot.projects.map(({ id, title }) => ({ id, title })),
        threads: item.snapshot.threads.map(({ id, title }) => ({
          id,
          title,
          link: link(id),
          mine: state.threads.get(id)?.memberId === me,
        })),
      };
    }
    if (!first) throw new Error("Missing project or thread");
    const text = [second, ...rest].join(" ").trim();
    if (action === "create" && text) {
      const threadId = await bot.newThread(
        ProjectId.make(first),
        text,
        "approval-required",
        "codex",
      );
      return { threadId, link: link(threadId) };
    }
    const threadId = ThreadId.make(first);
    if (action === "share" && state.threads.get(threadId)?.memberId === me) {
      await bot.projection(threadId);
      return { link: link(threadId) };
    }
    if (action === "join")
      return { threadId: (await bot.run({ type: "thread.join", threadId })).threadId };
    if (action === "watch" || action === "unwatch") {
      await bot.run({ type: "thread.watch", threadId, action, through: 0 });
      return;
    }
    if ((action === "follow" || action === "unfollow") && second) {
      await bot.call((client) =>
        client["threadFollows.set"]({
          threadId,
          sourceThreadId: ThreadId.make(second),
          following: action === "follow",
          act: false,
        }),
      );
      return;
    }
    if (action === "send-with-agent" && text && state.threads.get(threadId)?.memberId === me) {
      await bot.send(threadId, text);
      return;
    }
    throw new Error("Invalid command or thread. See scripts/multiplayer/README.md");
  } finally {
    await bot.disconnect();
  }
}

try {
  console.log(JSON.stringify((await main()) ?? { ok: true }));
} catch (error) {
  console.error(error instanceof Error ? error.message.split("\n")[0] : "Bobbot command failed");
  process.exitCode = 1;
}
