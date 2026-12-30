import { BETA_PASS_HEADER, BETA_PASS_PROOF_HEADER, BETA_PASS_TYP } from "@t3tools/shared/betaPass";
import { memberPqcSigner } from "@t3tools/shared/memberPqc";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { makeDpopKey } from "../auth/dpop.testkit.ts";

export const issuer = "https://auth.example.com";
const makeSigner = (fill: number) => memberPqcSigner(Buffer.alloc(32, fill).toString("base64url"));
export const [current, spare, stranger] = [makeSigner(3), makeSigner(4), makeSigner(5)] as const;
const pemOf = (signer: typeof current) =>
  `-----BEGIN PUBLIC KEY-----\\n${Buffer.from(signer.spki).toString("base64")}\\n-----END PUBLIC KEY-----`;
/** What a build with the gate has. */
export const betaBuildValues = {
  T3CODE_BETA_PASS_ISSUER: issuer,
  T3CODE_BETA_PASS_PUBLIC_KEYS: pemOf(current) + pemOf(spare),
};

export const nowSeconds = Effect.map(
  Effect.clockWith((clock) => clock.currentTimeMillis),
  (now) => Math.floor(now / 1000),
);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export type Pass = { readonly token: string; readonly key: ReturnType<typeof makeDpopKey> };
export const issuePass = Effect.fnUntraced(function* (
  overrides: Record<string, unknown> = {},
  signer = current,
  key = makeDpopKey(),
  typ = BETA_PASS_TYP,
) {
  const iat = yield* nowSeconds;
  const kid = Buffer.from(
    yield* Effect.promise(() =>
      crypto.subtle.digest("SHA-256", new TextEncoder().encode(encodeJson(signer.jwk))),
    ),
  ).toString("base64url");
  const body = [
    { alg: "ML-DSA-65", kid, typ },
    {
      iss: issuer,
      aud: "z3-commons",
      cnf: { jkt: key.thumbprint },
      iat,
      exp: iat + 72 * 3600,
      ...overrides,
    },
  ]
    .map((part) => Buffer.from(encodeJson(part)).toString("base64url"))
    .join(".");
  return { token: `${body}.${signer.sign(new TextEncoder().encode(body))}`, key } satisfies Pass;
});

/** The headers that show `pass` in one request, or none. */
export const showing = Effect.fnUntraced(function* (
  pass: Pass | undefined,
  method: string,
  url: string,
) {
  if (pass === undefined) return {};
  const { token, key } = pass;
  const proof = key.sign({ method, url, token, iat: yield* nowSeconds });
  return { [BETA_PASS_HEADER]: token, [BETA_PASS_PROOF_HEADER]: proof };
});
