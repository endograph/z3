export const SIDEBAR_ROW_LINES = ["top", "middle", "bottom", "hidden"] as const;
export type SidebarRowLine = (typeof SIDEBAR_ROW_LINES)[number];

// Ids are stored in client settings, so never rename one.
const SIDEBAR_ROW_ITEM_IDS = [
  "title",
  "projectIcon",
  "projectName",
  "environment",
  "branch",
  "terminals",
  "pullRequest",
  "issues",
  // Stored as "agents" from before it was named; it is the provider running the thread.
  "agents",
  "subagents",
  "time",
  "spacer",
] as const;
export type SidebarRowItemId = (typeof SIDEBAR_ROW_ITEM_IDS)[number];
export type SidebarRowItemForm = "wide" | "compact" | "truncate" | "wrap";

/**
 * Items with more than one look; the first form is the default. Environment and branch show as
 * icon and name ("wide") or icon only ("compact"), and pull requests as icon and number or icon
 * only; the title stays on one line ("truncate") or wraps onto a second ("wrap").
 */
export const SIDEBAR_ROW_ITEM_FORMS: Partial<
  Record<SidebarRowItemId, ReadonlyArray<SidebarRowItemForm>>
> = {
  environment: ["wide", "compact"],
  branch: ["wide", "compact"],
  pullRequest: ["wide", "compact"],
  title: ["truncate", "wrap"],
};

/** Lines that may collapse when a thread has nothing for them; the top line always shows. */
export type SidebarRowCollapsibleLine = "middle" | "bottom";

export type StoredSidebarRowLayout = Readonly<Record<string, ReadonlyArray<string>>>;
export type DefaultStoredSidebarRowLayout = Readonly<
  Record<SidebarRowLine, ReadonlyArray<string>>
> & {
  readonly keep?: ReadonlyArray<SidebarRowCollapsibleLine>;
};

/**
 * Web and desktop's default, saved as `{}`. Two lines: every trait shares the top line, so no
 * thread grows a third line for its pull request or subagents. Badges sit left of the spacer, so
 * the row controls that replace the time on hover take spare room instead of moving them.
 */
// Stored as "id" or "id:form". Spacers may repeat; every other item appears once.
// The mark of a shared thread is no item: it tells who can read the thread, so every layout shows it.
export const DEFAULT_STORED_SIDEBAR_ROW_LAYOUT: DefaultStoredSidebarRowLayout = {
  top: [
    "projectIcon",
    "agents",
    "environment:compact",
    "terminals",
    "subagents",
    "pullRequest:compact",
    "issues",
    "spacer",
    "time",
  ],
  middle: ["title"],
  bottom: [],
  hidden: ["projectName", "branch:wide"],
};

/**
 * The default before Compact. It is always saved written out, and Settings recognizes it by its
 * items, so changing them would turn everyone's saved Classic into a custom layout.
 */
// The provider leads the last line, which leaves its end to the mark of a shared thread.
export const CLASSIC_STORED_SIDEBAR_ROW_LAYOUT: DefaultStoredSidebarRowLayout = {
  top: ["projectIcon", "projectName", "spacer", "time"],
  middle: ["title"],
  bottom: [
    "agents",
    "environment:wide",
    "spacer",
    "terminals",
    "subagents",
    "pullRequest:wide",
    "issues",
  ],
  hidden: ["branch:wide"],
};

// Every client receives the layout in server settings, so it stays small.
const MAX_SPACERS = 6;

/**
 * Why an agent's layout cannot be set, or null when it can. Unlike the clients' tolerant reading,
 * every item must be placed once, so the sidebar shows exactly what was asked for.
 */
