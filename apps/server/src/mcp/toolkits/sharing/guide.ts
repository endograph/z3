/** What `t3_sharing_read` tells an agent about preparing a machine that several people share. */
export const HOST_GUIDE = `Prepare a separate Linux machine: a VM, container host or server. The user's own environment, where you run, stays theirs alone. Do not copy their code, history, keys or logins to it unless they ask.

1. Ask what you do not know: where it should run, who takes part, which projects they need. If someone has a machine in mind, use that.
2. On it, create one new Linux account for T3 Code, such as t3code. Everyone's work runs as it, and T3 Code gives each person a folder of their own there for their logins. Do not create accounts for people. The account gets no sudo, and its home must hold no logins and be read-only to it:
     sudo useradd --create-home --shell /bin/bash t3code
     sudo install -d -m 755 /home/t3code/.ssh
     sudo tee /home/t3code/.ssh/config >/dev/null <<'END'
     Host *
       IdentityFile \${HOME}/.ssh/id_ed25519
       IdentityFile \${HOME}/.ssh/id_ecdsa
       IdentityFile \${HOME}/.ssh/id_rsa
       UserKnownHostsFile \${HOME}/.ssh/known_hosts
       IdentityAgent SSH_AUTH_SOCK
       ControlPath none
     END
     sudo chown -R root: /home/t3code
     sudo chmod 755 /home/t3code
     sudo install -d -o t3code -m 700 /home/t3code/.t3
     sudo install -d -o t3code /home/t3code/projects
   The SSH file makes ssh use the keys of whoever the work is for. Write it exactly like that, with \${HOME}.
3. Put the projects in /home/t3code/projects, owned by t3code, without credentials in their Git addresses.
4. Install T3 Code, the agents and gh for everyone, such as in /usr/local/bin, not in the account's home. Not every T3 Code build can share, even under the same version number. Install the one this environment runs: the same package, or the same source and commit built there. If you cannot tell which, ask. Start it with the machine, as t3code and without anyone's keys or tokens in its environment: t3 serve
5. Give it an address everyone who takes part can open: HTTPS or Tailscale.
6. Sign in to nothing there. Everyone signs in to their agents and Git themselves later, from inside T3 Code.

Then hand it over:

1. On the machine, read http://127.0.0.1:<port>/.well-known/t3/environment, not the address. capabilities.multiplayer must be true: otherwise that build cannot share, so replace it before you go on. Note its environmentId.
2. Call t3_sharing_request with that environmentId, host, and invite for the first person. It returns pairingFile, a private file on this machine.
3. Send the pairing output there without showing it, for example: ssh <machine> 'sudo -iu t3code t3 pair --ttl 1h' > "<pairingFile>"
   Print neither. If that fails, print only the error output.
4. Tell the user to finish in the card, and end your turn.`;
