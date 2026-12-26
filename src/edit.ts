// tt edit: fix a task's name, project, billable rate, status, or session times,
// or delete it.
//
// Changes are collected in a draft and saved together, so Ctrl+C or Esc at any
// point leaves the data as it was.

import { formatRate } from "./billing";
import { formatElapsed } from "./cli";
import {
  byRecency,
  deleteTask,
  editTask,
  elapsedMs,
  isRunning,
  overlappingTasks,
  recentProjects,
  sessionProblem,
  withStatus,
  type Session,
  type Task,
} from "./tasks";
import { formatDate, formatDateTime, formatSession, parseLocalTime, TIME_FORMAT_HINT } from "./time";
import { askRate, chooseProject, describe, Exit, openMenu, save, type Menu, type Option } from "./ui";

export async function edit(tasks: Task[]) {
  if (!tasks.length) throw new Exit("there are no tasks to edit", 1);
  const menu = await openMenu("edit");
  const id = await menu.search("Edit which task?", pickOptions(tasks));
  const original = tasks.find((t) => t.id === id)!;
  let draft: Task = structuredClone(original);
  let next: string | undefined;

  for (;;) {
    const changed = key(draft) !== key(original);
    const action = await menu.select(
      `${draft.name} · ${draft.project} · ${statusText(draft)} · ${formatElapsed(elapsedMs(draft, new Date()))}`,
      [
        { value: "name", label: "Rename" },
        { value: "project", label: "Change project", hint: draft.project },
        draft.status === "done"
          ? { value: "status", label: "Mark as in progress" }
          : { value: "status", label: "Mark as done", hint: isRunning(draft) ? "stops the timer" : undefined },
        { value: "sessions", label: "Change times", hint: plural(draft.sessions.length, "session") },
        { value: "rate", label: "Change billable rate", hint: draft.rate ? formatRate(draft.rate) : "none" },
        { value: "delete", label: "Delete this task…" },
        changed ? { value: "save", label: "Save changes" } : { value: "quit", label: "Close", hint: "nothing changed" },
      ],
      next,
    );
    next = "save";
    switch (action) {
      case "name":
        draft = { ...draft, name: await menu.text("Task name", "Name", draft.name) };
        break;
      case "project":
        draft = { ...draft, project: await chooseProject(menu, recentProjects(tasks), draft.project) };
        break;
      case "status":
        draft = withStatus(draft, draft.status === "done" ? "in_progress" : "done", new Date());
        break;
      case "sessions":
        draft = await editSessions(menu, draft);
        break;
      case "rate":
        draft = { ...draft, rate: await askRate(menu, draft.rate) };
        break;
      case "delete":
        if (!(await menu.confirm(`Delete "${draft.name}" and all its time?`))) {
          next = undefined;
          break;
        }
        return menu.close((await save((current, now) => deleteTask(current, original, now))).changed.map(deleted));
      case "save":
        return menu.close(await saveDraft(draft));
      case "quit":
        return menu.close(["Nothing was changed."]);
    }
    if (key(draft) === key(original)) next = undefined;
  }
}

async function saveDraft(draft: Task): Promise<string[]> {
  let others: Task[] = [];
  const { changed, now } = await save((current, now) => {
    const saved = editTask(current, draft, now);
    others = overlappingTasks(current, saved[0]!, now);
    return saved;
  });
  return [
    `Saved. ${describe(changed[0]!, now)}`,
    ...others.map((t) => `Note: its time overlaps "${t.name}" (${t.project}).`),
  ];
}

