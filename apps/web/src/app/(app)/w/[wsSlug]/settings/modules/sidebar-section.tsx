"use client";
import * as React from "react";
import {
  DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowUp, Eye, EyeOff, GripVertical, Pin, PinOff, RotateCcw } from "lucide-react";
import { Button, Card, Tooltip, cn } from "@aayama/ui";
import { Icon, LoadingRows } from "@/sdk/components";
import type { WorkspaceInfo } from "@/sdk/types";
import { navFor, type NavEntry } from "@/lib/modules";
import { LiveRegion, useAnnouncer } from "@/lib/a11y";
import { MODULE_PIN, applyPrefs, useNavPrefs } from "@/components/shell/nav-prefs";

/** Settings → Modules → Sidebar: per-user order, visibility and pins for this workspace's sidebar. */
export function SidebarSection({ ws }: { ws: WorkspaceInfo }) {
  const { prefs, current, save, isLoading } = useNavPrefs(ws);
  const [msg, announce] = useAnnouncer();
  const items = applyPrefs(navFor(ws), prefs);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // Scroll to #sidebar when arriving from the sidebar's "Customize sidebar" link.
  const ref = React.useRef<HTMLElement>(null);
  React.useEffect(() => {
    if (window.location.hash === "#sidebar") ref.current?.scrollIntoView({ block: "start" });
  }, []);

  const reorder = (keys: string[], label: string, pos: number) => {
    save.mutate({ ...current, order_keys: keys });
    announce(`${label} moved to position ${pos + 1} of ${keys.length}.`);
  };
  const move = (idx: number, dir: -1 | 1) => {
    const j = idx + dir;
    if (j < 0 || j >= items.length) return;
    reorder(arrayMove(items.map((i) => i.key), idx, j), items[idx]!.label, j);
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const keys = items.map((i) => i.key);
    const from = keys.indexOf(String(active.id));
    const to = keys.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    reorder(arrayMove(keys, from, to), items[from]!.label, to);
  };
  const toggleHidden = (n: NavEntry) => {
    const hidden = current.hidden_keys.includes(n.key);
    save.mutate({ ...current, hidden_keys: hidden ? current.hidden_keys.filter((k) => k !== n.key) : [...current.hidden_keys, n.key] });
    announce(`${n.label} ${hidden ? "shown in" : "hidden from"} your sidebar.`);
  };
  const isPinned = (n: NavEntry) => current.pinned.some((p) => p.type === MODULE_PIN && p.id === n.key);
  const togglePin = (n: NavEntry) => {
    const pinned = isPinned(n);
    save.mutate({
      ...current,
      pinned: pinned
        ? current.pinned.filter((p) => !(p.type === MODULE_PIN && p.id === n.key))
        : [...current.pinned, { type: MODULE_PIN, id: n.key, title: n.label, href: n.href }].slice(-30),
    });
    announce(`${n.label} ${pinned ? "unpinned" : "pinned to the top of your sidebar"}.`);
  };
  const reset = () => {
    save.mutate({ ...current, order_keys: [], hidden_keys: [], pinned: current.pinned.filter((p) => p.type !== MODULE_PIN) });
    announce("Sidebar reset to the default order.");
  };
  const customised = current.order_keys.length > 0 || current.hidden_keys.length > 0 || current.pinned.some((p) => p.type === MODULE_PIN);

  return (
    <section id="sidebar" ref={ref} aria-labelledby="sidebar-heading" className="scroll-mt-20">
      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="sidebar-heading" className="text-sm font-semibold text-[var(--fg)]">Sidebar</h2>
          <p className="text-sm text-[var(--muted)]">Drag to reorder, hide what you don't use, and pin favourites to the top. Only your own sidebar changes.</p>
        </div>
        {customised && <Button variant="ghost" size="sm" onClick={reset}><RotateCcw /> Reset</Button>}
      </div>
      <Card className="p-2">
        {isLoading ? <LoadingRows rows={4} /> : items.length === 0 ? (
          <p className="p-3 text-sm text-[var(--muted)]">Enable a module below and it will appear here.</p>
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}
            accessibility={{
              screenReaderInstructions: { draggable: "To pick up a sidebar item press space or enter. Use the arrow keys to move it, space or enter to drop, escape to cancel." },
            }}>
            <SortableContext items={items.map((i) => i.key)} strategy={verticalListSortingStrategy}>
              <ul className="grid gap-1" aria-label="Sidebar items">
                {items.map((n, idx) => (
                  <Row key={n.key} n={n} idx={idx} total={items.length} hidden={current.hidden_keys.includes(n.key)} pinned={isPinned(n)}
                    onMove={move} onHide={() => toggleHidden(n)} onPin={() => togglePin(n)} />
                ))}
              </ul>
            </SortableContext>
          </DndContext>
        )}
      </Card>
      <LiveRegion message={msg} />
    </section>
  );
}

function Row({ n, idx, total, hidden, pinned, onMove, onHide, onPin }: {
  n: NavEntry; idx: number; total: number; hidden: boolean; pinned: boolean;
  onMove: (idx: number, dir: -1 | 1) => void; onHide: () => void; onPin: () => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: n.key });
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn("flex items-center gap-2 rounded-[var(--radius-md)] border border-transparent bg-[var(--surface)] px-1.5 py-1.5 transition-colors duration-150 hover:bg-[var(--surface-2)] motion-reduce:transition-none",
        isDragging && "relative z-10 border-[var(--border-strong)] shadow-[var(--shadow-md)]")}>
      <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Reorder ${n.label}`}
        className="cursor-grab touch-none rounded-[var(--radius-sm)] p-1 text-[var(--muted)] hover:text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] active:cursor-grabbing">
        <GripVertical className="size-4" aria-hidden />
      </button>
      <span className={cn("flex min-w-0 flex-1 items-center gap-2 text-sm", hidden && "text-[var(--muted)] line-through decoration-[var(--border-strong)]")}>
        <Icon name={n.icon} className="text-[var(--muted)]" />
        <span className="truncate">{n.label}</span>
        {pinned && <Pin className="size-3 shrink-0 text-[var(--accent)]" aria-label="Pinned" />}
      </span>
      <span className="flex shrink-0 items-center">
        <Button variant="ghost" size="icon-sm" aria-label={`Move ${n.label} up`} onClick={() => onMove(idx, -1)} disabled={idx === 0}><ArrowUp /></Button>
        <Button variant="ghost" size="icon-sm" aria-label={`Move ${n.label} down`} onClick={() => onMove(idx, 1)} disabled={idx === total - 1}><ArrowDown /></Button>
        <Tooltip content={pinned ? "Unpin" : "Pin to top"}>
          <Button variant="ghost" size="icon-sm" aria-label={pinned ? `Unpin ${n.label}` : `Pin ${n.label}`} onClick={onPin}>
            {pinned ? <PinOff /> : <Pin />}
          </Button>
        </Tooltip>
        <Tooltip content={hidden ? "Show in sidebar" : "Hide from sidebar"}>
          <Button variant="ghost" size="icon-sm" aria-label={hidden ? `Show ${n.label}` : `Hide ${n.label}`} onClick={onHide}>
            {hidden ? <EyeOff /> : <Eye />}
          </Button>
        </Tooltip>
      </span>
    </li>
  );
}
