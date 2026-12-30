import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";

// FIPS 204 ML-DSA-65 SubjectPublicKeyInfo prefix for runtimes without WebCrypto ML-DSA.
const header = new Uint8Array([
  0x30, 0x82, 0x07, 0xb2, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03,
  0x12, 0x03, 0x82, 0x07, 0xa1, 0x00,
]);

export function memberPqcSigner(seed: string) {
  const bytes = Result.getOrThrow(Base64Url.decode(seed));
  if (bytes.length !== 32 || Base64Url.encode(bytes) !== seed)
    throw new Error("Invalid ML-DSA seed");
  const pair = ml_dsa65.keygen(bytes);
  const spki = new Uint8Array(header.length + pair.publicKey.length);
  spki.set(header);
  spki.set(pair.publicKey, header.length);
  return {
    spki,
    jwk: { alg: "ML-DSA-65", kty: "AKP", pub: Base64Url.encode(pair.publicKey) } as const,
    sign: (data: Uint8Array, extraEntropy?: Uint8Array) =>
      Base64Url.encode(ml_dsa65.sign(data, pair.secretKey, extraEntropy ? { extraEntropy } : {})),
  };
}

/** The same key as `memberPqcSigner(seed)`, from its public half. Throws unless it is ML-DSA-65. */
export function memberPqcVerifier(spki: Uint8Array) {
  if (spki.length !== header.length + 1952 || !header.every((byte, index) => spki[index] === byte))
    throw new Error("Invalid ML-DSA-65 public key");
  const publicKey = spki.subarray(header.length);
  return {
    jwk: { alg: "ML-DSA-65", kty: "AKP", pub: Base64Url.encode(publicKey) } as const,
    verify: (data: Uint8Array, signature: Uint8Array) =>
      signature.length === 3309 && ml_dsa65.verify(signature, data, publicKey),
  };
}
