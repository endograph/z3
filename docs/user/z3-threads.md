# Threads in Z3

Use a separate thread for each task. Choose **New worktree** when a task needs its own Git branch and working directory; threads sharing a checkout share its branch, so T3 Code blocks branch switches while one is running.

## Filter the thread list

On web and desktop, click the workspace name at the left of the search row or press **⌘⌥J** on Mac or **Ctrl+Alt+J** on Windows and Linux. You can also search for a saved workspace by name in the command palette. Switching workspaces keeps the current thread open and updates the sidebar and its search results. Choose **Home** to clear the filters. Bots and Attention stay global.

Choose a project in the workspace picker for a quick **Custom** view, or click **Custom filters** between Search and New thread to combine people, projects and environments. If you have multiple environments, expand **All environments** and uncheck the ones you want to hide. This also hides their drafts and search results. Check **All environments** to show everything again.

The app remembers your choices on this device. New environments appear by default. If you hide the last environment that contains your selected project, the filter switches to **All projects**. If you uncheck every environment, the app remembers the project and restores it when you select an environment that contains it.

On mobile, tap the filter beside Search.

**Me** includes your threads and the ones you watch, across all projects and environments. Choose **Everyone** to include other people's threads, or select individual people. Choose projects and environments to narrow the list, then tap **Apply**.

Choose **Add OR group** to include threads that match another set of filters. A thread must match all three fields in at least one group. For example, choose **Everyone** and a project in the first group, then choose **Everyone** and a commons under **Environments** in the second. Threads that match both appear once. **Remove group** drops one set of filters, and **Reset** returns to a single **Me** group.

On mobile, to keep a view on this device, choose **Save as workspace**, accept or edit the suggested name and tap **Apply**. Tap the workspace name next to **z3** to switch views. Unsaved filters appear as **Custom** until you change filters or switch workspaces. **Home** restores the original view. On iPhone and iPad, you can also pull the Attention handle inward and down to open Workspaces. The bots row stays visible across workspaces. Deleting a workspace leaves its threads and watches alone.

You can also ask an agent on your server to create, list, rename, change or delete saved chat workspaces. For example, “Save a chat workspace called Launch with everyone’s threads in the Storefront project or the Design commons.” The server where you ask owns the workspace. Server workspaces appear on desktop, web and mobile. When you have multiple servers, the picker shows which one owns each workspace. Ask an agent on that server to change it. Your phone can be offline while the agent works.

Selecting a workspace affects only that device. If the agent changes the selected workspace, its filters update when the device syncs. Deleting it returns that device to **Home**. The agent can’t see or change workspaces you saved only on your device.

On mobile, tap the **@name** on another person’s thread to see their threads you watch, follows between your threads and theirs, and threads you’ve shared with them in that commons. Anonymous links don’t identify a recipient. Tap the thread title to open the conversation.

## Find and organize work

- Search by title, branch, PR, project or message with `Cmd/Ctrl+K` or mobile thread search. Quote an exact phrase. Missing results? On web or desktop check the workspace filters beside Search. Drag the left window edge to restore a hidden sidebar.
- **Choose a row style** (web/desktop): Thread rows are **Compact** by default: icons for the project, provider, environment and pull request on one line, then the title. Hover an icon to see its name, or the pull request's number and title. Each environment's icon has its own color. To get back the three-line rows with written names, as in T3 Code, choose **Classic** in **Settings → Appearance → Sidebar thread rows**. **Customize** there lets you arrange the rows yourself, or show an item such as the pull request with its number, and your own arrangement shows as **Custom**. You can also ask an agent for either style, which changes the rows on all your devices.
- **Add your first bot**: Until you have a bot, **Add a bot** stands at the top of the list. It opens a list of your threads to pick one from. You can also choose **Make bot** in any thread's menu. To add more on web and desktop, right-click the row of bots and choose **Add a new bot**.
- **Turn bots or Tide off**: Both are switches in **Settings → Appearance**, saved on each device. With **Bots** off, bots keep running and are listed with your other threads. Their marks, pictures and order come back when you turn it on again. With **Tide** off, the strip at the right edge, its shortcut and the pull from the edge on iPhone and iPad are gone.
- On web and desktop, hold `Cmd` or `Ctrl` and click the project, provider or environment on a thread row to open its page. Elsewhere on the row, the same shortcut selects the thread.
- **Copy reference** prefers the PR. Use **Copy link** for the conversation or **Copy other → Thread ID** for scripts.
- **Bots that are captains**: A bot you also made a captain has a small captain icon on its picture and its row: a ship's wheel on web and desktop, a stack on mobile.
- **See all bots** (mobile): Up to two bots that work, need you or have news show as one-line rows below the faces. Pull the area down, from the faces, those rows or the small handle below them, until every bot shows as a row. If they do not all fit, scroll the rows. The threads below keep scrolling. Push the area back up to close it, or tap the arrow at its right to open and close it. When every bot already shows as a row, there is no handle or arrow.
- **Arrange bots**: On web and desktop, drag a bot's row, or drag its picture in the row of bots to open a grid of all of them. **Move up** and **Move down** are in its menu. On mobile, use **Bots** in **Arrange threads**. Bots you have not placed come last. The order syncs across devices; for another person's bot it stays on the device where you set it.

