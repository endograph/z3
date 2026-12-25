import type { ComponentType } from "react";

import type { EdgeRest } from "./edgeGeometry";
import type { EdgeTick } from "./edgeTicks";

export interface EdgeContentProps {
  /** The most urgent first. */
  readonly ticks: ReadonlyArray<EdgeTick>;
}

/** One design for the edge bubble. The layer owns motion, position and the morph into the card. */
export interface EdgeTake {
  readonly id: string;
  /** Glass just past the edge that the bubble merges with, so it reads as drawn out of the side. */
  readonly pool: boolean;
  /** Rests with no glass: it waits past the edge until the card starts to open. */
  readonly bare: boolean;
  /** Pull inward to open; the card follows the finger. */
  readonly draggable: boolean;
  /** The open card stays attached to the edge. */
  readonly docked: boolean;
  /** Share of the bubble that slips past the edge while a list scrolls. */
  readonly scrollTuck: number;
  readonly rest: EdgeRest;
  readonly Content: ComponentType<EdgeContentProps>;
}
