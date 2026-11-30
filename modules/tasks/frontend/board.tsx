"use client";
import * as React from "react";
import {
  DndContext, DragOverlay, KeyboardSensor, PointerSensor, closestCorners, useDroppable, useSensor, useSensors,
  type Announcements, type DragEndEvent, type DragStartEvent,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { cn } from "@aayama/ui";
import { ApiError, toast, type WorkspaceInfo } from "@aayama/sdk";
import { STATUSES, STATUS_LABEL, tasksApi, tk, type Status, type Task } from "./api";
import { TaskCardBody } from "./card";
import { useOpenTask } from "./url";
import { ReasonDialog, useTaskActions } from "./work";

type Columns = Record<Status, Task[]>;

function group(tasks: Task[]): Columns {
  const cols: Columns = { todo: [], in_progress: [], blocked: [], done: [] };
  for (const t of tasks) cols[t.status].push(t);
  for (const k of Object.keys(cols) as Status[]) cols[k].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  return cols;
}

const COL_PREFIX = "col:";

interface MoveArgs { task: Task; status: Status; afterId: string | null; beforeId: string | null; newPosition: number }

function SortableCard({ task, disabled, onOpen, onKeyMove, showProject }: {
  task: Task; disabled: boolean; onOpen: () => void; onKeyMove: (dir: "left" | "right" | "up" | "down") => void; showProject?: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id, data: { status: task.status }, disabled });
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn("min-w-0 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-3 shadow-[var(--shadow-sm)] transition-[border-color,box-shadow] hover:border-[color-mix(in_srgb,var(--accent)_35%,var(--border))] hover:shadow-[var(--shadow-md)] motion-reduce:transition-none",
        isDragging && "opacity-40")}>
      <div
        {...attributes} {...listeners}
        role="button" tabIndex={0}
        aria-roledescription="Draggable task"
        aria-label={`${task.title}. ${STATUS_LABEL[task.status]}. Press Enter to open; Space to pick up and drag; Alt plus arrow keys to move.`}
        onClick={onOpen}
        onKeyDown={(e) => {
          if (e.altKey && !disabled) {
            const dir = ({ ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" } as const)[e.key as "ArrowLeft"];
            if (dir) { e.preventDefault(); onKeyMove(dir); return; }
          }
          if (e.key === "Enter") { e.preventDefault(); onOpen(); return; }
          listeners?.onKeyDown?.(e);
        }}
        className="cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
        <TaskCardBody task={task} showProject={showProject} />
      </div>
    </li>
  );
}

function Column({ status, tasks, children }: { status: Status; tasks: Task[]; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: COL_PREFIX + status });
  return (
    <section aria-labelledby={`col-${status}`} className="flex w-64 min-w-64 flex-1 flex-col rounded-[var(--radius-lg)] bg-[var(--surface-2)] p-2">
      <h2 id={`col-${status}`} className="flex items-center justify-between gap-2 px-1 pb-2 text-sm font-semibold">
        <span className="aay-section-title min-w-0 truncate">{STATUS_LABEL[status]}</span> <span className="shrink-0 rounded-full bg-[var(--surface)] px-1.5 text-xs font-normal tabular-nums text-[var(--muted)]">{tasks.length}</span>
      </h2>
      <SortableContext id={status} items={tasks.map((t) => t.id)} strategy={verticalListSortingStrategy}>
        <ol ref={setNodeRef} className={cn("grid min-h-24 content-start gap-2 rounded-md p-0.5", isOver && "ring-2 ring-[var(--accent)]")}>
          {children}
          {tasks.length === 0 && <li className="rounded-md border border-dashed border-[var(--border)] px-2 py-6 text-center text-xs text-[var(--muted)]">Drop tasks here</li>}
        </ol>
      </SortableContext>
    </section>
  );
}

