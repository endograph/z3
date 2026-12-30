# Email sign-in for a commons

Run the Worker separately from the relay. Key-only enrollment and open invitations work without it.

A server built with the [private beta values](#private-beta-gate) already trusts their Worker for email invitations, whatever the mode of the gate. It accepts proofs signed with either pinned key. There, only step 3 below concerns a server. Setting `T3CODE_EMAIL_ATTESTER_URL` and `T3CODE_EMAIL_ATTESTER_PUBLIC_KEY` replaces both built-in values. With only one of them, or a wrong one, the server does not start.

1. Copy [the Wrangler configuration](wrangler.email-attester.jsonc) into a private deployment configuration alongside the original. Give the Worker a dedicated HTTPS hostname. Protect the paths `/attest` and `/pass` with a single Cloudflare Access self-hosted application using One-Time PIN. Its only policy includes one Access group, which lists each address that may sign in. Access sends no mail to anybody else and shows them the same page. Leave `/keys`, `/renew` and `/reviewer` outside Access. Each host still enforces its own invitations. Enable seat expiration, HttpOnly and the Binding Cookie. Use a short Access session. Keep the hostname separate from the environments. Do not forward Access assertions to them.
2. Set `ACCESS_ISSUER` to the team origin without a trailing slash, `ACCESS_AUD` to this application's audience tag, and `ATTESTER_ORIGIN` to the Worker's HTTPS origin. Keep alternate routes disabled. The Worker checks the Access assertion header against the team JWKS on both requests.

   The Worker also reads the group itself, as an address can leave the list while its Access session lasts. Set `ACCESS_ACCOUNT_ID` and `ACCESS_GROUP_ID`, and store an API token as the secret `ACCESS_GROUP_TOKEN`. Give that token only the permission Access: Organizations, Identity Providers, and Groups Read. The group must hold nothing but literal addresses: with any other rule, any exclusion or requirement, or no address at all, the Worker cannot read the list and signs nobody in.

3. Start each server with its public origins, for example `t3 serve --public-url https://work.example.com,https://work.example.net` (or `T3CODE_PUBLIC_URL`). Include the scheme and any non-default port. A commons needs this on its first start and remembers it. Afterwards only the option replaces it, not the variable. `T3CODE_EMAIL_ORIGINS` takes the same list, is added to those origins and is not remembered. Without a trusted origin, email sign-in is disabled. Any environment may ask, as the person who signs in must be listed. The Worker ignores the `TARGETS` setting of earlier versions, so you can delete it. Each environment signs its attestation request (`req` query parameter, `t3-email-attest-request+jwt`) with its own persistent Ed25519 key (`EnvironmentSigningKey`), binding its `envId`, public key (`envKey`), `origin`, `callback`, `nonce`, `jkt`, and `device`. The Worker verifies the signature and allows `z3://attest` or same-origin `https://<origin>/pair` callbacks automatically (never open redirectors; plain HTTP hosts require an installed client for email sign-in). Optionally set `CALLBACKS` to a JSON array of extra trusted HTTPS return URLs ending in `/pair` if a hosted web client is used. For example, use `["https://app.example.com/pair"]`.
4. Generate 32 random bytes offline and encode them as unpadded base64url. Keep this value in a secret manager. Set it with `wrangler secret put ATTESTER_SEED --config <private-config>` and deploy with `wrangler deploy --config <private-config>`. Keep request bodies, cookies, redirect locations and tokens out of logs.
5. For servers whose build does not pin this Worker, pin the ML-DSA-65 public key on each server. Derive the expected SPKI from the same seed on a trusted machine. From the repository root with the seed in the process environment, run

   ```sh
   node --input-type=module -e 'import { memberPqcSigner } from "./packages/shared/src/memberPqc.ts"; import { createPublicKey } from "node:crypto"; const { spki } = memberPqcSigner(process.env.ATTESTER_SEED); console.log(createPublicKey({key: Buffer.from(spki), format:"der", type:"spki"}).export({format:"pem", type:"spki"}))'
   ```

   Set `T3CODE_EMAIL_ATTESTER_PUBLIC_KEY` to this public PEM (literal `\n` escapes also work) and `T3CODE_EMAIL_ATTESTER_URL` to the exact HTTPS issuer origin. Keep the seed off environment hosts. Restart the server. `GET /keys` publishes the base64url SPKI and a signed relay-format manifest. Verify against the out-of-band pin before trusting it. Rotation requires updating server pins. No online key lookup occurs during enrollment.

The Worker signs for 60 seconds after an explicit confirmation POST. Each proof names one environment (`aud`), its key thumbprint (`env_key`), `nonce`, and DPoP thumbprint (`cnf.jkt`). The host verifies all four and alone decides membership. A compromised attester can impersonate email identities, so require a device key too for sensitive environments.

Member keys default to ML-DSA-65. Node 26.15.0 WebCrypto generated, signed, exported, imported and verified both ML-DSA-65 and ML-DSA-87 in the protocol tests. Web clients use nonextractable origin keys and fall back to P-384 when ML-DSA is unavailable. Mobile clients keep an independent ML-DSA seed in secure storage. Source-built Electron protects its private key with safeStorage. The repackaged macOS client retains the stock preload and uses the protected origin key in its dedicated profile. Transport DPoP keys have a separate lifecycle.

## Private beta gate

While the beta is private, only listed people can use a commons. `/pass` signs an app or a commons page in the way `/attest` does and returns a pass, valid for 72 hours, with a renewal token. `/renew` reads the list again and returns a new pair. The Worker stores neither.

1. Generate 32 random bytes as in step 4 above and store them as the secret `RENEWAL_KEY`. Do not reuse the signing seed. Changing this key signs everybody out.
2. Generate a second signing seed as a spare and keep it offline. Derive its public PEM as in step 5.
3. Build the server and the apps with `T3CODE_BETA_PASS_ISSUER` set to the Worker's origin and `T3CODE_BETA_PASS_PUBLIC_KEYS` set to both public PEMs in one string, with literal `\n` for line breaks. Without these values a build has no gate.
4. For a store reviewer, generate a code of at least 24 random characters. Set `REVIEWER_CODE_HASH` to its SHA-256 as unpadded base64url and `REVIEWER_CODE_EXPIRES` to an ISO date. The code opens the app and no commons.
5. A page served by a commons can sign in only at an HTTPS origin given with `--public-url` or `T3CODE_EMAIL_ORIGINS`. Installed apps need no such setting.

A commons with these values enforces the gate. Start it with `t3 serve --beta-gate report` (or `T3CODE_BETA_GATE=report`) first to log who would be refused, and with `--beta-gate off` to turn the gate off. Personal environments have no gate.

To remove somebody, take their address out of the group. Their access ends within 72 hours. Removing them from a commons ends their access there at once.

To roll back, restart each commons with `--beta-gate off`, then deploy the previous Worker version. Restore its `TARGETS` setting if that version needs it. If the signing seed leaks, set `ATTESTER_SEED` to the spare: builds already pin its key. On a server that sets `T3CODE_EMAIL_ATTESTER_PUBLIC_KEY`, set it to the spare's public PEM too, or email invitations stop there. A new build must then drop the leaked key.

Do not enable request logging for this Worker. Its URLs, headers and bodies carry addresses and tokens.

## Upgrading

Set the trusted origins before upgrading. Deploy the Worker, hosts and clients together. Version 2 email proofs bind the sign-in to the environment key. Hosts reject older proofs and cannot accept email sign-ins without that key. Older clients cannot open bare `/join` invitations or complete the signed email flow. Keep a working owner session or recovery key available during rollout. Automatic enrollment requires current versions on both machines and the client.

## Before a wider release

Cloudflare Access suits one operator or organization. Before people outside that group rely on email sign-in, replace Access with the Worker emailing its own codes (or a public sign-in provider), with rate limits on how often codes are sent.
