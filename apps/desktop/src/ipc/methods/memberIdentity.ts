// oxlint-disable-next-line effecttsgo/node-builtin-import -- The main process keeps the ML-DSA private key out of the renderer.
import * as NodeCrypto from "node:crypto";
import { MemberKeyId, MemberKeyProof } from "@t3tools/contracts/multiplayer";
import { memberKeyId, memberMessage } from "@t3tools/shared/memberIdentity";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../../electron/ElectronSafeStorage.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { MEMBER_IDENTITY_CHANNEL } from "../channels.ts";

const field = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(256));
export const memberIdentity = DesktopIpc.makeIpcMethod({
  channel: MEMBER_IDENTITY_CHANNEL,
  payload: Schema.NullOr(Schema.Struct({ environmentId: field, nonce: field, dpopJkt: field })),
  result: Schema.NullOr(
    Schema.Struct({ id: MemberKeyId, proof: Schema.optionalKey(MemberKeyProof) }),
  ),
  handler: Effect.fn("desktop.ipc.memberIdentity")(function* (binding) {
    const safe = yield* ElectronSafeStorage.ElectronSafeStorage;
    const backend = yield* safe.selectedStorageBackend;
    if (
      !(yield* safe.isEncryptionAvailable) ||
      (backend._tag === "Some" && backend.value === "basic_text")
    )
      return null;
    const fs = yield* FileSystem.FileSystem;
    const dir = (yield* DesktopEnvironment.DesktopEnvironment).stateDir;
    const file = (yield* Path.Path).join(dir, "member-identity.enc");
    if (!(yield* fs.exists(file))) {
      const { privateKey } = NodeCrypto.generateKeyPairSync("ml-dsa-65");
      const encrypted = yield* safe.encryptString(
        privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
      );
      yield* fs.makeDirectory(dir, { recursive: true });
      yield* fs.writeFile(file, encrypted, { flag: "wx", mode: 0o600 });
    }
    const privateKey = NodeCrypto.createPrivateKey(
      yield* safe.decryptString(yield* fs.readFile(file)),
    );
    if (privateKey.asymmetricKeyType !== "ml-dsa-65") return null;
    const spki = NodeCrypto.createPublicKey(privateKey).export({ format: "der", type: "spki" });
    const id = memberKeyId("mldsa65", spki);
    if (!binding) return { id };
    const signature = NodeCrypto.sign(null, memberMessage(binding), privateKey);
    return {
      id,
      proof: {
        alg: "mldsa65" as const,
        spki: spki.toString("base64url"),
        signature: signature.toString("base64url"),
      },
    };
  }),
});
