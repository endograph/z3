import { useAtomValue } from "@effect/atom-react";

import {
  createJoinedThreadAtom,
  createThreadFollowAtoms,
  createFollowedThreadLines,
  sourcesOf,
} from "@t3tools/client-runtime/state/follows";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { connectionAtomRuntime } from "../connection/runtime.ts";
import { invitations, multiplayerEnvironment } from "./multiplayer.ts";
import { serverEnvironment } from "./server.ts";
import { environmentThreadShells, threadStateAtom } from "./threads.ts";
export const follows = createThreadFollowAtoms(connectionAtomRuntime, {
  isSupportedAtom: Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get) =>
        get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
          .threadFollows === true,
    ),
  ),
  threadStateAtom,
  multiplayerAtom: multiplayerEnvironment.stateAtom,
});

export const followedThreadLines = createFollowedThreadLines({
  graphAtom: follows.graphAtom,
  multiplayerAtom: multiplayerEnvironment.stateAtom,
  threadShellAtom: environmentThreadShells.quietThreadShellAtom,
});
export const joinedThreadAtom = createJoinedThreadAtom({
  multiplayerAtom: multiplayerEnvironment.stateAtom,
  graphAtom: follows.graphAtom,
  threadShellAtom: environmentThreadShells.quietThreadShellAtom,
});

