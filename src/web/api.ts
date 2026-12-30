// The web app's JSON API. Each endpoint does what the matching `tt` command
// does once its menu questions are answered, using the same rules and
// messages (src/commands.ts, src/edit.ts, src/report.ts, src/setup.ts).
//
// Times typed for --at and --ago are read in the server's local time, as the
// CLI reads them in the terminal's. The server only listens on this computer.

import { mkdirSync } from "node:fs";
import path from "node:path";
import { isRate, parseRate, type Rate } from "../billing";
import { HELP, parseArgs, type ReportOptions, type TrackOptions } from "../cli";
import { check, effectiveTime, statusLines, withTime } from "../commands";
import {
  computerNameProblem,
  configFile,
  dataLocation,
  defaultComputerName,
  expandFolder,
  findDropbox,
  readConfig,
  writeConfig,
  type Config,
  type Location,
} from "../config";
import {
  bench,
  doctorRows,
  formatDoctor,
  selfCommand,
  VERSION,
  versionLine,
} from "../diagnostics";
import { deleteBulk, deleted, saveBulk, saveDraft } from "../edit";
import { promptHint, promptSegment } from "../prompt";
import { buildReport, formatReport, resolveRange } from "../report";
import {
  checkWritable,
  copyOldData,
  copyOldDataQuestion,
  findOldData,
  folderProblem,
} from "../setup";
import { INIT } from "../shells";
import { loadTasks, logFiles } from "../store";
import {
  deleteTask,
  finishTask,
  isTask,
  pausedTasks,
  pauseRunning,
  resumeTask,
  runningTasks,
  startTask,
  type BulkChanges,
  type Task,
  type TaskCopy,
} from "../tasks";
import { formatDate } from "../time";
import { commit, Exit, save } from "../ui";

/** What every page needs: the settings, the tasks, and what `tt status` and `tt prompt` show. */
export interface State {
  version: string;
  versionLine: string;
  help: string;
  init: typeof INIT;
  /** The server's time zone. Times typed in the browser are read in it. */
  timeZone: string;
  /** The server's today, YYYY-MM-DD, which prefills the report dates. */
  today: string;
  setUp: boolean;
  /** Why the settings can't be read, if they're damaged. */
  configError?: string;
  dataFile?: string;
  /** Skipped lines, as "file.jsonl:12". */
  unreadable: string[];
  tasks: Task[];
  status: string[];
  prompt: { text: string; hint?: string };
}

export async function getState(): Promise<State> {
  const now = new Date();
  const base = {
    version: VERSION,
    versionLine: versionLine(),
    help: HELP,
    init: INIT,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    today: formatDate(now),
  };
  let location: Location | undefined;
  try {
    location = dataLocation();
  } catch (err) {
    const message = (err as Error).message;
    return {
      ...base,
      setUp: false,
      configError: message,
      unreadable: [],
      tasks: [],
      status: [],
      prompt: { text: "tt?", hint: promptHint(err as Error) },
    };
  }
  if (!location) {
    return {
      ...base,
      setUp: false,
      unreadable: [],
      tasks: [],
      status: [],
      prompt: { text: "", hint: promptHint("not-set-up") },
    };
  }
  const { tasks, unreadable } = await loadTasks(location.dir);
  const segment = await promptSegment(now);
  return {
    ...base,
    setUp: true,
    dataFile: path.join(location.dir, location.file),
    unreadable,
    tasks,
    status: statusLines(tasks, now),
    prompt: {
      text: segment.text,
      hint: segment.empty && promptHint(segment.empty),
    },
  };
}

// --- Tracking: start, pause, resume, stop ---

/** Loads the tasks, or refuses before setup, as the CLI does without a terminal. */
async function tasksOrExit(): Promise<Task[]> {
  const location = dataLocation();
  if (!location)
    throw new Exit(
      'tt isn\'t set up yet. Open "Setup" to choose the synced folder and name this computer.',
      2,
    );
  return (await loadTasks(location.dir)).tasks;
}

