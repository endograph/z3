// oxlint-disable effecttsgo/node-builtin-import -- A lab script drives a real server and reports to the terminal.
/**
 * Two people with logins and one without work at the same time as one Linux account:
 *   node scripts/multiplayer/logins.ts [--dir /tmp/z3-logins] [--port 4420]
 * MOCKED: the provider and gh. REAL: the server, ssh and its server, tmux, screen, gpg, Git,
 * terminals and processes. Needs the account's own ~/.ssh/config from docs/user/share-with-people.md.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";

import { check, finish, known, refused, section, sharing, stopped } from "./checks.ts";
import {
  agentLog,
  as,
  Device,
  folderOf,
  housed,
  Lab,
  people,
  type Person,
  processes,
  until,
} from "./lab.ts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    dir: { type: "string", default: "/tmp/z3-logins" },
    port: { type: "string", default: "4420" },
  },
});
const port = Number(options.port);
const lab = new Lab(options.dir, port);
const SSH_PORT = port + 2;
const ROUNDS = 3;
const commandId = () => CommandId.make(NodeCrypto.randomUUID());
const inLab = (name: string) => NodePath.join(lab.dir, name);
const isRunning = (pid: number) => NodeFS.existsSync(`/proc/${pid}`);

/** Says who a command would act as, through each tool that could mix people up. */
const PROBE = `
echo "who=$(cat ~/.who)"
echo "label=$T3_PERSON"
echo "thread=\${T3CODE_THREAD_ID:+labelled}"
echo "git=$(git config user.email)"
echo "gh=$(gh auth token 2>/dev/null)"
echo "ssh=$(ssh -T -o BatchMode=yes -o StrictHostKeyChecking=accept-new -p ${SSH_PORT} 127.0.0.1 2>&1 | grep -E "^key=|denied")"
echo "tmux=$(tmux list-sessions -F '#{session_name}' 2>/dev/null | paste -sd,)"
echo "screen=$(screen -ls 2>/dev/null | grep -o '[0-9]\\.[a-z-]*' | cut -d. -f2 | paste -sd,)"
echo "gpg=$(gpg --list-secret-keys --with-colons 2>/dev/null | grep ^uid | cut -d: -f10 | paste -sd,)"
echo "agent=$(gpg-connect-agent --no-autostart 'getinfo socket_name' /bye 2>/dev/null | sed -n 's/^D //p')"
echo "session-bus=$DBUS_SESSION_BUS_ADDRESS"
`;
const fields = (text: string) =>
  Object.fromEntries(
    [...text.matchAll(/^([a-z-]+)=(.*?)\r?$/gm)].map(([, name, value]) => [name!, value!]),
  );
const expected = (user: Person) => {
  const { memberId, home } = folderOf(user);
  const person = people.find((entry) => entry.user === user)!;
  const has = user !== "carol";
  return {
    who: user,
    label: memberId,
    thread: "labelled",
    git: has ? person.email : "",
    gh: has ? `token-of-${user}` : "",
    ssh: has ? `key=${user}` : /Permission denied/,
    tmux: has ? `${user}-session` : "",
    screen: has ? `${user}-screen` : "",
    gpg: has ? person.email : "",
    agent: has ? `${home}/.gnupg/S.gpg-agent` : "",
    "session-bus": "disabled:",
  };
};
/** What does not say what it should for this person. */
const wrong = (user: Person, text: string) => {
  const found = fields(text);
  return Object.entries(expected(user)).flatMap(([name, value]) => {
    const actual = found[name]?.replace("/./", "/");
    const matches = typeof value === "string" ? actual === value : value.test(actual ?? "");
    return matches ? [] : [{ user, name, value: String(value), actual }];
  });
};

/** Found by what they are, not by the label the server goes by. */
const ownedBy = (user: Person) => {
  const home = folderOf(user).home;
  return NodeFS.readdirSync("/proc").flatMap((name) => {
    const pid = Number(name);
    if (!Number.isInteger(pid)) return [];
    try {
      const command = NodeFS.readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ");
      const environment = (() => {
        try {
          return NodeFS.readFileSync(`/proc/${pid}/environ`, "utf8");
        } catch {
          return "";
        }
      })();
      return `${environment}\0`.includes(`HOME=${home}\0`) || command.includes(`${home}/`)
        ? [{ pid, command }]
        : [];
    } catch {
      return [];
    }
  });
};

