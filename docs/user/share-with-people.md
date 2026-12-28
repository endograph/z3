# Work with other people

Work on one Linux machine with people you trust. Everyone sees the same projects and threads, and each person works in threads of their own, with their own agent and logins.

**Everyone in a shared environment can see and change everything there, and could reach each other's logins.** Separate logins prevent mix-ups. They keep nothing secret.

A shared environment is a machine of its own. Your own environment stays yours alone and cannot be turned into a shared one. People open the shared one in a browser, or add it to their own T3 Code app beside what they have. To show someone a single thread, use a [guest link](./guest-links.md) instead.

## Set up the machine

To have an agent do this, open **Settings → Sharing & access → People** and choose **Set up with an agent**. That writes a message for you to read, change and send.

T3 Code and everyone's work run as one Linux account that is used for nothing else. T3 Code gives each person a folder there, and `~` is that folder in their agents, terminals and Git.

As an administrator of the machine:

1. Create the account, with nothing in its home but these SSH settings, which make `ssh` and Git use the keys of whoever the work is for:

   ```sh
   sudo useradd --create-home --shell /bin/bash t3code
   sudo install -d -m 755 /home/t3code/.ssh
   sudo tee /home/t3code/.ssh/config >/dev/null <<'END'
   Host *
     IdentityFile ${HOME}/.ssh/id_ed25519
     IdentityFile ${HOME}/.ssh/id_ecdsa
     IdentityFile ${HOME}/.ssh/id_rsa
     UserKnownHostsFile ${HOME}/.ssh/known_hosts
     IdentityAgent SSH_AUTH_SOCK
     ControlPath none
   END
   ```

2. Make that home read-only for the account, so that no login ends up there for everyone. Only T3 Code's data and the projects stay writable:

   ```sh
   sudo chown -R root: /home/t3code
   sudo chmod 755 /home/t3code
   sudo install -d -o t3code -m 700 /home/t3code/.t3
   sudo install -d -o t3code /home/t3code/projects
   ```

3. Put the projects in `/home/t3code/projects`, owned by `t3code`.
4. Install agents, `gh` and T3 Code for everyone, such as in `/usr/local/bin`. Use the same build of T3 Code that your own environment runs. If `t3 serve --help` does not list `--shared`, that build cannot share.
5. Start T3 Code as `t3code`:

   ```sh
   sudo -iu t3code t3 serve --shared
   ```

   Have the machine run `t3 serve --shared` whenever it starts, for example from a systemd service with `User=t3code`. Keep keys and tokens out of its environment, and do not give the account `sudo`.

6. Make it reachable for everyone who takes part, over [T3 Connect, Tailscale or HTTPS](./remote-access.md). Then pair your own device, with T3 Connect or with a link from this command:

   ```sh
   sudo -iu t3code t3 pair --ttl 15m
   ```

Whoever pairs this way owns the environment.

`--shared` only takes an environment nobody has worked in, and it stays shared from then on. If something is in the way, the command ends and says what to do. T3 Code also checks the account's home at every later start. If it finds a login there, or could write one, everyone's work stops and **People** says what to move. Fix it and start T3 Code again.

## Add people

Open the shared environment's **Settings → Sharing & access → People**.

1. Choose **Change name** beside your own entry, so that others see who you are.
2. Under **Instructions for agents here**, write what every agent should know or avoid. It guides agents and does not restrict them.
3. Enter the other person's name and choose **Add person**.
4. Send them the link. It works once, for a day.

Until they use it, they show as **Not connected yet**. **New link** replaces a link that got lost.

When you get such a link, open it in a browser, or paste it into **Settings → Environments → Add environment** in your own T3 Code app. On iPhone, tap the link to open it in Z3, or choose **Open in Z3** on the page.

Then sign in to your own tools, once, as yourself. For Claude and Codex, choose **Sign in** under **Settings → Providers**. For other agents, Git and `gh`, use your own terminal in the shared environment. T3 Code never lends one person's login to another: if yours is missing, your turn fails.