const when = (options: TrackOptions) =>
  effectiveTime(
    { at: blankToUndefined(options.at), ago: blankToUndefined(options.ago) },
    new Date(),
  );

function blankToUndefined(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v : undefined;
}

/** Like parseArgs: --at and --ago can't both be given. */
function checkTimeOptions(command: string, options: TrackOptions) {
  if (
    blankToUndefined(options.at) !== undefined &&
    blankToUndefined(options.ago) !== undefined
  ) {
    throw new Exit(`${command}: give --at or --ago only once`, 2);
  }
}

export interface StartRequest extends TrackOptions {
  /** A task to clone, from the recent tasks. */
  cloneId?: string;
  name?: string;
  project?: string;
  /** As typed, such as "85/hr". Empty for none. */
  rate?: string;
}

export async function start(body: StartRequest): Promise<string[]> {
  checkTimeOptions("start", body);
  const tasks = await tasksOrExit();
  const at = when(body);
  if (at) check(() => pauseRunning(tasks, new Date(), at));
  let task: Pick<Task, "name" | "project" | "rate">;
  if (body.cloneId) {
    const found = tasks.find((t) => t.id === body.cloneId);
    if (!found)
      throw new Exit(
        "that task was deleted meanwhile, probably on another computer. Nothing was saved.",
        1,
      );
    task = found;
  } else {
    const name = body.name?.trim();
    const project = body.project?.trim();
    if (!name) throw new Exit("Name can't be empty", 2);
    if (!project) throw new Exit("Project can't be empty", 2);
    task = { name, project, rate: rateOrExit(body.rate) };
  }
  return withTime(
    await commit((current, now) => startTask(current, task, now, at)),
    at,
  );
}

function rateOrExit(typed: string | undefined): Rate | undefined {
  if (!typed?.trim()) return undefined;
  const rate = parseRate(typed);
  if (typeof rate === "string") throw new Exit(rate, 2);
  return rate;
}

export async function pause(body: TrackOptions): Promise<string[]> {
  checkTimeOptions("pause", body);
  const tasks = await tasksOrExit();
  const at = when(body);
  if (!runningTasks(tasks).length) throw new Exit("no timer is running", 1);
  return withTime(
    await commit((current, now) => pauseRunning(current, now, at)),
    at,
  );
}

export async function resume(
  body: TrackOptions & { id?: string },
): Promise<string[]> {
  checkTimeOptions("resume", body);
  const tasks = await tasksOrExit();
  const at = when(body);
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
  const id = body.id ?? (paused.length === 1 ? paused[0]!.id : undefined);
  if (!id) throw new Exit("Choose which task to resume", 2);
  if (at) {
    check(() => pauseRunning(tasks, new Date(), at));
    check(() => resumeTask(tasks, id, new Date(), at));
  }
  return withTime(
    await commit((current, now) => resumeTask(current, id, now, at)),
    at,
  );
}

export async function stop(
  body: TrackOptions & { id?: string },
): Promise<string[]> {
  checkTimeOptions("stop", body);
  const tasks = await tasksOrExit();
  const at = when(body);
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
    return withTime(await commit(change), at);
  }
  const paused = pausedTasks(tasks);
  if (!paused.length)
    throw new Exit("no timer is running and no tasks are paused", 1);
  if (at)
    throw new Exit(
      'no timer is running, so there\'s nothing to stop then. To mark a paused task done, use "Stop" without a time.',
      1,
    );
  if (!body.id)
    throw new Exit(
      "No timer is running. Choose which paused task to mark as done",
      2,
    );
  const id = body.id;
  return commit((current, now) => finishTask(current, id, now));
}

// --- Edit ---

/** Saves a task edited in the browser. `draft.updatedAt` must still be current. */
export async function saveEdit(body: { draft?: unknown }): Promise<string[]> {
  if (!isTask(body.draft)) throw new Exit("that isn't a valid task", 2);
  await tasksOrExit();
  return saveDraft(body.draft);
}

