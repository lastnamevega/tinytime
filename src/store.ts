// Append-only JSONL storage. This computer appends only to its own file and
// reads every .jsonl file in the data folder (PLAN.md, "Sync").

import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readdirSync, readSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { mergeRecords, parseLog, type Task } from "./tasks";

/** A local folder until Phase 6 adds first-run setup. TT_DATA_DIR overrides it. */
export function dataDir(): string {
  const { env, platform } = process;
  if (env.TT_DATA_DIR) return path.resolve(env.TT_DATA_DIR);
  const home = os.homedir();
  if (platform === "win32") return path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "tinytime", "data");
  if (platform === "darwin") return path.join(home, "Library", "Application Support", "tinytime", "data");
  return path.join(env.XDG_DATA_HOME || path.join(home, ".local", "share"), "tinytime");
}

/** This computer's file name, from its hostname until Phase 6 asks for a name. */
export function ownFileName(hostname = os.hostname()): string {
  const name = hostname.split(".")[0]!.toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
  return `${name || "computer"}.jsonl`;
}

export interface Loaded {
  tasks: Task[];
  /** Skipped lines, as "file.jsonl:12". */
  unreadable: string[];
}

export async function loadTasks(dir: string): Promise<Loaded> {
  let files: string[];
  try {
    // Sorted so that a tie between two files resolves the same way everywhere.
    files = readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { tasks: [], unreadable: [] };
    throw err;
  }
  const records: Task[] = [];
  const unreadable: string[] = [];
  for (const file of files) {
    const log = parseLog(await Bun.file(path.join(dir, file)).text());
    for (const r of log.records) records.push(r);
    for (const line of log.badLines) unreadable.push(`${file}:${line}`);
  }
  return { tasks: mergeRecords(records), unreadable };
}

/** Appends all the copies in one write, so a change to two tasks stays together. */
export function appendTasks(dir: string, tasks: Task[], fileName = ownFileName()): void {
  if (tasks.length === 0) return;
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, fileName);
  // If an earlier write was cut short, start a new line. Otherwise this record
  // would be joined to the broken one and lost with it.
  const separator = endsMidLine(file) ? "\n" : "";
  appendFileSync(file, separator + tasks.map((t) => JSON.stringify(t) + "\n").join(""));
}

function endsMidLine(file: string): boolean {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
  try {
    const { size } = fstatSync(fd);
    if (size === 0) return false;
    const last = Buffer.alloc(1);
    readSync(fd, last, 0, 1, size - 1);
    return last[0] !== 0x0a;
  } finally {
    closeSync(fd);
  }
}
