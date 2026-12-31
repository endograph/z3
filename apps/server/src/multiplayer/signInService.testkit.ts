import { memberPqcSigner } from "@t3tools/shared/memberPqc";

export const issuer = "https://auth.example.com";
const makeSigner = (fill: number) => memberPqcSigner(Buffer.alloc(32, fill).toString("base64url"));
/** The key in use, the build's spare one, and the key of another service. */
export const [current, spare, stranger] = [makeSigner(3), makeSigner(4), makeSigner(5)] as const;
export const pemOf = (signer: typeof current) =>
  `-----BEGIN PUBLIC KEY-----\\n${Buffer.from(signer.spki).toString("base64")}\\n-----END PUBLIC KEY-----`;
/** What a build that pins a sign-in service has. */
export const signInBuildValues = {
  T3CODE_BETA_PASS_ISSUER: issuer,
  T3CODE_BETA_PASS_PUBLIC_KEYS: pemOf(current) + pemOf(spare),
};
