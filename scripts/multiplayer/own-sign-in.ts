// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-fetch -- A lab script drives real processes and sockets.
/**
 * A commons and a fake sign-in service, over HTTPS on localhost at three ports from --port:
 *   node scripts/multiplayer/own-sign-in.ts [--port 4330] [--lasts 7d | --with-links] [--check]
 * With --with-links the fake behaves like Z3's service. --check signs in and exits 1 on a failure.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import type * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeUtil from "node:util";

import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import { SIGN_IN_CALLBACK } from "@t3tools/shared/signInCallback";

import { makeDpopKey } from "../../apps/server/src/auth/dpop.testkit.ts";
import { makeFakeAuthorizer } from "../../apps/server/src/multiplayer/fakeAuthorizer.testkit.ts";
import { until } from "./lab.ts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    port: { type: "string", default: "4330" },
    lasts: { type: "string", default: "7d" },
    "with-links": { type: "boolean", default: false },
    check: { type: "boolean", default: false },
  },
});
const port = Number(options.port);
const withLinks = options["with-links"];
const commons = `https://localhost:${port + 1}`;
const service = makeFakeAuthorizer({
  issuer: `https://localhost:${port + 2}`,
  ...(withLinks ? {} : { clientId: "commons" }),
  now: Date.now,
});

const REPO = NodePath.resolve(import.meta.dirname, "../..");
const dir = "/tmp/z3-own-sign-in";
NodeFS.rmSync(dir, { recursive: true, force: true });
NodeFS.mkdirSync(NodePath.join(dir, "home"), { recursive: true });
const certFile = NodePath.join(dir, "cert.pem");
const keyFile = NodePath.join(dir, "key.pem");
NodeChildProcess.execFileSync(
  "openssl",
  "req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=localhost -addext subjectAltName=DNS:localhost"
    .split(" ")
    .concat("-keyout", keyFile, "-out", certFile),
  { stdio: "ignore" },
);
const tls = { key: NodeFS.readFileSync(keyFile), cert: NodeFS.readFileSync(certFile) };

/** At Z3's service the email is the account. */
const signInAs = (email: string) => {
  service.account = {
    ...(withLinks ? {} : { sub: `account of ${email}` }),
    email,
    email_verified: true,
  };
};

/** Asks who to be, which the real service would find out. */
const signInPage = (query: URLSearchParams) => {
  const kept = [...query].map(
    ([name, value]) =>
      `<input type="hidden" name="${name}" value="${value.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}">`,
  );
  return `<!doctype html><meta name="viewport" content="width=device-width"><title>Fake sign-in</title>
<body style="font-family: system-ui; margin: 15vh auto; max-width: 24rem"><h1>Fake sign-in</h1>
<form>${kept.join("")}<input name="email" value="owner@example.com" aria-label="Email">
<button>Sign in</button> <button name="deny" value="1">Refuse</button></form>`;
};
const authorizer = NodeHttps.createServer(tls, (request, response) => {
  void (async () => {
    const url = new URL(request.url ?? "/", service.issuer);
    const email = url.searchParams.get("email");
    if (url.pathname === "/authorize") {
      if (email === null) {
        response.setHeader("content-type", "text/html").end(signInPage(url.searchParams));
        return;
      }
      if (url.searchParams.has("deny")) {
        const back = new URL(url.searchParams.get("redirect_uri") ?? commons);
        back.searchParams.set("error", "access_denied");
        back.searchParams.set("state", url.searchParams.get("state") ?? "");
        response.writeHead(302, { location: back.href }).end();
        return;
      }
      signInAs(email);
    }
    const body =
      request.method === "POST"
        ? await new Response(NodeStream.Readable.toWeb(request) as ReadableStream).text()
        : undefined;
    const answer = await service.fetch(
      new Request(url, {
        method: request.method ?? "GET",
        headers: request.headers as Record<string, string>,
        ...(body === undefined ? {} : { body }),
      }),
    );
    response.writeHead(answer.status, Object.fromEntries(answer.headers));
    response.end(await answer.text());
  })().catch((error: unknown) => response.writeHead(500).end(String(error)));
});

