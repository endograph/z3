// oxlint-disable effecttsgo/node-builtin-import -- runs before the Effect runtime loads.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { app } from "electron";

import { distribution } from "@t3tools/shared/distribution";

if (distribution) {
  // The bundled server inherits these. An inherited T3CODE_HOME would open T3 Code's own data.
  process.env.T3CODE_HOME = NodePath.join(NodeOS.homedir(), ".t3", distribution.homeFolder);
  process.env.T3CODE_TELEMETRY_ENABLED = "false";

  // Z3 was a renamed copy of T3 Code before it had its own releases. Its profiles are encrypted
  // with the "t3code" keychain item, which Electron picks by app name once this file has run.
  const profile = NodePath.join(app.getPath("appData"), distribution.profileFolder);
  const marker = NodePath.join(profile, "own-keychain-item");
  if (!NodeFS.existsSync(profile)) {
    NodeFS.mkdirSync(profile, { recursive: true });
    NodeFS.writeFileSync(marker, "");
  } else if (!NodeFS.existsSync(marker)) {
    app.setName("t3code");
  }
}

require("./compileCache.cjs");
require("./main.cjs");
