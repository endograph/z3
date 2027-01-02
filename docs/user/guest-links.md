# Share a thread

Show someone a single thread, live, without giving them anything else on your machine. There are two ways:

- **Invite a person by email.** They sign in with that address and read the thread in Z3 or a browser, on as many devices as they like, until you remove them.
- **Create an anonymous link.** Whoever opens it first can read the thread in that one browser, for 24 hours.

Either way they only read. To work together with someone on one machine, use a [commons](./share-with-people.md) instead.

## Share

Choose **Sharing** in thread details or, on a phone, in the thread’s header menu. The number beside **Sharing** shows how many other people can open the thread. You can also choose **Share…** from the sidebar or command palette, or from the thread title menu on a computer.

A fuchsia dot appears on the send button. A two-person icon in the same color appears in the title bar on a computer or tablet, where it opens the sharing window, and, among your own threads, beside the time in the list. Both appear as soon as you invite someone, before they open the thread.

To invite a person, enter their email and name and choose **Invite**. People you invited before are suggested as you type. T3 Code sends no email: choose **Copy invitation link** and send it yourself. Only that person can use it, and it keeps working for them, so there is no harm in sending it again. Inviting needs a [sign-in service](./share-with-people.md#choose-how-people-sign-in), which Z3 builds name, and an `https://` address of the machine, given to `t3 serve` as `--public-url`.

For a link without a name, choose **Create anonymous link**. You can make several; they are listed as anon1, anon2 and so on. The name a visitor types is not checked. These links need two things:

- **Settings → Labs → Guest links** turned on. Turning it off pauses all links of that machine.
- [T3 Connect](./remote-access.md), with the machine online while someone reads.

**Remove** ends someone's access at once. **Settings → Sharing & access → Shared threads** lists everyone let into a thread of that machine. Nobody else can open an archived thread. Unarchive it, and it is open to the same people again.

In a commons, everyone there can read every thread, so the window lists them too. Only the owner can invite someone from outside. To give someone access to the whole commons, choose **Invite to commons** in that window.

**Copy link** in the thread's menu is something else: a [plain link](./z3-threads.md#thread-and-environment-links) that opens the thread only for people who already have access.

## What they can see

- **Visible**: Messages, files in the thread, agent replies, images, reasoning, plans, questions and command output, including everything from before you shared it. Only share threads you are comfortable showing.
- **A captain's thread**: Only what its chat shows you: your messages, what it told you and everything from before it became a captain. Not its own notes or its threads' reports. Those stay hidden from them after it stops being a captain, while you see everything again.
- **Not visible**: Your other threads, diffs, files, terminals and settings. They cannot send messages or answer questions and approvals.

If your thread [follows](./z3-threads.md#follow-another-thread) others:

- While an anonymous link works, the thread's agent hears nothing new from them, and their news starts no work.
- Someone invited by email does not change that, so your agent's replies may contain what it learned there.

## When someone invites you

Open the link. The page says where you can open the thread:

- **Continue in browser** works on any device.
- **Open in Z3** opens the app on an iPhone, iPad or Mac; on an iPhone or iPad it comes first. You can also paste the link into **Settings → Environments → Add environment**, or scan it there as a QR code on a phone.

Sign in with the email address you were invited with. If you used another one, choose **Try another email**. The thread then stands under **Shared with you** in the sidebar, or in the list of threads on a phone. To read it on another device, open the same link there.

What you can do with it:

- Read along.
- **Watch thread** to see when something new is said.
- **Follow with one of my threads…**, if your app is connected to an environment of your own. Your agent then hears what is said there. This links the two environments so that yours can read what was shared with you, and nothing more.

When your access ends, the app says so.
