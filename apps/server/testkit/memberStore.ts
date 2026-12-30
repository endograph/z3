import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as MultiplayerStore from "../src/multiplayer/MultiplayerStore.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";

export const memberStoreLayer = (sql: SqlClient.SqlClient) =>
  MultiplayerStore.layer.pipe(
    Layer.provide(ProjectionStore.layer),
    Layer.provide(NodeCrypto.layerDigest),
    Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
  );
