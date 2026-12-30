// Append-only JSONL storage. This computer appends only to its own file and
// reads every .jsonl file in the data folder (PLAN.md, "Sync"). src/config.ts
// says which folder and which file.

import {
  appendFileSync,
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
} from "node:fs";
import path from "node:path";
import { mergeRecords, parseLog, type Task } from "./tasks";

/** The .jsonl files in a folder, sorted. None if the folder doesn't exist. */
export function logFiles(dir: string): string[] {
  try {
    // Sorted so that a tie between two files resolves the same way everywhere.
    return readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

/** Every record in one folder, oldest first per file, without merging. */
export async function readRecords(
  dir: string,
): Promise<{ records: Task[]; unreadable: string[] }> {
  const records: Task[] = [];
  const unreadable: string[] = [];
  for (const file of logFiles(dir)) {
    const log = parseLog(await Bun.file(path.join(dir, file)).text());
    for (const r of log.records) records.push(r);
    for (const line of log.badLines) unreadable.push(`${file}:${line}`);
  }
  return { records, unreadable };
}

export interface Loaded {
  tasks: Task[];
  /** Skipped lines, as "file.jsonl:12". */
  unreadable: string[];
}

export async function loadTasks(dir: string): Promise<Loaded> {
  const { records, unreadable } = await readRecords(dir);
  return { tasks: mergeRecords(records), unreadable };
}

/** Appends all the copies in one write, so a change to two tasks stays together. */
export function appendTasks(
  dir: string,
  tasks: Task[],
  fileName: string,
): void {
  if (tasks.length === 0) return;
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, fileName);
  // If an earlier write was cut short, start a new line. Otherwise this record
  // would be joined to the broken one and lost with it.
  const separator = endsMidLine(file) ? "\n" : "";
  appendFileSync(
    file,
    separator + tasks.map((t) => JSON.stringify(t) + "\n").join(""),
  );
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
