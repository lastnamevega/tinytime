// The tracking commands: start, pause, resume, stop, status.
// Loaded with a dynamic import so `tt prompt` never evaluates it.

import { formatElapsed, type TrackingCommand } from "./cli";
import { appendTasks, dataDir, loadTasks } from "./store";
import {
  cloneCandidates,
  elapsedMs,
  finishTask,
  isRunning,
  pausedTasks,
  pauseRunning,
  recentProjects,
  resumeTask,
  runningTasks,
  startTask,
  type Task,
} from "./tasks";

/** Ends a command early with a message and exit code. */
class Exit extends Error {
  constructor(message: string, readonly code: number) {
    super(message);
  }
}

const COMMANDS: Record<TrackingCommand, (tasks: Task[]) => Promise<void> | void> = {
  start,
  pause,
  resume,
  stop,
  status,
};

export async function runTracking(command: TrackingCommand): Promise<void> {
  try {
    const { tasks, unreadable } = await loadTasks(dataDir());
    if (unreadable.length) process.stderr.write(`tt: skipped unreadable data: ${unreadable.join(", ")}\n`);
    await COMMANDS[command](tasks);
  } catch (err) {
    if (!(err instanceof Exit)) throw err;
    if (err.message) process.stderr.write(`tt: ${err.message}\n`);
    process.exitCode = err.code;
  }
}

async function start(tasks: Task[]) {
  const menu = await openMenu("start");
  const recent = cloneCandidates(tasks);
  const NEW = "new";
  const choice = recent.length
    ? await menu.select("Start which task?", [
        ...recent.map((t) => ({ value: t.id, label: t.name, hint: t.project })),
        { value: NEW, label: "New task…" },
      ])
    : NEW;

  let task: Pick<Task, "name" | "project"> | undefined = recent.find((t) => t.id === choice);
  if (!task) {
    const name = await menu.text("Task name", "Name");
    task = { name, project: await chooseProject(menu, recentProjects(tasks)) };
  }
  menu.close(await commit((current, now) => startTask(current, task, now)));
}

async function chooseProject(menu: Menu, projects: string[]): Promise<string> {
  if (projects.length) {
    // Values are indexes, so no project name can clash with "New project…".
    // The most recent project comes first, which preselects it.
    const choice = await menu.select("Project", [
      ...projects.map((label, i) => ({ value: String(i), label })),
      { value: "new", label: "New project…" },
    ]);
    if (choice !== "new") return projects[Number(choice)]!;
  }
  return menu.text("Project name", "Project");
}

async function pause(tasks: Task[]) {
  if (!runningTasks(tasks).length) throw new Exit("no timer is running", 1);
  print(await commit(pauseRunning));
}

async function resume(tasks: Task[]) {
  const paused = pausedTasks(tasks);
  if (!paused.length) {
    const running = runningTasks(tasks)[0];
    throw new Exit(running ? `no paused tasks; "${running.name}" is already running` : "no paused tasks", 1);
  }
  if (paused.length === 1) {
    return print(await commit((current, now) => resumeTask(current, paused[0]!.id, now)));
  }
  const menu = await openMenu("resume");
  const id = await menu.select("Resume which task?", taskOptions(paused));
  menu.close(await commit((current, now) => resumeTask(current, id, now)));
}

async function stop(tasks: Task[]) {
  const running = runningTasks(tasks);
  if (running.length) {
    // If two computers each left a timer running, the newest one is "the"
    // task. The others are paused, not marked done.
    const { id } = running[0]!;
    const change = (current: Task[], now: Date) => [
      ...pauseRunning(current.filter((t) => t.id !== id), now),
      ...finishTask(current, id, now),
    ];
    return print(await commit(change));
  }
  const paused = pausedTasks(tasks);
  if (!paused.length) throw new Exit("no timer is running and no tasks are paused", 1);
  const menu = await openMenu("stop");
  const id = await menu.select("No timer is running. Mark which paused task as done?", taskOptions(paused));
  menu.close(await commit((current, now) => finishTask(current, id, now)));
}

function status(tasks: Task[]) {
  const now = new Date();
  const running = runningTasks(tasks);
  if (!running.length) {
    const n = pausedTasks(tasks).length;
    const hint = n ? ` ${n} paused ${n === 1 ? "task" : "tasks"}: continue with "tt resume".` : "";
    return print([`No timer is running.${hint}`]);
  }
  print(
    running.flatMap((t) => {
      const session = t.sessions.findLast((s) => s.end === null)!;
      const thisSession =
        t.sessions.length > 1 ? ` (${formatElapsed(elapsedMs({ ...t, sessions: [session] }, now))} this session)` : "";
      return [describe(t, now), `  since ${formatLocal(new Date(session.start), now)}${thisSession}`];
    }),
  );
}

// --- Helpers ---

/**
 * Applies a change and returns one line describing each changed task.
 * It reloads first, because the data may have changed while a menu was open.
 */
async function commit(change: (tasks: Task[], now: Date) => Task[]): Promise<string[]> {
  const dir = dataDir();
  const { tasks } = await loadTasks(dir);
  const now = new Date();
  const changed = change(tasks, now);
  appendTasks(dir, changed);
  return changed.map((t) => describe(t, now));
}

function describe(t: Task, now: Date): string {
  const prefix = isRunning(t) ? "▶" : t.status === "done" ? "✔ Done:" : "Paused:";
  return `${prefix} ${t.name} · ${t.project} · ${formatElapsed(elapsedMs(t, now))}`;
}

/** Local time as HH:MM, with the date if it isn't today. */
function formatLocal(d: Date, now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return time;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
}

function taskOptions(tasks: Task[]) {
  const now = new Date();
  return tasks.map((t) => ({ value: t.id, label: t.name, hint: `${t.project} · ${formatElapsed(elapsedMs(t, now))}` }));
}

function print(lines: string[]) {
  process.stdout.write(lines.join("\n") + "\n");
}

type Menu = Awaited<ReturnType<typeof openMenu>>;

/** Thin wrapper over @clack/prompts that turns Ctrl+C and Esc into an Exit. */
async function openMenu(command: string) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Exit(`${command} needs an interactive terminal here (stdin and stdout must be a TTY)`, 2);
  }
  const p = await import("@clack/prompts");
  const orCancel = (value: string | symbol): string => {
    if (typeof value === "string") return value;
    p.cancel("Cancelled. Nothing was changed.");
    throw new Exit("", 130);
  };
  return {
    async select(message: string, options: { value: string; label: string; hint?: string }[]) {
      return orCancel(await p.select({ message, options }));
    },
    async text(message: string, what: string) {
      const typed = await p.text({ message, validate: (v) => (v?.trim() ? undefined : `${what} can't be empty`) });
      return orCancel(typed).trim();
    },
    close(lines: string[]) {
      p.outro(lines.join("\n   "));
    },
  };
}
