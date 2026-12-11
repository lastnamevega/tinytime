// The tracking commands: start, pause, resume, stop, status, and edit. Also
// runs edit (src/edit.ts) and report (src/report.ts).
// Loaded with a dynamic import so `tt prompt` never evaluates it.

import { formatElapsed, type ReportOptions, type TrackingCommand } from "./cli";
import { edit } from "./edit";
import { report } from "./report";
import { dataDir, loadTasks } from "./store";
import {
  cloneCandidates,
  elapsedMs,
  finishTask,
  pausedTasks,
  pauseRunning,
  recentProjects,
  resumeTask,
  runningTasks,
  startTask,
  type Task,
} from "./tasks";
import { formatLocal } from "./time";
import { chooseProject, commit, describe, Exit, openMenu, print, taskOptions } from "./ui";

const COMMANDS: Record<TrackingCommand, (tasks: Task[]) => Promise<void> | void> = {
  start,
  pause,
  resume,
  stop,
  status,
  edit,
};

export const runTracking = (command: TrackingCommand) => withTasks(COMMANDS[command]);
export const runReport = (options: ReportOptions) => withTasks((tasks) => report(tasks, options));

/** Loads the tasks, runs a command on them, and turns an Exit into its message and code. */
async function withTasks(run: (tasks: Task[]) => Promise<void> | void): Promise<void> {
  try {
    const { tasks, unreadable } = await loadTasks(dataDir());
    if (unreadable.length) process.stderr.write(`tt: skipped unreadable data: ${unreadable.join(", ")}\n`);
    await run(tasks);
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
