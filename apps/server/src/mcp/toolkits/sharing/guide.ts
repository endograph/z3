/** What `t3_sharing_read` tells an agent about the owner's own way to start agents and terminals. */
const LAUNCHER_GUIDE = `Optional, only if the owner asks for something stricter: a launcher. It is an executable at ~/.t3/launcher (in T3 Code's data folder) on that machine. T3 Code then starts every thread's agent and terminal as "launcher <command> <args...>", with the same folder and environment, and the launcher must exec the command. T3_PERSON (an id that never changes), T3_PERSON_NAME (free text) and T3CODE_THREAD_ID say whom and what it is for. This one gives each person their own HOME:
     #!/bin/sh
     if [ -n "$T3_PERSON" ]; then
       export HOME="$HOME/homes/$T3_PERSON"
       mkdir -p "$HOME" || exit 1
     fi
     exec "$@"
   Make it executable. It applies to agents and terminals started from then on. With this example each person signs in to Git and gh from their own terminal there, but keep one login in the ordinary home too: T3 Code's own Git and gh commands never go through the launcher and use it. It changes nothing about signing in to coding agents. One Codex process serves all threads of a person, so it has no thread id. A launcher separates mistakes; people here can still reach each other's files. If it cannot run, agents and terminals do not start and say so.`;

/** What it says when an owner wants a command-line tool limited. There is no setting on purpose. */
const TOOLS_GUIDE = `Optional, only if the owner asks to limit or adapt a command-line tool there, such as no personal GitHub sign-in, or gh only for some repositories. T3 Code has no setting for it; set it up on that machine:
   - Often enough: sign the tool in to an account made for the commons, with access to only what it needs, or do not install the tool.
   - Otherwise a wrapper: an executable with the tool's name, in a folder that comes before the real one on the PATH. It refuses or changes the commands the owner named, says why and what to do instead, and must exec the real tool, by its full path, for everything else. Have the machine's administrator own it, so that the commons' account cannot change it. If you lack those rights, give the user the script and the command to install it.
   - Check in an agent's shell and in a terminal that "command -v" finds the wrapper, and that T3 Code's own Git and gh commands still work: they may go through it too.
   - Offer the owner a line for "Instructions for agents here", in Settings under People, so agents know the rule.
   Say plainly that this prevents mistakes and is no security: people there can still use another copy of the tool, a token or an SSH key. What must never happen has to be stopped outside that account, by what the login may access or by the machine's firewall.`;

/** What it says about preparing a machine that several people share. */
export const HOST_GUIDE = `This environment is the user's alone and cannot become a commons. A commons is a shared environment on a separate machine: a VM, container host or server, with Linux or macOS. Everyone the owner adds can use every file, login and program its account can, so it must not be anyone's own computer account. Copy no code, history, keys or logins there unless they ask.

1. Ask what you do not know: what the commons is for and who it is for, where it should run and which projects it needs.
2. Use an ordinary account there that nobody uses for themselves, such as t3code, without sudo. Its home is everyone's.
3. As that account, put the projects in its home and install T3 Code, the agents and gh. Use the build of T3 Code this environment runs; if you cannot tell which, ask. If "t3 serve --help" has no --commons, it is another one.
4. Choose the address everyone who takes part will open, such as https://commons.example.com, and point it at the server there, over HTTPS or Tailscale. Ask the user if you do not know it. If they have none, they can get one below onz3.app: use auto as the address in step 5, once in the foreground. It prints a link and a code. Give both to the user, who approves it in their own browser; never open or approve it yourself, and tell them to approve only what they asked for. Then t3 commons-address prints the address. Tell them first that anyone can reach its sign-in page and that Cloudflare and whoever runs onz3.app could read the traffic.
5. Have the machine run this as that account at every start: t3 serve --commons --public-url <that address>
   A new commons does not start without --public-url, and inviting people by email works only at that address. Only if it is reached through T3 Connect alone or from the machine itself, use --public-url none. If it exits, it says why; fix that and start it again.
6. Check it: http://127.0.0.1:<port>/.well-known/t3/environment answers there.
7. Connect it to the user, through T3 Connect or with a pairing link for that address, from this command as that account: t3 pair --ttl 15m
   They become its owner and add the others themselves in Settings, under People. Never ask for the links they send to others. Suggest that they save what the commons is for there too, as its Purpose, and offer a short text from their answer in step 1. Other people and agents read it to decide what belongs there.
8. Each person signs in to their own coding agents, in Settings, under Providers. T3 Code keeps those sign-ins apart for Claude, Codex, Antigravity and Grok Build; other agents cannot run there. Everything else is common: recommend a Git author and a GitHub account or deploy key made for this environment, with access to only what it needs, instead of anyone's personal ones. The user signs in to those in a terminal there. Do not sign in yourself or ask for a password or key.

${TOOLS_GUIDE}

${LAUNCHER_GUIDE}`;

export const ADD_PEOPLE_GUIDE = `This environment is a commons. Its owner adds people in Settings, Sharing & access, People, and sends each their link. Never ask for a link. Each person signs in to their own coding agents, in Settings, under Providers, and never uses someone else's. GitHub, Git and all other logins here are common. If the owner cannot invite people by email, the server may not know the address people open. Tell them that a start with --public-url <that address> sets it. Whether, when and with which address is the owner's decision, as a restart interrupts everyone's work here: never restart the server on your own.

${TOOLS_GUIDE}

${LAUNCHER_GUIDE}`;
