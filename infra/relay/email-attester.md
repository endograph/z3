# Email sign-in for a commons

Run the Worker separately from the relay. Key-only enrollment and open invitations work without it.

1. Copy [the Wrangler configuration](wrangler.email-attester.jsonc) into a private deployment configuration alongside the original. Give the Worker a dedicated HTTPS hostname. Protect `/attest` with a single Cloudflare Access self-hosted application using One-Time PIN. Use an Include policy for Everyone or your organization domain and let each host enforce its own invitation list. Enable seat expiration, HttpOnly and the Binding Cookie. Use a short Access session. Keep the hostname separate from the environments. Do not forward Access assertions to them.
2. Set `ACCESS_ISSUER` to the team origin without a trailing slash, `ACCESS_AUD` to this application's audience tag, and `ATTESTER_ORIGIN` to the Worker's HTTPS origin. Keep alternate routes disabled. The Worker checks the Access assertion header against the team JWKS on both requests.
3. On each server set `T3CODE_EMAIL_ORIGINS` to its comma-separated public origins, for example `https://work.example.com,https://work.example.net`. Include the scheme and any non-default port. Without a trusted origin, email sign-in is disabled. The Worker needs no per-environment target list. Each environment signs its attestation request (`req` query parameter, `t3-email-attest-request+jwt`) with its own persistent Ed25519 key (`EnvironmentSigningKey`), binding its `envId`, public key (`envKey`), `origin`, `callback`, `nonce`, `jkt`, and `device`. The Worker verifies the signature and allows `z3://attest` or same-origin `https://<origin>/pair` callbacks automatically (never open redirectors; plain HTTP hosts require an installed client for email sign-in). Optionally set `CALLBACKS` to a JSON array of extra trusted HTTPS return URLs ending in `/pair` if a hosted web client is used. For example, use `["https://app.example.com/pair"]`.
4. Generate 32 random bytes offline and encode them as unpadded base64url. Keep this value in a secret manager. Set it with `wrangler secret put ATTESTER_SEED --config <private-config>` and deploy with `wrangler deploy --config <private-config>`. Keep request bodies, cookies, redirect locations and tokens out of logs.
5. Pin the ML-DSA-65 public key on each server. Derive the expected SPKI from the same seed on a trusted machine. From the repository root with the seed in the process environment, run

   ```sh
   node --input-type=module -e 'import { memberPqcSigner } from "./packages/shared/src/memberPqc.ts"; import { createPublicKey } from "node:crypto"; const { spki } = memberPqcSigner(process.env.ATTESTER_SEED); console.log(createPublicKey({key: Buffer.from(spki), format:"der", type:"spki"}).export({format:"pem", type:"spki"}))'
   ```

   Set `T3CODE_EMAIL_ATTESTER_PUBLIC_KEY` to this public PEM (literal `\n` escapes also work) and `T3CODE_EMAIL_ATTESTER_URL` to the exact HTTPS issuer origin. Keep the seed off environment hosts. Restart the server. `GET /keys` publishes the base64url SPKI and a signed relay-format manifest. Verify against the out-of-band pin before trusting it. Rotation requires updating server pins. No online key lookup occurs during enrollment.

The Worker signs for 60 seconds after an explicit confirmation POST. Each proof names one environment (`aud`), its key thumbprint (`env_key`), `nonce`, and DPoP thumbprint (`cnf.jkt`). The host verifies all four and alone decides membership. A compromised attester can impersonate email identities, so require a device key too for sensitive environments.

Member keys default to ML-DSA-65. Node 26.15.0 WebCrypto generated, signed, exported, imported and verified both ML-DSA-65 and ML-DSA-87 in the protocol tests. Web clients use nonextractable origin keys and fall back to P-384 when ML-DSA is unavailable. Mobile clients keep an independent ML-DSA seed in secure storage. Source-built Electron protects its private key with safeStorage. The repackaged macOS client retains the stock preload and uses the protected origin key in its dedicated profile. Transport DPoP keys have a separate lifecycle.

## Upgrading

Set the trusted origins before upgrading. Deploy the Worker, hosts and clients together. Version 2 email proofs bind the sign-in to the environment key. Hosts reject older proofs and cannot accept email sign-ins without that key. Older clients cannot open bare `/join` invitations or complete the signed email flow. Keep a working owner session or recovery key available during rollout. Automatic enrollment requires current versions on both machines and the client.

## Before a wider release

Cloudflare Access suits one operator or organization. Before people outside that group rely on email sign-in, replace Access with the Worker emailing its own codes (or a public sign-in provider), with rate limits on how often codes are sent.