/** Lists sessions to change, delete, or add to, until "Done". */
async function editSessions(menu: Menu, draft: Task): Promise<Task> {
  let next: string | undefined;
  for (;;) {
    const sessions = [...draft.sessions].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    const now = new Date();
    const choice = await menu.select(
      "Which session?",
      [
        ...sessions.map((s, i) => ({
          value: String(i),
          label: formatSession(s),
          hint: formatElapsed(elapsedMs({ ...draft, sessions: [s] }, now)),
        })),
        { value: "add", label: "Add a session…" },
        { value: "back", label: "Back" },
      ],
      next,
    );
    if (choice === "back") return draft;
    if (choice === "add") {
      draft = { ...draft, sessions: [...sessions, await newSession(menu, sessions)] };
      next = "back";
      continue;
    }
    const i = Number(choice);
    const updated = await editSession(menu, sessions[i]!, sessions.filter((_, j) => j !== i));
    if (updated === "back") {
      next = choice;
      continue;
    }
    if (updated === "delete" && sessions.length === 1) {
      menu.warn('A task needs at least one session. To remove the whole task, choose "Delete this task…".');
      next = choice;
      continue;
    }
    draft = { ...draft, sessions: sessions.flatMap((s, j) => (j !== i ? [s] : updated === "delete" ? [] : [updated])) };
    next = "back";
  }
}

async function editSession(menu: Menu, s: Session, others: Session[]): Promise<Session | "delete" | "back"> {
  const running = s.end === null;
  const action = await menu.select(formatSession(s), [
    { value: "start", label: "Change start" },
    { value: "end", label: running ? "Set an end time" : "Change end", hint: running ? "pauses the timer" : undefined },
    { value: "delete", label: "Delete this session" },
    { value: "back", label: "Back" },
  ]);
  if (action === "back" || action === "delete") return action;
  if (action === "start") {
    return { ...s, start: await askTime(menu, "Start", s.start, new Date(s.start), (start) => ({ ...s, start }), others) };
  }
  const end = await askTime(menu, "End", s.end, new Date(s.start), (end) => ({ ...s, end }), others);
  return { ...s, end };
}

async function newSession(menu: Menu, others: Session[]): Promise<Session> {
  // The start is checked on its own first, with a placeholder end at the same moment.
  const start = await askTime(menu, "Start", null, new Date(), (start) => ({ start, end: start }), others);
  const end = await askTime(menu, "End", null, new Date(start), (end) => ({ start, end }), others);
  return { start, end };
}

/**
 * Asks for a local time and returns it as UTC ISO. `current` is prefilled, and
 * if it's left as it was, kept exactly (with its seconds). A time typed
 * without a date is on the same day as `day`. `toSession` builds the session to check.
 */
async function askTime(
  menu: Menu,
  label: string,
  current: string | null,
  day: Date,
  toSession: (iso: string) => Session,
  others: Session[],
): Promise<string> {
  const shown = current === null ? undefined : formatDateTime(new Date(current));
  const resolve = (input: string): string | { error: string } => {
    if (current !== null && input.trim() === shown) return current;
    const parsed = parseLocalTime(input, day);
    return typeof parsed === "string" ? { error: parsed } : parsed.toISOString();
  };
  const check = (input: string) => {
    const iso = resolve(input);
    if (typeof iso !== "string") return iso.error;
    const problem = sessionProblem(toSession(iso), others, new Date());
    const sameDayOnly = !input.includes("-"); // it parsed, so a dash means a date
    if (problem === "A session can't end before it starts" && sameDayOnly) {
      return `${problem}. For a later day, type the date too (${formatDate(day)} is assumed).`;
    }
    return problem;
  };
  const typed = await menu.input(`${label} (${TIME_FORMAT_HINT})`, check, { initialValue: shown, placeholder: TIME_FORMAT_HINT });
  // menu.input only returns once `check` passes, so this is a time.
  return resolve(typed) as string;
}

function pickOptions(tasks: Task[]): Option[] {
  const now = new Date();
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

const statusText = (t: Task) => (isRunning(t) ? "running" : t.status === "done" ? "done" : "paused");
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const key = (t: Task) => JSON.stringify([t.name, t.project, t.rate, t.status, t.sessions]);
const deleted = (t: Task) => `Deleted: ${t.name} · ${t.project}`;
