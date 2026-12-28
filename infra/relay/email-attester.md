# Email sign-in for a commons

Run the Worker separately from the relay. Key-only enrollment and open invitations work without it.

1. Copy [the Wrangler configuration](wrangler.email-attester.jsonc) into a private deployment configuration alongside the original. Give the Worker a dedicated HTTPS hostname. Protect `/attest` with a single Cloudflare Access self-hosted application using One-Time PIN. Use an Include policy for Everyone or your organization domain and let each host enforce its own invitation list. Enable seat expiration, HttpOnly and the Binding Cookie. Use a short Access session. Keep the hostname separate from the environments. Do not forward Access assertions to them.
2. Set `ACCESS_ISSUER` to the team origin without a trailing slash, `ACCESS_AUD` to this application's audience tag, and `ATTESTER_ORIGIN` to the Worker's HTTPS origin. Keep alternate routes disabled. The Worker checks the Access assertion header against the team JWKS on both requests.
3. Set `TARGETS` to a JSON object mapping each environment ID to its origin, or to an array of exact origins when it is reached at more than one address. An invitation link carries the address the inviter's app uses, so list each one people are invited from. The confirmation page checks this mapping before showing the target. A return URL on a listed origin only works for a sign-in at that same origin. Update it when bringing up an ephemeral host. Set `CALLBACKS` to a JSON array of exact trusted return URLs. Include each self-hosted web origin with `/pair`, the hosted web client's `/pair` if used, and `z3://attest` for installed apps. Never allow open redirectors. Plain HTTP hosts require an installed client for email sign-in.
4. Generate 32 random bytes offline and encode them as unpadded base64url. Keep this value in a secret manager. Set it with `wrangler secret put ATTESTER_SEED --config <private-config>` and deploy with `wrangler deploy --config <private-config>`. Keep request bodies, cookies, redirect locations and tokens out of logs.
5. Pin the ML-DSA-65 public key on each server. Derive the expected SPKI from the same seed on a trusted machine. From the repository root with the seed in the process environment, run

   ```sh
   node --input-type=module -e 'import { memberPqcSigner } from "./packages/shared/src/memberPqc.ts"; import { createPublicKey } from "node:crypto"; const { spki } = memberPqcSigner(process.env.ATTESTER_SEED); console.log(createPublicKey({key: Buffer.from(spki), format:"der", type:"spki"}).export({format:"pem", type:"spki"}))'
   ```

   Set `T3CODE_EMAIL_ATTESTER_PUBLIC_KEY` to this public PEM (literal `\n` escapes also work) and `T3CODE_EMAIL_ATTESTER_URL` to the exact HTTPS issuer origin. Keep the seed off environment hosts. Restart the server. `GET /keys` publishes the base64url SPKI and a signed relay-format manifest. Verify against the out-of-band pin before trusting it. Rotation requires updating server pins. No online key lookup occurs during enrollment.

The Worker signs for 60 seconds after an explicit confirmation POST. Each proof names one environment, nonce and DPoP thumbprint. The host alone decides membership. A compromised attester can impersonate email identities, so require a device key too for sensitive environments.

Member keys default to ML-DSA-65. Node 26.15.0 WebCrypto generated, signed, exported, imported and verified both ML-DSA-65 and ML-DSA-87 in the protocol tests. Web clients use nonextractable origin keys and fall back to P-384 when ML-DSA is unavailable. Mobile clients keep an independent ML-DSA seed in secure storage. Source-built Electron protects its private key with safeStorage. The repackaged macOS client retains the stock preload and uses the protected origin key in its dedicated profile. Transport DPoP keys have a separate lifecycle.

## Before a wider release

The fixed `TARGETS` and `CALLBACKS` lists and Cloudflare Access suit one operator with a few known machines. They are a proof of concept, and both are to be replaced before people outside that group rely on email sign-in:

- **Requests signed by the machine replace the lists.** Each environment gets its own key pair, and that key is its identity. It signs the origin, return URL, nonce and device thumbprint of a request, and the Worker checks the signature instead of a list. A proof then names the environment's key, and an invitation link carries that key. The return URL has to stay inside the signed request: without that, someone could start a sign-in with their own device key, have another person confirm it, and collect the proof.
- **The Worker emails its own codes**, or uses a public sign-in provider, instead of Access, with limits on how often codes are sent.

The change needs a security review of its own.
