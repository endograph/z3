// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- Clients run this outside an Effect runtime.
import { MessageId, ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  ModelUpgradeAnswer,
  type MultiplayerAction,
  OWNER_MEMBER_ID,
} from "@t3tools/contracts/multiplayer";
import {
  isListedThreadLineage,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import {
  compareModelVersions,
  modelVersion,
  replacesModel,
  selectionOnModel,
  settingsOnModel,
} from "@t3tools/shared/modelLineage";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type M, msg, part, plural } from "gt-i18n";

import { formatConjunctionList } from "../listFormat.ts";
import type { StartThreadTurnInput } from "../operations/commands.ts";
import { memberThreadOf, type MultiplayerState } from "./multiplayer.ts";
import { type AtomCommand, runAtomCommand, squashAtomCommandFailure } from "./runtime.ts";

type Answers = ReadonlyArray<ModelUpgradeAnswer>;
type Thread = Pick<
  OrchestrationV2ThreadShell,
  "modelSelection" | "lineage" | "archivedAt" | "deletedAt" | "settledAt" | "settledOverride"
>;

/** An environment this person works in, as the offer sees it. */
export interface UpgradableEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  /** Null while it is not connected: only its name is known then. */
  readonly connected: {
    /** Null on a server that keeps no answers, which cannot move threads either. */
    readonly answers: Answers | null;
    readonly commons: "owner" | "member" | null;
    readonly alwaysOn: boolean | undefined;
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly settings: ServerConfig["settings"];
    /** Only this person's own. */
    readonly threads: ReadonlyArray<Thread>;
  } | null;
}

interface EnvironmentUse {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly state: "ready" | "needs-update" | "not-offered" | "old-server" | "offline";
  readonly commons: "owner" | "member" | null;
  readonly threads: number;
  readonly defaults: number;
}

export interface ModelUpgradeOffer {
  readonly model: string;
  readonly name: string;
  /** The newest version in use, and whether older ones are too. */
  readonly from: string;
  readonly fromOlder: boolean;
  readonly provider: string;
  readonly threads: number;
  readonly defaults: number;
  readonly environments: ReadonlyArray<EnvironmentUse>;
  readonly host: {
    readonly environmentId: EnvironmentId;
    readonly modelSelection: ModelSelection;
    readonly runtimeMode: ServerConfig["settings"]["defaultRuntimeMode"];
  };
}

const isOpen = (thread: Thread) =>
  thread.archivedAt === null &&
  thread.deletedAt === null &&
  thread.settledAt === null &&
  thread.settledOverride !== "settled" &&
  isListedThreadLineage(thread.lineage);

/** A yes anywhere is a yes: a second device can only have said no to a question already answered. */
export function mergeAnswers(lists: Iterable<Answers>): Answers {
  const merged = new Map<string, boolean>();
  for (const list of lists)
    for (const { model, accepted } of list)
      merged.set(model, accepted || merged.get(model) === true);
  return [...merged].map(([model, accepted]) => ({ model, accepted }));
}

const isAnswered = (driver: string, model: string, answers: Answers) =>
  answers.some(
    (answer) => answer.model === model || replacesModel(driver, model, answer.model) === true,
  );

/** Leaves out the maker's name where the rest is clear without it. */
const shortName = (name: string) => name.replace(/^Claude /u, "");

/** The program a person updates, where the provider's own name is not it. */
const cliName = (driver: string) =>
  driver === "claudeAgent"
    ? "Claude Code"
    : (PROVIDER_DISPLAY_NAMES[driver as keyof typeof PROVIDER_DISPLAY_NAMES] ?? driver);

interface Candidate {
  readonly driver: string;
  readonly model: string;
  readonly name: string;
}

