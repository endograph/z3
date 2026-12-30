import * as NodeSqlite from "node:sqlite";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

/** Whether the environment with this database is a commons. It becomes one before it starts, for good. */
export function isCommons(databasePath: string): boolean {
  try {
    // Waits as long as the server does: a server that is just stopping can hold the database.
    const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true, timeout: 5_000 });
    try {
      return db.prepare("SELECT 1 FROM shared_environment").get() !== undefined;
    } finally {
      db.close();
    }
  } catch {
    // No database yet, or one from before sharing.
    return false;
  }
}

/**
 * Several people work in a commons, and none of their own telemetry choices reach it. In the
 * environment, because everything that sends telemetry already obeys it. Usage does not read it.
 */
export const withoutTelemetryInCommons = Effect.fn("withoutTelemetryInCommons")(function* (
  databasePath: string,
) {
  if (isCommons(databasePath)) (yield* HostProcess.Environment).T3CODE_TELEMETRY_ENABLED = "false";
});