export function sidebarRowLayoutProblem(layout: StoredSidebarRowLayout): string | null {
  if (Object.keys(layout).length === 0) return null;
  const lines: ReadonlyArray<string> = SIDEBAR_ROW_LINES;
  const placed = new Set<string>();
  let spacers = 0;
  for (const [line, values] of Object.entries(layout)) {
    if (line === "keep") {
      // Clients keep both lines or neither, so one alone would not mean what it says.
      const both = values.length === 2 && values.includes("middle") && values.includes("bottom");
      if (values.length > 0 && !both) {
        return '`keep` must be [] or ["middle", "bottom"].';
      }
      continue;
    }
    if (!lines.includes(line)) {
      return `"${line}" is not a line. Use ${[...lines, "keep"].join(", ")}.`;
    }
    for (const value of values) {
      const [id = "", form, extra] = value.split(":");
      if (!(SIDEBAR_ROW_ITEM_IDS as ReadonlyArray<string>).includes(id) || extra !== undefined) {
        return `"${value}" is not an item. Use ${SIDEBAR_ROW_ITEM_IDS.join(", ")}.`;
      }
      const forms = SIDEBAR_ROW_ITEM_FORMS[id as SidebarRowItemId] ?? [];
      if (form !== undefined && !(forms as ReadonlyArray<string>).includes(form)) {
        return forms.length > 0
          ? `"${id}" takes the forms ${forms.join(", ")}, not "${form}".`
          : `"${id}" has no forms.`;
      }
      if (id === "spacer") {
        if (line === "hidden") return "A spacer cannot be hidden. Leave it out.";
        if (++spacers > MAX_SPACERS) return `Use at most ${MAX_SPACERS} spacers.`;
        continue;
      }
      if (id === "title" && line === "hidden") return "The title cannot be hidden.";
      if (placed.has(id)) return `"${id}" appears more than once.`;
      placed.add(id);
    }
  }
  const missing = SIDEBAR_ROW_ITEM_IDS.filter((id) => id !== "spacer" && !placed.has(id));
  return missing.length > 0
    ? `Place every item. Missing: ${missing.join(", ")}. Put ones to hide in "hidden".`
    : null;
}

/** What an agent needs to arrange sidebar thread rows. `t3_theme_read` returns it. */
export const SIDEBAR_ROW_LAYOUT_GUIDE = [
  "Sidebar rows: `sidebarRowLayout` arranges each thread row in the sidebar and the mobile thread list. `t3_theme_read` returns the layout last set here, or Compact; a device's own edits may differ.",
  `Lines: top, middle, bottom, and hidden. List each line's items left to right. Items: ${SIDEBAR_ROW_ITEM_IDS.join(", ")}.`,
  "Place every item once, except spacer, which may repeat and fills free space. The title cannot be hidden.",
  'Forms: write "id:form". environment and branch take wide (icon and name) or compact (icon only). pullRequest takes wide (icon and number) or compact (icon only). title takes truncate (one line) or wrap.',
  '`keep: ["middle", "bottom"]` gives every row the same height. Without it, a line with nothing to show for a thread folds away.',
  "`agents` is the provider's logo. `time` shows how long ago a thread was active, or its status such as Working.",
  "Styles: web and desktop come with two. Compact, the default, has two lines: icons for project, provider and environment, then the title. Classic, the default before it and T3 Code's own, has three and writes out the project and environment names.",
  '`{}` resets every client to its own default: Compact on web and desktop, the phone\'s own rows on mobile. Use it for "the default", and never write Compact out.',
  `Asked for the old, previous, classic or T3 Code rows, or for the project name back as it was, set Classic exactly: ${JSON.stringify(CLASSIC_STORED_SIDEBAR_ROW_LAYOUT)}. Phones take it too, so say so. Settings → Appearance → Sidebar thread rows switches one computer between the two.`,
  "Each client applies a set once; a later change in that client's Settings wins.",
  "A set replaces the rows on every client, including an arrangement the user made in Settings, which no tool can read. If they arranged rows themselves, or want one device only, set nothing: send them to Settings → Appearance (mobile: Settings → Thread rows).",
].join("\n");