let sshd: NodeChildProcess.ChildProcess | undefined;
const startSshd = async () => {
  const keys = await Promise.all(
    (["alice", "bob"] as const).map(async (user) => {
      await as(user, "ssh-keygen -q -t ed25519 -N '' -f ~/.ssh/id_ed25519");
      return `command="echo key=${user}" ${await as(user, "cat ~/.ssh/id_ed25519.pub")}`;
    }),
  );
  NodeFS.writeFileSync(inLab("sshd.keys"), `${keys.join("\n")}\n`);
  await as("alice", `ssh-keygen -q -t ed25519 -N '' -f '${inLab("sshd.host")}'`);
  NodeFS.writeFileSync(
    inLab("sshd.conf"),
    [
      `Port ${SSH_PORT}`,
      "ListenAddress 127.0.0.1",
      `HostKey ${inLab("sshd.host")}`,
      `AuthorizedKeysFile ${inLab("sshd.keys")}`,
      "StrictModes no",
      "UsePAM no",
      "PidFile none",
      "MaxStartups 100",
    ].join("\n"),
  );
  sshd = NodeChildProcess.spawn("/usr/sbin/sshd", ["-f", inLab("sshd.conf"), "-D"], {
    stdio: "ignore",
  });
};

try {
  await lab.prepare();
  NodeFS.writeFileSync(inLab("probe.sh"), PROBE);
  await lab.start();
  const a = await lab.owner("A");
  const project = await a.setUp(lab.project);
  await lab.share(a);
  const aState = sharing(a);
  const join = async (user: Person) => {
    const { token } = await a.run({
      type: "invite",
      name: user,
      requiresApproval: false,
      ttlMinutes: 10,
    });
    const { credential } = await lab.join({ token: token! });
    const device = await Device.connect(lab, user, (await lab.pair(credential!))!);
    await lab.moveIn(user, (await known(sharing(device))).people.me);
    return device;
  };
  const b = await join("bob");
  const c = await join("carol");
  await as("carol", "rm -r .agent-double/login .gh-double .gitconfig");
  await startSshd();
  const threads = {
    alice: await a.newThread(project, "Alice's"),
    bob: await b.newThread(project, "Bob's"),
    carol: await c.newThread(project, "Carol's"),
  };
  const everyone = [
    ["alice", a],
    ["bob", b],
    ["carol", c],
  ] as const;

  section("Each starts programs that stay");
  /** Detached in different ways, as people and their tools do. */
  const stays = (user: Person) =>
    [
      `tmux new-session -d -s ${user}-session 'exec sleep 7${user.length}01'`,
      `screen -dmS ${user}-screen sleep 7${user.length}02`,
      `gpg --batch --quiet --passphrase '' --quick-generate-key ${user}@lab.invalid 2>/dev/null`,
      "(setsid sleep 70003 >/dev/null 2>&1 &)",
      "(setsid setsid sh -c 'sleep 70004 & sleep 70005' >/dev/null 2>&1 &)",
      "nohup sleep 70006 >/dev/null 2>&1 &",
    ].join("\n");
  for (const user of ["alice", "bob"] as const)
    NodeFS.writeFileSync(inLab(`stays-${user}.sh`), stays(user));
  await Promise.all([
    a.shell(threads.alice, lab.project, `bash ${inLab("stays-alice.sh")}`),
    b.shell(threads.bob, lab.project, `bash ${inLab("stays-bob.sh")}`),
  ]);
  const LASTING = [
    /^sleep 7\d01/,
    /^sleep 7\d02/,
    /70003/,
    /70004/,
    /70005/,
    /70006/,
    /gpg-agent/,
    /tmux/,
    /SCREEN/,
  ];
  const missingFrom = (user: Person) =>
    LASTING.filter((what) => !ownedBy(user).some(({ command }) => what.test(command))).map(String);
  await until(
    "both people's programs",
    () => [...missingFrom("alice"), ...missingFrom("bob")].length === 0,
    20,
  ).catch(() => {});
  check(
    "tmux, screen, gpg-agent and detached commands of both run side by side",
    missingFrom("alice").length === 0 && missingFrom("bob").length === 0,
    { alice: missingFrom("alice"), bob: missingFrom("bob"), found: ownedBy("bob") },
  );

  section("Three people at once");
  const mistakes: unknown[] = [];
  for (let round = 1; round <= ROUNDS; round += 1) {
    const go = inLab(`go-${round}`);
    const agents = everyone.slice(0, 2).map(async ([user, device]) => {
      await device.send(threads[user], `HOLD ${go}\nRUN bash ${inLab("probe.sh")}`);
      mistakes.push(...wrong(user, await device.settled(threads[user], round)));
    });
    const failing = c
      .send(threads.carol, "RUN cat ~/.who")
      .then(() => c.settled(threads.carol, round));
    await until("both agents", () =>
      (["alice", "bob"] as const).every((user) =>
        processes(user).some((entry) => entry.includes("sleep 100000")),
      ),
    );
    NodeFS.writeFileSync(go, "");
    const shells = everyone.map(async ([user, device]) => {
      const { text } = await device.shell(threads[user], lab.project, `bash ${inLab("probe.sh")}`);
      mistakes.push(...wrong(user, text));
    });
    await Promise.all([...agents, ...shells, failing]);
  }
  check(
    `agents and terminals each found only their person's ssh, gpg, tmux, screen, Git and gh, ${ROUNDS} times over`,
    mistakes.length === 0,
    mistakes,
  );
  const carols = (await c.projection(threads.carol)).runs;
  check(
    "each turn of the one without a login failed, and no agent answered it",
    carols.length === ROUNDS && carols.every((run) => run.status === "failed"),
    carols.map((run) => run.status),
  );
  check(
    "their folders hold only what is theirs",
    (
      await Promise.all(
        (["alice", "bob", "carol"] as const).map(async (user) =>
          (await agentLog(user)).every(
            (entry) =>
              entry.event !== "launch" ||
              (entry.person === folderOf(user).memberId && entry.home === folderOf(user).home),
          ),
        ),
      )
    ).every(Boolean),
  );
  check(
    "an ssh server's key is remembered in the folder of whoever connected",
    (await as("alice", "wc -l < .ssh/known_hosts")) !== "0" &&
      (await as("carol", "wc -l < .ssh/known_hosts")) !== "0" &&
      NodeFS.readdirSync(lab.accountHome).length === 0,
  );

  section("Commit authors");
  const commit = async (user: Person, device: Device) => {
    const file = `${user}.txt`;
    const { text } = await device.shell(
      threads[user],
      lab.project,
      `echo ${user} > ${file} && git add ${file} && git commit -qm 'From ${user}' ${file}; git --no-pager log -1 --format=%ae -- ${file}`,
    );
    return text;
  };
  const byAlice = await commit("alice", a);
  const byBob = await commit("bob", b);
  const byCarol = await commit("carol", c);
  check(
    "a commit from a terminal is its person's",
    /[\r\n]alice@lab/.test(byAlice) && /[\r\n]bob@lab/.test(byBob),
    { byAlice, byBob },
  );
  check(
    "without a name Git refuses to commit instead of making one up",
    /Please tell me who you are|no email was given/i.test(byCarol) &&
      !/[\r\n]carol@lab/.test(byCarol),
    byCarol,
  );
  await as("alice", `cd '${lab.project}' && git rm -q --cached carol.txt && rm carol.txt`);

  section("Delegated work, both at once");
  const delegated = await Promise.all(
    everyone.slice(0, 2).map(async ([user, device]) => {
      await device.send(threads[user], `DELEGATE RUN cat ~/.who #from-${user}`);
      return until(`${user}'s delegated agent`, async () =>
        (await agentLog(user)).find(
          (entry) =>
            entry.event === "prompt" &&
            entry.text.includes(`#from-${user}`) &&
            !entry.text.includes("DELEGATE"),
        ),
      ).catch(() => undefined);
    }),
  );
  check(
    "each delegated agent works for whoever delegated",
    delegated[0]?.user === "alice" && delegated[1]?.user === "bob",
    delegated,
  );
  const settledThreads = everyone
    .slice(0, 2)
    .map(([user, device]) => device.settled(threads[user], ROUNDS + 1));
  await Promise.all(settledThreads);

  section("Two people in one worktree");
  const worktree = inLab("worktree");
  await as("alice", `cd '${lab.project}' && git worktree add -q -b together '${worktree}'`);
  const place = (device: Device, threadId: ThreadId) =>
    device.dispatch({
      type: "thread.metadata.update",
      commandId: commandId(),
      threadId,
      branch: "together",
      worktreePath: worktree,
    });
  const inWorktree = {
    alice: await a.newThread(project, "Alice in the worktree"),
    bob: await b.newThread(project, "Bob in the worktree"),
  };
  await place(a, inWorktree.alice);
  await place(b, inWorktree.bob);
  const write = async (user: "alice" | "bob", device: Device, command: string, turn: number) => {
    await device.send(inWorktree[user], `RUN umask 022; ${command}`);
    return device.settled(inWorktree[user], turn);
  };
  await write("alice", a, "mkdir -m 0755 built && echo one > built/a.txt", 1);
  await write(
    "bob",
    b,
    "echo two >> built/a.txt && mkdir -m 0755 built/deep && echo x > built/deep/b.txt",
    1,
  );
  await write(
    "alice",
    a,
    "echo three >> built/deep/b.txt && rm built/a.txt && echo four > built/deep/c.txt",
    2,
  );
  check(
    "both change and delete each other's files in folders of mode 0755",
    NodeFS.readFileSync(NodePath.join(worktree, "built/deep/b.txt"), "utf8") === "x\nthree\n" &&
      !NodeFS.existsSync(NodePath.join(worktree, "built/a.txt")) &&
      (NodeFS.statSync(NodePath.join(worktree, "built")).mode & 0o777) === 0o755,
  );
  const removeWorktree = (device: Device) =>
    device.call((client) =>
      client["vcs.removeWorktree"]({ cwd: lab.project, path: worktree, force: true }),
    );
  await a.dispatch({ type: "thread.delete", commandId: commandId(), threadId: inWorktree.alice });
  const early = await refused(removeWorktree(b));
  await b.dispatch({ type: "thread.delete", commandId: commandId(), threadId: inWorktree.bob });
  const late = await refused(removeWorktree(b));
  check(
    "it goes once neither uses it, with all that both wrote",
    early !== undefined && late === undefined && !NodeFS.existsSync(worktree),
    { early, late },
  );

  section("Removing one of them mid-run");
  await a.send(threads.alice, `HOLD ${inLab("later")}\nSAY Alice's went on.`);
  await b.send(threads.bob, `HOLD ${inLab("never")}`);
  // Names the other's folder in its command line, and is still its own person's.
  const reader = await a.shell(
    threads.alice,
    lab.project,
    `touch '${folderOf("bob").home}/notes'; (setsid tail -f '${folderOf("bob").home}/notes' >/dev/null 2>&1 &)`,
  );
  void reader;
  await until("both agents", () =>
    (["alice", "bob"] as const).every((user) =>
      processes(user).some((entry) => entry.includes("sleep 100000")),
    ),
  );
  const readerPid = ownedBy("alice").find(({ command }) => command.startsWith("tail -f"))?.pid;
  const bobs = ownedBy("bob").filter(({ pid }) => pid !== readerPid);
  const others = [...ownedBy("alice"), ...ownedBy("carol")];
  check(
    "both have a running agent and detached programs",
    readerPid !== undefined &&
      bobs.length >= LASTING.length &&
      others.length >= LASTING.length &&
      missingFrom("bob").length === 0,
    { bobs, others },
  );
  const { memberId: bobId } = folderOf("bob");
  await a.run({ type: "member.remove", memberId: bobId });
  await until("the removal", () =>
    aState()?.people.members.some((member) => member.id === bobId && member.removed),
  );
  await until("their end", () => bobs.every(({ pid }) => !isRunning(pid)), 10).catch(() => {});
  check(
    "every process of the removed person has ended, detached or not",
    bobs.every(({ pid }) => !isRunning(pid)),
    bobs.filter(({ pid }) => isRunning(pid)),
  );
  check(
    "and none of anybody else's",
    others.every(({ pid }) => isRunning(pid)) &&
      isRunning(sshd!.pid!) &&
      missingFrom("alice").length === 0,
    others.filter(({ pid }) => !isRunning(pid)),
  );
  NodeFS.writeFileSync(inLab("later"), "");
  check(
    "Alice's agent finishes",
    (await a.settled(threads.alice, ROUNDS + 2)).includes("Alice's went on"),
  );
  await Promise.all([a.disconnect(), b.disconnect(), c.disconnect()]);
} catch (error) {
  stopped(error);
} finally {
  sshd?.kill();
  await lab.stop();
  // What they left running outlives the server, as it does for one person.
  for (const { pid } of housed().flatMap(ownedBy)) process.kill(pid, "SIGKILL");
}
finish(lab);