/** The newest version of each line that some environment offers, now or after updating its CLI. */
function newestModels(environments: ReadonlyArray<UpgradableEnvironment>): Candidate[] {
  const newest = new Map<string, Candidate>();
  for (const { connected } of environments) {
    for (const provider of connected?.answers ? connected.providers : []) {
      if (!provider.enabled) continue;
      const offered = [
        ...provider.models.filter((model) => !model.isCustom),
        ...(provider.updateRequiredModels ?? []),
      ];
      for (const { slug, name } of offered) {
        const version = modelVersion(provider.driver, slug);
        if (version === null) continue;
        const key = `${provider.driver}:${version.family}`;
        const known = newest.get(key);
        if (!known || compareModelVersions(version, modelVersion(known.driver, known.model)!) > 0) {
          newest.set(key, { driver: provider.driver, model: slug, name });
        }
      }
    }
  }
  return [...newest.values()];
}

/** The one new version to ask about now, or null. Pure, so each rule of the offer is tested here. */
export function planModelUpgrade(
  environments: ReadonlyArray<UpgradableEnvironment>,
  answers: Answers,
): ModelUpgradeOffer | null {
  const offers = newestModels(environments).flatMap((candidate): ModelUpgradeOffer[] => {
    const { driver, model, name } = candidate;
    if (isAnswered(driver, model, answers)) return [];
    const older = new Map<string, string>();
    const hosts: Array<ModelUpgradeOffer["host"] & { readonly rank: readonly number[] }> = [];
    const uses = environments.map((environment): EnvironmentUse => {
      const { environmentId, label, connected } = environment;
      const base = { environmentId, label, commons: connected?.commons ?? null };
      if (connected === null) return { ...base, state: "offline", threads: 0, defaults: 0 };
      const providerOf = (selection: ModelSelection) =>
        connected.providers.find((provider) => provider.instanceId === selection.instanceId);
      const stateOf = (provider: ServerProvider) =>
        !provider.enabled
          ? "not-offered"
          : provider.models.some(({ slug }) => slug === model)
            ? "ready"
            : provider.updateRequiredModels?.some(({ slug }) => slug === model)
              ? "needs-update"
              : "not-offered";
      const states = new Set<"ready" | "needs-update" | "not-offered">();
      let first: ModelSelection | undefined;
      const count = (selection: ModelSelection) => {
        const provider = providerOf(selection);
        if (!provider || !replacesModel(provider.driver, selection.model, model)) return false;
        const state = stateOf(provider);
        states.add(state);
        if (state === "not-offered" || connected.answers === null) return false;
        first ??= selection;
        older.set(
          selection.model,
          provider.models.find(({ slug }) => slug === selection.model)?.name ?? selection.model,
        );
        return true;
      };
      const defaults =
        connected.commons === "member"
          ? 0
          : settingsOnModel(connected.settings, (selection) =>
              count(selection) ? { ...selection, model } : null,
            ).changed;
      const threads = connected.threads.filter(
        (thread) => isOpen(thread) && count(thread.modelSelection),
      ).length;
      if (first !== undefined) {
        const target = providerOf(first)!.models.find(({ slug }) => slug === model);
        hosts.push({
          environmentId,
          modelSelection: target ? selectionOnModel(first, model, target.capabilities) : first,
          runtimeMode: connected.settings.defaultRuntimeMode,
          rank: [Number(connected.commons === null), Number(connected.alwaysOn === true), threads],
        });
      }
      return {
        ...base,
        threads,
        defaults,
        state:
          connected.answers === null
            ? "old-server"
            : states.has("needs-update")
              ? "needs-update"
              : states.has("not-offered") && !states.has("ready")
                ? "not-offered"
                : "ready",
      };
    });
    const host = hosts.sort(
      (left, right) =>
        right.rank.map((value, index) => value - left.rank[index]!).find((by) => by !== 0) ?? 0,
    )[0];
    if (host === undefined) return [];
    const [from] = [...older].sort(([left], [right]) =>
      compareModelVersions(modelVersion(driver, right)!, modelVersion(driver, left)!),
    );
    const { rank: _rank, ...shownHost } = host;
    return [
      {
        model,
        name: shortName(name),
        from: shortName(from![1]),
        fromOlder: older.size > 1,
        provider: cliName(driver),
        threads: uses.reduce((sum, use) => sum + use.threads, 0),
        defaults: uses.reduce((sum, use) => sum + use.defaults, 0),
        environments: uses,
        host: shownHost,
      },
    ];
  });
  return offers.sort((left, right) => right.threads - left.threads)[0] ?? null;
}

