import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { use } from "react";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { makeThreadFixture } from "../test-fixtures";
import {
  Sidebar,
  SidebarGroup,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  SidebarFooter,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "./ui/sidebar";
import { __setClientSettingsForTests } from "../hooks/useSettings";

vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+b", command: "sidebar.toggle", when: "!terminalFocus" },
  ]);
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
// The thread list needs live environments; the shortcut lives in the shell around it.
vi.mock(import("./Sidebar"), () => ({ default: (() => null) as never }));

vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShells: vi.fn(() => []),
}));
vi.mock(import("../state/threadStatusSummary"), async (original) => ({
  ...(await original()),
  requestThreadStatusSummaries: vi.fn(),
}));
import { useQuietThreadShells } from "../state/entities";
import { requestThreadStatusSummaries } from "../state/threadStatusSummary";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { sidebarBotsThreadKey } from "../sidebarBots";
import { readIsBotThreadKey } from "../sidebarBotsStore";
import { AppSidebarLayout } from "./AppSidebarLayout";
import { BotsDialogContext, SidebarStatusDialogs } from "./sidebar/StatusRailPopover";
import { SidebarBotsHeader } from "./sidebar/SidebarBotsHeader";

it.each([true, false])("keeps Bots separate from Attention (collapsed: %s)", async (collapsed) => {
  await page.viewport(1280, 800);
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  const bots = Array.from({ length: 12 }, (_, index) =>
    makeThreadFixture({
      id: ThreadId.make(`bot-${index}`),
      title: `Agent ${index}`,
    }),
  );
  const onSelectThread = vi.fn();
  await using screen = await render(
    <SidebarProvider
      style={{ "--sidebar-width": collapsed ? "224px" : "300px" } as React.CSSProperties}
    >
      <SidebarStatusDialogs>
        <Sidebar resizable={{ collapseOnResize: true }}>
          <SidebarGroup>
            <input className="h-8" type="search" aria-label="Search threads" />
          </SidebarGroup>
          <ul className="flex flex-col">
            <SidebarBotsHeader
              collapsed={collapsed}
              members={bots}
              visibleMembers={[]}
              projectByKey={new Map()}
              onToggle={vi.fn()}
              onSelectThread={onSelectThread}
              onMove={vi.fn()}
              onContextMenu={vi.fn()}
            />
          </ul>
          <SidebarRail />
        </Sidebar>
      </SidebarStatusDialogs>
      <SidebarTrigger />
    </SidebarProvider>,
  );
  const dialog = () => document.querySelector('[role="dialog"]');
  const faces = screen.getByTestId("sidebar-bots-facepile").element();
  expect(screen.getByTestId("sidebar-bots-header").element().clientHeight).toBe(40);
  await vi.waitFor(() => {
    const shown = faces.querySelectorAll('button[aria-label^="Open Agent"]').length;
    const overflow = screen.getByTestId("sidebar-bots-facepile-overflow").element();
    expect(overflow.textContent).toBe(`+${bots.length - shown}`);
    expect(faces.clientWidth - (shown + 1) * 36 + 4).toBeLessThan(36);
  });
  expect(faces.scrollWidth).toBe(faces.clientWidth);
  await userEvent.click(screen.getByRole("button", { name: "Open Agent 0" }));
  expect(onSelectThread).toHaveBeenCalledOnce();
  const tide = screen.getByTestId("tide");
  const tick = () => tide.element().querySelector("span")!.getBoundingClientRect();
  const expectAtRightEdge = () => {
    expect([tick().width, tick().height]).toEqual([2, 8]);
    expect(tick().right).toBeGreaterThan(window.innerWidth - 12);
    expect((tick().top + tick().bottom) / 2).toBeCloseTo(window.innerHeight / 2);
  };
  expectAtRightEdge();
  await userEvent.click(screen.getByTestId("sidebar-bots-toggle"));
  expect(dialog()).toBeNull();
  await userEvent.click(screen.getByTestId("sidebar-bots-facepile-overflow"));
  await vi.waitFor(() => expect(dialog()?.textContent).toContain("No bots pinned"));
  expect(dialog()?.querySelector('[role="tab"]')).toBeNull();
  await userEvent.keyboard("{ArrowRight}{Tab}{Control>}/{/Control}");
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(dialog()?.textContent).toContain("No bots pinned");
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(dialog()).toBeNull());
  await userEvent.click(tide);
  await vi.waitFor(() => expect(dialog()?.textContent).toContain("No active threads"));
  expect(dialog()?.textContent).toContain("Attention");
  expect(dialog()?.querySelector('[role="tab"]')).toBeNull();
  await userEvent.keyboard("{Control>}/{/Control}");
  await vi.waitFor(() => expect(dialog()).toBeNull());
  await userEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
  expectAtRightEdge();
  await userEvent.click(tide);
  await vi.waitFor(() => expect(dialog()?.textContent).toContain("Attention"));
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(dialog()).toBeNull());
});

