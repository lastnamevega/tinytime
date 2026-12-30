// The task model: reading records, merging copies, time calculations, and the
// timer rules. Everything here is pure; src/store.ts does the file access.

import { isRate, type Rate } from "./billing";
import { roundToSecond } from "./cli";
import { formatLocal } from "./time";

export type Status = "in_progress" | "done";

export interface Session {
  /** UTC, ISO 8601. */
  start: string;
  /** null while the session is running. */
  end: string | null;
}

export interface Task {
  id: string;
  name: string;
  project: string;
  /** Left out if the task isn't billable. */
  rate?: Rate;
  status: Status;
  sessions: Session[];
  updatedAt: string;
  deleted: boolean;
}

// --- Reading and merging ---

const isTime = (v: unknown): v is string =>
  typeof v === "string" && !Number.isNaN(Date.parse(v));

export function isTask(v: any): v is Task {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof v.id === "string" &&
    typeof v.name === "string" &&
    typeof v.project === "string" &&
    (v.rate === undefined || isRate(v.rate)) &&
    (v.status === "in_progress" || v.status === "done") &&
    Array.isArray(v.sessions) &&
    v.sessions.every(
      (s: any) => isTime(s?.start) && (s.end === null || isTime(s.end)),
    ) &&
    isTime(v.updatedAt) &&
    typeof v.deleted === "boolean"
  );
}

