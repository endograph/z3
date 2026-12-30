import {
  AuthThreadWatchScope,
  sessionGrantsScope,
  type AuthSessionState,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { clientRpcRequiredScopes, isInvitedAction } from "@t3tools/contracts/clientRpcPermissions";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { scopeRequiredError } from "../rpc/client.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";

/** Someone invited to single threads holds none of the scopes an action needs, and may still watch. */
const missingScope = (
  session: AuthSessionState | null,
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  isInvited: boolean,
) => {
  const lacks = (scope: AuthEnvironmentScope) =>
    session === null || !sessionGrantsScope(session, scope);
  return isInvited && !lacks(AuthThreadWatchScope) ? undefined : scopes.find(lacks);
};

function makeCommandPermissions<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  method: string,
) {
  const sessions = createEnvironmentSessionAtoms(runtime);
  const requiredScopes = (input?: unknown) => clientRpcRequiredScopes(method, input);
  const atomsByEnvironment = Atom.family((environmentId: EnvironmentId | null) =>
    Atom.family((key: string) =>
      Atom.make((get) => {
        if (environmentId === null) return false;
        const [scopeKey = "", invitedKey] = key.split("|");
        const scopes = scopeKey.split(",").filter(Boolean) as AuthEnvironmentScope[];
        if (scopes.length === 0) return true;
        const result = get(sessions.sessionStateAtom(environmentId));
        const session = AsyncResult.getOrElse(result, () => null);
        return (
          result._tag !== "Failure" &&
          missingScope(session, scopes, invitedKey === "invited") === undefined
        );
      }),
    ),
  );
  const permissionAtom = (environmentId: EnvironmentId | null, input?: unknown) =>
    atomsByEnvironment(environmentId)(
      requiredScopes(input).join(",") + (isInvitedAction(method, input) ? "|invited" : ""),
    );
  const authorize = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    input?: unknown,
  ) =>
    Effect.suspend(() => {
      const scopes = requiredScopes(input);
      if (scopes.length === 0) return Effect.void;
      const atom = sessions.sessionStateAtom(environmentId);
      return Effect.scoped(
        Effect.gen(function* () {
          yield* AtomRegistry.mount(registry, atom);
          const session = yield* AtomRegistry.getResult(registry, atom, {
            suspendOnWaiting: false,
          }).pipe(
            Effect.timeoutOption(6_000),
            Effect.orElseSucceed(() => Option.none<AuthSessionState>()),
          );
          const missing = missingScope(
            Option.getOrNull(session),
            scopes,
            isInvitedAction(method, input),
          );
          if (missing !== undefined) return yield* scopeRequiredError(missing);
        }),
      );
    });
  return { requiredScopes, permissionAtom, authorize };
}

const permissionsByRuntime = new WeakMap<
  object,
  Map<string, ReturnType<typeof makeCommandPermissions>>
>();

export function createCommandPermissions<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  method: string,
) {
  let permissions = permissionsByRuntime.get(runtime);
  if (permissions === undefined) {
    permissions = new Map();
    permissionsByRuntime.set(runtime, permissions);
  }
  const existing = permissions.get(method);
  if (existing !== undefined) return existing;
  const created = makeCommandPermissions(runtime, method);
  permissions.set(method, created);
  return created;
}
