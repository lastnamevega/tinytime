import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { appendTasks, loadTasks, ownFileName } from "../src/store";
import { pauseRunning, startTask, type Task } from "../src/tasks";

let dir: string;
beforeEach(() => void (dir = mkdtempSync(path.join(os.tmpdir(), "tt-store-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const at = (hhmm: string) => new Date(`2026-12-10T${hhmm}:00Z`);
const newTask = (name: string, time = "09:00"): Task => startTask([], { name, project: "Website" }, at(time))[0]!;
const read = (file: string) => Bun.file(path.join(dir, file)).text();

test("a missing folder is empty, and the first write creates it", async () => {
  const nested = path.join(dir, "not", "there");
  expect(await loadTasks(nested)).toEqual({ tasks: [], unreadable: [] });
  const t = newTask("Café ünïcödé");
  appendTasks(nested, [t], "pc.jsonl");
  expect((await loadTasks(nested)).tasks).toEqual([t]);
});

test("changes are appended; earlier copies stay in the log", async () => {
  const a = newTask("A");
  const [paused] = pauseRunning([a], at("10:00"));
  appendTasks(dir, [a], "pc.jsonl");
  appendTasks(dir, [paused!], "pc.jsonl");
  expect(await read("pc.jsonl")).toBe(`${JSON.stringify(a)}\n${JSON.stringify(paused)}\n`);
  expect((await loadTasks(dir)).tasks).toEqual([paused!]);
});

test("merges every computer's file and ignores other files", async () => {
  const a = newTask("A");
  const b = newTask("B");
  const [paused] = pauseRunning([a], at("10:00"));
  // The newest copy of A is in the file that's read first.
  appendTasks(dir, [paused!], "laptop.jsonl");
  appendTasks(dir, [a, b, { ...b, deleted: true, updatedAt: at("11:00").toISOString() }], "pc.jsonl");
  await Bun.write(path.join(dir, "notes.txt"), "not a log");
  expect(await loadTasks(dir)).toEqual({ tasks: [paused!], unreadable: [] });
});

test("writing after an incomplete line doesn't lose the new record", async () => {
  const a = newTask("A");
  const b = newTask("B");
  await Bun.write(path.join(dir, "pc.jsonl"), JSON.stringify(a) + "\n" + JSON.stringify(b).slice(0, 40));
  expect(await loadTasks(dir)).toEqual({ tasks: [a], unreadable: [] });

  appendTasks(dir, [b], "pc.jsonl");
  expect(await loadTasks(dir)).toEqual({ tasks: [a, b], unreadable: ["pc.jsonl:2"] });
});

test("appending nothing doesn't create a file", async () => {
  appendTasks(dir, [], "pc.jsonl");
  expect(await Bun.file(path.join(dir, "pc.jsonl")).exists()).toBe(false);
});

test("file names come from the hostname", () => {
  expect(ownFileName("Linux-Desktop")).toBe("linux-desktop.jsonl");
  expect(ownFileName("Vs-MacBook.local")).toBe("vs-macbook.jsonl");
  expect(ownFileName("my pc/1")).toBe("my-pc-1.jsonl");
  expect(ownFileName("")).toBe("computer.jsonl");
});
