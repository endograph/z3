import { useAtom, useAtomValue } from "@effect/atom-react";
import { allowsServerUpdate } from "@t3tools/client-runtime/connection";
import { managedUpdatesDenial } from "@t3tools/client-runtime/contract-labels";
import { environmentUpdateView, z3ReleaseCheck } from "@t3tools/client-runtime/environment-page";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { sessionPermissionsUnavailableMessage } from "@t3tools/shared/authScopeOptions";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  describeOutdatedServer,
  serverEnvironment,
  updateOutdatedServer,
} from "../../state/server";
import { environmentSession } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useReasonAlert } from "./components/ProblemRow";
import { canMaintainEnvironment } from "./environment-maintenance";
import {
  environmentReleaseCheckAtom,
  releaseCheckError,
  releaseCheckValue,
} from "./environmentUpdateCheck";

/** An environment's T3 Code version. Looks for a newer one once, when the page opens. */
export function useEnvironmentUpdate(input: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
  readonly outdated: boolean;
}) {
  const { environmentId, connected, outdated, label } = input;
  const gt = useGT();
  const m = useMessages();
  const showReason = useReasonAlert();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const update = useAtomValue(serverEnvironment.updateStateAtom(environmentId));
  const session = useAtomValue(environmentSession.sessionStateValueAtom(environmentId));
  const failed = AsyncResult.isFailure(
    useAtomValue(environmentSession.sessionStateAtom(environmentId)),
  );
  const describe = useAtomCommand(describeOutdatedServer, { reportFailure: false });
  const updateServer = useAtomCommand(serverEnvironment.updateServer, { reportFailure: false });
  const updateOutdated = useAtomCommand(updateOutdatedServer, { reportFailure: false });
  const [checkResult, startCheck] = useAtom(environmentReleaseCheckAtom(environmentId));
  // What an update just installed, until the reconnected server reports it itself.
  const [installed, setInstalled] = useState<string | null>(null);
  const check =
    installed === null
      ? releaseCheckValue(checkResult)
      : { fromVersion: installed, targetVersion: null };
  const allowed = !failed && canMaintainEnvironment(session, connected);

  const runCheck = () => {
    if (checkResult.waiting) return;
    setInstalled(null);
    // The setter calls a function it is given, so the check is wrapped in one.
    startCheck(() => async () => {
      const known = appAtomRegistry.get(
        serverEnvironment.configValueAtom(environmentId),
      )?.environment;
      if (!outdated && known !== undefined)
        return allowsServerUpdate(known.capabilities) ? known.serverVersion : null;
      // A server this old only says its version when asked for an update.
      const described = await describe(environmentId);
      if (AsyncResult.isFailure(described)) throw squashAtomCommandFailure(described);
      return allowsServerUpdate(described.value.capabilities)
        ? (z3ReleaseCheck(described.value.capabilities) ?? described.value.serverVersion)
        : null;
    });
  };
  const run = async (targetVersion: string) => {
    const result = outdated
      ? await updateOutdated({
          environmentId,
          input: { targetVersion },
          fromVersion: check?.fromVersion ?? "",
        })
      : await updateServer({
          environmentId,
          input: {
            targetVersion,
            ...(config?.environment.capabilities.z3Version &&
            config.environment.capabilities.serverSelfUpdate === "boot-service"
              ? { z3Action: "when-idle" as const }
              : {}),
          },
        });
    if (result._tag === "Success") setInstalled(targetVersion);
    else if (!isAtomCommandInterrupted(result)) {
      showReason(
        gt`Not updated`,
        errorDisplayMessage(squashAtomCommandFailure(result), m) ??
          gt`The action could not be completed. Try again.`,
        () => install(targetVersion),
      );
    }
  };
  const install = (targetVersion: string) =>
    void Dialog.confirm({
      title: gt`Update ${{ environment: label }}?`,
      message: (
        outdated
          ? check?.waitForIdle
          : config?.environment.capabilities.z3Version &&
            config.environment.capabilities.serverSelfUpdate === "boot-service"
      )
        ? gt`The server will restart when work and terminals finish.`
        : !outdated && config?.environment.capabilities.serverSelfUpdate === "desktop-managed"
          ? gt`Install ${{ product: "T3 Code" }} ${{ version: targetVersion }}. The desktop app will close and relaunch. Running threads may be interrupted.`
          : gt`Install ${{ product: "T3 Code" }} ${{ version: targetVersion }}. The server will restart and reconnect. Running threads may be interrupted.`,
      confirmText: gt({ context: "verb, install an update" })`Update`,
      onConfirm: () => void run(targetVersion),
    });

  const accessNote =
    outdated || allowed || !connected
      ? null
      : failed || session === null || !session.authenticated
        ? sessionPermissionsUnavailableMessage(
            { connected, failed, rejected: !failed && session?.authenticated === false },
            m,
          )
        : gt`This connection does not have permission to manage the environment.`;
  const waiting =
    allowed && config?.z3Update?.phase === "waiting" ? config.z3Update.latest : undefined;
  const sendDecision = useAtomCommand(serverEnvironment.stageServerUpdate);
  const decide = (z3Action: "cancel" | "interrupt-waiting") => {
    if (!waiting) return;
    const send = () =>
      void sendDecision({ environmentId, input: { targetVersion: waiting, z3Action } });
    if (z3Action === "cancel") send();
    else
      void Dialog.confirm({
        title: gt`Interrupt work and update now`,
        message: gt`Interrupt everyone’s work and restart the server now?`,
        confirmText: gt`Interrupt work and update now`,
        onConfirm: send,
      });
  };
  const mayCheck =
    (outdated && config === null) ||
    (allowsServerUpdate(config?.environment.capabilities) &&
      (outdated ||
        (allowed &&
          config !== null &&
          !config.environment.capabilities.z3Version &&
          managedUpdatesDenial(config.managedPolicy, m) === undefined)));
  const checkOnce = useEffectEvent(runCheck);
  const checked = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- looks for an update once, as soon as the open page's connection allows it
  useEffect(() => {
    if (!mayCheck || checked.current) return;
    checked.current = true;
    checkOnce();
  }, [mayCheck]);

  return {
    view: environmentUpdateView(
      {
        config,
        connected,
        outdated,
        check,
        checking: checkResult.waiting,
        checkError: installed === null ? releaseCheckError(checkResult, m) : null,
        update,
        accessNote,
      },
      m,
    ),
    check: mayCheck ? runCheck : undefined,
    install,
    decide: waiting ? decide : undefined,
  };
}
