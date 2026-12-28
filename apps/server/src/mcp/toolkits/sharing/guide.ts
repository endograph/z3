/** What `t3_sharing_read` tells an agent about preparing a machine that several people share. */
export const HOST_GUIDE = `This environment is the user's alone and cannot be shared. A shared one is a separate Linux machine: a VM, container host or server. Copy no code, history, keys or logins there unless they ask.

1. Ask what you do not know: where it should run and which projects it needs.
2. On it, create one Linux account for T3 Code. Everyone's work runs as it, and T3 Code gives each person a folder there for their logins. It gets no sudo, and its home must hold no logins and be read-only to it:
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
   Write the SSH file exactly like that, with \${HOME}: it makes ssh use the keys of whoever the work is for.
3. Put the projects in /home/t3code/projects, owned by t3code, without credentials in their Git addresses.
4. Install T3 Code, the agents and gh for everyone, such as in /usr/local/bin. Use the build of T3 Code this environment runs; if you cannot tell which, ask. If "t3 serve --help" has no --shared, it is another one.
5. Have the machine run this as t3code at every start, with nobody's keys or tokens in its environment: t3 serve --shared
   If it exits, it says why; fix that and start it again.
6. Give it an address everyone who takes part can open: T3 Connect, HTTPS or Tailscale.
7. Check it: http://127.0.0.1:<port>/.well-known/t3/environment answers there, and the log does not say "Sharing is held back".

Then connect it to the user, through T3 Connect or with a pairing link for that address, from: sudo -iu t3code t3 pair --ttl 15m
They become its owner and add the others themselves in Settings, under People. Sign in to nothing there, and never ask for the links they send to others.`;

export const ADD_PEOPLE_GUIDE =
  "Its owner adds people in Settings, Sharing & access, People, and sends each their link. Never ask for a link.";
