import {
  AuthOrchestrationOperateScope,
  type AuthSessionState,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isBotOrderKey, isBotThread, planBotOrderTagChanges } from "@t3tools/contracts/botThreads";
import type { MultiplayerPeople } from "@t3tools/contracts/multiplayer";
import type { ThreadTag } from "@t3tools/contracts/threadTags";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import {
  type BotOrderKeyOf,
  createBotMovePlanner,
  createBotOrderKeyOf,
  type LocalBotOrder,
} from "./bots.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { memberThreadOf, type MultiplayerState } from "./multiplayer.ts";
import { type AtomCommand, runAtomCommand } from "./runtime.ts";
import type { ThreadMoveDestination } from "./threadOrder.ts";

const RETRY_AFTER_MS = 60_000;

const botKey = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

const StoredBotOrder = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const decodeBotOrder = Schema.decodeUnknownOption(StoredBotOrder);
const encodeBotOrder = Schema.encodeSync(StoredBotOrder);

/** The order kept in a file of its own, for the phone apps. */
export function createStoredBotOrderAtom(input: {
  readonly read: () => string | null | undefined;
  readonly write: (json: string) => void | Promise<void>;
}): Atom.Writable<LocalBotOrder> {
  // Files written at the same time can finish in either order.
  let writes = Promise.resolve();
  return Atom.writable(
    (): LocalBotOrder => {
      try {
        return Option.getOrElse(decodeBotOrder(input.read()), () => ({}));
      } catch {
        return {};
      }
    },
    (ctx, next: LocalBotOrder) => {
      ctx.setSelf(next);
      writes = writes.then(() => input.write(encodeBotOrder(next))).catch(() => undefined);
    },
  ).pipe(Atom.keepAlive, Atom.withLabel("bot-order:local"));
}

/**
 * The person's own order of their bots. A move applies on this device at once. Bots this person
 * controls then carry it as a tag, sent once their environment is connected; for the others, such
 * as someone else's watched bot, it stays on this device.
 */
