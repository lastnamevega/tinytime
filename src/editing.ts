// The pure parts of `tt edit`: how tasks are listed and how typed times are
// read and checked. Shared by the CLI (src/edit.ts) and the web app, so both
// imports nothing with file access.

import { formatElapsed } from "./cli";
import { byRecency, elapsedMs, isRunning, sessionProblem, type Session, type Task } from "./tasks";
import { formatDate, formatDateTime, formatLocal, parseLocalTime } from "./time";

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
  const paused = end && t.status !== "done" ? ` · paused at ${formatLocal(new Date(end), now)}` : "";
  return { value: t.id, label: t.name, hint: `${t.project} · ${formatElapsed(elapsedMs(t, now))}${paused}` };
}

export const statusText = (t: Task) => (isRunning(t) ? "running" : t.status === "done" ? "done" : "paused");
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** Whether a draft differs from the task it was loaded from. */
export const editKey = (t: Task) => JSON.stringify([t.name, t.project, t.rate, t.status, t.sessions]);

/**
 * A typed time as UTC ISO, or an error. `current` is shown as
 * formatDateTime(current); if it's left as it was, it's kept exactly (with its
 * seconds). A time typed without a date is on the same day as `day`.
 */
export function resolveTime(input: string, current: string | null, day: Date): string | { error: string } {
  if (current !== null && input.trim() === formatDateTime(new Date(current))) return current;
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
