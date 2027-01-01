/**
 * Lightweight bridge so thread menus can read/toggle bot membership without importing the live
 * store (and app atoms) into pure menu test graphs. `sidebarBotsStore.ts` registers itself on load.
 */
export interface SidebarBotsActions {
  /** Undefined while bots are off in Settings. */
  readonly isBot: (threadKey: string) => boolean | undefined;
  readonly setThreadBot: (threadKey: string, isBot: boolean) => void;
}

let registered: SidebarBotsActions | null = null;

export function registerSidebarBotsActions(actions: SidebarBotsActions): void {
  registered = actions;
}

export function readIsBotThread(threadKey: string): boolean | undefined {
  return registered?.isBot(threadKey);
}

export function setSidebarThreadBot(threadKey: string, isBot: boolean): void {
  registered?.setThreadBot(threadKey, isBot);
}
