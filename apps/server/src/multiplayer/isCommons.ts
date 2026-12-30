import * as NodeSqlite from "node:sqlite";

/** Whether the environment with this database is a commons. It becomes one before it starts, for good. */
export function isCommons(databasePath: string): boolean {
  try {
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
