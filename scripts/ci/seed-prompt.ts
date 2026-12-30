// Writes test data for the `tt prompt` checks: a running task, "ABC-123 Fix
// login redirect", with 1:23 tracked so far. It shows as 1:23 for the next
// minute. Optionally also writes `fillers` finished tasks, for timing
// `tt bench` with a realistic amount of data.
//
//   bun scripts/ci/seed-prompt.ts <data-folder> [fillers]

import { appendTasks } from "../../src/store";
import type { Task } from "../../src/tasks";

const [dir, fillerArg = "0"] = process.argv.slice(2);
if (!dir) {
  console.error("usage: bun scripts/ci/seed-prompt.ts <data-folder> [fillers]");
  process.exit(2);
}

const now = Date.now();
const iso = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString();
const task = (
  id: string,
  name: string,
  sessions: Task["sessions"],
  status: Task["status"],
): Task => ({
  id,
  name,
  project: "Website",
  status,
  sessions,
  updatedAt: iso(0),
  deleted: false,
});

const fillers = Array.from({ length: Number(fillerArg) }, (_, i) =>
  task(
    `filler-${i}`,
    `Filler task ${i}`,
    [{ start: iso(100_000 + i * 60), end: iso(100_000 + i * 60 - 30) }],
    "done",
  ),
);
// 30 minutes earlier, plus 53 minutes so far.
const running = task(
  "prompt-check",
  "ABC-123 Fix login redirect",
  [
    { start: iso(200), end: iso(170) },
    { start: iso(53), end: null },
  ],
  "in_progress",
);
appendTasks(dir, [...fillers, running], "ci.jsonl");
console.log(
  `seeded ${dir}${fillers.length ? ` with ${fillers.length} finished tasks` : ""}`,
);
