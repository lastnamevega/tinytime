// tt edit: fix a task's name, project, billable rate, status, or session times,
// or delete it. With --bulk, the same for several tasks, except the times.
//
// Changes are collected in a draft and saved together, so Ctrl+C or Esc at any
// point leaves the data as it was.

import { formatRate, parseRate, RATE_HINT } from "./billing";
import { formatElapsed } from "./cli";
import {
  bulkSummary,
  changesAny,
  firstLines,
  inCommon,
  pickOptions,
  plural,
  ratesText,
  resolveTime,
  statusText,
  timeProblem,
} from "./editing";
import {
  byRecency,
  deleteTask,
  deleteTasks,
  editKey,
  editTask,
  editTasks,
  elapsedMs,
  isRunning,
  overlappingTasks,
  recentProjects,
  withChanges,
  withStatus,
  type BulkChanges,
  type Session,
  type Task,
  type TaskCopy,
} from "./tasks";
import { formatDateTime, formatSession, TIME_FORMAT_HINT } from "./time";
import {
  askRate,
  chooseProject,
  describe,
  Exit,
  openMenu,
  save,
  type Menu,
} from "./ui";

export async function edit(tasks: Task[]) {
  if (!tasks.length) throw new Exit("there are no tasks to edit", 1);
  const menu = await openMenu("edit");
  const id = await menu.search("Edit which task?", pickOptions(tasks));
  const original = tasks.find((t) => t.id === id)!;
  let draft: Task = structuredClone(original);
  let next: string | undefined;

  for (;;) {
    const changed = editKey(draft) !== editKey(original);
    const action = await menu.select(
      `${draft.name} · ${draft.project} · ${statusText(draft)} · ${formatElapsed(elapsedMs(draft, new Date()))}`,
      [
        { value: "name", label: "Rename" },
        { value: "project", label: "Change project", hint: draft.project },
        draft.status === "done"
          ? { value: "status", label: "Mark as in progress" }
          : {
              value: "status",
              label: "Mark as done",
              hint: isRunning(draft) ? "stops the timer" : undefined,
            },
        {
          value: "sessions",
          label: "Change times",
          hint: plural(draft.sessions.length, "session"),
        },
        {
          value: "rate",
          label: "Change billable rate",
          hint: draft.rate ? formatRate(draft.rate) : "none",
        },
        { value: "delete", label: "Delete this task…" },
        changed
          ? { value: "save", label: "Save changes" }
          : { value: "quit", label: "Close", hint: "nothing changed" },
      ],
      next,
    );
    next = "save";
    switch (action) {
      case "name":
        draft = {
          ...draft,
          name: await menu.text("Task name", "Name", draft.name),
        };
        break;
      case "project":
        draft = {
          ...draft,
          project: await chooseProject(
            menu,
            recentProjects(tasks),
            draft.project,
          ),
        };
        break;
      case "status":
        draft = withStatus(
          draft,
          draft.status === "done" ? "in_progress" : "done",
          new Date(),
        );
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
        return menu.close(
          (
            await save((current, now) => deleteTask(current, original, now))
          ).changed.map(deleted),
        );
      case "save":
        return menu.close(await saveDraft(draft));
      case "quit":
        return menu.close(["Nothing was changed."]);
    }
    if (editKey(draft) === editKey(original)) next = undefined;
  }
}

