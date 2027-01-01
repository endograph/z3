# Email sign-in for a commons

This Worker tells a commons which email someone has, as an ordinary [OpenID Connect provider](#openid-connect). It can also [gate the apps](#private-beta-gate) during a private beta. Run it separately from the relay. Links and keys work without it.

A server built with the [private beta values](#private-beta-gate) uses their Worker by itself once it has an `https://` address. Any other server names this Worker as [a service of its own](../../docs/user/share-with-people.md#choose-how-people-sign-in), for example with `--sign-in https://auth.example.com --sign-in-with-links`. It needs no `--sign-in-client`.

1. Copy [the Wrangler configuration](wrangler.email-attester.jsonc) into a private deployment configuration alongside the original. Give the Worker a dedicated HTTPS hostname. Protect the paths `/authorize`, `/attest` and `/pass` with a single Cloudflare Access self-hosted application using One-Time PIN. Its only policy includes one Access group, which lists each address that may sign in. Access sends no mail to anybody else and shows them the same page. Leave `/.well-known/openid-configuration`, `/jwks`, `/token`, `/keys`, `/check`, `/renew` and `/reviewer` outside Access, and let no bot protection challenge them, as servers and apps call them. Each host still enforces its own invitations. Enable seat expiration, HttpOnly and the Binding Cookie. Use a short Access session. Keep the hostname separate from the environments. Do not forward Access assertions to them.
2. Set `ACCESS_ISSUER` to the team origin without a trailing slash, `ACCESS_AUD` to this application's audience tag, and `ATTESTER_ORIGIN` to the Worker's HTTPS origin. Keep alternate routes disabled. The Worker checks the Access assertion header against the team JWKS on both requests.

   The Worker also reads the group itself, as an address can leave the list while its Access session lasts. Set `ACCESS_ACCOUNT_ID` and `ACCESS_GROUP_ID`, and store an API token as the secret `ACCESS_GROUP_TOKEN`. Give that token only the permission Access: Organizations, Identity Providers, and Groups Read. The group must hold nothing but literal addresses: with any other rule, any exclusion or requirement, or no address at all, the Worker cannot read the list and signs nobody in.

3. Start each server with its public origins, for example `t3 serve --public-url https://work.example.com,https://work.example.net` (or `T3CODE_PUBLIC_URL`). A commons needs this on its first start and remembers it. Afterwards only the option replaces it, not the variable. Without an `https://` origin, email sign-in is off. Nothing has to be registered here, as [the address is the client ID](#openid-connect).
4. Generate 32 random bytes offline and encode them as unpadded base64url. Keep this value in a secret manager. Set it with `wrangler secret put ATTESTER_SEED --config <private-config>` and deploy with `wrangler deploy --config <private-config>`. Keep request bodies, cookies, redirect locations and tokens out of logs. Keep the seed off the machines of the servers.
5. Store the [two secrets for OpenID Connect](#openid-connect).

To name your service, set `SERVICE_NAME`. It replaces "Z3" and its mark on the pages people confirm on. The page of Cloudflare Access before them has its own name in the Access settings. Apps show only the host of the service before they open it.

Each commons alone decides who belongs to it. But whoever controls this Worker can sign in with any email, so require a device key too where that matters.

Member keys default to ML-DSA-65. Node 26.15.0 WebCrypto generated, signed, exported, imported and verified both ML-DSA-65 and ML-DSA-87 in the protocol tests. Web clients use nonextractable origin keys and fall back to P-384 when ML-DSA is unavailable. Mobile clients keep an independent ML-DSA seed in secure storage. Source-built Electron protects its private key with safeStorage. The repackaged macOS client retains the stock preload and uses the protected origin key in its dedicated profile. Transport DPoP keys have a separate lifecycle.

## OpenID Connect

The issuer is `ATTESTER_ORIGIN`. [The Worker for onz3.app](commons-addresses.md) signs people in with it. `/attest` and `/check` are the older protocol and go away once no [older server](#upgrading) uses them.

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

An app [built under another name](../../z3/docs/patches.md#name-and-artwork) returns to its own link scheme. Signing in to a commons needs nothing for that, because the commons sends the person back to the app itself. Only the [private beta gate](#private-beta-gate) does: for `/pass` the Worker has to list the app in `CALLBACKS`, a JSON array such as `["acme-desk://attest"]`. Z3 needs no entry.

List only apps whose makers you trust. A link scheme does not prove which app answers it: a hostile app on the same device can claim it too. The scheme has to be 2 to 40 lowercase letters, digits or hyphens and start with a letter, with nothing after `attest`. Names that browsers or systems use, such as `https` or `mailto`, never work, even when listed: whoever sends someone a sign-in link must not get the result on a website.

Deploy the Worker with the entry before the other app.

## Private beta gate

While the beta is private, an installed app with these build values opens only after a sign-in. `/pass` has the person confirm their email and returns a pass to the app, valid for 72 hours, with a renewal token. `/renew` reads the list again and returns a new pair. The Worker stores neither.

1. Generate 32 random bytes as in step 4 above and store them as the secret `RENEWAL_KEY`. Do not reuse the signing seed. Changing this key later signs everybody out of the apps.
2. Generate a second signing seed as a spare and keep it offline. Derive the public key of each seed on a trusted machine. From the repository root with the seed in the process environment, run

   ```sh
   node --input-type=module -e 'import { memberPqcSigner } from "./packages/shared/src/memberPqc.ts"; import { createPublicKey } from "node:crypto"; const { spki } = memberPqcSigner(process.env.ATTESTER_SEED); console.log(createPublicKey({key: Buffer.from(spki), format:"der", type:"spki"}).export({format:"pem", type:"spki"}))'
   ```

3. Build the server and the apps with `T3CODE_BETA_PASS_ISSUER` set to the Worker's origin and `T3CODE_BETA_PASS_PUBLIC_KEYS` set to both public PEMs in one string, with literal `\n` for line breaks. Without these values a build has no gate.
4. For a store reviewer, generate a code of at least 24 random characters. Set `REVIEWER_CODE_HASH` to its SHA-256 as unpadded base64url and `REVIEWER_CODE_EXPIRES` to an ISO date. The code opens the app and no commons.

Servers have no gate, so a commons decides alone who may join, and pages in a browser never ask for a pass. `t3 serve --beta-gate` and `T3CODE_BETA_GATE` from earlier builds are accepted and do nothing. Apps still show their pass to a commons on such a build, and `/pass` still signs its pages in.

The Worker reads only the Access group, and keeps what it read for 30 seconds, so that nobody can use up the account's limit of Cloudflare API requests.

To remove somebody from the beta, take their address out of the group. Their app closes within 72 hours, and they can no longer sign in to a commons. Where they are signed in, they stay so until you remove them there, or until their sign-in ends if [signing in is the only way in](../../docs/user/share-with-people.md#choose-how-people-sign-in).

To roll back, deploy the previous Worker version. A version without `/authorize` signs nobody in to a commons, and whoever is in stays in. If the signing seed leaks, set `ATTESTER_SEED` to the spare: builds already pin its key. A new build must then drop the leaked key.

Do not enable request logging for this Worker. Its URLs, headers and bodies carry addresses and tokens.

## Upgrading

Servers from before OpenID Connect use `/attest` and `/check` with signed email proofs. Current servers and apps know neither.

1. Set up [OpenID Connect](#openid-connect) in the running Worker. Older servers go on as before.
2. Update the servers and the apps on the same day. [What changes for people](../../docs/user/share-with-people.md#update-from-an-earlier-version) is in the user guide. A server that trusted another service with `T3CODE_EMAIL_ATTESTER_URL` has to choose one again.
3. Leave `RENEWAL_KEY`, `ATTESTER_SEED` and the Access path `/attest` as they are while an older server is left. The gate needs the first two in any case.

## Before a wider release

Cloudflare Access suits one operator or organization. Before people outside that group rely on email sign-in, replace Access with the Worker emailing its own codes (or a public sign-in provider), with rate limits on how often codes are sent.
