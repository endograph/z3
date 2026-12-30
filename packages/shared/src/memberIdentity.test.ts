import { expect, it } from "vite-plus/test";
import { MemberKeyId, MemberKeyProof } from "@t3tools/contracts/multiplayer";
import {
  memberAlgorithms,
  memberKeyId,
  parseMemberGrant,
  signMemberChallenge,
  verifyMemberChallenge,
} from "./memberIdentity.ts";
import * as Schema from "effect/Schema";
const isKey = Schema.is(MemberKeyId);
const isProof = Schema.is(MemberKeyProof);
const binding = { environmentId: "env", nonce: "challenge", dpopJkt: "device" };
it.each(["mldsa65", "mldsa87", "es384"] as const)(
  "binds %s SPKI to the device and environment",
  async (alg) => {
    const pair = await crypto.subtle.generateKey(memberAlgorithms[alg], false, ["sign", "verify"]);
    if (!("privateKey" in pair)) throw new Error();
    const proof = await signMemberChallenge(alg, pair, binding);
    const id = await verifyMemberChallenge(proof, binding);
    expect(id).toEqual(
      memberKeyId(alg, new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey))),
    );
    expect(parseMemberGrant("Maya=email:A+B@co.com;" + id)).toMatchObject({
      email: "a+b@co.com",
      keys: [id],
    });
    await expect(
      verifyMemberChallenge(proof, { ...binding, environmentId: "other" }),
    ).rejects.toThrow();
    await expect(verifyMemberChallenge(proof, { ...binding, dpopJkt: "other" })).rejects.toThrow();
    for (const rejected of ["es256", "ed25519"]) {
      expect(isKey(id.replace(alg, rejected))).toBe(false);
      expect(isProof({ ...proof, alg: rejected })).toBe(false);
    }
  },
);
