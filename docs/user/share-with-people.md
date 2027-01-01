# Work with other people

Work on one machine with people you trust, in a **commons**: a separate machine you share only with the people you invite. Everyone sees the same projects and threads, and each person works in threads of their own, with their own agent.

**Everyone in a commons can see and change everything there.** Each person signs in to their own coding agents, and T3 Code never uses someone else's. All other logins saved there, such as GitHub, are for everyone. This prevents mix-ups. It does not keep people apart: everything runs as one computer account, so with some effort anyone there can reach anyone's files.

A commons is a machine of its own, for as long as you need it. Your own environment stays yours alone and cannot be turned into a commons. People open the commons in a browser, or add it to their own T3 Code app beside what they have. To show someone a single thread, [share that thread](./guest-links.md) instead.

## Set up the machine

To have an agent do this, open **Settings → Sharing & access → People** and choose **Set up with an agent**. That writes a message for you to read, change and send.

Any machine with Linux or macOS works, such as a virtual machine or a server. Use an account on it that nobody uses for themselves, never someone's own computer account: whoever you add can do what that account can. On Linux:

1. Create the account:

   ```sh
   sudo useradd --create-home --shell /bin/bash t3code
   ```

2. As that account, install T3 Code, your agents and `gh`, and put the projects in its home. Use the same build of T3 Code that your own environment runs. If `t3 serve --help` does not list `--commons`, that build cannot start one.
3. Choose the address people will open. Point one of your own, such as `https://commons.example.com`, at this machine, over [HTTPS or Tailscale](./remote-access.md). Or [get an address below onz3.app](#get-an-address-below-onz3app), which needs no domain and no open port.
4. Start T3 Code with that address:

   ```sh
   sudo -iu t3code t3 serve --commons --public-url https://commons.example.com
   ```

   A new commons does not start without it, because signing in with an email only works at an `https://` address the server knows. Give the scheme, the host and any unusual port, but no path. For several addresses, separate them with commas or repeat the option, and put the one that everybody can open first: the sign-in service sends people back there. If people reach the commons only through [T3 Connect](./remote-access.md), or only you use it on the machine itself, pass `--public-url none`. You can still invite people with one-time links then. A key alone lets someone in only on your local network or tailnet.

   Have the machine run the same command whenever it starts, for example from a systemd service with `User=t3code`.

   The commons remembers the address, so later starts can leave the option out. To change it, start with another `--public-url`, and change the command the machine runs if it names the old one. `T3CODE_PUBLIC_URL` sets an address too, but only until the commons remembers one. After that it changes nothing, and the server log says so if the two differ.

5. Pair your own device, with T3 Connect or with a link from this command:

   ```sh
   sudo -iu t3code t3 pair --ttl 15m
   ```

6. Sign in to your own agents under **Settings → Providers**. Sign in to Git and `gh` in a terminal there.

Whoever pairs this way owns the commons.

### Commons commands

- `t3 commons-address` — Print the onz3.app address of a [commons](#get-an-address-below-onz3app). `--get` gets one if it has none. `--renew` replaces its key.
- `t3 commons-sign-in` — Show how people sign in to this [commons](#change-how-people-sign-in), and the email of each person. `--to` changes the service, `--lasts` makes signing in the only way in, `--with-links` one of several, and `--email` changes an address. Nothing changes without `--confirm`, for which the server must be stopped.
- `t3 serve` — Start the server without opening a browser (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`). `--commons --public-url <address>` starts a commons you share. `--sign-in`, `--sign-in-client`, `--sign-in-lasts` and `--sign-in-with-links` [choose how people sign in](#choose-how-people-sign-in) to a new one.
- `t3 pair` — Generate a one-time pairing URL / QR code (`--tailscale`, `--scope <scope>`). In a commons where signing in is the only way in, the device stays paired for 24 hours.

### Get an address below onz3.app

This needs a build with email sign-in, and an email address that may use it. Start the commons with `--public-url auto`:

```sh
sudo -iu t3code t3 serve --commons --public-url auto
```

It prints a link and a code. Open the link on any device, check that the page shows the same code, and sign in with your email. Whoever started the request gets control of the address, so never approve a link that someone sent you. The commons then gets an address such as `https://quiet-otter-482.onz3.app` and keeps it. You cannot choose the name. You can have three addresses.

`auto` needs someone to approve it the first time only. `t3 commons-address` prints the address later.

- **Anyone on the internet can reach the sign-in page** of such a commons. Only people you added get further.
- **Cloudflare carries the traffic and can read it**, and so could whoever runs onz3.app. Use an address of your own if that is not acceptable.
- **The key to the address is on the machine**, where everyone in the commons can copy it. If it got out, run `t3 commons-address --renew` there and approve it with the same email. The old key stops working at once, and the running server takes the new one by itself.
- **After removing someone you distrust, start a new commons.** They may have copied more than that key, including what the commons proves itself with. They could then ask you for a renewal that looks like your own.
- **Only one machine may use the address.** Stop the old machine before you move its data to another.
- **This is a beta.** An address can be turned off, for example after a report of abuse. Uploads over 100 MB do not go through. For a commons that must stay up, use an address of your own.

### Choose how people sign in

Two settings decide this. You can leave both alone.

**Who checks people's emails?** `--sign-in` names an OpenID Connect service. Without it that is Z3's, if your build names one. Who belongs to the commons is always your own list of people: the service only says which email someone has. It needs an `https://` address to send people back to. Without one, people join with links and keys.

**Is that the only way in?**

- **With links**, `--sign-in-with-links`, is how a commons at Z3's service starts. Links, keys, T3 Connect and adding a device from a signed-in one let people in too, and whoever is in stays until you remove them. A device that was signed out says **Signed out** and offers **Sign in again**, for those with an email here, and **Use a link or code**.
- **Only by signing in**, `--sign-in-lasts 7d`. Each device signs in for itself, and again after that time. Someone who can no longer sign in at the service is out when their last sign-in ends. Choose this if people come and go.

For example, a commons at Z3's service where signing in is the only way in:

```sh
t3 serve --commons --public-url https://commons.example.com \
  --sign-in-lasts 7d --owner email:me@example.com
```

With a service other than Z3's you have to say which of the two you want. The commons remembers both settings, so later starts can leave the options out. A start can change the length, but nothing else: for that, [use `t3 commons-sign-in`](#change-how-people-sign-in).

At Z3's service, whoever has the mailbox is the person. If an address goes to someone else, remove the person who had it.

#### If signing in is the only way in

`--sign-in-lasts` says how long a device stays signed in, counted from its sign-in and whether it is used or not. Give a length such as `7d` or `365d`. There is no maximum, but a browser may forget a sign-in after 400 days. To change it, start the commons once with the new value, together with its `--sign-in` and `--sign-in-client` if the service is not Z3's. It applies to new sign-ins. When the time is up, the person signs in again. If the service still remembers them, it may let them through without asking for anything. To have it ask every time, set that at the service.

- **The owner needs an email too**, from `--owner email:me@example.com`, and so does everyone in `--allow`.
- **People join with the plain `/join` link**, in a browser or in the app. Another web app, such as one you host elsewhere, cannot add the commons: open its own address instead.
- **When a sign-in ends, its device says Signed out and offers Sign in again** on the environment, in open threads and above the composer. Drafts and settings stay, and a browser returns to the page it was on.
- **Pairing codes, one-time links, public keys alone, T3 Connect, guest links and invitations to single threads let nobody in.**
- **A linked computer works while its person is signed in on any device.** After that it says **Sign in to … again**, and goes on by itself once they do, unless the link was unused for 30 days.
- **Agents, schedules and terminals go on** when a sign-in ends.
- **Removing someone here works at once.** Removing them only at the service works when their sign-ins end, and their schedules go on until you remove them here.
- **`t3 pair` on the machine is the way in if the service fails.** It makes one owner device for 24 hours. If the service is gone for good, [change to another](#change-how-people-sign-in).

### Use your own sign-in service

A service of your own decides what someone has to show, such as a passkey. Z3 trusts it fully for who they are. It must support OpenID Connect with PKCE. These steps are for a new commons. One that exists already can [change](#change-how-people-sign-in) later.

1. Settle on one `https://` address. For one below onz3.app, run `t3 commons-address --get` first.
2. Register the commons at the service as a client that is used for nothing else, with the redirect address `https://commons.example.com/sign-in`. A public client, without a secret, is best.
3. Have the service put `email` and `email_verified` in the ID token for the scope `email`. The first time someone signs in, they are found by that email, so it must be marked as verified there.
4. Start the commons:

   ```sh
   t3 serve --commons --public-url https://commons.example.com \
     --sign-in https://id.example.com --sign-in-client <client ID> \
     --sign-in-lasts 7d --owner email:me@example.com
   ```

   This asks the service whether it fits, and changes nothing if something is wrong. To let links and keys in too, use `--sign-in-with-links` in place of `--sign-in-lasts 7d`. The commons then starts even if the service does not answer.

5. Open `https://commons.example.com/join` and sign in with the email from `--owner`. [Add people](#add-people) by email and send them the same address. You can also pass them as `--allow "Sam=email:sam@example.com"`.

Without `--sign-in-client`, the client ID is the commons's own first `https://` address.

`--sign-in-lasts token` lets a sign-in last as long as the service's ID token is valid, which is often an hour or less. Z3's service does not take it.

If the service insists on a client secret, pass it with `--sign-in-client-secret-file <file>` or in `T3CODE_SIGN_IN_CLIENT_SECRET`. The commons remembers it. A later start can replace it, but only together with the `--sign-in` and `--sign-in-client` that the commons has now. Otherwise it is ignored. Everyone in the commons can read it, which is why the client must serve only this commons.

For example, passkeys with [Pocket ID](https://pocket-id.org) 3.6:

- Create an OIDC client with the callback URL `https://commons.example.com/sign-in`. Turn on **Public Client** and **PKCE**. It needs no secret, and its client ID goes to `--sign-in-client`.
- Let all users use the client, or a group that has everyone you invite.
- Mark each person's email as verified. Pocket ID puts the email in the ID token by itself.
- Give `--sign-in` exactly the value of Pocket ID's `APP_URL`.

People are tied to their account at the service. They can replace a passkey there or change their email. If their account is deleted and made anew, they are refused until you [let the new account in](#change-how-people-sign-in) with `--email`.

Run the service on another machine. Everyone in the commons can change what runs on this one. If someone cannot get in, look in the server's log: it says when an email is missing or not verified, without naming anyone.

An environment that is not a commons can use a service of your own too, for [inviting someone to a single thread](./guest-links.md). It remembers nothing, so give `t3 serve` the options `--public-url`, `--sign-in` and `--sign-in-client` on every start.

### Change how people sign in

You can move a commons to another sign-in service, and change whether signing in is the only way in. People, threads, agents and schedules stay. Everyone signs in again.

Do this on the machine of the commons, as its account:

1. Look at who is in the commons and with which email:

   ```sh
   t3 commons-sign-in
   ```

   **Check every address.** Whoever has it at the new service becomes that person here, and an old one may belong to someone else by now. First remove people who should not come along, under **People**.

2. See what would happen. This changes nothing, and the server can keep running. For example:

   ```sh
   # Signing in where people do now becomes the only way in
   t3 commons-sign-in --lasts 7d
   # Links and keys let people in too
   t3 commons-sign-in --with-links
   # To a service of your own, where the commons is registered as in steps 1 to 3 above
   t3 commons-sign-in --to https://id.example.com --client <client ID> --lasts 7d
   # Back to Z3's service
   t3 commons-sign-in --to z3 --with-links
   ```

   If the service insists on a secret, add `--client-secret-file <file>`. To correct an address, or give one to someone without, add `--email "Sam=sam@example.com"`, once for each person. Where signing in is the only way in, you yourself need one: `--email "owner=me@example.com"`.

3. Stop the server, and run the same command with `--confirm`.
4. Remove the options of the old sign-in from the command or service settings that start the commons. The plan lists them. An old one stops the start and says so.
5. Start the server. Send everyone the `/join` link of the commons, and sign in there yourself first.

What to expect:

- **Linked computers** pause until their person has signed in, if signing in becomes or stays the only way in. Otherwise they have to be linked again. So do those of someone who gets a corrected email or has none.
- **Pairing codes, one-time links, guest links and invitations to single threads** end for good, also if you change back later. Outside apps you let in stay.
- **People without an email** stay. Give them one with `--email`. Where links work, you can also give them a new link under **People**.
- **People who need a key** as well still need it.
- **T3 Connect** is off where signing in is the only way in. Devices it let in before have to be let in again.

If the new service does not work, `t3 pair` on the machine lets you in. The same command goes back, or elsewhere.

`--email` also works alone. It signs that person out everywhere, ends their linked computers and lets them in again by the new email. Use it with the same address if someone's account at the service was deleted and made anew. That works for you as the owner too, and each device you let in through T3 Connect then has to be let in again.

### Update from an earlier version

Email sign-in now works the same way with every service. This changes the following:

- **Update the apps and the servers on the same day.** Between an old one and a new one, joining by email fails, and an old app only says that the invitation could not be verified. A new app says that the commons needs an update. Whoever is signed in stays in, and links and keys go on working.
- **Email sign-in needs an `https://` address from `--public-url`,** in the apps too. At any other address a one-time link works. A key alone also works on your local network or tailnet, but not at an unlisted public address. An `https://` address that ends in `.ts.net` counts as public, so list it.
- **Require a confirmed email is gone.** A commons that had it on signs out everyone it kept out at that moment. They get back in with their email, and with their key if they need one. If no email is known for them, invite them again. If the server was off for more than three days, that goes for everyone but you. Guest links from before end. From then on, links, keys and added devices let people in without an email, so look through **People** for anyone who has left, or make signing in the only way in with `t3 commons-sign-in --lasts 7d`.
- **Remove these settings:** `T3CODE_EMAIL_ATTESTER_URL`, `T3CODE_EMAIL_ATTESTER_PUBLIC_KEY`, `T3CODE_EMAIL_ATTESTER_NAME` and `T3CODE_EMAIL_ORIGINS`. They do nothing any more. List every address in `--public-url`. If the first one named another service than Z3's, signing in with an email stays off until you choose a service with `t3 commons-sign-in --to`.

### Set up its logins

For Git, GitHub and everything else that is not a coding agent, one login serves everybody: every agent, terminal, commit and pull request here uses it. Take accounts made for this commons, not anyone's personal ones, and give them access to only what the work needs. You can also [limit what a tool does there](#limit-a-command-line-tool).

For GitHub you can also do without an account: ask an agent there to connect the commons to your organization's repositories. Claude, Codex and Antigravity come with a `github-commons` skill for this in a commons. It has them set up a private GitHub App that your organization owns, and you confirm it on GitHub. To change how it works, install your own skill with that name; yours is then used instead.

To provision the owner without printing an administrative pairing secret, use **Copy my public key** on each owner device and pass the comma-separated identifiers to `--owner` on every start. On the web, open the `/join` page of the commons in the browser profile you will keep. The button is at the bottom while email sign-in is off; where it is on, it shows after an attempt to sign in did not work. On phones, use **Add environment**. To preauthorize people, repeat `--allow` or supply a JSON array of the same strings with `--allow-file`.

```sh
t3 serve --commons --public-url https://commons.example.com \
  --owner "key:mldsa65:<owner-fingerprint>" \
  --allow "Sam=email:sam+work@example.com" \
  --allow "Maya=key:mldsa65:<laptop>,key:es384:<phone>" \
  --allow "Alex=email:alex@example.com;key:mldsa65:<fingerprint>"
```

Replace the placeholders with the copied identifiers. Commas let any listed device sign in. A semicolon requires both factors. Startup grants are initial provisions. Repeating a name, email or key does not change an existing grant or restore a removed person. Keep a second owner key for recovery.

Send the host's `/join` URL to the owner, key holders, and email invitees. That URL contains no secret and automatically runs key or email sign-in. Email requires an `https://` address from `--public-url`, and [a sign-in service](#choose-how-people-sign-in). Before the browser opens, the app shows the address of that service. At Z3's, check the email and the address of the commons on the confirmation page before continuing.

`--commons` only takes an environment nobody has worked in, and it stays a commons from then on. `--shared`, its earlier name, still works. If something is in the way, the command ends and says what to do.

## Add people

Before you invite anyone, open **Settings → Sharing & access → People** of the commons. On the phone, **People** is also in **Settings** itself as soon as you are connected to a commons.

1. Choose **Change name** in the menu beside your own name, so that others see who you are.
2. Under **Purpose**, write what this commons is for, who it is for, and what does and does not belong here. Everyone here can read it, and their agents use it to [choose where work belongs](#start-work-there-from-your-own-computer). Leave it empty if you don't need it.
3. Under **Instructions for agents here**, write what every agent should know or avoid. This text is injected into every agent session in this commons, just like an `AGENTS.md` file. It guides agents and does not restrict them.

Then choose **Share**. It is at the top of the commons's page, in **People** and in the command palette. On the phone it is on the commons's page, under **Explore** or **Settings → Environments**.

1. Type or paste the email addresses, one or a whole list. Commas, spaces and new lines all separate them, and `Sam Lee <sam@example.com>` works too. People who are already here are left out, and anything that is not an address stays in the field for you to correct.
2. Check the suggested names, which everyone here sees, and add them. If someone could not be added, they stay in the list with the reason.
3. Choose **Copy join link** and send it to them. Z3 doesn’t email them. The link is the commons's `/join` URL: it is the same for everyone, keeps working, and lets in only people you added, so you can post it in a group chat.

To add someone without an email address, choose **Invite someone without an email**. They get a link of their own, which works once for a day; send it privately. If email sign-in is not set up on the commons, this is the way to add everyone. If the app says that email invitations need the address people open, start the server once with its `https://` address as [`--public-url`](#set-up-the-machine), or set `T3CODE_PUBLIC_URL` for its service. A restart interrupts everyone who is working there. Under **More options** you can also require such a link in addition to the email, or pin the public keys of one person.

**People with access** lists everyone. Until someone joins, they show as **Not connected yet**. Only the owner sees the email addresses there. Each address belongs to one person, so remove that person before you add it again under another name. What you can do with someone is in the menu beside their name; on the phone, tap them. **New link** replaces a one-time link that got lost.

Everyone in the commons can open **Share** to see who is there and copy the join link, but only the owner can add and remove people.

To point people who are already here to the commons or to one of its threads, choose [**Copy link**](./z3-threads.md#thread-and-environment-links) on its page or in the thread's menu instead. That link lets nobody in. Someone who is signed out signs in first and then lands on the page it names.

When you get such a link, open it. If the app doesn't open by itself, a page says which commons it is and what you need to get in. Nothing joins until you choose:

- **Continue in browser** joins right there, on any device.
- **Open in Z3** opens the app on an iPhone, iPad or Mac; on an iPhone or iPad it comes first. The phone app shows which commons it is; tap **Join** and you are in.
- **Get the app** gives you Z3 if you don't have it: a download on a Mac with Apple silicon, TestFlight on an iPhone or iPad. If the page offers no TestFlight button, ask the person who invited you. Then open the same link again. Looking at the page does not use it up.

If you signed in with an email that has no invitation here, choose **Try another email**. If the page says that an invitation no longer works, ask the person who sent it for a new one.

While Z3 is in private beta, the app asks you to sign in first. Choose **Continue with email** and type the code you get by email. Then the link goes on where it was. You stay signed in on that device, also offline. If no code arrives, ask the person who invited you, or join in the browser, which asks for no such sign-in. To sign out, open **Settings → Environments**, or on a phone **Settings**, and look for **Z3 beta**. This is separate from joining, so an email invitation can ask for a second code.

Everyone in a commons can see and change everything there, and use the logins saved on it, such as GitHub. You sign in to your own coding agents, but whoever runs the machine can use those logins too. Join only if you trust them.

On a computer, the page also has a code to scan with your phone. You can paste the link into **Settings → Environments → Add environment** in your own T3 Code app too. If you open the phone app before the link, choose **I have an invitation** and paste it there.

When you join, choose which computers can add your other devices. Only the local computer is selected by default. Any device that can manage a selected computer can join as you. Agents on a newly linked computer need approval to act. Clear all selections to join on this device alone.

After joining, each device connects independently. If you replace a computer, open **People** on a connected device and choose **Unlink** beside the old computer, even if it’s offline. Join on the new computer and enable linking there. Unlinking stops future joins. Devices that already joined stay signed in.

If you lose a device, sign it out of your linked computers first so it can’t rejoin automatically. In the commons, open **People → Your devices** and sign it out there too.

If you remove the commons, open **Add environment** to add it again through a linked computer when available. Otherwise use an invitation. In a standalone browser, choose **Add your phone** (on a phone, **Add another device**), or later use **Add a device** in the menu beside your name under **People**.

Before your first message, [sign in to your own coding agents](#coding-agent-accounts). Nothing else needs setting up.

**Add a device** gives someone a link for their next browser or phone, with a QR code to scan. **Remove key** signs out devices enrolled with that key and ends links and device pairings made through it. Older links created before key tracking need to be unlinked separately. Keep at least one key when a key is required. If you no longer trust someone who had terminal access, destroy the machine and rebuild from trusted sources.

**Remove** signs out all of a person's devices, ends their links, stops their threads and scheduled tasks, closes their terminals, and signs out and deletes their coding agent accounts there. What they wrote stays. So do:

- Programs their agents or terminals left running in the background. End them in a terminal, or restart the machine.
- Logins they added for something other than a coding agent. Sign those out, and change what they could have copied.

## Start work there from your own computer

Once the commons is in your own T3 Code app, open its page from the row above the sidebar's search. **Let _your computer_ start work here as _you_** links the two, with the access level you choose. Your agents can then send tasks to the commons, as you. You still answer their questions and approvals there.

If the commons has a **Purpose**, your agents see it when they look up the environments you linked, and use it to pick the right one. Your computer keeps the last purpose it saw, so you can still ask for it when the commons is offline, or to rebuild the machine if it is lost. It is updated each time an agent looks up your linked environments while the commons is online, and forgotten when you unlink.

The link goes one way: nothing in the commons can start work or open files on your computer through T3 Code. The one thing it can ask for is a tool from [your own MCP servers](#your-own-mcp-servers). A commons cannot link to others at all, and only its people's own links can connect to it; other apps cannot.

In **Settings → Sharing & access → People** of the commons on your computer, you can also unlink or change **Add other devices automatically**. Existing links keep this setting off until you turn it on. On a phone you can unlink a computer or replace a link while joining. For links between personal machines, automatic enrollment is optional and requires full access.

With a full-access link, an agent on your own computer can also send a committed local branch to the commons without signing the commons in to GitHub, and bring back branches pushed there for review before you push or open a pull request from your own computer. The first send of each branch asks for your approval because everyone in the commons can read its full reachable history. Uncommitted changes, Git LFS files and submodules are not sent. This suits a commons that lasts only as long as one piece of work. For a lasting one, [connect the commons to GitHub](#set-up-the-machine) instead.

In a project sent this way, `origin` on the commons is a hub that Z3 keeps there, not GitHub, even though its address names GitHub. The Git menu there says **Push to commons hub**. To get work from the commons onto GitHub:

1. On the commons, commit the work and push its branch.
2. On your own computer, ask an agent in the same project to receive that branch. It shows what is new, and warns you when the commons has commits that were not pushed.
3. Review it, then ask the agent to push it or open a pull request. Receiving never publishes anything.

After you send newer commits, someone on the commons has to pull them into the checkout there.

## Let Claude in Slack read and comment

The owner of a commons can let [Claude in Slack](https://claude.com/docs/claude-tag/overview) read it, so you can ask @Claude what is going on there. Claude appears under **People** as itself, not as one of you. It can list, search and read what people and agents wrote. It also sees whose thread it is, which agent and model it uses, and whether it is running or waiting for someone, and can find a thread by its project, branch or pull request. It cannot start work, or open files, terminals or settings.

If you allow it, Claude can also leave comments in threads, for example when someone in Slack asks it to pass something on. A comment stands in the thread under Claude's name and marks an idle thread unread. It starts and interrupts nothing. The thread's agent reads it together with the next message its person sends, and is told that it comes from Claude and not from that person.

**Everyone who can ask Claude can learn what is in the threads**, including anything private that was pasted or quoted there. Use a private Slack channel with only people of the commons in it.

You need a Claude Team or Enterprise plan with Claude set up in Slack, and a commons that is reachable on the internet over HTTPS.

1. In the browser you will use, sign in to the commons as its owner.
2. In Claude's organization settings, open **Claude Tag**, then the page of that Slack channel. Adding the connector there keeps it out of your other channels.
3. Add a custom connector of the type **MCP Connector**, with the address of your commons followed by `/mcp`, such as `https://commons.example.com/mcp`.
4. Choose to sign in, and approve it on the page your commons shows, where you choose between **Can comment** and **Can read**. Only approve a sign-in you just started.

The sign-in lasts 30 days. Then connect it again the same way. To end it sooner, choose **Disconnect** beside Claude under **People**. Its comments then stay in their threads, but agents are not told the ones they have not read yet. To change what it may do, disconnect it and connect it again. A Claude you connected before comments existed can only read until then.

A thread takes at most five comments that its agent has not read, each up to 4,000 characters, and Claude can leave 60 an hour.

## Work beside each other

Every thread belongs to one person and runs their agent. You work in your own threads and can read everyone's.

- The sidebar and its search show your threads. For everyone's, open the environment from the row above the sidebar's search, or choose **View environment** from any thread's menu. On a computer, you can also hold `Cmd`/`Ctrl` and click the environment on a thread's row, or click its icon beside the model below the message box. A two-person icon marks your threads in a commons, because everyone there can read them, beside the time in the list and, on a computer or tablet, in the title bar. The send button shows a dot in the same color, even before you send a new thread's first message. The list leaves it out when you opened the commons at its own address. In a browser, the commons' own address opens it too. Its page shows the purpose and lists every thread there with its person. You can filter by person, search, or start a **New thread** in the project used last. Threads that follow each other stand together. Offline, it shows the list from when it was last in sync.
- On the phone, open **Environments** and choose the commons to browse everyone’s threads, or choose **View environment** from a thread's menu.
- Someone else's thread is read-only, and reading it is quiet. You can **Stop** what its agent is doing now, or fork it.
- To work on the same thing, choose **Join**. You get a thread of your own in the same folder and branch, with your own agent, and the two threads [follow each other](./z3-threads.md#follow-another-thread): each shows what is said in the other, and each agent hears it the next time it starts to work. To let news start work by itself, turn that on in the list behind the link button at the top. While your thread and theirs follow each other in the same folder, however that came about, the button says **Open your thread** instead. A thread of yours that only follows theirs does not count. If either stops following, **Join** gives you a new one.
- To keep up across your devices, choose [**Watch thread**](./z3-threads.md#watch-a-thread) from the thread's title menu. Watched threads appear alongside yours. An @name and an eye beside the provider mark a thread you’re watching that belongs to someone else. Watching never starts work, creates a thread or sends anything to your agent.
- To bring updates into one of your threads and give your agent that context, choose **Follow a thread…** from its menu and pick which of yours should follow it. On mobile, tap the thread title and choose **Followed threads → Follow from another thread…**. That can also be a thread on your own computer, if it links here.
- Your thread shows as unread when something new is said in a thread of someone else that it follows, until you open it.
- Titles, settling, snoozing, pinning, archiving and deleting are each thread's own. When someone settles a thread that yours follows, you see a small line and yours stays open. To stop working beside someone, unfollow their thread, or settle or delete yours.
- Threads in the same folder share its files. Nobody can switch its branch while another thread's agent works in it, restore its files to an earlier point, or remove a worktree that someone's thread still uses.
- Questions and approvals notify only the person whose agent asks, and only they can answer. Others see that the agent waits for them.

## Shared and personal

| Shared by everyone                                  | Yours alone                                |
| --------------------------------------------------- | ------------------------------------------ |
| Projects, checkouts and worktrees                   | Your threads, to work in, and their agents |
| Every thread, to read                               | Terminals in your threads                  |
| Logins, MCP servers added there, and the Git author | Your coding agent accounts and their usage |
| Its purpose, and what agents are told               | Your scheduled tasks                       |
|                                                     | The link to your own computer              |
| What your own MCP servers return there              | Your own MCP servers and their sign-ins    |

Start a project's servers with its actions, or in a terminal. Others can open them too.

Only the owner can change the commons's own settings and MCP servers, install or update agents, and add and remove people.

### Telemetry

A commons sends no [telemetry](./telemetry.md) because one server setting cannot reflect every member’s choice. Telemetry is locked **Off** even if a saved setting or environment variable requests otherwise. This also stops [agent feedback](./telemetry.md#agent-feedback) from leaving the server.

The **Usage** page still works. It reads your agents’ local history.

## Your own MCP servers

An MCP server you [add to a project](./tools.md#per-project) on your own computer also works in all your threads for the same project in a commons you linked. There is nothing to turn on. You sign in once, on your computer, and the sign-in stays there: when your agent in the commons uses a tool, your computer makes the call and sends back the result.

Every thread that is yours has them, whatever started its work: your message, a subagent, a scheduled task or another thread. Other people's threads never do.

It works when all of this is true:

- You [linked your computer](#start-work-there-from-your-own-computer) to the commons, it is running, and both have a version with this feature.
- The projects match. They do on their own when exactly one project on each side is the same repository; a fork is a different one. To change it, select the project in **Settings → Tools** on your computer in a browser or the desktop app, and choose under **In your commons**.
- The server has a public web address starting with `https://`. Servers that run as a command, or have an `http://`, localhost or home network address, stay on your computer. So do servers you set up for all projects.
- T3 Code can recognize its secrets: a sign-in, or keys in headers that you marked **Secret** or whose name says so. A server whose address could contain a key, or with a key shorter than eight characters, stays on your computer.
- No other server you could mean has the same name. If two of your computers, or two of your projects matched with one there, bring a server of the same name, neither is used until you rename or remove one.

A server the commons itself has under the same name is used instead of yours, even when it is turned off there. Codex picks up a new server the next time its session opens. While your computer sleeps, your agent still sees the tools it last listed, and is told that your computer is not connected when it uses one.

Before you use this, know what it does not protect:

- **Everyone in the commons can read what the tools return.** It becomes part of your thread like anything else your agent says. If the tools can read something the others should not see, choose **No project** under **In your commons**.
- **Whoever controls the commons's machine can use these tools as you**, for every project of yours that matches one there, until you unlink or choose **No project**. They cannot get your sign-in from T3 Code. A result that repeats it word for word, or in a common encoding, is held back, and so is an error that does. One that returns part of it or changes it is not, so do not add a server that shows its own keys.

To stop it, turn the server off, remove it or sign out of it on your computer, choose **No project**, or [unlink the commons](#start-work-there-from-your-own-computer). Being removed from the commons ends it too. Each takes effect within seconds, also for an agent that is working. What the tools already did or returned stays. Removing the commons from the list in an app only forgets it on that device: your computer stays linked, and your threads there keep the tools.

## Coding agent accounts

A coding agent account is for the person who has it, so everyone uses their own. Sign in once under **Settings → Providers**, as in any T3 Code. The phone app has the same page, so you do not need a computer. A new chat there also offers the sign-in while you still need it. Your threads, tasks, titles and commit messages then use your account, and so do `claude` and `codex` in your terminals. You only see your own account and usage. Someone who has not signed in cannot work with an agent yet; T3 Code never falls back to another person's account.

[Workflows](./workflows.md) cannot use agents in a commons. Everyone there can change a workflow, so it would be unclear whose account it may use. Use a scheduled task instead.

This works with Claude, Codex, Antigravity and Grok Build. The others keep one sign-in for a whole computer account, so they are not available in a commons, not even to its owner.

The owner chooses which of these are turned on and how they run, for everybody. Until they have signed in to one, the page of a new commons also offers them to install or turn on the others. An account folder, key or variable set for a provider has no effect here, because it would sign everybody in as one person. Signing in to `claude` or `codex` outside T3 Code, for example over SSH, does not sign anyone in here either.

## Limit a command-line tool

You may want a commons where nobody signs in to GitHub with their own account, or where `gh` only works with some repositories. T3 Code has no setting for this. A commons is an ordinary machine, so ask an agent to set it up, for example:

> In this commons, nobody should sign in to GitHub with a personal account. Set up `gh` so that it refuses to and says why.

There are three ways, and you can combine them:

- **Sign the tool in to an account made for this commons**, with access to only what the work needs. Then nobody has a reason to use their own. If the commons doesn't need the tool, don't install it.
- **Write the rule under [Instructions for agents here](#add-people).** Agents then know it. People in a terminal don't see it.
- **Put a wrapper in front of the tool**: a small program with the same name that refuses or changes some commands and passes on the rest. It works for agents and for people in a terminal. An administrator of the machine has to install it, so that nobody changes it by accident.

This prevents mistakes. It does not stop someone who uses another copy of the tool, a token or an SSH key. For that, limit what the account can access, or block the service in the machine's firewall.

## Start agents through your own launcher

If you want more than this, such as a separate home folder for each person, put a program of your own in front of every agent and terminal. You can ask an agent to write it for you. This also works in an environment that is yours alone.

Save it as `launcher` in T3 Code's data folder, usually `~/.t3/launcher`, and make it executable with `chmod +x`. From then on T3 Code runs `launcher <command> <arguments…>` instead of the command, in the same folder and with the same environment. The launcher does what it needs to and then has to `exec` the command. This one gives each person a home of their own:

```sh
#!/bin/sh
if [ -n "$T3_PERSON" ]; then
  export HOME="$HOME/homes/$T3_PERSON"
  mkdir -p "$HOME" || exit 1
fi
exec "$@"
```

These variables are set for it, and for every agent and terminal even without a launcher:

| Variable           | Value                                                                  |
| ------------------ | ---------------------------------------------------------------------- |
| `T3_PERSON`        | An ID that stays the same for a person. Only in a commons              |
| `T3_PERSON_NAME`   | The name shown for them. Only in a commons                             |
| `T3CODE_THREAD_ID` | The thread. Not set for an agent that works on several threads at once |

If the file is there but cannot run, agents and terminals do not start, and the thread says why. Without the file nothing changes.

It is used for:

- Agents that work on a thread, and the MCP servers T3 Code starts for them, except those of Claude.
- Terminals, and project actions, which run in one.

It is not used for what T3 Code runs itself, which keeps the ordinary home: its own Git and `gh` commands, such as the commit and pull request buttons, checking and signing in to providers in Settings, writing titles and commit messages, check scripts of scheduled tasks, and the built-in browser. So with a home for each person, keep one Git and GitHub login in the ordinary home, and have each person sign in to theirs from their own terminal. Coding agent accounts stay where T3 Code keeps them, whatever `HOME` says.

What it cannot tell apart:

- **Antigravity** can share one process across threads. In that case the launcher gets no thread.
- **OpenCode and Grok Build** use one process for many threads, so the launcher gets no thread.
- **Codex** uses one process for all threads of a person, so the launcher gets no thread.
- An agent that has T3 Code run its shell commands, as some from the ACP registry do, starts through the launcher, but those commands do not.
- Claude does not use it if its command in Settings is a script such as `cli.js`.
- An agent whose own folder is set in Settings, or that T3 Code installed, keeps using that folder whatever `HOME` says.

A launcher prevents mistakes. Everything still runs as one account, so people can reach each other's files. Rewinding or forking a Claude thread may not find its history in another home.