/** What the prompt says. */
export function modelUpgradeCopy(offer: ModelUpgradeOffer, resolve: M, locale: string) {
  const from = offer.fromOlder ? resolve(msg`${{ model: offer.from }} and older`) : offer.from;
  const question =
    offer.threads === 0
      ? resolve(msg`Move your default from ${{ from }}?`)
      : offer.defaults === 0
        ? resolve(
            msg`${plural(
              { count: offer.threads },
              {
                one: part`Move ${{ count: offer.threads }} thread from ${{ from }}?`,
                other: part`Move ${{ count: offer.threads }} threads from ${{ from }}?`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count: offer.threads },
              {
                one: part`Move ${{ count: offer.threads }} thread and your default from ${{ from }}?`,
                other: part`Move ${{ count: offer.threads }} threads and your default from ${{ from }}?`,
              },
            )}`,
          );
  const updated = offer.environments
    .filter(({ state, commons }) => state === "needs-update" && commons !== "member")
    .map(({ label }) => label);
  return {
    title: resolve(msg`${{ model: offer.name }} is available`),
    message:
      updated.length === 0
        ? question
        : `${question}\n\n${resolve(
            msg`${{ provider: offer.provider }} will be updated first on ${{
              machines: formatConjunctionList(updated, locale, resolve),
            }}.`,
          )}`,
    confirm: resolve(msg`Upgrade`),
    cancel: resolve(msg`Not now`),
    threadTitle: resolve(msg`Move to ${{ model: offer.name }}`),
  };
}

const STATE_TEXT: Record<EnvironmentUse["state"], string> = {
  ready: "ready",
  "needs-update": "the CLI must be updated first",
  "not-offered": "does not offer the model there, perhaps because of the account",
  "old-server": "its Z3 is too old for `t3_model_upgrade`",
  offline: "offline now",
};

/** The first message of the thread that does the work. */
function modelUpgradePrompt(offer: ModelUpgradeOffer): string {
  const environments = offer.environments
    .map(({ environmentId, label, state, commons }) => {
      const here = environmentId === offer.host.environmentId ? "this one, " : "";
      const shared =
        commons === "member"
          ? " A commons of someone else: its owner updates the CLI and the defaults."
          : commons === "owner"
            ? " A commons I own."
            : "";
      return `- ${label} (${here}\`${environmentId}\`): ${STATE_TEXT[state]}.${shared}`;
    })
    .join("\n");
  // oxlint-disable-next-line t3code/no-untranslated-copy -- an agent reads it.
  return `Move my open threads, scheduled tasks and default models from older versions to ${offer.name} (\`${offer.model}\`). I agreed to this in the app, so start right away.

My environments:
${environments}

1. Where an environment that you can reach needs a newer ${offer.provider} CLI, update it first with the \`updateCommand\` that \`t3_model_upgrade\` returns, unless another agent is at work on that machine. On another machine, delegate it to an agent there.
2. Call \`t3_model_upgrade\` for each environment that is ready or that you just updated. Settled threads stay as they are.

Try this once, now. Skip what is offline, busy, not linked or too old: that is normal. Do not schedule anything, wait or try again later, and never stop or restart running work.

Finish with a short message: what you moved, and what you could not move and why. Then stop. I will ask if I want more done.`;
}

