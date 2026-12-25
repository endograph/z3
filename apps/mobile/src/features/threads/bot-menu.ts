/**
 * Pure menu builder/parser for the mobile row context menu's "Mark as bot" / "Unmark as bot"
 * action (no React Native imports, so unit tests can run it directly).
 */
import type { MenuAction } from "@react-native-menu/menu";

const BOT_TOGGLE_EVENT = "foxnet-bot:toggle";

export function buildBotToggleMenuAction(
  isBot: boolean,
  labels: { readonly mark: string; readonly unmark: string },
): MenuAction {
  return {
    id: BOT_TOGGLE_EVENT,
    title: isBot ? labels.unmark : labels.mark,
    image: isBot ? "cpu.fill" : "cpu",
  };
}

export function isBotToggleMenuEvent(event: string): boolean {
  return event === BOT_TOGGLE_EVENT;
}