export function createBotOrder(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly localAtom: Atom.Writable<LocalBotOrder>;
  readonly threadsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly connectedEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly sessionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>;
  readonly configValueAtom: (environmentId: EnvironmentId) => Atom.Atom<{
    readonly environment: {
      readonly capabilities: { readonly multiplayer?: boolean | undefined };
    };
  } | null>;
  readonly peopleAtom: (environmentId: EnvironmentId) => Atom.Atom<MultiplayerPeople | null>;
  readonly sharedEnvironmentsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, MultiplayerState>>;
  readonly invitedEnvironmentsAtom: Atom.Atom<{ readonly has: (id: EnvironmentId) => boolean }>;
  readonly setTag: AtomCommand<
    {
      readonly environmentId: EnvironmentId;
      readonly input: {
        readonly threadId: ThreadId;
        readonly tag: ThreadTag;
        readonly tagged: boolean;
      };
    },
    unknown,
    unknown
  >;
  /** A client that marks bots before their server knows says so here. */
  readonly isBot?: (thread: EnvironmentThreadShell) => boolean;
}) {
  const { registry, localAtom } = input;
  const isBot = input.isBot ?? ((thread) => isBotThread(thread.source.tags));

  const isSomeoneElsesAtom = Atom.make((get) => {
    const shared = get(input.sharedEnvironmentsAtom);
    const invited = get(input.invitedEnvironmentsAtom);
    return (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) => {
      if (invited.has(thread.environmentId)) return true;
      const state = shared.get(thread.environmentId);
      return state !== undefined && memberThreadOf(state, thread.id).memberId !== state.people.me;
    };
  });

  const orderKeyOfAtom = Atom.make((get): BotOrderKeyOf =>
    createBotOrderKeyOf(get(localAtom), get(isSomeoneElsesAtom)),
  ).pipe(Atom.withLabel("bot-order:key-of"));

  /** Whose each thread is has to be known: the order must not land on another person's bot. */
  const writableAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      if (!get(input.connectedEnvironmentIdsAtom).includes(environmentId)) return false;
      const session = get(input.sessionStateAtom(environmentId));
      const config = get(input.configValueAtom(environmentId));
      return (
        config !== null &&
        AsyncResult.isSuccess(session) &&
        sessionGrantsScope(session.value, AuthOrchestrationOperateScope) &&
        (config.environment.capabilities.multiplayer !== true ||
          get(input.peopleAtom(environmentId)) !== null)
      );
    }),
  );

  // With nothing waiting, this follows no thread updates.
  const waitingAtom = Atom.make((get) => {
    const local = get(localAtom);
    if (Object.keys(local).length === 0) return null;
    const isSomeoneElses = get(isSomeoneElsesAtom);
    return get(input.threadsAtom).flatMap((thread) => {
      const orderKey = local[botKey(thread)];
      if (orderKey === undefined) return [];
      const bot = isBot(thread);
      if (bot && isSomeoneElses(thread)) return [];
      return [{ thread, orderKey, bot, writable: get(writableAtom(thread.environmentId)) }];
    });
  });

  const inFlight = new Set<string>();
  const attempts = new Map<string, { readonly orderKey: string; readonly atMs: number }>();

  const write = async (
    thread: EnvironmentThreadShell,
    changes: ReturnType<typeof planBotOrderTagChanges>,
  ) => {
    const key = botKey(thread);
    inFlight.add(key);
    try {
      for (const change of changes) {
        const result = await runAtomCommand(
          registry,
          input.setTag,
          { environmentId: thread.environmentId, input: { threadId: thread.id, ...change } },
          { reportFailure: false },
        );
        if (result._tag !== "Success") return;
      }
    } finally {
      inFlight.delete(key);
      flush();
    }
  };

  const flush = () => {
    const landed: string[] = [];
    for (const { thread, orderKey, bot, writable } of registry.get(waitingAtom) ?? []) {
      const key = botKey(thread);
      // The row shows a write before the server has taken it, so it proves nothing until then.
      if (inFlight.has(key)) continue;
      const changes =
        bot && isBotOrderKey(orderKey) ? planBotOrderTagChanges(thread.source.tags, orderKey) : [];
      if (changes.length === 0) {
        landed.push(key);
        continue;
      }
      if (!writable) {
        attempts.delete(key);
        continue;
      }
      // oxlint-disable-next-line effecttsgo/global-date -- Spaces out retries of a refused write.
      const nowMs = Date.now();
      const last = attempts.get(key);
      if (last?.orderKey === orderKey && nowMs - last.atMs < RETRY_AFTER_MS) continue;
      attempts.set(key, { orderKey, atMs: nowMs });
      void write(thread, changes);
    }
    if (landed.length === 0) return;
    for (const key of landed) attempts.delete(key);
    const done = new Set(landed);
    registry.set(
      localAtom,
      Object.fromEntries(Object.entries(registry.get(localAtom)).filter(([key]) => !done.has(key))),
    );
  };

  return {
    orderKeyOfAtom,
    /** Moves a bot within `ordered`, the bots on screen. False when it stays where it is. */
    move: (
      ordered: ReadonlyArray<EnvironmentThreadShell>,
      movedKey: string,
      destination: ThreadMoveDestination,
    ): boolean => {
      const placed = createBotMovePlanner({
        ordered,
        bots: registry.get(input.threadsAtom).filter(isBot),
        orderKeyOf: registry.get(orderKeyOfAtom),
      })(movedKey, destination);
      if (placed === null) return false;
      registry.set(localAtom, { ...registry.get(localAtom), ...Object.fromEntries(placed) });
      return true;
    },
    /** Sends the order kept on this device, now and as environments connect. */
    start: (): (() => void) => registry.subscribe(waitingAtom, flush, { immediate: true }),
  };
}