export async function deleteEdit(body: {
  id?: unknown;
  updatedAt?: unknown;
}): Promise<string[]> {
  if (typeof body.id !== "string" || typeof body.updatedAt !== "string")
    throw new Exit("which task?", 2);
  await tasksOrExit();
  const draft = { id: body.id, updatedAt: body.updatedAt };
  return (
    await save((current, now) => deleteTask(current, draft, now))
  ).changed.map(deleted);
}

/** Makes the same changes to 2 or more tasks, as `tt edit --bulk`. All are saved, or none. */
export async function saveBulkEdit(body: {
  tasks?: unknown;
  changes?: unknown;
}): Promise<string[]> {
  const loaded = severalOrExit(body.tasks);
  const changes = bulkChangesOrExit(body.changes);
  await tasksOrExit();
  return saveBulk(loaded, changes);
}

export async function deleteBulkEdit(body: {
  tasks?: unknown;
}): Promise<string[]> {
  const loaded = severalOrExit(body.tasks);
  await tasksOrExit();
  return deleteBulk(loaded);
}

/** At least 2 different tasks. Each `updatedAt` must still be current when saving. */
function severalOrExit(list: unknown): TaskCopy[] {
  if (
    !Array.isArray(list) ||
    !list.every(
      (t) => typeof t?.id === "string" && typeof t?.updatedAt === "string",
    )
  ) {
    throw new Exit("which tasks?", 2);
  }
  const byId = new Map<string, TaskCopy>(
    list.map((t) => [t.id, { id: t.id, updatedAt: t.updatedAt }]),
  );
  if (byId.size < 2) throw new Exit("Select at least 2 tasks", 2);
  return [...byId.values()];
}

function bulkChangesOrExit(input: unknown): BulkChanges {
  if (typeof input !== "object" || input === null)
    throw new Exit("which changes?", 2);
  const { name, project, rate, status, ...rest } = input as Record<
    string,
    unknown
  >;
  if ("sessions" in rest)
    throw new Exit("times can only be changed on one task at a time", 2);
  if (Object.keys(rest).length)
    throw new Exit(`can't change ${Object.keys(rest).join(", ")}`, 2);
  const text = (value: unknown, what: string) => {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !value.trim())
      throw new Exit(`${what} can't be empty`, 2);
    return value.trim();
  };
  if (rate !== undefined && rate !== null && !isRate(rate))
    throw new Exit("that isn't a valid rate", 2);
  if (status !== undefined && status !== "done" && status !== "in_progress")
    throw new Exit("that isn't a valid status", 2);
  return {
    name: text(name, "Name"),
    project: text(project, "Project"),
    rate,
    status,
  };
}

// --- Report ---

/**
 * As the interactive `tt report` form: an empty start is the first entry, an
 * empty end is today.
 */
export async function report(body: ReportOptions): Promise<string[]> {
  const tasks = await tasksOrExit();
  const now = new Date();
  const today = formatDate(now);
  const from = body.from?.trim() || undefined;
  const to = body.to?.trim() || today;
  const range = resolveRange({ from, to }, tasks, now);
  if (typeof range === "string") throw new Exit(`report: ${range}`, 2);
  return formatReport(buildReport(tasks, range, now, !!body.combined));
}

// --- Setup ---

export interface SetupInfo {
  current?: Config;
  /** Why the current settings can't be used. They'll be replaced. */
  warning?: string;
  folder: string;
  folderPlaceholder: string;
  name: string;
  configFile: string;
  /** Set if TT_DATA_DIR overrides the folder in this server. */
  dataDirOverride?: string;
}

export function setupInfo(): SetupInfo {
  let current: Config | undefined;
  let warning: string | undefined;
  try {
    current = readConfig();
  } catch (err) {
    warning = `${(err as Error).message.replace(/ Run "tt setup".*$/, "")} They'll be replaced.`;
  }
  const dropbox = findDropbox();
  return {
    current,
    warning,
    folder: current?.dataDir ?? (dropbox ? path.join(dropbox, "tinytime") : ""),
    folderPlaceholder: path.join("~", "Dropbox", "tinytime"),
    name: current?.computer ?? defaultComputerName(),
    configFile: configFile(),
    dataDirOverride: process.env.TT_DATA_DIR
      ? path.resolve(process.env.TT_DATA_DIR)
      : undefined,
  };
}

