---
name: github-commons
description: Provision or repair GitHub push and pull for a self-hosted Commons using a private GitHub App owned by its organization. Use for Commons onboarding and credential renewal.
---

## Scope

Default to one private GitHub App per GitHub organization, shared by its trusted Commons. Honor a request for a dedicated app per Commons. Confirm the organization, repositories, host and service user from the request and remotes. Each organization needs its own private app.

If this Commons also has its own github-commons skill, follow that one: it holds local decisions. To change this skill for one Commons, install an edited copy there. Z3 replaces this file when it updates.

## Choose an app before registering

1. Check the organization's registered apps and installations, local app metadata and the owner's instructions. Match by owner and app ID or slug. If you cannot inspect registrations, ask the owner to identify any existing app before creating one.
2. Reuse the designated app and installation. If the app exists without an installation, skip to installation. If local credentials are missing, use the organization's approved signer or have the owner provision a distinct [app key](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/managing-private-keys-for-github-apps) for this host. Record its fingerprint and host. Never copy another Commons' key or send private keys through chat.
3. Every app key can mint tokens for the full installation. A helper's repository filter limits routine use only. If a Commons needs enforced isolation, use a signer that enforces repository scope or recommend a dedicated app. Confirm the choice before granting broader access.
4. Register only when no suitable app exists or the user requests a separate identity. Keep the existing app's permissions and repository selection intact unless the owner authorizes changes.

Generate the temporary registration listener and persistent credential helper outside the checkout. Z3 only supplies these instructions; the listener and helper are yours to make for this host. A key stored under the agent's Unix identity is readable by that identity. Use a separate signing service if agents are untrusted.

## Register

1. Read [manifest.json](manifest.json) as a template and fill it in memory. Replace every placeholder:
   - `{{APP_NAME}}`: a stable organization-wide name, such as ORG Commons, at most 34 characters. Include a host name only for a dedicated app.
   - `{{HOMEPAGE_URL}}`: the organization's page, such as https://github.com/ORG.
   - `{{DESCRIPTION}}`: who uses the app and for what, such as "Lets the trusted Commons of ORG pull and push Git commits to approved repositories."
   - `{{REDIRECT_URL}}`: the callback URL of the actual listener, such as http://127.0.0.1:PORT/callback.

   Before submitting, confirm that the result parses as JSON and contains no `{{`. Leave hook_attributes out entirely for Git-only use. GitHub requires a nested url even when active is false. Keep OAuth off. Contents write covers ordinary Git reads and pushes. Add other permissions only for requested capabilities.

2. Follow [GitHub's manifest flow](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest). On the owner's browser machine serve a time-limited loopback page. Validate Host, disable logs and caching, generate unpredictable single-use state and bind it to the browser with a SameSite=Lax HttpOnly cookie. POST the JSON as the escaped form field manifest to https://github.com/organizations/ORG/settings/apps/new?state=STATE. Ask the owner to confirm creation.
3. Accept only the expected callback path, state and cookie. Exchange the code within one hour via POST /app-manifests/CODE/conversions on api.github.com. For a remote Commons, pipe the code over authenticated SSH on stdin and exchange there. Keep secrets out of logs, shell arguments, chat and source control. Verify owner, private visibility and permissions. Save only the PEM (0600) and app ID, slug and owner under ~/.local/share/github-commons/ORG/ (0700). Use the same storage rules for existing apps. If a host uses multiple apps for one organization, isolate their files by app ID. Never overwrite an existing key. Stop the listener after success or timeout.
4. For a new installation, direct the owner to https://github.com/apps/SLUG/installations/new and select only the requested repositories. Verify repository_selection is selected and compare the installation settings with the requested list. If approval is pending, resume from installation lookup.

## Authenticate and verify

Generate a local Git credential helper using [installation tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app). Sign a short-lived RS256 JWT with the app key. Resolve GET /orgs/ORG/installation and check the account. For each get request validate HTTPS, github.com and the exact allowed repository path. POST /app/installations/ID/access_tokens with that repository and contents write. Return x-access-token and the fresh password only to Git. Ignore store and erase. For gh, pass a fresh token only to its child process. Never persist tokens or embed them in remotes.

Use HTTPS with credential.useHttpPath=true and reset inherited helpers only for both target URL forms (with and without .git). Test with prompting disabled using git ls-remote and git push --dry-run to a fresh branch from a temporary clone. Verify no branch was created. Report the scope and any branch rules that remain untested. Leave author identity unchanged unless requested. When disconnecting one Commons, remove only its helper configuration and local credentials. Revoke only its dedicated key after matching the fingerprint, or remove its signer access. Leave shared installations and other hosts’ keys in place. Uninstall only on explicit organization-wide removal instructions.
