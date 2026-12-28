# Work with other people

Share one environment with people you trust. Everyone sees the same projects and conversations, and each person's messages run their own agent, signed in with their own accounts.

The shared environment runs on a Linux machine. People use it in the web app that machine hosts, or add it to their own T3 Code web or desktop app. Sharing covers the whole environment: everyone in it can read every conversation, including those from before you turned on sharing, and change the shared checkouts. To show someone a single thread, use a [guest link](./guest-links.md).

Share a machine you set up for it rather than your own. Your own environment stays personal, and an environment that is [linked](./remote-access.md) to others cannot be shared until you unlink it.

## Prepare the machine

To have an agent do this, ask in any thread of your own environment, such as "Set up a shared environment on a new VM and invite Sam". The agent asks what it needs to know, prepares the machine with its own tools, and then shows a card in the thread. Check the machine and the Linux accounts there and confirm. Your invitation link appears in the card for you alone: agents never see it, and it is not saved in the conversation. Send it yourself.

The card also lets the other person in, replaces a link and takes an invitation back. For an environment that is already shared, ask for just the invitation. **Settings → Sharing & access → People → Set up with an agent** starts the same request.

Everyone needs a Linux account on the host, you included, and signs in there once, as themselves. For Claude and Codex, choose **Sign in** under **Settings → Providers**. For other agents, Git and `gh`, use your own terminal in the shared environment. Signing in or out affects only you. T3 Code never lends one person's login to another: if yours is missing, your turn fails.

As an administrator of the host:

1. Create an account for each person, one more for shared project servers, and one that only runs T3 Code. Leave that last one without logins of its own. Use new accounts: whoever gets an account that was someone's also gets the files and logins in it.
2. Put all of them in one group.
3. Give that group the projects, so files made by one person stay writable for the others:

   ```sh
   sudo chgrp -R team /srv/projects
   sudo chmod -R g+rwX /srv/projects
   sudo setfacl -R -m g:team:rwX,d:g:team:rwX /srv/projects
   ```

4. Install `acl` (for `setfacl`) and `sudo`, and let the account T3 Code runs as start commands as the others. Edit this with `visudo`:

   ```text
   t3code ALL=(alice,bob,services) NOPASSWD:SETENV: ALL
   Defaults:t3code closefrom_override
   ```

   Nobody else may use `sudo` without a password. Use the original `sudo`; the Rust replacement that some distributions install (`sudo-rs`) is untested.

5. Install the same build of T3 Code that your own environment runs. Another one may not be able to share, even with the same version number.
6. Install agents and `gh` where every account can run them, such as `/usr/local/bin`, or in each person's `~/.local/bin`. Every account must also be able to reach the folder T3 Code is installed in and its data folder, so keep both outside a private home folder (`t3 serve --base-dir /srv/t3`). T3 Code keeps its own data readable for itself alone.

T3 Code checks all of this when you turn on sharing and whenever it starts. If something changed so that people are no longer kept apart, their work stops and **People** says why. Fix it and choose **Check again**.

## Share and invite

1. Open **Settings → Sharing & access → People**, enter your name, your Linux account and the account for project servers, and choose **Turn on sharing**.
2. Under **Instructions for agents here**, write what every agent should know or avoid. It guides agents and does not restrict them.
3. Enter the other person's name and Linux account and choose **Create invitation**.
4. Send them the link. It works once and expires.

The link shows what they join, who runs it and your instructions before they accept. On iPhone, tap the link to open the invitation in Z3. If the browser opens, choose **Open in Z3** or join in the browser. You can also paste the link into **Settings → Environments → Add environment**.

With **Ask me before they get in**, the other person sees a code after opening the link. Approve them when they read you the same code.

**Link a device** gives someone a link for their next browser or phone. **Remove** signs out all of a person's devices, ends their links, stops their agents and terminals, and keeps what they wrote. Their Linux account stays as it is, with their files and logins. Invite the same person to it again if you like, but give anyone else a new one; T3 Code asks first when an account was used before.

## Start work there from your own computer

When you join from your own T3 Code app, **Let _your computer_ start work here as _you_** is already checked. Your agents can then send tasks to the shared environment, as you and with the access level you choose. You still answer their questions and approvals there.

The link goes one way: nothing in the shared environment can reach your computer through T3 Code. A shared environment cannot link to others at all, and only its people's own links can connect to it; other apps cannot.

Linking never decides whether you are in. If it fails, or you left it out, use **Settings → Sharing & access → People** of the shared environment to link, try again or unlink.

## Conversations

- The sidebar shows the conversations you take part in. For everyone's, open the environment from the row above the sidebar's search. Its page lists every conversation there, with who takes part, and you can filter by person or search. Offline, it shows the list from when it was last in sync.
- On the phone, switch between **My threads** and **All threads** instead.
- Reading is quiet, and you cannot write until you choose **Join**. That gives you your own thread in the conversation, with your own agent. Leave from the menu on people's pictures. If you wrote something, your history is still there when you come back.
- Your message runs your agent, even while someone else's is working. Each agent keeps its own context and hears what the others said the next time you write to it.
- Choose **Inspect** next to someone's agent to see its work, or **Stop** to end what it is doing now.
- Everyone's agents work in the same folder. Once a second person has written in a conversation it stays in that folder and cannot be deleted; to work in a new worktree, fork the conversation or start another one.
- Settling, snoozing and pinning are yours alone: your list does not change when someone else settles or writes. Others see a small line that you settled your thread. Archiving a conversation still does it for everyone.
- A conversation shows as unread when anyone's agent finishes there, until you open it.
- Questions and approvals notify only the person whose agent asks, and only they can answer. Others see that the agent waits for them.

## Shared and personal

| Shared by everyone                        | Yours alone                            |
| ----------------------------------------- | -------------------------------------- |
| Projects, checkouts and worktrees         | Agents, their logins and their context |
| Conversations                             | Terminals                              |
| Project servers under **Shared services** | Git author, Git and GitHub sign-in     |
| Instructions for agents                   | MCP servers set up in your own agent   |

Under **Shared services** at the top of a thread, start a project's actions or type a command. It runs once for everyone, under the account for project servers, and anyone can read its output, stop it or start it again. It does not start again by itself when T3 Code restarts. The same action started from the thread's details runs in your own terminal instead.

Only the person who runs the environment can change its settings or invite and remove people. MCP servers and logins saved in Settings reach only that person's agents. Launch arguments and environment variables you set for a provider can apply to everyone's agents, so put no logins in them.
