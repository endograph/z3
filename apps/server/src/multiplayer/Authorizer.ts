/**
 * The OpenID Connect service that a commons's owner chose to sign people in. It is trusted for who
 * someone is and for nothing else. What it answers is never logged, since it can hold tokens.
 */
import { MemberSignInRefusalReason, NormalizedEmail } from "@t3tools/contracts/multiplayer";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Jwks from "effect/jose/Jwks";
import * as Jwt from "effect/jose/Jwt";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type { OwnSignIn } from "./signInRecords.ts";

const REQUEST_TIMEOUT = "10 seconds";
const MAX_RESPONSE_BYTES = 256 * 1024;
const DISCOVERY_TTL = Duration.minutes(10);
/** Strangers can start sign-ins, and each would ask a service that is out or slow again. */
const DISCOVERY_FAILURE_TTL = Duration.seconds(5);
/** How far the clocks of the two machines may be apart. */
const CLOCK_TOLERANCE_MS = 60_000;
const ASYMMETRIC = [
  "RS256",
  "RS384",
  "RS512",
  "PS256",
  "PS384",
  "PS512",
  "ES256",
  "ES384",
  "ES512",
  "EdDSA",
] as const;

/** `detail` is for the server's log and names no one. */
export class SignInRefused extends Schema.TaggedError<SignInRefused>()("SignInRefused", {
  reason: MemberSignInRefusalReason,
  detail: Schema.optionalKey(Schema.String),
}) {
  override get message(): string {
    return this.detail ?? `The sign-in was refused (${this.reason}).`;
  }
}

const unavailable = (detail: string) => new SignInRefused({ reason: "unavailable", detail });

const Discovery = Schema.Struct({
  issuer: Schema.String,
  authorization_endpoint: Schema.String,
  token_endpoint: Schema.String,
  jwks_uri: Schema.String,
  code_challenge_methods_supported: Schema.optionalKey(Schema.Array(Schema.String)),
  token_endpoint_auth_methods_supported: Schema.optionalKey(Schema.Array(Schema.String)),
});
const decodeDiscovery = Schema.decodeUnknownOption(Discovery);
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const decodeTokens = Schema.decodeUnknownOption(Schema.Struct({ id_token: Schema.String }));
const decodeTokenError = Schema.decodeUnknownOption(Schema.Struct({ error: Schema.String }));

const IdClaims = Schema.Struct({
  sub: Schema.NonEmptyString,
  nonce: Schema.String,
  azp: Schema.optionalKey(Schema.String),
  email: Schema.optionalKey(Schema.Unknown),
  email_verified: Schema.optionalKey(Schema.Unknown),
});

/** Whom the service named. */
export interface Account {
  readonly issuer: string;
  readonly subject: string;
  /** Only one that can match an invitation, and that the service says it checked. */
  readonly email:
    | { readonly verified: string }
    | { readonly problem: "email_missing" | "email_unverified" };
  readonly tokenEndsAt: number;
}

const isSecureUrl = (value: string) => {
  const url = URL.parse(value);
  return (
    url?.protocol === "https:" && url.username === "" && url.password === "" && url.hash === ""
  );
};

/** Why a commons cannot use this address for its sign-in service, or undefined. */
export const issuerProblem = (issuer: string) =>
  isSecureUrl(issuer) && !issuer.includes("?")
    ? undefined
    : "An OpenID Connect service has an https:// address without a query, for example https://id.example.com.";

/** For text from someone else in a terminal or log, where a line break or escape code could fake a line. */
export const printable = (text: string) => text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "\uFFFD");

const isEmail = Schema.is(NormalizedEmail);
const asciiOf = (text: string) => text.replace(/\P{ASCII}/gu, "");
/**
 * In lower case, or undefined where it is none that anyone can be invited with. Some other letters
 * have an ASCII one as their lower case, such as the Kelvin sign, and would be someone else. Control
 * and format characters do not show, so an address with one looks like another.
 */
export const normalizeEmail = (raw: string) => {
  if (/\p{C}/u.test(raw)) return undefined;
  const email = raw.trim().toLowerCase();
  return isEmail(email) && asciiOf(email) === asciiOf(raw.trim()).toLowerCase() ? email : undefined;
};

const emailOf = ({ email, email_verified }: typeof IdClaims.Type): Account["email"] => {
  const verified = typeof email === "string" ? normalizeEmail(email) : undefined;
  if (verified === undefined) return { problem: "email_missing" };
  // The specification has a boolean. "true" in quotes comes from a service that gets this wrong.
  if (email_verified !== true) return { problem: "email_unverified" };
  return { verified };
};

/** RFC 6749 §2.3.1 encodes both halves as a form does, before joining them. */
const formEncode = (value: string) => new URLSearchParams([["", value]]).toString().slice(1);