export async function saveDraft(draft: Task): Promise<string[]> {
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

/** `tt edit --bulk`: the same changes to 2 or more tasks, saved together. */
export async function bulkEdit(tasks: Task[]) {
  if (!tasks.length) throw new Exit("there are no tasks to edit", 1);
  if (tasks.length === 1)
    throw new Exit(
      'there\'s only one task. To edit it, run "tt edit" alone.',
      1,
    );
  const menu = await openMenu("edit --bulk");
  const originals = await chooseTasks(menu, tasks);
  menu.info(
    firstLines(originals.map((t) => `${t.name} · ${t.project}`)).join("\n"),
  );
  const count = originals.length;
  let changes: BulkChanges = {};
  let next: string | undefined;

  for (;;) {
    const now = new Date();
    const drafts = originals.map((t) => withChanges(t, changes, now));
    const action = await menu.select(
      bulkSummary(drafts, now),
      [
        {
          value: "name",
          label: "Rename",
          hint: inCommon(drafts, (t) => t.name) ?? "mixed",
        },
        {
          value: "project",
          label: "Change project",
          hint: inCommon(drafts, (t) => t.project) ?? "mixed",
        },
        {
          value: "status",
          label: "Change status",
          hint: inCommon(drafts, statusText) ?? "mixed",
        },
        {
          value: "rate",
          label: "Change billable rate",
          hint: ratesText(drafts),
        },
        { value: "delete", label: `Delete these ${count} tasks…` },
        changesAny(originals, changes, now)
          ? { value: "save", label: "Save changes" }
          : { value: "quit", label: "Close", hint: "nothing changed" },
      ],
      next,
    );
    switch (action) {
      case "name": {
        const typed = await menu.input(
          `Name for all ${count} tasks (empty: each keeps its own)`,
          () => undefined,
          {
            initialValue: changes.name,
          },
        );
        changes = { ...changes, name: typed || undefined };
        break;
      }
      case "project":
        changes = {
          ...changes,
          project: await askBulkProject(menu, tasks, drafts, changes),
        };
        break;
      case "status":
        changes = {
          ...changes,
          status: await askBulkStatus(menu, originals, changes),
        };
        break;
      case "rate":
        changes = { ...changes, rate: await askBulkRate(menu, changes) };
        break;
      case "delete":
        if (
          !(await menu.confirm(
            `Delete these ${count} tasks and all their time?`,
          ))
        )
          break;
        return menu.close(await deleteBulk(originals));
      case "save":
        return menu.close(await saveBulk(originals, changes));
      case "quit":
        return menu.close(["Nothing was changed."]);
    }
    next = changesAny(originals, changes, new Date()) ? "save" : undefined;
  }
}

/** Asks until at least 2 tasks are selected. Returns them most recent first. */
async function chooseTasks(menu: Menu, tasks: Task[]): Promise<Task[]> {
  let ids: string[] | undefined;
  for (;;) {
    ids = await menu.searchMany(
      "Edit which tasks? Select 2 or more",
      pickOptions(tasks),
      ids,
    );
    const selected = new Set(ids);
    if (selected.size >= 2)
      return byRecency(tasks).filter((t) => selected.has(t.id));
    menu.warn(
      'Select at least 2 tasks, with Tab. To edit one task, run "tt edit" alone.',
    );
  }
}

// Each of these returns undefined for "each keeps its own", which is always
// offered, so a choice can be taken back without cancelling the others.

async function askBulkProject(
  menu: Menu,
  tasks: Task[],
  drafts: Task[],
  changes: BulkChanges,
) {
  const choice = await menu.select(
    "Change project?",
    [
      { value: "set", label: "Choose a project for all…" },
      { value: "keep", label: "Each keeps its own" },
    ],
    changes.project === undefined ? "set" : "keep",
  );
  if (choice === "keep") return undefined;
  return chooseProject(
    menu,
    recentProjects(tasks),
    inCommon(drafts, (t) => t.project),
  );
}

async function askBulkStatus(
  menu: Menu,
  originals: Task[],
  changes: BulkChanges,
): Promise<BulkChanges["status"]> {
  const choice = await menu.select(
    "Status",
    [
      {
        value: "done",
        label: "Mark all as done",
        hint: originals.some(isRunning) ? "stops the timer" : undefined,
      },
      { value: "in_progress", label: "Mark all as in progress" },
      { value: "keep", label: "Each keeps its own" },
    ],
    changes.status,
  );
  return choice === "keep" ? undefined : (choice as BulkChanges["status"]);
}

async function askBulkRate(
  menu: Menu,
  changes: BulkChanges,
): Promise<BulkChanges["rate"]> {
  const choice = await menu.select(
    "Billable rate",
    [
      {
        value: "set",
        label: "Set a rate for all…",
        hint: "a flat rate is charged for each task",
      },
      { value: "remove", label: "Remove the rate from all" },
      { value: "keep", label: "Each keeps its own" },
    ],
    changes.rate === null ? "remove" : "set",
  );
  if (choice === "keep") return undefined;
  if (choice === "remove") return null;
  const problem = (v: string) => {
    const rate = parseRate(v);
    return !v.trim()
      ? `Type a rate, ${RATE_HINT}`
      : typeof rate === "string"
        ? rate
        : undefined;
  };
  const typed = await menu.input(
    `Billable rate for all (${RATE_HINT})`,
    problem,
    {
      initialValue: changes.rate ? formatRate(changes.rate) : undefined,
    },
  );
  const rate = parseRate(typed);
  return typeof rate === "string" ? undefined : rate; // checked above
}

export async function saveBulk(
  loaded: TaskCopy[],
  changes: BulkChanges,
): Promise<string[]> {
  const { changed, now } = await save((current, now) =>
    editTasks(current, loaded, changes, now),
  );
  if (!changed.length) return ["Nothing was changed."];
  const same = loaded.length - changed.length;
  return [
    `Saved ${plural(changed.length, "task")}.${same ? ` ${plural(same, "task")} needed no change.` : ""}`,
    ...firstLines(changed.map((t) => describe(t, now))),
  ];
}

export async function deleteBulk(loaded: TaskCopy[]): Promise<string[]> {
  const { changed } = await save((current, now) =>
    deleteTasks(current, loaded, now),
  );
  return [
    `Deleted ${plural(changed.length, "task")}.`,
    ...firstLines(changed.map(deleted)),
  ];
}

/** Lists sessions to change, delete, or add to, until "Done". */
async function editSessions(menu: Menu, draft: Task): Promise<Task> {
  let next: string | undefined;
  for (;;) {
    const sessions = [...draft.sessions].sort(
      (a, b) => Date.parse(a.start) - Date.parse(b.start),
    );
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
      draft = {
        ...draft,
        sessions: [...sessions, await newSession(menu, sessions)],
      };
      next = "back";
      continue;
    }
    const i = Number(choice);
    const updated = await editSession(
      menu,
      sessions[i]!,
      sessions.filter((_, j) => j !== i),
    );
    if (updated === "back") {
      next = choice;
      continue;
    }
    if (updated === "delete" && sessions.length === 1) {
      menu.warn(
        'A task needs at least one session. To remove the whole task, choose "Delete this task…".',
      );
      next = choice;
      continue;
    }
    draft = {
      ...draft,
      sessions: sessions.flatMap((s, j) =>
        j !== i ? [s] : updated === "delete" ? [] : [updated],
      ),
    };
    next = "back";
  }
}

