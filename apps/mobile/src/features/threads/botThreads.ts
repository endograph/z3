import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { visibleMobileBots } from "@t3tools/client-runtime/state/thread-activity";

import { scopedThreadKey } from "../../lib/scopedEntities";

export { partitionBotThreads } from "@t3tools/client-runtime/state/bots";
export {
  isNeedsYouStatus,
  resolveBotStatusDot,
  selectActivityThreads,
  type BotStatusDot,
  type ThreadActivity,
} from "@t3tools/client-runtime/state/thread-activity";

/** The order of the bots area's rows. The closed area shows the first `activeCount`. */
export interface BotsAreaOrder {
  readonly keys: ReadonlyArray<string>;
  readonly activeCount: number;
}

const botKey = (bot: EnvironmentThreadShell) => scopedThreadKey(bot.environmentId, bot.id);

/** Up to two active bots, then the others in saved order. */
export function resolveBotsAreaOrder(bots: ReadonlyArray<EnvironmentThreadShell>): BotsAreaOrder {
  const active = visibleMobileBots(bots);
  const others = bots.filter((bot) => !active.includes(bot));
  return { keys: [...active, ...others].map(botKey), activeCount: active.length };
}

export function sameBotsAreaOrder(left: BotsAreaOrder, right: BotsAreaOrder): boolean {
  return (
    left.activeCount === right.activeCount &&
    left.keys.length === right.keys.length &&
    left.keys.every((key, index) => key === right.keys[index])
  );
}

/** Today's bots in an order from a moment ago: bots that left are skipped, new ones come last. */
export function applyBotsAreaOrder(
  bots: ReadonlyArray<EnvironmentThreadShell>,
  order: BotsAreaOrder,
): { readonly bots: ReadonlyArray<EnvironmentThreadShell>; readonly activeCount: number } {
  const remaining = new Map(bots.map((bot) => [botKey(bot), bot]));
  const ordered: EnvironmentThreadShell[] = [];
  let activeCount = 0;
  for (const [index, key] of order.keys.entries()) {
    const bot = remaining.get(key);
    if (bot === undefined) continue;
    remaining.delete(key);
    ordered.push(bot);
    if (index < order.activeCount) activeCount += 1;
  }
  return { bots: [...ordered, ...remaining.values()], activeCount };
}