export const makeAuthorizer = Effect.fn("Authorizer.make")(function* (
  signIn: Pick<OwnSignIn, "issuer" | "clientId">,
  secret: string | undefined,
) {
  const { issuer, clientId } = signIn;
  // On the client itself, as the reader of keys sends its requests later and from elsewhere.
  const http = HttpClient.transformResponse(yield* HttpClient.HttpClient, (response) =>
    response.pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    ),
  );
  const signature = yield* Effect.service(Signature.Signature).pipe(
    Effect.provide(Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))),
  );
  const scope = yield* Effect.scope;
  let keys: { readonly url: string; readonly jwks: Jwks.Jwks["Service"] } | undefined;

  /** One answer, bounded in time and size. It is never redirected, so a code goes nowhere else. */
  const ask = (what: string, request: HttpClientRequest.HttpClientRequest) =>
    http.execute(HttpClientRequest.acceptJson(request)).pipe(
      Effect.flatMap((response) =>
        Stream.runFoldEffect(
          response.stream,
          () => ({ text: "", size: 0, decoder: new TextDecoder() }),
          ({ text, size, decoder }, chunk) =>
            size + chunk.byteLength > MAX_RESPONSE_BYTES
              ? Effect.fail(unavailable(`${what} answered with too much.`))
              : Effect.succeed({
                  text: text + decoder.decode(chunk, { stream: true }),
                  size: size + chunk.byteLength,
                  decoder,
                }),
        ).pipe(
          Effect.map(({ text, decoder }) => ({
            status: response.status,
            body: Option.getOrUndefined(decodeJson(text + decoder.decode())),
          })),
        ),
      ),
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.catchTags({
        HttpClientError: () => Effect.fail(unavailable(`${what} could not be reached.`)),
        TimeoutError: () => Effect.fail(unavailable(`${what} took too long to answer.`)),
      }),
    );

  /** Reads what the service says about itself, and refuses one that this cannot work with. */
  const readDiscovery = Effect.fn("Authorizer.readDiscovery")(function* () {
    const url = `${issuer.replace(/\/$/u, "")}/.well-known/openid-configuration`;
    const { status, body } = yield* ask(url, HttpClientRequest.get(url));
    if (status !== 200) return yield* unavailable(`${url} answered with status ${status}.`);
    const value = Option.getOrUndefined(decodeDiscovery(body));
    if (value === undefined) {
      return yield* unavailable(`${url} does not describe an OpenID Connect service.`);
    }
    if (value.issuer !== issuer) {
      return yield* unavailable(
        `The service at ${issuer} calls itself ${printable(value.issuer.slice(0, 200))}. Use exactly that as its address if it is the right one.`,
      );
    }
    for (const name of ["authorization_endpoint", "token_endpoint", "jwks_uri"] as const) {
      if (!isSecureUrl(value[name])) {
        return yield* unavailable(`The ${name} of ${issuer} is not an https:// address.`);
      }
    }
    const methods = value.code_challenge_methods_supported;
    if (methods !== undefined && !methods.includes("S256")) {
      return yield* unavailable(`${issuer} does not support PKCE with S256.`);
    }
    if (secret !== undefined && secretMethod(value) === undefined) {
      return yield* unavailable(
        `${issuer} takes no client secret by client_secret_basic or client_secret_post.`,
      );
    }
    return value;
  });
  const discovered = yield* Cache.makeWith((_: "discovery") => readDiscovery(), {
    capacity: 1,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? DISCOVERY_TTL : DISCOVERY_FAILURE_TTL),
  });
  /** Everyone who asks at once shares one request, and what came of it is remembered. */
  const discover = () => Cache.get(discovered, "discovery");

  const secretMethod = ({
    token_endpoint_auth_methods_supported: methods = ["client_secret_basic"],
  }: typeof Discovery.Type) =>
    (["client_secret_basic", "client_secret_post"] as const).find((method) =>
      methods.includes(method),
    );

  const keysAt = Effect.fnUntraced(function* (url: string) {
    if (keys?.url === url) return keys.jwks;
    // No cooldown: every token asked about came from the service itself, not from a caller.
    const jwks = yield* Jwks.makeRemote({ url, cooldown: 0, timeout: REQUEST_TIMEOUT }).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.provideService(Scope.Scope, scope),
      Effect.mapError(() => unavailable(`The keys of ${issuer} could not be read.`)),
    );
    keys = { url, jwks };
    return jwks;
  });

  const verifyIdToken = Effect.fn("Authorizer.verifyIdToken")(function* (
    idToken: string,
    nonce: string,
    discovery: typeof Discovery.Type,
  ) {
    const { claims, registeredClaims } = yield* Jwt.verifyWithKeySet(IdClaims, idToken, {
      issuer,
      audience: clientId,
      algorithms: ASYMMETRIC,
      requiredClaims: ["iss", "sub", "aud", "exp", "iat"],
      clockTolerance: CLOCK_TOLERANCE_MS,
    }).pipe(
      Effect.provideService(Jwks.Jwks, yield* keysAt(discovery.jwks_uri)),
      Effect.provideService(Signature.Signature, signature),
      // A schema's own message would quote the claims.
      Effect.mapError((error) =>
        unavailable(
          error._tag === "JoseError"
            ? `The ID token was refused: ${error.message}`
            : "The ID token was refused: it lacks a sub or a nonce.",
        ),
      ),
    );
    const refuse = (why: string) => unavailable(`The ID token was refused: ${why}`);
    const { aud, exp = 0, iat = Infinity } = registeredClaims;
    if (Array.isArray(aud) && aud.length !== 1) return yield* refuse("it has several audiences.");
    if (claims.azp !== undefined && claims.azp !== clientId) {
      return yield* refuse("it was issued to another client.");
    }
    // The library only looks at this together with a maximum age.
    if (iat * 1000 > (yield* Clock.currentTimeMillis) + CLOCK_TOLERANCE_MS) {
      return yield* refuse("it was issued in the future. Check the clocks of both machines.");
    }
    if (claims.nonce !== nonce) return yield* refuse("it belongs to another sign-in.");
    return {
      issuer,
      subject: claims.sub,
      email: emailOf(claims),
      tokenEndsAt: Math.floor(exp * 1000),
    } satisfies Account;
  });

  const askForTokens = Effect.fnUntraced(function* (
    discovery: typeof Discovery.Type,
    input: { readonly code: string; readonly redirectUri: string; readonly verifier: string },
  ) {
    const method = secret === undefined ? undefined : secretMethod(discovery);
    const request = HttpClientRequest.post(discovery.token_endpoint).pipe(
      HttpClientRequest.bodyUrlParams({
        grant_type: "authorization_code",
        code: input.code,
        redirect_uri: input.redirectUri,
        code_verifier: input.verifier,
        ...(method === "client_secret_basic" ? {} : { client_id: clientId }),
        ...(method === "client_secret_post" && secret !== undefined
          ? { client_secret: secret }
          : {}),
      }),
      method === "client_secret_basic" && secret !== undefined
        ? HttpClientRequest.basicAuth(formEncode(clientId), formEncode(secret))
        : (self) => self,
    );
    const answer = yield* ask(`The token endpoint of ${issuer}`, request);
    const error = Option.getOrUndefined(decodeTokenError(answer.body))?.error;
    return {
      ...answer,
      error: error !== undefined && /^[a-z_]{1,64}$/u.test(error) ? error : undefined,
    };
  });

  return {
    discover,
    /** Whether it can sign people in at all, as far as it says itself. */
    check: Effect.fn("Authorizer.check")(function* () {
      const jwks = yield* keysAt((yield* discover()).jwks_uri);
      // Which kind of key it has is for its tokens to say. This only has to read them.
      yield* jwks.resolve({ algorithm: "RS256" }).pipe(
        Effect.catchIf(
          ({ reason }) => reason._tag !== "KeySetUnavailable",
          () => Effect.void,
        ),
        Effect.mapError(() => unavailable(`The keys of ${issuer} could not be read.`)),
      );
    }),
    /**
     * Asks with a code that nobody has whether the service knows this client. Services differ in
     * what they say to that, so only a clear no counts.
     */
    checkClient: Effect.fn("Authorizer.checkClient")(function* (redirectUri: string) {
      const { error } = yield* askForTokens(yield* discover(), {
        code: "z3-asks-whether-it-knows-this-client",
        redirectUri,
        verifier: "z3-asks-whether-it-knows-this-client-and-has-no-code",
      });
      if (error === "invalid_client" || error === "unauthorized_client") {
        return yield* unavailable(
          `${issuer} refuses the client ${clientId} (${error}). Check the client ID and ${
            secret === undefined ? "whether it needs a client secret" : "the client secret"
          }.`,
        );
      }
    }),
    /** Where to send someone. `challenge` is the S256 one of the verifier `redeem` gets. */
    authorizationUrl: Effect.fn("Authorizer.authorizationUrl")(function* (input: {
      readonly redirectUri: string;
      readonly state: string;
      readonly nonce: string;
      readonly challenge: string;
    }) {
      const url = new URL((yield* discover()).authorization_endpoint);
      const params = {
        response_type: "code",
        client_id: clientId,
        redirect_uri: input.redirectUri,
        scope: "openid email",
        state: input.state,
        nonce: input.nonce,
        code_challenge: input.challenge,
        code_challenge_method: "S256",
      };
      for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
      return url.href;
    }),
    /** Swaps a code for the account it stands for. The access token beside it is dropped. */
    redeem: Effect.fn("Authorizer.redeem")(function* (input: {
      readonly code: string;
      readonly redirectUri: string;
      readonly verifier: string;
      readonly nonce: string;
    }) {
      const discovery = yield* discover();
      const { status, body, error } = yield* askForTokens(discovery, input);
      if (status !== 200) {
        if (error === "invalid_grant") return yield* new SignInRefused({ reason: "expired" });
        return yield* unavailable(
          `The token endpoint of ${issuer} answered with status ${status}${
            error === undefined ? "" : ` (${error})`
          }.`,
        );
      }
      const tokens = Option.getOrUndefined(decodeTokens(body));
      if (tokens === undefined) {
        return yield* unavailable(`The token endpoint of ${issuer} sent no ID token.`);
      }
      return yield* verifyIdToken(tokens.id_token, input.nonce, discovery);
    }),
  };
});
export type Authorizer = Effect.Success<ReturnType<typeof makeAuthorizer>>;
