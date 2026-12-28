# Work with other people

Share one environment with people you trust. Everyone sees the same projects and threads, and each person works in threads of their own, with their own agent and logins.

The shared environment runs on a Linux machine. People use it in the web app that machine hosts, or add it to their own T3 Code web or desktop app. Sharing covers the whole environment: everyone in it can read every thread, including those from before you turned on sharing, and change the shared checkouts. To show someone a single thread, use a [guest link](./guest-links.md).

Share a machine you set up for it rather than your own. Your own environment stays personal, and an environment that is [linked](./remote-access.md) to others cannot be shared until you unlink it.

## Prepare the machine

To have an agent do this, ask in any thread of your own environment, such as "Set up a shared environment on a new VM and invite Sam". The agent asks what it needs to know, prepares the machine with its own tools, and then shows a card in the thread. Check the machine and confirm. Your invitation link appears in the card for you alone: agents never see it, and it is not saved in the conversation. Send it yourself.

The card also lets the other person in, replaces a link and takes an invitation back. For an environment that is already shared, ask for just the invitation. **Settings → Sharing & access → People → Set up with an agent** starts the same request.

T3 Code and everyone's work run as one Linux account that is used for nothing else. T3 Code gives each person a folder there, and `~` is that folder in their agents, terminals and Git. Logins live in it, so each person signs in once, as themselves. For Claude and Codex, choose **Sign in** under **Settings → Providers**. For other agents, Git and `gh`, use your own terminal in the shared environment. T3 Code never lends one person's login to another: if yours is missing, your turn fails.

This prevents mix-ups between people who trust each other. It keeps nothing secret from them: anyone there could open someone else's folder if they tried.

As an administrator of the host:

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
4. Install agents, `gh` and T3 Code for everyone, such as in `/usr/local/bin`. Use the same build of T3 Code that your own environment runs. Another one may not be able to share, even with the same version number.
5. Run `t3 serve` as `t3code` whenever the machine starts, for example from a systemd service with `User=t3code`. Keep keys and tokens out of its environment, and do not give the account `sudo`.

T3 Code checks the account's home when you turn on sharing and whenever it starts. If it finds a login there, or could write one, everyone's work stops and **People** says what to move. Fix it and choose **Check again**.

## Share and invite

1. Open **Settings → Sharing & access → People**, enter your name and choose **Turn on sharing**.
2. Under **Instructions for agents here**, write what every agent should know or avoid. It guides agents and does not restrict them.
3. Enter the other person's name and choose **Create invitation**.
4. Send them the link. It works once and expires.

The link shows what they join, who runs it and your instructions before they accept. On iPhone, tap the link to open the invitation in Z3. If the browser opens, choose **Open in Z3** or join in the browser. You can also paste the link into **Settings → Environments → Add environment**.

With **Ask me before they get in**, the other person sees a code after opening the link. Approve them when they read you the same code.

**Link a device** gives someone a link for their next browser or phone. **Remove** signs out all of a person's devices, ends their links, stops their agents, terminals and whatever else they left running, and keeps what they wrote. Their folder stays too, under `people` in T3 Code's data folder, until an administrator deletes it. If you invite them again, they start with an empty one.

## Your folder and its limits

- Install your own tools in `~/.local/bin`. Projects are not in `~`, but in the folder the administrator made for them.
- `ssh` reads the settings of the Linux account, not your `~/.ssh/config`. Your keys work under their usual names. Create one with `ssh-keygen -f ~/.ssh/id_ed25519`; without `-f`, the command looks in the wrong place.
- Everything runs as one Linux account, so commands that act on "all my processes", such as `pkill node`, also hit other people's.
- A program that replaces its own process title and environment, such as Redis, can keep running after its person is removed if they started it in the background.
- A few programs ignore `~` and look up the account's home instead, Java among them. They find no logins there and fail to save any.

## Start work there from your own computer

When you join from your own T3 Code app, **Let _your computer_ start work here as _you_** is already checked. Your agents can then send tasks to the shared environment, as you and with the access level you choose. You still answer their questions and approvals there.

The link goes one way: nothing in the shared environment can reach your computer through T3 Code. A shared environment cannot link to others at all, and only its people's own links can connect to it; other apps cannot.

Linking never decides whether you are in. If it fails, or you left it out, use **Settings → Sharing & access → People** of the shared environment to link, try again or unlink.

## Work beside each other

Every thread belongs to one person and runs their agent. You work in your own threads and can read everyone's.

- The sidebar and its search show your threads. For everyone's, open the environment from the row above the sidebar's search. Its page lists every thread there with its person, and you can filter by person or search. Threads that follow each other stand together. Offline, it shows the list from when it was last in sync.
- On the phone, switch between **My threads** and **All threads** instead.
- Someone else's thread is read-only, and reading it is quiet. You can **Stop** what its agent is doing now, or fork it.
- To work on the same thing, choose **Join**. You get a thread of your own in the same folder and branch, with your own agent, and the two threads [follow each other](./thread-sidebar.md#follow-another-thread): each shows what is said in the other, and each agent hears it the next time it starts to work. From then on the button says **Open your thread**.
- To only hear what happens in someone's thread, choose **Follow a thread…** from its menu and pick which of yours should follow it.
- Your thread shows as unread when something new is said in a thread of someone else that it follows, until you open it.
- Titles, settling, snoozing, pinning, archiving and deleting are each thread's own. When someone settles a thread that yours follows, you see a small line and yours stays open. To stop working beside someone, unfollow their thread, or settle or delete yours.
- Threads in the same folder share its files. Nobody can switch its branch while another thread's agent works in it, restore its files to an earlier point, or remove a worktree that someone's thread still uses.
- Questions and approvals notify only the person whose agent asks, and only they can answer. Others see that the agent waits for them.

## Shared and personal

| Shared by everyone                        | Yours alone                            |
| ----------------------------------------- | -------------------------------------- |
| Projects, checkouts and worktrees         | Agents, their logins and their context |
| Every thread, to read                     | Your threads, to work in; terminals    |
| Project servers under **Shared services** | Git author, Git and GitHub sign-in     |
| Instructions for agents                   | MCP servers set up in your own agent   |

Under **Shared services** at the top of a thread, start a project's actions or type a command. It runs once for everyone, in a folder without anyone's logins, and anyone can read its output, stop it or start it again. It does not start again by itself when T3 Code restarts. The same action started from the thread's details runs in your own terminal instead.

Only the person who runs the environment can change its settings or invite and remove people. MCP servers and logins saved in Settings reach only that person's agents. Launch arguments and environment variables you set for a provider can apply to everyone's agents, so put no logins in them.