## Watch a thread

Choose **Watch thread** from the thread's menu or the command palette. On a phone, tap the thread title for the menu. This puts it in your main list. When you watch someone else’s thread in a [commons](./share-with-people.md), their @name appears before the title and an eye appears beside the provider. Your own threads keep their usual titles. You can watch threads you can already read across connected environments.

A dot marks a new message or result. Open the thread to clear your dot. Your agent receives nothing, and the other person's unread marks stay their own. Each environment saves your watches and read positions for your membership. They sync across your paired devices. On older servers and read-only connections, watches stay on this device. Choose **Unwatch thread** to stop.

## Follow another thread

Let one thread keep up with another. Its agent hears what happened in the followed thread the next time it works, so you don't have to retell it. If you want, news can also start work by itself: tell a thread "when the API changes there, update the client here", and it does so when the news comes.

In the thread list, a small graph icon marks each thread that follows another or is followed. Select it to see **Connections**: the thread in the middle, those it is connected to around it, and arrows pointing from the thread that follows to the one it follows. Small gray dots are threads those are connected to, up to five for each. Select any of them to open it when it’s available on your device. **Details** lists the same threads with their settings.

On web and desktop, choose **Follow a thread…** from the thread's menu, the link button at its top or the command palette, or the link button on a row of an environment's page. Pick which thread follows which, then an existing thread or **New thread that follows it**. You can also ask an agent to do it.

On mobile, tap the thread title and choose **Followed threads**, or open it from the command palette. If it already has connections, open **Details** first. Choose **Follow a thread…** to bring updates here, or **Follow from another thread…** to send this thread’s updates to one of yours. Tap the × beside a thread to unfollow it.

- **What arrives**: What is asked in the followed thread and what its agent answers. Your agent reads it as information. It never counts as a request from you.
- **What you see**: One gray line between your messages with that thread's title and how much was said, however much arrives before you write again or your agent does some work. Select it to read what was said or to open the thread. The line also says when the followed thread is working or waits for you. Where news started a turn and your agent had nothing to do, the line holds its short answer too.
- **When**: News waits and comes along with your next message. It starts nothing.
- **Start work on news**: Turn this on when you follow a thread, or later beside it in the list. Once the followed thread has been quiet for two minutes, everything new starts one turn. If your thread is working, that waits until it is done. A settled, archived or snoozed thread is left alone.
- **Two threads can follow each other**: A turn that news started never starts another one elsewhere. What it said still arrives with the next turn.

An agent that you ask to follow a thread turns this on only when you want something done as soon as news comes. The link button at the top of the thread lists what it follows and what follows it. Unfollow there.

### Budget

Where news starts work, each thread may start 20 turns a day from news and read about 50,000 tokens of it in them. Every turn also reads the thread's own conversation again, so the number of turns matters as much as the amount of news. When either is used up, news waits for your next message, and the link button's list says until when. Change both there, and how long a thread has to be quiet. An agent can lower its budget but not raise it.

On mobile, open **Followed threads** in the thread receiving updates, then **Details**. Turn on **Start work on news** beside a thread you follow. Choose **Change the budget** to adjust the limits and quiet time. Set turns or tokens to zero to pause automatic work without unfollowing.

### Threads on other machines

A thread can follow one on any machine that its own [links to](./remote-access.md#link-another-environment), including a [commons](./share-with-people.md). It works in the direction of the link only.

- When other people can write in the followed thread's environment and not in yours, you have to accept that first. Their text will reach an agent that can use everything on your computer, and someone could use it to talk the agent into something you do not want. An agent can ask for such a follow, but only you can accept it. Accepting that news arrives does not accept that it starts work: you are asked again when you turn that on.
- News from a linked machine takes up to a minute longer. If the machine is away, nothing is lost: your thread catches up when it is back. If you unlink it, news that already came is held back too, and arrives if you link it again.

## Move to a new model version

When a new version of a model you use comes out, such as the next Opus, Z3 asks once whether to move to it. One answer counts for all your devices and environments. **Not now** is final for that version.

**Upgrade** starts a thread whose agent does the work. It updates the coding agent where needed, then moves your open threads, scheduled tasks and default models. Settled threads stay as they are. It tries once and then tells you in that thread what it could not move, such as threads that were at work or machines that were offline. It does nothing more about those until you ask. You can also ask any agent to move you to a new version.

A model you pick by hand afterwards stays.

## Thread and environment links

**Copy link** in a thread's menu, on an environment's page and in its menu copies a link to it. The link lets nobody in: it opens only for people who already have access. To give someone access, [share the thread](./guest-links.md) or [the commons](./share-with-people.md#add-people) instead.

- **Opening**: The link opens in Z3 on a Mac, iPhone or iPad. A link into a commons also opens in the browser, after signing in if needed. An environment link shows that environment and its threads. If your app is not connected to the environment, it says so.
- **Pasting**: A thread link becomes a thread chip in the web and desktop composer, and on the phone.
- **Addresses**: Links into a commons start with its own address. All others lead through a page that opens the app and never contain the address of your machine.

## Copy references

Use `mod+shift+c` for the open PR URL or the thread link and `mod+shift+k` for the PR number.
Remap **Copy Link or Thread** and **Copy Number** in **Settings → Keybindings**.