const Stored = Schema.Struct({
  answers: Schema.Array(ModelUpgradeAnswer),
  /** Models this device has moved its own last used model to. Once each, so a later pick stays. */
  applied: Schema.Array(Schema.String),
});
type Stored = typeof Stored.Type;
const StoredJson = Schema.fromJsonString(Stored);
const decodeStored = Schema.decodeUnknownOption(StoredJson);
const encodeStored = Schema.encodeSync(StoredJson);

interface Target<Input> {
  readonly environmentId: EnvironmentId;
  readonly input: Input;
}

export interface ModelUpgradesOptions {
  readonly read: () => string | null | undefined;
  readonly write: (json: string) => void | Promise<void>;
  /** Environments of this person's own, connected or not. */
  readonly ownEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly connectedEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly identitiesAtom: Atom.Atom<
    ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>
  >;
  readonly configValueAtom: (id: EnvironmentId) => Atom.Atom<ServerConfig | null>;
  readonly snapshotAtom: (
    id: EnvironmentId,
  ) => Atom.Atom<{ readonly threads: ReadonlyArray<OrchestrationV2ThreadShell> } | null>;
  readonly multiplayer: {
    readonly stateAtom: (id: EnvironmentId) => Atom.Atom<MultiplayerState | null>;
    readonly modelUpgradesAtom: (id: EnvironmentId) => Atom.Atom<Answers | null | undefined>;
    readonly run: AtomCommand<Target<MultiplayerAction>, unknown, unknown>;
  };
  readonly openScratch: AtomCommand<
    Target<Record<string, never>>,
    { readonly id: StartThreadProjectId },
    unknown
  >;
  readonly startTurn: AtomCommand<Target<StartThreadTurnInput>, unknown, unknown>;
  readonly randomId: () => string;
  /** Moves what this device starts new threads with. `move` answers null to keep a model. */
  readonly moveLastUsed: (move: (selection: ModelSelection) => ModelSelection | null) => void;
}
type StartThreadProjectId = NonNullable<
  NonNullable<StartThreadTurnInput["bootstrap"]>["createThread"]
>["projectId"];

export interface ModelUpgradeUi {
  /**
   * Null when the question closed without an answer. Aborting the signal takes it back; what it
   * answers then does not count.
   */
  readonly ask: (offer: ModelUpgradeOffer, signal: AbortSignal) => Promise<boolean | null>;
  readonly title: (offer: ModelUpgradeOffer) => string;
  readonly started: (ref: ScopedThreadRef) => void;
  readonly failed: (error: unknown) => void;
}

/** Long enough after a launch or a reconnect that every environment has said what it knows. */
const SETTLE_MS = 10_000;
/** Nobody gets one question after another, and an app that stays open still asks. */
const AGAIN_MS = 60 * 60 * 1000;

/**
 * Asks once about each new version of a model in use, keeps the answer in every environment, and
 * hands a yes to an agent. Nothing here renders or follows threads: it looks when environments,
 * their models or the answers change, and then every hour.
 */
