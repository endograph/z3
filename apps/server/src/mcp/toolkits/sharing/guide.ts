/** What `t3_sharing_read` tells an agent about preparing a machine that several people share. */
export const HOST_GUIDE = `Prepare a separate Linux machine: a VM, container host or server. The user's own environment, where you run, stays theirs alone. Do not copy their code, history, keys or logins to it unless they ask.

1. Ask what you do not know: where it should run, who takes part, which projects they need. If someone has a machine in mind, use that.
2. On it, create new Linux accounts: one for each person, the user included; one for shared project servers; one that only runs T3 Code. Never reuse an account someone else had, since its files and logins stay in it. Put all in one group that can write to the projects, with default ACLs (package acl) so new files stay that way.
3. Let only T3 Code's account act as the others. In sudoers, with the original sudo rather than sudo-rs:
     <t3 account> ALL=(<the other accounts>) NOPASSWD:SETENV: ALL
     Defaults:<t3 account> closefrom_override
   Nobody else gets sudo without a password.
4. Install T3 Code, the agents and gh where every account can run them, outside home folders. Not every T3 Code build can share, even under the same version number. Install the one this environment runs: the same package, or the same source and commit built there. If you cannot tell which, ask. Keep its data outside home folders too. It starts with the machine as its own account: t3 serve --base-dir <folder>
5. Give it an address everyone who takes part can open: HTTPS or Tailscale.
6. Check that each account can write to a project and that none can read T3 Code's data. Everyone signs in to their agents and Git there themselves, later.

Then hand it over:

1. On the machine, read http://127.0.0.1:<port>/.well-known/t3/environment, not the address. capabilities.multiplayer must be true: otherwise that build cannot share, so replace it before you go on. Note its environmentId.
2. Call t3_sharing_request with that environmentId, host, and invite for the first person. It returns pairingFile, a private file on this machine.
3. Send the pairing output there without showing it, for example: ssh <machine> 'sudo -u <t3 account> t3 pair --base-dir <folder> --ttl 1h' > "<pairingFile>"
   Print neither. If that fails, print only the error output.
4. Tell the user to finish in the card, and end your turn.`;