**Link a device** gives someone a link for their next browser or phone. **Remove** signs out all of a person's devices, ends their links, stops their agents, terminals and whatever else they left running, and keeps what they wrote. Their folder stays too, under `people` in T3 Code's data folder, until an administrator deletes it. If you add them again, they start with an empty one.

## Your folder and its limits

- Install your own tools in `~/.local/bin`. Projects are not in `~`, but in the folder the administrator made for them.
- `ssh` reads the settings of the Linux account, not your `~/.ssh/config`. Your keys work under their usual names. Create one with `ssh-keygen -f ~/.ssh/id_ed25519`; without `-f`, the command looks in the wrong place.
- Everything runs as one Linux account, so commands that act on "all my processes", such as `pkill node`, also hit other people's.
- A program that replaces its own process title and environment, such as Redis, can keep running after its person is removed if they started it in the background.
- A few programs ignore `~` and look up the account's home instead, Java among them. They find no logins there and fail to save any.

## Start work there from your own computer

Once the shared environment is in your own T3 Code app, open its page from the row above the sidebar's search. **Let _your computer_ start work here as _you_** links the two, with the access level you choose. Your agents can then send tasks to the shared environment, as you. You still answer their questions and approvals there.

The link goes one way: nothing in the shared environment can reach your computer through T3 Code. A shared environment cannot link to others at all, and only its people's own links can connect to it; other apps cannot.

The same choice is in **Settings → Sharing & access → People** of the shared environment, where you can also unlink.

## Work beside each other

Every thread belongs to one person and runs their agent. You work in your own threads and can read everyone's.

- The sidebar and its search show your threads. For everyone's, open the environment from the row above the sidebar's search. Its page lists every thread there with its person, and you can filter by person or search. Threads that follow each other stand together. Offline, it shows the list from when it was last in sync.
- On the phone, switch between **My threads** and **All threads** instead.
- Someone else's thread is read-only, and reading it is quiet. You can **Stop** what its agent is doing now, or fork it.
- To work on the same thing, choose **Join**. You get a thread of your own in the same folder and branch, with your own agent, and the two threads [follow each other](./thread-sidebar.md#follow-another-thread): each shows what is said in the other, and each agent hears it the next time it starts to work. While your thread and theirs follow each other in the same folder, however that came about, the button says **Open your thread** instead. A thread of yours that only follows theirs does not count. If either stops following, **Join** gives you a new one.
- To only hear what happens in someone's thread, choose **Follow a thread…** from its menu and pick which of yours should follow it.
- Your thread shows as unread when something new is said in a thread of someone else that it follows, until you open it.
- Titles, settling, snoozing, pinning, archiving and deleting are each thread's own. When someone settles a thread that yours follows, you see a small line and yours stays open. To stop working beside someone, unfollow their thread, or settle or delete yours.
- Threads in the same folder share its files. Nobody can switch its branch while another thread's agent works in it, restore its files to an earlier point, or remove a worktree that someone's thread still uses.
- Questions and approvals notify only the person whose agent asks, and only they can answer. Others see that the agent waits for them.

## Shared and personal

| Shared by everyone                | Yours alone                            |
| --------------------------------- | -------------------------------------- |
| Projects, checkouts and worktrees | Agents, their logins and their context |
| Every thread, to read             | Your threads, to work in; terminals    |
| Instructions for agents           | Git author, Git and GitHub sign-in     |
|                                   | MCP servers set up in your own agent   |

Start a project's servers with its actions, or in a terminal. They run as you, and others can open them too. When you are removed, they stop.

Only the owner can change the environment's settings or add and remove people. MCP servers and logins saved in Settings reach only that person's agents. Launch arguments and environment variables you set for a provider can apply to everyone's agents, so put no logins in them.
