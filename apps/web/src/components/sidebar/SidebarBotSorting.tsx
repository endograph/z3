import {
  type AutoScrollOptions,
  closestCenter,
  DndContext,
  type DragEndEvent,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  rectSortingStrategy,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import type { ThreadMoveDestination } from "@t3tools/client-runtime/state/thread-order";
import { type ComponentProps, type ReactNode, useEffect, useRef } from "react";

import { animateSidebarLayoutChanges } from "../Sidebar.logic";
import { SidebarPointerSensor } from "../Sidebar.pointer";
import {
  SIDEBAR_SORTABLE_DRAG_DISABLED,
  SIDEBAR_SORTABLE_DRAG_ENABLED,
  SidebarThreadRow,
} from "./SidebarThreadRow";

const DRAG_DISTANCE = 6;
const LAYOUTS = {
  rows: {
    strategy: verticalListSortingStrategy,
    modifiers: [restrictToVerticalAxis, restrictToParentElement],
  },
  faces: { strategy: rectSortingStrategy, modifiers: [restrictToParentElement] },
};

export type MoveBot = (threadKey: string, destination: ThreadMoveDestination) => void;

/**
 * Sorts bots by dragging, apart from the thread list's own drag: a bot moves only among bots.
 * The dragged items' parent element bounds the drag.
 */
export function BotSortContext(props: {
  layout: keyof typeof LAYOUTS;
  threadKeys: readonly string[];
  autoScroll: AutoScrollOptions | false;
  onDraggingChange?: (dragging: boolean) => void;
  onMove: MoveBot;
  children: ReactNode;
}) {
  const { threadKeys, onDraggingChange, onMove } = props;
  const sensorRef = useRef<SidebarPointerSensor | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ends a drag whose list unmounts, such as when search replaces it
  useEffect(() => () => sensorRef.current?.cancel(), []);
  const sensors = useSensors(
    useSensor(SidebarPointerSensor, {
      distance: DRAG_DISTANCE,
      onAttach: (sensor: SidebarPointerSensor) => {
        sensorRef.current = sensor;
      },
      onFinish: () => {
        sensorRef.current = null;
        // dnd-kit skips its end and cancel events for a drag that ends before its first layout.
        onDraggingChange?.(false);
      },
      commitReleasePosition: true,
    }),
  );
  const { strategy, modifiers } = LAYOUTS[props.layout];
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (over === null || over.id === active.id) return;
    const targetId = String(over.id);
    const activeKey = String(active.id);
    onMove(activeKey, {
      targetId,
      placement: threadKeys.indexOf(targetId) > threadKeys.indexOf(activeKey) ? "after" : "before",
    });
  };
  return (
    <DndContext
      sensors={sensors}
      autoScroll={props.autoScroll}
      collisionDetection={closestCenter}
      modifiers={modifiers}
      onDragStart={() => onDraggingChange?.(true)}
      onDragEnd={handleDragEnd}
    >
      <SortableContext items={[...threadKeys]} strategy={strategy}>
        {props.children}
      </SortableContext>
    </DndContext>
  );
}

/** Someone else's bot can be dragged too: its place then stays on this device. */
export function useSortableBot(threadKey: string, disabled = false) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: threadKey,
    disabled: disabled ? SIDEBAR_SORTABLE_DRAG_DISABLED : SIDEBAR_SORTABLE_DRAG_ENABLED,
    animateLayoutChanges: animateSidebarLayoutChanges,
  });
  return { listeners, setNodeRef, transform, transition, isDragging };
}

export function SortableBotRow({
  threadKey,
  sortableDisabled,
  ...rowProps
}: Omit<ComponentProps<typeof SidebarThreadRow>, "sortable"> & {
  threadKey: string;
  sortableDisabled: boolean;
}) {
  return <SidebarThreadRow {...rowProps} sortable={useSortableBot(threadKey, sortableDisabled)} />;
}

/** The Bots section: its header, then the rows, which can be dragged among themselves. */
export function SidebarBotList(props: {
  threadKeys: readonly string[];
  autoScroll: AutoScrollOptions;
  onMove: MoveBot;
  /** Whether threads follow below. */
  divided: boolean;
  children: [header: ReactNode, rows: ReactNode];
}) {
  const [header, rows] = props.children;
  return (
    <div className="mb-1 flex flex-col gap-px">
      <ul role="presentation">{header}</ul>
      {props.threadKeys.length > 0 ? (
        <BotSortContext
          layout="rows"
          threadKeys={props.threadKeys}
          autoScroll={props.autoScroll}
          onMove={props.onMove}
        >
          {/* The drag stays within this list, so it holds nothing but the rows. */}
          <ul role="presentation" className="flex flex-col gap-px">
            {rows}
          </ul>
        </BotSortContext>
      ) : null}
      {props.divided ? <div aria-hidden className="mx-2 my-1 h-px bg-sidebar-border/50" /> : null}
    </div>
  );
}
