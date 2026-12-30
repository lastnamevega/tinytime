// The pure parts of `tt edit`: how tasks are listed and how typed times are
// read and checked. Shared by the CLI (src/edit.ts) and the web app, so both
// imports nothing with file access.

import { formatRate } from "./billing";
import { formatElapsed } from "./cli";
import {
  byRecency,
  editKey,
  elapsedMs,
  isRunning,
  sessionProblem,
  withChanges,
  type BulkChanges,
  type Session,
  type Task,
} from "./tasks";
import {
  formatDate,
  formatDateTime,
  formatLocal,
  parseLocalTime,
} from "./time";

export type Option = { value: string; label: string; hint?: string };

/** The tasks to choose from, most recent first. */
export function pickOptions(tasks: Task[], now = new Date()): Option[] {
  return byRecency(tasks).map((t) => {
    const last = t.sessions.at(-1);
    const when = last ? formatDate(new Date(last.start)) : "no sessions";
    return {
      value: t.id,
      label: `${isRunning(t) ? "▶ " : ""}${t.name}`,
      hint: `${t.project} · ${when} · ${formatElapsed(elapsedMs(t, now))} · ${statusText(t)}`,
    };
  });
}

/**
 * A task to choose, as "name" with "project · H:MM:SS", and when it was
 * paused if it is, so tasks with the same name can be told apart.
 */
export function taskOption(t: Task, now: Date): Option {
  const end = t.sessions.at(-1)?.end;
  const paused =
    end && t.status !== "done"
      ? ` · paused at ${formatLocal(new Date(end), now)}`
      : "";
  return {
    value: t.id,
    label: t.name,
    hint: `${t.project} · ${formatElapsed(elapsedMs(t, now))}${paused}`,
  };
}

export const statusText = (t: Task) =>
  isRunning(t) ? "running" : t.status === "done" ? "done" : "paused";
export const plural = (n: number, word: string) =>
  `${n} ${word}${n === 1 ? "" : "s"}`;

// --- Several tasks at once (tt edit --bulk) ---

/** What every task has in common, or undefined if they differ. */
export function inCommon<T>(tasks: Task[], get: (t: Task) => T): T | undefined {
  const values = tasks.map(get);
  return values.every((v) => v === values[0]) ? values[0] : undefined;
}

/** The rates of several tasks, as "$85.00/hr", "none", or "mixed". */
export const ratesText = (tasks: Task[]) =>
  inCommon(tasks, (t) => (t.rate ? formatRate(t.rate) : "none")) ?? "mixed";

/** Several tasks in one line, as "3 tasks · Website · paused · 4:30:00". */
export function bulkSummary(tasks: Task[], now: Date): string {
  const project =
    inCommon(tasks, (t) => t.project) ??
    plural(new Set(tasks.map((t) => t.project)).size, "project");
  const status = inCommon(tasks, statusText) ?? "mixed statuses";
  const total = tasks.reduce((sum, t) => sum + elapsedMs(t, now), 0);
  return `${plural(tasks.length, "task")} · ${project} · ${status} · ${formatElapsed(total)}`;
}

/** Whether the changes make a difference to any of the tasks. */
export const changesAny = (tasks: Task[], changes: BulkChanges, now: Date) =>
  tasks.some((t) => editKey(withChanges(t, changes, now)) !== editKey(t));

/** A long list cut to its first lines, so it doesn't fill the screen. */
export const firstLines = (lines: string[], max = 10) =>
  lines.length <= max
    ? lines
    : [...lines.slice(0, max), `…and ${lines.length - max} more`];

// --- Times ---

/**
 * A typed time as UTC ISO, or an error. `current` is shown as
 * formatDateTime(current); if it's left as it was, it's kept exactly (with its
 * seconds). A time typed without a date is on the same day as `day`.
 */
export function resolveTime(
  input: string,
  current: string | null,
  day: Date,
): string | { error: string } {
  if (current !== null && input.trim() === formatDateTime(new Date(current)))
    return current;
  const parsed = parseLocalTime(input, day);
  return typeof parsed === "string" ? { error: parsed } : parsed.toISOString();
}

/**
 * Why a typed time can't be used, or undefined if it can. `toSession` builds
 * the session to check against the task's `others`.
 */
export function timeProblem(
  input: string,
  current: string | null,
  day: Date,
  toSession: (iso: string) => Session,
  others: Session[],
  now = new Date(),
): string | undefined {
  const iso = resolveTime(input, current, day);
  if (typeof iso !== "string") return iso.error;
  const problem = sessionProblem(toSession(iso), others, now);
  const sameDayOnly = !input.includes("-"); // it parsed, so a dash means a date
  if (problem === "A session can't end before it starts" && sameDayOnly) {
    return `${problem}. For a later day, type the date too (${formatDate(day)} is assumed).`;
  }
  return problem;
}
