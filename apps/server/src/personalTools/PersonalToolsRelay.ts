// The commons side. A member's own server holds the stream open and runs every call; what is here
// holds the names of servers, never an address or a credential.
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { MemberId } from "@t3tools/contracts/multiplayer";
import {
  type PersonalToolsCall,
  type PersonalToolsEvent,
  type PersonalToolsOffer,
  type PersonalToolsOutcome,
  type PersonalToolsProject,
  type PersonalToolsReply,
} from "@t3tools/contracts/personalTools";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

const MAX_PENDING_CALLS = 32;
/** Past the five minutes the member's server gives a call, so its own answer arrives first. */
const REPLY_DEADLINE = "330 seconds";
/** Shorter than agents wait for a server to start, which is when they ask for its tools. */
const LIST_DEADLINE = "8 seconds";
/** Room for every waiting call and its end. A server that falls further behind is hung up on. */
const MAX_EVENTS = 2 * MAX_PENDING_CALLS;

/** One of a member's own servers, from the link session it signed in with. */
export interface PersonalToolsPeer {
  readonly sessionId: string;
  readonly memberId: MemberId;
  readonly environmentId: EnvironmentId;
}

interface Peer extends PersonalToolsPeer {
  /** Kept while the server is away, so an agent hears that instead of losing its tools. */
  offers: ReadonlyArray<PersonalToolsOffer>;
  version: string;
  /**
   * The last tools of each server, for a computer that sleeps: agents ask once, as their session
   * opens, and would otherwise go without for all of it.
   */
  readonly lists: Map<string, PersonalToolsOutcome>;
  live:
    | {
        readonly connection: string;
        readonly events: Queue.Queue<PersonalToolsEvent>;
        readonly calls: Map<string, Deferred.Deferred<PersonalToolsOutcome>>;
      }
    | undefined;
}

const refused = (message: string): PersonalToolsOutcome => ({
  type: "error",
  code: -32000,
  message,
});
const disconnected = refused(
  "The T3 Code server these tools come from is not connected to this commons right now. It has to be running and online.",
);
const silent = refused("The T3 Code server these tools come from did not answer.");

export class PersonalToolsRelay extends Context.Service<
  PersonalToolsRelay,
  {
    /** The events for one member's server, until it hangs up or connects again. */
    readonly connect: (
      peer: PersonalToolsPeer,
      projects: Stream.Stream<ReadonlyArray<PersonalToolsProject>>,
    ) => Stream.Stream<PersonalToolsEvent>;
    /** False for a stream that is not this session's current one. */
    readonly reply: (sessionId: string, reply: PersonalToolsReply) => Effect.Effect<boolean>;
    /** Forgets a link that ended, with what it offered. */
    readonly drop: (sessionId: string) => Effect.Effect<void>;
    /** Who offers which servers for a project, by link session, connected or not. */
    readonly offered: (
      projectId: ProjectId,
    ) => ReadonlyArray<{ readonly sessionId: string; readonly names: ReadonlyArray<string> }>;
    readonly call: (
      sessionId: string,
      call: Omit<PersonalToolsCall, "id">,
    ) => Effect.Effect<PersonalToolsOutcome>;
  }