/** Kanban board: drag between columns (pointer or keyboard) with optimistic reorder and rollback. */
export function Board({ ws, tasks, listKey, canEdit, showProject }: {
  ws: WorkspaceInfo; tasks: Task[]; listKey: readonly unknown[]; canEdit: boolean; showProject?: boolean;
}) {
  const qc = useQueryClient();
  const openTask = useOpenTask();
  const cols = React.useMemo(() => group(tasks), [tasks]);
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const [live, setLive] = React.useState("");
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // A drag to Blocked blocks without a reason (quick triage); then offer an optional one.
  const { act } = useTaskActions(ws);
  const [reasonFor, setReasonFor] = React.useState<Task | null>(null);

  const move = useMutation({
    mutationFn: (m: MoveArgs) => tasksApi.move(ws.id, m.task.id, { status: m.status, after_id: m.afterId, before_id: m.beforeId }),
    onMutate: async (m) => {
      await qc.cancelQueries({ queryKey: listKey });
      const prev = qc.getQueryData<Task[]>(listKey);
      qc.setQueryData<Task[]>(listKey, (list) => list?.map((t) => (t.id === m.task.id ? { ...t, status: m.status, position: m.newPosition } : t)));
      setLive(`${m.task.title} moved to ${STATUS_LABEL[m.status]}.`);
      return { prev };
    },
    onError: (e, m, ctx) => {
      if (ctx?.prev) qc.setQueryData(listKey, ctx.prev);
      setLive(`Couldn't move ${m.task.title}; it was put back.`);
      toast.error(e instanceof ApiError ? e.message : "Couldn't move the task");
    },
    onSuccess: (_t, m) => { if (m.status === "blocked" && m.task.status !== "blocked") setReasonFor(m.task); },
    onSettled: () => qc.invalidateQueries({ queryKey: tk.all(ws.id) }),
  });

  const commit = (task: Task, status: Status, ordered: Task[]) => {
    const i = ordered.findIndex((t) => t.id === task.id);
    const after = ordered[i - 1] ?? null;
    const before = ordered[i + 1] ?? null;
    if (task.status === status && cols[status].map((t) => t.id).join() === ordered.map((t) => t.id).join()) return;
    const newPosition = after && before ? (after.position + before.position) / 2
      : after ? after.position + 1024 : before ? before.position - 1024 : 1024;
    move.mutate({ task, status, afterId: after?.id ?? null, beforeId: before?.id ?? null, newPosition });
  };

  const onDragEnd = (e: DragEndEvent) => {
    setActiveId(null);
    const task = tasks.find((t) => t.id === e.active.id);
    if (!task || !e.over) return;
    const overId = String(e.over.id);
    const target: Status = overId.startsWith(COL_PREFIX) ? (overId.slice(COL_PREFIX.length) as Status)
      : (tasks.find((t) => t.id === overId)?.status ?? task.status);
    const col = cols[target];
    let ordered: Task[];
    if (target === task.status) {
      const from = col.findIndex((t) => t.id === task.id);
      const to = overId.startsWith(COL_PREFIX) ? col.length - 1 : col.findIndex((t) => t.id === overId);
      ordered = arrayMove(col, from, to);
    } else {
      const at = overId.startsWith(COL_PREFIX) ? col.length : Math.max(0, col.findIndex((t) => t.id === overId));
      ordered = [...col.slice(0, at), task, ...col.slice(at)];
    }
    commit(task, target, ordered);
  };

  const keyMove = (task: Task, dir: "left" | "right" | "up" | "down") => {
    const order = STATUSES.map((s) => s.key);
    const col = cols[task.status];
    const idx = col.findIndex((t) => t.id === task.id);
    if (dir === "up" || dir === "down") {
      const to = dir === "up" ? idx - 1 : idx + 1;
      if (to < 0 || to >= col.length) return;
      commit(task, task.status, arrayMove(col, idx, to));
      return;
    }
    const next = order[order.indexOf(task.status) + (dir === "left" ? -1 : 1)];
    if (!next) return;
    commit(task, next, [...cols[next], task]);
  };

  const title = (id: string | number) => tasks.find((t) => t.id === id)?.title ?? "task";
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${title(active.id)}.`,
    onDragOver: ({ active, over }) => over ? `${title(active.id)} is over ${String(over.id).startsWith(COL_PREFIX) ? STATUS_LABEL[String(over.id).slice(COL_PREFIX.length) as Status] : title(over.id)}.` : `${title(active.id)} is no longer over a drop area.`,
    onDragEnd: ({ active, over }) => over ? `Dropped ${title(active.id)}.` : `${title(active.id)} was dropped back.`,
    onDragCancel: ({ active }) => `Moving ${title(active.id)} was cancelled.`,
  };
  const active = tasks.find((t) => t.id === activeId);

  return (
    <>
      <p className="sr-only" aria-live="polite">{live}</p>
      <DndContext sensors={sensors} collisionDetection={closestCorners} accessibility={{ announcements }}
        onDragStart={(e: DragStartEvent) => setActiveId(String(e.active.id))} onDragCancel={() => setActiveId(null)} onDragEnd={onDragEnd}>
        <div className="flex gap-3 overflow-x-auto pb-2" role="region" aria-label="Task board">
          {STATUSES.map((s) => (
            <Column key={s.key} status={s.key} tasks={cols[s.key]}>
              {cols[s.key].map((t) => (
                <SortableCard key={t.id} task={t} disabled={!canEdit} showProject={showProject}
                  onOpen={() => openTask(t.id)} onKeyMove={(dir) => keyMove(t, dir)} />
              ))}
            </Column>
          ))}
        </div>
        <DragOverlay dropAnimation={null}>
          {active && <div className="rounded-[var(--radius-md)] border border-[var(--accent)] bg-[var(--surface)] p-3 shadow-[var(--shadow-lg)]"><TaskCardBody task={active} /></div>}
        </DragOverlay>
      </DndContext>
      <ReasonDialog action="block" optional open={!!reasonFor} onOpenChange={(o) => !o && setReasonFor(null)} pending={act.isPending}
        onSubmit={(reason) => reasonFor && act.mutate({ task: reasonFor, action: "block", reason }, { onSettled: () => setReasonFor(null) })} />
      {canEdit && <p className="mt-2 text-xs text-[var(--muted)]">Tip: focus a card and press Alt + arrow keys to move it between columns or up and down.</p>}
    </>
  );
}