async function editSession(
  menu: Menu,
  s: Session,
  others: Session[],
): Promise<Session | "delete" | "back"> {
  const running = s.end === null;
  const action = await menu.select(formatSession(s), [
    { value: "start", label: "Change start" },
    {
      value: "end",
      label: running ? "Set an end time" : "Change end",
      hint: running ? "pauses the timer" : undefined,
    },
    { value: "delete", label: "Delete this session" },
    { value: "back", label: "Back" },
  ]);
  if (action === "back" || action === "delete") return action;
  if (action === "start") {
    return {
      ...s,
      start: await askTime(
        menu,
        "Start",
        s.start,
        new Date(s.start),
        (start) => ({ ...s, start }),
        others,
      ),
    };
  }
  const end = await askTime(
    menu,
    "End",
    s.end,
    new Date(s.start),
    (end) => ({ ...s, end }),
    others,
  );
  return { ...s, end };
}

async function newSession(menu: Menu, others: Session[]): Promise<Session> {
  // The start is checked on its own first, with a placeholder end at the same moment.
  const start = await askTime(
    menu,
    "Start",
    null,
    new Date(),
    (start) => ({ start, end: start }),
    others,
  );
  const end = await askTime(
    menu,
    "End",
    null,
    new Date(start),
    (end) => ({ start, end }),
    others,
  );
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
  const shown =
    current === null ? undefined : formatDateTime(new Date(current));
  const check = (input: string) =>
    timeProblem(input, current, day, toSession, others);
  const typed = await menu.input(`${label} (${TIME_FORMAT_HINT})`, check, {
    initialValue: shown,
    placeholder: TIME_FORMAT_HINT,
  });
  // menu.input only returns once `check` passes, so this is a time.
  return resolveTime(typed, current, day) as string;
}

export const deleted = (t: Task) => `Deleted: ${t.name} · ${t.project}`;
