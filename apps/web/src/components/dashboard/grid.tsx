"use client";
import * as React from "react";
import ReactGridLayout, { useContainerWidth, type Layout } from "react-grid-layout";
import "react-grid-layout/css/styles.css";
import { X } from "lucide-react";
import { Button, Card, Skeleton, cn } from "@aayama/ui";
import { Icon } from "@/sdk/components";
import { COLS, readingOrder, type GridItem } from "./layout";

export const ROW_HEIGHT = 40;
export const MARGIN = 16;
/** Below this container width widgets simply stack in reading order. */
export const PHONE_WIDTH = 760;

export interface GridWidget {
  item: GridItem;
  title: string;
  /** Icon name from the module manifest. */
  icon?: string;
  min: [number, number];
  max: [number, number];
  body: React.ReactNode;
}

/** The card every widget renders into: icon + title row, scrollable body. */
export function WidgetFrame({ title, icon, editing, children }: { title: string; icon?: string; editing?: boolean; children: React.ReactNode }) {
  return (
    <Card className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden" role="region" aria-label={title}>
      <header className={cn("flex h-10 min-w-0 shrink-0 items-center gap-2 px-4 pt-1.5", editing && "pr-11")}>
        <span className="grid size-7 shrink-0 place-items-center rounded-[var(--radius-md)] bg-[var(--accent-soft)] text-[var(--accent)]">
          <Icon name={icon} className="size-3.5" />
        </span>
        <h2 className="min-w-0 flex-1 truncate !text-nowrap text-sm font-semibold text-[var(--fg)]">{title}</h2>
      </header>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pt-1 pb-4">{children}</div>
    </Card>
  );
}

const WidgetSlot = React.memo(function WidgetSlot({ widget, editing, draggable, onRemove }: {
  widget: GridWidget; editing: boolean; draggable: boolean; onRemove: (id: string) => void;
}) {
  return (
    <div className={cn(
      "relative h-full min-w-0 rounded-[var(--radius-lg)]",
      editing && "ring-2 ring-[var(--accent)]/25 ring-offset-2 ring-offset-[var(--bg)]",
    )}>
      {editing && (
        <div className={cn(
          "absolute inset-x-0 top-0 z-10 flex h-10 items-center justify-end rounded-t-[var(--radius-lg)] px-2",
          draggable && "widget-drag cursor-grab active:cursor-grabbing",
        )}>
          <Button variant="secondary" size="icon-sm" className="widget-no-drag" aria-label={`Remove ${widget.title}`} title="Remove"
            onMouseDown={(e) => e.stopPropagation()} onTouchStart={(e) => e.stopPropagation()} onClick={() => onRemove(widget.item.i)}>
            <X />
          </Button>
        </div>
      )}
      <div className={cn("h-full min-w-0", editing && "pointer-events-none select-none")} aria-hidden={editing || undefined}>
        <WidgetFrame title={widget.title} icon={widget.icon} editing={editing}>{widget.body}</WidgetFrame>
      </div>
    </div>
  );
});

/**
 * One 12-column grid (40px rows, vertical compaction). While editing, widgets are dragged by
 * their top strip and resized from the bottom-right corner. Narrow containers stack widgets.
 */
export function DashboardGrid({ widgets, editing, onLayoutChange, onRemove }: {
  widgets: GridWidget[];
  editing: boolean;
  /** Called with the grid's arrangement after a drag or resize while editing. */
  onLayoutChange: (layout: readonly GridItem[]) => void;
  onRemove: (id: string) => void;
}) {
  const { width, containerRef, mounted } = useContainerWidth({ measureBeforeMount: true, initialWidth: 1200 });
  const phone = mounted && width < PHONE_WIDTH;

  const layout: Layout = widgets.map(({ item, min, max }) => ({
    i: item.i, x: item.x, y: item.y, w: Math.min(item.w, COLS), h: item.h,
    minW: Math.min(min[0], COLS), minH: min[1], maxW: Math.min(max[0], COLS), maxH: max[1],
  }));

  let content: React.ReactNode;
  if (!mounted) {
    content = (
      <div className="grid gap-4 px-2.5 md:grid-cols-2">
        <Skeleton className="h-28 md:col-span-2" />
        <Skeleton className="h-64" />
        <Skeleton className="h-64" />
      </div>
    );
  } else if (phone) {
    const byId = new Map(widgets.map((w) => [w.item.i, w]));
    content = (
      <ol className="grid gap-4 px-2.5" aria-label="Dashboard widgets">
        {readingOrder(widgets.map((w) => w.item)).map((id) => {
          const widget = byId.get(id)!;
          const h = Math.max(widget.item.h, 3);
          return (
            <li key={id} style={{ height: h * ROW_HEIGHT + (h - 1) * MARGIN }}>
              <WidgetSlot widget={widget} editing={editing} draggable={false} onRemove={onRemove} />
            </li>
          );
        })}
      </ol>
    );
  } else {
    content = (
      <ReactGridLayout
        layout={layout}
        width={width}
        gridConfig={{ cols: COLS, rowHeight: ROW_HEIGHT, margin: [MARGIN, MARGIN], containerPadding: [10, 0] }}
        dragConfig={{ enabled: editing, handle: ".widget-drag", cancel: ".widget-no-drag" }}
        resizeConfig={{ enabled: editing, handles: ["se"] }}
        onLayoutChange={(next) => { if (editing) onLayoutChange(next); }}
      >
        {widgets.map((widget) => (
          <div key={widget.item.i}>
            <WidgetSlot widget={widget} editing={editing} draggable onRemove={onRemove} />
          </div>
        ))}
      </ReactGridLayout>
    );
  }

  return (
    <div ref={containerRef} className={cn("-mx-2.5 min-w-0", editing && "dashboard-editing")}>
      {content}
    </div>
  );
}