/** Stands in for the HTTPS address in front of a real commons, WebSockets included. */
const forward = (request: NodeHttp.IncomingMessage) =>
  NodeHttp.request({
    host: "127.0.0.1",
    port,
    method: request.method,
    path: request.url,
    headers: { ...request.headers, "x-forwarded-proto": "https" },
  });
const proxy = NodeHttps.createServer(tls, (request, response) => {
  const onward = forward(request);
  onward.on("response", (answer) => {
    response.writeHead(answer.statusCode ?? 502, answer.headers);
    answer.pipe(response);
  });
  onward.on("error", () => response.destroy());
  request.pipe(onward);
});
proxy.on("upgrade", (request: NodeHttp.IncomingMessage, socket: NodeNet.Socket) => {
  const onward = forward(request);
  onward.on("upgrade", (answer, inner) => {
    const headers = answer.rawHeaders.flatMap((name, index, all) =>
      index % 2 === 0 ? [`${name}: ${all[index + 1]}`] : [],
    );
    socket.write(`HTTP/1.1 101 Switching Protocols\r\n${headers.join("\r\n")}\r\n\r\n`);
    inner.pipe(socket);
    socket.pipe(inner);
    inner.on("error", () => socket.destroy());
    socket.on("error", () => inner.destroy());
  });
  onward.on("response", (answer) => {
    socket.end(`HTTP/1.1 ${answer.statusCode} Refused\r\nconnection: close\r\n\r\n`);
    answer.resume();
  });
  onward.on("error", () => socket.destroy());
  onward.end();
});
authorizer.listen(port + 2, "127.0.0.1");
proxy.listen(port + 1, "127.0.0.1");

const { PATH, USER, LANG, SHELL } = process.env;
const env = {
  PATH,
  USER,
  LANG,
  SHELL,
  HOME: NodePath.join(dir, "home"),
  T3CODE_DEV_SEED: "0",
  T3CODE_TELEMETRY_ENABLED: "0",
  NODE_EXTRA_CA_CERTS: certFile,
  ...(withLinks ? { T3CODE_BETA_PASS_ISSUER: service.issuer } : {}),
};
const command = (...args: ReadonlyArray<string>) => [
  "apps/server/src/bin.ts",
  ...args,
  "--base-dir",
  NodePath.join(dir, "t3"),
];
const logFile = NodePath.join(dir, "server.log");
let server: NodeChildProcess.ChildProcess | undefined;
async function start(...flags: ReadonlyArray<string>) {
  const out = NodeFS.openSync(logFile, "a");
  server = NodeChildProcess.spawn(
    process.execPath,
    command("serve", "--host", "127.0.0.1", "--port", String(port), "--commons", ...flags),
    { cwd: REPO, env, stdio: ["ignore", out, out] },
  );
  await until("the server", async () => {
    if (server?.exitCode !== null) throw new Error(NodeFS.readFileSync(logFile, "utf8"));
    return fetch(`http://127.0.0.1:${port}/.well-known/t3/environment`).then(
      (response) => response.ok,
      () => false,
    );
  });
}
async function stop() {
  server?.kill("SIGTERM");
  await until("the server to stop", () => server === undefined || server.exitCode !== null);
}

await start(
  `--public-url=${commons}`,
  ...(withLinks
    ? []
    : [
        `--sign-in=${service.issuer}`,
        "--sign-in-client=commons",
        `--sign-in-lasts=${options.lasts}`,
      ]),
  "--owner=email:owner@example.com",
  "--allow=Alice=email:alice@example.com",
);