>()("t3/personalTools/PersonalToolsRelay") {}

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const peers = new Map<string, Peer>();

  const hangUp = Effect.fnUntraced(function* (peer: Peer, connection?: string) {
    const live = peer.live;
    if (live === undefined || (connection !== undefined && live.connection !== connection)) return;
    peer.live = undefined;
    yield* Effect.forEach(live.calls.values(), (call) => Deferred.succeed(call, disconnected), {
      discard: true,
    });
    yield* Queue.shutdown(live.events);
  });

  const drop = Effect.fn("PersonalToolsRelay.drop")(function* (sessionId: string) {
    const peer = peers.get(sessionId);
    if (peer === undefined) return;
    peers.delete(sessionId);
    yield* hangUp(peer);
  });

  /** False once the member's server is too far behind to be told. */
  const tell = Effect.fnUntraced(function* (
    peer: Peer,
    connection: string,
    event: PersonalToolsEvent,
  ) {
    if (peer.live?.connection !== connection) return false;
    if (yield* Queue.offer(peer.live.events, event)) return true;
    yield* hangUp(peer, connection);
    return false;
  });

  const ask = Effect.fnUntraced(function* (
    peer: Peer,
    call: Omit<PersonalToolsCall, "id">,
    deadline: Duration.Input,
  ) {
    if (peer.live === undefined) return disconnected;
    const { calls, connection } = peer.live;
    const id = yield* random.uuidV4();
    const outcome = yield* Deferred.make<PersonalToolsOutcome>();
    if (calls.size >= MAX_PENDING_CALLS) {
      return refused("Too many calls to this person's own servers are already running.");
    }
    calls.set(id, outcome);
    if (!(yield* tell(peer, connection, { type: "call", call: { ...call, id } }))) {
      return disconnected;
    }
    const cancel = tell(peer, connection, { type: "cancel", id });
    return yield* Deferred.await(outcome).pipe(
      Effect.timeoutOrElse({ duration: deadline, orElse: () => Effect.as(cancel, silent) }),
      // An agent that hangs up stops the work on the member's server too.
      Effect.onInterrupt(() => cancel),
      Effect.ensuring(Effect.sync(() => calls.delete(id))),
    );
  });

  return PersonalToolsRelay.of({
    connect: (session, projects) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const connection = yield* random.uuidV4();
          const events = yield* Queue.dropping<PersonalToolsEvent>(MAX_EVENTS);
          const known = peers.get(session.sessionId);
          if (known !== undefined) yield* hangUp(known);
          // A new link from the same environment takes over from the one it had.
          for (const peer of peers.values()) {
            if (
              peer.sessionId !== session.sessionId &&
              peer.memberId === session.memberId &&
              peer.environmentId === session.environmentId
            ) {
              yield* drop(peer.sessionId);
            }
          }
          const peer: Peer = {
            ...session,
            offers: known?.offers ?? [],
            version: known?.version ?? "",
            lists: known?.lists ?? new Map(),
            live: { connection, events, calls: new Map() },
          };
          peers.set(session.sessionId, peer);
          yield* Effect.addFinalizer(() => hangUp(peer, connection));
          return Stream.merge(
            projects.pipe(
              Stream.map((listed) => ({
                type: "projects" as const,
                connection,
                projects: listed,
              })),
            ),
            Stream.fromQueue(events),
            { haltStrategy: "right" },
          );
        }),
      ),
    reply: Effect.fn("PersonalToolsRelay.reply")(function* (sessionId, reply) {
      const peer = peers.get(sessionId);
      if (peer?.live === undefined || peer.live.connection !== reply.connection) return false;
      if (reply.type === "offer") {
        peer.offers = reply.offers;
        if (peer.version !== reply.version) peer.lists.clear();
        peer.version = reply.version;
        return true;
      }
      const call = peer.live.calls.get(reply.id);
      if (call !== undefined) yield* Deferred.succeed(call, reply.outcome);
      return true;
    }),
    drop,
    offered: (projectId) =>
      [...peers.values()].flatMap(({ sessionId, offers }) =>
        offers.flatMap((offer) =>
          offer.projectId === projectId ? [{ sessionId, names: offer.servers }] : [],
        ),
      ),
    call: Effect.fn("PersonalToolsRelay.call")(function* (sessionId, call) {
      const peer = peers.get(sessionId);
      if (peer === undefined) return disconnected;
      const key = call.request.method === "tools/list" ? `${call.projectId} ${call.server}` : "";
      const { version } = peer;
      const outcome = yield* ask(peer, call, peer.lists.has(key) ? LIST_DEADLINE : REPLY_DEADLINE);
      if (key === "" || peer.version !== version) return outcome;
      if (outcome.type === "result") peer.lists.set(key, outcome);
      return outcome === disconnected || outcome === silent
        ? (peer.lists.get(key) ?? outcome)
        : outcome;
    }),
  });
});

export const layer = Layer.effect(PersonalToolsRelay, make);
