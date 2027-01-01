// oxlint-disable effecttsgo/node-builtin-import -- reads a database no server has opened yet.
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";

import { OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";

import { isClosed, settingOf, type SignInRow, type SignInSetting } from "./signInRecords.ts";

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

/** How a commons's owner set signing in with an email. Only changes while no server runs. */
export function readSignInSetting(databasePath: string): SignInSetting | undefined {
  try {
    const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true, timeout: 5_000 });
    try {
      const row = db.prepare("SELECT * FROM shared_sign_in").get();
      return row === undefined ? undefined : settingOf(row as unknown as SignInRow);
    } finally {
      db.close();
    }
  } catch {
    // No database yet, or one from before this.
    return undefined;
  }
}

/** Whether signing in with an email is the only way into this commons. */
export const readIsClosed = (databasePath: string) => isClosed(readSignInSetting(databasePath));

/** Whether its owner has to choose a service before anyone signs in with an email. */
export function readMustChoose(databasePath: string): boolean {
  try {
    const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true, timeout: 5_000 });
    try {
      const row = db.prepare("SELECT must_choose_sign_in FROM shared_environment").get();
      return row?.must_choose_sign_in === 1;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

/** Whether this commons knows its owner by an email, an account or a key. `--owner` is for the first time. */
export function hasOwnerGrant(databasePath: string): boolean {
  try {
    const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true, timeout: 5_000 });
    try {
      return (
        db.prepare("SELECT 1 FROM shared_grants WHERE member_id = ?").get(OWNER_MEMBER_ID) !==
        undefined
      );
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

/** The HTTPS address people open this commons at, if its owner named one. */
export const readPublicOrigin = (databasePath: string) =>
  readPublicOrigins(databasePath).find((origin) => origin.startsWith("https://"));

/** Every address its owner named. */
export function readPublicOrigins(databasePath: string): ReadonlyArray<string> {
  try {
    const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true, timeout: 5_000 });
    try {
      const row = db.prepare("SELECT public_url FROM shared_environment").get();
      return typeof row?.public_url === "string"
        ? row.public_url.split(",").filter((origin) => origin !== "")
        : [];
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

/**
 * What the database says before it is opened for writing, which would migrate it. Undefined where it
 * cannot be read: a commons that exists must start, so take that for no answer.
 */
export function readUse(databasePath: string): "commons" | "used" | "unused" | undefined {
  if (!NodeFS.existsSync(databasePath)) return "unused";
  try {
    const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true, timeout: 5_000 });
    try {
      const hasRow = (table: string) =>
        db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !==
          undefined && db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get() !== undefined;
      if (hasRow("shared_environment")) return "commons";
      return hasRow("orchestration_v2_projection_threads") ? "used" : "unused";
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}
