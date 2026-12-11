import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeConfig } from "../src/config";
import { promptSegment, shorten } from "../src/prompt";
import { appendTasks } from "../src/store";
import type { Task } from "../src/tasks";

let tmp: string;
const saved = { config: process.env.TT_CONFIG_DIR, data: process.env.TT_DATA_DIR };
beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "tt-prompt-"));
  process.env.TT_CONFIG_DIR = path.join(tmp, "config");
  delete process.env.TT_DATA_DIR;
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
  for (const [k, v] of [["TT_CONFIG_DIR", saved.config], ["TT_DATA_DIR", saved.data]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const now = new Date("2026-12-10T16:00:00Z");
const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
const task = (id: string, sessions: Task["sessions"], name = `Task ${id}`): Task => ({
  id,
  name,
  project: "Website",
  status: "in_progress",
  sessions,
  updatedAt: ago(0),
  deleted: false,
});

test("empty before setup", async () => {
  expect(await promptSegment(now)).toBe("");
});

test("the running task and its total time, from any computer's file", async () => {
  const dir = path.join(tmp, "Dropbox");
  writeConfig({ dataDir: dir, computer: "laptop" });
  appendTasks(dir, [task("a", [{ start: ago(300), end: ago(240) }])], "laptop.jsonl");
  expect(await promptSegment(now)).toBe("");

  // Started on the other computer: 30 minutes earlier today, and 53 now.
  appendTasks(dir, [task("b", [{ start: ago(200), end: ago(170) }, { start: ago(53), end: null }], "ABC-123 Fix login redirect")], "desktop.jsonl");
  expect(await promptSegment(now)).toBe("▶ ABC-123 Fix login redirect 1:23");
});

test("two running timers show the newest, and how many others", async () => {
  const dir = path.join(tmp, "data");
  process.env.TT_DATA_DIR = dir;
  appendTasks(dir, [task("old", [{ start: ago(90), end: null }]), task("new", [{ start: ago(5), end: null }])], "pc.jsonl");
  expect(await promptSegment(now)).toBe("▶ Task new 0:05 +1");
});

test("long names are cut", () => {
  expect(shorten("short", 10)).toBe("short");
  expect(shorten("exactly 10", 10)).toBe("exactly 10");
  expect(shorten("ABC-123 Fix the login redirect", 12)).toBe("ABC-123 Fix…");
  expect(shorten("a  b\tc", 10)).toBe("a b c");
  expect(shorten("😀😀😀😀", 3)).toBe("😀😀…");
});