export function createModelUpgrades(options: ModelUpgradesOptions) {
  let stored: Stored | undefined;
  const readStored = (): Stored => {
    if (stored) return stored;
    try {
      stored = Option.getOrUndefined(decodeStored(options.read()));
    } catch {
      // Storage may be off or empty; the environments still know.
    }
    return (stored ??= { answers: [], applied: [] });
  };
  const store = (next: Stored) => {
    stored = next;
    void Promise.resolve()
      .then(() => options.write(encodeStored(next)))
      .catch(() => undefined);
  };

  const ownConnectedAtom = Atom.make((get) => {
    const own = new Set(get(options.ownEnvironmentIdsAtom));
    return get(options.connectedEnvironmentIdsAtom).filter((id) => own.has(id));
  });
  /** What may make a question due, without the threads, which change all the time. */
  const causeAtom = Atom.make((get) =>
    JSON.stringify(
      get(ownConnectedAtom).map((id) => [
        id,
        get(options.multiplayer.modelUpgradesAtom(id)) ?? null,
        get(options.multiplayer.modelUpgradesAtom(id)) === undefined,
        get(options.configValueAtom(id))?.providers.map((provider) => [
          provider.instanceId,
          provider.enabled,
          provider.models.map(({ slug }) => slug),
          provider.updateRequiredModels?.map(({ slug }) => slug),
        ]),
      ]),
    ),
  );

  function start(registry: AtomRegistry.AtomRegistry, ui: ModelUpgradeUi): () => void {
    const pushing = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let question: { readonly offer: ModelUpgradeOffer; readonly abort: AbortController } | null =
      null;
    let busy = false;
    let notBefore = 0;
    let stopped = false;

    const connected = () => registry.get(ownConnectedAtom);
    const answersOf = (id: EnvironmentId) =>
      registry.get(options.multiplayer.modelUpgradesAtom(id));
    const allAnswers = () =>
      mergeAnswers([readStored().answers, ...connected().map((id) => answersOf(id) ?? [])]);

    /** Gives each environment the answers it missed, as while it was asleep. */
    const sync = () => {
      const answers = allAnswers();
      if (JSON.stringify(answers) !== JSON.stringify(readStored().answers)) {
        store({ ...readStored(), answers });
      }
      for (const environmentId of connected()) {
        const known = answersOf(environmentId);
        if (!known) continue;
        for (const answer of answers) {
          const key = JSON.stringify([environmentId, answer]);
          const has = known.find(({ model }) => model === answer.model);
          if (pushing.has(key) || (has && (has.accepted || !answer.accepted))) continue;
          pushing.add(key);
          void runAtomCommand(
            registry,
            options.multiplayer.run,
            { environmentId, input: { type: "modelUpgrade.answer", ...answer } },
            { reportFailure: false },
          ).finally(() => pushing.delete(key));
        }
      }
      if (question && answers.some(({ model }) => model === question!.offer.model)) {
        question.abort.abort();
      }
      applyLastUsed(answers);
    };

    const applyLastUsed = (answers: Answers) => {
      const providers = connected().flatMap(
        (id) => registry.get(options.configValueAtom(id))?.providers ?? [],
      );
      for (const { model, accepted } of answers) {
        if (!accepted || readStored().applied.includes(model)) continue;
        const offering = providers.filter(
          (provider) => provider.enabled && provider.models.some(({ slug }) => slug === model),
        );
        if (offering.length === 0) continue;
        options.moveLastUsed((selection) => {
          const provider = offering.find(({ instanceId }) => instanceId === selection.instanceId);
          return provider && replacesModel(provider.driver, selection.model, model)
            ? selectionOnModel(
                selection,
                model,
                provider.models.find(({ slug }) => slug === model)!.capabilities,
              )
            : null;
        });
        store({ ...readStored(), applied: [...readStored().applied, model] });
      }
    };

    /** Undefined while an environment has yet to say what it knows. */
    const environments = (): UpgradableEnvironment[] | undefined => {
      const online = new Set(connected());
      const labels = new Map(
        registry.get(options.identitiesAtom).map((row) => [row.environmentId, row.label]),
      );
      const rows: UpgradableEnvironment[] = [];
      for (const environmentId of registry.get(options.ownEnvironmentIdsAtom)) {
        const label = labels.get(environmentId) ?? environmentId;
        if (!online.has(environmentId)) {
          rows.push({ environmentId, label, connected: null });
          continue;
        }
        const config = registry.get(options.configValueAtom(environmentId));
        const snapshot = registry.get(options.snapshotAtom(environmentId));
        // A server from before sharing keeps no answers and is never asked for them.
        const answers =
          config && config.environment.capabilities.multiplayer !== true
            ? null
            : answersOf(environmentId);
        if (!config || !snapshot || answers === undefined) return undefined;
        const state = registry.get(options.multiplayer.stateAtom(environmentId));
        rows.push({
          environmentId,
          label: config.environment.label,
          connected: {
            answers,
            commons:
              state === null ? null : state.people.me === OWNER_MEMBER_ID ? "owner" : "member",
            alwaysOn: config.environment.alwaysOn,
            providers: config.providers,
            settings: config.settings,
            threads: snapshot.threads.filter(
              (thread) =>
                state === null || memberThreadOf(state, thread.id).memberId === state.people.me,
            ),
          },
        });
      }
      return rows;
    };

    const plan = () => {
      const rows = environments();
      return rows && planModelUpgrade(rows, allAnswers());
    };

    const answer = (offer: ModelUpgradeOffer, accepted: boolean) => {
      const { answers } = readStored();
      store({
        ...readStored(),
        answers: mergeAnswers([answers, [{ model: offer.model, accepted }]]),
      });
      sync();
    };

    const startThread = async (offer: ModelUpgradeOffer) => {
      const { environmentId, modelSelection, runtimeMode } = offer.host;
      const quiet = { reportFailure: false };
      const project = await runAtomCommand(
        registry,
        options.openScratch,
        { environmentId, input: {} },
        quiet,
      );
      // Threads without a project can be off there. Any project does: the work is not in its files.
      const projectId =
        project._tag === "Success"
          ? project.value.id
          : registry.get(options.snapshotAtom(environmentId))?.threads[0]?.projectId;
      if (projectId === undefined) {
        throw project._tag === "Failure" ? squashAtomCommandFailure(project) : undefined;
      }
      const threadId = ThreadId.make(options.randomId());
      const title = ui.title(offer);
      const createdAt = new Date().toISOString();
      const started = await runAtomCommand(
        registry,
        options.startTurn,
        {
          environmentId,
          input: {
            threadId,
            message: {
              messageId: MessageId.make(options.randomId()),
              role: "user",
              text: modelUpgradePrompt(offer),
              attachments: [],
            },
            modelSelection,
            runtimeMode,
            interactionMode: "default",
            bootstrap: {
              createThread: {
                projectId,
                title,
                modelSelection,
                runtimeMode,
                interactionMode: "default",
                branch: null,
                worktreePath: null,
                createdAt,
              },
            },
            createdAt,
          },
        },
        quiet,
      );
      if (started._tag === "Failure") throw squashAtomCommandFailure(started);
      return { environmentId, threadId };
    };

    const ask = async (offer: ModelUpgradeOffer) => {
      const abort = new AbortController();
      question = { offer, abort };
      const accepted = await ui.ask(offer, abort.signal);
      question = null;
      // Another device answered first, or the app closed the question by itself.
      if (abort.signal.aborted || accepted === null) return;
      if (!accepted) return answer(offer, false);
      // Threads moved and machines came and went while the question was open.
      const current = plan();
      const latest = current?.model === offer.model ? current : offer;
      // Kept only once the thread exists, so a failure asks again.
      const ref = await startThread(latest);
      answer(latest, true);
      if (!stopped) ui.started(ref);
    };

    const check = () => {
      if (stopped || busy) return;
      const wait = notBefore - Date.now();
      if (wait > 0) return schedule(wait);
      const offer = plan();
      if (!offer) return schedule(offer === undefined ? SETTLE_MS * 3 : AGAIN_MS);
      busy = true;
      void ask(offer)
        .catch((error: unknown) => {
          if (!stopped) ui.failed(error);
        })
        .finally(() => {
          busy = false;
          notBefore = Date.now() + AGAIN_MS;
          schedule(AGAIN_MS);
        });
    };
    const schedule = (delay: number) => {
      clearTimeout(timer);
      if (!stopped) timer = setTimeout(check, delay);
    };

    const unsubscribe = registry.subscribe(
      causeAtom,
      () => {
        sync();
        if (!busy) schedule(Math.max(SETTLE_MS, notBefore - Date.now()));
      },
      { immediate: true },
    );
    return () => {
      stopped = true;
      clearTimeout(timer);
      unsubscribe();
      question?.abort.abort();
    };
  }

  return { start };
}
