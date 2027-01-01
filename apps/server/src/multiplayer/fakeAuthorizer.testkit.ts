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

/** Where tests have Z3's own service, which a build names. */
export const Z3_ISSUER = "https://auth.example.com";

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const newKey = () => NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });

/** The account of whoever has this email, as Z3's service names it. */
export const z3Subject = (email: string) =>
  `email:${NodeCrypto.createHash("sha256").update(email).digest("base64url")}`;

const isZ3Request = (params: URLSearchParams) => {
  const client = params.get("client_id") ?? "";
  const url = URL.parse(client);
  return (
    url?.protocol === "https:" &&
    url.origin === client &&
    params.get("redirect_uri") === `${client}/sign-in` &&
    params.get("code_challenge_method") === "S256" &&
    ["state", "nonce", "code_challenge"].every((name) => params.getAll(name).length === 1)
  );
};

export const makeFakeAuthorizer = (options: {
  readonly issuer: string;
  /**
   * Without one it behaves as Z3's own service does: the client is the https address that the browser
   * goes back to, nobody registers anything, and whoever has the email is the person.
   */
  readonly clientId?: string;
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
    account: {
      ...(clientId === undefined ? {} : { sub: "account-1" }),
      email: "alice@example.com",
      email_verified: true,
    } as Record<string, unknown>,
    tokenLastsMs: (clientId === undefined ? 5 : 60) * 60_000,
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
          if (clientId === undefined && !isZ3Request(url.searchParams)) {
            return new Response("<h1>Wrong request</h1>", { status: 400 });
          }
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
    const client = clientId ?? codes.get(form.get("code") ?? "")?.get("client_id") ?? id;
    if (id !== client || (secret ?? undefined) !== options.clientSecret) {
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
      asked.get("client_id") !== client ||
      asked.get("redirect_uri") !== form.get("redirect_uri") ||
      asked.get("code_challenge") !== challenge
    ) {
      return refuse("invalid_grant");
    }
    const iat = Math.floor(options.now() / 1000);
    const account = JSON.parse(asked.get("account") ?? "{}") as Record<string, unknown>;
    const token = fake.forge({
      header: { typ: "JWT", alg: "ES256", kid: `key-${count}` },
      claims: {
        iss: issuer,
        aud: client,
        nonce: asked.get("nonce"),
        iat,
        exp: iat + fake.tokenLastsMs / 1000,
        ...(clientId === undefined ? { sub: z3Subject(String(account.email)) } : {}),
        ...account,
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
