# Email sign-in for a commons

Run the Worker separately from the relay. Key-only enrollment and open invitations work without it.

A server built with the [private beta values](#private-beta-gate) already trusts their Worker for email invitations. It asks for no pass, as only apps have the gate. It accepts proofs signed with either pinned key. There, only step 3 below concerns a server. To let a commons trust another service, set `T3CODE_EMAIL_ATTESTER_URL` and `T3CODE_EMAIL_ATTESTER_PUBLIC_KEY`. They replace both built-in values, and people join with any build of the app. With only one of them, or a wrong one, the server does not start.

1. Copy [the Wrangler configuration](wrangler.email-attester.jsonc) into a private deployment configuration alongside the original. Give the Worker a dedicated HTTPS hostname. Protect the paths `/authorize`, `/attest` and `/pass` with a single Cloudflare Access self-hosted application using One-Time PIN. Its only policy includes one Access group, which lists each address that may sign in. Access sends no mail to anybody else and shows them the same page. Leave `/.well-known/openid-configuration`, `/jwks`, `/token`, `/keys`, `/check`, `/renew` and `/reviewer` outside Access, and let no bot protection challenge them, as servers and apps call them. Each host still enforces its own invitations. Enable seat expiration, HttpOnly and the Binding Cookie. Use a short Access session. Keep the hostname separate from the environments. Do not forward Access assertions to them.
2. Set `ACCESS_ISSUER` to the team origin without a trailing slash, `ACCESS_AUD` to this application's audience tag, and `ATTESTER_ORIGIN` to the Worker's HTTPS origin. Keep alternate routes disabled. The Worker checks the Access assertion header against the team JWKS on both requests.

   The Worker also reads the group itself, as an address can leave the list while its Access session lasts. Set `ACCESS_ACCOUNT_ID` and `ACCESS_GROUP_ID`, and store an API token as the secret `ACCESS_GROUP_TOKEN`. Give that token only the permission Access: Organizations, Identity Providers, and Groups Read. The group must hold nothing but literal addresses: with any other rule, any exclusion or requirement, or no address at all, the Worker cannot read the list and signs nobody in.

3. Start each server with its public origins, for example `t3 serve --public-url https://work.example.com,https://work.example.net` (or `T3CODE_PUBLIC_URL`). Include the scheme and any non-default port. A commons needs this on its first start and remembers it. Afterwards only the option replaces it, not the variable. `T3CODE_EMAIL_ORIGINS` takes the same list, is added to those origins and is not remembered. Without a trusted origin, email sign-in is disabled. Any environment may ask, as the person who signs in must be listed. The Worker ignores the `TARGETS` setting of earlier versions, so you can delete it. Each environment signs its attestation request (`req` query parameter, `t3-email-attest-request+jwt`) with its own persistent Ed25519 key (`EnvironmentSigningKey`), binding its `envId`, public key (`envKey`), `origin`, `callback`, `nonce`, `jkt`, and `device`. The Worker verifies the signature and allows Z3 at `z3://attest` or same-origin `https://<origin>/pair` callbacks automatically (never open redirectors; plain HTTP hosts require an installed client for email sign-in). Optionally set `CALLBACKS` to a JSON array of extra trusted HTTPS return URLs ending in `/pair` if a hosted web client is used. For example, use `["https://app.example.com/pair"]`. The same setting [allows other apps](#allow-another-app).
4. Generate 32 random bytes offline and encode them as unpadded base64url. Keep this value in a secret manager. Set it with `wrangler secret put ATTESTER_SEED --config <private-config>` and deploy with `wrangler deploy --config <private-config>`. Keep request bodies, cookies, redirect locations and tokens out of logs.
5. For servers whose build does not pin this Worker, pin the ML-DSA-65 public key on each server. Derive the expected SPKI from the same seed on a trusted machine. From the repository root with the seed in the process environment, run

   ```sh
   node --input-type=module -e 'import { memberPqcSigner } from "./packages/shared/src/memberPqc.ts"; import { createPublicKey } from "node:crypto"; const { spki } = memberPqcSigner(process.env.ATTESTER_SEED); console.log(createPublicKey({key: Buffer.from(spki), format:"der", type:"spki"}).export({format:"pem", type:"spki"}))'
   ```

   Set `T3CODE_EMAIL_ATTESTER_PUBLIC_KEY` to this public PEM (literal `\n` escapes also work) and `T3CODE_EMAIL_ATTESTER_URL` to the exact HTTPS issuer origin. Keep the seed off environment hosts. Restart the server. To name your service, set `T3CODE_EMAIL_ATTESTER_NAME` on each server, for example to `Example Co`. Apps then say "Example Co asks you to confirm your email" before they open the browser. They always show the host of the service too, because any server can claim any name. The same name in the Worker's `SERVICE_NAME` replaces "Z3" and its mark on the pages people confirm on. The page of Cloudflare Access before them has its own name in the Access settings. `GET /keys` publishes the base64url SPKI and a signed relay-format manifest. Verify against the out-of-band pin before trusting it. Rotation requires updating server pins. No online key lookup occurs during enrollment.

The Worker signs for 60 seconds after an explicit confirmation POST. Each proof names one environment (`aud`), its key thumbprint (`env_key`), `nonce`, and DPoP thumbprint (`cnf.jkt`). The host verifies all four and alone decides membership. A compromised attester can impersonate email identities, so require a device key too for sensitive environments.

Member keys default to ML-DSA-65. Node 26.15.0 WebCrypto generated, signed, exported, imported and verified both ML-DSA-65 and ML-DSA-87 in the protocol tests. Web clients use nonextractable origin keys and fall back to P-384 when ML-DSA is unavailable. Mobile clients keep an independent ML-DSA seed in secure storage. Source-built Electron protects its private key with safeStorage. The repackaged macOS client retains the stock preload and uses the protected origin key in its dedicated profile. Transport DPoP keys have a separate lifecycle.

## OpenID Connect

The Worker is also an ordinary OpenID Connect provider. Its issuer is `ATTESTER_ORIGIN`. [The Worker for onz3.app](commons-addresses.md) signs people in with it. `/attest` and `/check` are the older protocol and go away once no server uses them.

Nobody registers a client. The client ID is a site's own HTTPS address, such as `https://work.example.com`, and the only return address is that plus `/sign-in`. Clients use the code flow with PKCE (`S256`) and send `state` and `nonce`. There is no client secret and no refresh token. Any other request gets a page and is never sent back. The person sees the address and their email, and confirms or cancels.

The ID token is valid for five minutes and always has `email` and `email_verified: true`. Its `sub` is `email:` and a hash of the address, so whoever has the mailbox is the person, also after someone else took it over. Nothing is stored: a code is sealed, holds all of this itself, and ends after a minute.

It needs two secrets. Without both, only these routes are unavailable. Each command makes a new value and stores it without showing it. Keep no copy, as a lost one is simply replaced.

```sh
node -e 'process.stdout.write(require("node:crypto").generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url"))' | wrangler secret put OIDC_SIGNING_KEY --config <private-config>
node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))' | wrangler secret put OIDC_CODE_KEY --config <private-config>
```

`OIDC_SIGNING_KEY` signs ID tokens and `OIDC_CODE_KEY` seals codes. With either, someone can sign in as anybody, so protect both alike. To replace one, run its command again. Clients read the new public key by themselves. A sign-in that is being finished at that moment fails and has to be started again, and nobody is signed out. After a leak, also look through the people and devices of each commons, because replacing the key ends no session that was opened with it.

To add this to a running setup:

1. Deploy the Worker. Nothing changes yet.
2. Add the path `/authorize` to the Access application that already protects `/attest`. Do not make a second application: it would have another audience tag, which the Worker refuses.
3. Store the two secrets.
4. Check that `/.well-known/openid-configuration` and `/jwks` answer `200` without a sign-in, and that `/authorize` asks for one. After it, that address alone shows "Access denied", because it names no site.
5. Only then switch over what signs in here, such as the Worker for onz3.app.

To undo it, first move those back. Then delete the two secrets or deploy the previous version of the Worker.

## Allow another app

An app [built under another name](../../z3/docs/patches.md#name-and-artwork) returns to its own link scheme. Servers accept `<scheme>://attest` from any app. The Worker accepts it only if `CALLBACKS` lists it, for example `["acme-desk://attest", "https://app.example.com/pair"]`. Z3 needs no entry. The same entry covers `/attest` and `/pass`.

List only apps whose makers you trust, and only web pages you run yourself. A link scheme does not prove which app answers it: a hostile app on the same device can claim it too. The scheme has to be 2 to 40 lowercase letters, digits or hyphens and start with a letter, with nothing after `attest`. Names that browsers or systems use, such as `https` or `mailto`, never work, even when listed: whoever sends someone a sign-in link must not get the result on a website.

Deploy the Worker with the entry first, then the servers, then the other app. Z3 apps work with older servers and Workers as before. The other app says so when a commons is too old to return to it. An older Worker shows a page that refuses the sign-in.

## Require a confirmed email

The owner of a commons can [ask everyone for an email](../../docs/user/share-with-people.md#require-a-confirmed-email) that this service lists. The commons then asks `POST /check` about each person every hour. Each email proof carries a sealed token for this, which only the Worker can read and which tells its holder nothing but whether that address is still listed. The Worker stores nothing and needs no Access session for it.

1. Generate 32 random bytes as in step 4 above and store them as the secret `RENEWAL_KEY`. Do not reuse the signing seed. Without it the setting cannot be turned on.
2. Deploy the Worker before anyone turns the setting on. `POST /check` with `{"token":"none"}` answers `401` and `{"error":"invalid_token"}` when it is ready.

Taking an address out of the group ends that person's access within about an hour. Files they had open stay readable for up to another hour, as with **Remove**, because the links to them are signed for that long. The Worker reads only that group, and keeps what it read for 30 seconds, so that nobody can use up the account's limit of Cloudflare API requests. If people sign in to Access with a company login, someone whose account is closed there can no longer confirm an email, but keeps their access until their address leaves the group too. If the Worker does not answer, or cannot read the group, everyone stays in for up to 72 hours after the last good answer. If you change `RENEWAL_KEY`, or move the servers to another service, everyone has to confirm their email again within 72 hours. They keep their place in the commons if the new service lists the same address.

## Private beta gate

While the beta is private, an installed app with these build values opens only after a sign-in. `/pass` signs the app in the way `/attest` does and returns a pass, valid for 72 hours, with a renewal token. `/renew` reads the list again and returns a new pair. The Worker stores neither.

1. Set `RENEWAL_KEY` as [above](#require-a-confirmed-email). Changing this key also signs everybody out of the apps.
2. Generate a second signing seed as a spare and keep it offline. Derive its public PEM as in step 5.
3. Build the server and the apps with `T3CODE_BETA_PASS_ISSUER` set to the Worker's origin and `T3CODE_BETA_PASS_PUBLIC_KEYS` set to both public PEMs in one string, with literal `\n` for line breaks. Without these values a build has no gate.
4. For a store reviewer, generate a code of at least 24 random characters. Set `REVIEWER_CODE_HASH` to its SHA-256 as unpadded base64url and `REVIEWER_CODE_EXPIRES` to an ISO date. The code opens the app and no commons.

Servers have no gate, so a commons decides alone who may join, and pages in a browser never ask for a pass. `t3 serve --beta-gate` and `T3CODE_BETA_GATE` from earlier builds are accepted and do nothing. Apps still show their pass to a commons on such a build, and `/pass` still signs its pages in.

To remove somebody from the beta, take their address out of the group. Their app closes within 72 hours. To end their access to a commons, remove them there, unless the commons [requires a confirmed email](#require-a-confirmed-email) from this service.

To roll back, deploy the previous Worker version. Restore its `TARGETS` setting if that version needs it. A version without `/check` counts as one that does not answer, so a commons that requires a confirmed email closes to everyone but its owner after 72 hours. If the signing seed leaks, set `ATTESTER_SEED` to the spare: builds already pin its key. On a server that sets `T3CODE_EMAIL_ATTESTER_PUBLIC_KEY`, set it to the spare's public PEM too, or email invitations stop there. A new build must then drop the leaked key.

Do not enable request logging for this Worker. Its URLs, headers and bodies carry addresses and tokens.

## Upgrading

To add [the confirmed email setting](#require-a-confirmed-email) to a running setup, deploy the Worker first, then the servers, then the apps. Each step works with the older parts. Older apps connect as before, but they neither warn about the setting nor let anyone confirm an email, so turn it on only after people have updated. A hosted web client of the new version no longer shows a beta pass, so first update every commons that still requires one.

To undo it, turn the setting off before you go back to an older server. Such a server does not know the setting, so it lets in everyone again whom the service had refused. Remove them in the commons first.

For an upgrade from version 1 email proofs, set the trusted origins first and deploy the Worker, hosts and clients together. Version 2 email proofs bind the sign-in to the environment key. Hosts reject older proofs and cannot accept email sign-ins without that key. Older clients cannot open bare `/join` invitations or complete the signed email flow. Keep a working owner session or recovery key available during rollout. Automatic enrollment requires current versions on both machines and the client.

## Before a wider release

Cloudflare Access suits one operator or organization. Before people outside that group rely on email sign-in, replace Access with the Worker emailing its own codes (or a public sign-in provider), with rate limits on how often codes are sent.
