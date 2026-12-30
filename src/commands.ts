// The tracking commands: start, pause, resume, stop, status, and edit. Also
// runs edit (src/edit.ts), report (src/report.ts) and setup (src/setup.ts).
// Loaded with a dynamic import so `tt prompt` never evaluates it.

import { formatRate } from "./billing";
import {
  formatElapsed,
  type EditOptions,
  type ReportOptions,
  type SetupOptions,
  type TrackingCommand,
  type TrackOptions,
} from "./cli";
import { dataLocation } from "./config";
import { bulkEdit, edit } from "./edit";
import { report } from "./report";
import { firstRun, runSetup } from "./setup";
import { loadTasks } from "./store";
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
import { formatLocal, parseDuration, parseLocalTime } from "./time";
import {
  askRate,
  chooseProject,
  commit,
  describe,
  Exit,
  openMenu,
  print,
  taskOptions,
} from "./ui";

type Run = (
  tasks: Task[],
  at: Date | undefined,
  options: EditOptions,
) => Promise<void> | void;

const COMMANDS: Record<TrackingCommand, Run> = {
  start,
  pause,
  resume,
  stop,
  status,
  edit: (tasks, _at, { bulk }) => (bulk ? bulkEdit(tasks) : edit(tasks)),
};

export const runTracking = (
  command: TrackingCommand,
  options: TrackOptions & EditOptions,
) =>
  withTasks(async (tasks) => {
    const at = effectiveTime(options, new Date());
    await COMMANDS[command](tasks, at, options);
  });
export const runReport = (options: ReportOptions) =>
  withTasks((tasks) => report(tasks, options));
export const runSetupCommand = (options: SetupOptions) =>
  handleExit(() => runSetup(options));

/**
 * Loads the tasks and runs a command on them. The first time, setup runs
 * first. An Exit becomes its message and exit code.
 */
function withTasks(
  run: (tasks: Task[]) => Promise<void> | void,
): Promise<void> {
  return handleExit(async () => {
    const location = dataLocation() ?? (await firstRun());
    const { tasks, unreadable } = await loadTasks(location.dir);
    if (unreadable.length)
      process.stderr.write(
        `tt: skipped unreadable data: ${unreadable.join(", ")}\n`,
      );
    await run(tasks);
  });
}

async function handleExit(run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (err) {
    if (!(err instanceof Exit)) throw err;
    if (err.message) process.stderr.write(`tt: ${err.message}\n`);
    process.exitCode = err.code;
  }
}

/** The time given with --at or --ago, or undefined for now. It can't be in the future. */
export function effectiveTime(
  { at, ago }: TrackOptions,
  now: Date,
): Date | undefined {
  let time: Date;
  if (at !== undefined) {
    const parsed = parseLocalTime(at, now);
    if (typeof parsed === "string") throw new Exit(`--at: ${parsed}`, 2);
    time = parsed;
  } else if (ago !== undefined) {
    const ms = parseDuration(ago);
    if (typeof ms === "string") throw new Exit(`--ago: ${ms}`, 2);
    time = new Date(now.getTime() - ms);
  } else return undefined;
  if (time > now)
    throw new Exit(`--at: ${formatLocal(time, now)} is in the future`, 1);
  return time;
}

/** Says when the change took effect, if that wasn't now. */
export const withTime = (lines: string[], at: Date | undefined) =>
  at ? [...lines, `  as of ${formatLocal(at, new Date())}`] : lines;

/** Turns a rule broken by --at or --ago into a plain message, before any menu opens. */
export function check(attempt: () => unknown) {
  try {
    attempt();
  } catch (err) {
    throw new Exit((err as Error).message, 1);
  }
}

