/**
 * Lightweight bridge so thread menus can read/toggle bot membership without importing the live
 * store (and app atoms) into pure menu test graphs. `sidebarBotsStore.ts` registers itself on load.
 */
export interface SidebarBotsActions {
  readonly isBot: (threadKey: string) => boolean;
  readonly setThreadBot: (threadKey: string, isBot: boolean) => void;
}

let registered: SidebarBotsActions | null = null;

export function registerSidebarBotsActions(actions: SidebarBotsActions): void {
  registered = actions;
}

export function readIsBotThread(threadKey: string): boolean {
  return registered?.isBot(threadKey) ?? false;
}

export function setSidebarThreadBot(threadKey: string, isBot: boolean): void {
  registered?.setThreadBot(threadKey, isBot);
}
