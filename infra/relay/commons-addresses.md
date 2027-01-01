# Addresses for commons

A Worker at `https://onz3.app` gives a [commons](../../docs/user/share-with-people.md#get-an-address-below-onz3app) a public address such as `https://quiet-otter-482.onz3.app`. It runs apart from the relay and from [email sign-in](email-attester.md), and T3 Connect plays no part in it.

Each address is one Cloudflare Tunnel and one DNS record. The traffic goes from Cloudflare straight to the commons and never through the Worker, so addresses keep working while the Worker is down. The Worker only creates, renews and answers for them.

## How a commons gets one

1. The commons signs a claim with its environment key (`POST /claims`) and prints the link and code it gets back.
2. Someone opens the link and signs in with their email. For this the Worker is an ordinary [OpenID Connect client](email-attester.md#openid-connect) of the sign-in service, with the client ID `https://onz3.app` and the return address `https://onz3.app/sign-in`.
3. It reserves a name, creates the tunnel and the record, and marks the claim approved.
4. The commons polls with the same key and the id of its claim, and receives its address and the token of its own tunnel. Our Cloudflare API token stays in the Worker.

A claim from an environment that already has an address renews it: the name stays, the token is replaced, and the old one stops working. Only the email that got the address can do this. Earlier claims end then.

What must stay true:

- **A name is never used twice.** Members' browsers and sign-ins trust the origin. Rows in `addresses` are never deleted.
- **A sign-in counts only here and only in the browser that opened the claim.** Any site can be a client of the sign-in service and collect ID tokens from people. The check of `aud` is what makes those worthless here. State, nonce and verifier come from the secret in the browser's cookie, and the state is compared before the code is used.
- **The key of a commons does not prove who asks.** Everyone there can copy it. Approval by the right person and knowledge of the claim's id must both stay necessary for a token.
- **Addresses are the same site as `onz3.app`.** The Worker compares `Origin` on every form and uses only `__Host-` cookies.
- **Whoever holds the Cloudflare account can redirect or read any address.** Protect the account accordingly.

## Deploy

1. Copy [the Wrangler configuration](wrangler.commons-addresses.jsonc) into a private one beside it and fill in the values. `ATTESTER_ORIGIN` is the address of the sign-in service, which needs [its OpenID Connect secrets](email-attester.md#openid-connect) first. Route the Worker to the apex only, as a custom domain. Never add a wildcard route or record.
2. Create the D1 database and apply `migrations/commons-addresses` with `wrangler d1 migrations apply`.
3. Store the secret `CLOUDFLARE_API_TOKEN` with `wrangler secret put`. It may edit Cloudflare Tunnels in the account and DNS in this one zone, nothing else.
4. In the zone, turn on "Always Use HTTPS" and HSTS. Turn off Browser Integrity Check, every bot feature, email obfuscation and all other rewriting of HTML. Cloudflare adds its Web Analytics script to every page by itself, even while the zone's own setting says off: under Web Analytics, set the site to Disable, and check that no page of a commons loads `cloudflareinsights.com`. All this matters because members trust these pages, and apps, linked servers and agents are not browsers, so a challenge page breaks them. Make sure that mail to `ABUSE_EMAIL` arrives.
5. Keep request logging off. Requests carry emails and tokens.

To update a Worker from before OpenID Connect, set up [the sign-in service](email-attester.md#openid-connect) first. Then remove `ATTESTER_PUBLIC_KEY` and `ATTESTER_SPARE_PUBLIC_KEY` from the configuration, add the compatibility flag from the template and deploy. Whoever is approving an address at that moment opens the link from the machine again. Existing addresses and their owners stay. To undo it, run `wrangler rollback`, for which the sign-in service must still have `/attest`. Delete the secret `REQUEST_KEY` once you no longer want to go back.

To let somebody have more addresses than `MAX_PER_PERSON`, use `limit` below. A free zone holds 200 DNS records and a free account 1,000 tunnels.

## Turn an address off

After a report of abuse, or for a commons that is gone, run this in `infra/relay` with `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_API_TOKEN` (tunnels, DNS and D1), `ADDRESSES_DATABASE_ID` and `ADDRESSES_HOST` (such as `onz3.app`) set:

```sh
node scripts/commons-addresses.ts list
node scripts/commons-addresses.ts off quiet-otter-482
node scripts/commons-addresses.ts limit sam@example.com 0
```

`off` is final: the commons cannot renew the address or get another one. Its owner can still get one for another machine, which is right for a machine that is gone. After abuse, set their limit to 0 too.