it("turns Tide off without the bots' dialog, and the other way round", async () => {
  await page.viewport(1280, 800);
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  const bot = makeThreadFixture({
    id: ThreadId.make("bot"),
    title: "Garden bot",
    source: { ...makeThreadFixture({}).source, tags: ["bot" as never] },
  });
  vi.mocked(useQuietThreadShells).mockReturnValue([bot]);
  const OpenBots = () => {
    const handle = use(BotsDialogContext);
    return <button onClick={() => handle?.open(null)}>Open bots</button>;
  };
  const renderDialogs = () =>
    render(
      <SidebarProvider>
        <SidebarStatusDialogs>
          <OpenBots />
        </SidebarStatusDialogs>
      </SidebarProvider>,
    );
  const dialog = () => document.querySelector('[role="dialog"]');
  try {
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, tideEnabled: false });
    {
      await using screen = await renderDialogs();
      expect(document.querySelector('[data-testid="tide"]')).toBeNull();
      await userEvent.keyboard("{Control>}/{/Control}");
      expect(dialog()).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "Open bots" }));
      await vi.waitFor(() => expect(dialog()?.textContent).toContain("Garden bot"));
    }
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, botsEnabled: false });
    {
      await using screen = await renderDialogs();
      expect(readIsBotThreadKey(sidebarBotsThreadKey(bot))).toBeUndefined();
      await userEvent.click(screen.getByTestId("tide"));
      await vi.waitFor(() => expect(dialog()?.textContent).toContain("Attention"));
    }
  } finally {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);
  }
});

it("opens Attention after an image hovers over Tide and drops into the chosen thread", async () => {
  const thread = makeThreadFixture({ title: "Review screenshots" });
  const shells = vi.mocked(useQuietThreadShells);
  shells.mockReturnValue([
    {
      ...thread,
      runtime: {
        status: "running",
        providerInstanceId: thread.providerInstanceId,
        activeRunId: null,
        providerName: null,
        lastError: null,
        updatedAt: thread.updatedAt,
      },
    },
  ]);
  const dataTransfer = new DataTransfer();
  const image = new File(["png"], "shot.png", { type: "image/png" });
  dataTransfer.items.add(image);
  const drag = (element: Element, type: string) =>
    act(() => {
      element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
    });
  const target = { environmentId: thread.environmentId, threadId: thread.id };
  const drops = useSidebarPendingFileDropStore.getState();
  try {
    await using screen = await render(<SidebarStatusDialogs>{null}</SidebarStatusDialogs>);
    const tide = screen.getByTestId("tide").element();
    {
      using _timers = fakeTimers();
      await drag(tide, "dragenter");
      await act(() => vi.advanceTimersByTime(499));
      await drag(tide, "dragleave");
      await act(() => vi.advanceTimersByTime(500));
      expect(document.querySelector('[data-testid="attention-dialog"]')).toBeNull();
      await drag(tide, "dragenter");
      await act(() => vi.advanceTimersByTime(499));
      await drag(tide, "dragover");
      expect(document.querySelector('[data-testid="attention-dialog"]')).toBeNull();
      await act(() => vi.advanceTimersByTime(1));
    }
    const row = page.getByRole("button", { name: thread.title });
    await expect.element(row).toBeVisible();
    await drag(row.element(), "dragover");
    await drag(row.element(), "drop");
    await vi.waitFor(() =>
      expect(useSidebarPendingFileDropStore.getState().pending).toHaveLength(1),
    );
    expect(drops.consumePendingFileDrop(target)).toEqual([image]);
  } finally {
    drops.clearPendingFileDropsForThread(target);
    shells.mockReturnValue([]);
  }
});

it("requests subagent summaries only while their Attention branch is open", async () => {
  const parent = makeThreadFixture({ title: "Startup review" });
  const runtime = {
    status: "running" as const,
    providerInstanceId: parent.providerInstanceId,
    activeRunId: null,
    providerName: null,
    lastError: null,
    updatedAt: parent.updatedAt,
  };
  const child = makeThreadFixture({
    id: ThreadId.make("agent"),
    title: "Database timings",
    runtime,
    lineage: {
      relationshipToParent: "subagent",
      parentThreadId: parent.id,
      rootThreadId: parent.id,
    },
  });
  const shells = vi.mocked(useQuietThreadShells);
  shells.mockReturnValue([{ ...parent, runtime, runningSubagentCount: 1 }, child]);
  try {
    await using screen = await render(
      <SidebarProvider>
        <SidebarStatusDialogs>{null}</SidebarStatusDialogs>
      </SidebarProvider>,
    );
    await userEvent.click(screen.getByTestId("tide"));
    const summaryRows = () =>
      vi.mocked(requestThreadStatusSummaries).mock.lastCall?.[0].map((t) => t.id);
    await vi.waitFor(() => expect(summaryRows()).toEqual([parent.id]));
    const toggle = page.getByRole("button", { name: "1 subagent" });
    await userEvent.click(toggle);
    await vi.waitFor(() => expect(summaryRows()).toEqual([parent.id, child.id]));
    await expect.element(page.getByRole("button", { name: child.title })).toBeVisible();
    await userEvent.click(toggle);
    await userEvent.keyboard("r");
    await vi.waitFor(() => expect(summaryRows()).toEqual([parent.id]));
    expect(vi.mocked(requestThreadStatusSummaries).mock.lastCall?.[1]).toEqual({ force: true });
  } finally {
    shells.mockReturnValue([]);
  }
});