if (options.check) {
  await check().finally(stop);
  authorizer.close();
  proxy.close();
} else {
  console.log(`
Commons:  ${commons}/join
Sign in as owner@example.com, who owns it, or alice@example.com. Anyone else is not invited.

Browsers warn about the certificate at both addresses, so also open ${service.issuer} once.
For an app or a script, trust ${certFile}
Recovery: HOME=${env.HOME} node ${command("pair").join(" ")}
Server log: ${logFile}
Ctrl+C stops it.`);
  let stopping = false;
  process.on("SIGINT", () => (stopping = true));
  process.on("SIGTERM", () => (stopping = true));
  await until("Ctrl+C", () => stopping, 24 * 60 * 60);
  await stop();
  process.exit(0);
}

async function check() {
  let failures = 0;
  const expect = (what: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures += 1;
    console.log(`${ok ? "PASS" : "FAIL"}  ${what}${ok ? "" : ` ${JSON.stringify(detail)}`}`);
  };
  /** Over the proxy, without this process having to trust its certificate. */
  const ask = (method: string, path: string, headers: Record<string, string>, body?: string) =>
    new Promise<{ status: number; location: string | undefined; text: string }>(
      (resolve, reject) => {
        const url = new URL(path, commons);
        const request = NodeHttps.request(url, { method, headers, ca: tls.cert }, (response) => {
          let text = "";
          response.on("data", (chunk) => (text += String(chunk)));
          response.on("end", () =>
            resolve({
              status: response.statusCode ?? 0,
              location: response.headers.location,
              text,
            }),
          );
        });
        request.on("error", reject);
        request.end(body);
      },
    );
  const proof = (key: ReturnType<typeof makeDpopKey>, method: string, path: string, token = "") =>
    key.sign({ method, url: commons + path, token, iat: Math.floor(Date.now() / 1000) });
  const post = async (key: ReturnType<typeof makeDpopKey>, path: string, body: unknown) => {
    const headers = { "content-type": "application/json", dpop: proof(key, "POST", path) };
    return JSON.parse((await ask("POST", path, headers, JSON.stringify(body))).text);
  };
  const exchange = async (key: ReturnType<typeof makeDpopKey>, token: string, type: string) => {
    const path = "/oauth/token";
    const form = new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: token,
      subject_token_type: type,
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
    });
    const headers = {
      "content-type": "application/x-www-form-urlencoded",
      dpop: proof(key, "POST", path),
    };
    const answer = await ask("POST", path, headers, form.toString());
    return { status: answer.status, ...JSON.parse(answer.text) };
  };
  const PAIRING = "urn:t3:params:oauth:token-type:environment-bootstrap";
  const ACCESS = "urn:ietf:params:oauth:token-type:access_token";
  const signIn = async (key: ReturnType<typeof makeDpopKey>, email: string) => {
    const start = await post(key, "/api/auth/member/sign-in/start", { callback: SIGN_IN_CALLBACK });
    signInAs(email);
    const answer = await service.fetch(new Request(start.url));
    const back = await ask("GET", answer.headers.get("location") ?? "", {});
    const returned = new URL(back.location ?? "");
    const params = new URLSearchParams(returned.hash.slice(1));
    expect("the return names the key that asked", params.get("key") === key.thumbprint);
    const code = params.get("code") ?? "";
    return post(key, "/api/auth/member/sign-in/finish", { code, state: start.state });
  };
  /** Whether a WebSocket opens, through the same proxy. */
  const connects = async (key: ReturnType<typeof makeDpopKey>, token: string) => {
    const path = "/api/auth/websocket-ticket";
    const headers = { authorization: `DPoP ${token}`, dpop: proof(key, "POST", path, token) };
    const { ticket } = JSON.parse((await ask("POST", path, headers)).text);
    const query = new URLSearchParams({
      orchestrationProtocol: String(ORCHESTRATION_PROTOCOL_VERSION),
      wsTicket: ticket,
      dpop: proof(key, "GET", "/ws", ticket),
    });
    return new Promise<boolean>((resolve) => {
      const upgrade = {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
      };
      NodeHttps.get(`${commons}/ws?${query}`, { headers: upgrade, ca: tls.cert })
        .on("upgrade", (_response, socket) => {
          socket.destroy();
          resolve(true);
        })
        .on("response", () => resolve(false))
        .on("error", () => resolve(false));
    });
  };
  const isIn = async (key: ReturnType<typeof makeDpopKey>, token: string) => {
    const path = "/api/auth/session";
    const headers = { authorization: `DPoP ${token}`, dpop: proof(key, "GET", path, token) };
    return JSON.parse((await ask("GET", path, headers)).text).authenticated === true;
  };

  const descriptor = JSON.parse((await ask("GET", "/.well-known/t3/environment", {})).text);
  expect("the commons says that people can sign in", descriptor.emailSignIn === true, descriptor);
  expect(
    "it says whether that is the only way in",
    descriptor.ownSignIn === (withLinks ? undefined : true),
    descriptor,
  );
  const key = makeDpopKey();
  const person = await signIn(key, "owner@example.com");
  expect("the owner is let in", person.memberId === "owner", person);
  const token = await exchange(key, person.pairingCredential, PAIRING);
  expect(
    withLinks ? "the device stays until it is signed out" : "the device gets a fixed end",
    withLinks ? token.session_expires_in === undefined : token.session_expires_in > 0,
    token,
  );
  expect("the token works", await isIn(key, token.access_token));
  expect("a WebSocket opens", await connects(key, token.access_token));
  const stranger = await signIn(makeDpopKey(), "eve@example.com");
  expect("someone who is not invited is refused", stranger.reason === "not_invited", stranger);

  const pair = () =>
    NodeChildProcess.execFileSync(process.execPath, command("pair"), {
      cwd: REPO,
      env,
      encoding: "utf8",
    });
  const recovery = /#token=([A-Z2-9]+)/u.exec(pair())?.[1] ?? "";
  const recovered = await exchange(makeDpopKey(), recovery, PAIRING);
  expect(
    withLinks ? "t3 pair lets the owner in" : "t3 pair lets the owner in for a day",
    recovered.status === 200 && (withLinks || recovered.session_expires_in <= 86400),
    recovered,
  );

  await stop();
  service.isDown = true;
  await start();
  expect("a restart needs no options and no service", await isIn(key, token.access_token));
  const renewed = await exchange(key, token.access_token, ACCESS);
  expect("the device renews its token", renewed.status === 200, renewed);
  expect(
    "the end stays where it was",
    withLinks || renewed.session_expires_in <= token.session_expires_in,
    renewed,
  );
  const out = await post(makeDpopKey(), "/api/auth/member/sign-in/start", {
    callback: SIGN_IN_CALLBACK,
  });
  expect("a sign-in says that the service is out", out.reason === "unavailable", out);
  if (withLinks) {
    service.isDown = false;
    await stop();
    const close = command("commons-sign-in", "--lasts", options.lasts, "--confirm");
    // Not in the foreground, as it asks the service that runs here.
    await NodeUtil.promisify(NodeChildProcess.execFile)(process.execPath, close, {
      cwd: REPO,
      env,
    });
    await start();
    expect("closing the commons signs everyone out", !(await isIn(key, token.access_token)));
    const again = await signIn(key, "owner@example.com");
    const closed = await exchange(key, again.pairingCredential, PAIRING);
    expect("the owner signs in again, with a fixed end", closed.session_expires_in > 0, closed);
  }
  const log = NodeFS.readFileSync(logFile, "utf8");
  // An ordinary commons prints one at a start without --owner.
  expect("the server printed no pairing link", withLinks || !log.includes("#token="));
  expect(
    "the log names nobody and holds no secret",
    ![/@example\.com/u, /code=/u, /state=/u].some((secret) => secret.test(log)),
  );
  process.exitCode = failures > 0 ? 1 : 0;
}