/** The computers already using a folder, or why the folder can't be used. */
export function setupFolder(folder: string): {
  problem?: string;
  dataDir?: string;
  others: string[];
} {
  const problem = folderProblem(folder);
  if (problem) return { problem, others: [] };
  const dataDir = expandFolder(folder);
  return {
    dataDir,
    others: logFiles(dataDir).map((f) => f.replace(/\.jsonl$/, "")),
  };
}

export interface SetupRequest {
  folder?: string;
  name?: string;
  /** Yes, a name already used in the folder is this computer's. */
  reuse?: boolean;
  /** Whether to copy the tasks from before setup, once asked. */
  copyOld?: boolean;
}

/** Saved, or a question to answer first (then send the request again with the answer). */
export type SetupResult =
  | { lines: string[] }
  | { confirm: "reuse" | "copyOld"; message: string; defaultYes: boolean };

export async function setup(body: SetupRequest): Promise<SetupResult> {
  const name = body.name?.trim() ?? "";
  const folder = body.folder ?? "";
  const folderIssue = folderProblem(folder);
  if (folderIssue) throw new Exit(folderIssue, 2);
  const nameIssue = computerNameProblem(name);
  if (nameIssue) throw new Exit(nameIssue, 2);
  let current: Config | undefined;
  try {
    current = readConfig();
  } catch {
    current = undefined; // damaged: replaced
  }
  const dataDir = expandFolder(folder);
  const others = logFiles(dataDir).map((f) => f.replace(/\.jsonl$/, ""));
  // A name that's taken in this folder by another computer would give that
  // file two writers. Keeping this computer's own name is fine.
  const ours = current?.computer === name && current.dataDir === dataDir;
  if (others.includes(name) && !ours && !body.reuse) {
    return {
      confirm: "reuse",
      message: `"${name}" is already used in this folder. Is it this computer, for example before a reinstall? If another computer uses it, choose No.`,
      defaultYes: false,
    };
  }
  const config: Config = { dataDir, computer: name };
  const old = await findOldData(config);
  if (old && body.copyOld === undefined)
    return {
      confirm: "copyOld",
      message: copyOldDataQuestion(old),
      defaultYes: true,
    };

  mkdirSync(dataDir, { recursive: true });
  checkWritable(dataDir);
  writeConfig(config);
  // One line, unlike the CLI's: the page wraps it to the window's width.
  const lines = [
    `Saved. This computer is "${name}", and its data goes in ${path.join(dataDir, `${name}.jsonl`)}`,
  ];
  const rest = others.filter((o) => o !== name);
  if (rest.length) lines.push(`Also reading: ${rest.join(", ")}`);
  lines.push(`Settings: ${configFile()}`);
  if (old) lines.push(...(await copyOldData(config, old, !!body.copyOld)));
  if (process.env.TT_DATA_DIR) {
    lines.push(
      `Note: TT_DATA_DIR is set, so this server keeps using ${path.resolve(process.env.TT_DATA_DIR)} until it's unset.`,
    );
  }
  return { lines };
}

// --- Diagnostics ---

export const doctor = () => formatDoctor(doctorRows());

/** `tt bench`, timing this same `tt`'s `tt prompt`. */
export function runBench(body: { runs?: unknown }): string {
  const cmd = parseArgs(
    body.runs === undefined || body.runs === ""
      ? ["bench"]
      : ["bench", String(body.runs)],
  );
  if (cmd.kind === "error") throw new Exit(cmd.message, 2);
  if (cmd.kind !== "bench") throw new Exit("bench: runs must be a number", 2);
  try {
    return bench(selfCommand(["prompt"]), cmd.runs);
  } catch (err) {
    throw new Exit((err as Error).message, 1);
  }
}
