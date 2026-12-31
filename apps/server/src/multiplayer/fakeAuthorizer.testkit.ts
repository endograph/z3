/**
 * An OpenID Connect service for tests and for trying a commons by hand. It lets anyone be anyone.
 * It only knows the web's own `Request` and `Response`, so a test calls it without a socket and
 * `scripts/multiplayer/own-sign-in.ts` serves it.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Crypto has no generateKeyPairSync or sign.
import * as NodeCrypto from "node:crypto";

interface IdToken {
  readonly header: Record<string, unknown>;
  readonly claims: Record<string, unknown>;
  /** Signs with this in place of the service's own key. */
  readonly key?: NodeCrypto.KeyObject;
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const newKey = () => NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });

export const makeFakeAuthorizer = (options: {
  readonly issuer: string;
  readonly clientId: string;
  /** Asks for this one, in a header or as `discovery` says. */
  readonly clientSecret?: string;
  readonly now: () => number;
}) => {
  const { issuer, clientId } = options;
  const codes = new Map<string, URLSearchParams>();
  const requests: Array<string> = [];
  let count = 0;
  let key = newKey();

  const fake = {
    issuer,
    /** Who signs in next, as the ID token's claims. */
    account: { sub: "account-1", email: "alice@example.com", email_verified: true } as Record<
      string,
      unknown
    >,
    tokenLastsMs: 60 * 60_000,
    /** Changes the next ID tokens before they are signed. */
    forge: (token: IdToken): IdToken => token,
    /** What the service says about itself, on top of the usual. */
    discovery: {} as Record<string, unknown>,
    isDown: false,
    /** The paths that were asked for. */
    requests,
    /** Signs with a new key from now on, and forgets the old one. */
    rotateKey: () => {
      key = newKey();
      count += 1;
    },
    fetch: async (request: Request): Promise<Response> => {
      const url = new URL(request.url);
      const path = url.href.slice(issuer.length).split("?")[0] ?? "";
      requests.push(path);
      if (fake.isDown) return new Response("<h1>Down</h1>", { status: 503 });
      switch (path) {
        case "/.well-known/openid-configuration":
          return Response.json({
            issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            jwks_uri: `${issuer}/jwks`,
            code_challenge_methods_supported: ["S256"],
            ...fake.discovery,
          });
        case "/jwks":
          return Response.json({
            keys: [
              { ...key.publicKey.export({ format: "jwk" }), kid: `key-${count}`, alg: "ES256" },
            ],
          });
        case "/authorize": {
          const code = NodeCrypto.randomBytes(16).toString("base64url");
          url.searchParams.set("account", JSON.stringify(fake.account));
          codes.set(code, url.searchParams);
          const back = new URL(url.searchParams.get("redirect_uri") ?? "");
          back.searchParams.set("code", code);
          back.searchParams.set("state", url.searchParams.get("state") ?? "");
          return new Response(null, { status: 302, headers: { location: back.href } });
        }
        case "/token":
          return redeem(request);
        default:
          return new Response("Not found", { status: 404 });
      }
    },
  };

  const redeem = async (request: Request) => {
    const form = new URLSearchParams(await request.text());
    const refuse = (error: string, status = 400) => Response.json({ error }, { status });
    const basic = Buffer.from(
      (request.headers.get("authorization") ?? "").replace(/^Basic /u, ""),
      "base64",
    )
      .toString()
      .split(":")
      .map((half) => new URLSearchParams(`half=${half}`).get("half"));
    const isPosted = fake.discovery.token_endpoint_auth_methods_supported !== undefined;
    const [id, secret] =
      options.clientSecret === undefined || isPosted
        ? [form.get("client_id"), form.get("client_secret")]
        : basic;
    if (id !== clientId || (secret ?? undefined) !== options.clientSecret) {
      return refuse("invalid_client", 401);
    }
    const code = form.get("code") ?? "";
    const asked = codes.get(code);
    codes.delete(code);
    const challenge = NodeCrypto.createHash("sha256")
      .update(form.get("code_verifier") ?? "")
      .digest("base64url");
    if (
      asked === undefined ||
      asked.get("client_id") !== clientId ||
      asked.get("redirect_uri") !== form.get("redirect_uri") ||
      asked.get("code_challenge") !== challenge
    ) {
      return refuse("invalid_grant");
    }
    const iat = Math.floor(options.now() / 1000);
    const token = fake.forge({
      header: { typ: "JWT", alg: "ES256", kid: `key-${count}` },
      claims: {
        iss: issuer,
        aud: clientId,
        nonce: asked.get("nonce"),
        iat,
        exp: iat + fake.tokenLastsMs / 1000,
        ...(JSON.parse(asked.get("account") ?? "{}") as Record<string, unknown>),
      },
    });
    const signed = `${encode(token.header)}.${encode(token.claims)}`;
    const signature = NodeCrypto.sign("sha256", Buffer.from(signed), {
      key: token.key ?? key.privateKey,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url");
    return Response.json({
      access_token: "never-used",
      token_type: "Bearer",
      id_token: `${signed}.${signature}`,
    });
  };

  return fake;
};