function parseLine(line: string): Task | undefined {
  try {
    const value = JSON.parse(line);
    return isTask(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Parses one JSONL file. An unreadable last line with no newline is a partly
 * written record and is ignored. Any other unreadable line is skipped too, but
 * its line number is returned so the user can be told.
 */
export function parseLog(text: string): {
  records: Task[];
  badLines: number[];
} {
  const records: Task[] = [];
  const badLines: number[] = [];
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    const task = parseLine(line);
    if (task) records.push(task);
    else if (i < lines.length - 1) badLines.push(i + 1);
  });
  return { records, badLines };
}

/**
 * Keeps the newest copy of each task and drops deleted tasks. If two copies
 * have the same updatedAt, the later one in `records` wins.
 */
export function mergeRecords(records: Iterable<Task>): Task[] {
  const newest = new Map<string, Task>();
  for (const r of records) {
    const current = newest.get(r.id);
    if (!current || Date.parse(r.updatedAt) >= Date.parse(current.updatedAt))
      newest.set(r.id, r);
  }
  return [...newest.values()].filter((t) => !t.deleted);
}

// --- Queries ---

export const isRunning = (t: Task) => t.sessions.some((s) => s.end === null);
export const isPaused = (t: Task) =>
  t.status === "in_progress" && !isRunning(t);

/**
 * Total time over all sessions, each rounded to the nearest second, so the
 * sessions shown add up to the total shown. A running session counts up to `now`.
 */
export function elapsedMs(task: Task, now: Date): number {
  return task.sessions.reduce((sum, s) => {
    const end = s.end === null ? now.getTime() : Date.parse(s.end);
    return sum + roundToSecond(Math.max(0, end - Date.parse(s.start)));
  }, 0);
}

/** Most recently worked on first; running tasks come before all others. */
export function byRecency(tasks: Task[]): Task[] {
  const lastStart = (t: Task) =>
    Math.max(0, ...t.sessions.map((s) => Date.parse(s.start)));
  const lastEnd = (t: Task) =>
    Math.max(
      0,
      ...t.sessions.map((s) =>
        s.end === null ? Number.MAX_SAFE_INTEGER : Date.parse(s.end),
      ),
    );
  return [...tasks].sort(
    (a, b) => lastEnd(b) - lastEnd(a) || lastStart(b) - lastStart(a),
  );
}

/** Normally none or one. Two computers can each have started one before syncing. */
export const runningTasks = (tasks: Task[]) =>
  byRecency(tasks.filter(isRunning));
export const pausedTasks = (tasks: Task[]) => byRecency(tasks.filter(isPaused));

/**
 * Recent tasks to offer for cloning. Clones share a name and project, so each
 * pair is listed once, with its newest rate. The running task is left out.
 */
export function cloneCandidates(tasks: Task[], limit = 5): Task[] {
  const key = (t: Task) => JSON.stringify([t.name, t.project]);
  const seen = new Set(tasks.filter(isRunning).map(key));
  const result: Task[] = [];
  for (const t of byRecency(tasks)) {
    if (seen.has(key(t))) continue;
    seen.add(key(t));
    result.push(t);
  }
  return result.slice(0, limit);
}

/** Every project, most recently used first. */
export const recentProjects = (tasks: Task[]) => [
  ...new Set(byRecency(tasks).map((t) => t.project)),
];

// --- Actions ---
// Each returns only the new copies to append, in the order to append them.

/**
 * A changed copy of a task. Its updatedAt is always newer than the copy it
 * replaces, even if that one came from a computer whose clock is ahead.
 * Otherwise the change would lose the merge and silently disappear.
 */
function update(task: Task, changes: Partial<Task>, now: Date): Task {
  const updatedAt = new Date(
    Math.max(now.getTime(), Date.parse(task.updatedAt) + 1),
  ).toISOString();
  return { ...task, ...changes, updatedAt };
}

// `now` is when the change is made, and stamps updatedAt. `at` is when it
// takes effect, if that was given as an earlier time (`--at` or `--ago`).

/**
 * Ends any running session. Without `at` it ends now, but never before it
 * started (again, clock differences). An explicit `at` before the start is a
 * mistake, so it's refused instead.
 */
function closeSessions(task: Task, now: Date, at?: Date): Session[] {
  return task.sessions.map((s) => {
    if (s.end !== null) return s;
    const start = Date.parse(s.start);
    if (at === undefined)
      return {
        ...s,
        end: new Date(Math.max(now.getTime(), start)).toISOString(),
      };
    if (at.getTime() < start) {
      throw new Error(
        `"${task.name}" has been running since ${formatLocal(new Date(start), now)}, which is after ${formatLocal(at, now)}`,
      );
    }
    return { ...s, end: at.toISOString() };
  });
}

const pause = (task: Task, now: Date, at?: Date) =>
  update(
    task,
    { status: "in_progress", sessions: closeSessions(task, now, at) },
    now,
  );

export function pauseRunning(tasks: Task[], now: Date, at?: Date): Task[] {
  return runningTasks(tasks).map((t) => pause(t, now, at));
}

/** Starts a new task (cloning is the same thing), pausing whatever is running. */
export function startTask(
  tasks: Task[],
  { name, project, rate }: Pick<Task, "name" | "project" | "rate">,
  now: Date,
  at?: Date,
): Task[] {
  return [
    ...pauseRunning(tasks, now, at),
    {
      id: crypto.randomUUID(),
      name,
      project,
      ...(rate && { rate }),
      status: "in_progress",
      sessions: [{ start: (at ?? now).toISOString(), end: null }],
      updatedAt: now.toISOString(),
      deleted: false,
    },
  ];
}

/** Adds a session to a paused task, pausing whatever is running. */
export function resumeTask(
  tasks: Task[],
  id: string,
  now: Date,
  at?: Date,
): Task[] {
  const task = tasks.find((t) => t.id === id);
  if (!task || !isPaused(task))
    throw new Error("that task is no longer paused");
  if (at !== undefined) {
    const lastEnd = Math.max(...task.sessions.map((s) => Date.parse(s.end!)));
    if (at.getTime() < lastEnd) {
      throw new Error(
        `"${task.name}" was last paused at ${formatLocal(new Date(lastEnd), now)}, which is after ${formatLocal(at, now)}`,
      );
    }
  }
  const sessions = [
    ...task.sessions,
    { start: (at ?? now).toISOString(), end: null },
  ];
  return [...pauseRunning(tasks, now, at), update(task, { sessions }, now)];
}

/** Marks a running or paused task done. `at` ends a running session then. */
export function finishTask(
  tasks: Task[],
  id: string,
  now: Date,
  at?: Date,
): Task[] {
  const task = tasks.find((t) => t.id === id);
  if (!task || !(isRunning(task) || isPaused(task)))
    throw new Error("that task is no longer in progress");
  return [
    update(
      task,
      { status: "done", sessions: closeSessions(task, now, at) },
      now,
    ),
  ];
}

// --- Corrections (tt edit) ---

const sessionEnd = (s: Session, now: Date) =>
  s.end === null ? now.getTime() : Date.parse(s.end);

/**
 * Why `session` can't be saved alongside the task's `others`, or undefined if
 * it can. Only the session being changed is checked, so an odd old session
 * never blocks fixing a different one.
 */
export function sessionProblem(
  session: Session,
  others: Session[],
  now: Date,
): string | undefined {
  const start = Date.parse(session.start);
  if (start > now.getTime()) return "A session can't start in the future";
  if (session.end !== null) {
    const end = Date.parse(session.end);
    if (end < start) return "A session can't end before it starts";
    if (end > now.getTime()) return "A session can't end in the future";
  }
  const end = sessionEnd(session, now);
  const clash = others.find(
    (o) => start < sessionEnd(o, now) && Date.parse(o.start) < end,
  );
  if (clash) return "It overlaps another session of this task";
  // Two sessions that both start at the same moment overlap, even if zero-length.
  if (others.some((o) => Date.parse(o.start) === start))
    return "It overlaps another session of this task";
  return undefined;
}

/** Marks a draft done or in progress. Done ends a running session now. */
export function withStatus(task: Task, status: Status, now: Date): Task {
  return {
    ...task,
    status,
    sessions: status === "done" ? closeSessions(task, now) : task.sessions,
  };
}

/** Which copy of a task was loaded, to notice if it changed since. */
export type TaskCopy = Pick<Task, "id" | "updatedAt">;

/**
 * The task as it is now, or an error if it changed since `draft` was loaded.
 * If it's one of `several`, the error says which.
 */
function unchangedSince(tasks: Task[], draft: TaskCopy, several = false): Task {
  const current = tasks.find((t) => t.id === draft.id);
  if (!current) {
    const which = several ? "one of those tasks" : "that task";
    throw new Error(
      `${which} was deleted meanwhile, probably on another computer. Nothing was saved.`,
    );
  }
  if (current.updatedAt !== draft.updatedAt) {
    const which = several ? `"${current.name}"` : "that task";
    throw new Error(
      `${which} changed meanwhile, probably on another computer. Nothing was saved.`,
    );
  }
  return current;
}

/** Whether a draft differs from the task it was loaded from. */
export const editKey = (t: Task) =>
  JSON.stringify([t.name, t.project, t.rate, t.status, t.sessions]);

/**
 * Saves an edited copy of a task. `draft.updatedAt` must still be the task's
 * updatedAt, so a change made meanwhile on another computer isn't overwritten.
 */
export function editTask(tasks: Task[], draft: Task, now: Date): Task[] {
  const current = unchangedSince(tasks, draft);
  if (!draft.sessions.length)
    throw new Error("a task needs at least one session");
  if (
    draft.sessions.some(
      (s) => s.end !== null && Date.parse(s.end) < Date.parse(s.start),
    )
  ) {
    throw new Error("a session can't end before it starts");
  }
  if (draft.sessions.filter((s) => s.end === null).length > 1)
    throw new Error("only one session can be running");
  const { name, project, rate, status } = draft;
  const sessions = [...draft.sessions].sort(
    (a, b) => Date.parse(a.start) - Date.parse(b.start),
  );
  return [
    update(
      current,
      withStatus(
        { ...current, name, project, rate, status, sessions },
        status,
        now,
      ),
      now,
    ),
  ];
}

/** Deletes a task, unless it changed since it was loaded. */
export function deleteTask(tasks: Task[], draft: TaskCopy, now: Date): Task[] {
  return [update(unchangedSince(tasks, draft), { deleted: true }, now)];
}

/**
 * What to change on several tasks at once (tt edit --bulk). Each task keeps
 * its own value of anything left out. There are no sessions here: only one
 * task is worked on at a time, so the same times never belong to several.
 */
export interface BulkChanges {
  name?: string;
  project?: string;
  /** null removes the rate. */
  rate?: Rate | null;
  status?: Status;
}

/** A draft of one task with the changes. Done ends a running session now. */
export function withChanges(
  task: Task,
  { name, project, rate, status }: BulkChanges,
  now: Date,
): Task {
  const draft: Task = {
    ...task,
    name: name ?? task.name,
    project: project ?? task.project,
    rate: rate === undefined ? task.rate : (rate ?? undefined),
  };
  return status ? withStatus(draft, status, now) : draft;
}

/**
 * Changes several tasks, or none of them if any changed since it was loaded.
 * Tasks the changes make no difference to are left out.
 */
export function editTasks(
  tasks: Task[],
  loaded: TaskCopy[],
  changes: BulkChanges,
  now: Date,
): Task[] {
  return loaded
    .map((l) => unchangedSince(tasks, l, true))
    .flatMap((current) => {
      const draft = withChanges(current, changes, now);
      return editKey(draft) === editKey(current)
        ? []
        : [update(current, draft, now)];
    });
}

/** Deletes several tasks, or none of them if any changed since it was loaded. */
export function deleteTasks(
  tasks: Task[],
  loaded: TaskCopy[],
  now: Date,
): Task[] {
  return loaded.map((l) =>
    update(unchangedSince(tasks, l, true), { deleted: true }, now),
  );
}

/** Other tasks with time that overlaps this one's, for a warning. */
export function overlappingTasks(tasks: Task[], task: Task, now: Date): Task[] {
  const overlaps = (a: Session, b: Session) =>
    Date.parse(a.start) < sessionEnd(b, now) &&
    Date.parse(b.start) < sessionEnd(a, now);
  return tasks.filter(
    (t) =>
      t.id !== task.id &&
      t.sessions.some((s) => task.sessions.some((own) => overlaps(s, own))),
  );
}