describe("sidebar toggle shortcut", () => {
  it("leaves the key to a focused terminal when its rule excludes terminalFocus", async () => {
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(
      <AppSidebarLayout>
        <div data-terminal-owner="drawer">
          <textarea aria-label="Terminal input" />
        </div>
        <button type="button">Outside</button>
      </AppSidebarLayout>,
    );
    const wrapper = screen.container.querySelector('[data-slot="sidebar-wrapper"]')!;

    await userEvent.click(screen.getByRole("textbox", { name: "Terminal input" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    expect(wrapper.getAttribute("data-sidebar-state")).toBe("expanded");

    await userEvent.click(screen.getByRole("button", { name: "Outside" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    await vi.waitFor(() => expect(wrapper.getAttribute("data-sidebar-state")).toBe("collapsed"));
  });

  it("aligns the sidebar toggle icon with the sidebar icon column on Linux", async () => {
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    document.documentElement.classList.add("wco");
    const previousFontSize = document.documentElement.style.fontSize;
    try {
      await using screen = await render(
        <AppSidebarLayout>
          <div className="fixed bottom-0 left-0 w-64">
            <SidebarFooter>
              <SidebarMenu className="flex-row items-center">
                <SidebarMenuItem>
                  <SidebarMenuButton aria-label="Settings" size="icon">
                    <svg className="size-4" data-testid="footer-icon" />
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarFooter>
          </div>
        </AppSidebarLayout>,
      );

      const triggerIcon = screen.container.querySelector<SVGElement>(
        '[data-sidebar="trigger"] svg',
      )!;
      const footerIcon = screen.container.querySelector<SVGElement>('[data-testid="footer-icon"]')!;

      for (const fontSize of [16, 18]) {
        document.documentElement.style.fontSize = `${fontSize}px`;
        await vi.waitFor(() => {
          const triggerRect = triggerIcon.getBoundingClientRect();
          const footerRect = footerIcon.getBoundingClientRect();
          expect(triggerRect.left + triggerRect.width / 2).toBeCloseTo(
            footerRect.left + footerRect.width / 2,
            1,
          );
        });
      }

      document.documentElement.style.fontSize = "16px";
      await page.viewport(375, 800);
      await vi.waitFor(() => {
        const mobileTriggerRect = triggerIcon.getBoundingClientRect();
        const mobileFooterRect = footerIcon.getBoundingClientRect();
        expect(mobileTriggerRect.left + mobileTriggerRect.width / 2).toBeCloseTo(
          mobileFooterRect.left + mobileFooterRect.width / 2,
          1,
        );
      });
    } finally {
      document.documentElement.classList.remove("wco");
      document.documentElement.style.fontSize = previousFontSize;
    }
  });
});

// regression: #19079
it("disables macOS window dragging in native fullscreen and restores it on exit", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  let setFullscreen: (fullscreen: boolean) => void;
  using _bridge = stubGlobal("desktopBridge", {
    getWindowFullscreenState: () => true,
    onWindowFullscreenStateChange: (listener: (fullscreen: boolean) => void) => {
      setFullscreen = listener;
      return () => {};
    },
    onMenuAction: () => () => {},
  });
  await using screen = await render(
    <AppSidebarLayout>
      <header className="drag-region" />
    </AppSidebarLayout>,
  );
  const titlebar = screen.getByRole("banner").element();
  const region = () => getComputedStyle(titlebar).getPropertyValue("-webkit-app-region");
  expect(region()).not.toBe("drag");
  await act(() => setFullscreen(false));
  expect(region()).toBe("drag");
});

it("leaves Pull requests on plain Escape, not on Shift+Escape or a dialog's Escape", async () => {
  await page.viewport(1280, 800);
  const layout = (dialog: boolean) => (
    <AppSidebarLayout>
      <button type="button">Outside</button>
      {dialog && (
        <div role="dialog" aria-modal="true">
          <button type="button">Inside</button>
        </div>
      )}
    </AppSidebarLayout>
  );
  await using screen = await render(layout(true), { router: "/pull-requests" });
  const router = screen.router!;
  using navigate = vi.spyOn(router, "navigate");

  await userEvent.click(screen.getByRole("button", { name: "Inside" }));
  await userEvent.keyboard("{Escape}");
  expect(navigate).not.toHaveBeenCalled();

  await screen.rerender(layout(false));
  await userEvent.click(screen.getByRole("button", { name: "Outside" }));
  await userEvent.keyboard("{Shift>}{Escape}{/Shift}");
  expect(navigate).not.toHaveBeenCalled();

  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
});
