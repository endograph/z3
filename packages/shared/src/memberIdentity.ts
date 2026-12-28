import { sha384 } from "@noble/hashes/sha2";
import {
  MemberKeyId,
  MemberName,
  NormalizedEmail,
  type MemberAlgorithm,
  type MemberKeyProof,
} from "@t3tools/contracts/multiplayer";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

const utf8 = new TextEncoder();
export const inviteTokenHash = (token: string) => Base64Url.encode(sha384(utf8.encode(token)));
export const memberKeyId = (alg: MemberAlgorithm, spki: Uint8Array) =>
  MemberKeyId.make(`key:${alg}:${Base64Url.encode(sha384(spki))}`);

export function parseMemberKeys(value: string) {
  const keys = value.split(",").map((key) => MemberKeyId.make(key.trim()));
  if (keys.length > 32 || new Set(keys).size !== keys.length)
    throw new Error("Invalid member key set");
  return keys;
}

export function parseMemberGrant(value: string) {
  const at = value.indexOf("=");
  if (at < 1) throw new Error("Expected Name=email:address or Name=key:algorithm:fingerprint");
  const name = MemberName.make(value.slice(0, at).trim());
  const factors = value
    .slice(at + 1)
    .split(";")
    .map((part) => part.trim());
  let email: string | null = null;
  let keys: string[] = [];
  for (const factor of factors) {
    if (email === null && factor.startsWith("email:"))
      email = NormalizedEmail.make(factor.slice(6).trim().toLowerCase());
    else if (!keys.length && factor.startsWith("key:")) keys = parseMemberKeys(factor);
    else throw new Error("Invalid or repeated member factor");
  }
  return { name, email, keys };
}

export type EnrollmentBinding = {
  readonly environmentId: string;
  readonly nonce: string;
  readonly dpopJkt: string;
};
export const memberMessage = ({ environmentId, nonce, dpopJkt }: EnrollmentBinding) =>
  utf8.encode(JSON.stringify({ typ: "t3-member-enroll", environmentId, nonce, dpopJkt }));

export const memberAlgorithms = {
  mldsa65: { name: "ML-DSA-65" },
  mldsa87: { name: "ML-DSA-87" },
  es384: { name: "ECDSA", namedCurve: "P-384", hash: "SHA-384" },
} as const;

export async function signMemberChallenge(
  alg: MemberAlgorithm,
  pair: { publicKey: InstanceType<typeof CryptoKey>; privateKey: InstanceType<typeof CryptoKey> },
  binding: EnrollmentBinding,
): Promise<MemberKeyProof> {
  const spki = await crypto.subtle.exportKey("spki", pair.publicKey);
  const signature = await crypto.subtle.sign(
    memberAlgorithms[alg],
    pair.privateKey,
    memberMessage(binding),
  );
  return {
    alg,
    spki: Base64Url.encode(new Uint8Array(spki)),
    signature: Base64Url.encode(new Uint8Array(signature)),
  };
}

export async function verifyMemberChallenge(proof: MemberKeyProof, binding: EnrollmentBinding) {
  const algorithm = memberAlgorithms[proof.alg];
  const spki = new Uint8Array(Result.getOrThrow(Base64Url.decode(proof.spki)));
  const key = await crypto.subtle.importKey("spki", spki, algorithm, true, ["verify"]);
  const canonical = new Uint8Array(await crypto.subtle.exportKey("spki", key));
  const signature = new Uint8Array(Result.getOrThrow(Base64Url.decode(proof.signature)));
  if (
    Base64Url.encode(canonical) !== proof.spki ||
    Base64Url.encode(signature) !== proof.signature ||
    !(await crypto.subtle.verify(algorithm, key, signature, memberMessage(binding)))
  )
    throw new Error("Invalid member proof");
  return memberKeyId(proof.alg, canonical);
}

export const decodeAllowFile = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
