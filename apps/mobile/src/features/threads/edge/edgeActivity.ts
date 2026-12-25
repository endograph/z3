/**
 * Lets lists move the edge bubble out of the way: it tucks in during a user's scroll and leaves
 * the edge while a row's swipe actions are out. Runtime-free, so list screens can import it.
 */
import { useSyncExternalStore } from "react";

export type EdgeActivity = "rest" | "scrolling" | "swiping";

const SCROLL_SETTLE_MS = 420;
/** A dismissed row can unmount without closing its swipe. */
const SWIPE_LIMIT_MS = 6_000;

let scrolling = false;
let swiping = false;
let scrollTimer: ReturnType<typeof setTimeout> | null = null;
let swipeTimer: ReturnType<typeof setTimeout> | null = null;
let current: EdgeActivity = "rest";
const listeners = new Set<() => void>();

function publish(): void {
  const next: EdgeActivity = swiping ? "swiping" : scrolling ? "scrolling" : "rest";
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

function armScrollSettle(): void {
  if (scrollTimer !== null) clearTimeout(scrollTimer);
  scrollTimer = setTimeout(() => {
    scrollTimer = null;
    scrolling = false;
    publish();
  }, SCROLL_SETTLE_MS);
}

/** The user started dragging a list. */
export function edgeScrollBegan(): void {
  scrolling = true;
  armScrollSettle();
  publish();
}

/** Any scroll event. Scrolls the user didn't start (streaming output) leave the bubble alone. */
export function edgeScrollMoved(): void {
  if (scrolling) armScrollSettle();
}

export function setEdgeSwipeOpen(open: boolean): void {
  if (swipeTimer !== null) clearTimeout(swipeTimer);
  swipeTimer = open ? setTimeout(() => setEdgeSwipeOpen(false), SWIPE_LIMIT_MS) : null;
  swiping = open;
  publish();
}

export function useEdgeActivity(): EdgeActivity {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => current,
  );
}