async function start(tasks: Task[], at: Date | undefined) {
  // Pausing the running task at `at` may be impossible; say so before asking anything.
  if (at) check(() => pauseRunning(tasks, new Date(), at));
  const menu = await openMenu("start");
  const recent = cloneCandidates(tasks);
  const NEW = "new";
  const choice = recent.length
    ? await menu.select("Start which task?", [
        ...recent.map((t) => ({
          value: t.id,
          label: t.name,
          hint: t.rate ? `${t.project} · ${formatRate(t.rate)}` : t.project,
        })),
        { value: NEW, label: "New task…" },
      ])
    : NEW;

  let task: Pick<Task, "name" | "project" | "rate"> | undefined = recent.find(
    (t) => t.id === choice,
  );
  if (!task) {
    const name = await menu.text("Task name", "Name");
    const project = await chooseProject(menu, recentProjects(tasks));
    task = { name, project, rate: await askRate(menu) };
  }
  menu.close(
    withTime(
      await commit((current, now) => startTask(current, task, now, at)),
      at,
    ),
  );
}

async function pause(tasks: Task[], at: Date | undefined) {
  if (!runningTasks(tasks).length) throw new Exit("no timer is running", 1);
  print(
    withTime(
      await commit((current, now) => pauseRunning(current, now, at)),
      at,
    ),
  );
}

async function resume(tasks: Task[], at: Date | undefined) {
  const paused = pausedTasks(tasks);
  if (!paused.length) {
    const running = runningTasks(tasks)[0];
    throw new Exit(
      running
        ? `no paused tasks; "${running.name}" is already running`
        : "no paused tasks",
      1,
    );
  }
  if (at) check(() => pauseRunning(tasks, new Date(), at));
  if (paused.length === 1) {
    if (at) check(() => resumeTask(tasks, paused[0]!.id, new Date(), at));
    return print(
      withTime(
        await commit((current, now) =>
          resumeTask(current, paused[0]!.id, now, at),
        ),
        at,
      ),
    );
  }
  const menu = await openMenu("resume");
  const id = await menu.select("Resume which task?", taskOptions(paused));
  menu.close(
    withTime(
      await commit((current, now) => resumeTask(current, id, now, at)),
      at,
    ),
  );
}

async function stop(tasks: Task[], at: Date | undefined) {
  const running = runningTasks(tasks);
  if (running.length) {
    // If two computers each left a timer running, the newest one is "the"
    // task. The others are paused, not marked done.
    const { id } = running[0]!;
    const change = (current: Task[], now: Date) => [
      ...pauseRunning(
        current.filter((t) => t.id !== id),
        now,
        at,
      ),
      ...finishTask(current, id, now, at),
    ];
    return print(withTime(await commit(change), at));
  }
  const paused = pausedTasks(tasks);
  if (!paused.length)
    throw new Exit("no timer is running and no tasks are paused", 1);
  if (at)
    throw new Exit(
      'no timer is running, so there\'s nothing to stop then. To mark a paused task done, run "tt stop" alone.',
      1,
    );
  const menu = await openMenu("stop");
  const id = await menu.select(
    "No timer is running. Mark which paused task as done?",
    taskOptions(paused),
  );
  menu.close(await commit((current, now) => finishTask(current, id, now)));
}

function status(tasks: Task[]) {
  print(statusLines(tasks, new Date()));
}

/** What `tt status` prints. */
export function statusLines(tasks: Task[], now: Date): string[] {
  const running = runningTasks(tasks);
  if (!running.length) {
    const n = pausedTasks(tasks).length;
    const hint = n
      ? ` ${n} paused ${n === 1 ? "task" : "tasks"}: continue with "tt resume".`
      : "";
    return [`No timer is running.${hint}`];
  }
  return running.flatMap((t) => {
    const session = t.sessions.findLast((s) => s.end === null)!;
    const thisSession =
      t.sessions.length > 1
        ? ` (${formatElapsed(elapsedMs({ ...t, sessions: [session] }, now))} this session)`
        : "";
    return [
      describe(t, now),
      `  since ${formatLocal(new Date(session.start), now)}${thisSession}`,
    ];
  });
}
